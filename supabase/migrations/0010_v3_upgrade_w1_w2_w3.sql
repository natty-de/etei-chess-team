-- Chess Team Web -> Forge Chess Upgrade: Waves 1, 2, 3 additive migration
-- 100% backward compatible with live commit a77ad50. Auto-grant is OFF: explicit grants & RLS.
-- All existing team profiles get is_team_member = true, all existing games get scope = 'team'.

-- ---------------------------------------------------------------------------
-- 1. Wave 1: Per-user "delete chat for myself only" via chat_reads.cleared_before_id
-- ---------------------------------------------------------------------------

alter table public.chat_reads
  add column if not exists cleared_before_id bigint not null default 0;

create or replace function public.get_conversation_messages(
  p_conversation_id uuid,
  p_before_id bigint default null,
  p_limit int default 30
)
returns table (
  id bigint,
  conversation_id uuid,
  sender_id uuid,
  sender_name text,
  sender_active boolean,
  body text,
  deleted_at timestamptz,
  edited_at timestamptz,
  created_at timestamptz
)
language sql
security definer
set search_path = public
stable
as $$
  select
    cm.id,
    cm.conversation_id,
    cm.sender_id,
    case when cm.sender_id is null then 'Deleted player' else coalesce(p.display_name, 'Deleted player') end as sender_name,
    coalesce(p.active, false) as sender_active,
    case when cm.deleted_at is not null then '' else cm.body end as body,
    cm.deleted_at,
    cm.edited_at,
    cm.created_at
  from public.chat_messages cm
  join public.chat_conversations c on c.id = cm.conversation_id
  left join public.profiles p on p.id = cm.sender_id
  left join public.chat_reads r on r.conversation_id = cm.conversation_id and r.user_id = auth.uid()
  where public.is_active_member()
    and cm.conversation_id = p_conversation_id
    and (c.kind = 'team' or auth.uid() in (c.user_low, c.user_high))
    and cm.id > coalesce(r.cleared_before_id, 0)
    and (p_before_id is null or cm.id < p_before_id)
  order by cm.id desc
  limit greatest(1, least(coalesce(p_limit, 30), 60));
$$;

revoke all on function public.get_conversation_messages(uuid, bigint, int) from public, anon;
grant execute on function public.get_conversation_messages(uuid, bigint, int) to authenticated, service_role;

create or replace function public.get_my_chat_summary()
returns table (
  conversation_id uuid,
  kind text,
  peer_id uuid,
  peer_name text,
  peer_active boolean,
  last_message_id bigint,
  last_body text,
  last_deleted boolean,
  last_sender_id uuid,
  last_sender_name text,
  last_created_at timestamptz,
  last_read_message_id bigint,
  unread_count int,
  blocked_by_me boolean,
  blocked_by_peer boolean
)
language sql
security definer
set search_path = public
stable
as $$
  with me as (
    select auth.uid() as uid
    where public.is_active_member()
  ),
  my_convs as (
    select
      c.id,
      c.kind,
      case
        when c.kind = 'dm' then (case when c.user_low = m.uid then c.user_high else c.user_low end)
        else null
      end as peer_id
    from public.chat_conversations c
    cross join me m
    where c.kind = 'team'
       or m.uid in (c.user_low, c.user_high)
  )
  select
    mc.id as conversation_id,
    mc.kind,
    mc.peer_id,
    pp.display_name as peer_name,
    coalesce(pp.active, true) as peer_active,
    lm.id as last_message_id,
    case when lm.deleted_at is not null then '' else lm.body end as last_body,
    (lm.deleted_at is not null) as last_deleted,
    lm.sender_id as last_sender_id,
    case
      when lm.id is null then null
      when lm.sender_id is null then 'Deleted player'
      else coalesce(sp.display_name, 'Deleted player')
    end as last_sender_name,
    lm.created_at as last_created_at,
    coalesce(r.last_read_message_id, 0)::bigint as last_read_message_id,
    coalesce((
      select count(*)::int
      from public.chat_messages um
      where um.conversation_id = mc.id
        and um.id > greatest(coalesce(r.last_read_message_id, 0), coalesce(r.cleared_before_id, 0))
        and (um.sender_id is null or um.sender_id <> m.uid)
        and um.deleted_at is null
    ), 0) as unread_count,
    case
      when mc.peer_id is null then false
      else exists (
        select 1 from public.chat_blocks b
        where b.blocker_id = m.uid and b.blocked_id = mc.peer_id
      )
    end as blocked_by_me,
    case
      when mc.peer_id is null then false
      else exists (
        select 1 from public.chat_blocks b
        where b.blocker_id = mc.peer_id and b.blocked_id = m.uid
      )
    end as blocked_by_peer
  from my_convs mc
  cross join me m
  left join public.profiles pp on pp.id = mc.peer_id
  left join public.chat_reads r on r.conversation_id = mc.id and r.user_id = m.uid
  left join lateral (
    select cm.id, cm.body, cm.deleted_at, cm.sender_id, cm.created_at
    from public.chat_messages cm
    where cm.conversation_id = mc.id
      and cm.id > coalesce(r.cleared_before_id, 0)
    order by cm.id desc
    limit 1
  ) lm on true
  left join public.profiles sp on sp.id = lm.sender_id
  where mc.kind = 'team' or lm.id is not null
  order by (mc.kind = 'team') desc, coalesce(lm.created_at, '1970-01-01'::timestamptz) desc;
