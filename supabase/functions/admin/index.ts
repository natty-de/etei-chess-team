import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { corsHeaders, errorResponse, jsonResponse } from "../_shared/cors.ts";

const USERNAME_RE = /^[a-z0-9_]{3,24}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
          .select("id")
          .eq("username", username)
          .maybeSingle();

        if (existing) {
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
          // Roll back auth user so no orphan account remains
          await admin.auth.admin.deleteUser(newUserId);
          return errorResponse("Could not create player profile.", 500);
        }

        return jsonResponse({ player: profile });
      }

      case "remove": {
        const playerId = typeof body.player_id === "string" ? body.player_id.trim() : "";
        if (!UUID_RE.test(playerId)) {
          return errorResponse("Invalid player ID.");
        }
        if (playerId === caller.id) {
          return errorResponse("You cannot remove your own admin account.", 400);
        }

        const { data: target, error: targetError } = await admin
          .from("profiles")
          .select("id, role, active, display_name")
          .eq("id", playerId)
          .maybeSingle();

        if (targetError || !target) {
          return errorResponse("Player not found.", 404);
        }
        if (target.role !== "player") {
          return errorResponse("Only player accounts can be removed here.", 400);
        }
        if (!target.active) {
          return errorResponse("This player is already removed.", 409);
        }

        const { error: updateProfileError } = await admin
          .from("profiles")
          .update({ active: false })
          .eq("id", playerId);

        if (updateProfileError) {
          return errorResponse("Could not deactivate player.", 500);
        }

        // Block future logins and token refreshes
        const { error: banError } = await admin.auth.admin.updateUserById(playerId, {
          ban_duration: "876600h",
        });
        if (banError) {
          console.error("ban error:", banError);
        }

        // Cancel all open games (keep finished games intact)
        const nowIso = new Date().toISOString();
        const { error: cancelGamesError } = await admin
          .from("games")
          .update({
            status: "cancelled",
            end_reason: "player_removed",
            draw_offer_by: null,
            abort_request_by: null,
            finished_at: nowIso,
          })
          .in("status", ["invited", "active", "awaiting_confirmation"])
          .or(`white_id.eq.${playerId},black_id.eq.${playerId}`);

        if (cancelGamesError) {
          console.error("cancel open games error:", cancelGamesError);
        }

        return jsonResponse({ removed: true, player_id: playerId });
      }

      default:
        return errorResponse("Unknown action.", 400);
    }
  } catch (err) {
    console.error("admin function error:", err);
    return errorResponse("Unexpected server error.", 500);
  }
});
