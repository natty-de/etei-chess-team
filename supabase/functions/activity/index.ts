import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { corsHeaders, errorResponse, jsonResponse } from "../_shared/cors.ts";

const VALID_EVENTS = new Set(["visit", "page_view", "click", "game_start", "game_end", "login"]);
const MAX_BATCH = 20;
const RATE_MIN_USER = 60;
const RATE_MIN_VISITOR = 30;
const SCREEN_RE = /^\d{2,5}x\d{2,5}$/;

function sanitizePage(raw: unknown): string {
  const s = String(raw ?? "").trim();
  if (!s) return "#/";
  let hash = s;
  const idx = hash.indexOf("#");
  if (idx !== -1) hash = hash.slice(idx);
  // Strip query string and redact reset/confirm/token paths so zero tokens are ever stored.
  hash = hash.split("?")[0];
  hash = hash.replace(/(#\/(?:reset|confirm-email)\/).+$/i, "$1[redacted]");
  return hash.slice(0, 120) || "#/";
}

function sanitizeTarget(raw: unknown): string {
  const s = String(raw ?? "")
    .replace(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return s.slice(0, 80);
}

function parseDeviceBrowser(ua: string): { device: string; browser: string } {
  const s = String(ua || "");
  const device = /iPad|Tablet/i.test(s)
    ? "Tablet"
    : /Mobi|Android|iPhone|iPod/i.test(s)
      ? "Phone"
      : "Desktop";
  const browser = /Edg\//i.test(s)
    ? "Edge"
    : /Firefox\//i.test(s)
      ? "Firefox"
      : /Chrome\//i.test(s) && !/Edg\//i.test(s)
        ? "Chrome"
        : /Safari\//i.test(s) && !/Chrome\//i.test(s)
          ? "Safari"
          : "Other";
  return { device, browser };
}

async function sha256Hex(input: string): Promise<string> {
  const enc = new TextEncoder().encode(input);
  const buf = await crypto.subtle.digest("SHA-256", enc);
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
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
  const ipSalt = Deno.env.get("ACTIVITY_IP_SALT") || Deno.env.get("HELP_IP_SALT") || serviceRoleKey?.slice(0, 24) || "activity-salt";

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

  // Resolve optional caller strictly from JWT (never trust client-sent user info)
  let caller: { id: string; role: string; active: boolean; display_name: string } | null = null;
  const authHeader = req.headers.get("Authorization") || "";
  const bearer = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  if (bearer && bearer !== supabaseAnonKey) {
    const authClient = createClient(supabaseUrl, supabaseAnonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: userData } = await authClient.auth.getUser(bearer);
    if (userData?.user?.id) {
      const { data: prof } = await admin
        .from("profiles")
        .select("id, role, active, display_name")
        .eq("id", userData.user.id)
        .maybeSingle();
      if (prof && prof.active) caller = prof;
    }
  }

  const action = typeof body.action === "string" ? body.action : "log_batch";

  try {
    if (action === "log_batch") {
      const rawEvents = Array.isArray(body.events) ? body.events : [];
      if (rawEvents.length === 0) return jsonResponse({ saved: 0 });
      if (rawEvents.length > MAX_BATCH) {
        return errorResponse(`Too many events in one batch (max ${MAX_BATCH}).`, 400);
      }

      const rawIp = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim()
        || req.headers.get("cf-connecting-ip")?.trim()
        || "unknown";
      const actorKey = caller
        ? `user:${caller.id}`
        : `ip:${await sha256Hex(`${ipSalt}:${rawIp}`)}`;

      const minAgo = new Date(Date.now() - 60 * 1000).toISOString();
      const { data: recentRows } = await admin
        .from("activity_rate_limits")
        .select("event_count")
        .eq("actor_key", actorKey)
        .gte("created_at", minAgo);

      const used = (recentRows ?? []).reduce((sum, r) => sum + Number(r.event_count || 0), 0);
      const limit = caller ? RATE_MIN_USER : RATE_MIN_VISITOR;
      if (used + rawEvents.length > limit) {
        return errorResponse("Activity rate limit reached.", 429);
      }

      const ua = req.headers.get("user-agent") || "";
      const { device, browser } = parseDeviceBrowser(ua);
      const screen = typeof body.screen_size === "string" && SCREEN_RE.test(body.screen_size.trim())
        ? body.screen_size.trim()
        : "";

      const rows = [];
      for (const ev of rawEvents) {
        if (!ev || typeof ev !== "object") continue;
        const type = typeof (ev as Record<string, unknown>).event_type === "string"
          ? String((ev as Record<string, unknown>).event_type)
          : "";
        if (!VALID_EVENTS.has(type)) continue;
        rows.push({
          event_type: type,
          user_id: caller ? caller.id : null,
          actor_label: caller ? caller.display_name : "Visitor",
          page: sanitizePage((ev as Record<string, unknown>).page),
          target: type === "click" || type === "game_start" || type === "game_end"
            ? sanitizeTarget((ev as Record<string, unknown>).target)
            : "",
          device_type: device,
          browser_type: browser,
          screen_size: screen,
        });
      }

      if (rows.length === 0) return jsonResponse({ saved: 0 });

      await Promise.all([
        admin.from("activity_logs").insert(rows),
        admin.from("activity_rate_limits").insert({ actor_key: actorKey, event_count: rows.length }),
      ]);

      // Opportunistic 90-day cleanup (~4% of writes) even if pg_cron isn't enabled
      if (Math.random() < 0.04) {
        try { await admin.rpc("cleanup_old_activity_logs"); } catch {}
      }

      return jsonResponse({ saved: rows.length });
    }

    // All read / export actions are strictly ADMIN ONLY
    if (action === "admin_summary" || action === "admin_export_csv") {
      if (!caller || caller.role !== "admin") {
        return errorResponse("Admin access required.", 403);
      }

      // Enforce 90-day retention whenever admin checks Activity
      try { await admin.rpc("cleanup_old_activity_logs"); } catch {}

      const daysRaw = Number(body.days ?? 30);
      const days = [7, 30, 90].includes(daysRaw) ? daysRaw : 30;
      const sinceIso = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
      const eventFilter = typeof body.event_type === "string" && VALID_EVENTS.has(body.event_type)
        ? body.event_type
        : null;
      const actorFilter = body.actor === "visitor" || body.actor === "member" ? body.actor : "all";

      const maxRows = action === "admin_export_csv" ? 5000 : 1500;
      let q = admin
        .from("activity_logs")
        .select("id, event_type, user_id, actor_label, page, target, device_type, browser_type, screen_size, created_at")
        .gte("created_at", sinceIso)
        .order("created_at", { ascending: false })
        .limit(maxRows);

      if (eventFilter) q = q.eq("event_type", eventFilter);
      if (actorFilter === "visitor") q = q.is("user_id", null);
      if (actorFilter === "member") q = q.not("user_id", "is", null);

      const { data: logs, error } = await q;
      if (error) return errorResponse("Could not load activity log.", 500);
      const rows = logs ?? [];

      if (action === "admin_export_csv") {
        return jsonResponse({ rows });
      }

      const dailyMap = new Map<string, number>();
      const pageMap = new Map<string, number>();
      const deviceMap = new Map<string, number>();
      const activePlayerSet = new Set<string>();

      for (const r of rows) {
        const day = String(r.created_at || "").slice(0, 10);
        if (r.event_type === "visit" || r.event_type === "login") {
          dailyMap.set(day, (dailyMap.get(day) ?? 0) + 1);
        }
        if (r.user_id) activePlayerSet.add(r.user_id);
        if (r.page) pageMap.set(r.page, (pageMap.get(r.page) ?? 0) + 1);
        const dev = r.device_type || "Unknown";
        deviceMap.set(dev, (deviceMap.get(dev) ?? 0) + 1);
      }

      return jsonResponse({
        days,
        total_events: rows.length,
        active_players: activePlayerSet.size,
        daily_visits: Array.from(dailyMap.entries())
          .sort((a, b) => b[0].localeCompare(a[0]))
          .slice(0, 30)
          .map(([date, count]) => ({ date, count })),
        popular_pages: Array.from(pageMap.entries())
          .sort((a, b) => b[1] - a[1])
          .slice(0, 12)
          .map(([page, count]) => ({ page, count })),
        devices: Array.from(deviceMap.entries())
          .sort((a, b) => b[1] - a[1])
          .map(([device, count]) => ({ device, count })),
        recent_events: rows.slice(0, 150),
      });
    }

    return errorResponse("Unknown action.", 400);
  } catch (err) {
    console.error("activity function error:", err);
    return errorResponse("Unexpected server error.", 500);
  }
});
