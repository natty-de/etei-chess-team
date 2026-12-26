import { Chess } from "./chess-engine.js";

// Precise deterministic chess helpers for the Coach (chess.js, NEVER the LLM!).
// - Exact diagnosis of impossible/illegal moves ("no Black rook can reach e7",
//   "path blocked", "own piece on destination", "king left in check", "ambiguous").
// - Small-talk detection (natural reply, zero engine dump).
// - Markdown stripping (never show raw `**` in coach bubbles).
// - Pronoun / perspective resolution ("he/opponent/they" vs "I/me/my").

const PIECE_NAMES = {
  p: "pawn",
  n: "knight",
  b: "bishop",
  r: "rook",
  q: "queen",
  k: "king",
};

const FILES = "abcdefgh";

export function stripMarkdown(text) {
  return String(text ?? "")
    .replace(/\*\*(.*?)\*\*/g, "$1")
    .replace(/\*(.*?)\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*[-*]\s+/gm, "• ")
    .trim();
}

const SMALL_TALK_RE = /^(?:hi|hello|hey|thanks|thank you|thx|ty|ok|okay|i see|got it|makes sense|cool|nice|great|awesome|understood|sure|good|alright|bye|goodbye|oh ok|ah ok|aha|yep|yes|nope|no problem)[!.?\s]*$/i;

export function isSmallTalk(text) {
  const clean = String(text || "").trim();
  if (!clean || clean.length > 35) return false;
  return SMALL_TALK_RE.test(clean);
}

export function replyToSmallTalk(text) {
  const lower = String(text || "").trim().toLowerCase();
  if (/thank|thx|ty/.test(lower)) return "You're welcome! Ask whenever you want to check another move or line.";
  if (/hi|hello|hey/.test(lower)) return "Hey! Ask about this position, a move you're considering, or tap a quick question.";
  if (/bye|goodbye/.test(lower)) return "Good luck in your next games!";
  return "Glad that helps! Ask if you want to check another idea or variation.";
}

function sqToCoords(sq) {
  return { c: FILES.indexOf(sq[0]), r: 8 - Number(sq[1]) };
}

function coordsToSq(c, r) {
  return `${FILES[c]}${8 - r}`;
}

function findBlockersOnPath(chess, from, to) {
  const a = sqToCoords(from);
  const b = sqToCoords(to);
  const dc = Math.sign(b.c - a.c);
  const dr = Math.sign(b.r - a.r);
  const blockers = [];
  let c = a.c + dc;
  let r = a.r + dr;
  while (c !== b.c || r !== b.r) {
    if (c < 0 || c > 7 || r < 0 || r > 7) break;
    const sq = coordsToSq(c, r);
    if (chess.get(sq)) blockers.push(sq);
    c += dc;
    r += dr;
  }
  return blockers;
}

function canPieceGeometryReach(pieceType, color, from, to) {
  const a = sqToCoords(from);
  const b = sqToCoords(to);
  const dc = b.c - a.c;
  const dr = b.r - a.r;
  const adc = Math.abs(dc);
  const adr = Math.abs(dr);
  if (adc === 0 && adr === 0) return false;
  switch (pieceType) {
    case "n": return (adc === 1 && adr === 2) || (adc === 2 && adr === 1);
    case "b": return adc === adr;
    case "r": return dc === 0 || dr === 0;
    case "q": return dc === 0 || dr === 0 || adc === adr;
    case "k": return adc <= 1 && adr <= 1;
    case "p": {
      const dir = color === "w" ? -1 : 1; // row decreases going up for white
      if (dc === 0 && dr === dir) return true;
      if (dc === 0 && dr === 2 * dir && ((color === "w" && a.r === 6) || (color === "b" && a.r === 1))) return true;
      if (adc === 1 && dr === dir) return true;
      return false;
    }
    default: return false;
  }
}

