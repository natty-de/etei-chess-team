-- Chess Team Web: Wave 4 (Better Coach, Saved Coach Chats, My Coach) additive migration
-- Backward compatible with v1, v2, and v3 Waves 1–3.
-- Auto-grant is OFF: explicit minimal grants & owner-only RLS on every new table.

-- ---------------------------------------------------------------------------
-- 1. Saved coach conversations & messages (STRICTLY owner-only; admin cannot read others')
-- ---------------------------------------------------------------------------

create table if not exists public.coach_conversations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  title text not null default 'Coach chat' check (char_length(trim(title)) between 1 and 80),
  link_href text,
  context_fen text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_coach_conversations_user_updated
  on public.coach_conversations (user_id, updated_at desc);

create table if not exists public.coach_messages (
  id bigserial primary key,
  conversation_id uuid not null references public.coach_conversations (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  role text not null check (role in ('user', 'coach')),
  body text not null check (char_length(body) <= 4000),
  lines_json jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_coach_messages_conv_id
  on public.coach_messages (conversation_id, id asc);

-- ---------------------------------------------------------------------------
-- 2. Cached batch key-moment comments per game review (saves Gemini quota!)
-- ---------------------------------------------------------------------------

create table if not exists public.coach_game_comments (
  id bigserial primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  cache_key text not null,
  comments_json jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  unique (user_id, cache_key)
);

-- ---------------------------------------------------------------------------
-- 3. My Coach: chess.com username & cached analyzed games
-- ---------------------------------------------------------------------------

create table if not exists public.player_analysis_profiles (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  chesscom_username text,
  updated_at timestamptz not null default now()
);

create table if not exists public.analyzed_games (
  id bigserial primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  source text not null check (source in ('chesscom', 'local')),
  external_id text not null,
  pgn text not null default '',
  played_at timestamptz,
  time_class text,
  player_color text check (player_color in ('w', 'b')),
  result text check (result in ('win', 'loss', 'draw')),
  opening_name text,
  has_clocks boolean not null default false,
  stats_json jsonb not null default '{}'::jsonb,
  analyzed_at timestamptz not null default now(),
  unique (user_id, source, external_id)
);

create index if not exists idx_analyzed_games_user_played
  on public.analyzed_games (user_id, played_at desc);

-- ---------------------------------------------------------------------------
-- 4. RLS & explicit grants (ALL tables owner-only; zero admin override)
-- ---------------------------------------------------------------------------

alter table public.coach_conversations enable row level security;
alter table public.coach_messages enable row level security;
alter table public.coach_game_comments enable row level security;
alter table public.player_analysis_profiles enable row level security;
alter table public.analyzed_games enable row level security;

revoke all on public.coach_conversations from public, anon, authenticated;
revoke all on public.coach_messages from public, anon, authenticated;
revoke all on sequence public.coach_messages_id_seq from public, anon, authenticated;
revoke all on public.coach_game_comments from public, anon, authenticated;
revoke all on sequence public.coach_game_comments_id_seq from public, anon, authenticated;
revoke all on public.player_analysis_profiles from public, anon, authenticated;
revoke all on public.analyzed_games from public, anon, authenticated;
revoke all on sequence public.analyzed_games_id_seq from public, anon, authenticated;

grant select, insert, update, delete on public.coach_conversations to authenticated;
grant select, insert, update, delete on public.coach_messages to authenticated;
grant usage, select on sequence public.coach_messages_id_seq to authenticated;
grant select, insert, update, delete on public.coach_game_comments to authenticated;
grant usage, select on sequence public.coach_game_comments_id_seq to authenticated;
grant select, insert, update, delete on public.player_analysis_profiles to authenticated;
grant select, insert, update, delete on public.analyzed_games to authenticated;
grant usage, select on sequence public.analyzed_games_id_seq to authenticated;

grant select, insert, update, delete on public.coach_conversations to service_role;
grant select, insert, update, delete on public.coach_messages to service_role;
grant usage, select on sequence public.coach_messages_id_seq to service_role;
grant select, insert, update, delete on public.coach_game_comments to service_role;
grant usage, select on sequence public.coach_game_comments_id_seq to service_role;
grant select, insert, update, delete on public.player_analysis_profiles to service_role;
grant select, insert, update, delete on public.analyzed_games to service_role;
grant usage, select on sequence public.analyzed_games_id_seq to service_role;

-- Owner-only policies (active members only; removed users & admins cannot read others' data)
drop policy if exists "coach_conversations_own" on public.coach_conversations;
create policy "coach_conversations_own"
  on public.coach_conversations for all to authenticated
  using (public.is_active_member() and user_id = auth.uid())
  with check (public.is_active_member() and user_id = auth.uid());

drop policy if exists "coach_messages_own" on public.coach_messages;
create policy "coach_messages_own"
  on public.coach_messages for all to authenticated
  using (public.is_active_member() and user_id = auth.uid())
  with check (public.is_active_member() and user_id = auth.uid());

drop policy if exists "coach_game_comments_own" on public.coach_game_comments;
create policy "coach_game_comments_own"
  on public.coach_game_comments for all to authenticated
  using (public.is_active_member() and user_id = auth.uid())
  with check (public.is_active_member() and user_id = auth.uid());

drop policy if exists "player_analysis_profiles_own" on public.player_analysis_profiles;
create policy "player_analysis_profiles_own"
  on public.player_analysis_profiles for all to authenticated
  using (public.is_active_member() and user_id = auth.uid())
  with check (public.is_active_member() and user_id = auth.uid());

drop policy if exists "analyzed_games_own" on public.analyzed_games;
create policy "analyzed_games_own"
  on public.analyzed_games for all to authenticated
  using (public.is_active_member() and user_id = auth.uid())
  with check (public.is_active_member() and user_id = auth.uid());
