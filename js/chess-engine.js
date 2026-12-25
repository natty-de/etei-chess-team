// Uses pinned chess.js@1.4.0 — exact same version used by the game Edge Function.
import { Chess } from "https://esm.sh/chess.js@1.4.0";

export { Chess };

export const INITIAL_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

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

export function buildReplaySnapshots(pgn) {
  const full = new Chess();
  const snapshots = [
    {
      fen: INITIAL_FEN,
      lastMove: null,
      san: null,
      ply: 0,
    },
  ];

  if (!pgn || pgn.trim().length === 0) {
    return snapshots;
  }

  try {
    full.loadPgn(pgn);
  } catch {
    return snapshots;
  }

  const moves = full.history({ verbose: true });
  const replay = new Chess();

  for (let i = 0; i < moves.length; i++) {
    const m = moves[i];
    const played = replay.move(m);
    if (!played) break;
    snapshots.push({
      fen: replay.fen(),
      lastMove: { from: played.from, to: played.to },
      san: played.san,
      ply: i + 1,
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
