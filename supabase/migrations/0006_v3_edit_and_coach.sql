-- Chess Team Web: Wave 2 Fixes & Wave 3 (AI Coach) additive migration
-- Backward compatible with v1, v2, Wave 1, and Wave 2.
-- Auto-grant is OFF: explicit grants and RLS on every new table/column.

-- ---------------------------------------------------------------------------
-- 1. Wave 2 Fix: Message editing (1-hour window enforced server-side)
-- ---------------------------------------------------------------------------

alter table public.chat_messages
  add column if not exists edited_at timestamptz;

-- Replace RPC to include edited_at in returned rows
drop function if exists public.get_conversation_messages(uuid, bigint, int);

create function public.get_conversation_messages(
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
    p.display_name as sender_name,
    p.active as sender_active,
    case when cm.deleted_at is not null then '' else cm.body end as body,
    cm.deleted_at,
    cm.edited_at,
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
-- 2. Wave 3: AI Coach rate-limit usage log (strictly server-side only)
-- ---------------------------------------------------------------------------

create table if not exists public.coach_usage (
  id bigserial primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now()
);

create index if not exists idx_coach_usage_user_created
  on public.coach_usage (user_id, created_at desc);

alter table public.coach_usage enable row level security;

revoke all on public.coach_usage from public, anon, authenticated;
revoke all on sequence public.coach_usage_id_seq from public, anon, authenticated;

grant select, insert, update, delete on public.coach_usage to service_role;
grant usage, select on sequence public.coach_usage_id_seq to service_role;
