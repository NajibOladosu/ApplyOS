-- The "Users can update own profile" RLS policy limits which ROW a user may
-- update, but not which COLUMNS. Through the public API a signed-in user could
-- rewrite their own email (squatting another person's address so their signup
-- fails on the UNIQUE constraint), mark themselves email_verified, or set their
-- own verification_token. Restrict browser roles to the profile columns the app
-- actually edits; server routes that manage verification use the service role,
-- which is unaffected.

revoke update on public.users from anon, authenticated;
grant update (name, avatar_url, autofill_profile, updated_at) on public.users to authenticated;

-- The UPDATE policy had no WITH CHECK, so pin the row to its owner after update too.
drop policy if exists "Users can update own profile" on public.users;
create policy "Users can update own profile"
  on public.users for update
  to authenticated
  using ((select auth.uid()) = id)
  with check ((select auth.uid()) = id);
