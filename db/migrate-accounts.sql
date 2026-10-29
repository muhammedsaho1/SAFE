-- Run this ONCE in the Neon SQL Editor before uploading the "customer accounts" update. Safe to run again.
-- Adds email confirmation and moving names between accounts. Existing accounts count as confirmed, so nobody is locked out.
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
