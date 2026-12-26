import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.49.4/+esm";
import { CONFIG, isConfigured } from "./config.js";

let client = null;

export function getSupabase() {
  if (!isConfigured()) return null;
  if (!client) {
    client = createClient(CONFIG.SUPABASE_URL, CONFIG.SUPABASE_ANON_KEY, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: false,
      },
    });
  }
  return client;
}

export function usernameToEmail(username) {
  return `${username.trim().toLowerCase()}@${CONFIG.EMAIL_DOMAIN}`;
}

function functionUrl(name) {
  const region = CONFIG.FUNCTION_REGION ? `?forceFunctionRegion=${encodeURIComponent(CONFIG.FUNCTION_REGION)}` : "";
  return `${CONFIG.SUPABASE_URL}/functions/v1/${name}${region}`;
}

export async function signInWithUsername(username, password) {
  const sb = getSupabase();
  if (!sb) throw new Error("App is not connected to Supabase yet. Check js/config.js.");

  const clean = username.trim().toLowerCase();
  if (!/^[a-z0-9_]{3,24}$/.test(clean)) {
    throw new Error("Enter a valid username (lowercase letters, numbers, underscore).");
  }

  const { data, error } = await sb.auth.signInWithPassword({
    email: usernameToEmail(clean),
    password,
  });

  if (error) {
    throw new Error("Incorrect username or password, or account is disabled.");
  }

  const profile = await fetchMyProfile();
  if (!profile || !profile.active) {
    await sb.auth.signOut();
    throw new Error("This account has been removed.");
  }
  return { user: data.user, profile };
}

export async function signOut() {
  const sb = getSupabase();
  if (!sb) return;
  await sb.auth.signOut();
}

export async function fetchMyProfile() {
  const sb = getSupabase();
  if (!sb) return null;

  const { data: sessionData } = await sb.auth.getSession();
  if (!sessionData?.session) return null;

  const { data, error } = await sb.rpc("get_my_profile");
  if (error) {
    console.error("get_my_profile error:", error);
    return null;
  }
  const row = Array.isArray(data) ? data[0] : data;
  return row || null;
}

export async function fetchMyRecoveryEmail() {
  const sb = getSupabase();
  if (!sb) return null;
  const { data: sessionData } = await sb.auth.getSession();
  if (!sessionData?.session) return null;

  const { data, error } = await sb.rpc("get_my_recovery_email");
  if (error) return null;
  const row = Array.isArray(data) ? data[0] : data;
  return row || null;
}

