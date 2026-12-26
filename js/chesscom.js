// Official public chess.com API fetcher (no password, no auth, one request at a time).
// Respects rate limits with polite sequential delays and clear error messages.

const API_BASE = "https://api.chess.com/pub";
const archiveCache = new Map(); // username -> { archives, fetchedAt }
const monthGamesCache = new Map(); // url -> games[]

function sleep(ms) {
  return new Promise((r) => window.setTimeout(r, ms));
}

async function fetchJson(url) {
  let res;
  try {
    res = await fetch(url, {
      headers: { Accept: "application/json" },
    });
  } catch {
    throw new Error("Could not reach api.chess.com. Check your internet connection.");
  }
  if (res.status === 404) {
    const err = new Error("Chess.com user not found. Double-check the username spelling.");
    err.status = 404;
    throw err;
  }
  if (res.status === 429) {
    const err = new Error("Chess.com rate limit reached — please wait a minute and try again.");
    err.status = 429;
    throw err;
  }
  if (!res.ok) {
    const err = new Error(`Chess.com API error (${res.status}).`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

function normalizeResult(rawRes) {
  if (rawRes === "win") return "win";
  if (["checkmated", "timeout", "resigned", "lose", "abandoned"].includes(rawRes)) return "loss";
  return "draw";
}

function parseEcoOpening(pgn) {
  const m = String(pgn || "").match(/\[ECOUrl\s+"https:\/\/www\.chess\.com\/openings\/([^"]+)"\]/i);
  if (m) return decodeURIComponent(m[1]).replace(/-/g, " ").replace(/\s+\d+.*$/, "").trim();
  const eco = String(pgn || "").match(/\[Opening\s+"([^"]+)"\]/i);
  return eco ? eco[1].trim() : "";
}

/**
 * Fetches standard chess games for `username`, newest first, sequentially (1 request at a time).
 * Supports incremental loading (`offset`, `limit`) so the UI starts with 30 games and offers "Load more".
 */
export async function fetchChessComGames(username, { offset = 0, limit = 30 } = {}) {
  const clean = String(username || "").trim().toLowerCase();
  if (!clean || !/^[a-z0-9_-]{2,40}$/.test(clean)) {
    throw new Error("Enter a valid chess.com username (letters, numbers, _ or -).");
  }

  let archiveEntry = archiveCache.get(clean);
  if (!archiveEntry || Date.now() - archiveEntry.fetchedAt > 10 * 60 * 1000) {
    const data = await fetchJson(`${API_BASE}/player/${encodeURIComponent(clean)}/games/archives`);
    const archives = Array.isArray(data?.archives) ? data.archives.slice().reverse() : [];
    archiveEntry = { archives, fetchedAt: Date.now() };
    archiveCache.set(clean, archiveEntry);
  }

  const collected = [];
  const needed = offset + limit;

  for (const url of archiveEntry.archives) {
    if (collected.length >= needed) break;
    let games = monthGamesCache.get(url);
    if (!games) {
      await sleep(250); // Polite sequential spacing (1 request at a time)
      const data = await fetchJson(url);
      games = Array.isArray(data?.games) ? data.games : [];
      monthGamesCache.set(url, games);
    }

    // Standard chess with PGN only, newest first
    const standard = games
      .filter((g) => g && g.rules === "chess" && typeof g.pgn === "string" && g.pgn.trim().length > 0)
      .slice()
      .sort((a, b) => (b.end_time || 0) - (a.end_time || 0));

    for (const g of standard) {
      const isWhite = String(g.white?.username || "").toLowerCase() === clean;
      const mySide = isWhite ? g.white : g.black;
      collected.push({
        source: "chesscom",
        external_id: String(g.url || g.uuid || `${g.end_time}-${g.white?.username}-${g.black?.username}`),
        pgn: g.pgn,
        played_at: g.end_time ? new Date(g.end_time * 1000).toISOString() : null,
        time_class: g.time_class || "unknown",
        player_color: isWhite ? "w" : "b",
        result: normalizeResult(mySide?.result),
        opening_name: parseEcoOpening(g.pgn),
        has_clocks: g.pgn.includes("[%clk "),
      });
    }
  }

  return {
    games: collected.slice(offset, offset + limit),
    hasMore: collected.length > offset + limit || archiveEntry.archives.length > 0,
    totalFetched: collected.length,
  };
}
