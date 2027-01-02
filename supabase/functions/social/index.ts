import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { corsHeaders, errorResponse, jsonResponse } from "../_shared/cors.ts";
import { sendGmailSmtp } from "../_shared/smtp.ts";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const INITIAL_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

async function getAesKey(secretSeed: string): Promise<CryptoKey> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secretSeed));
  return crypto.subtle.importKey("raw", hash, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

async function encryptApiKey(plainKey: string, secretSeed: string): Promise<{ ciphertext: string; iv: string }> {
  const key = await getAesKey(secretSeed);
  const ivBytes = crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(plainKey);
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv: ivBytes }, key, encoded);
  const toB64 = (buf: Uint8Array) => btoa(String.fromCharCode(...buf));
  return { ciphertext: toB64(new Uint8Array(ct)), iv: toB64(ivBytes) };
}

function makeCode(len = 10): string {
  const chars = "abcdefghjkmnpqrstuvwxyz23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  return Array.from(bytes, (b) => chars[b % chars.length]).join("");
}

function sanitizeUsernameFromEmail(email: string): string {
  const base = email.split("@")[0].toLowerCase().replace(/[^a-z0-9_]/g, "_").slice(0, 16) || "player";
  const suffix = makeCode(5);
  return `${base}_${suffix}`.slice(0, 24);
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return errorResponse("Method not allowed.", 405);

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const keySecret = Deno.env.get("COACH_KEY_SECRET") || "";
  if (!supabaseUrl || !supabaseAnonKey || !serviceRoleKey) {
    return errorResponse("Server is not configured.", 500);
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return errorResponse("Invalid JSON body.", 400);
  }

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const action = typeof body.action === "string" ? body.action : "";

  // Public sign-up endpoint (requires name + email + password; creates non-team public player!)
  if (action === "public_signup") {
    const displayName = typeof body.display_name === "string" ? body.display_name.trim() : "";
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    const password = typeof body.password === "string" ? body.password : "";
    if (displayName.length < 2 || displayName.length > 60) {
      return errorResponse("Name must be 2–60 characters.");
    }
    if (!EMAIL_RE.test(email)) return errorResponse("Enter a valid email address.");
    if (password.length < 6) return errorResponse("Password must be at least 6 characters.");

    const { data: created, error: cErr } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: false,
      user_metadata: { display_name: displayName, is_team_member: false },
    });
    if (cErr || !created?.user) {
      return errorResponse(cErr?.message || "Could not create account.", 400);
    }

    const username = sanitizeUsernameFromEmail(email);
    const { error: pErr } = await admin.from("profiles").insert({
      id: created.user.id,
      username,
      display_name: displayName,
      bio: "",
      role: "player",
      active: true,
      is_team_member: false,
      public_rating: 1200,
      team_rating: 1200,
      account_email: email,
    });
    if (pErr) {
      await admin.auth.admin.deleteUser(created.user.id);
      return errorResponse("Could not create profile.", 500);
    }

    // Send verification email via existing Gmail SMTP (no extra Supabase SMTP setup required)
    let emailSent = false;
    const smtpUser = Deno.env.get("GMAIL_SMTP_USER") || "";
    const smtpPass = Deno.env.get("GMAIL_APP_PASSWORD") || "";
    const siteUrl = Deno.env.get("SITE_URL") || "https://chess.alboup.com/";
    if (smtpUser && smtpPass) {
      try {
        const { data: linkData } = await admin.auth.admin.generateLink({
          type: "signup",
          email,
          password,
          options: { redirectTo: siteUrl },
        });
        const verifyUrl = linkData?.properties?.action_link;
        if (verifyUrl) {
          await sendGmailSmtp({
            user: smtpUser,
            appPassword: smtpPass,
            to: email,
            subject: "Verify your Forge Chess email",
            textBody: `Hi ${displayName},\n\nClick this link to verify your email address:\n${verifyUrl}\n`,
          });
          emailSent = true;
        }
      } catch (mailErr) {
        console.error("signup verify email error:", mailErr);
      }
    }

    return jsonResponse({
      created: true,
      email_sent: emailSent,
      message: emailSent
        ? "Account created! Check your email to verify your address, then log in."
        : "Account created! Email verification link could not be sent right now.",
      username,
    });
  }

  // All remaining actions require a valid JWT
  const authHeader = req.headers.get("Authorization") || "";
  if (!authHeader.startsWith("Bearer ")) return errorResponse("Please log in first.", 401);
  const token = authHeader.slice(7).trim();
  const authClient = createClient(supabaseUrl, supabaseAnonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: userData, error: authErr } = await authClient.auth.getUser(token);
  if (authErr || !userData?.user) return errorResponse("Invalid or expired session.", 401);
  const userId = userData.user.id;

  let { data: caller } = await admin
    .from("profiles")
    .select("id, role, active, display_name, is_team_member, public_rating, team_rating")
    .eq("id", userId)
    .maybeSingle();

  // Support first-time Google/Facebook OAuth users by auto-creating a public profile
  if (!caller && userData.user.email) {
    const rawName = String(userData.user.user_metadata?.full_name || userData.user.user_metadata?.name || userData.user.email.split("@")[0]).trim().slice(0, 60) || "Player";
    const { data: inserted } = await admin
      .from("profiles")
      .insert({
        id: userId,
        username: sanitizeUsernameFromEmail(userData.user.email),
        display_name: rawName,
        bio: "",
        role: "player",
        active: true,
        is_team_member: false,
        public_rating: 1200,
        team_rating: 1200,
        account_email: userData.user.email.toLowerCase(),
      })
      .select("id, role, active, display_name, is_team_member, public_rating, team_rating")
      .single();
    caller = inserted;
  }

  if (!caller || !caller.active) return errorResponse("Account is inactive.", 403);

  try {
    switch (action) {
      case "search_players": {
        const q = typeof body.query === "string" ? body.query.trim().toLowerCase() : "";
        if (q.length < 2) return jsonResponse({ players: [] });
        const { data } = await admin
          .from("profiles")
          .select("id, display_name, public_rating, is_team_member")
          .eq("active", true)
          .eq("role", "player")
          .neq("id", userId)
          .ilike("display_name", `%${q}%`)
          .limit(20);
        // Never expose team membership flag to public users
        const list = (data ?? []).map((p) => ({
          id: p.id,
          display_name: p.display_name,
          rating: p.public_rating,
        }));
        return jsonResponse({ players: list });
      }

      case "list_friends": {
        const { data: rows } = await admin
          .from("friendships")
          .select("id, requester_id, addressee_id, status, created_at")
          .or(`requester_id.eq.${userId},addressee_id.eq.${userId}`)
          .in("status", ["pending", "accepted"]);
        const otherIds = [...new Set((rows ?? []).map((r) => (r.requester_id === userId ? r.addressee_id : r.requester_id)))];
        let profMap = new Map<string, { display_name: string; public_rating: number }>();
        if (otherIds.length) {
          const { data: profs } = await admin
            .from("profiles")
            .select("id, display_name, public_rating")
            .in("id", otherIds);
          for (const p of profs ?? []) profMap.set(p.id, p);
        }
        return jsonResponse({
          friends: (rows ?? []).map((r) => {
            const otherId = r.requester_id === userId ? r.addressee_id : r.requester_id;
            const p = profMap.get(otherId);
            return {
              id: r.id,
              peer_id: otherId,
              display_name: p?.display_name || "Player",
              rating: p?.public_rating ?? 1200,
              status: r.status,
              incoming: r.addressee_id === userId,
            };
          }),
        });
      }

      case "request_friend": {
        const targetId = typeof body.target_id === "string" ? body.target_id.trim() : "";
        if (!UUID_RE.test(targetId) || targetId === userId) return errorResponse("Invalid player.");
        const { data: existing } = await admin
          .from("friendships")
          .select("id, status")
          .or(`and(requester_id.eq.${userId},addressee_id.eq.${targetId}),and(requester_id.eq.${targetId},addressee_id.eq.${userId})`)
          .maybeSingle();
        if (existing) return errorResponse("Friend request already exists.", 409);
        const { error } = await admin.from("friendships").insert({
          requester_id: userId,
          addressee_id: targetId,
          status: "pending",
        });
        if (error) return errorResponse("Could not send request.", 500);
        return jsonResponse({ sent: true });
      }

      case "respond_friend": {
        const id = Number(body.friendship_id);
        const accept = body.accept === true;
        if (!Number.isInteger(id) || id <= 0) return errorResponse("Invalid request ID.");
        const { data: row } = await admin.from("friendships").select("*").eq("id", id).maybeSingle();
        if (!row || row.addressee_id !== userId || row.status !== "pending") {
          return errorResponse("Request not found.", 404);
        }
        await admin.from("friendships").update({
          status: accept ? "accepted" : "declined",
          updated_at: new Date().toISOString(),
        }).eq("id", id);
        return jsonResponse({ ok: true, status: accept ? "accepted" : "declined" });
      }

      case "remove_friend": {
        const id = Number(body.friendship_id);
        if (!Number.isInteger(id) || id <= 0) return errorResponse("Invalid friendship ID.");
        await admin.from("friendships").delete().eq("id", id).or(`requester_id.eq.${userId},addressee_id.eq.${userId}`);
        return jsonResponse({ removed: true });
      }

      case "create_invite": {
        const code = makeCode(10);
        const initialMs = body.time_initial_ms ? Number(body.time_initial_ms) : 5 * 60 * 1000;
        const incMs = body.time_increment_ms ? Number(body.time_increment_ms) : 0;
        const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
        const { error } = await admin.from("game_invites").insert({
          code,
          creator_id: userId,
          time_initial_ms: Number.isInteger(initialMs) ? initialMs : 300000,
          time_increment_ms: Number.isInteger(incMs) ? incMs : 0,
          expires_at: expiresAt,
        });
        if (error) return errorResponse("Could not create invite.", 500);
        return jsonResponse({ code, expires_at: expiresAt });
      }

      case "claim_invite": {
        const code = typeof body.code === "string" ? body.code.trim().toLowerCase() : "";
        if (!code) return errorResponse("Invalid invite code.");
        const { data: inv } = await admin.from("game_invites").select("*").eq("code", code).maybeSingle();
        if (!inv || inv.used_by || Date.parse(inv.expires_at) < Date.now()) {
          return errorResponse("Invite link is expired or already used.", 404);
        }
        if (inv.creator_id === userId) return errorResponse("You cannot join your own invite link.", 400);
        const { data: g, error: gErr } = await admin.from("games").insert({
          white_id: inv.creator_id,
          black_id: userId,
          challenger_id: inv.creator_id,
          mode: "online",
          scope: "public",
          status: "active",
          fen: INITIAL_FEN,
          pgn: "",
          last_move_at: new Date().toISOString(),
          time_initial_ms: inv.time_initial_ms,
          time_increment_ms: inv.time_increment_ms,
          white_time_ms: inv.time_initial_ms,
          black_time_ms: inv.time_initial_ms,
        }).select().single();
        if (gErr || !g) return errorResponse("Could not start game.", 500);
        await admin.from("game_invites").update({ used_by: userId, game_id: g.id }).eq("code", code);
        return jsonResponse({ game: g });
      }

      case "quick_match_join": {
        const initialMs = body.time_initial_ms ? Number(body.time_initial_ms) : 5 * 60 * 1000;
        const incMs = body.time_increment_ms ? Number(body.time_increment_ms) : 0;
        const cutoff = new Date(Date.now() - 45 * 1000).toISOString();
        const { data: opp } = await admin
          .from("quick_match_queue")
          .select("*")
          .neq("user_id", userId)
          .gte("joined_at", cutoff)
          .order("joined_at", { ascending: true })
          .limit(1)
          .maybeSingle();

        if (opp) {
          await admin.from("quick_match_queue").delete().in("user_id", [userId, opp.user_id]);
          const { data: g } = await admin.from("games").insert({
            white_id: opp.user_id,
            black_id: userId,
            challenger_id: opp.user_id,
            mode: "online",
            scope: "public",
            status: "active",
            fen: INITIAL_FEN,
            pgn: "",
            last_move_at: new Date().toISOString(),
            time_initial_ms: initialMs,
            time_increment_ms: incMs,
            white_time_ms: initialMs,
            black_time_ms: initialMs,
          }).select().single();
          return jsonResponse({ matched: true, game: g });
        }

        await admin.from("quick_match_queue").upsert({
          user_id: userId,
          rating: caller.public_rating ?? 1200,
          time_initial_ms: initialMs,
          time_increment_ms: incMs,
          joined_at: new Date().toISOString(),
        });
        return jsonResponse({ matched: false, queued: true });
      }

      case "quick_match_leave": {
        await admin.from("quick_match_queue").delete().eq("user_id", userId);
        return jsonResponse({ left: true });
      }

      case "report_user": {
        const targetId = typeof body.target_user_id === "string" && UUID_RE.test(body.target_user_id) ? body.target_user_id : null;
        const gameId = Number.isInteger(Number(body.game_id)) && Number(body.game_id) > 0 ? Number(body.game_id) : null;
        const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 120) : "";
        const details = typeof body.details === "string" ? body.details.trim().slice(0, 1500) : "";
        if (reason.length < 2) return errorResponse("Please add a reason.");
        await admin.from("user_reports").insert({
          reporter_id: userId,
          target_user_id: targetId,
          game_id: gameId,
          reason,
          details,
          status: "open",
        });
        return jsonResponse({ reported: true });
      }

      case "admin_list_user_reports": {
        if (caller.role !== "admin") return errorResponse("Admin access required.", 403);
        const { data } = await admin.from("user_reports").select("*").order("created_at", { ascending: false }).limit(100);
        return jsonResponse({ reports: data ?? [] });
      }

      case "admin_resolve_user_report": {
        if (caller.role !== "admin") return errorResponse("Admin access required.", 403);
        const id = Number(body.report_id);
        const status = body.status === "dismissed" ? "dismissed" : "resolved";
        await admin.from("user_reports").update({ status }).eq("id", id);
        return jsonResponse({ ok: true, id, status });
      }

      // BYO Gemini API key (encrypted with AES-GCM; never returned to browser or logged)
      case "get_ai_key_status": {
        const { data: row } = await admin
          .from("user_ai_keys")
          .select("key_hint, verified_at, confirmed_18_plus")
          .eq("user_id", userId)
          .maybeSingle();
        return jsonResponse({
          has_key: Boolean(row?.verified_at),
          key_hint: row?.key_hint || "",
          encryption_configured: Boolean(keySecret),
        });
      }

      case "save_ai_key": {
        if (!keySecret) {
          return errorResponse("Server secret COACH_KEY_SECRET is not set yet. Ask the admin to add it in Supabase secrets.", 503);
        }
        if (body.confirmed_18_plus !== true) {
          return errorResponse("You must confirm you are 18 or older to add a Gemini API key.", 400);
        }
        const rawKey = typeof body.api_key === "string" ? body.api_key.trim() : "";
        if (!rawKey || rawKey.length < 20) return errorResponse("Enter a valid Google Gemini API key.");

        // Validate key directly against Google Gemini API (never log key!)
        const testRes = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(rawKey)}`,
        );
        if (!testRes.ok) {
          return errorResponse(
            testRes.status === 429
              ? "That key's quota is currently used up."
              : "That Gemini API key looks invalid. Check it in Google AI Studio.",
            400,
          );
        }

        const { ciphertext, iv } = await encryptApiKey(rawKey, keySecret);
        const hint = `...${rawKey.slice(-4)}`;
        const { error: upErr } = await admin.from("user_ai_keys").upsert({
          user_id: userId,
          encrypted_key: ciphertext,
          iv,
          key_hint: hint,
          confirmed_18_plus: true,
          verified_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        });
        if (upErr) return errorResponse("Could not save encrypted key.", 500);
        return jsonResponse({ saved: true, key_hint: hint });
      }

      case "delete_ai_key": {
        await admin.from("user_ai_keys").delete().eq("user_id", userId);
        return jsonResponse({ deleted: true });
      }

      default:
        return errorResponse("Unknown action.", 400);
    }
  } catch (err) {
    console.error("social function error:", err);
    return errorResponse("Unexpected server error.", 500);
  }
});
