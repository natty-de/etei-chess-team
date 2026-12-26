// CC0 chess openings book lookup (sourced from lichess-org/chess-openings).
// Loaded lazily once and cached in memory as exact + prefix maps.

let bookPromise = null;
let exactMap = null;
let prefixSet = null;

function normalizeSanList(sanMoves) {
  const parts = [];
  for (let i = 0; i < sanMoves.length; i += 2) {
    const n = Math.floor(i / 2) + 1;
    parts.push(`${n}. ${sanMoves[i]}${sanMoves[i + 1] ? ` ${sanMoves[i + 1]}` : ""}`);
  }
  return parts.join(" ");
}

export function initBookFromData(rawObject) {
  const map = new Map();
  const prefixes = new Set();

  for (const [pgn, name] of Object.entries(rawObject)) {
    const clean = pgn.trim().replace(/\s+/g, " ");
    map.set(clean, name);

    // Tokenize into SAN moves to record every strict prefix
    const tokens = clean.split(" ").filter((t) => !/^\d+\.$/.test(t));
    for (let len = 1; len <= tokens.length; len++) {
      prefixes.add(normalizeSanList(tokens.slice(0, len)));
    }
  }

  exactMap = map;
  prefixSet = prefixes;
}

export async function loadOpeningsBook() {
  if (exactMap && prefixSet) return true;
  if (!bookPromise) {
    bookPromise = fetch("./vendor/openings/openings.json")
      .then((res) => {
        if (!res.ok) throw new Error("Failed to load openings book");
        return res.json();
      })
      .then((data) => {
        initBookFromData(data);
        return true;
      })
      .catch(() => {
        exactMap = new Map();
        prefixSet = new Set();
        return false;
      });
  }
  return bookPromise;
}

/**
 * Checks whether the SAN move sequence `sanMoves` (array of SAN strings from ply 1)
 * is a known opening book line or prefix of one.
 */
export function lookupBookMove(sanMoves) {
  if (!exactMap || !prefixSet || !Array.isArray(sanMoves) || sanMoves.length === 0) {
    return { isBook: false, name: null };
  }
  const key = normalizeSanList(sanMoves);
  if (exactMap.has(key)) {
    return { isBook: true, name: exactMap.get(key) };
  }
  if (prefixSet.has(key)) {
    // Walk back to the nearest named opening line for display context
    for (let len = sanMoves.length - 1; len >= 1; len--) {
      const subKey = normalizeSanList(sanMoves.slice(0, len));
      if (exactMap.has(subKey)) {
        return { isBook: true, name: exactMap.get(subKey) };
      }
    }
    return { isBook: true, name: "Opening book" };
  }
  return { isBook: false, name: null };
}
