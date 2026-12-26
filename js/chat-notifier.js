import { el } from "./dom.js";
import { createNavIcon } from "./icons.js";
import {
  fetchChatSummary,
  fetchMyActiveGameId,
  fetchProfilesByIds,
  getSupabase,
} from "./supabase.js";

const TOAST_MS = 6000;

/**
 * Global chat notifier for signed-in active members:
 * - Tracks live unread message count across Team room + user's DMs (updates nav badge).
 * - Shows a short pop-up for NEW incoming private messages, NEVER during the recipient's
 *   own active game.
 */
export function createChatNotifier({ onUnreadChange, getCurrentHash }) {
  let activeProfile = null;
  let channel = null;
  let activeConvId = null; // Currently open conversation in Chat view (suppresses toast for it)
  let totalUnread = 0;
  let convKindMap = new Map(); // convId -> { kind, peerId, peerName }
  let activeToasts = new Map(); // msgId -> { node, timer }
  const msgListeners = new Set();

  function getToastRoot() {
    let root = document.getElementById("toast-root");
    if (!root) {
      root = el("div", { id: "toast-root", class: "toast-root", "aria-live": "polite" });
      document.body.appendChild(root);
    }
    return root;
  }

  function removeToast(msgId) {
    const entry = activeToasts.get(msgId);
    if (!entry) return;
    window.clearTimeout(entry.timer);
    if (entry.node.parentNode) entry.node.parentNode.removeChild(entry.node);
    activeToasts.delete(msgId);
  }

  function clearToasts() {
    for (const id of [...activeToasts.keys()]) removeToast(id);
  }

  function setUnread(n) {
    const val = Math.max(0, Number(n) || 0);
    if (totalUnread === val) return;
    totalUnread = val;
    if (typeof onUnreadChange === "function") onUnreadChange(totalUnread);
  }

  async function refresh() {
    if (!activeProfile || !activeProfile.active) {
      setUnread(0);
      return;
    }
    try {
      const summary = await fetchChatSummary();
      const nextMap = new Map();
      let unread = 0;
      for (const row of summary) {
        nextMap.set(row.conversation_id, {
          kind: row.kind,
          peerId: row.peer_id,
          peerName: row.peer_name,
        });
        unread += Number(row.unread_count || 0);
      }
      convKindMap = nextMap;
      setUnread(unread);
    } catch {
      // ignore transient network errors
    }
  }

  async function maybeShowDmToast(row) {
    if (!activeProfile || !row || row.deleted_at) return;
    if (row.sender_id === activeProfile.id) return;
    if (activeConvId === row.conversation_id) return;

    // Never show private message pop-up while recipient is on or in their own active game!
    const hash = typeof getCurrentHash === "function" ? getCurrentHash() : (window.location.hash || "");
    if (hash.startsWith("#/game/")) {
      const myActiveId = await fetchMyActiveGameId(activeProfile.id).catch(() => null);
      if (myActiveId && hash.startsWith(`#/game/${myActiveId}`)) return;
    } else if (activeProfile.role === "player") {
      const myActiveId = await fetchMyActiveGameId(activeProfile.id).catch(() => null);
      if (myActiveId) return;
    }

    let info = convKindMap.get(row.conversation_id);
    if (!info) {
      await refresh();
      info = convKindMap.get(row.conversation_id);
    }
    if (!info || info.kind !== "dm") return;

    let senderName = info.peerName || "New message";
    if (!senderName || senderName === "New message") {
      try {
        const profs = await fetchProfilesByIds([row.sender_id]);
        senderName = profs.get(row.sender_id)?.display_name || senderName;
      } catch {
        // fallback
      }
    }

    if (activeToasts.has(row.id)) return;
    const preview = String(row.body || "").slice(0, 90) + (String(row.body || "").length > 90 ? "…" : "");

    const closeBtn = el(
      "button",
      {
        type: "button",
        class: "icon-btn",
        style: "width: 26px; height: 26px;",
        "aria-label": "Dismiss message notification",
        onClick: (e) => {
          e.stopPropagation();
          removeToast(row.id);
        },
      },
      createNavIcon("close", 15),
    );

    const toast = el(
      "div",
      {
        class: "challenge-toast stack-sm",
        role: "status",
        style: "cursor: pointer;",
        onClick: () => {
          removeToast(row.id);
          window.location.hash = `#/chat/dm/${row.sender_id}`;
        },
      },
      el(
        "div",
        { class: "row-between", style: "flex-wrap: nowrap; align-items: flex-start;" },
        el(
          "div",
          { class: "stack-sm", style: "gap: 0.12rem; min-width: 0;" },
          el("strong", { text: senderName }),
          el("span", { class: "small muted", style: "word-break: break-word;", text: preview }),
        ),
        closeBtn,
      ),
    );

    getToastRoot().appendChild(toast);
    const timer = window.setTimeout(() => removeToast(row.id), TOAST_MS);
    activeToasts.set(row.id, { node: toast, timer });
  }

  function start(profile) {
    stop();
    if (!profile || !profile.active) {
      setUnread(0);
      return;
    }
    const sb = getSupabase();
    if (!sb) return;
    activeProfile = profile;
    refresh();

    channel = sb
      .channel(`chat-messages-${profile.id}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "chat_messages" },
        (payload) => {
          for (const fn of [...msgListeners]) fn(payload);
          if (payload.eventType === "INSERT" && payload.new) {
            maybeShowDmToast(payload.new);
          }
          refresh();
        },
      )
      .subscribe((status) => {
        if (status === "SUBSCRIBED") refresh();
      });

    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onOnline);
  }

  function onVisible() {
    if (document.visibilityState === "visible") refresh();
  }

  function onOnline() {
    refresh();
  }

  function stop() {
    activeProfile = null;
    activeConvId = null;
    convKindMap.clear();
    clearToasts();
    const sb = getSupabase();
    if (channel && sb) {
      sb.removeChannel(channel);
      channel = null;
    }
    document.removeEventListener("visibilitychange", onVisible);
    window.removeEventListener("online", onOnline);
    setUnread(0);
  }

  return {
    start,
    stop,
    refresh,
    setActiveConversation: (id) => {
      activeConvId = id || null;
    },
    subscribeMessages: (fn) => {
      msgListeners.add(fn);
      return () => msgListeners.delete(fn);
    },
    getUnread: () => totalUnread,
  };
}
