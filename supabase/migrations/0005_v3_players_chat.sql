-- Chess Team Web: Version 3 Wave 2 additive migration (Players & Chat)
-- Strictly additive & backward compatible with v1, v2, and v3 Wave 1.
-- Every new table has RLS enabled and explicit grants (auto-grant is OFF).

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- 1. Helper security functions (checked live against DB on every request!)
-- ---------------------------------------------------------------------------

create or replace function public.is_active_member()
returns boolean
language sql
security definer
set search_path = public
stable
as $$
  select auth.uid() is not null
    and exists (
      select 1
      from public.profiles p
      where p.id = auth.uid()
        and p.active = true
    );
$$;

create or replace function public.is_active_admin()
returns boolean
language sql
security definer
set search_path = public
stable
as $$
  select auth.uid() is not null
    and exists (
      select 1
      from public.profiles p
      where p.id = auth.uid()
        and p.active = true
        and p.role = 'admin'
    );
$$;

revoke all on function public.is_active_member() from public;
grant execute on function public.is_active_member() to anon, authenticated, service_role;

revoke all on function public.is_active_admin() from public;
grant execute on function public.is_active_admin() to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Player presence (last_seen_at visible ONLY to active logged-in members)
-- ---------------------------------------------------------------------------

create table if not exists public.player_presence (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  last_seen_at timestamptz not null default now()
);

alter table public.player_presence enable row level security;

revoke all on public.player_presence from public, anon, authenticated;
grant select on public.player_presence to authenticated;
grant select, insert, update, delete on public.player_presence to service_role;

drop policy if exists "player_presence_select_members" on public.player_presence;
create policy "player_presence_select_members"
  on public.player_presence
  for select
  to authenticated
  using (public.is_active_member());

create or replace function public.touch_presence()
returns timestamptz
language plpgsql
security definer
set search_path = public
as $$
declare
  v_now timestamptz := now();
begin
  if not public.is_active_member() then
    raise exception 'Active member session required';
  end if;
  insert into public.player_presence (user_id, last_seen_at)
  values (auth.uid(), v_now)
  on conflict (user_id)
  do update set last_seen_at = v_now;
  return v_now;
end;
$$;

revoke all on function public.touch_presence() from public, anon;
grant execute on function public.touch_presence() to authenticated, service_role;

-- Players directory RPC: public sees active players & record (last_seen_at = null);
-- logged-in active members also receive last_seen_at.
create or replace function public.get_players_directory()
returns table (
  id uuid,
  display_name text,
  bio text,
  played int,
  wins int,
  draws int,
  losses int,
  points numeric(10, 1),
  last_seen_at timestamptz
)
language sql
security definer
set search_path = public
stable
as $$
  select
    p.id,
    p.display_name,
    p.bio,
    coalesce(s.played, 0)::int as played,
    coalesce(s.wins, 0)::int as wins,
    coalesce(s.draws, 0)::int as draws,
    coalesce(s.losses, 0)::int as losses,
    coalesce(s.points, 0)::numeric(10, 1) as points,
    case when public.is_active_member() then pp.last_seen_at else null end as last_seen_at
  from public.profiles p
  left join public.standings s on s.id = p.id
  left join public.player_presence pp on pp.user_id = p.id
  where p.active = true
    and p.role = 'player'
  order by lower(p.display_name), p.display_name;
$$;

revoke all on function public.get_players_directory() from public;
grant execute on function public.get_players_directory() to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. Chat conversations, messages, reads, and blocks
-- ---------------------------------------------------------------------------

create table if not exists public.chat_conversations (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('team', 'dm')),
  user_low uuid references public.profiles (id) on delete cascade,
  user_high uuid references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  check (
    (kind = 'team' and user_low is null and user_high is null)
    or (kind = 'dm' and user_low is not null and user_high is not null and user_low < user_high)
  )
);

create unique index if not exists uq_chat_team_room
  on public.chat_conversations (kind)
  where kind = 'team';

create unique index if not exists uq_chat_dm_pair
  on public.chat_conversations (user_low, user_high)
  where kind = 'dm';

-- Ensure the single Team room always exists
insert into public.chat_conversations (kind)
values ('team')
on conflict do nothing;

