// Stockfish 19 Lite single-threaded WASM wrapper (Web Worker, GPL-3.0).
// Wave 1: deterministic fixed-depth analysis (no time limits), ucinewgame between
// positions, MultiPV 2, depth-16 re-check for candidate labels, and PV-verified sacrifices.
import { Chess } from "./chess-engine.js";

const WORKER_PATH = "./vendor/stockfish/stockfish-19-lite-single.js";

export const REVIEW_SCAN_DEPTH = 12;
export const REVIEW_VERIFY_DEPTH = 16;
export const REVIEW_DEPTH = REVIEW_SCAN_DEPTH;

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

// Shared in-memory caches so stepping back/forward or reloading review is consistent & instant.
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
 * Evaluates terminal positions (checkmate, stalemate, draw) deterministically without Stockfish.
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
      completed: true,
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
      completed: true,
    };
  }
  return null;
}

function materialBalanceForColor(chess, color) {
  const board = chess.board();
  let mine = 0;
  let opp = 0;
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const p = board[r][c];
      if (!p || p.type === "k") continue;
      const v = PIECE_VALUES[p.type] || 0;
      if (p.color === color) mine += v;
      else opp += v;
    }
  }
  return mine - opp;
}

/**
 * Converts a UCI principal variation array (e.g. ["e2e4","e7e5","g1f3"]) to SAN strings
 * starting from `fen`. Stops cleanly if any UCI move is illegal or malformed.
 */
export function pvToSan(fen, pvUci = [], maxPlies = 6) {
  if (!fen || !Array.isArray(pvUci) || pvUci.length === 0) return [];
  const c = new Chess();
  try {
    c.load(fen);
  } catch {
    return [];
  }
  const out = [];
  const limit = Math.min(pvUci.length, maxPlies);
  for (let i = 0; i < limit; i++) {
    const uci = pvUci[i];
    if (!uci || uci.length < 4) break;
    const from = uci.slice(0, 2);
    const to = uci.slice(2, 4);
    const promotion = uci.length >= 5 ? uci[4] : undefined;
    try {
      const m = c.move(promotion ? { from, to, promotion } : { from, to });
      if (!m) break;
      out.push(m.san);
    } catch {
      break;
    }
  }
  return out;
}

/**
 * Verifies a REAL, RARE sacrifice by following the engine's best-line PV after the move.
 * Fixes the previous bug where checking `maxDrop` falsely flagged EVERY normal equal
 * trade (e.g. Bxe7 Qxe7, Nxd4 Nxd4) as Brilliant because material dipped for 1 half-move!
 *
 * A real sacrifice must:
 * 1. NOT be a pawn-only push/trade (must offer a piece worth >= 3 OR leave a >= 3 piece hanging).
 * 2. NOT be a normal equal trade or recapture that breaks even along the PV.
 * 3. Along the engine PV (after opponent accepts AND mover follows up), the mover's NET
 *    material balance stays DOWN by >= 2 points at the END of the tactical sequence
 *    (or stays down >= 2 points after both sides trade down).
 */
