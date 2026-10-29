-- safe.gm database. Run this once in the Neon SQL Editor. Safe to run again.

create table if not exists users (
  id          serial primary key,
  email       text not null unique,
  pass        text not null,                 -- scrypt of the key the browser derives; the password itself never arrives
  created_at  timestamptz not null default now()
);

create table if not exists sessions (
  token_hash  text primary key,              -- sha256 of the cookie value
  user_id     int not null references users(id) on delete cascade,
  expires_at  timestamptz not null
);
create index if not exists sessions_user on sessions(user_id);

create table if not exists sites (
  name            text primary key,          -- the "alice" in alice.safe.gm
  user_id         int not null references users(id) on delete cascade,
  mode            text not null default 'page' check (mode in ('page','redirect','proxy')),
  target          text,                      -- https address for redirect / proxy
  title           text,
  content         text,
  status          text not null default 'active' check (status in ('active','suspended')),
  expires_at      timestamptz,               -- null = reserved, waiting for payment
  cf_placeholder  text,                      -- Cloudflare id of the proxied A record that keeps the Worker in front when the name has its own DNS records
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index if not exists sites_user on sites(user_id);
create index if not exists sites_expires on sites(expires_at);

create table if not exists records (
  id          serial primary key,
  site        text not null references sites(name) on delete cascade,
  host        text not null,                 -- '@' or a sub-name like 'blog' or '_dmarc'
  type        text not null check (type in ('A','AAAA','CNAME','MX','TXT','NS','SRV','CAA')),
  value       text not null,                 -- MX is stored as "10 mail.example.com"
  ttl         int  not null default 300,
  cf_id       text,                          -- set while the record is live in Cloudflare
  created_at  timestamptz not null default now()
);
create index if not exists records_site on records(site);

-- Databases made before NS, SRV and CAA existed: widen the allowed record types. Safe to run again.
do $$ declare c text; begin
  for c in select conname from pg_constraint
    where conrelid = 'records'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%CNAME%' loop
    execute format('alter table records drop constraint %I', c);
  end loop;
  alter table records add constraint records_type_check check (type in ('A','AAAA','CNAME','MX','TXT','NS','SRV','CAA'));
end $$;

create table if not exists reports (
  id          serial primary key,
  site        text not null,
  reason      text not null,
  ip          text,
  created_at  timestamptz not null default now()
);

create table if not exists auth_attempts (
  ip  text not null,
  at  timestamptz not null default now()
);
create index if not exists auth_attempts_ip on auth_attempts(ip, at);

-- added: password reset links (1 hour) and renewal reminders
create table if not exists password_resets (
  token_hash  text primary key,
  user_id     int not null references users(id) on delete cascade,
  expires_at  timestamptz not null
);
alter table sites add column if not exists reminded_at timestamptz;

-- added: email confirmation and moving names between accounts. Safe to run again.
-- Accounts that already exist count as confirmed (the default fills them once); new sign-ups start unconfirmed.
alter table users add column if not exists email_verified_at timestamptz default now();
alter table users alter column email_verified_at drop default;
create table if not exists email_tokens (
  token_hash  text primary key,               -- sha256 of the link token
  user_id     int not null references users(id) on delete cascade,
  code_hash   text,                           -- sha256 of the 6-digit code in the same email
  tries       int not null default 0,         -- wrong codes typed; the code stops working after 5
  expires_at  timestamptz not null
);
create table if not exists transfers (
  site        text primary key references sites(name) on delete cascade,
  from_user   int not null references users(id) on delete cascade,
  to_email    text not null,
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null default now() + interval '7 days'
);
create index if not exists transfers_to on transfers(to_email);

-- added: login code after 3 days away, and email updates (newsletter). Safe to run again.
alter table users add column if not exists last_seen_at timestamptz;
alter table users add column if not exists news_opt_in boolean not null default false;
alter table users add column if not exists news_token text;
create table if not exists login_codes (
  ticket_hash  text primary key,             -- sha256 of the ticket the login page holds while the code is typed
  user_id      int not null references users(id) on delete cascade,
  code_hash    text not null,
  tries        int not null default 0,
  expires_at   timestamptz not null
);
create table if not exists news_sends (
  id          serial primary key,
  subject     text not null,
  body        text not null,
  sent_count  int not null default 0,
  sent_at     timestamptz not null default now()
);
