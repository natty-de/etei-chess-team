import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { corsHeaders, errorResponse, jsonResponse } from "../_shared/cors.ts";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_MESSAGE_LEN = 1000;
const EDIT_WINDOW_MS = 60 * 60 * 1000; // 1 hour
const RATE_LIMIT_COUNT = 10;
const RATE_LIMIT_WINDOW_MS = 10 * 1000;

interface ProfileRow {
  id: string;
  role: "admin" | "player";
  active: boolean;
  display_name: string;
}

interface ConvRow {
  id: string;
  kind: "team" | "dm";
  user_low: string | null;
  user_high: string | null;
}

function canonicalPair(a: string, b: string): [string, string] {
  return a < b ? [a, b] : [b, a];
}

function isMemberOf(conv: ConvRow, userId: string): boolean {
  if (conv.kind === "team") return true;
  return conv.user_low === userId || conv.user_high === userId;
}

function charLength(str: string): number {
  return Array.from(str).length;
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

  // Always derive caller identity strictly from verified JWT (NEVER trust body.sender_id!)
  const { data: userData, error: authError } = await authClient.auth.getUser(token);
  if (authError || !userData?.user) {
    return errorResponse("Invalid or expired session. Please log in again.", 401);
  }
  const userId = userData.user.id;

  const { data: caller, error: callerErr } = await admin
    .from("profiles")
    .select("id, role, active, display_name")
    .eq("id", userId)
    .maybeSingle<ProfileRow>();

  if (callerErr || !caller) {
    return errorResponse("Profile not found.", 403);
  }
  if (!caller.active) {
    return errorResponse("Your account has been removed.", 403);
  }

  const action = typeof body.action === "string" ? body.action : "";

  async function isBlockedEitherWay(a: string, b: string): Promise<{ byA: boolean; byB: boolean }> {
    const { data } = await admin
      .from("chat_blocks")
      .select("blocker_id, blocked_id")
      .or(`and(blocker_id.eq.${a},blocked_id.eq.${b}),and(blocker_id.eq.${b},blocked_id.eq.${a})`);
    let byA = false;
    let byB = false;
    for (const row of data ?? []) {
      if (row.blocker_id === a && row.blocked_id === b) byA = true;
      if (row.blocker_id === b && row.blocked_id === a) byB = true;
    }
    return { byA, byB };
  }

  try {
    switch (action) {
      case "touch_presence": {
        const nowIso = new Date().toISOString();
        const { error } = await admin
          .from("player_presence")
          .upsert({ user_id: userId, last_seen_at: nowIso }, { onConflict: "user_id" });
        if (error) return errorResponse("Could not update presence.", 500);
        return jsonResponse({ last_seen_at: nowIso });
      }

      case "open_dm": {
        const peerId = typeof body.peer_id === "string" ? body.peer_id.trim() : "";
        if (!UUID_RE.test(peerId)) return errorResponse("Invalid user ID.");
        if (peerId === userId) return errorResponse("You cannot message yourself.");

        const { data: peer } = await admin
          .from("profiles")
          .select("id, role, active, display_name")
          .eq("id", peerId)
          .maybeSingle<ProfileRow>();

        if (!peer) return errorResponse("User not found.", 404);
        if (!peer.active) return errorResponse("This player is no longer active.", 409);

        const [low, high] = canonicalPair(userId, peerId);
        // Lazy DM creation: do NOT insert a chat_conversations row until a message is actually sent!
        const { data: conv } = await admin
          .from("chat_conversations")
          .select("id, kind, user_low, user_high")
          .eq("kind", "dm")
          .eq("user_low", low)
          .eq("user_high", high)
          .maybeSingle<ConvRow>();

        const blocks = await isBlockedEitherWay(userId, peerId);
        return jsonResponse({
          conversation: conv ?? null,
          peer: { id: peer.id, display_name: peer.display_name, active: peer.active },
          blocked_by_me: blocks.byA,
          blocked_by_peer: blocks.byB,
        });
      }

      case "delete_chat_for_me": {
        let convId = typeof body.conversation_id === "string" ? body.conversation_id.trim() : "";
        const peerId = typeof body.peer_id === "string" ? body.peer_id.trim() : "";
        if (!UUID_RE.test(convId) && UUID_RE.test(peerId)) {
          const [low, high] = canonicalPair(userId, peerId);
          const { data: dm } = await admin
            .from("chat_conversations")
            .select("id")
            .eq("kind", "dm")
            .eq("user_low", low)
            .eq("user_high", high)
            .maybeSingle();
          convId = dm?.id || "";
        }
        if (!UUID_RE.test(convId)) return jsonResponse({ cleared: true });

        const { data: conv } = await admin
          .from("chat_conversations")
          .select("id, kind, user_low, user_high")
          .eq("id", convId)
          .maybeSingle<ConvRow>();
        if (!conv || !isMemberOf(conv, userId)) return errorResponse("Conversation not found.", 404);

        const { data: lastMsg } = await admin
          .from("chat_messages")
          .select("id")
          .eq("conversation_id", conv.id)
          .order("id", { ascending: false })
          .limit(1)
          .maybeSingle();
        const clearId = Number(lastMsg?.id ?? 0);

        const { data: existingRead } = await admin
          .from("chat_reads")
          .select("last_read_message_id, cleared_before_id")
          .eq("conversation_id", conv.id)
          .eq("user_id", userId)
          .maybeSingle();

        const nextClear = Math.max(Number(existingRead?.cleared_before_id ?? 0), clearId);
        const nextRead = Math.max(Number(existingRead?.last_read_message_id ?? 0), nextClear);

        const { error: upErr } = await admin
          .from("chat_reads")
          .upsert(
            {
              conversation_id: conv.id,
              user_id: userId,
              last_read_message_id: nextRead,
              cleared_before_id: nextClear,
              updated_at: new Date().toISOString(),
            },
            { onConflict: "conversation_id,user_id" },
          );
        if (upErr) return errorResponse("Could not delete chat.", 500);
        return jsonResponse({ cleared: true, conversation_id: conv.id, cleared_before_id: nextClear });
      }

      case "send": {
        let convId = typeof body.conversation_id === "string" ? body.conversation_id.trim() : "";
        const peerIdForLazyDm = typeof body.peer_id === "string" ? body.peer_id.trim() : "";
        const rawText = typeof body.body === "string" ? body.body : "";
        const text = rawText.trim();

        if (!text) return errorResponse("Message cannot be empty.");
        if (charLength(text) > MAX_MESSAGE_LEN) {
          return errorResponse(`Message must be ${MAX_MESSAGE_LEN} characters or fewer.`);
        }

        let conv: ConvRow | null = null;
        if (!UUID_RE.test(convId) && UUID_RE.test(peerIdForLazyDm)) {
          if (peerIdForLazyDm === userId) return errorResponse("You cannot message yourself.");
          const { data: peer } = await admin
            .from("profiles")
            .select("id, active")
            .eq("id", peerIdForLazyDm)
            .maybeSingle();
          if (!peer || !peer.active) return errorResponse("This player is no longer active.", 409);
          const blocks = await isBlockedEitherWay(userId, peerIdForLazyDm);
          if (blocks.byA) return errorResponse("Unblock this user to send a message.", 403);
          if (blocks.byB) return errorResponse("You cannot send private messages to this user.", 403);
          const [low, high] = canonicalPair(userId, peerIdForLazyDm);
          const { data: existingDm } = await admin
            .from("chat_conversations")
            .select("id, kind, user_low, user_high")
            .eq("kind", "dm")
            .eq("user_low", low)
            .eq("user_high", high)
            .maybeSingle<ConvRow>();
          if (existingDm) {
            conv = existingDm;
          } else {
            const { data: created, error: createErr } = await admin
              .from("chat_conversations")
              .insert({ kind: "dm", user_low: low, user_high: high })
              .select("id, kind, user_low, user_high")
              .single<ConvRow>();
            if (createErr || !created) return errorResponse("Could not start conversation.", 500);
            conv = created;
          }
          convId = conv.id;
        } else {
          if (!UUID_RE.test(convId)) return errorResponse("Invalid conversation ID.");
          const { data: found } = await admin
            .from("chat_conversations")
            .select("id, kind, user_low, user_high")
            .eq("id", convId)
            .maybeSingle<ConvRow>();
          conv = found;
        }

        if (!conv || !isMemberOf(conv, userId)) {
          return errorResponse("Conversation not found.", 404);
        }

        // Enforce 2-way block on private chats
        if (conv.kind === "dm") {
          const peerId = conv.user_low === userId ? conv.user_high! : conv.user_low!;
          const blocks = await isBlockedEitherWay(userId, peerId);
          if (blocks.byA) {
            return errorResponse("Unblock this user to send a message.", 403);
          }
          if (blocks.byB) {
            return errorResponse("You cannot send private messages to this user.", 403);
          }
        }

        // Server-side rate limit: max 10 messages per 10 seconds per sender
        const cutoffIso = new Date(Date.now() - RATE_LIMIT_WINDOW_MS).toISOString();
        const { count: recentCount, error: rlErr } = await admin
          .from("chat_messages")
          .select("id", { count: "exact", head: true })
          .eq("sender_id", userId)
          .gte("created_at", cutoffIso);

        if (rlErr) {
          return errorResponse("Could not verify rate limit.", 500);
        }
        if ((recentCount ?? 0) >= RATE_LIMIT_COUNT) {
          return errorResponse(
            `Rate limit reached: max ${RATE_LIMIT_COUNT} messages per ${RATE_LIMIT_WINDOW_MS / 1000} seconds.`,
            429,
          );
        }

        const { data: inserted, error: insErr } = await admin
          .from("chat_messages")
          .insert({
            conversation_id: conv.id,
            sender_id: userId, // Always from verified JWT!
            body: text,
          })
          .select("id, conversation_id, sender_id, body, deleted_at, created_at")
          .single();

        if (insErr || !inserted) {
          return errorResponse("Could not send message.", 500);
        }

        // Advance sender's read marker so own message isn't unread
        await admin
          .from("chat_reads")
          .upsert(
            {
              conversation_id: conv.id,
              user_id: userId,
              last_read_message_id: inserted.id,
              updated_at: new Date().toISOString(),
            },
            { onConflict: "conversation_id,user_id" },
          );

        return jsonResponse({
          message: {
            ...inserted,
            sender_name: caller.display_name,
            sender_active: caller.active,
          },
        });
      }

      case "delete": {
        const msgId = Number(body.message_id);
        if (!Number.isInteger(msgId) || msgId <= 0) {
          return errorResponse("Invalid message ID.");
        }

        const { data: msg } = await admin
          .from("chat_messages")
          .select("id, conversation_id, sender_id, deleted_at")
          .eq("id", msgId)
          .maybeSingle();

        if (!msg) return errorResponse("Message not found.", 404);

        const { data: conv } = await admin
          .from("chat_conversations")
          .select("id, kind, user_low, user_high")
          .eq("id", msg.conversation_id)
          .maybeSingle<ConvRow>();

        if (!conv) return errorResponse("Conversation not found.", 404);

        const isOwn = msg.sender_id === userId && isMemberOf(conv, userId);
        const isAdminTeamDelete = caller.role === "admin" && conv.kind === "team";

        // Admin explicitly cannot touch other people's private chats!
        if (!isOwn && !isAdminTeamDelete) {
          return errorResponse("You cannot delete this message.", 403);
        }

        if (msg.deleted_at) {
          return jsonResponse({ message: { id: msg.id, conversation_id: msg.conversation_id, deleted_at: msg.deleted_at, body: "" } });
        }

        const nowIso = new Date().toISOString();
        const { data: updated, error: updErr } = await admin
          .from("chat_messages")
          .update({
            body: "",
            deleted_at: nowIso,
            deleted_by: userId,
          })
          .eq("id", msg.id)
          .select("id, conversation_id, sender_id, body, deleted_at, edited_at, created_at")
          .single();

        if (updErr || !updated) return errorResponse("Could not delete message.", 500);
        return jsonResponse({ message: updated });
      }

      case "edit": {
        const msgId = Number(body.message_id);
        const rawText = typeof body.body === "string" ? body.body : "";
        const text = rawText.trim();
        if (!Number.isInteger(msgId) || msgId <= 0) {
          return errorResponse("Invalid message ID.");
        }
        if (!text) return errorResponse("Message cannot be empty.");
        if (charLength(text) > MAX_MESSAGE_LEN) {
          return errorResponse(`Message must be ${MAX_MESSAGE_LEN} characters or fewer.`);
        }

        const { data: msg } = await admin
          .from("chat_messages")
          .select("id, conversation_id, sender_id, deleted_at, created_at")
          .eq("id", msgId)
          .maybeSingle();

        if (!msg) return errorResponse("Message not found.", 404);

        const { data: conv } = await admin
          .from("chat_conversations")
          .select("id, kind, user_low, user_high")
          .eq("id", msg.conversation_id)
          .maybeSingle<ConvRow>();

        if (!conv || !isMemberOf(conv, userId)) {
          return errorResponse("Conversation not found.", 404);
        }

        // Only the sender can edit their own message (admin cannot edit others' messages).
        if (msg.sender_id !== userId) {
          return errorResponse("You can only edit your own messages.", 403);
        }
        if (msg.deleted_at) {
          return errorResponse("Deleted messages cannot be edited.", 409);
        }

        const createdMs = Date.parse(msg.created_at);
        if (!Number.isFinite(createdMs) || Date.now() - createdMs > EDIT_WINDOW_MS) {
          return errorResponse("Messages can only be edited within 1 hour of sending.", 403);
        }

        const nowIso = new Date().toISOString();
        const { data: updated, error: updErr } = await admin
          .from("chat_messages")
          .update({
            body: text,
            edited_at: nowIso,
          })
          .eq("id", msg.id)
          .eq("sender_id", userId)
          .is("deleted_at", null)
          .select("id, conversation_id, sender_id, body, deleted_at, edited_at, created_at")
          .single();

        if (updErr || !updated) return errorResponse("Could not edit message.", 500);
        return jsonResponse({
          message: {
            ...updated,
            sender_name: caller.display_name,
            sender_active: caller.active,
          },
        });
      }

      case "mark_read": {
        const convId = typeof body.conversation_id === "string" ? body.conversation_id.trim() : "";
        const lastReadId = Number(body.last_read_message_id ?? 0);
        if (!UUID_RE.test(convId)) return errorResponse("Invalid conversation ID.");
        if (!Number.isInteger(lastReadId) || lastReadId < 0) return errorResponse("Invalid message ID.");

        const { data: conv } = await admin
          .from("chat_conversations")
          .select("id, kind, user_low, user_high")
          .eq("id", convId)
          .maybeSingle<ConvRow>();

        if (!conv || !isMemberOf(conv, userId)) {
          return errorResponse("Conversation not found.", 404);
        }

        const { data: existing } = await admin
          .from("chat_reads")
          .select("last_read_message_id")
          .eq("conversation_id", conv.id)
          .eq("user_id", userId)
          .maybeSingle();

        const nextRead = Math.max(Number(existing?.last_read_message_id ?? 0), lastReadId);
        const { error: upErr } = await admin
          .from("chat_reads")
          .upsert(
            {
              conversation_id: conv.id,
              user_id: userId,
              last_read_message_id: nextRead,
              updated_at: new Date().toISOString(),
            },
            { onConflict: "conversation_id,user_id" },
          );

        if (upErr) return errorResponse("Could not mark as read.", 500);
        return jsonResponse({ conversation_id: conv.id, last_read_message_id: nextRead });
      }

      case "block": {
        const peerId = typeof body.peer_id === "string" ? body.peer_id.trim() : "";
        if (!UUID_RE.test(peerId)) return errorResponse("Invalid user ID.");
        if (peerId === userId) return errorResponse("You cannot block yourself.");

        const { data: peer } = await admin
          .from("profiles")
          .select("id")
          .eq("id", peerId)
          .maybeSingle();
        if (!peer) return errorResponse("User not found.", 404);

        const { error } = await admin
          .from("chat_blocks")
          .upsert({ blocker_id: userId, blocked_id: peerId }, { onConflict: "blocker_id,blocked_id" });
        if (error) return errorResponse("Could not block user.", 500);
        return jsonResponse({ blocked: true, peer_id: peerId });
      }

      case "perm_delete_team": {
        if (caller.role !== "admin") {
          return errorResponse("Admin access required.", 403);
        }
        const rawIds = Array.isArray(body.message_ids) ? body.message_ids : [];
        const ids = [...new Set(rawIds.map((v) => Number(v)).filter((n) => Number.isInteger(n) && n > 0))];
        if (ids.length === 0 || ids.length > 100) {
          return errorResponse("Select between 1 and 100 team messages to delete.");
        }

        const { data: teamConv } = await admin
          .from("chat_conversations")
          .select("id")
          .eq("kind", "team")
          .maybeSingle();
        if (!teamConv) return errorResponse("Team room not found.", 404);

        // Strictly scope delete to the team conversation — private DMs can NEVER be touched!
        const { data: deleted, error: delErr } = await admin
          .from("chat_messages")
          .delete()
          .eq("conversation_id", teamConv.id)
          .in("id", ids)
          .select("id");

        if (delErr) return errorResponse("Could not delete team messages.", 500);
        return jsonResponse({ deleted_ids: (deleted ?? []).map((r) => r.id), conversation_id: teamConv.id });
      }

      case "reset_team_chat": {
        if (caller.role !== "admin") {
          return errorResponse("Admin access required.", 403);
        }
        const confirmText = typeof body.confirm_text === "string" ? body.confirm_text.trim() : "";
        if (confirmText !== "RESET TEAM CHAT") {
          return errorResponse('Type "RESET TEAM CHAT" to confirm.');
        }

        const { data: teamConv } = await admin
          .from("chat_conversations")
          .select("id")
          .eq("kind", "team")
          .maybeSingle();
        if (!teamConv) return errorResponse("Team room not found.", 404);

        const { count: beforeCount } = await admin
          .from("chat_messages")
          .select("id", { count: "exact", head: true })
          .eq("conversation_id", teamConv.id);

        const { error: delErr } = await admin
          .from("chat_messages")
          .delete()
          .eq("conversation_id", teamConv.id);
        if (delErr) return errorResponse("Could not reset team chat.", 500);

        await admin
          .from("chat_reads")
          .update({ last_read_message_id: 0, updated_at: new Date().toISOString() })
          .eq("conversation_id", teamConv.id);

        return jsonResponse({ reset: true, deleted_count: beforeCount ?? 0, conversation_id: teamConv.id });
      }

      case "unblock": {
        const peerId = typeof body.peer_id === "string" ? body.peer_id.trim() : "";
        if (!UUID_RE.test(peerId)) return errorResponse("Invalid user ID.");

        const { error } = await admin
          .from("chat_blocks")
          .delete()
          .eq("blocker_id", userId)
          .eq("blocked_id", peerId);
        if (error) return errorResponse("Could not unblock user.", 500);
        return jsonResponse({ blocked: false, peer_id: peerId });
      }

      default:
        return errorResponse("Unknown action.", 400);
    }
  } catch (err) {
    console.error("chat function error:", err);
    return errorResponse("Unexpected server error.", 500);
  }
});
