-- A read-only login for the Cloudflare Worker. It can only read the columns it needs to show a page.
-- 1. Replace CHANGE_ME with a long random password (at least 16 letters and numbers).
-- 2. Run this in the Neon SQL Editor AFTER schema.sql.
-- 3. Your edge connection string is your normal one with the user and password swapped:
--    postgresql://safe_edge:YOUR_PASSWORD@YOUR-HOST/neondb?sslmode=require

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'safe_edge') then
    create role safe_edge with login password 'CHANGE_ME';
  end if;
end $$;

grant usage on schema public to safe_edge;
grant select (name, mode, target, title, content, status, expires_at) on sites to safe_edge;
