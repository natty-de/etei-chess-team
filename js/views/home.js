import { CONFIG, isConfigured } from "../config.js";
import {
  alertBox,
  clear,
  el,
  emptyState,
  formatDate,
  formatEndReason,
  formatMode,
  formatPoints,
  formatTimeControl,
  loadingState,
} from "../dom.js";
import { createOutcomeIcon } from "../icons.js";
import {
  fetchProfilesByIds,
  fetchRecentFinishedGames,
  fetchStandings,
} from "../supabase.js";

export async function renderHome(container, { profile = null, accountMeta = null } = {}) {
  clear(container);

  const isPlayer = Boolean(profile && profile.active && profile.role === "player");
  const isTeamViewer = Boolean(profile && profile.active && (profile.role === "admin" || accountMeta?.is_team_member !== false));

  // Wave 2b: Public users and visitors see Forge Chess lobby (never ETEI team standings/data).
  if (!isTeamViewer) {
    container.appendChild(
      el(
        "div",
        { class: "stack" },
        el(
          "section",
          { class: "card stack-sm" },
          el("h1", { text: CONFIG.PUBLIC_SITE_NAME || "Forge Chess" }),
          el(
            "div",
            { class: "row" },
            el("a", { href: "#/computer", class: "btn btn-primary btn-sm", text: "Vs Computer" }),
            el("a", { href: "#/analysis", class: "btn btn-sm", text: "Analysis" }),
            profile
              ? el("a", { href: "#/social", class: "btn btn-sm", text: "Friends & Quick Match" })
              : el("a", { href: "#/login", class: "btn btn-sm btn-ghost", text: "Log in / Sign up" }),
          ),
        ),
      ),
    );
    return;
  }

  const root = el("div", { class: "stack" });
  container.appendChild(root);

  root.appendChild(
    el(
      "div",
      { class: "row-between" },
      el(
        "div",
        {},
        el("h1", { text: CONFIG.TEAM_NAME }),
      ),
      el(
        "div",
        { class: "row" },
        el("a", { href: "#/computer", class: "btn btn-sm", text: "vs Computer" }),
        isPlayer ? el("a", { href: "#/play-coach", class: "btn btn-sm", text: "Play Coach" }) : null,
        el("a", { href: "#/analysis", class: "btn btn-sm btn-ghost", text: "Analysis" }),
      ),
    ),
  );

  if (!isConfigured()) {
    root.appendChild(
      alertBox(
        "Supabase is not configured yet. Add your SUPABASE_URL and SUPABASE_ANON_KEY in js/config.js (see README.md).",
        "warn",
      ),
    );
    return;
  }

  const standingsCard = el(
    "section",
    { class: "card" },
    el("div", { class: "card-header" }, el("h2", { text: "Standings" })),
    loadingState("Loading standings..."),
  );

  const gamesCard = el(
    "section",
    { class: "card" },
    el("div", { class: "card-header" }, el("h2", { text: "Recent finished games" })),
    loadingState("Loading games..."),
  );

  root.appendChild(standingsCard);
  root.appendChild(gamesCard);

  try {
    const [standings, games] = await Promise.all([
      fetchStandings(),
      fetchRecentFinishedGames(20),
    ]);

    const playerIds = games.flatMap((g) => [g.white_id, g.black_id]);
    const profiles = await fetchProfilesByIds(playerIds);

    clear(standingsCard);
    standingsCard.appendChild(
      el("div", { class: "card-header" }, el("h2", { text: "Standings" })),
    );

    if (standings.length === 0) {
      standingsCard.appendChild(emptyState("No active players yet."));
    } else {
      const tbody = el("tbody");
      standings.forEach((row, idx) => {
        tbody.appendChild(
          el(
            "tr",
            {},
            el("td", { class: "dim", style: "width: 1.8rem;", text: String(idx + 1) }),
            el("td", {}, el("a", { href: `#/player/${row.id}`, text: row.display_name })),
            el("td", { class: "num", text: String(row.played) }),
            el("td", { class: "num", text: String(row.wins) }),
            el("td", { class: "num", text: String(row.draws) }),
            el("td", { class: "num", text: String(row.losses) }),
            el(
              "td",
              { class: "num", style: "font-weight: 700; color: var(--cyan-bright);" },
              formatPoints(row.points),
            ),
          ),
        );
      });

      standingsCard.appendChild(
        el(
          "div",
          { class: "table-wrap" },
          el(
            "table",
            {},
            el(
              "thead",
              {},
              el(
                "tr",
                {},
                el("th", { text: "#" }),
                el("th", { text: "Player" }),
                el("th", { class: "num", text: "P" }),
                el("th", { class: "num", text: "W" }),
                el("th", { class: "num", text: "D" }),
                el("th", { class: "num", text: "L" }),
                el("th", { class: "num", text: "Pts" }),
              ),
            ),
            tbody,
          ),
        ),
      );
    }

    clear(gamesCard);
    gamesCard.appendChild(
      el("div", { class: "card-header" }, el("h2", { text: "Recent finished games" })),
    );

    if (games.length === 0) {
      gamesCard.appendChild(emptyState("No finished games yet."));
    } else {
      const list = el("div", { class: "list" });
      for (const g of games) {
        const whiteName = g.white_id ? (profiles.get(g.white_id)?.display_name || "Deleted player") : "Deleted player";
        const blackName = g.black_id ? (profiles.get(g.black_id)?.display_name || "Deleted player") : "Deleted player";
        const whiteOutcome = g.result === "1-0" ? "win" : g.result === "0-1" ? "loss" : "draw";
        const blackOutcome = g.result === "0-1" ? "win" : g.result === "1-0" ? "loss" : "draw";
        const tc = formatTimeControl(g.time_initial_ms, g.time_increment_ms);
        const reason = formatEndReason(g.end_reason);
        const dateStr = formatDate(g.finished_at || g.created_at);
        const metaParts = [formatMode(g.mode)];
        if (tc) metaParts.push(tc);
        if (reason) metaParts.push(reason);
        if (dateStr) metaParts.push(dateStr);

        list.appendChild(
          el(
            "a",
            { class: "list-item game-history-link", href: `#/game/${g.id}` },
            el(
              "div",
              { class: "list-item-main" },
              el(
                "div",
                { class: "home-game-pair" },
                el(
                  "span",
                  { class: "home-game-side" },
                  createOutcomeIcon(whiteOutcome),
                  el("span", { class: "game-link-title", text: whiteName }),
                ),
                el(
                  "span",
                  { class: "home-game-side" },
                  createOutcomeIcon(blackOutcome),
                  el("span", { class: "game-link-title", text: blackName }),
                ),
              ),
              el(
                "div",
                { class: "row", style: "gap: 0.35rem;" },
                el("span", { class: "small dim", text: metaParts.join(" · ") }),
                g.edited_by_admin ? el("span", { class: "edited-tag", text: "edited by admin" }) : null,
              ),
            ),
          ),
        );
      }
      gamesCard.appendChild(list);
    }
  } catch (err) {
    clear(standingsCard);
    standingsCard.appendChild(alertBox(err.message || "Could not load data.", "error"));
    clear(gamesCard);
    gamesCard.appendChild(el("div", { class: "small muted", text: "Please try refreshing the page." }));
  }
}
