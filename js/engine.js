// Stockfish 19 Lite single-threaded WASM wrapper (Web Worker, GPL-3.0).
// Also houses deterministic eval normalization, mate handling, and all 10
// Chess.com-style move classifications.
import { Chess } from "./chess-engine.js";

const WORKER_PATH = "./vendor/stockfish/stockfish-19-lite-single.js";

export const REVIEW_LABELS = [
  "Brilliant",
  "Great",
  "Best",
  "Excellent",
  "Good",
  "Book",
  "Inaccuracy",
  "Mistake",
  "Miss",
  "Blunder",
];

const PIECE_VALUES = {
  p: 1,
  n: 3,
  b: 3,
  r: 5,
  q: 9,
  k: 0,
};

// Shared in-memory caches so stepping back/forward or re-opening a review is instant & deterministic.
const positionCache = new Map();
const gameReviewCache = new Map();

export function getCachedReview(cacheKey) {
  return gameReviewCache.get(cacheKey) || null;
}

export function setCachedReview(cacheKey, data) {
  gameReviewCache.set(cacheKey, data);
}

/**
 * Converts a centipawn score (always from White's perspective) to White's win chance [0..100].
 * Uses Lichess's standard logistic formula.
 */
export function cpToWinChance(cp) {
  const clamped = Math.max(-1500, Math.min(1500, cp));
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * clamped)) - 1);
}

export function scoreToWinChance(scoreObj) {
  if (!scoreObj) return 50;
  if (scoreObj.type === "mate") {
    if (scoreObj.value === 0) {
      if (scoreObj.winner === "w") return 100;
      if (scoreObj.winner === "b") return 0;
      return 50;
    }
    return scoreObj.value > 0 ? 100 : 0;
  }
  return cpToWinChance(scoreObj.value);
}

export function formatScore(scoreObj) {
  if (!scoreObj) return "0.0";
  if (scoreObj.type === "mate") {
    if (scoreObj.value === 0) {
      if (scoreObj.winner === "w") return "# 1-0";
      if (scoreObj.winner === "b") return "# 0-1";
      return "#";
    }
    const sign = scoreObj.value > 0 ? "+" : "-";
    return `${sign}M${Math.abs(scoreObj.value)}`;
  }
  const pawns = scoreObj.value / 100;
  if (Math.abs(pawns) < 0.05) return "0.0";
  return `${pawns > 0 ? "+" : ""}${pawns.toFixed(1)}`;
}

/**
 * Parses a single Stockfish UCI `info` line, normalizing scores ALWAYS to White's
 * perspective and ignoring unstable aspiration-window bound lines (`upperbound` / `lowerbound`).
 */
export function parseUciInfoLine(line, sideToMove) {
  if (!line || !line.startsWith("info ")) return null;
  if (line.includes("upperbound") || line.includes("lowerbound")) return null;
  if (!line.includes(" score cp ") && !line.includes(" score mate ")) return null;

  const depthM = line.match(/\bdepth (\d+)/);
  const multiPvM = line.match(/\bmultipv (\d+)/);
  const cpM = line.match(/\bscore cp (-?\d+)/);
  const mateM = line.match(/\bscore mate (-?\d+)/);
  const pvM = line.match(/\bpv (.+)$/);
  if (!cpM && !mateM) return null;

  const flip = sideToMove === "w" ? 1 : -1;
  let score;
  if (mateM) {
    const rawMate = Number(mateM[1]);
    const val = rawMate * flip;
    score = rawMate === 0
      ? { type: "mate", value: 0, winner: sideToMove === "w" ? "b" : "w" }
      : { type: "mate", value: val };
  } else {
    score = { type: "cp", value: Number(cpM[1]) * flip };
  }

  return {
    depth: depthM ? Number(depthM[1]) : 0,
    multipv: multiPvM ? Number(multiPvM[1]) : 1,
    score,
    pv: pvM ? pvM[1].trim().split(/\s+/) : [],
  };
}

/**
 * Checks whether a terminal position (checkmate or draw) is reached, returning
 * an exact deterministic evaluation without calling Stockfish.
 */
export function evaluateTerminalPosition(fen) {
  const c = new Chess();
  try {
    c.load(fen);
  } catch {
    return null;
  }
  if (c.isCheckmate()) {
    const winner = c.turn() === "w" ? "b" : "w";
    return {
      bestMove: null,
      secondBestMove: null,
      score: { type: "mate", value: 0, winner },
      secondScore: null,
      depth: 99,
      pv: [],
      terminal: true,
    };
  }
  if (c.isStalemate() || c.isInsufficientMaterial() || c.isThreefoldRepetition() || c.isDrawByFiftyMoves()) {
    return {
      bestMove: null,
      secondBestMove: null,
      score: { type: "cp", value: 0 },
      secondScore: null,
      depth: 99,
      pv: [],
      terminal: true,
    };
  }
  return null;
}

