// Uses pinned chess.js@1.4.0 — exact same version used by the game Edge Function.
import { Chess } from "https://esm.sh/chess.js@1.4.0";

export { Chess };

export const INITIAL_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const PIECE_VALUES = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const STARTING_COUNTS = { p: 8, n: 2, b: 2, r: 2, q: 1 };
const ORDER = ["q", "r", "b", "n", "p"];

export function loadChess(pgn, fen) {
  const chess = new Chess();
  if (pgn && pgn.trim().length > 0) {
    chess.loadPgn(pgn);
    return chess;
  }
  if (fen && fen.trim().length > 0) {
    chess.load(fen);
  }
  return chess;
}

/**
 * Computes material totals currently on the board from a FEN string.
 */
export function computeMaterialFromFen(fen) {
  const chess = new Chess();
  try {
    chess.load(fen);
  } catch {
    return { white: 39, black: 39, advantage: 0 };
  }
  const board = chess.board();
  let white = 0;
  let black = 0;
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const p = board[r][c];
      if (!p) continue;
      const val = PIECE_VALUES[p.type] || 0;
      if (p.color === "w") white += val;
      else black += val;
    }
  }
  return { white, black, advantage: white - black };
}

/**
 * Fallback captured pieces computed purely from a bare FEN (used only when
 * no move history / PGN exists, e.g. loading a raw FEN in Analysis).
 */
export function computeCapturedFromFen(fen) {
  const chess = new Chess();
  try {
    chess.load(fen);
  } catch {
    return { byWhite: [], byBlack: [], advantage: 0 };
  }
  const wCounts = { p: 0, n: 0, b: 0, r: 0, q: 0 };
  const bCounts = { p: 0, n: 0, b: 0, r: 0, q: 0 };
  let whiteMat = 0;
  let blackMat = 0;
  const board = chess.board();

  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const p = board[r][c];
      if (!p || p.type === "k") continue;
      const val = PIECE_VALUES[p.type] || 0;
      if (p.color === "w") {
        wCounts[p.type]++;
        whiteMat += val;
      } else {
        bCounts[p.type]++;
        blackMat += val;
      }
    }
  }

  const byWhite = []; // Black pieces missing
  const byBlack = []; // White pieces missing
  for (const t of ORDER) {
    const missingB = Math.max(0, STARTING_COUNTS[t] - bCounts[t]);
    for (let i = 0; i < missingB; i++) byWhite.push(t);
    const missingW = Math.max(0, STARTING_COUNTS[t] - wCounts[t]);
    for (let i = 0; i < missingW; i++) byBlack.push(t);
  }

  return {
    byWhite,
    byBlack,
    advantage: whiteMat - blackMat,
  };
}

function sortCaptured(arr) {
  return [...arr].sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b));
}

/**
 * Builds replay snapshots WITH exact captured pieces (handling promotions,
 * captures of promoted pieces, en passant, and stepping through history)
 * and exact on-board material advantage (`+N`).
 */
export function buildReplaySnapshots(pgn) {
  const startCap = { byWhite: [], byBlack: [], advantage: 0 };
  const snapshots = [
    {
      fen: INITIAL_FEN,
      lastMove: null,
      san: null,
      ply: 0,
      captured: startCap,
    },
  ];

  if (!pgn || pgn.trim().length === 0) {
    return snapshots;
  }

  const full = new Chess();
  try {
    full.loadPgn(pgn);
  } catch {
    return snapshots;
  }

  const moves = full.history({ verbose: true });
  const replay = new Chess();
  const capturedByWhite = [];
  const capturedByBlack = [];

  for (let i = 0; i < moves.length; i++) {
    const m = moves[i];
    const played = replay.move(m);
    if (!played) break;

    if (played.captured) {
      if (played.color === "w") capturedByWhite.push(played.captured);
      else capturedByBlack.push(played.captured);
    }

    const mat = computeMaterialFromFen(replay.fen());
    snapshots.push({
      fen: replay.fen(),
      lastMove: { from: played.from, to: played.to },
      san: played.san,
      ply: i + 1,
      captured: {
        byWhite: sortCaptured(capturedByWhite),
        byBlack: sortCaptured(capturedByBlack),
        advantage: mat.advantage,
      },
    });
  }

  return snapshots;
}

export function getCheckedKingSquare(chess) {
  if (!chess.inCheck()) return null;
  const turn = chess.turn();
  const board = chess.board();
  const files = "abcdefgh";
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const piece = board[r][c];
      if (piece && piece.type === "k" && piece.color === turn) {
        return `${files[c]}${8 - r}`;
      }
    }
  }
  return null;
}

export function pairMoves(snapshots) {
  const pairs = [];
  for (let i = 1; i < snapshots.length; i += 2) {
    pairs.push({
      moveNumber: Math.ceil(i / 2),
      white: snapshots[i] || null,
      black: snapshots[i + 1] || null,
    });
  }
  return pairs;
}