create table if not exists public.chat_messages (
  id bigserial primary key,
  conversation_id uuid not null references public.chat_conversations (id) on delete cascade,
  sender_id uuid not null references public.profiles (id) on delete cascade,
  body text not null default '' check (char_length(body) <= 1000),
  deleted_at timestamptz,
  deleted_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists idx_chat_messages_conv_id
  on public.chat_messages (conversation_id, id desc);

create index if not exists idx_chat_messages_sender_created
  on public.chat_messages (sender_id, created_at desc);

create table if not exists public.chat_reads (
  conversation_id uuid not null references public.chat_conversations (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  last_read_message_id bigint not null default 0,
  updated_at timestamptz not null default now(),
  primary key (conversation_id, user_id)
);

create table if not exists public.chat_blocks (
  blocker_id uuid not null references public.profiles (id) on delete cascade,
  blocked_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker_id, blocked_id),
  check (blocker_id <> blocked_id)
);

create index if not exists idx_chat_blocks_blocked
  on public.chat_blocks (blocked_id);

-- ---------------------------------------------------------------------------
-- 4. RLS & explicit minimal grants (ALL writes go through `chat` Edge Function)
-- ---------------------------------------------------------------------------

alter table public.chat_conversations enable row level security;
alter table public.chat_messages enable row level security;
alter table public.chat_reads enable row level security;
alter table public.chat_blocks enable row level security;

revoke all on public.chat_conversations from public, anon, authenticated;
revoke all on public.chat_messages from public, anon, authenticated;
revoke all on sequence public.chat_messages_id_seq from public, anon, authenticated;
revoke all on public.chat_reads from public, anon, authenticated;
revoke all on public.chat_blocks from public, anon, authenticated;

grant select on public.chat_conversations to authenticated;
grant select on public.chat_messages to authenticated;
grant select on public.chat_reads to authenticated;
grant select on public.chat_blocks to authenticated;

grant select, insert, update, delete on public.chat_conversations to service_role;
grant select, insert, update, delete on public.chat_messages to service_role;
grant usage, select on sequence public.chat_messages_id_seq to service_role;
grant select, insert, update, delete on public.chat_reads to service_role;
grant select, insert, update, delete on public.chat_blocks to service_role;

-- Conversations: active members see Team room and ONLY their own DMs (even admin cannot read others' DMs!)
drop policy if exists "chat_conversations_select_member" on public.chat_conversations;
create policy "chat_conversations_select_member"
  on public.chat_conversations
  for select
  to authenticated
  using (
    public.is_active_member()
    and (
      kind = 'team'
      or auth.uid() in (user_low, user_high)
    )
  );

-- Messages: active members read messages ONLY in conversations they belong to.
drop policy if exists "chat_messages_select_member" on public.chat_messages;
create policy "chat_messages_select_member"
  on public.chat_messages
  for select
  to authenticated
  using (
    public.is_active_member()
    and exists (
      select 1
      from public.chat_conversations c
      where c.id = chat_messages.conversation_id
        and (
          c.kind = 'team'
          or auth.uid() in (c.user_low, c.user_high)
        )
    )
  );

-- Reads: owner only (active member)
drop policy if exists "chat_reads_select_own" on public.chat_reads;
create policy "chat_reads_select_own"
  on public.chat_reads
  for select
  to authenticated
  using (
    public.is_active_member()
    and user_id = auth.uid()
  );

-- Blocks: visible only to the two users involved (active member)
drop policy if exists "chat_blocks_select_participant" on public.chat_blocks;
create policy "chat_blocks_select_participant"
  on public.chat_blocks
  for select
  to authenticated
  using (
    public.is_active_member()
    and auth.uid() in (blocker_id, blocked_id)
  );

-- ---------------------------------------------------------------------------
-- 5. RPCs for efficient chat list + unread counts + paginated message history
-- ---------------------------------------------------------------------------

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
    sp.display_name as last_sender_name,
    lm.created_at as last_created_at,
    coalesce(r.last_read_message_id, 0)::bigint as last_read_message_id,
    coalesce((
      select count(*)::int
      from public.chat_messages um
      where um.conversation_id = mc.id
        and um.id > coalesce(r.last_read_message_id, 0)
        and um.sender_id <> m.uid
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
    order by cm.id desc
    limit 1
  ) lm on true
  left join public.profiles sp on sp.id = lm.sender_id
  order by (mc.kind = 'team') desc, coalesce(lm.created_at, '1970-01-01'::timestamptz) desc;
$$;

revoke all on function public.get_my_chat_summary() from public, anon;
grant execute on function public.get_my_chat_summary() to authenticated, service_role;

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
    p.display_name as sender_name,
    p.active as sender_active,
    case when cm.deleted_at is not null then '' else cm.body end as body,
    cm.deleted_at,
    cm.created_at
  from public.chat_messages cm
  join public.chat_conversations c on c.id = cm.conversation_id
  join public.profiles p on p.id = cm.sender_id
  where public.is_active_member()
    and cm.conversation_id = p_conversation_id
    and (c.kind = 'team' or auth.uid() in (c.user_low, c.user_high))
    and (p_before_id is null or cm.id < p_before_id)
  order by cm.id desc
  limit greatest(1, least(coalesce(p_limit, 30), 60));
$$;

revoke all on function public.get_conversation_messages(uuid, bigint, int) from public, anon;
grant execute on function public.get_conversation_messages(uuid, bigint, int) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 6. Realtime publication (RLS restricts delivery strictly to participants)
--    + Private Realtime Presence authorization on topic 'team-presence'
-- ---------------------------------------------------------------------------

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (
      select 1
      from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'chat_messages'
    ) then
      alter publication supabase_realtime add table public.chat_messages;
    end if;
  end if;
end $$;

do $$
begin
  if exists (
    select 1
    from pg_tables
    where schemaname = 'realtime'
      and tablename = 'messages'
  ) then
    execute 'drop policy if exists "presence_team_select" on realtime.messages';
    execute $pol$
      create policy "presence_team_select"
        on realtime.messages
        for select
        to authenticated
        using (
          extension = 'presence'
          and realtime.topic() = 'team-presence'
          and public.is_active_member()
        )
    $pol$;

    execute 'drop policy if exists "presence_team_insert" on realtime.messages';
    execute $pol$
      create policy "presence_team_insert"
        on realtime.messages
        for insert
        to authenticated
        with check (
          extension = 'presence'
          and realtime.topic() = 'team-presence'
          and public.is_active_member()
        )
    $pol$;
  end if;
end $$;
