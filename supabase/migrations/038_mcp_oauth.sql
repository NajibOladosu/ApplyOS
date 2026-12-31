-- Private state of the hosted MCP server at /api/mcp: the apps that registered,
-- the connections people approved, and the tokens those apps hold.
--
-- Only the web server reads these tables, with the service role. Browser roles
-- have no privileges and no policies. Tokens and codes are stored as SHA-256
-- hashes. Supabase sessions are encrypted before they get here, so the
-- database alone is not enough to use one.
--
-- Data that the MCP tools read and write is never accessed this way. It goes
-- through the user's own session and the existing row level security policies.

create table if not exists public.mcp_clients (
  id text primary key check (id ~ '^mcp_[A-Za-z0-9_-]{22}$'),
  -- Chosen by the app itself and shown to users as such.
  name text not null check (char_length(name) between 1 and 80),
  redirect_uris text[] not null check (cardinality(redirect_uris) between 1 and 10),
  created_at timestamptz not null default now(),
  last_used_at timestamptz not null default now()
);

create table if not exists public.mcp_grants (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  client_id text not null references public.mcp_clients(id) on delete cascade,
  access text not null check (access in ('read', 'draft', 'full')),
  resource text not null,
  encrypted_session text not null check (char_length(encrypted_session) <= 20000),
  -- Rises with every saved session, so two servers cannot overwrite each other.
  session_version integer not null default 1,
  session_lease_until timestamptz,
  created_at timestamptz not null default now(),
  last_used_at timestamptz not null default now(),
  expires_at timestamptz not null
);

create table if not exists public.mcp_codes (
  code_hash text primary key check (code_hash ~ '^[0-9a-f]{64}$'),
  client_id text not null references public.mcp_clients(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  redirect_uri text not null,
  code_challenge text not null,
  access text not null check (access in ('read', 'draft', 'full')),
  resource text not null,
  expires_at timestamptz not null,
  used_at timestamptz,
  replayed boolean not null default false,
  grant_id uuid references public.mcp_grants(id) on delete set null
);

create table if not exists public.mcp_tokens (
  token_hash text primary key check (token_hash ~ '^[0-9a-f]{64}$'),
  grant_id uuid not null references public.mcp_grants(id) on delete cascade,
  kind text not null check (kind in ('access', 'refresh')),
  expires_at timestamptz not null,
  -- Set when a refresh token is exchanged. The row stays so that a second use is noticed.
  used_at timestamptz
);

create index if not exists mcp_grants_user_idx on public.mcp_grants (user_id, last_used_at);
create index if not exists mcp_grants_client_idx on public.mcp_grants (client_id);
create index if not exists mcp_grants_expiry_idx on public.mcp_grants (expires_at);
create index if not exists mcp_codes_client_idx on public.mcp_codes (client_id);
create index if not exists mcp_codes_user_idx on public.mcp_codes (user_id);
create index if not exists mcp_codes_grant_idx on public.mcp_codes (grant_id);
create index if not exists mcp_codes_expiry_idx on public.mcp_codes (expires_at);
create index if not exists mcp_tokens_grant_idx on public.mcp_tokens (grant_id);
create index if not exists mcp_tokens_expiry_idx on public.mcp_tokens (expires_at);
create index if not exists mcp_clients_last_used_idx on public.mcp_clients (last_used_at);

alter table public.mcp_clients enable row level security;
alter table public.mcp_grants enable row level security;
alter table public.mcp_codes enable row level security;
alter table public.mcp_tokens enable row level security;
revoke all on public.mcp_clients, public.mcp_grants, public.mcp_codes, public.mcp_tokens from public, anon, authenticated;
grant select, insert, update, delete on public.mcp_clients, public.mcp_grants, public.mcp_codes, public.mcp_tokens to service_role;
-- No client policies: service-role access is intentionally server-only.

-- Uses up an authorization code. A code that arrives twice ends the connection
-- it created, or stops it from being created if the first exchange still runs.
create or replace function public.mcp_redeem_code(
  p_code_hash text, p_client_id text, p_redirect_uri text, p_resource text, p_challenge text
) returns table (outcome text, user_id uuid, access text)
language plpgsql security invoker set search_path = '' as $$
declare
  v_code public.mcp_codes;
begin
  select * into v_code from public.mcp_codes c where c.code_hash = p_code_hash for update;
  if not found
    or v_code.client_id <> p_client_id
    or v_code.redirect_uri <> p_redirect_uri
    or v_code.resource <> p_resource
    or v_code.code_challenge <> p_challenge
  then
    return query select 'invalid'::text, null::uuid, null::text;
    return;
  end if;

  if v_code.used_at is not null then
    update public.mcp_codes c set replayed = true where c.code_hash = p_code_hash;
    delete from public.mcp_grants g where g.id = v_code.grant_id;
    return query select 'replayed'::text, null::uuid, null::text;
    return;
  end if;

  if v_code.expires_at <= now() then
    return query select 'invalid'::text, null::uuid, null::text;
    return;
  end if;

  update public.mcp_codes c set used_at = now() where c.code_hash = p_code_hash;
  return query select 'ok'::text, v_code.user_id, v_code.access;
end;
$$;

-- Creates the connection for a redeemed code together with its first tokens.
-- Returns connections that were removed to make room, so that their sessions
-- can be signed out. Returns no 'created' row if the code was replayed meanwhile.
create or replace function public.mcp_create_grant(
  p_code_hash text, p_grant_id uuid, p_encrypted_session text, p_expires_at timestamptz,
  p_access_hash text, p_access_expires_at timestamptz, p_refresh_hash text, p_refresh_expires_at timestamptz,
  p_max_grants integer
) returns table (outcome text, grant_id uuid, user_id uuid, encrypted_session text)
language plpgsql security invoker set search_path = '' as $$
#variable_conflict use_column
declare
  v_code public.mcp_codes;
begin
  select * into v_code from public.mcp_codes c where c.code_hash = p_code_hash for update;
  if not found or v_code.used_at is null or v_code.replayed or v_code.grant_id is not null then
    return query select 'refused'::text, null::uuid, null::uuid, null::text;
    return;
  end if;
  -- One exchange per user at a time, so the limit below holds.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_code.user_id::text, 38));

  return query
    with extra as (
      select g.id from public.mcp_grants g
      where g.user_id = v_code.user_id and g.client_id <> v_code.client_id
      order by g.last_used_at desc offset greatest(p_max_grants - 1, 0)
    )
    delete from public.mcp_grants g
    where g.user_id = v_code.user_id and (g.client_id = v_code.client_id or g.id in (select extra.id from extra))
    returning 'removed'::text, g.id, g.user_id, g.encrypted_session;

  insert into public.mcp_grants (id, user_id, client_id, access, resource, encrypted_session, expires_at)
  values (p_grant_id, v_code.user_id, v_code.client_id, v_code.access, v_code.resource, p_encrypted_session, p_expires_at);
  insert into public.mcp_tokens (token_hash, grant_id, kind, expires_at) values
    (p_access_hash, p_grant_id, 'access', p_access_expires_at),
    (p_refresh_hash, p_grant_id, 'refresh', least(p_refresh_expires_at, p_expires_at));
  update public.mcp_codes c set grant_id = p_grant_id where c.code_hash = p_code_hash;
  update public.mcp_clients c set last_used_at = now() where c.id = v_code.client_id;
  return query select 'created'::text, p_grant_id, v_code.user_id, null::text;
