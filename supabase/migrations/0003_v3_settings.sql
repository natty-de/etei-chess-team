-- Chess Team Web: Version 3 Wave 1 additive migration
-- Adds per-account UI theme preferences (board theme + accent color).
-- Backward compatible with v1 and v2.

create table if not exists public.user_preferences (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  board_theme text not null default 'cyan'
    check (board_theme in ('cyan', 'classic', 'forest', 'ice', 'graphite', 'midnight')),
  accent_color text not null default '#22d3ee'
    check (accent_color ~ '^#[0-9a-fA-F]{6}$'),
  updated_at timestamptz not null default now()
);

alter table public.user_preferences enable row level security;

-- Lock down from public/anon; explicit owner-only access for authenticated users.
revoke all on public.user_preferences from public, anon, authenticated;
grant select, insert, update on public.user_preferences to authenticated;
grant select, insert, update, delete on public.user_preferences to service_role;

drop policy if exists "user_preferences_select_own" on public.user_preferences;
create policy "user_preferences_select_own"
  on public.user_preferences
  for select
  to authenticated
  using (user_id = auth.uid());

drop policy if exists "user_preferences_insert_own" on public.user_preferences;
create policy "user_preferences_insert_own"
  on public.user_preferences
  for insert
  to authenticated
  with check (user_id = auth.uid());

drop policy if exists "user_preferences_update_own" on public.user_preferences;
create policy "user_preferences_update_own"
  on public.user_preferences
  for update
  to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());
