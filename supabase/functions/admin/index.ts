import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { Chess } from "https://esm.sh/chess.js@1.4.0";
import { corsHeaders, errorResponse, jsonResponse } from "../_shared/cors.ts";

const INITIAL_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const USERNAME_RE = /^[a-z0-9_]{3,24}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RESULTS = new Set(["1-0", "0-1", "1/2-1/2"]);
const MIN_TIME_INITIAL_MS = 60 * 1000;
const MAX_TIME_INITIAL_MS = 180 * 60 * 1000;
const MAX_TIME_INCREMENT_MS = 60 * 1000;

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

function validateAndNormalizePgn(rawPgn: string): { valid: boolean; pgn: string; fen: string; chess?: Chess; error?: string } {
  const trimmed = rawPgn.trim();
  if (!trimmed) {
    return { valid: true, pgn: "", fen: INITIAL_FEN };
  }
  const chess = new Chess();
  try {
    chess.loadPgn(trimmed);
  } catch {
    return { valid: false, pgn: "", fen: INITIAL_FEN, error: "Invalid PGN or illegal move sequence." };
  }
  const moves = chess.history();
  if (moves.length === 0) {
    return { valid: true, pgn: "", fen: INITIAL_FEN };
  }
  // Rebuild clean movetext without arbitrary pasted headers
  const clean = new Chess();
  for (const san of moves) {
    const ok = clean.move(san);
    if (!ok) {
      return { valid: false, pgn: "", fen: INITIAL_FEN, error: `Illegal move: ${san}` };
    }
  }
  return { valid: true, pgn: clean.pgn(), fen: clean.fen(), chess: clean };
}

function detectEndReasonFromChess(chess: Chess | undefined, fallback: string): string {
  if (!chess) return fallback;
  if (chess.isCheckmate()) return "checkmate";
  if (chess.isStalemate()) return "stalemate";
  if (chess.isInsufficientMaterial()) return "insufficient_material";
  if (chess.isThreefoldRepetition()) return "threefold_repetition";
  if (chess.isDrawByFiftyMoves()) return "fifty_move_rule";
  return fallback;
}

