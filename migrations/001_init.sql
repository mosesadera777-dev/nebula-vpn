-- NebulaVPN control-plane schema (PostgreSQL 15+; Neon / Supabase free tier).
-- Idempotent: safe to run against a fresh database or the legacy schema.

create extension if not exists pgcrypto;

create table if not exists users (
  id            uuid primary key default gen_random_uuid(),
  email         text not null,
  password_hash text not null,
  created_at    timestamptz not null default now()
);
alter table users add column if not exists token_version integer not null default 0;
alter table users add column if not exists last_login_at timestamptz;
alter table users add column if not exists created_at timestamptz not null default now();
create unique index if not exists users_email_lower_key on users (lower(email));

create table if not exists nodes (
  id                 text primary key check (id ~ '^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$'),
  name               text not null,
  city               text not null default '',
  country_code       text not null default '' check (country_code ~ '^([A-Z]{2})?$'),
  agent_url          text not null check (agent_url ~ '^https://'),
  public_host        text not null,
  wg_port            integer not null default 51820 check (wg_port between 1 and 65535),
  wg_public_key      text not null,
  vless_port         integer check (vless_port between 1 and 65535),
  reality_public_key text,
  reality_short_id   text,
  reality_sni        text,
  is_active          boolean not null default true,
  last_health_at     timestamptz,
  last_health_ok     boolean,
  last_latency_ms    integer,
  last_status        jsonb,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

create table if not exists devices (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references users (id) on delete cascade,
  node_id       text not null references nodes (id) on delete cascade,
  name          text not null,
  protocol      text not null check (protocol in ('wireguard', 'vless')),
  status        text not null default 'pending' check (status in ('pending', 'active')),
  wg_public_key text,
  assigned_ip   text,
  vless_uuid    uuid,
  quota_bytes   bigint not null default 0,
  created_at    timestamptz not null default now(),
  check (
    (protocol = 'wireguard' and wg_public_key is not null and vless_uuid is null) or
    (protocol = 'vless' and vless_uuid is not null and wg_public_key is null)
  )
);
create index if not exists devices_user_idx on devices (user_id, created_at desc);
create unique index if not exists devices_node_wg_key on devices (node_id, wg_public_key) where wg_public_key is not null;
create unique index if not exists devices_vless_uuid_key on devices (vless_uuid) where vless_uuid is not null;

-- Fixed-window rate limiting shared by every Worker isolate.
create table if not exists rate_limits (
  key          text not null,
  window_start timestamptz not null,
  count        integer not null default 0,
  primary key (key, window_start)
);
create index if not exists rate_limits_window_idx on rate_limits (window_start);
