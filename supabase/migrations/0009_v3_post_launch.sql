-- Chess Team Web: Post-launch Update additive migration
-- Backward compatible with the live site. Auto-grant is OFF: explicit grants & RLS.
-- Covers:
--   1. Preserve games when a player is deleted forever (games FKs -> ON DELETE SET NULL).
--   2. Preserve old chat messages when a player is deleted forever (sender_id -> ON DELETE SET NULL,
--      RPCs return "Deleted player" via LEFT JOIN).
--   3. Activity log tables (activity_logs, activity_rate_limits) + 90-day retention cleanup.

-- ---------------------------------------------------------------------------
-- 1. Preserve games when a player is permanently deleted
-- ---------------------------------------------------------------------------

alter table public.games alter column white_id drop not null;
alter table public.games alter column black_id drop not null;
alter table public.games alter column challenger_id drop not null;

do $$
declare
  c record;
begin
  -- Drop check constraints that assumed non-null player ids
  for c in
    select conname
    from pg_constraint
    where conrelid = 'public.games'::regclass
      and contype = 'c'
      and (
        pg_get_constraintdef(oid) ilike '%white_id <> black_id%'
        or pg_get_constraintdef(oid) ilike '%challenger_id = white_id%'
      )
  loop
    execute format('alter table public.games drop constraint %I', c.conname);
  end loop;

  -- Drop existing FKs on player columns and re-add with ON DELETE SET NULL
  for c in
    select conname, a.attname
    from pg_constraint con
    join pg_attribute a on a.attrelid = con.conrelid and a.attnum = con.conkey[1]
    where con.conrelid = 'public.games'::regclass
      and con.contype = 'f'
      and con.confrelid = 'public.profiles'::regclass
      and a.attname in ('white_id', 'black_id', 'challenger_id', 'draw_offer_by', 'abort_request_by')
  loop
    execute format('alter table public.games drop constraint %I', c.conname);
  end loop;
end $$;

alter table public.games
  add constraint games_white_id_fkey foreign key (white_id) references public.profiles (id) on delete set null,
  add constraint games_black_id_fkey foreign key (black_id) references public.profiles (id) on delete set null,
  add constraint games_challenger_id_fkey foreign key (challenger_id) references public.profiles (id) on delete set null,
  add constraint games_draw_offer_by_fkey foreign key (draw_offer_by) references public.profiles (id) on delete set null,
  add constraint games_abort_request_by_fkey foreign key (abort_request_by) references public.profiles (id) on delete set null;

alter table public.games
  add constraint games_distinct_players_chk
    check (white_id is null or black_id is null or white_id <> black_id),
  add constraint games_challenger_participant_chk
    check (challenger_id is null or challenger_id = white_id or challenger_id = black_id);

-- ---------------------------------------------------------------------------
-- 2. Preserve chat messages when a player is permanently deleted
-- ---------------------------------------------------------------------------

alter table public.chat_messages alter column sender_id drop not null;

do $$
declare
  c record;
begin
  for c in
    select conname
    from pg_constraint con
    join pg_attribute a on a.attrelid = con.conrelid and a.attnum = con.conkey[1]
    where con.conrelid = 'public.chat_messages'::regclass
      and con.contype = 'f'
      and con.confrelid = 'public.profiles'::regclass
      and a.attname = 'sender_id'
  loop
    execute format('alter table public.chat_messages drop constraint %I', c.conname);
  end loop;
end $$;

alter table public.chat_messages
  add constraint chat_messages_sender_id_fkey
    foreign key (sender_id) references public.profiles (id) on delete set null;

-- Update get_conversation_messages to LEFT JOIN profiles and show "Deleted player"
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
  where public.is_active_member()
    and cm.conversation_id = p_conversation_id
    and (c.kind = 'team' or auth.uid() in (c.user_low, c.user_high))
    and (p_before_id is null or cm.id < p_before_id)
  order by cm.id desc
  limit greatest(1, least(coalesce(p_limit, 30), 60));
$$;