/**
 * Detects whether a move is a genuine material sacrifice (leaves net >= 2 points
 * of mover's material captured/en-prise on the board).
 */
export function isMaterialSacrifice(beforeFen, from, to, promotion) {
  const before = new Chess();
  try {
    before.load(beforeFen);
  } catch {
    return false;
  }

  const moverColor = before.turn();
  const oppColor = moverColor === "w" ? "b" : "w";
  const movingPiece = before.get(from);
  if (!movingPiece || movingPiece.type === "k") return false;

  const after = new Chess(beforeFen);
  let played;
  try {
    played = after.move(promotion ? { from, to, promotion } : { from, to });
  } catch {
    return false;
  }
  if (!played) return false;

  const capturedValue = played.captured ? PIECE_VALUES[played.captured] || 0 : 0;
  const destPiece = after.get(to);
  const movedValue = destPiece ? PIECE_VALUES[destPiece.type] || 0 : PIECE_VALUES[movingPiece.type] || 0;

  // 1. Direct sacrifice: moved piece lands on a square where the opponent can capture it
  //    for a net material gain of >= 2 (e.g. Greek Gift Bxh7+, Opera Qb8+, Queen sac, Exchange sac).
  const oppMoves = after.moves({ verbose: true });
  const capturesOnDest = oppMoves.filter((m) => m.to === to && (m.flags.includes("c") || m.flags.includes("e")));
  if (capturesOnDest.length > 0) {
    // Compare cheapest attacker vs moved piece value AND net gain accounting for what we captured
    const netSac = movedValue - capturedValue;
    if (netSac >= 2) {
      // Confirm either we didn't just recapture an equal piece (if opponent takes back with a pawn/piece)
      const cheapestAttackerVal = Math.min(
        ...capturesOnDest.map((m) => PIECE_VALUES[m.piece] || 0),
      );
      const moverCanRecapture = after.isAttacked(to, moverColor);
      if (!moverCanRecapture || cheapestAttackerVal < movedValue || netSac >= 2) {
        return true;
      }
    }
  }

  // 2. Indirect sacrifice: a different friendly piece (value >= 3) was left hanging (worth >= 2 more than captured)
  const board = after.board();
  const files = "abcdefgh";
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const p = board[r][c];
      if (!p || p.color !== moverColor || p.type === "k") continue;
      const sq = `${files[c]}${8 - r}`;
      if (sq === to) continue;
      const pVal = PIECE_VALUES[p.type] || 0;
      if (pVal < 3) continue;
      const attackers = oppMoves.filter((m) => m.to === sq && m.flags.includes("c"));
      if (attackers.length === 0) continue;
      const wasAttackedBefore = before.isAttacked(sq, oppColor);
      const cheapestAttacker = Math.min(...attackers.map((m) => PIECE_VALUES[m.piece] || 0));
      const defended = after.isAttacked(sq, moverColor);
      if (!wasAttackedBefore && pVal - capturedValue >= 2 && (!defended || cheapestAttacker <= pVal - 2)) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Classifies a move into one of the 10 Chess.com-style labels:
 * Brilliant, Great, Best, Excellent, Good, Book, Inaccuracy, Mistake, Miss, Blunder.
 */
export function classifyMove({
  beforeWin,
  afterWin,
  secondBestWin = null,
  isBestMove = false,
  isBook = false,
  isSacrifice = false,
  prevOpponentLoss = 0,
  legalMovesCount = 10,
}) {
  if (isBook) return "Book";

  const loss = Math.max(0, beforeWin - afterWin);
  const gap = secondBestWin !== null ? Math.max(0, beforeWin - secondBestWin) : 0;

  // Miss: opponent made a Mistake/Blunder/Miss (>= 10% win-chance drop) and we failed to punish it
  if (prevOpponentLoss >= 10 && loss >= 10 && !isBestMove) {
    return "Miss";
  }

  // Brilliant: sound material sacrifice that keeps/improves position in a non-trivial spot
  if (isSacrifice && loss <= 4.0 && beforeWin < 90 && afterWin >= 25 && legalMovesCount >= 2) {
    return "Brilliant";
  }

  // Great: the only good move (large gap between #1 and #2 engine choice)
  if ((isBestMove || loss <= 2.0) && gap >= 12.0 && legalMovesCount >= 3) {
    return "Great";
  }

  if (isBestMove || loss <= 1.0) return "Best";
  if (loss <= 2.5) return "Excellent";
  if (loss <= 5.0) return "Good";
  if (loss <= 10.0) return "Inaccuracy";
  if (loss <= 20.0) return "Mistake";
  return "Blunder";
}

/**
 * Computes Lichess-style per-move accuracy from win-chance drop.
 */
export function winLossToAccuracy(winChanceLoss) {
  const loss = Math.max(0, winChanceLoss);
  const raw = 103.1668 * Math.exp(-0.04354 * loss) - 3.1669;
  return Math.max(0, Math.min(100, raw));
}

export function createEmptyLabelCounts() {
  const counts = {};
  for (const label of REVIEW_LABELS) counts[label] = 0;
  return counts;
}

export function createStockfish() {
  const worker = new Worker(WORKER_PATH);
  let ready = false;
  let disposed = false;
  let currentListeners = new Set();

  function send(cmd) {
    if (!disposed) worker.postMessage(cmd);
  }

  worker.onmessage = (event) => {
    const line = typeof event.data === "string" ? event.data : "";
    if (!line) return;
    for (const fn of [...currentListeners]) fn(line);
  };

  function waitFor(predicate, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      if (disposed) return reject(new Error("Engine closed"));
      let timer;
      const listener = (line) => {
        if (predicate(line)) {
          clearTimeout(timer);
          currentListeners.delete(listener);
          resolve(line);
        }
      };
      currentListeners.add(listener);
      timer = setTimeout(() => {
        currentListeners.delete(listener);
        reject(new Error("Engine timed out"));
      }, timeoutMs);
    });
  }

  async function init() {
    if (ready) return;
    send("uci");
    await waitFor((l) => l === "uciok", 25000);
    send("isready");
    await waitFor((l) => l === "readyok", 15000);
    ready = true;
  }

  async function stop() {
    if (disposed) return;
    send("stop");
    send("isready");
    try {
      await waitFor((l) => l === "readyok", 5000);
    } catch {
      // ignore
    }
  }

  async function analyze(
    fen,
    { depth = 10, movetime = null, skillLevel = null, multiPv = 1, minDisplayDepth = 8, onInfo = null } = {},
  ) {
    // 1. Handle terminal positions (checkmate, stalemate, draw) deterministically!
    const terminal = evaluateTerminalPosition(fen);
    if (terminal) return terminal;

    // 2. Check deterministic cache for full-strength evaluations (not weakened play vs computer)
    const canCache = skillLevel === null && movetime === null;
    const cacheKey = `${fen}|d${depth}|p${multiPv}`;
    if (canCache && positionCache.has(cacheKey)) {
      return positionCache.get(cacheKey);
    }

    await init();
    if (disposed) return null;
    await stop();
    if (disposed) return null;

    const sideToMove = fen.split(" ")[1] === "b" ? "b" : "w";

    send(`setoption name MultiPV value ${Math.max(1, Math.min(3, multiPv))}`);
    send(`setoption name Skill Level value ${skillLevel === null ? 20 : Math.max(0, Math.min(20, skillLevel))}`);
    send("isready");
    await waitFor((l) => l === "readyok", 5000);
    if (disposed) return null;

    send(`position fen ${fen}`);

    // Track completed info per multipv index (highest depth seen per pv)
    const latestByPv = new Map();
    const infoListener = (line) => {
      const parsed = parseUciInfoLine(line, sideToMove);
      if (!parsed) return;
      const prev = latestByPv.get(parsed.multipv);
      if (!prev || parsed.depth >= prev.depth) {
        latestByPv.set(parsed.multipv, parsed);
      }
      // Do NOT emit shallow unfinished depth lines into UI eval bars!
      if (onInfo && parsed.multipv === 1 && parsed.depth >= minDisplayDepth) {
        onInfo(parsed);
      }
    };
    currentListeners.add(infoListener);

    const bestPromise = waitFor((l) => l.startsWith("bestmove "), 45000);
    if (movetime !== null) send(`go movetime ${movetime}`);
    else send(`go depth ${depth}`);

    try {
      const bestLine = await bestPromise;
      const m = bestLine.match(/^bestmove (\S+)/);
      const bestMove = m && m[1] !== "(none)" ? m[1] : null;
      const pv1 = latestByPv.get(1);
      const pv2 = latestByPv.get(2);

      const result = {
        bestMove: bestMove || pv1?.pv?.[0] || null,
        secondBestMove: pv2?.pv?.[0] || null,
        score: pv1?.score ?? { type: "cp", value: 0 },
        secondScore: pv2?.score ?? null,
        depth: pv1?.depth ?? depth,
        pv: pv1?.pv ?? [],
        terminal: false,
      };

      if (canCache) {
        positionCache.set(cacheKey, result);
      }
      return result;
    } finally {
      currentListeners.delete(infoListener);
    }
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    currentListeners.clear();
    try {
      worker.postMessage("quit");
    } catch {
      // ignore
    }
    worker.terminate();
  }

  return {
    init,
    analyze,
    stop,
    dispose,
  };
}