function parseRequestedMove(sanRaw) {
  const s = String(sanRaw || "").trim().replace(/[!?+#]+$/g, "");
  if (!s) return null;
  if (s === "O-O" || s === "0-0") return { castle: "k" };
  if (s === "O-O-O" || s === "0-0-0") return { castle: "q" };
  const m = s.match(/^([KQRBN])?([a-h])?([1-8])?(x)?([a-h][1-8])(?:=([QRBN]))?$/);
  if (!m) return null;
  return {
    pieceType: m[1] ? m[1].toLowerCase() : "p",
    fromFile: m[2] || null,
    fromRank: m[3] || null,
    isCapture: Boolean(m[4]),
    to: m[5],
    promotion: m[6] ? m[6].toLowerCase() : null,
  };
}

/**
 * Checks whether `moveText` is legal in `fen`. If NOT, explains the EXACT reason
 * using chess.js board geometry (never guesses!).
 */
export function diagnoseMoveLegality(fen, moveText) {
  const chess = new Chess();
  try {
    chess.load(fen);
  } catch {
    return { legal: false, reason: "Invalid position (FEN)." };
  }

  const sideColor = chess.turn();
  const sideName = sideColor === "w" ? "White" : "Black";
  const clean = String(moveText || "").trim();

  // 1. Try playing directly via chess.js first
  try {
    const played = chess.move(clean);
    if (played) {
      return {
        legal: true,
        san: played.san,
        from: played.from,
        to: played.to,
        afterFen: chess.fen(),
      };
    }
  } catch {
    // Fall through to exact geometric diagnosis
  }

  // 2. Check ambiguity among legal moves with matching piece & destination
  const parsed = parseRequestedMove(clean);
  if (!parsed) {
    return { legal: false, reason: `"${clean}" is not a valid chess move notation.` };
  }

  if (parsed.castle) {
    const side = parsed.castle === "k" ? "kingside" : "queenside";
    return {
      legal: false,
      reason: `${sideName} cannot castle ${side} here (either castling rights are lost, pieces are in the way, or the king is in or passes through check).`,
    };
  }

  const legalMoves = chess.moves({ verbose: true });
  const samePieceDest = legalMoves.filter(
    (m) => m.piece === parsed.pieceType && m.to === parsed.to,
  );
  if (samePieceDest.length > 1) {
    const opts = samePieceDest.map((m) => m.san).join(" or ");
    return {
      legal: false,
      reason: `Ambiguous move: more than one ${sideName} ${PIECE_NAMES[parsed.pieceType]} can reach ${parsed.to} (specify ${opts}).`,
    };
  }

  // 3. Check own piece on destination
  const targetOccupant = chess.get(parsed.to);
  if (targetOccupant && targetOccupant.color === sideColor) {
    return {
      legal: false,
      reason: `Impossible: ${sideName}'s own ${PIECE_NAMES[targetOccupant.type]} is already on ${parsed.to}.`,
    };
  }

  // 4. Find all pieces of the requested type belonging to `sideColor`
  const board = chess.board();
  const candidates = [];
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const p = board[r][c];
      if (!p || p.color !== sideColor || p.type !== parsed.pieceType) continue;
      const sq = coordsToSq(c, r);
      if (parsed.fromFile && sq[0] !== parsed.fromFile) continue;
      if (parsed.fromRank && sq[1] !== parsed.fromRank) continue;
      candidates.push(sq);
    }
  }

  const pieceName = PIECE_NAMES[parsed.pieceType];
  if (candidates.length === 0) {
    return {
      legal: false,
      reason: `Impossible: ${sideName} has no ${pieceName} available for ${clean}.`,
    };
  }

  // 5. Check geometry -> blockers -> king left in check
  const geomReachable = candidates.filter((sq) => canPieceGeometryReach(parsed.pieceType, sideColor, sq, parsed.to));
  if (geomReachable.length === 0) {
    return {
      legal: false,
      reason: `Impossible: no ${sideName} ${pieceName} can reach ${parsed.to} from this position.`,
    };
  }

  // Sliding pieces (r, b, q) or double pawn push
  for (const sq of geomReachable) {
    if (["r", "b", "q"].includes(parsed.pieceType)) {
      const blockers = findBlockersOnPath(chess, sq, parsed.to);
      if (blockers.length > 0) {
        return {
          legal: false,
          reason: `Impossible: the path for ${sideName}'s ${pieceName} from ${sq} to ${parsed.to} is blocked on ${blockers.join(", ")}.`,
        };
      }
    }
  }

  // Pawn capture/push specifics
  if (parsed.pieceType === "p") {
    for (const sq of geomReachable) {
      const diag = sq[0] !== parsed.to[0];
      if (diag && !targetOccupant) {
        return {
          legal: false,
          reason: `Impossible: ${sideName}'s pawn on ${sq} can only move diagonally to ${parsed.to} to capture an enemy piece.`,
        };
      }
      if (!diag && targetOccupant) {
        return {
          legal: false,
          reason: `Impossible: ${sideName}'s pawn on ${sq} is blocked by a piece on ${parsed.to}.`,
        };
      }
      const blockers = findBlockersOnPath(chess, sq, parsed.to);
      if (blockers.length > 0) {
        return {
          legal: false,
          reason: `Impossible: ${sideName}'s pawn on ${sq} cannot jump over the piece on ${blockers[0]}.`,
        };
      }
    }
  }

  // If geometry & path are clear, check if moving leaves king in check!
  if (chess.inCheck()) {
    return {
      legal: false,
      reason: `Illegal: ${sideName}'s king is in check and ${clean} does not resolve the check.`,
    };
  }

  for (const sq of geomReachable) {
    // Check pin by checking whether pseudo-legal move puts own king in attack
    const test = new Chess(fen);
    try {
      // Remove piece and place at target to see if king is attacked
      const piece = test.get(sq);
      if (piece) {
        test.remove(sq);
        test.put(piece, parsed.to);
        const kingSq = findKing(test, sideColor);
        const opp = sideColor === "w" ? "b" : "w";
        if (kingSq && test.isAttacked(kingSq, opp)) {
          return {
            legal: false,
            reason: `Illegal: moving the ${sideName} ${pieceName} from ${sq} to ${parsed.to} would leave the ${sideName} king in check.`,
          };
        }
      }
    } catch {
      // ignore
    }
  }

  return {
    legal: false,
    reason: `Impossible: no ${sideName} ${pieceName} can legally play ${clean} here.`,
  };
}

