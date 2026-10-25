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
  type        text not null check (type in ('A','AAAA','CNAME','MX','TXT')),
  value       text not null,                 -- MX is stored as "10 mail.example.com"
  ttl         int  not null default 300,
  cf_id       text,                          -- set while the record is live in Cloudflare
  created_at  timestamptz not null default now()
);
create index if not exists records_site on records(site);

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