function parseFinishedDate(raw: unknown): string {
  if (typeof raw === "string" && raw.trim().length > 0) {
    // Support YYYY-MM-DD or full ISO string
    const str = raw.trim();
    const parsed = /^\d{4}-\d{2}-\d{2}$/.test(str)
      ? Date.parse(`${str}T12:00:00Z`)
      : Date.parse(str);
    if (Number.isFinite(parsed)) {
      return new Date(parsed).toISOString();
    }
  }
  return new Date().toISOString();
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
  const emailDomain = Deno.env.get("EMAIL_DOMAIN") || "team.example.com";

  if (!supabaseUrl || !supabaseAnonKey || !serviceRoleKey) {
    return errorResponse("Server is not configured.", 500);
  }

  const authHeader = req.headers.get("Authorization");
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return errorResponse("Please log in first.", 401);
  }
  const token = authHeader.slice(7).trim();

  const authClient = createClient(supabaseUrl, supabaseAnonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: userData, error: authError } = await authClient.auth.getUser(token);
  if (authError || !userData?.user) {
    return errorResponse("Invalid or expired session. Please log in again.", 401);
  }

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: caller, error: callerError } = await admin
    .from("profiles")
    .select("id, role, active")
    .eq("id", userData.user.id)
    .maybeSingle();

  if (callerError || !caller || !caller.active || caller.role !== "admin") {
    return errorResponse("Admin access required.", 403);
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return errorResponse("Invalid JSON body.", 400);
  }

  const action = typeof body.action === "string" ? body.action : "";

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

  try {
    switch (action) {
      case "list": {
        const { data: players, error } = await admin
          .from("profiles")
          .select("id, username, display_name, bio, role, active, created_at")
          .order("active", { ascending: false })
          .order("role", { ascending: true })
          .order("display_name", { ascending: true });

        if (error) return errorResponse("Could not load players.", 500);
        return jsonResponse({ players: players ?? [] });
      }

      case "list_games": {
        const { data: games, error } = await admin
          .from("games")
          .select("*")
          .order("created_at", { ascending: false })
          .limit(200);

        if (error) return errorResponse("Could not load games.", 500);
        return jsonResponse({ games: games ?? [] });
      }

      case "add": {
        const username = typeof body.username === "string" ? body.username.trim().toLowerCase() : "";
        const displayName = typeof body.display_name === "string" ? body.display_name.trim() : "";
        const password = typeof body.password === "string" ? body.password : "";

        if (!USERNAME_RE.test(username)) {
          return errorResponse(
            "Username must be 3–24 characters: lowercase letters, numbers, and underscore only.",
          );
        }
        if (displayName.length < 1 || displayName.length > 60) {
          return errorResponse("Display name must be between 1 and 60 characters.");
        }
        if (password.length < 6) {
          return errorResponse("Starting password must be at least 6 characters.");
        }

        const { data: existing } = await admin
          .from("profiles")
          .select("id, username, display_name, role, active")
          .eq("username", username)
          .maybeSingle();

        if (existing) {
          if (!existing.active && existing.role === "player") {
            return jsonResponse(
              {
                error: "That username belongs to a removed player.",
                removed_player: {
                  id: existing.id,
                  username: existing.username,
                  display_name: existing.display_name,
                },
              },
              409,
            );
          }
          return errorResponse("That username is already taken.", 409);
        }

        const email = `${username}@${emailDomain}`;
        const { data: createdAuth, error: createAuthError } = await admin.auth.admin.createUser({
          email,
          password,
          email_confirm: true,
        });

        if (createAuthError || !createdAuth?.user) {
          return errorResponse(createAuthError?.message || "Could not create login account.", 400);
        }

        const newUserId = createdAuth.user.id;
        const { data: profile, error: profileError } = await admin
          .from("profiles")
          .insert({
            id: newUserId,
            username,
            display_name: displayName,
            bio: "",
            role: "player",
            active: true,
          })
          .select("id, username, display_name, bio, role, active, created_at")
          .single();

        if (profileError) {
          await admin.auth.admin.deleteUser(newUserId);
          return errorResponse("Could not create player profile.", 500);
        }

        return jsonResponse({ player: profile });
      }

      case "remove": {
        const playerId = typeof body.player_id === "string" ? body.player_id.trim() : "";
        if (!UUID_RE.test(playerId)) return errorResponse("Invalid player ID.");
        if (playerId === caller.id) {
          return errorResponse("You cannot remove your own admin account.", 400);
        }

        const { data: target, error: targetError } = await admin
          .from("profiles")
          .select("id, role, active, display_name")
          .eq("id", playerId)
          .maybeSingle();

        if (targetError || !target) return errorResponse("Player not found.", 404);
        if (target.role !== "player") return errorResponse("Only player accounts can be removed here.", 400);
        if (!target.active) return errorResponse("This player is already removed.", 409);

        const { error: updateProfileError } = await admin
          .from("profiles")
          .update({ active: false })
          .eq("id", playerId);

        if (updateProfileError) return errorResponse("Could not deactivate player.", 500);

        const nowIso = new Date().toISOString();
        await Promise.all([
          admin.auth.admin.updateUserById(playerId, { ban_duration: "876600h" }),
          admin
            .from("games")
            .update({
              status: "cancelled",
              end_reason: "player_removed",
              draw_offer_by: null,
              abort_request_by: null,
              turn_started_at: null,
              finished_at: nowIso,
            })
            .in("status", ["invited", "active", "awaiting_confirmation"])
            .or(`white_id.eq.${playerId},black_id.eq.${playerId}`),
        ]);

        return jsonResponse({ removed: true, player_id: playerId });
      }

      case "restore": {
        const playerId = typeof body.player_id === "string" ? body.player_id.trim() : "";
        if (!UUID_RE.test(playerId)) return errorResponse("Invalid player ID.");

        const { data: target, error: targetError } = await admin
          .from("profiles")
          .select("id, role, active, display_name")
          .eq("id", playerId)
          .maybeSingle();

        if (targetError || !target) return errorResponse("Player not found.", 404);
        if (target.role !== "player") return errorResponse("Only player accounts can be restored here.", 400);
        if (target.active) return errorResponse("This player is already active.", 409);

        const { error: updErr } = await admin
          .from("profiles")
          .update({ active: true })
          .eq("id", playerId);
        if (updErr) return errorResponse("Could not restore player.", 500);

        const { error: unbanErr } = await admin.auth.admin.updateUserById(playerId, { ban_duration: "none" });
        if (unbanErr) return errorResponse("Profile restored, but could not re-enable login.", 500);

        return jsonResponse({ restored: true, player_id: playerId });
      }

      case "delete_forever": {
        const playerId = typeof body.player_id === "string" ? body.player_id.trim() : "";
        const confirmUsername = typeof body.confirm_username === "string"
          ? body.confirm_username.trim().toLowerCase()
          : "";
        if (!UUID_RE.test(playerId)) return errorResponse("Invalid player ID.");
        if (playerId === caller.id) {
          return errorResponse("You cannot delete your own admin account.", 400);
        }

        const { data: target, error: targetError } = await admin
          .from("profiles")
          .select("id, username, role, active, display_name")
          .eq("id", playerId)
          .maybeSingle();

        if (targetError || !target) return errorResponse("Player not found.", 404);
        if (target.role !== "player") return errorResponse("Only player accounts can be deleted here.", 400);
        if (target.active) {
          return errorResponse("Remove the player first before deleting forever.", 409);
        }
        if (confirmUsername !== target.username.toLowerCase()) {
          return errorResponse(`Confirmation username does not match "${target.username}".`, 400);
        }

        // Anonymize non-cascading usage / report / activity labels before deleting user.
        // Games (white_id/black_id/challenger_id) and chat_messages (sender_id) use ON DELETE SET NULL
        // so opponents' games, standings, and team chat history stay intact as "Deleted player".
        await Promise.all([
          admin.from("help_reports").update({ sender_label: "Deleted player" }).eq("user_id", playerId),
          admin.from("activity_logs").update({ actor_label: "Deleted player" }).eq("user_id", playerId),
          admin.from("help_rate_limits").delete().eq("actor_key", `user:${playerId}`),
          admin.from("activity_rate_limits").delete().eq("actor_key", `user:${playerId}`),
        ]);

        // Cancel any lingering non-finished games referencing this player (should already be cancelled on remove).
        await admin
          .from("games")
          .update({
            status: "cancelled",
            end_reason: "player_deleted",
            draw_offer_by: null,
            abort_request_by: null,
            turn_started_at: null,
            finished_at: new Date().toISOString(),
          })
          .in("status", ["invited", "active", "awaiting_confirmation"])
          .or(`white_id.eq.${playerId},black_id.eq.${playerId}`);

        // Explicit cleanup of dependent rows (also cascade on profiles delete, done explicitly for safety).
        await Promise.all([
          admin.from("recovery_emails").delete().eq("user_id", playerId),
          admin.from("password_reset_tokens").delete().eq("user_id", playerId),
          admin.from("user_preferences").delete().eq("user_id", playerId),
          admin.from("coach_usage").delete().eq("user_id", playerId),
          admin.from("coach_messages").delete().eq("user_id", playerId),
          admin.from("coach_conversations").delete().eq("user_id", playerId),
          admin.from("coach_game_comments").delete().eq("user_id", playerId),
          admin.from("player_analysis_profiles").delete().eq("user_id", playerId),
          admin.from("analyzed_games").delete().eq("user_id", playerId),
          admin.from("player_presence").delete().eq("user_id", playerId),
          admin.from("chat_reads").delete().eq("user_id", playerId),
          admin.from("chat_blocks").delete().or(`blocker_id.eq.${playerId},blocked_id.eq.${playerId}`),
        ]);

        // Delete auth user (cascades profiles, freeing username + email while preserving games & chat_messages with NULL FKs).
        const { error: delAuthErr } = await admin.auth.admin.deleteUser(playerId);
        if (delAuthErr) {
          return errorResponse(delAuthErr.message || "Could not permanently delete login account.", 500);
        }

        // Ensure profile row is gone even if cascade didn't fire.
        await admin.from("profiles").delete().eq("id", playerId);

        return jsonResponse({ deleted_forever: true, player_id: playerId, username: target.username });
      }

      case "reset_player_password": {
        const playerId = typeof body.player_id === "string" ? body.player_id.trim() : "";
        const password = typeof body.password === "string" ? body.password : "";
        if (!UUID_RE.test(playerId)) return errorResponse("Invalid player ID.");
        if (password.length < 6) {
          return errorResponse("New password must be at least 6 characters.");
        }

        const { data: target } = await admin
          .from("profiles")
          .select("id, role, active")
          .eq("id", playerId)
          .maybeSingle();

        if (!target || target.role !== "player") {
          return errorResponse("Player not found.", 404);
        }
        if (!target.active) {
          return errorResponse("Restore this player before changing their password.", 409);
        }

        const { error } = await admin.auth.admin.updateUserById(playerId, { password });
        if (error) {
          return errorResponse(error.message || "Could not update password.", 500);
        }
        return jsonResponse({ updated: true, player_id: playerId });
      }

      case "create_game": {
        const kind = body.kind === "recorded" ? "recorded" : body.kind === "challenge" ? "challenge" : null;
        const whiteId = typeof body.white_id === "string" ? body.white_id.trim() : "";
        const blackId = typeof body.black_id === "string" ? body.black_id.trim() : "";
        const mode = body.mode === "online" || body.mode === "board" ? body.mode : "board";

        if (!kind) return errorResponse("Invalid game creation kind.");
        if (!UUID_RE.test(whiteId) || !UUID_RE.test(blackId)) {
          return errorResponse("Please select two valid players.");
        }
        if (whiteId === blackId) {
          return errorResponse("White and Black must be different players.");
        }

        const tc =
          mode === "online"
            ? parseTimeControl(body.time_initial_ms, body.time_increment_ms)
            : { valid: true, initialMs: null, incrementMs: null };
        if (!tc.valid) return errorResponse(tc.error || "Invalid time control.");

        const { data: pair } = await admin
          .from("profiles")
          .select("id, role, active")
          .in("id", [whiteId, blackId]);

        const whiteProfile = pair?.find((p) => p.id === whiteId);
        const blackProfile = pair?.find((p) => p.id === blackId);
        if (
          !whiteProfile || whiteProfile.role !== "player" ||
          !blackProfile || blackProfile.role !== "player"
        ) {
          return errorResponse("Both accounts must be players (admin cannot play).");
        }

        const nowIso = new Date().toISOString();

        if (kind === "challenge") {
          if (!whiteProfile.active || !blackProfile.active) {
            return errorResponse("Both players must be active to start a live game.");
          }
          const [wBusy, bBusy] = await Promise.all([hasBusyGame(whiteId), hasBusyGame(blackId)]);
          if (wBusy) return errorResponse("White player already has an active game.", 409);
          if (bBusy) return errorResponse("Black player already has an active game.", 409);

          const { data: inserted, error } = await admin
            .from("games")
            .insert({
              white_id: whiteId,
              black_id: blackId,
              challenger_id: whiteId,
              mode,
              status: "active",
              fen: INITIAL_FEN,
              pgn: "",
              last_move_at: nowIso,
              time_initial_ms: tc.initialMs,
              time_increment_ms: tc.initialMs !== null ? tc.incrementMs : null,
              white_time_ms: tc.initialMs,
              black_time_ms: tc.initialMs,
              turn_started_at: null,
              recorded_by_admin: true,
            })
            .select()
            .single();

          if (error) return errorResponse("Could not create active game.", 500);
          return jsonResponse({ game: inserted });
        }

        // Recorded finished game (immediately public!)
        const result = typeof body.result === "string" ? body.result : "";
        if (!RESULTS.has(result)) {
          return errorResponse("Please choose a valid result (1-0, 0-1, or 1/2-1/2).");
        }
        const resultOnly = body.result_only === true;
        const finishedAt = parseFinishedDate(body.finished_at);

        let pgn = "";
        let fen = INITIAL_FEN;
        let endReason = "result_only";

        if (!resultOnly) {
          const parsed = validateAndNormalizePgn(typeof body.pgn === "string" ? body.pgn : "");
          if (!parsed.valid) return errorResponse(parsed.error || "Invalid PGN.");
          pgn = parsed.pgn;
          fen = parsed.fen;
          const providedReason = typeof body.end_reason === "string" && body.end_reason.trim()
            ? body.end_reason.trim()
            : result === "1/2-1/2" ? "agreement" : "resignation";
          endReason = pgn
            ? detectEndReasonFromChess(parsed.chess, providedReason)
            : "result_only";
        }

        const { data: inserted, error } = await admin
          .from("games")
          .insert({
            white_id: whiteId,
            black_id: blackId,
            challenger_id: whiteId,
            mode,
            status: "finished",
            result,
            end_reason: endReason,
            pgn,
            fen,
            last_move_at: finishedAt,
            created_at: finishedAt,
            finished_at: finishedAt,
            time_initial_ms: tc.initialMs,
            time_increment_ms: tc.initialMs !== null ? tc.incrementMs : null,
            recorded_by_admin: true,
          })
          .select()
          .single();

        if (error) return errorResponse("Could not record game.", 500);
        return jsonResponse({ game: inserted });
      }

      case "accept_challenge": {
        const gameId = parseGameId(body.game_id);
        if (!gameId) return errorResponse("Invalid game ID.");

        const { data: game } = await admin.from("games").select("*").eq("id", gameId).maybeSingle();
        if (!game) return errorResponse("Game not found.", 404);
        if (game.status !== "invited") return errorResponse("This challenge is not pending.", 409);

        const [pairRes, wBusy, bBusy] = await Promise.all([
          admin.from("profiles").select("id, role, active").in("id", [game.white_id, game.black_id]),
          hasBusyGame(game.white_id),
          hasBusyGame(game.black_id),
        ]);

        const bothActive =
          (pairRes.data?.length ?? 0) === 2 &&
          pairRes.data!.every((p) => p.active && p.role === "player");
        if (!bothActive) return errorResponse("Both players must be active.", 409);
        if (wBusy || bBusy) return errorResponse("One of the players already has an active game.", 409);

        const rand = new Uint32Array(1);
        crypto.getRandomValues(rand);
        const swap = (rand[0] & 1) === 1;
        const whiteId = swap ? game.black_id : game.white_id;
        const blackId = swap ? game.white_id : game.black_id;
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
            turn_started_at: null,
          })
          .eq("id", gameId)
          .eq("status", "invited")
          .select()
          .maybeSingle();

        if (error) return errorResponse("Could not accept challenge.", 500);
        if (!updated) return errorResponse("Challenge was already updated.", 409);
        return jsonResponse({ game: updated });
      }

      case "cancel_challenge": {
        const gameId = parseGameId(body.game_id);
        if (!gameId) return errorResponse("Invalid game ID.");

        const { data: updated, error } = await admin
          .from("games")
          .update({
            status: "cancelled",
            finished_at: new Date().toISOString(),
          })
          .eq("id", gameId)
          .eq("status", "invited")
          .select()
          .maybeSingle();

        if (error) return errorResponse("Could not cancel challenge.", 500);
        if (!updated) return errorResponse("Challenge is no longer pending.", 409);
        return jsonResponse({ game: updated });
      }

      case "edit_game": {
        const gameId = parseGameId(body.game_id);
        if (!gameId) return errorResponse("Invalid game ID.");

        const { data: existing } = await admin.from("games").select("*").eq("id", gameId).maybeSingle();
        if (!existing) return errorResponse("Game not found.", 404);
        if (existing.status !== "finished") {
          return errorResponse("Only finished games can be edited.");
        }

        const whiteId = typeof body.white_id === "string" ? body.white_id.trim() : existing.white_id;
        const blackId = typeof body.black_id === "string" ? body.black_id.trim() : existing.black_id;
        const result = typeof body.result === "string" ? body.result : existing.result;

        if (!UUID_RE.test(whiteId) || !UUID_RE.test(blackId) || whiteId === blackId) {
          return errorResponse("White and Black must be two different valid players.");
        }
        if (!RESULTS.has(result)) {
          return errorResponse("Please choose a valid result.");
        }

        const { data: pair } = await admin
          .from("profiles")
          .select("id, role")
          .in("id", [whiteId, blackId]);
        if ((pair?.length ?? 0) !== 2 || !pair!.every((p) => p.role === "player")) {
          return errorResponse("Both accounts must be players.");
        }

        const finishedAt = parseFinishedDate(body.finished_at ?? existing.finished_at);
        const resultOnly = body.result_only === true;

        let pgn = "";
        let fen = INITIAL_FEN;
        let endReason = "result_only";

        if (!resultOnly) {
          const parsed = validateAndNormalizePgn(typeof body.pgn === "string" ? body.pgn : "");
          if (!parsed.valid) return errorResponse(parsed.error || "Invalid PGN.");
          pgn = parsed.pgn;
          fen = parsed.fen;
          const fallbackReason =
            typeof body.end_reason === "string" && body.end_reason.trim()
              ? body.end_reason.trim()
              : existing.end_reason && existing.end_reason !== "result_only"
                ? existing.end_reason
                : result === "1/2-1/2" ? "agreement" : "resignation";
          endReason = pgn
            ? detectEndReasonFromChess(parsed.chess, fallbackReason)
            : "result_only";
        }

        const challengerId =
          existing.challenger_id === whiteId || existing.challenger_id === blackId
            ? existing.challenger_id
            : whiteId;

        const nowIso = new Date().toISOString();
        const { data: updated, error } = await admin
          .from("games")
          .update({
            white_id: whiteId,
            black_id: blackId,
            challenger_id: challengerId,
            result,
            end_reason: endReason,
            pgn,
            fen,
            finished_at: finishedAt,
            edited_by_admin: true,
            edited_at: nowIso,
          })
          .eq("id", gameId)
          .select()
          .single();

        if (error) return errorResponse("Could not update game.", 500);
        return jsonResponse({ game: updated });
      }

      case "delete_game": {
        const gameId = parseGameId(body.game_id);
        if (!gameId) return errorResponse("Invalid game ID.");

        const { error } = await admin.from("games").delete().eq("id", gameId);
        if (error) return errorResponse("Could not delete game.", 500);
        return jsonResponse({ deleted: true, game_id: gameId });
      }

      default:
        return errorResponse("Unknown action.", 400);
    }
  } catch (err) {
    console.error("admin function error:", err);
    return errorResponse("Unexpected server error.", 500);
  }
});