function findKing(chess, color) {
  const b = chess.board();
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const p = b[r][c];
      if (p && p.type === "k" && p.color === color) return coordsToSq(c, r);
    }
  }
  return null;
}

/**
 * Extracts explicit "what if <move>" question targets, resolving whether the user means
 * the opponent ("he/she/they/opponent") or themselves ("I/my/me") and which FEN applies.
 */
export function resolveWhatIfQuestion(question, ctx) {
  const q = String(question || "").trim();
  const m = q.match(/(?:what if|what about|if|instead of|try|could|can)\s+(?:(?:\b(he|she|they|opponent|white|black)\b|\b(i|me|my)\b)\s+)?(?:(?:played|play|had played|moved|move|went|go)\s+)?(?:(?:\d+\.{1,3})\s*)?(O-O-O|O-O|[KQRBN][a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?[+#]?|[a-h]x[a-h][1-8](?:=[QRBN])?[+#]?|[a-h][1-8](?:=[QRBN])?[+#]?)\b/i);
  if (!m) return null;

  const thirdParty = m[1]?.toLowerCase() || null;
  const firstPerson = m[2]?.toLowerCase() || null;
  const moveSan = m[3];

  const curFen = ctx.fen;
  const beforeFen = ctx.beforeFen || null;
  const curTurn = curFen.split(" ")[1] === "b" ? "b" : "w";
  const beforeTurn = beforeFen ? (beforeFen.split(" ")[1] === "b" ? "b" : "w") : null;
  const userColor = ctx.userColor || null; // 'w' | 'b' | null

  let targetFen = curFen;
  let perspectiveLabel = curTurn === "w" ? "White" : "Black";

  if (thirdParty === "white" || thirdParty === "black") {
    const wanted = thirdParty === "white" ? "w" : "b";
    if (curTurn === wanted) targetFen = curFen;
    else if (beforeTurn === wanted) targetFen = beforeFen;
    else targetFen = curFen; // diagnoseMoveLegality will accurately state why
    perspectiveLabel = wanted === "w" ? "White" : "Black";
  } else if (thirdParty && !userColor) {
    // User said "he/she/they" without a clear user color -> pick whichever move was just played (beforeFen) if available
    if (beforeFen) {
      targetFen = beforeFen;
      perspectiveLabel = beforeTurn === "w" ? "White" : "Black";
    } else {
      return {
        ambiguous: true,
        clarify: `Quick question: when you say "${thirdParty}", do you mean White or Black?`,
      };
    }
  } else if (thirdParty && userColor) {
    const oppColor = userColor === "w" ? "b" : "w";
    if (beforeTurn === oppColor) targetFen = beforeFen;
    else if (curTurn === oppColor) targetFen = curFen;
    else targetFen = beforeFen || curFen;
    perspectiveLabel = oppColor === "w" ? "White" : "Black";
  } else if (firstPerson && userColor) {
    if (beforeTurn === userColor) targetFen = beforeFen;
    else if (curTurn === userColor) targetFen = curFen;
    perspectiveLabel = userColor === "w" ? "White" : "Black";
  } else {
    // Try current FEN first; if illegal and beforeFen exists, check if it fits beforeFen
    const curCheck = diagnoseMoveLegality(curFen, moveSan);
    if (!curCheck.legal && beforeFen) {
      const befCheck = diagnoseMoveLegality(beforeFen, moveSan);
      if (befCheck.legal) {
        targetFen = beforeFen;
        perspectiveLabel = beforeTurn === "w" ? "White" : "Black";
      }
    }
  }

  return {
    ambiguous: false,
    moveSan,
    targetFen,
    perspectiveLabel,
    diagnosis: diagnoseMoveLegality(targetFen, moveSan),
  };
}

/**
 * Generates a short zero-quota template comment for non-key moves in Game Review.
 */
export function buildTemplateMoveComment({ san, label, evalBefore, evalAfter, bestMoveSan, openingName }) {
  if (!san) return "Tap any move or ask me anything about this game.";
  if (label === "Book") {
    return openingName ? `${san} is a book move in the ${openingName}.` : `${san} is standard opening theory.`;
  }
  const ev = evalBefore && evalAfter ? ` (${evalBefore} → ${evalAfter})` : "";
  switch (label) {
    case "Best": return `${san} is the engine's top choice${ev}.`;
    case "Excellent": return `${san} is very strong and keeps the position solid${ev}.`;
    case "Good": return `${san} is a playable move${ev}.${bestMoveSan && bestMoveSan !== san ? ` Slightly sharper was ${bestMoveSan}.` : ""}`;
    case "Inaccuracy": return `${san} is a bit imprecise${ev}.${bestMoveSan ? ` ${bestMoveSan} was stronger.` : ""}`;
    case "Mistake": return `${san} is a mistake${ev}.${bestMoveSan ? ` Look at ${bestMoveSan} instead.` : ""}`;
    case "Miss": return `${san} missed a chance to punish the last error${ev}.${bestMoveSan ? ` ${bestMoveSan} was the tactic.` : ""}`;
    case "Blunder": return `${san} is a blunder${ev}.${bestMoveSan ? ` ${bestMoveSan} was much better.` : ""}`;
    case "Brilliant": return `${san} is a brilliant sacrifice${ev}!`;
    case "Great": return `${san} is the only strong move here${ev}!`;
    default: return `${san}${ev}. Ask me anything about it.`;
  }
}
