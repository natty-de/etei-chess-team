import { el, formatMode, formatTimeControl } from "./dom.js";
import { createNavIcon } from "./icons.js";
import { fetchMyGames, fetchProfilesByIds, gameAction, getSupabase, socialAction } from "./supabase.js";

export const CHALLENGE_EXPIRE_MS = 10 * 60 * 1000;
const TOAST_DURATION_MS = 8000;

export function isChallengeExpired(game, nowMs = Date.now()) {
  if (!game || game.status !== "invited") return false;
  const createdMs = Date.parse(game.created_at);
  if (!Number.isFinite(createdMs)) return false;
  return nowMs - createdMs >= CHALLENGE_EXPIRE_MS;
}

/**
 * Global challenge notification manager for signed-in players:
 * - Tracks active (non-expired) incoming challenges -> pulsing dot on Play icon (also on reload).
 * - Shows an 8-second toast pop-up with Accept & Decline when a NEW incoming challenge arrives.
 */
export function createChallengeNotifier({ onPendingChange }) {
  let activeProfile = null;
  let channel = null;
  let expiryTimer = null;
  let hasPending = false;
  const seenChallengeIds = new Set();
  const seenFriendReqIds = new Set();
  const activeToasts = new Map(); // gameId -> { node, timer }
  let initializedForId = null;
  let friendChannel = null;

  function getToastRoot() {
    let root = document.getElementById("toast-root");
    if (!root) {
      root = el("div", { id: "toast-root", class: "toast-root", "aria-live": "polite" });
      document.body.appendChild(root);
    }
    return root;
  }

  function removeToast(gameId) {
    const entry = activeToasts.get(gameId);
    if (!entry) return;
    window.clearTimeout(entry.timer);
    if (entry.node.parentNode) entry.node.parentNode.removeChild(entry.node);
    activeToasts.delete(gameId);
  }

  function clearAllToasts() {
    for (const id of [...activeToasts.keys()]) {
      removeToast(id);
    }
  }

  function setPending(next) {
    if (hasPending === next) return;
    hasPending = next;
    if (typeof onPendingChange === "function") onPendingChange(hasPending);
  }

  function scheduleExpiryCheck(pendingGames) {
    if (expiryTimer) {
      window.clearTimeout(expiryTimer);
      expiryTimer = null;
    }
    if (!pendingGames || pendingGames.length === 0) return;

    const now = Date.now();
    let earliestRemaining = Infinity;
    for (const g of pendingGames) {
      const createdMs = Date.parse(g.created_at);
      if (!Number.isFinite(createdMs)) continue;
      const remain = createdMs + CHALLENGE_EXPIRE_MS - now;
      if (remain < earliestRemaining) earliestRemaining = remain;
    }
    if (Number.isFinite(earliestRemaining)) {
      expiryTimer = window.setTimeout(() => refresh(false), Math.max(500, earliestRemaining + 250));
    }
  }

  async function showChallengeToast(game) {
    if (activeToasts.has(game.id)) return;
    let challengerName = "A teammate";
    try {
      const profiles = await fetchProfilesByIds([game.challenger_id]);
      challengerName = profiles.get(game.challenger_id)?.display_name || challengerName;
    } catch {
      // Fallback name
    }

    // Re-check in case challenge resolved while fetching name
    if (!activeProfile || isChallengeExpired(game)) return;

    const tc = formatTimeControl(game.time_initial_ms, game.time_increment_ms);
    const meta = game.mode === "online"
      ? `Online${tc ? ` · ${tc}` : " · No timer"}`
      : formatMode(game.mode);

    const errLine = el("div", { class: "small", style: "color: var(--danger-text);", hidden: true });

    const acceptBtn = el("button", {
      type: "button",
      class: "btn btn-sm btn-primary",
      text: "Accept",
      onClick: async () => {
        acceptBtn.disabled = true;
        declineBtn.disabled = true;
        try {
          const { game: started } = await gameAction({ action: "accept", game_id: game.id });
          removeToast(game.id);
          await refresh(false);
          window.location.hash = `#/game/${started.id}`;
        } catch (err) {
          errLine.textContent = err.message || "Could not accept.";
          errLine.hidden = false;
          acceptBtn.disabled = false;
          declineBtn.disabled = false;
          refresh(false);
        }
      },
    });

    const declineBtn = el("button", {
      type: "button",
      class: "btn btn-sm btn-ghost",
      text: "Decline",
      onClick: async () => {
        acceptBtn.disabled = true;
        declineBtn.disabled = true;
        try {
          await gameAction({ action: "decline", game_id: game.id });
          removeToast(game.id);
          await refresh(false);
        } catch (err) {
          errLine.textContent = err.message || "Could not decline.";
          errLine.hidden = false;
          acceptBtn.disabled = false;
          declineBtn.disabled = false;
          refresh(false);
        }
      },
    });

    const closeBtn = el(
      "button",
      {
        type: "button",
        class: "icon-btn",
        style: "width: 28px; height: 28px;",
        "aria-label": "Dismiss notification",
        onClick: () => removeToast(game.id),
      },
      createNavIcon("close", 16),
    );

    const toast = el(
      "div",
      { class: "challenge-toast stack-sm", role: "alert" },
      el(
        "div",
        { class: "row-between", style: "flex-wrap: nowrap; align-items: flex-start;" },
        el(
          "div",
          { class: "stack-sm", style: "gap: 0.15rem;" },
          el("strong", { text: "New challenge!" }),
          el("span", { class: "small", text: `${challengerName} · ${meta}` }),
        ),
        closeBtn,
      ),
      errLine,
      el("div", { class: "row" }, acceptBtn, declineBtn),
    );

    getToastRoot().appendChild(toast);
    const timer = window.setTimeout(() => removeToast(game.id), TOAST_DURATION_MS);
    activeToasts.set(game.id, { node: toast, timer });
  }

  async function refresh(allowToast = true) {
    if (!activeProfile || activeProfile.role !== "player") {
      setPending(false);
      return;
    }
    const uid = activeProfile.id;
    try {
      const myGames = await fetchMyGames(uid);
      if (!activeProfile || activeProfile.id !== uid) return;

      const nowMs = Date.now();
      const incomingPending = myGames.filter(
        (g) => g.status === "invited" && g.challenger_id !== uid && !isChallengeExpired(g, nowMs),
      );
      const pendingIds = new Set(incomingPending.map((g) => g.id));

      // Remove stale toasts for accepted/declined/cancelled/expired challenges
      for (const id of [...activeToasts.keys()]) {
        if (!pendingIds.has(id)) removeToast(id);
      }

      // On first load for this user, just seed seenChallengeIds (dot appears, no spam toast for old invites)
      const isInitial = initializedForId !== uid;
      initializedForId = uid;

      for (const g of incomingPending) {
        if (!seenChallengeIds.has(g.id)) {
          seenChallengeIds.add(g.id);
          if (!isInitial && allowToast) {
            showChallengeToast(g);
          }
        }
      }

      setPending(incomingPending.length > 0);
      scheduleExpiryCheck(incomingPending);

      // Friend request notifications
      try {
        const fRes = await socialAction({ action: "list_friends" });
        const incomingFriends = (fRes?.friends || []).filter((f) => f.status === "pending" && f.incoming);
        for (const f of incomingFriends) {
          if (!seenFriendReqIds.has(f.id)) {
            seenFriendReqIds.add(f.id);
            if (!isInitial && allowToast) {
              const tKey = `fr-${f.id}`;
              if (!activeToasts.has(tKey)) {
                const acceptF = el("button", {
                  type: "button", class: "btn btn-sm btn-primary", text: "Accept",
                  onClick: async () => { await socialAction({ action: "respond_friend", friendship_id: f.id, accept: true }).catch(() => {}); removeToast(tKey); },
                });
                const declineF = el("button", {
                  type: "button", class: "btn btn-sm btn-ghost", text: "Decline",
                  onClick: async () => { await socialAction({ action: "respond_friend", friendship_id: f.id, accept: false }).catch(() => {}); removeToast(tKey); },
                });
                const node = el("div", { class: "challenge-toast stack-sm", role: "status" },
                  el("strong", { text: `Friend request: ${f.display_name}` }),
                  el("div", { class: "row" }, acceptF, declineF),
                );
                getToastRoot().appendChild(node);
                activeToasts.set(tKey, { node, timer: window.setTimeout(() => removeToast(tKey), TOAST_DURATION_MS) });
              }
            }
          }
        }
        if (incomingFriends.length > 0) setPending(true);
      } catch {}
    } catch {
      // Ignore transient network errors
    }
  }

  function start(profile) {
    stop();
    if (!profile || profile.role !== "player") {
      setPending(false);
      return;
    }
    activeProfile = profile;
    refresh(false);

    const sb = getSupabase();
    if (sb) {
      channel = sb
        .channel(`challenge-notify-${profile.id}`)
        .on(
          "postgres_changes",
          { event: "*", schema: "public", table: "games" },
          (payload) => {
            const row = payload?.new;
            if (!row || !activeProfile) return;
            const involvesMe = row.white_id === activeProfile.id || row.black_id === activeProfile.id;
            if (involvesMe) {
              refresh(true);
            }
          },
        )
        .subscribe((status) => {
          if (status === "SUBSCRIBED") refresh(false);
        });
      friendChannel = sb
        .channel(`friend-notify-${profile.id}`)
        .on("postgres_changes", { event: "INSERT", schema: "public", table: "friendships" }, (payload) => {
          if (payload?.new?.addressee_id === activeProfile?.id) refresh(true);
        })
        .subscribe();
    }

    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onOnline);
  }

  function onVisible() {
    if (document.visibilityState === "visible") refresh(true);
  }

  function onOnline() {
    refresh(false);
  }

  function stop() {
    activeProfile = null;
    initializedForId = null;
    seenChallengeIds.clear();
    seenFriendReqIds.clear();
    clearAllToasts();
    if (expiryTimer) {
      window.clearTimeout(expiryTimer);
      expiryTimer = null;
    }
    const sb = getSupabase();
    if (channel && sb) {
      sb.removeChannel(channel);
      channel = null;
    }
    if (friendChannel && sb) {
      sb.removeChannel(friendChannel);
      friendChannel = null;
    }
    document.removeEventListener("visibilitychange", onVisible);
    window.removeEventListener("online", onOnline);
    setPending(false);
  }

  return {
    start,
    stop,
    refresh: () => refresh(false),
    hasPending: () => hasPending,
  };
}