end;
$$;

-- Swaps a refresh token for a new pair. Every refresh token works once. A second
-- use means that two parties hold it, so the whole connection ends.
create or replace function public.mcp_rotate_tokens(
  p_refresh_hash text, p_client_id text, p_resource text,
  p_access_hash text, p_access_expires_at timestamptz, p_new_refresh_hash text, p_refresh_expires_at timestamptz
) returns table (outcome text, grant_id uuid, user_id uuid, access text, encrypted_session text)
language plpgsql security invoker set search_path = '' as $$
#variable_conflict use_column
declare
  v_token public.mcp_tokens;
  v_grant public.mcp_grants;
begin
  select t.* into v_token from public.mcp_tokens t where t.token_hash = p_refresh_hash and t.kind = 'refresh' for update;
  if found then
    select g.* into v_grant from public.mcp_grants g where g.id = v_token.grant_id for update;
  end if;
  if v_grant.id is null or v_grant.client_id <> p_client_id or v_grant.resource <> p_resource then
    return query select 'invalid'::text, null::uuid, null::uuid, null::text, null::text;
    return;
  end if;

  if v_token.used_at is not null then
    delete from public.mcp_grants g where g.id = v_grant.id;
    return query select 'replayed'::text, v_grant.id, v_grant.user_id, null::text, v_grant.encrypted_session;
    return;
  end if;
  if v_token.expires_at <= now() or v_grant.expires_at <= now() then
    return query select 'invalid'::text, null::uuid, null::uuid, null::text, null::text;
    return;
  end if;

  update public.mcp_tokens t set used_at = now() where t.token_hash = p_refresh_hash;
  delete from public.mcp_tokens t where t.grant_id = v_grant.id and t.expires_at <= now();
  insert into public.mcp_tokens (token_hash, grant_id, kind, expires_at) values
    (p_access_hash, v_grant.id, 'access', least(p_access_expires_at, v_grant.expires_at)),
    (p_new_refresh_hash, v_grant.id, 'refresh', least(p_refresh_expires_at, v_grant.expires_at));
  update public.mcp_clients c set last_used_at = now() where c.id = v_grant.client_id;
  return query select 'ok'::text, v_grant.id, v_grant.user_id, v_grant.access, null::text;
end;
$$;

-- Finds the connection behind an access token that was issued for this resource.
create or replace function public.mcp_authenticate(p_access_hash text, p_resource text)
returns table (grant_id uuid, user_id uuid, access text, encrypted_session text, session_version integer)
language plpgsql security invoker set search_path = '' as $$
#variable_conflict use_column
declare
  v_grant public.mcp_grants;
