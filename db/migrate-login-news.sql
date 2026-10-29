-- Run this ONCE in the Neon SQL Editor before uploading the "login code + email updates" update. Safe to run again.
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
