-- Apex Evolution — Supabase persistence schema
-- Run this once in Supabase Dashboard -> SQL Editor -> New query -> Run.
--
-- The game server stores accounts, password hashes, session-token hashes,
-- friends, friend requests, coins, skins and missions in one JSONB row.
-- Only the Render server accesses it, using the Supabase service_role key
-- (REST mode) or DATABASE_URL (direct Postgres mode). Never put either
-- secret in index.html, GitHub, or any browser-visible file.

create table if not exists public.apex_state (
  id text primary key,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

-- No public policies on purpose: anon/authenticated browser clients get no
-- access. The server-side service_role key bypasses RLS; DATABASE_URL uses
-- the database role from the connection string.
alter table public.apex_state enable row level security;
revoke all on table public.apex_state from anon;
revoke all on table public.apex_state from authenticated;
grant select, insert, update on table public.apex_state to service_role;

comment on table public.apex_state is
  'Apex Evolution server state: accounts, friends, coins, skins, missions.';
