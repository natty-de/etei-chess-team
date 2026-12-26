import { getSupabase, touchPresenceRpc } from "./supabase.js";

// Private, RLS-authorized Realtime Presence channel (`team-presence`).
// Uses user's profile ID as the presence key so multiple open tabs count as ONE user.
// Only active logged-in members can subscribe or publish.

const HEARTBEAT_MS = 60 * 1000;

export function createPresenceManager() {
  let channel = null;
  let activeProfile = null;
  let heartbeatTimer = null;
  let onlineIds = new Set();
  const listeners = new Set();

  function emit() {
    const snap = new Set(onlineIds);
    for (const fn of [...listeners]) fn(snap);
  }

  function syncFromChannel() {
    if (!channel) return;
    const state = channel.presenceState() || {};
    const next = new Set();
    for (const [key, metas] of Object.entries(state)) {
      if (Array.isArray(metas) && metas.length > 0) {
        next.add(key);
      }
    }
    onlineIds = next;
    emit();
  }

  function beat() {
    if (!activeProfile) return;
    touchPresenceRpc().catch(() => {});
  }

  function start(profile) {
    stop();
    if (!profile || !profile.active) return;
    const sb = getSupabase();
    if (!sb) return;

    activeProfile = profile;
    beat();
    heartbeatTimer = window.setInterval(beat, HEARTBEAT_MS);

    channel = sb.channel("team-presence", {
      config: {
        private: true,
        presence: {
          key: profile.id,
        },
      },
    });

    channel
      .on("presence", { event: "sync" }, syncFromChannel)
      .on("presence", { event: "join" }, syncFromChannel)
      .on("presence", { event: "leave" }, syncFromChannel)
      .subscribe(async (status) => {
        if (status === "SUBSCRIBED" && activeProfile) {
          try {
            await channel.track({ user_id: activeProfile.id, at: Date.now() });
            syncFromChannel();
          } catch {
            // ignore track errors
          }
        }
      });

    window.addEventListener("beforeunload", handleUnload);
    document.addEventListener("visibilitychange", handleVisible);
  }

  function handleVisible() {
    if (document.visibilityState === "visible" && activeProfile) {
      beat();
    }
  }

  function handleUnload() {
    if (channel) {
      try {
        channel.untrack();
      } catch {
        // ignore
      }
    }
  }

  function stop() {
    activeProfile = null;
    if (heartbeatTimer) {
      window.clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    window.removeEventListener("beforeunload", handleUnload);
    document.removeEventListener("visibilitychange", handleVisible);
    const sb = getSupabase();
    if (channel && sb) {
      try {
        channel.untrack();
      } catch {
        // ignore
      }
      sb.removeChannel(channel);
      channel = null;
    }
    onlineIds = new Set();
    emit();
  }

  function subscribe(fn) {
    listeners.add(fn);
    fn(new Set(onlineIds));
    return () => listeners.delete(fn);
  }

  return {
    start,
    stop,
    subscribe,
    getOnlineIds: () => new Set(onlineIds),
    isOnline: (userId) => onlineIds.has(userId),
  };
}
