-- Chess Team Web: Wave 1 fixes additive migration
-- Adds per-account game options (board/engine/play preferences) as jsonb.
-- Backward compatible with v1, v2, and v3 Wave 1.

alter table public.user_preferences
  add column if not exists game_options jsonb not null default '{}'::jsonb;