export function verifySacrificeByPv(beforeFen, from, to, pvAfterMove = [], promotion = undefined) {
  const before = new Chess();
  try {
    before.load(beforeFen);
  } catch {
    return false;
  }

  const moverColor = before.turn();
  const movingPiece = before.get(from);
  if (!movingPiece || movingPiece.type === "k") return false;

  const matBefore = materialBalanceForColor(before, moverColor);
  const after = new Chess(beforeFen);
  let played;
  try {
    played = after.move(promotion ? { from, to, promotion } : { from, to });
  } catch {
    return false;
  }
  if (!played) return false;

  // Immediate checkmate or promotion to queen winning huge material isn't a sacrifice
  if (after.isCheckmate()) return false;

  // 1. Follow the engine's best line (PV) after the move when available
  if (Array.isArray(pvAfterMove) && pvAfterMove.length > 0) {
    const pvLine = new Chess(after.fen());
    const balances = [];
    const pliesToFollow = Math.min(pvAfterMove.length, 6);
    for (let i = 0; i < pliesToFollow; i++) {
      const uci = pvAfterMove[i];
      if (!uci || uci.length < 4) break;
      const mf = uci.slice(0, 2);
      const mt = uci.slice(2, 4);
      const mp = uci.length >= 5 ? uci[4] : undefined;
      let ok;
      try {
        ok = pvLine.move(mp ? { from: mf, to: mt, promotion: mp } : { from: mf, to: mt });
      } catch {
        break;
      }
      if (!ok) break;
      balances.push(materialBalanceForColor(pvLine, moverColor));
    }
    if (balances.length === 0) return false;

    // Crucial check: compare NET material at the END of the PV (after recaptures!)
    const matAfterSeq = balances[balances.length - 1];
    const netDrop = matBefore - matAfterSeq;

    // Also require that material dropped by >= 2 right on opponent's reply (ply 0)
    // AND stayed down >= 2 even after mover's follow-up (never just a delayed recapture).
    const immediateDrop = matBefore - balances[0];
    if (immediateDrop < 2 || netDrop < 2) {
      return false;
    }

    // Must not simply win back material on ply 2 (e.g. Qxe7 -> Qxe7, Nxd4 -> Nxd4)
    if (balances.length >= 2 && matBefore - balances[1] < 2) {
      return false;
    }
    // Only pieces (not single-pawn gambits) or huge >= 2 net drops count as Brilliant
    const movedVal = PIECE_VALUES[movingPiece.type] || 0;
    const capVal = played.captured ? PIECE_VALUES[played.captured] || 0 : 0;
    const offeredOwnPiece = movedVal >= 3 && movedVal - capVal >= 2;
    const hungOtherPiece = immediateDrop >= 3 && netDrop >= 3;
    return offeredOwnPiece || hungOtherPiece;
  }

  // 2. Fallback only when no PV was supplied (static check used only in offline tests):
  const capturedValue = played.captured ? PIECE_VALUES[played.captured] || 0 : 0;
  const destPiece = after.get(to);
  const movedValue = destPiece ? PIECE_VALUES[destPiece.type] || 0 : PIECE_VALUES[movingPiece.type] || 0;
  if (movedValue < 3) return false;
  const oppCaptures = after.moves({ verbose: true }).filter((m) => m.to === to && (m.flags.includes("c") || m.flags.includes("e")));
  if (oppCaptures.length > 0 && movedValue - capturedValue >= 2) {
    return true;
  }
  return false;
}

// Keep alias for backwards compatibility with any existing imports
export function isMaterialSacrifice(beforeFen, from, to, promotion) {
  return verifySacrificeByPv(beforeFen, from, to, [], promotion);
}

