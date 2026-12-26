import { alertBox, clear, el, emptyState, formatPoints, loadingState } from "../dom.js";
import { fetchPlayersDirectory } from "../supabase.js";

function formatLastSeen(iso) {
  if (!iso) return "Offline";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "Offline";
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return "Last seen just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `Last seen ${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `Last seen ${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return `Last seen ${diffDay}d ago`;
  return `Last seen ${new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" })}`;
}

export function renderPlayers(container, { profile, presence }) {
  clear(container);

  const isMember = Boolean(profile && profile.active);
  let disposed = false;
  let players = [];
  let onlineIds = presence ? presence.getOnlineIds() : new Set();
  let query = "";

  const root = el("div", { class: "stack" });
  root.appendChild(el("h1", { text: "Players" }));

  const searchInput = el("input", {
    type: "search",
    class: "input",
    placeholder: "Search players by name...",
    "aria-label": "Search players by name",
  });
  searchInput.addEventListener("input", () => {
    query = searchInput.value.trim().toLowerCase();
    renderList();
  });

  const listCard = el("section", { class: "card stack-sm" }, loadingState("Loading players..."));
  root.appendChild(searchInput);
  root.appendChild(listCard);
  container.appendChild(root);

  function renderList() {
    clear(listCard);
    const filtered = players.filter((p) => {
      // Do not list the logged-in user on the Players page
      if (isMember && p.id === profile.id) return false;
      if (!query) return true;
      return String(p.display_name || "").toLowerCase().includes(query);
    });

    if (filtered.length === 0) {
      listCard.appendChild(emptyState(query ? "No players match your search." : "No other active players yet."));
      return;
    }

    // Logged-in members: order by last seen newest first (online counts as now => on top;
    // never-seen players go last; ties broken alphabetically).
    // Visitors: alphabetical only (no online/last seen status).
    const nowMs = Date.now();
    const sorted = filtered.slice().sort((a, b) => {
      if (isMember) {
        const aOnline = onlineIds.has(a.id);
        const bOnline = onlineIds.has(b.id);
        const aSeen = aOnline ? nowMs : (a.last_seen_at ? Date.parse(a.last_seen_at) : -Infinity);
        const bSeen = bOnline ? nowMs : (b.last_seen_at ? Date.parse(b.last_seen_at) : -Infinity);
        const aValid = Number.isFinite(aSeen);
        const bValid = Number.isFinite(bSeen);
        if (aValid && bValid) {
          if (aOnline !== bOnline) return bOnline ? 1 : -1;
          if (aSeen !== bSeen) return bSeen - aSeen;
        } else if (aValid !== bValid) {
          return aValid ? -1 : 1;
        }
      }
      return String(a.display_name || "").localeCompare(String(b.display_name || ""), undefined, { sensitivity: "base" });
    });

    const list = el("div", { class: "list" });
    for (const p of sorted) {
      const online = isMember && onlineIds.has(p.id);
      const recordText = `${p.played} played · ${p.wins}W ${p.draws}D ${p.losses}L · ${formatPoints(p.points)} pts`;
      const statusText = isMember
        ? (online ? "Online" : formatLastSeen(p.last_seen_at))
        : "";

      list.appendChild(
        el(
          "a",
          { href: `#/player/${p.id}`, class: "list-item game-history-link" },
          el(
            "div",
            { class: "list-item-main" },
            el(
              "div",
              { class: "row", style: "gap: 0.45rem;" },
              isMember
                ? el("span", {
                  class: `status-dot ${online ? "online" : "offline"}`,
                  role: "img",
                  "aria-label": online ? "Online" : "Offline",
                  title: online ? "Online" : "Offline",
                })
                : null,
              el("span", { class: "game-link-title", text: p.display_name }),
            ),
            el(
              "span",
              { class: "small dim", text: statusText ? `${recordText} · ${statusText}` : recordText },
            ),
          ),
        ),
      );
    }
    listCard.appendChild(list);
  }

  let unsubPresence = null;
  if (isMember && presence) {
    unsubPresence = presence.subscribe((next) => {
      onlineIds = next;
      if (!disposed && players.length > 0) renderList();
    });
  }

  (async () => {
    try {
      players = await fetchPlayersDirectory();
      if (!disposed) renderList();
    } catch (err) {
      if (!disposed) {
        clear(listCard);
        listCard.appendChild(alertBox(err.message || "Could not load players.", "error"));
      }
    }
  })();

  return () => {
    disposed = true;
    if (unsubPresence) unsubPresence();
  };
}
