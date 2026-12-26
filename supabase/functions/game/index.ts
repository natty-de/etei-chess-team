import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { Chess } from "https://esm.sh/chess.js@1.4.0";
import { corsHeaders, errorResponse, jsonResponse } from "../_shared/cors.ts";

const INITIAL_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const ABORT_TIMEOUT_MS = 24 * 60 * 60 * 1000;
const CHALLENGE_EXPIRE_MS = 10 * 60 * 1000;
const MIN_TIME_INITIAL_MS = 60 * 1000;
const MAX_TIME_INITIAL_MS = 180 * 60 * 1000;
const MAX_TIME_INCREMENT_MS = 60 * 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PROMOTIONS = new Set(["q", "r", "b", "n"]);
const RESULTS = new Set(["1-0", "0-1", "1/2-1/2"]);

interface ProfileRow {
  id: string;
  role: "admin" | "player";
  active: boolean;
  display_name: string;
}

interface GameRow {
  id: number;
  white_id: string;
  black_id: string;
  challenger_id: string;
  mode: "online" | "board";
  status:
    | "invited"
    | "active"
    | "awaiting_confirmation"
    | "finished"
    | "declined"
    | "cancelled"
    | "aborted";
  result: "1-0" | "0-1" | "1/2-1/2" | null;
  end_reason: string | null;
  pgn: string;
  fen: string;
  draw_offer_by: string | null;
  abort_request_by: string | null;
  last_move_at: string | null;
  created_at: string;
  finished_at: string | null;
  time_initial_ms: number | null;
  time_increment_ms: number | null;
  white_time_ms: number | null;
  black_time_ms: number | null;
  turn_started_at: string | null;
  updated_at?: string;
  edited_by_admin?: boolean;
  edited_at?: string | null;
  recorded_by_admin?: boolean;
}

function loadChessFromGame(game: GameRow): Chess {
  const chess = new Chess();
  if (game.pgn && game.pgn.trim().length > 0) {
    chess.loadPgn(game.pgn);
  }
  return chess;
}

function detectGameEnd(chess: Chess): { result: "1-0" | "0-1" | "1/2-1/2"; end_reason: string } | null {
  if (chess.isCheckmate()) {
    return {
      result: chess.turn() === "w" ? "0-1" : "1-0",
      end_reason: "checkmate",
    };
  }
  if (chess.isStalemate()) {
    return { result: "1/2-1/2", end_reason: "stalemate" };
  }
  if (chess.isInsufficientMaterial()) {
    return { result: "1/2-1/2", end_reason: "insufficient_material" };
  }
  if (chess.isThreefoldRepetition()) {
    return { result: "1/2-1/2", end_reason: "threefold_repetition" };
  }
  if (chess.isDrawByFiftyMoves()) {
    return { result: "1/2-1/2", end_reason: "fifty_move_rule" };
  }
  return null;
}

/**
 * Checks whether `winnerColor` has insufficient material to possibly checkmate on timeout.
 * Matches practical Lichess-style rules:
 * - Lone king cannot checkmate.
 * - K+B or K+N cannot checkmate against lone king (or same-color bishops for K+B).
 */
function winnerCannotCheckmate(chess: Chess, winnerColor: "w" | "b"): boolean {
  const loserColor: "w" | "b" = winnerColor === "w" ? "b" : "w";
  const board = chess.board();
  const winPieces: { type: string; sqColor: number }[] = [];
  const losePieces: { type: string; sqColor: number }[] = [];

  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const p = board[r][c];
      if (!p || p.type === "k") continue;
      const item = { type: p.type, sqColor: (r + c) & 1 };
      if (p.color === winnerColor) winPieces.push(item);
      else losePieces.push(item);
    }
  }

  if (winPieces.length === 0) return true;

  const hasMajorOrPawn = winPieces.some((p) => p.type === "p" || p.type === "r" || p.type === "q");
  if (hasMajorOrPawn) return false;

  // Winner has only minor pieces (B/N)
  if (winPieces.length === 1) {
    if (losePieces.length === 0) return true;
    const w = winPieces[0];
    if (w.type === "b") {
      // Only same-color bishops on the board cannot mate
      return losePieces.every((lp) => lp.type === "b" && lp.sqColor === w.sqColor);
    }
    // Single knight vs lone king was handled above; against other pieces mate is technically possible
    return false;
  }

  // Multiple bishops all on the same square color vs no mating material
  if (winPieces.every((p) => p.type === "b")) {
    const firstColor = winPieces[0].sqColor;
    if (winPieces.every((p) => p.sqColor === firstColor)) {
      if (losePieces.every((lp) => lp.type === "b" && lp.sqColor === firstColor)) {
        return true;
      }
    }
  }

  return false;
}