/**
 * Classifies a move into one of the 10 Chess.com-style labels.
 * Forced moves (legalMovesCount <= 1) are NEVER labeled Brilliant or Great.
 * Brilliant is strictly reserved for rare, sound, PV-verified sacrifices.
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
  const isForced = legalMovesCount <= 1;

  // Miss: opponent erred (>= 10% win-chance drop) and we failed to punish it
  if (prevOpponentLoss >= 10 && loss >= 10 && !isBestMove && !isForced) {
    return "Miss";
  }

  // Brilliant: RARE real verified sacrifice (not forced!), best or nearly best (loss <= 1.5%),
  // genuinely decisive/sound (not already +M/completely won or completely lost).
  if (!isForced && isSacrifice && (isBestMove || loss <= 1.5) && beforeWin < 88 && afterWin >= 30) {
    return "Brilliant";
  }

  // Great: only good move (large >= 12% gap over #2 move), never on forced single-legal-move positions
  if (!isForced && (isBestMove || loss <= 1.5) && gap >= 12.0 && legalMovesCount >= 2 && beforeWin < 92) {
    return "Great";
  }

  if (isBestMove || loss <= 1.0) return "Best";
  if (loss <= 2.5) return "Excellent";
  if (loss <= 5.0) return "Good";
  if (loss <= 10.0) return "Inaccuracy";
  if (loss <= 20.0) return "Mistake";
  return "Blunder";
}

export function explainMoveLabel({ label, loss = 0, gap = 0, bestMoveSan = "", openingName = "" }) {
  const lossStr = `${loss.toFixed(1)}%`;
  switch (label) {
    case "Brilliant":
      return "Rare, sound sacrifice — gives up material in the engine's best line while keeping a strong position.";
    case "Great":
      return `Only strong move here — second-best move was ${gap.toFixed(1)}% worse in win chance.`;
    case "Best":
      return "Top engine move (or tied within 1.0% win chance).";
    case "Excellent":
      return `Very strong move (only ${lossStr} win-chance drop).`;
    case "Good":
      return `Solid move (${lossStr} win-chance drop).`;
    case "Book":
      return openingName ? `Opening theory: ${openingName}.` : "Standard opening book move.";
    case "Inaccuracy":
      return `Slightly imprecise (${lossStr} win-chance drop).${bestMoveSan ? ` Better was ${bestMoveSan}.` : ""}`;
    case "Mistake":
      return `Serious error (${lossStr} win-chance drop).${bestMoveSan ? ` Best was ${bestMoveSan}.` : ""}`;
    case "Miss":
      return `Missed a chance to punish the opponent's last error (${lossStr} win-chance drop).${bestMoveSan ? ` Best was ${bestMoveSan}.` : ""}`;
    case "Blunder":
      return `Major blunder (${lossStr} win-chance drop).${bestMoveSan ? ` Best was ${bestMoveSan}.` : ""}`;
    default:
      return "";
  }
}

export function needsHighDepthRecheck(label) {
  return ["Brilliant", "Great", "Mistake", "Miss", "Blunder"].includes(label);
}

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

  function waitFor(predicate, timeoutMs = 120000) {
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
    await waitFor((l) => l === "uciok", 30000);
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
    {
      depth = REVIEW_SCAN_DEPTH,
      movetime = null,
      skillLevel = null,
      multiPv = 1,
      minDisplayDepth = 8,
      clearState = false,
      onInfo = null,
    } = {},
  ) {
    const terminal = evaluateTerminalPosition(fen);
    if (terminal) return terminal;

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

    // Clear engine hash/state between positions for repeatable, deterministic evaluations!
    if (clearState) {
      send("ucinewgame");
    }
    send(`setoption name MultiPV value ${Math.max(1, Math.min(3, multiPv))}`);
    send(`setoption name Skill Level value ${skillLevel === null ? 20 : Math.max(0, Math.min(20, skillLevel))}`);
    send("isready");
    await waitFor((l) => l === "readyok", 10000);
    if (disposed) return null;

    send(`position fen ${fen}`);

    const latestByPv = new Map();
    const infoListener = (line) => {
      const parsed = parseUciInfoLine(line, sideToMove);
      if (!parsed) return;
      const prev = latestByPv.get(parsed.multipv);
      if (!prev || parsed.depth >= prev.depth) {
        latestByPv.set(parsed.multipv, parsed);
      }
      if (onInfo && parsed.multipv === 1 && parsed.depth >= minDisplayDepth) {
        onInfo(parsed);
      }
    };
    currentListeners.add(infoListener);

    const bestPromise = waitFor((l) => l.startsWith("bestmove "), 120000);
    if (movetime !== null) send(`go movetime ${movetime}`);
    else send(`go depth ${depth}`);

    try {
      const bestLine = await bestPromise;
      const m = bestLine.match(/^bestmove (\S+)/);
      const bestMove = m && m[1] !== "(none)" ? m[1] : null;
      const pv1 = latestByPv.get(1);
      const pv2 = latestByPv.get(2);

      // Mark completed=true strictly when Stockfish finished searching and returned bestmove
      const result = {
        bestMove: bestMove || pv1?.pv?.[0] || null,
        secondBestMove: pv2?.pv?.[0] || null,
        score: pv1?.score ?? { type: "cp", value: 0 },
        secondScore: pv2?.score ?? null,
        depth: pv1?.depth ?? depth,
        pv: pv1?.pv ?? [],
        terminal: false,
        completed: true,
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