async function callFunction(name, payload, { requireAuth = true } = {}) {
  const sb = getSupabase();
  if (!sb) throw new Error("App is not connected to Supabase yet.");

  const headers = {
    "Content-Type": "application/json",
    apikey: CONFIG.SUPABASE_ANON_KEY,
  };

  if (requireAuth) {
    const { data: sessionData } = await sb.auth.getSession();
    const token = sessionData?.session?.access_token;
    if (!token) {
      throw new Error("Please log in first.");
    }
    headers.Authorization = `Bearer ${token}`;
  } else {
    headers.Authorization = `Bearer ${CONFIG.SUPABASE_ANON_KEY}`;
  }

  const res = await fetch(functionUrl(name), {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  });

  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }

  if (!res.ok) {
    const err = new Error(data?.error || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

export function gameAction(payload) {
  return callFunction("game", payload, { requireAuth: true });
}

export function adminAction(payload) {
  return callFunction("admin", payload, { requireAuth: true });
}

export function recoveryAction(payload) {
  return callFunction("recovery", payload, { requireAuth: true });
}

export function recoveryPublicAction(payload) {
  return callFunction("recovery", payload, { requireAuth: false });
}

export async function fetchStandings() {
  const sb = getSupabase();
  if (!sb) return [];
  const { data, error } = await sb
    .from("standings")
    .select("id, display_name, played, wins, draws, losses, points");
  if (error) throw new Error("Could not load standings.");
  return data || [];
}

export async function fetchActivePlayers() {
  const sb = getSupabase();
  if (!sb) return [];
  const { data, error } = await sb
    .from("active_players")
    .select("id, display_name, bio, active");
  if (error) throw new Error("Could not load players.");
  return data || [];
}

export async function fetchProfilesByIds(ids) {
  const sb = getSupabase();
  const unique = [...new Set(ids.filter(Boolean))];
  if (!sb || unique.length === 0) return new Map();

  const { data, error } = await sb
    .from("profiles")
    .select("id, display_name, bio, active")
    .in("id", unique);
  if (error) throw new Error("Could not load player names.");

  const map = new Map();
  for (const row of data || []) {
    map.set(row.id, row);
  }
  return map;
}

export async function fetchRecentFinishedGames(limit = 20) {
  const sb = getSupabase();
  if (!sb) return [];
  const { data, error } = await sb
    .from("games")
    .select(
      "id, white_id, black_id, mode, status, result, end_reason, pgn, finished_at, created_at, time_initial_ms, time_increment_ms, edited_by_admin, recorded_by_admin",
    )
    .eq("status", "finished")
    .order("finished_at", { ascending: false })
    .limit(limit);
  if (error) throw new Error("Could not load games.");
  return data || [];
}

export async function fetchPlayerPageData(playerId) {
  const sb = getSupabase();
  if (!sb) throw new Error("App is not connected to Supabase yet.");

  const [profileRes, gamesRes] = await Promise.all([
    sb
      .from("profiles")
      .select("id, display_name, bio, active")
      .eq("id", playerId)
      .maybeSingle(),
    sb
      .from("games")
      .select(
        "id, white_id, black_id, mode, status, result, end_reason, pgn, finished_at, created_at, time_initial_ms, time_increment_ms, edited_by_admin, recorded_by_admin",
      )
      .eq("status", "finished")
      .or(`white_id.eq.${playerId},black_id.eq.${playerId}`)
      .order("finished_at", { ascending: false }),
  ]);

  if (profileRes.error) throw new Error("Could not load player profile.");
  if (!profileRes.data) return null;
  if (gamesRes.error) throw new Error("Could not load player games.");

  const games = gamesRes.data || [];
  let wins = 0;
  let draws = 0;
  let losses = 0;
  for (const g of games) {
    if (g.result === "1/2-1/2") draws++;
    else if (
      (g.result === "1-0" && g.white_id === playerId) ||
      (g.result === "0-1" && g.black_id === playerId)
    ) {
      wins++;
    } else if (g.result === "1-0" || g.result === "0-1") {
      losses++;
    }
  }

  return {
    profile: profileRes.data,
    games,
    record: {
      played: wins + draws + losses,
      wins,
      draws,
      losses,
      points: wins + draws * 0.5,
    },
  };
}

export async function fetchGameById(gameId) {
  const sb = getSupabase();
  if (!sb) throw new Error("App is not connected to Supabase yet.");
  const { data, error } = await sb
    .from("games")
    .select("*")
    .eq("id", gameId)
    .maybeSingle();
  if (error) throw new Error("Could not load game.");
  return data || null;
}

export async function fetchMyGames(userId) {
  const sb = getSupabase();
  if (!sb || !userId) return [];
  const { data, error } = await sb
    .from("games")
    .select("*")
    .or(`white_id.eq.${userId},black_id.eq.${userId}`)
    .order("created_at", { ascending: false });
  if (error) throw new Error("Could not load your games.");
  return data || [];
}

export async function fetchMyActiveGameId(userId) {
  const sb = getSupabase();
  if (!sb || !userId) return null;
  const { data, error } = await sb
    .from("games")
    .select("id")
    .eq("status", "active")
    .or(`white_id.eq.${userId},black_id.eq.${userId}`)
    .limit(1);
  if (error || !data || data.length === 0) return null;
  return data[0].id;
}

export async function updateMyProfile({ display_name, bio }) {
  const sb = getSupabase();
  if (!sb) throw new Error("App is not connected to Supabase yet.");

  const { data: sessionData } = await sb.auth.getSession();
  const userId = sessionData?.session?.user?.id;
  if (!userId) throw new Error("Please log in first.");

  const cleanName = display_name.trim();
  if (cleanName.length < 1 || cleanName.length > 60) {
    throw new Error("Display name must be between 1 and 60 characters.");
  }
  const cleanBio = bio.trim();
  if (cleanBio.length > 400) {
    throw new Error("Bio must be 400 characters or fewer.");
  }

  const { error } = await sb
    .from("profiles")
    .update({ display_name: cleanName, bio: cleanBio })
    .eq("id", userId);

  if (error) {
    throw new Error("Could not save profile.");
  }
  return fetchMyProfile();
}

export async function changeMyPassword(newPassword) {
  const sb = getSupabase();
  if (!sb) throw new Error("App is not connected to Supabase yet.");
  if (newPassword.length < 6) {
    throw new Error("New password must be at least 6 characters.");
  }
  const { error } = await sb.auth.updateUser({ password: newPassword });
  if (error) {
    throw new Error(error.message || "Could not update password.");
  }
}

export async function fetchMyPreferences() {
  const sb = getSupabase();
  if (!sb) return null;
  const { data: sessionData } = await sb.auth.getSession();
  const userId = sessionData?.session?.user?.id;
  if (!userId) return null;

  const { data, error } = await sb
    .from("user_preferences")
    .select("board_theme, accent_color, game_options")
    .eq("user_id", userId)
    .maybeSingle();

  if (error) {
    // Fallback if game_options migration has not been applied yet
    const fallback = await sb
      .from("user_preferences")
      .select("board_theme, accent_color")
      .eq("user_id", userId)
      .maybeSingle();
    if (fallback.error || !fallback.data) return null;
    return fallback.data;
  }
  return data || null;
}

export async function saveMyPreferences({ board_theme, accent_color, game_options }) {
  const sb = getSupabase();
  if (!sb) return null;
  const { data: sessionData } = await sb.auth.getSession();
  const userId = sessionData?.session?.user?.id;
  if (!userId) return null;

  const payload = {
    user_id: userId,
    board_theme,
    accent_color,
    updated_at: new Date().toISOString(),
  };
  if (game_options && typeof game_options === "object") {
    payload.game_options = game_options;
  }

  let res = await sb
    .from("user_preferences")
    .upsert(payload, { onConflict: "user_id" })
    .select("board_theme, accent_color, game_options")
    .single();

  if (res.error && payload.game_options) {
    delete payload.game_options;
    res = await sb
      .from("user_preferences")
      .upsert(payload, { onConflict: "user_id" })
      .select("board_theme, accent_color")
      .single();
  }

  if (res.error) {
    throw new Error("Could not save preferences to your account.");
  }
  return res.data;
}