$$;

revoke all on function public.get_my_chat_summary() from public, anon;
grant execute on function public.get_my_chat_summary() to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Wave 2: Public accounts, team separation, dual ratings
-- ---------------------------------------------------------------------------

alter table public.profiles
  add column if not exists is_team_member boolean not null default true,
  add column if not exists team_rating int not null default 1200,
  add column if not exists public_rating int not null default 1200,
  add column if not exists account_email text;

alter table public.games
  add column if not exists scope text not null default 'team' check (scope in ('team', 'public'));

-- Keep team views scoped strictly to ETEI team members
create or replace view public.active_players as
select
  p.id,
  p.display_name,
  p.bio,
  p.active
from public.profiles p
where p.active = true
  and p.role = 'player'
  and p.is_team_member = true
order by lower(p.display_name), p.display_name;

revoke all on public.active_players from public;
grant select on public.active_players to anon, authenticated, service_role;

create or replace view public.standings as
with player_games as (
  select
    g.white_id as player_id,
    case when g.result = '1-0' then 1 else 0 end as win,
    case when g.result = '1/2-1/2' then 1 else 0 end as draw,
    case when g.result = '0-1' then 1 else 0 end as loss
  from public.games g
  where g.status = 'finished'
    and g.scope = 'team'
    and g.result in ('1-0', '0-1', '1/2-1/2')
  union all
  select
    g.black_id as player_id,
    case when g.result = '0-1' then 1 else 0 end as win,
    case when g.result = '1/2-1/2' then 1 else 0 end as draw,
    case when g.result = '1-0' then 1 else 0 end as loss
  from public.games g
  where g.status = 'finished'
    and g.scope = 'team'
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
  and p.is_team_member = true
group by p.id, p.display_name
order by points desc, wins desc, lower(p.display_name) asc, p.display_name asc;

revoke all on public.standings from public;
grant select on public.standings to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. Wave 2: Friends, Quick Match, Game Invites, User Reports, Encrypted BYO AI Keys
-- ---------------------------------------------------------------------------

create table if not exists public.friendships (
  id bigserial primary key,
  requester_id uuid not null references public.profiles (id) on delete cascade,
  addressee_id uuid not null references public.profiles (id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'accepted', 'declined')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (requester_id <> addressee_id),
  unique (requester_id, addressee_id)
);

create index if not exists idx_friendships_addressee on public.friendships (addressee_id, status);
create index if not exists idx_friendships_requester on public.friendships (requester_id, status);

create table if not exists public.quick_match_queue (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  rating int not null default 1200,
  time_initial_ms int,
  time_increment_ms int,
  joined_at timestamptz not null default now()
);

create table if not exists public.game_invites (
  code text primary key,
  creator_id uuid not null references public.profiles (id) on delete cascade,
  time_initial_ms int,
  time_increment_ms int,
  used_by uuid references public.profiles (id) on delete set null,
  game_id bigint references public.games (id) on delete set null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create table if not exists public.user_reports (
  id bigserial primary key,
  reporter_id uuid references public.profiles (id) on delete set null,
  target_user_id uuid references public.profiles (id) on delete set null,
  game_id bigint references public.games (id) on delete set null,
  reason text not null check (char_length(trim(reason)) between 2 and 120),
  details text not null default '' check (char_length(details) <= 1500),
  status text not null default 'open' check (status in ('open', 'resolved', 'dismissed')),
  created_at timestamptz not null default now()
);

create table if not exists public.user_ai_keys (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  encrypted_key text not null,
  iv text not null,
  key_hint text not null default '',
  confirmed_18_plus boolean not null check (confirmed_18_plus = true),
  verified_at timestamptz,
  updated_at timestamptz not null default now()
);

-- Safe account metadata RPC (keeps live get_my_profile signature untouched)
create or replace function public.get_my_account_meta()
returns table (
  id uuid,
  is_team_member boolean,
  team_rating int,
  public_rating int,
  has_ai_key boolean
)
language sql
security definer
set search_path = public
stable
as $$
  select
    p.id,
    p.is_team_member,
    p.team_rating,
    p.public_rating,
    exists (select 1 from public.user_ai_keys k where k.user_id = p.id and k.verified_at is not null) as has_ai_key
  from public.profiles p
  where p.id = auth.uid();
$$;

-- ---------------------------------------------------------------------------
-- 4. Wave 3: Deep Game Review Cache & Coach Habits
-- ---------------------------------------------------------------------------

create table if not exists public.coach_deep_reviews (
  id bigserial primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  game_key text not null check (char_length(game_key) between 1 and 160),
  pgn text not null default '',
  explanations_json jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  unique (user_id, game_key)
);

create table if not exists public.coach_habits (
  id bigserial primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  category text not null check (char_length(category) between 1 and 60),
  count int not null default 1,
  improved_count int not null default 0,
  last_fen text,
  last_seen_at timestamptz not null default now(),
  unique (user_id, category)
);

-- Enable RLS & explicit grants (ALL writes through Edge Functions except owner-only Wave 3 caches)
alter table public.friendships enable row level security;
alter table public.quick_match_queue enable row level security;
alter table public.game_invites enable row level security;
alter table public.user_reports enable row level security;
alter table public.user_ai_keys enable row level security;
alter table public.coach_deep_reviews enable row level security;
alter table public.coach_habits enable row level security;

revoke all on public.friendships from public, anon, authenticated;
revoke all on sequence public.friendships_id_seq from public, anon, authenticated;
revoke all on public.quick_match_queue from public, anon, authenticated;
revoke all on public.game_invites from public, anon, authenticated;
revoke all on public.user_reports from public, anon, authenticated;
revoke all on sequence public.user_reports_id_seq from public, anon, authenticated;
revoke all on public.user_ai_keys from public, anon, authenticated;
revoke all on public.coach_deep_reviews from public, anon, authenticated;
revoke all on sequence public.coach_deep_reviews_id_seq from public, anon, authenticated;
revoke all on public.coach_habits from public, anon, authenticated;
revoke all on sequence public.coach_habits_id_seq from public, anon, authenticated;

grant select on public.friendships to authenticated;
grant select on public.user_reports to authenticated;
grant select, insert, update, delete on public.coach_deep_reviews to authenticated;
grant usage, select on sequence public.coach_deep_reviews_id_seq to authenticated;
grant select, insert, update, delete on public.coach_habits to authenticated;
grant usage, select on sequence public.coach_habits_id_seq to authenticated;

grant select, insert, update, delete on public.friendships, public.quick_match_queue, public.game_invites, public.user_reports, public.user_ai_keys, public.coach_deep_reviews, public.coach_habits to service_role;
grant usage, select on sequence public.friendships_id_seq, public.user_reports_id_seq, public.coach_deep_reviews_id_seq, public.coach_habits_id_seq to service_role;

revoke all on function public.get_my_account_meta() from public, anon;
grant execute on function public.get_my_account_meta() to authenticated, service_role;

drop policy if exists "friendships_select_participant" on public.friendships;
create policy "friendships_select_participant" on public.friendships for select to authenticated
  using (auth.uid() in (requester_id, addressee_id));

drop policy if exists "user_reports_select_admin" on public.user_reports;
create policy "user_reports_select_admin" on public.user_reports for select to authenticated
  using (public.is_active_admin());

drop policy if exists "coach_deep_reviews_own" on public.coach_deep_reviews;
create policy "coach_deep_reviews_own" on public.coach_deep_reviews for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "coach_habits_own" on public.coach_habits;
create policy "coach_habits_own" on public.coach_habits for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
