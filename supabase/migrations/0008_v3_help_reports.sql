-- Chess Team Web: Help Assistant & Bug Reports additive migration
-- Backward compatible with v1, v2, and v3 Waves 1–4.
-- Auto-grant is OFF: explicit minimal grants & strict RLS on every new table.

create table if not exists public.help_reports (
  id bigserial primary key,
  user_id uuid references public.profiles (id) on delete set null,
  sender_label text not null default 'Visitor' check (char_length(sender_label) between 1 and 80),
  summary text not null check (char_length(trim(summary)) between 1 and 160),
  details text not null check (char_length(details) <= 2000),
  page text not null default '' check (char_length(page) <= 120),
  device_type text not null default '' check (char_length(device_type) <= 40),
  browser_type text not null default '' check (char_length(browser_type) <= 40),
  status text not null default 'open' check (status in ('open', 'fixed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_help_reports_status_created
  on public.help_reports (status, created_at desc);

create index if not exists idx_help_reports_user_created
  on public.help_reports (user_id, created_at desc);

-- Rate limit log: stores hashed IP only for visitors (never raw IPs)
create table if not exists public.help_rate_limits (
  id bigserial primary key,
  actor_key text not null,
  kind text not null check (kind in ('chat', 'report')),
  created_at timestamptz not null default now()
);

create index if not exists idx_help_rate_limits_lookup
  on public.help_rate_limits (actor_key, kind, created_at desc);

create index if not exists idx_help_rate_limits_created
  on public.help_rate_limits (created_at desc);

alter table public.help_reports enable row level security;
alter table public.help_rate_limits enable row level security;

-- Lock down both tables from anon and write access from browsers.
-- All writes go strictly through the `help` Edge Function (service_role).
revoke all on public.help_reports from public, anon, authenticated;
revoke all on sequence public.help_reports_id_seq from public, anon, authenticated;
revoke all on public.help_rate_limits from public, anon, authenticated;
revoke all on sequence public.help_rate_limits_id_seq from public, anon, authenticated;

-- Authenticated users can read ONLY their own reports; admins can read all reports.
-- Visitors (anon) have ZERO access to help_reports.
grant select on public.help_reports to authenticated;

grant select, insert, update, delete on public.help_reports to service_role;
grant usage, select on sequence public.help_reports_id_seq to service_role;
grant select, insert, update, delete on public.help_rate_limits to service_role;
grant usage, select on sequence public.help_rate_limits_id_seq to service_role;

drop policy if exists "help_reports_select_own_or_admin" on public.help_reports;
create policy "help_reports_select_own_or_admin"
  on public.help_reports
  for select
  to authenticated
  using (
    (public.is_active_member() and user_id = auth.uid())
    or public.is_active_admin()
  );
