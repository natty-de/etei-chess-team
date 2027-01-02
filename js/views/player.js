import {
  alertBox,
  clear,
  confirmDialog,
  el,
  emptyState,
  formatDate,
  formatEndReason,
  formatMode,
  formatPoints,
  formatTimeControl,
  loadingState,
} from "../dom.js";
import { buildAllGamesPgn, buildPlayerCsv, downloadFile } from "../export.js";
import { createNavIcon, createOutcomeIcon } from "../icons.js";
import { chatAction, fetchPlayerPageData, fetchProfilesByIds } from "../supabase.js";

function safeSlug(name) {
  return String(name || "player")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "player";
}

export async function renderPlayer(container, playerId, { profile: viewerProfile, presence } = {}) {
  clear(container);
  container.appendChild(loadingState("Loading player..."));

  const isMember = Boolean(viewerProfile && viewerProfile.active);

  try {
    const data = await fetchPlayerPageData(playerId);
    if (!data) {
      clear(container);
      container.appendChild(
        el(
          "div",
          { class: "stack" },
          alertBox("Player not found.", "error"),
          el("a", { href: "#/players", class: "btn btn-ghost", text: "Back to Players" }),
        ),
      );
      return;
    }

    const { profile, games, record } = data;
    const otherIds = games.flatMap((g) => [g.white_id, g.black_id]);
    const profiles = await fetchProfilesByIds(otherIds);

    const isSelf = isMember && viewerProfile.id === profile.id;
    const online = isMember && presence ? presence.isOnline(profile.id) : false;

    const actionButtons = [];
    if (isMember && !isSelf && profile.active) {
      if (viewerProfile.role === "player") {
        actionButtons.push(
          el("a", {
            href: `#/play?challenge=${encodeURIComponent(profile.id)}`,
            class: "btn btn-sm btn-primary",
            text: "Challenge",
          }),
        );
      }
      actionButtons.push(
        el("a", {
          href: `#/chat/dm/${encodeURIComponent(profile.id)}`,
          class: "btn btn-sm",
          text: "Message",
        }),
      );
    }

    function openProfileActionsDrawer() {
      const dRoot = document.getElementById("drawer-root") || document.body;
      clear(dRoot);
      const closePanel = () => {
        document.removeEventListener("keydown", onEsc);
        clear(dRoot);
      };
      const onEsc = (e) => { if (e.key === "Escape") closePanel(); };

      const items = [];
      if (isMember && !isSelf && profile.active) {
        if (viewerProfile.role === "player") {
          items.push(el("a", { href: `#/play?challenge=${encodeURIComponent(profile.id)}`, class: "drawer-link drawer-primary", onClick: closePanel, text: "Challenge" }));
        }
        items.push(el("a", { href: `#/chat/dm/${encodeURIComponent(profile.id)}`, class: "drawer-link", onClick: closePanel, text: "Message" }));
        items.push(el("button", {
          type: "button",
          class: "drawer-link",
          text: "Delete chat (for me)",
          onClick: async () => {
            closePanel();
            const ok = await confirmDialog({ title: "Delete chat for you?", message: "Clears messages for you only.", confirmLabel: "Delete for me", danger: true });
            if (!ok) return;
            await chatAction({ action: "delete_chat_for_me", peer_id: profile.id }).catch(() => {});
          },
        }));
        items.push(el("button", {
          type: "button",
          class: "drawer-link drawer-logout",
          text: "Block player",
          onClick: async () => {
            closePanel();
            const ok = await confirmDialog({ title: `Block ${profile.display_name}?`, message: "Stops private messages both ways.", confirmLabel: "Block", danger: true });
            if (!ok) return;
            await chatAction({ action: "block", peer_id: profile.id }).catch(() => {});
          },
        }));
      }
      if (games.length > 0) {
        if (items.length) items.push(el("div", { class: "divider" }));
        items.push(el("button", {
          type: "button",
          class: "drawer-link",
          text: "Download games (.pgn)",
          onClick: () => {
            closePanel();
            downloadFile(`${safeSlug(profile.display_name)}-games.pgn`, buildAllGamesPgn(games, profiles), "application/x-chess-pgn");
          },
        }));
        items.push(el("button", {
          type: "button",
          class: "drawer-link",
          text: "Download games (.csv)",
          onClick: () => {
            closePanel();
            downloadFile(`${safeSlug(profile.display_name)}-games.csv`, buildPlayerCsv(games, profiles), "text/csv;charset=utf-8");
          },
        }));
      }

      const panel = el(
        "aside",
        { class: "drawer-panel", role: "dialog", "aria-label": `${profile.display_name} actions` },
        el("div", { class: "row-between", style: "margin-bottom: 0.6rem;" }, el("strong", { text: profile.display_name }), el("button", { type: "button", class: "icon-btn", "aria-label": "Close", onClick: closePanel }, createNavIcon("close", 18))),
        el("div", { class: "stack-sm" }, ...items),
      );
      const backdrop = el("div", { class: "drawer-backdrop", onClick: (e) => { if (e.target === backdrop) closePanel(); } }, panel);
      document.addEventListener("keydown", onEsc);
      dRoot.appendChild(backdrop);
    }

    const menuBtn = (actionButtons.length || games.length > 0)
      ? el("button", {
        type: "button",
        class: "icon-btn",
        "aria-label": "Profile actions",
        title: "Actions",
        text: "☰",
        style: "font-size: 1.1rem;",
        onClick: openProfileActionsDrawer,
      })
      : null;

    clear(container);
    const root = el("div", { class: "stack" });

    root.appendChild(
      el(
        "div",
        { class: "card stack-sm" },
        el(
          "div",
          { class: "row-between" },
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
            el("h1", { text: profile.display_name }),
            !profile.active ? el("span", { class: "badge", text: "Inactive" }) : null,
          ),
          menuBtn,
        ),
        profile.bio
          ? el("p", { style: "margin: 0.2rem 0 0; white-space: pre-wrap;", text: profile.bio })
          : el("p", { class: "muted small", style: "margin: 0;", text: "No bio yet." }),
        el(
          "div",
          { class: "stats-grid", style: "margin-top: 0.5rem;" },
          statBox("Played", String(record.played)),
          statBox("Wins", String(record.wins)),
          statBox("Draws", String(record.draws)),
          statBox("Losses", String(record.losses)),
          statBox("Points", formatPoints(record.points), true),
        ),
      ),
    );

    const exportBar = games.length > 0
      ? el(
        "div",
        { class: "export-row" },
        el("button", {
          type: "button",
          class: "btn btn-sm btn-ghost",
          text: "Download all (.pgn)",
          onClick: () => {
            const pgn = buildAllGamesPgn(games, profiles);
            downloadFile(`${safeSlug(profile.display_name)}-games.pgn`, pgn, "application/x-chess-pgn");
          },
        }),
        el("button", {
          type: "button",
          class: "btn btn-sm btn-ghost",
          text: "Download all (.csv)",
          onClick: () => {
            const csv = buildPlayerCsv(games, profiles);
            downloadFile(`${safeSlug(profile.display_name)}-games.csv`, csv, "text/csv;charset=utf-8");
          },
        }),
      )
      : null;

    const gamesCard = el(
      "section",
      { class: "card stack-sm" },
      el("div", { class: "row-between" }, el("h2", { text: "Finished games" }), exportBar),
    );

    if (games.length === 0) {
      gamesCard.appendChild(emptyState("No finished games yet."));
    } else {
      const list = el("div", { class: "list" });
      for (const g of games) {
        const isWhite = g.white_id === profile.id;
        const oppId = isWhite ? g.black_id : g.white_id;
        const oppName = oppId ? (profiles.get(oppId)?.display_name || "Deleted player") : "Deleted player";
        const colorText = isWhite ? "White" : "Black";
        let outcome = "draw";
        if (g.result === "1-0") outcome = isWhite ? "win" : "loss";
        else if (g.result === "0-1") outcome = isWhite ? "loss" : "win";

        const meta = [formatDate(g.finished_at || g.created_at), colorText, formatMode(g.mode)];
        const tc = formatTimeControl(g.time_initial_ms, g.time_increment_ms);
        if (tc) meta.push(tc);
        const reason = formatEndReason(g.end_reason);
        if (reason) meta.push(reason);

        const hasMoves = Boolean(g.pgn && g.pgn.trim() && g.end_reason !== "result_only");

        list.appendChild(
          el(
            "div",
            { class: "list-item", style: "flex-direction: column; align-items: stretch; gap: 0.45rem;" },
            el(
              "a",
              { class: "row-between game-history-link", href: `#/game/${g.id}`, style: "padding: 0.15rem 0;" },
              el(
                "div",
                { class: "list-item-main" },
                el("span", { class: "game-link-title", text: oppName }),
                el(
                  "div",
                  { class: "row", style: "gap: 0.35rem;" },
                  el("span", { class: "small dim", text: meta.filter(Boolean).join(" · ") }),
                  g.edited_by_admin ? el("span", { class: "edited-tag", text: "edited by admin" }) : null,
                ),
              ),
              createOutcomeIcon(outcome),
            ),
            el(
              "div",
              { class: "row", style: "gap: 0.35rem;" },
              el("a", { href: `#/game/${g.id}`, class: "btn btn-sm btn-ghost", text: "Replay" }),
              hasMoves
                ? el("a", { href: `#/game/${g.id}/review`, class: "btn btn-sm btn-ghost", text: "Review" })
                : null,
              hasMoves
                ? el("a", { href: `#/analysis?game=${g.id}`, class: "btn btn-sm btn-ghost", text: "Analysis" })
                : null,
            ),
          ),
        );
      }
      gamesCard.appendChild(list);
    }

    root.appendChild(gamesCard);
    container.appendChild(root);
  } catch (err) {
    clear(container);
    container.appendChild(
      el(
        "div",
        { class: "stack" },
        alertBox(err.message || "Could not load player.", "error"),
        el("a", { href: "#/", class: "btn btn-ghost", text: "Back to home" }),
      ),
    );
  }
}

function statBox(label, value, highlight = false) {
  return el(
    "div",
    { class: "stat-box" },
    el("div", { class: highlight ? "stat-value cyan" : "stat-value", text: value }),
    el("div", { class: "stat-label", text: label }),
  );
}