begin
  select g.* into v_grant
  from public.mcp_tokens t join public.mcp_grants g on g.id = t.grant_id
  where t.token_hash = p_access_hash and t.kind = 'access' and t.expires_at > now()
    and g.expires_at > now() and g.resource = p_resource;
  if not found then return; end if;

  -- Shown in Settings, where minutes are precise enough.
  if v_grant.last_used_at < now() - interval '5 minutes' then
    update public.mcp_grants g set last_used_at = now() where g.id = v_grant.id;
  end if;
  return query select v_grant.id, v_grant.user_id, v_grant.access, v_grant.encrypted_session, v_grant.session_version;
end;
$$;

-- Supabase refresh tokens also work once, so one server at a time may use them.
create or replace function public.mcp_claim_session(p_grant_id uuid, p_version integer)
returns boolean
language sql security invoker set search_path = '' as $$
  with claimed as (
    update public.mcp_grants g set session_lease_until = now() + interval '20 seconds'
    where g.id = p_grant_id and g.session_version = p_version
      and (g.session_lease_until is null or g.session_lease_until < now())
    returning g.id
  )
  select exists (select 1 from claimed);
$$;

-- Removes what can no longer be used. Runs when apps register.
create or replace function public.mcp_cleanup()
returns void
language sql security invoker set search_path = '' as $$
  delete from public.mcp_codes c where c.expires_at < now() - interval '1 day';
  delete from public.mcp_grants g where g.expires_at < now()
    or not exists (select 1 from public.mcp_tokens t where t.grant_id = g.id and t.used_at is null and t.expires_at > now());
  delete from public.mcp_tokens t where t.expires_at < now();
  delete from public.mcp_clients c where c.last_used_at < now() - interval '30 days'
    and not exists (select 1 from public.mcp_grants g where g.client_id = c.id);
$$;

do $$
declare
  v_function regprocedure;
begin
  foreach v_function in array array[
    'public.mcp_redeem_code(text, text, text, text, text)',
    'public.mcp_create_grant(text, uuid, text, timestamptz, text, timestamptz, text, timestamptz, integer)',
    'public.mcp_rotate_tokens(text, text, text, text, timestamptz, text, timestamptz)',
    'public.mcp_authenticate(text, text)',
    'public.mcp_claim_session(uuid, integer)',
    'public.mcp_cleanup()'
  ]::regprocedure[] loop
    execute format('revoke all on function %s from public, anon, authenticated', v_function);
    execute format('grant execute on function %s to service_role', v_function);
  end loop;
end;
$$;

-- Unsaved resume results of the hosted server. The local server keeps these in
-- memory. The hosted one has none between requests, so they wait here for a day.
-- Tools reach this table with the user's own session, never the service role.
create table if not exists public.mcp_resume_drafts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  draft jsonb not null check (octet_length(draft::text) <= 2000000),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '1 day' check (expires_at <= created_at + interval '1 day')
);

create index if not exists mcp_resume_drafts_user_idx on public.mcp_resume_drafts (user_id, created_at desc);

alter table public.mcp_resume_drafts enable row level security;
revoke all on public.mcp_resume_drafts from public, anon, authenticated;
grant select, delete on public.mcp_resume_drafts to authenticated;
-- Owner and lifetime always come from the defaults.
grant insert (draft) on public.mcp_resume_drafts to authenticated;

drop policy if exists "Users read their own drafts" on public.mcp_resume_drafts;
create policy "Users read their own drafts" on public.mcp_resume_drafts
  for select to authenticated using (user_id = (select auth.uid()) and expires_at > now());
drop policy if exists "Users add their own drafts" on public.mcp_resume_drafts;
create policy "Users add their own drafts" on public.mcp_resume_drafts
  for insert to authenticated with check (user_id = (select auth.uid()));
drop policy if exists "Users delete their own drafts" on public.mcp_resume_drafts;
create policy "Users delete their own drafts" on public.mcp_resume_drafts
  for delete to authenticated using (user_id = (select auth.uid()));

-- Keeps the newest 20 drafts of a user and drops everyone's expired ones. It
-- needs definer rights because users cannot see expired rows.
create or replace function public.mcp_trim_resume_drafts()
returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.mcp_resume_drafts d where d.expires_at <= now();
  delete from public.mcp_resume_drafts d
  where d.user_id = new.user_id and d.id in (
    select e.id from public.mcp_resume_drafts e
    where e.user_id = new.user_id and e.id <> new.id
    order by e.created_at desc offset 19
  );
  return null;
end;
$$;
revoke all on function public.mcp_trim_resume_drafts() from public, anon, authenticated;

drop trigger if exists mcp_trim_resume_drafts on public.mcp_resume_drafts;
create trigger mcp_trim_resume_drafts after insert on public.mcp_resume_drafts
  for each row execute function public.mcp_trim_resume_drafts();
