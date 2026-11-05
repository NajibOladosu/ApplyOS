-- Browser roles still held INSERT, DELETE, TRUNCATE, REFERENCES and TRIGGER on
-- public.users (and anon held SELECT). RLS has no policy for any of these, so
-- they were unused, but a privilege that is never needed should not be granted.
--   * Rows are created by the handle_new_user trigger (SECURITY DEFINER).
--   * Rows are deleted by deleting the auth user (users.id references
--     auth.users ON DELETE CASCADE) through the service role.
--   * Signed-in users read their own row (SELECT policy) and update the
--     profile columns granted in 036.

revoke insert, delete, truncate, references, trigger on public.users from anon, authenticated;
revoke select on public.users from anon;