function parseGameId(raw: unknown): number | null {
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isInteger(n) || n <= 0) return null;
  return n;
}

function parseTimeControl(rawInitial: unknown, rawInc: unknown): {
  valid: boolean;
  initialMs: number | null;
  incrementMs: number | null;
  error?: string;
} {
  if (rawInitial === null || rawInitial === undefined || rawInitial === "") {
    return { valid: true, initialMs: null, incrementMs: null };
  }
  const initialMs = Number(rawInitial);
  const incrementMs = rawInc === null || rawInc === undefined || rawInc === "" ? 0 : Number(rawInc);

  if (!Number.isInteger(initialMs) || initialMs < MIN_TIME_INITIAL_MS || initialMs > MAX_TIME_INITIAL_MS) {
    return { valid: false, initialMs: null, incrementMs: null, error: "Initial time must be between 1 and 180 minutes." };
  }
  if (!Number.isInteger(incrementMs) || incrementMs < 0 || incrementMs > MAX_TIME_INCREMENT_MS) {
    return { valid: false, initialMs: null, incrementMs: null, error: "Increment must be between 0 and 60 seconds." };
  }
  return { valid: true, initialMs, incrementMs };
}

function computeTimeoutOutcome(
  game: GameRow,
  chess: Chess,
  nowMs: number,
): { expired: boolean; remainingMs: number; turnColor: "w" | "b" } {
  const turnColor = chess.turn();
  const baseMs = turnColor === "w" ? game.white_time_ms : game.black_time_ms;
  if (game.time_initial_ms === null || baseMs === null || !game.turn_started_at) {
    return { expired: false, remainingMs: baseMs ?? 0, turnColor };
  }
  const startedMs = Date.parse(game.turn_started_at);
  if (!Number.isFinite(startedMs)) {
    return { expired: false, remainingMs: baseMs, turnColor };
  }
  const elapsed = Math.max(0, nowMs - startedMs);
  const remainingMs = Math.max(0, baseMs - elapsed);
  return { expired: remainingMs <= 0, remainingMs, turnColor };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return errorResponse("Method not allowed.", 405);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

  if (!supabaseUrl || !supabaseAnonKey || !serviceRoleKey) {
    return errorResponse("Server is not configured.", 500);
  }

  const authHeader = req.headers.get("Authorization");
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return errorResponse("Please log in first.", 401);
  }
  const token = authHeader.slice(7).trim();

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return errorResponse("Invalid JSON body.", 400);
  }

  const authClient = createClient(supabaseUrl, supabaseAnonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const action = typeof body.action === "string" ? body.action : "";
  const preParsedGameId = parseGameId(body.game_id);

  // Verify caller JWT first
  const { data: userData, error: authError } = await authClient.auth.getUser(token);
  if (authError || !userData?.user) {
    return errorResponse("Invalid or expired session. Please log in again.", 401);
  }
  const userId = userData.user.id;

  // Fetch caller profile and target game in parallel to shave a full DB round-trip!
  const [callerRes, gameRes] = await Promise.all([
    admin
      .from("profiles")
      .select("id, role, active, display_name")
      .eq("id", userId)
      .maybeSingle<ProfileRow>(),
    preParsedGameId
      ? admin.from("games").select("*").eq("id", preParsedGameId).maybeSingle<GameRow>()
      : Promise.resolve({ data: null, error: null }),
  ]);

  const caller = callerRes.data;
  if (callerRes.error || !caller) {
    return errorResponse("Profile not found.", 403);
  }
  if (!caller.active) {
    return errorResponse("Your account has been removed.", 403);
  }
  if (caller.role !== "player") {
    return errorResponse("Only players can perform game actions.", 403);
  }

  const preloadedGame = gameRes.data ?? null;
  if (gameRes.error) {
    return errorResponse("Could not load game.", 500);
  }

  async function hasBusyGame(playerId: string): Promise<boolean> {
    const { data, error } = await admin
      .from("games")
      .select("id")
      .in("status", ["active", "awaiting_confirmation"])
      .or(`white_id.eq.${playerId},black_id.eq.${playerId}`)
      .limit(1);
    if (error) throw new Error("Could not check active games.");
    return (data?.length ?? 0) > 0;
  }

  function isParticipant(game: GameRow): boolean {
    return game.white_id === userId || game.black_id === userId;
  }

  async function finalizeTimeout(game: GameRow, chess: Chess, turnColor: "w" | "b", nowIso: string) {
    const winnerColor: "w" | "b" = turnColor === "w" ? "b" : "w";
    const isDraw = winnerCannotCheckmate(chess, winnerColor);
    const patch: Record<string, unknown> = {
      status: "finished",
      result: isDraw ? "1/2-1/2" : winnerColor === "w" ? "1-0" : "0-1",
      end_reason: isDraw ? "timeout_draw" : "timeout",
      white_time_ms: turnColor === "w" ? 0 : game.white_time_ms,
      black_time_ms: turnColor === "b" ? 0 : game.black_time_ms,
      turn_started_at: null,
      draw_offer_by: null,
      abort_request_by: null,
      finished_at: nowIso,
    };

    const { data: updated, error } = await admin
      .from("games")
      .update(patch)
      .eq("id", game.id)
      .eq("status", "active")
      .eq("fen", game.fen)
      .select()
      .maybeSingle<GameRow>();

    if (error) return errorResponse("Could not finalize timeout.", 500);
    if (!updated) {
      const { data: fresh } = await admin.from("games").select("*").eq("id", game.id).maybeSingle<GameRow>();
      return jsonResponse({ game: fresh ?? game, flagged: false, server_now: nowIso });
    }
    return jsonResponse({ game: updated, flagged: true, server_now: nowIso });
  }

  try {
    switch (action) {
      case "challenge": {
        const opponentId = typeof body.opponent_id === "string" ? body.opponent_id.trim() : "";
        const mode = body.mode === "online" || body.mode === "board" ? body.mode : null;

        if (!UUID_RE.test(opponentId)) {
          return errorResponse("Please choose a valid opponent.");
        }
        if (opponentId === userId) {
          return errorResponse("You cannot challenge yourself.");
        }
        if (!mode) {
          return errorResponse("Please choose a game mode.");
        }

        const tc =
          mode === "online"
            ? parseTimeControl(body.time_initial_ms, body.time_increment_ms)
            : { valid: true, initialMs: null, incrementMs: null };
        if (!tc.valid) {
          return errorResponse(tc.error || "Invalid time control.");
        }

        // Run opponent check, busy check, and duplicate invite check in parallel
        const [oppRes, busy, inviteRes] = await Promise.all([
          admin
            .from("profiles")
            .select("id, role, active")
            .eq("id", opponentId)
            .maybeSingle<ProfileRow>(),
          hasBusyGame(userId),
          admin
            .from("games")
            .select("id, created_at")
            .eq("status", "invited")
            .or(
              `and(white_id.eq.${userId},black_id.eq.${opponentId}),and(white_id.eq.${opponentId},black_id.eq.${userId})`,
            )
            .limit(5),
        ]);

        const opponent = oppRes.data;
        if (!opponent || !opponent.active || opponent.role !== "player") {
          return errorResponse("That opponent is not available.");
        }
        if (busy) {
          return errorResponse("Finish or confirm your current game before sending a new challenge.", 409);
        }
        const nowMs = Date.now();
        const freshInvites = (inviteRes.data ?? []).filter((inv) => {
          const created = Date.parse(inv.created_at);
          return !Number.isFinite(created) || nowMs - created < CHALLENGE_EXPIRE_MS;
        });
        const expiredInviteIds = (inviteRes.data ?? [])
          .filter((inv) => !freshInvites.includes(inv))
          .map((inv) => inv.id);
        if (expiredInviteIds.length > 0) {
          await admin
            .from("games")
            .update({ status: "cancelled", end_reason: "expired", finished_at: new Date(nowMs).toISOString() })
            .in("id", expiredInviteIds)
            .eq("status", "invited");
        }
        if (freshInvites.length > 0) {
          return errorResponse("There is already a pending challenge between you two.", 409);
        }

        const { data: inserted, error: insertError } = await admin
          .from("games")
          .insert({
            white_id: userId,
            black_id: opponentId,
            challenger_id: userId,
            mode,
            status: "invited",
            fen: INITIAL_FEN,
            pgn: "",
            time_initial_ms: tc.initialMs,
            time_increment_ms: tc.initialMs !== null ? tc.incrementMs : null,
            white_time_ms: tc.initialMs,
            black_time_ms: tc.initialMs,
            turn_started_at: null,
          })
          .select()
          .single<GameRow>();

        if (insertError) {
          return errorResponse("Could not create challenge.", 500);
        }
        return jsonResponse({ game: inserted, server_now: new Date().toISOString() });
      }

      case "accept": {
        if (!preParsedGameId) return errorResponse("Invalid game ID.");
        const game = preloadedGame;
        if (!game) return errorResponse("Game not found.", 404);
        if (!isParticipant(game) || game.challenger_id === userId) {
          return errorResponse("Only the challenged player can accept.", 403);
        }
        if (game.status !== "invited") {
          return errorResponse("This challenge is no longer open.", 409);
        }
        const createdMs = Date.parse(game.created_at);
        if (Number.isFinite(createdMs) && Date.now() - createdMs >= CHALLENGE_EXPIRE_MS) {
          await admin
            .from("games")
            .update({ status: "cancelled", end_reason: "expired", finished_at: new Date().toISOString() })
            .eq("id", preParsedGameId)
            .eq("status", "invited");
          return errorResponse("This challenge has expired (10 minute limit).", 409);
        }

        const otherId = game.white_id === userId ? game.black_id : game.white_id;
        const [otherRes, myBusy, otherBusy] = await Promise.all([
          admin.from("profiles").select("id, role, active").eq("id", otherId).maybeSingle<ProfileRow>(),
          hasBusyGame(userId),
          hasBusyGame(otherId),
        ]);

        const otherProfile = otherRes.data;
        if (!otherProfile || !otherProfile.active || otherProfile.role !== "player") {
          return errorResponse("The challenger is no longer active.", 409);
        }
        if (myBusy) {
          return errorResponse("Finish or confirm your current game before accepting.", 409);
        }
        if (otherBusy) {
          return errorResponse("Your opponent already has an active game.", 409);
        }

        const rand = new Uint32Array(1);
        crypto.getRandomValues(rand);
        const challengerIsWhite = (rand[0] & 1) === 0;
        const whiteId = challengerIsWhite ? game.challenger_id : userId;
        const blackId = challengerIsWhite ? userId : game.challenger_id;
        const nowIso = new Date().toISOString();

        const { data: updated, error } = await admin
          .from("games")
          .update({
            white_id: whiteId,
            black_id: blackId,
            status: "active",
            fen: INITIAL_FEN,
            pgn: "",
            last_move_at: nowIso,
            white_time_ms: game.time_initial_ms,
            black_time_ms: game.time_initial_ms,
            turn_started_at: null, // Clocks start AFTER White's first move
          })
          .eq("id", preParsedGameId)
          .eq("status", "invited")
          .select()
          .maybeSingle<GameRow>();

        if (error) return errorResponse("Could not accept challenge.", 500);
        if (!updated) return errorResponse("This challenge was already updated.", 409);
        return jsonResponse({ game: updated, server_now: nowIso });
      }

      case "decline": {
        if (!preParsedGameId) return errorResponse("Invalid game ID.");
        const game = preloadedGame;
        if (!game) return errorResponse("Game not found.", 404);
        if (!isParticipant(game) || game.challenger_id === userId) {
          return errorResponse("Only the challenged player can decline.", 403);
        }
        if (game.status !== "invited") {
          return errorResponse("This challenge is no longer open.", 409);
        }

        const { data: updated, error } = await admin
          .from("games")
          .update({
            status: "declined",
            finished_at: new Date().toISOString(),
          })
          .eq("id", preParsedGameId)
          .eq("status", "invited")
          .select()
          .maybeSingle<GameRow>();

        if (error) return errorResponse("Could not decline challenge.", 500);
        if (!updated) return errorResponse("This challenge was already updated.", 409);
        return jsonResponse({ game: updated });
      }

      case "cancel": {
        if (!preParsedGameId) return errorResponse("Invalid game ID.");
        const game = preloadedGame;
        if (!game) return errorResponse("Game not found.", 404);
        if (game.challenger_id !== userId) {
          return errorResponse("Only the challenger can cancel.", 403);
        }
        if (game.status !== "invited") {
          return errorResponse("This challenge is no longer open.", 409);
        }

        const { data: updated, error } = await admin
          .from("games")
          .update({
            status: "cancelled",
            finished_at: new Date().toISOString(),
          })
          .eq("id", preParsedGameId)
          .eq("status", "invited")
          .select()
          .maybeSingle<GameRow>();

        if (error) return errorResponse("Could not cancel challenge.", 500);
        if (!updated) return errorResponse("This challenge was already updated.", 409);
        return jsonResponse({ game: updated });
      }

      case "check_timeout": {
        if (!preParsedGameId) return errorResponse("Invalid game ID.");
        const game = preloadedGame;
        if (!game) return errorResponse("Game not found.", 404);
        if (!isParticipant(game)) return errorResponse("Not your game.", 403);

        const nowMs = Date.now();
        const nowIso = new Date(nowMs).toISOString();

        if (game.status !== "active" || game.mode !== "online" || game.time_initial_ms === null || !game.turn_started_at) {
          return jsonResponse({ game, flagged: false, server_now: nowIso });
        }

        const chess = loadChessFromGame(game);
        const clock = computeTimeoutOutcome(game, chess, nowMs);
        if (!clock.expired) {
          return jsonResponse({ game, flagged: false, server_now: nowIso });
        }

        return await finalizeTimeout(game, chess, clock.turnColor, nowIso);
      }

      case "move": {
        const from = typeof body.from === "string" ? body.from.trim() : "";
        const to = typeof body.to === "string" ? body.to.trim() : "";
        const promotion = typeof body.promotion === "string" ? body.promotion.trim() : undefined;
        const expectedFen = typeof body.expected_fen === "string" ? body.expected_fen : "";

        if (!preParsedGameId) return errorResponse("Invalid game ID.");
        if (!from || !to) return errorResponse("Missing move squares.");
        if (!expectedFen) return errorResponse("Missing expected board state.");
        if (promotion !== undefined && !PROMOTIONS.has(promotion)) {
          return errorResponse("Invalid promotion piece.");
        }

        const game = preloadedGame;
        if (!game) return errorResponse("Game not found.", 404);
        if (!isParticipant(game)) return errorResponse("Not your game.", 403);
        if (game.status !== "active") {
          return errorResponse("This game is not active.", 409);
        }
        if (game.fen !== expectedFen) {
          return errorResponse("Game state changed. Refresh and try again.", 409);
        }

        const chess = loadChessFromGame(game);
        if (chess.fen() !== game.fen) {
          return errorResponse("Stored game state is out of sync.", 500);
        }

        const moverColor = chess.turn();
        const plyBefore = chess.history().length;

        if (game.mode === "online") {
          const turnPlayerId = moverColor === "w" ? game.white_id : game.black_id;
          if (turnPlayerId !== userId) {
            return errorResponse("It is not your turn.", 403);
          }
        } else {
          if (game.challenger_id !== userId) {
            return errorResponse("Only the challenger records moves for an on-board game.", 403);
          }
        }

        const nowMs = Date.now();
        const nowIso = new Date(nowMs).toISOString();

        // Check clock BEFORE accepting the move (online timed games only)
        let nextWhiteTimeMs = game.white_time_ms;
        let nextBlackTimeMs = game.black_time_ms;
        let nextTurnStartedAt: string | null = game.turn_started_at;

        if (game.mode === "online" && game.time_initial_ms !== null) {
          if (plyBefore === 0) {
            // Clocks start AFTER White's first move (no time deducted from White).
            nextWhiteTimeMs = game.white_time_ms ?? game.time_initial_ms;
            nextBlackTimeMs = game.black_time_ms ?? game.time_initial_ms;
            nextTurnStartedAt = nowIso;
          } else {
            const clock = computeTimeoutOutcome(game, chess, nowMs);
            if (clock.expired) {
              return await finalizeTimeout(game, chess, moverColor, nowIso);
            }
            const inc = game.time_increment_ms ?? 0;
            const afterMoveMs = clock.remainingMs + inc;
            if (moverColor === "w") nextWhiteTimeMs = afterMoveMs;
            else nextBlackTimeMs = afterMoveMs;
            nextTurnStartedAt = nowIso;
          }
        }

        let moveResult;
        try {
          moveResult = chess.move(promotion ? { from, to, promotion } : { from, to });
        } catch {
          moveResult = null;
        }
        if (!moveResult) {
          return errorResponse("Illegal move.", 400);
        }

        const ending = detectGameEnd(chess);
        const patch: Record<string, unknown> = {
          fen: chess.fen(),
          pgn: chess.pgn(),
          last_move_at: nowIso,
          draw_offer_by: null,
          abort_request_by: null,
        };

        if (game.mode === "online" && game.time_initial_ms !== null) {
          patch.white_time_ms = nextWhiteTimeMs;
          patch.black_time_ms = nextBlackTimeMs;
          patch.turn_started_at = ending ? null : nextTurnStartedAt;
        }

        if (ending) {
          patch.result = ending.result;
          patch.end_reason = ending.end_reason;
          if (game.mode === "online") {
            patch.status = "finished";
            patch.finished_at = nowIso;
          } else {
            patch.status = "awaiting_confirmation";
            patch.finished_at = null;
          }
        } else if (game.end_reason === "rejected_by_opponent") {
          patch.end_reason = null;
        }

        const { data: updated, error } = await admin
          .from("games")
          .update(patch)
          .eq("id", preParsedGameId)
          .eq("status", "active")
          .eq("fen", expectedFen)
          .select()
          .maybeSingle<GameRow>();

        if (error) return errorResponse("Could not save move.", 500);
        if (!updated) {
          return errorResponse("Game state changed. Refresh and try again.", 409);
        }
        return jsonResponse({ game: updated, server_now: nowIso });
      }

      case "undo": {
        const expectedFen = typeof body.expected_fen === "string" ? body.expected_fen : "";
        if (!preParsedGameId) return errorResponse("Invalid game ID.");
        if (!expectedFen) return errorResponse("Missing expected board state.");

        const game = preloadedGame;
        if (!game) return errorResponse("Game not found.", 404);
        if (game.mode !== "board") {
          return errorResponse("Undo is only allowed in on-board mode.", 403);
        }
        if (game.challenger_id !== userId) {
          return errorResponse("Only the challenger can undo moves.", 403);
        }
        if (game.status !== "active") {
          return errorResponse("This game is not active.", 409);
        }
        if (game.fen !== expectedFen) {
          return errorResponse("Game state changed. Refresh and try again.", 409);
        }

        const chess = loadChessFromGame(game);
        const undone = chess.undo();
        if (!undone) {
          return errorResponse("No moves to undo.", 400);
        }

        const nowIso = new Date().toISOString();
        const { data: updated, error } = await admin
          .from("games")
          .update({
            fen: chess.fen(),
            pgn: chess.pgn(),
            last_move_at: nowIso,
            result: null,
          })
          .eq("id", preParsedGameId)
          .eq("status", "active")
          .eq("fen", expectedFen)
          .select()
          .maybeSingle<GameRow>();

        if (error) return errorResponse("Could not undo move.", 500);
        if (!updated) return errorResponse("Game state changed. Refresh and try again.", 409);
        return jsonResponse({ game: updated, server_now: nowIso });
      }

      case "resign": {
        if (!preParsedGameId) return errorResponse("Invalid game ID.");
        const game = preloadedGame;
        if (!game) return errorResponse("Game not found.", 404);
        if (!isParticipant(game)) return errorResponse("Not your game.", 403);
        if (game.status !== "active") return errorResponse("This game is not active.", 409);

        const nowIso = new Date().toISOString();
        if (game.mode === "online") {
          const result: "1-0" | "0-1" = game.white_id === userId ? "0-1" : "1-0";
          const { data: updated, error } = await admin
            .from("games")
            .update({
              status: "finished",
              result,
              end_reason: "resignation",
              draw_offer_by: null,
              abort_request_by: null,
              turn_started_at: null,
              finished_at: nowIso,
            })
            .eq("id", preParsedGameId)
            .eq("status", "active")
            .select()
            .maybeSingle<GameRow>();

          if (error) return errorResponse("Could not resign.", 500);
          if (!updated) return errorResponse("Game state changed.", 409);
          return jsonResponse({ game: updated, server_now: nowIso });
        }

        if (game.challenger_id !== userId) {
          return errorResponse("Only the challenger records an on-board game.", 403);
        }
        const side = body.side === "white" || body.side === "black" ? body.side : null;
        if (!side) return errorResponse("Specify whether white or black resigned.");

        const result: "1-0" | "0-1" = side === "white" ? "0-1" : "1-0";
        const { data: updated, error } = await admin
          .from("games")
          .update({
            status: "awaiting_confirmation",
            result,
            end_reason: "resignation",
            finished_at: null,
          })
          .eq("id", preParsedGameId)
          .eq("status", "active")
          .select()
          .maybeSingle<GameRow>();

        if (error) return errorResponse("Could not record resignation.", 500);
        if (!updated) return errorResponse("Game state changed.", 409);
        return jsonResponse({ game: updated, server_now: nowIso });
      }

      case "offer_draw": {
        if (!preParsedGameId) return errorResponse("Invalid game ID.");
        const game = preloadedGame;
        if (!game) return errorResponse("Game not found.", 404);
        if (game.mode !== "online") return errorResponse("Use the Draw button in on-board mode.");
        if (!isParticipant(game)) return errorResponse("Not your game.", 403);
        if (game.status !== "active") return errorResponse("This game is not active.", 409);
        if (game.draw_offer_by === userId) {
          return errorResponse("You already offered a draw.", 409);
        }
        if (game.draw_offer_by) {
          return errorResponse("Your opponent already offered a draw. Accept or decline it.", 409);
        }

        const { data: updated, error } = await admin
          .from("games")
          .update({ draw_offer_by: userId })
          .eq("id", preParsedGameId)
          .eq("status", "active")
          .is("draw_offer_by", null)
          .select()
          .maybeSingle<GameRow>();

        if (error) return errorResponse("Could not offer draw.", 500);
        if (!updated) return errorResponse("Game state changed.", 409);
        return jsonResponse({ game: updated, server_now: new Date().toISOString() });
      }

      case "respond_draw": {
        const accept = Boolean(body.accept);
        if (!preParsedGameId) return errorResponse("Invalid game ID.");
        const game = preloadedGame;
        if (!game) return errorResponse("Game not found.", 404);
        if (game.mode !== "online") return errorResponse("Invalid mode for this action.");
        if (!isParticipant(game)) return errorResponse("Not your game.", 403);
        if (game.status !== "active") return errorResponse("This game is not active.", 409);
        if (!game.draw_offer_by || game.draw_offer_by === userId) {
          return errorResponse("No draw offer from your opponent to answer.", 409);
        }

        const nowIso = new Date().toISOString();
        const patch = accept
          ? {
            status: "finished",
            result: "1/2-1/2",
            end_reason: "agreement",
            draw_offer_by: null,
            abort_request_by: null,
            turn_started_at: null,
            finished_at: nowIso,
          }
          : { draw_offer_by: null };

        const { data: updated, error } = await admin
          .from("games")
          .update(patch)
          .eq("id", preParsedGameId)
          .eq("status", "active")
          .eq("draw_offer_by", game.draw_offer_by)
          .select()
          .maybeSingle<GameRow>();

        if (error) return errorResponse("Could not respond to draw offer.", 500);
        if (!updated) return errorResponse("Game state changed.", 409);
        return jsonResponse({ game: updated, server_now: nowIso });
      }

      case "request_abort": {
        if (!preParsedGameId) return errorResponse("Invalid game ID.");
        const game = preloadedGame;
        if (!game) return errorResponse("Game not found.", 404);
        if (game.mode !== "online") return errorResponse("Invalid mode for this action.");
        if (!isParticipant(game)) return errorResponse("Not your game.", 403);
        if (game.status !== "active") return errorResponse("This game is not active.", 409);
        if (game.abort_request_by === userId) {
          return errorResponse("You already requested an abort.", 409);
        }
        if (game.abort_request_by) {
          return errorResponse("Your opponent already requested an abort. Accept or decline it.", 409);
        }

        const { data: updated, error } = await admin
          .from("games")
          .update({ abort_request_by: userId })
          .eq("id", preParsedGameId)
          .eq("status", "active")
          .is("abort_request_by", null)
          .select()
          .maybeSingle<GameRow>();

        if (error) return errorResponse("Could not request abort.", 500);
        if (!updated) return errorResponse("Game state changed.", 409);
        return jsonResponse({ game: updated, server_now: new Date().toISOString() });
      }

      case "respond_abort": {
        const accept = Boolean(body.accept);
        if (!preParsedGameId) return errorResponse("Invalid game ID.");
        const game = preloadedGame;
        if (!game) return errorResponse("Game not found.", 404);
        if (game.mode !== "online") return errorResponse("Invalid mode for this action.");
        if (!isParticipant(game)) return errorResponse("Not your game.", 403);
        if (game.status !== "active") return errorResponse("This game is not active.", 409);
        if (!game.abort_request_by || game.abort_request_by === userId) {
          return errorResponse("No abort request from your opponent to answer.", 409);
        }

        const nowIso = new Date().toISOString();
        const patch = accept
          ? {
            status: "aborted",
            result: null,
            end_reason: "aborted_agreement",
            draw_offer_by: null,
            abort_request_by: null,
            turn_started_at: null,
            finished_at: nowIso,
          }
          : { abort_request_by: null };

        const { data: updated, error } = await admin
          .from("games")
          .update(patch)
          .eq("id", preParsedGameId)
          .eq("status", "active")
          .eq("abort_request_by", game.abort_request_by)
          .select()
          .maybeSingle<GameRow>();

        if (error) return errorResponse("Could not respond to abort request.", 500);
        if (!updated) return errorResponse("Game state changed.", 409);
        return jsonResponse({ game: updated, server_now: nowIso });
      }

      case "claim_abort": {
        if (!preParsedGameId) return errorResponse("Invalid game ID.");
        const game = preloadedGame;
        if (!game) return errorResponse("Game not found.", 404);
        if (game.mode !== "online") return errorResponse("Invalid mode for this action.");
        if (!isParticipant(game)) return errorResponse("Not your game.", 403);
        if (game.status !== "active") return errorResponse("This game is not active.", 409);

        const chess = loadChessFromGame(game);
        const turnPlayerId = chess.turn() === "w" ? game.white_id : game.black_id;
        if (turnPlayerId === userId) {
          return errorResponse("You cannot abort while it is your own turn.", 403);
        }

        const refTime = Date.parse(game.last_move_at ?? game.created_at);
        if (Date.now() - refTime < ABORT_TIMEOUT_MS) {
          return errorResponse("You can only abort after 24 hours without a move.", 409);
        }

        const nowIso = new Date().toISOString();
        const { data: updated, error } = await admin
          .from("games")
          .update({
            status: "aborted",
            result: null,
            end_reason: "aborted_timeout",
            draw_offer_by: null,
            abort_request_by: null,
            turn_started_at: null,
            finished_at: nowIso,
          })
          .eq("id", preParsedGameId)
          .eq("status", "active")
          .eq("fen", game.fen)
          .select()
          .maybeSingle<GameRow>();

        if (error) return errorResponse("Could not abort game.", 500);
        if (!updated) return errorResponse("Game state changed.", 409);
        return jsonResponse({ game: updated, server_now: nowIso });
      }

      case "submit_board_result": {
        const result = typeof body.result === "string" ? body.result : "";
        const resultOnly = body.result_only === true;
        if (!preParsedGameId) return errorResponse("Invalid game ID.");
        if (!RESULTS.has(result)) return errorResponse("Invalid result.");

        const game = preloadedGame;
        if (!game) return errorResponse("Game not found.", 404);
        if (game.mode !== "board") return errorResponse("Only valid for on-board games.");
        if (game.challenger_id !== userId) {
          return errorResponse("Only the challenger can submit the result.", 403);
        }
        if (game.status !== "active") return errorResponse("This game is not active.", 409);

        const patch: Record<string, unknown> = {
          status: "awaiting_confirmation",
          result,
          finished_at: null,
        };

        if (resultOnly) {
          patch.pgn = "";
          patch.fen = INITIAL_FEN;
          patch.end_reason = "result_only";
        } else {
          if (result !== "1/2-1/2") {
            return errorResponse("Use resign buttons or result-only mode for decisive results.");
          }
          patch.end_reason = "agreement";
        }

        const { data: updated, error } = await admin
          .from("games")
          .update(patch)
          .eq("id", preParsedGameId)
          .eq("status", "active")
          .select()
          .maybeSingle<GameRow>();

        if (error) return errorResponse("Could not submit result.", 500);
        if (!updated) return errorResponse("Game state changed.", 409);
        return jsonResponse({ game: updated });
      }

      case "confirm_result": {
        const accept = Boolean(body.accept);
        if (!preParsedGameId) return errorResponse("Invalid game ID.");
        const game = preloadedGame;
        if (!game) return errorResponse("Game not found.", 404);
        if (game.mode !== "board") return errorResponse("Invalid mode for this action.");
        if (!isParticipant(game) || game.challenger_id === userId) {
          return errorResponse("Only the opponent can confirm or reject the result.", 403);
        }
        if (game.status !== "awaiting_confirmation") {
          return errorResponse("This game is not awaiting confirmation.", 409);
        }

        const nowIso = new Date().toISOString();
        const patch = accept
          ? {
            status: "finished",
            finished_at: nowIso,
          }
          : {
            status: "active",
            result: null,
            end_reason: "rejected_by_opponent",
            finished_at: null,
          };

        const { data: updated, error } = await admin
          .from("games")
          .update(patch)
          .eq("id", preParsedGameId)
          .eq("status", "awaiting_confirmation")
          .select()
          .maybeSingle<GameRow>();

        if (error) return errorResponse("Could not save confirmation.", 500);
        if (!updated) return errorResponse("Game state changed.", 409);
        return jsonResponse({ game: updated, server_now: nowIso });
      }

      case "discard_game": {
        if (!preParsedGameId) return errorResponse("Invalid game ID.");
        const game = preloadedGame;
        if (!game) return errorResponse("Game not found.", 404);
        if (game.mode !== "board") return errorResponse("Invalid mode for this action.");
        if (game.challenger_id !== userId) {
          return errorResponse("Only the challenger can discard this game.", 403);
        }
        if (game.status !== "active") return errorResponse("This game is not active.", 409);

        const nowIso = new Date().toISOString();
        const { data: updated, error } = await admin
          .from("games")
          .update({
            status: "aborted",
            result: null,
            end_reason: "discarded",
            finished_at: nowIso,
          })
          .eq("id", preParsedGameId)
          .eq("status", "active")
          .select()
          .maybeSingle<GameRow>();

        if (error) return errorResponse("Could not discard game.", 500);
        if (!updated) return errorResponse("Game state changed.", 409);
        return jsonResponse({ game: updated, server_now: nowIso });
      }

      default:
        return errorResponse("Unknown action.", 400);
    }
  } catch (err) {
    console.error("game function error:", err);
    return errorResponse("Unexpected server error.", 500);
  }
});
