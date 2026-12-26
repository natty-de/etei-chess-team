-- Chess Team Web: Version 2 additive migration (backward compatible with v1)
-- Adds: server-side clocks, monotonic updated_at, admin edit/record flags,
-- private recovery emails, hashed password reset tokens, and email rate limits.

-- ---------------------------------------------------------------------------
-- 1. New columns on public.games (all nullable or defaulted for v1 safety)
-- ---------------------------------------------------------------------------

alter table public.games
  add column if not exists time_initial_ms integer
    check (time_initial_ms is null or (time_initial_ms >= 60000 and time_initial_ms <= 10800000)),
  add column if not exists time_increment_ms integer
    check (time_increment_ms is null or (time_increment_ms >= 0 and time_increment_ms <= 60000)),
  add column if not exists white_time_ms integer
    check (white_time_ms is null or white_time_ms >= 0),
  add column if not exists black_time_ms integer
    check (black_time_ms is null or black_time_ms >= 0),
  add column if not exists turn_started_at timestamptz,
  add column if not exists updated_at timestamptz not null default now(),
  add column if not exists edited_by_admin boolean not null default false,
  add column if not exists edited_at timestamptz,
  add column if not exists recorded_by_admin boolean not null default false;

create index if not exists idx_games_status_created_at
  on public.games (status, created_at desc);

-- Ensure every UPDATE strictly advances updated_at so clients can drop older
-- or duplicate Realtime events reliably.
create or replace function public.bump_games_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := greatest(clock_timestamp(), old.updated_at + interval '1 millisecond');
  return new;
end;
$$;

drop trigger if exists trg_games_updated_at on public.games;
create trigger trg_games_updated_at
  before update on public.games
  for each row
  execute function public.bump_games_updated_at();

-- ---------------------------------------------------------------------------
-- 2. Private recovery email tables (no direct browser access)
-- ---------------------------------------------------------------------------

create table if not exists public.recovery_emails (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  email text check (email is null or char_length(email) between 5 and 254),
  pending_email text check (pending_email is null or char_length(pending_email) between 5 and 254),
  confirm_token_hash text,
  confirm_expires_at timestamptz,
  confirmed_at timestamptz,
  updated_at timestamptz not null default now()
);

create table if not exists public.password_reset_tokens (
  id bigserial primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  token_hash text not null unique,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists idx_reset_tokens_user_created
  on public.password_reset_tokens (user_id, created_at desc);

create table if not exists public.email_rate_limits (
  id bigserial primary key,
  scope text not null,
  key_hash text not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_email_rate_limits_lookup
  on public.email_rate_limits (scope, key_hash, created_at desc);

-- ---------------------------------------------------------------------------
-- 3. RLS & explicit grants (for "Grant API access automatically" = OFF)
-- ---------------------------------------------------------------------------

alter table public.recovery_emails enable row level security;
alter table public.password_reset_tokens enable row level security;
alter table public.email_rate_limits enable row level security;

-- Lock down all 3 private tables from public, anon, and authenticated completely.
revoke all on public.recovery_emails from public, anon, authenticated;
revoke all on public.password_reset_tokens from public, anon, authenticated;
revoke all on public.email_rate_limits from public, anon, authenticated;
revoke all on sequence public.password_reset_tokens_id_seq from public, anon, authenticated;
revoke all on sequence public.email_rate_limits_id_seq from public, anon, authenticated;

-- Explicit access for Edge Functions (service_role) only.
grant select, insert, update, delete on public.recovery_emails to service_role;
grant select, insert, update, delete on public.password_reset_tokens to service_role;
grant select, insert, update, delete on public.email_rate_limits to service_role;
grant usage, select on sequence public.password_reset_tokens_id_seq to service_role;
grant usage, select on sequence public.email_rate_limits_id_seq to service_role;

-- Re-assert games SELECT grant (existing v1 columns + new v2 columns are readable
-- under the existing RLS policy games_select_finished_or_participant).
grant select on public.games to anon, authenticated;
grant select, insert, update, delete on public.games to service_role;
grant usage, select on sequence public.games_id_seq to service_role;

-- ---------------------------------------------------------------------------
-- 4. Owner-only RPC to read own recovery email (never public, never exposes hashes)
-- ---------------------------------------------------------------------------

create or replace function public.get_my_recovery_email()
returns table (
  confirmed_email text,
  confirmed_at timestamptz,
  pending_email text
)
language sql
security definer
set search_path = public
stable
as $$
  select r.email, r.confirmed_at, r.pending_email
  from public.recovery_emails r
  where r.user_id = auth.uid();
$$;

revoke all on function public.get_my_recovery_email() from public, anon;
grant execute on function public.get_my_recovery_email() to authenticated, service_role;