revoke all on function public.get_conversation_messages(uuid, bigint, int) from public, anon;
grant execute on function public.get_conversation_messages(uuid, bigint, int) to authenticated, service_role;

-- Update get_my_chat_summary to handle deleted senders cleanly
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
        and um.id > coalesce(r.last_read_message_id, 0)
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
    order by cm.id desc
    limit 1
  ) lm on true
  left join public.profiles sp on sp.id = lm.sender_id
  order by (mc.kind = 'team') desc, coalesce(lm.created_at, '1970-01-01'::timestamptz) desc;
$$;

revoke all on function public.get_my_chat_summary() from public, anon;
grant execute on function public.get_my_chat_summary() to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. Activity log (admin read-only, Edge Function writes, 90-day retention)
-- ---------------------------------------------------------------------------

create table if not exists public.activity_logs (
  id bigserial primary key,
  event_type text not null check (event_type in ('visit', 'page_view', 'click', 'game_start', 'game_end', 'login')),
  user_id uuid references public.profiles (id) on delete set null,
  actor_label text not null default 'Visitor' check (char_length(actor_label) between 1 and 80),
  page text not null default '' check (char_length(page) <= 120),
  target text not null default '' check (char_length(target) <= 80),
  device_type text not null default '' check (char_length(device_type) <= 40),
  browser_type text not null default '' check (char_length(browser_type) <= 40),
  screen_size text not null default '' check (char_length(screen_size) <= 24),
  created_at timestamptz not null default now()
);

create index if not exists idx_activity_logs_created
  on public.activity_logs (created_at desc);

create index if not exists idx_activity_logs_event_created
  on public.activity_logs (event_type, created_at desc);

create index if not exists idx_activity_logs_page_created
  on public.activity_logs (page, created_at desc);

-- Rate limit log: hashed IP only for visitors (never raw IPs)
create table if not exists public.activity_rate_limits (
  id bigserial primary key,
  actor_key text not null,
  event_count int not null default 1,
  created_at timestamptz not null default now()
);

create index if not exists idx_activity_rate_limits_lookup
  on public.activity_rate_limits (actor_key, created_at desc);

alter table public.activity_logs enable row level security;
alter table public.activity_rate_limits enable row level security;

revoke all on public.activity_logs from public, anon, authenticated;
revoke all on sequence public.activity_logs_id_seq from public, anon, authenticated;
revoke all on public.activity_rate_limits from public, anon, authenticated;
revoke all on sequence public.activity_rate_limits_id_seq from public, anon, authenticated;

-- Only admin can read activity_logs; zero direct writes from browsers
grant select on public.activity_logs to authenticated;
grant select, insert, update, delete on public.activity_logs to service_role;
grant usage, select on sequence public.activity_logs_id_seq to service_role;
grant select, insert, update, delete on public.activity_rate_limits to service_role;
grant usage, select on sequence public.activity_rate_limits_id_seq to service_role;

drop policy if exists "activity_logs_select_admin" on public.activity_logs;
create policy "activity_logs_select_admin"
  on public.activity_logs
  for select
  to authenticated
  using (public.is_active_admin());

-- Automatic 90-day retention helper (callable by pg_cron and Edge Function)
create or replace function public.cleanup_old_activity_logs()
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  deleted_count int := 0;
begin
  delete from public.activity_logs
  where created_at < now() - interval '90 days';
  get diagnostics deleted_count = row_count;

  delete from public.activity_rate_limits
  where created_at < now() - interval '2 days';

  return deleted_count;
end;
$$;

revoke all on function public.cleanup_old_activity_logs() from public, anon, authenticated;
grant execute on function public.cleanup_old_activity_logs() to service_role;

-- Register daily pg_cron job if extension is available
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule('cleanup_activity_logs_daily')
    where exists (select 1 from cron.job where jobname = 'cleanup_activity_logs_daily');

    perform cron.schedule(
      'cleanup_activity_logs_daily',
      '0 3 * * *',
      'select public.cleanup_old_activity_logs();'
    );
  end if;
exception when others then
  -- Safe fallback: Edge Function also triggers cleanup_old_activity_logs()
  null;
end $$;
