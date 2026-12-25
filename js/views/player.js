import {
  alertBox,
  clear,
  el,
  emptyState,
  formatDate,
  formatEndReason,
  formatMode,
  formatPoints,
  loadingState,
  shortResult,
} from "../dom.js";
import { fetchPlayerPageData, fetchProfilesByIds } from "../supabase.js";

export async function renderPlayer(container, playerId) {
  clear(container);
  container.appendChild(loadingState("Loading player..."));

  try {
    const data = await fetchPlayerPageData(playerId);
    if (!data) {
      clear(container);
      container.appendChild(
        el(
          "div",
          { class: "stack" },
          alertBox("Player not found.", "error"),
          el("a", { href: "#/", class: "btn btn-ghost", text: "Back to home" }),
        ),
      );
      return;
    }

    const { profile, games, record } = data;
    const otherIds = games.flatMap((g) => [g.white_id, g.black_id]);
    const profiles = await fetchProfilesByIds(otherIds);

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
            { class: "row" },
            el("h1", { text: profile.display_name }),
            !profile.active ? el("span", { class: "badge", text: "Inactive" }) : null,
          ),
          el("a", { href: "#/", class: "btn btn-sm btn-ghost", text: "Standings" }),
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

    const gamesCard = el(
      "section",
      { class: "card" },
      el("div", { class: "card-header" }, el("h2", { text: "Finished games" })),
    );

    if (games.length === 0) {
      gamesCard.appendChild(emptyState("No finished games yet."));
    } else {
      const list = el("div", { class: "list" });
      for (const g of games) {
        const isWhite = g.white_id === profile.id;
        const oppId = isWhite ? g.black_id : g.white_id;
        const oppName = profiles.get(oppId)?.display_name || "Unknown";
        const colorText = isWhite ? "White" : "Black";
        let outcome = "Draw";
        if (g.result === "1-0") outcome = isWhite ? "Win" : "Loss";
        else if (g.result === "0-1") outcome = isWhite ? "Loss" : "Win";

        const meta = [colorText, formatMode(g.mode)];
        const reason = formatEndReason(g.end_reason);
        if (reason) meta.push(reason);
        const dateStr = formatDate(g.finished_at || g.created_at);
        if (dateStr) meta.push(dateStr);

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
                text: `vs ${oppName}`,
              }),
              el("span", { class: "small dim", text: meta.join(" · ") }),
            ),
            el(
              "a",
              {
                class: "result-pill",
                href: `#/game/${g.id}`,
                text: `${outcome} ${shortResult(g.result)}`,
              },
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
