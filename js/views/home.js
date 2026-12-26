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
  shortResult,
} from "../dom.js";
import {
  fetchProfilesByIds,
  fetchRecentFinishedGames,
  fetchStandings,
} from "../supabase.js";

export async function renderHome(container) {
  clear(container);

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
        el("p", {
          class: "muted small",
          style: "margin: 0.15rem 0 0;",
          text: "Standings and finished games",
        }),
      ),
      el(
        "div",
        { class: "row" },
        el("a", { href: "#/computer", class: "btn btn-sm", text: "vs Computer" }),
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

    // Standings table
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
            el(
              "td",
              {},
              el("a", {
                href: `#/player/${row.id}`,
                text: row.display_name,
              }),
            ),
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

    // Recent finished games
    clear(gamesCard);
    gamesCard.appendChild(
      el("div", { class: "card-header" }, el("h2", { text: "Recent finished games" })),
    );

    if (games.length === 0) {
      gamesCard.appendChild(emptyState("No finished games yet."));
    } else {
      const list = el("div", { class: "list" });
      for (const g of games) {
        const whiteName = profiles.get(g.white_id)?.display_name || "Unknown";
        const blackName = profiles.get(g.black_id)?.display_name || "Unknown";
        const tc = formatTimeControl(g.time_initial_ms, g.time_increment_ms);
        const reason = formatEndReason(g.end_reason);
        const dateStr = formatDate(g.finished_at || g.created_at);
        const metaParts = [formatMode(g.mode)];
        if (tc) metaParts.push(tc);
        if (reason) metaParts.push(reason);
        if (dateStr) metaParts.push(dateStr);

        list.appendChild(
          el(
            "div",
            { class: "list-item" },
            el(
              "div",
              { class: "list-item-main" },
              el("a", {
                class: "game-link-title",
                href: `#/game/${g.id}`,
                text: `${whiteName} vs ${blackName}`,
              }),
              el(
                "div",
                { class: "row", style: "gap: 0.35rem;" },
                el("span", { class: "small dim", text: metaParts.join(" · ") }),
                g.edited_by_admin ? el("span", { class: "edited-tag", text: "edited by admin" }) : null,
              ),
            ),
            el("a", {
              class: "result-pill",
              href: `#/game/${g.id}`,
              text: shortResult(g.result),
            }),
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
