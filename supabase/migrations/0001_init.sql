-- Chess Team Web: Version 1 initial schema, security policies, views and RPCs

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  username text not null unique check (username ~ '^[a-z0-9_]{3,24}$'),
  display_name text not null check (char_length(trim(display_name)) between 1 and 60),
  bio text not null default '' check (char_length(bio) <= 400),
  role text not null check (role in ('admin', 'player')),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.games (
  id bigserial primary key,
  white_id uuid not null references public.profiles (id),
  black_id uuid not null references public.profiles (id),
  challenger_id uuid not null references public.profiles (id),
  mode text not null check (mode in ('online', 'board')),
  status text not null check (
    status in (
      'invited',
      'active',
      'awaiting_confirmation',
      'finished',
      'declined',
      'cancelled',
      'aborted'
    )
  ),
  result text check (result is null or result in ('1-0', '0-1', '1/2-1/2')),
  end_reason text,
  pgn text not null default '',
  fen text not null default 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
  draw_offer_by uuid references public.profiles (id),
  abort_request_by uuid references public.profiles (id),
  last_move_at timestamptz,
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  check (white_id <> black_id),
  check (challenger_id = white_id or challenger_id = black_id)
);

create index if not exists idx_games_status_finished_at
  on public.games (status, finished_at desc);

create index if not exists idx_games_white_id on public.games (white_id);
create index if not exists idx_games_black_id on public.games (black_id);

-- ---------------------------------------------------------------------------
-- Schema & explicit grants (works even when "Grant API access to new tables
-- automatically" is OFF in Supabase)
-- ---------------------------------------------------------------------------

grant usage on schema public to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------------------

alter table public.profiles enable row level security;
alter table public.games enable row level security;

-- Revoke all default table privileges first, then grant the minimum required.
revoke all on public.profiles from public, anon, authenticated;
revoke all on public.games from public, anon, authenticated;
revoke all on sequence public.games_id_seq from public, anon, authenticated;

-- Visitors and players can read only public profile fields (not username, role, created_at).
grant select (id, display_name, bio, active) on public.profiles to anon, authenticated;

-- Active players can update only their own display_name and bio.
grant update (display_name, bio) on public.profiles to authenticated;

-- Edge Functions (service_role) need full table and sequence access.
grant select, insert, update, delete on public.profiles to service_role;
grant select, insert, update, delete on public.games to service_role;
grant usage, select on sequence public.games_id_seq to service_role;

drop policy if exists "profiles_select_public" on public.profiles;
create policy "profiles_select_public"
  on public.profiles
  for select
  to anon, authenticated
  using (true);

drop policy if exists "profiles_update_own_player" on public.profiles;
create policy "profiles_update_own_player"
  on public.profiles
  for update
  to authenticated
  using (id = auth.uid() and active = true and role = 'player')
  with check (id = auth.uid() and active = true and role = 'player');

-- Games: read finished games publicly, or games the logged-in user belongs to.
-- No insert/update/delete grants: all writes go through the game/admin Edge Functions.
grant select on public.games to anon, authenticated;

drop policy if exists "games_select_finished_or_participant" on public.games;
create policy "games_select_finished_or_participant"
  on public.games
  for select
  to anon, authenticated
  using (
    status = 'finished'
    or (auth.uid() is not null and auth.uid() in (white_id, black_id))
  );

-- ---------------------------------------------------------------------------
-- RPC for reading the signed-in user's own private profile fields
-- ---------------------------------------------------------------------------

create or replace function public.get_my_profile()
returns table (
  id uuid,
  username text,
  display_name text,
  bio text,
  role text,
  active boolean,
  created_at timestamptz
)
language sql
security definer
set search_path = public
stable
as $$
  select p.id, p.username, p.display_name, p.bio, p.role, p.active, p.created_at
  from public.profiles p
  where p.id = auth.uid();
$$;

revoke all on function public.get_my_profile() from public, anon;
grant execute on function public.get_my_profile() to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Public opponent list view (only active players, no private columns)
-- ---------------------------------------------------------------------------

create or replace view public.active_players as
select
  p.id,
  p.display_name,
  p.bio,
  p.active
from public.profiles p
where p.active = true
  and p.role = 'player'
order by lower(p.display_name), p.display_name;

revoke all on public.active_players from public;
grant select on public.active_players to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Standings view (computed strictly from finished games of active players)
-- ---------------------------------------------------------------------------

create or replace view public.standings as
with player_games as (
  select
    g.white_id as player_id,
    case
      when g.result = '1-0' then 1
      else 0
    end as win,
    case
      when g.result = '1/2-1/2' then 1
      else 0
    end as draw,
    case
      when g.result = '0-1' then 1
      else 0
    end as loss
  from public.games g
  where g.status = 'finished'
    and g.result in ('1-0', '0-1', '1/2-1/2')

  union all

  select
    g.black_id as player_id,
    case
      when g.result = '0-1' then 1
      else 0
    end as win,
    case
      when g.result = '1/2-1/2' then 1
      else 0
    end as draw,
    case
      when g.result = '1-0' then 1
      else 0
    end as loss
  from public.games g
  where g.status = 'finished'
    and g.result in ('1-0', '0-1', '1/2-1/2')
)
select
  p.id,
  p.display_name,
  count(pg.player_id)::int as played,
  coalesce(sum(pg.win), 0)::int as wins,
  coalesce(sum(pg.draw), 0)::int as draws,
  coalesce(sum(pg.loss), 0)::int as losses,
  (coalesce(sum(pg.win), 0) + coalesce(sum(pg.draw), 0) * 0.5)::numeric(10, 1) as points
from public.profiles p
left join player_games pg on pg.player_id = p.id
where p.active = true
  and p.role = 'player'
group by p.id, p.display_name
order by points desc, wins desc, lower(p.display_name) asc, p.display_name asc;

revoke all on public.standings from public;
grant select on public.standings to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Realtime publication (RLS still restricts events to finished or own games)
-- ---------------------------------------------------------------------------

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (
      select 1
      from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'games'
    ) then
      alter publication supabase_realtime add table public.games;
    end if;
  end if;
end $$;
