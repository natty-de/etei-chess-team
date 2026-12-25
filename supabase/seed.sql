-- Optional Phase 1 sample data.
-- IMPORTANT: Run this ONLY after creating three sample player accounts in
-- Supabase Auth (or via the Admin page), and replace the usernames below if needed.
-- Remove sample games before going live with:
--   DELETE FROM public.games
--   WHERE pgn IN (
--     '1. e4 e5 2. Bc4 Nc6 3. Qh5 Nf6 4. Qxf7#',
--     '1. f3 e5 2. g4 Qh4#'
--   )
--   OR (end_reason = 'result_only' AND mode = 'board' AND result = '1/2-1/2');
-- Or remove the sample accounts completely from Supabase Auth.

do $$
declare
  p1 uuid;
  p2 uuid;
  p3 uuid;
begin
  select id into p1 from public.profiles where username = 'alice' and role = 'player';
  select id into p2 from public.profiles where username = 'bob' and role = 'player';
  select id into p3 from public.profiles where username = 'charlie' and role = 'player';

  if p1 is null or p2 is null or p3 is null then
    raise notice 'Skipping sample games: create player usernames alice, bob, charlie first.';
    return;
  end if;

  -- Sample 1: Scholar's Mate (1-0)
  insert into public.games (
    white_id, black_id, challenger_id, mode, status, result, end_reason, pgn, fen,
    last_move_at, created_at, finished_at
  ) values (
    p1, p2, p1, 'online', 'finished', '1-0', 'checkmate',
    '1. e4 e5 2. Bc4 Nc6 3. Qh5 Nf6 4. Qxf7#',
    'r1bqkb1r/pppp1Qpp/2n2n2/4p3/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 0 4',
    now() - interval '3 days', now() - interval '3 days', now() - interval '3 days'
  );

  -- Sample 2: Result-only on-board draw
  insert into public.games (
    white_id, black_id, challenger_id, mode, status, result, end_reason, pgn, fen,
    last_move_at, created_at, finished_at
  ) values (
    p2, p3, p2, 'board', 'finished', '1/2-1/2', 'result_only',
    '',
    'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
    now() - interval '2 days', now() - interval '2 days', now() - interval '2 days'
  );

  -- Sample 3: Fool's Mate (0-1)
  insert into public.games (
    white_id, black_id, challenger_id, mode, status, result, end_reason, pgn, fen,
    last_move_at, created_at, finished_at
  ) values (
    p3, p1, p3, 'online', 'finished', '0-1', 'checkmate',
    '1. f3 e5 2. g4 Qh4#',
    'rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3',
    now() - interval '1 day', now() - interval '1 day', now() - interval '1 day'
  );
end $$;
