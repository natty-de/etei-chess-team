import { Chess, getCheckedKingSquare } from "./chess-engine.js";
import { clear, el, showModal } from "./dom.js";
import { createPieceSvg } from "./pieces.js";

const FILES = ["a", "b", "c", "d", "e", "f", "g", "h"];
const RANKS = [8, 7, 6, 5, 4, 3, 2, 1];

export function askPromotion(color) {
  const choices = [
    { piece: "q", label: "Queen" },
    { piece: "r", label: "Rook" },
    { piece: "b", label: "Bishop" },
    { piece: "n", label: "Knight" },
  ];

  return new Promise((resolve) => {
    let settled = false;
    const grid = el("div", { class: "promo-grid" });

    // Close modal directly when a promotion piece is picked
    const finish = (value) => {
      if (settled) return;
      settled = true;
      const root = document.getElementById("modal-root");
      clear(root);
      resolve(value);
    };

    for (const c of choices) {
      grid.appendChild(
        el(
          "button",
          {
            type: "button",
            class: "promo-btn",
            onClick: () => finish(c.piece),
          },
          createPieceSvg(c.piece, color, ""),
          el("span", { class: "small", text: c.label }),
        ),
      );
    }

    showModal({
      title: "Choose promotion",
      bodyNode: grid,
      buttons: [{ label: "Cancel", value: null, class: "btn btn-ghost" }],
    }).then((val) => {
      if (!settled) {
        settled = true;
        resolve(val || null);
      }
    });
  });
}

/**
 * Creates a reusable tap-to-move chess board component backed by a CSS grid.
 */
export function createBoard() {
  const wrap = el("div", { class: "chess-board-wrap" });
  const grid = el("div", { class: "chess-board", role: "grid", "aria-label": "Chess board" });
  wrap.appendChild(grid);

  let state = {
    fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
    orientation: "w",
    interactive: false,
    allowedColor: null, // 'w', 'b', or 'both'
    lastMove: null,
    selected: null,
    legalTargets: new Map(), // square -> array of verbose moves
    onMove: null,
  };

  function buildChess() {
    const c = new Chess();
    try {
      c.load(state.fen);
    } catch {
      // Leave starting position if FEN invalid
    }
    return c;
  }

  function clearSelection() {
    state.selected = null;
    state.legalTargets = new Map();
  }

  function canSelectPiece(piece) {
    if (!state.interactive || !piece) return false;
    const chess = buildChess();
    if (piece.color !== chess.turn()) return false;
    if (state.allowedColor === "both") return true;
    return piece.color === state.allowedColor;
  }

  async function onSquareClick(square) {
    if (!state.interactive) return;

    const chess = buildChess();
    const piece = chess.get(square);

    if (state.selected) {
      if (square === state.selected) {
        clearSelection();
        render();
        return;
      }

      const moves = state.legalTargets.get(square);
      if (moves && moves.length > 0) {
        const needsPromo = moves.some((m) => m.flags.includes("p"));
        let promotion;
        if (needsPromo) {
          promotion = await askPromotion(chess.turn());
          if (!promotion) return;
        }
        const from = state.selected;
        clearSelection();
        render();
        if (typeof state.onMove === "function") {
          state.onMove({ from, to: square, promotion });
        }
        return;
      }
    }

    if (canSelectPiece(piece)) {
      state.selected = square;
      const verboseMoves = chess.moves({ square, verbose: true });
      const map = new Map();
      for (const m of verboseMoves) {
        if (!map.has(m.to)) map.set(m.to, []);
        map.get(m.to).push(m);
      }
      state.legalTargets = map;
      render();
    } else {
      clearSelection();
      render();
    }
  }

  function render() {
    clear(grid);
    const chess = buildChess();
    const board = chess.board();
    const checkSquare = getCheckedKingSquare(chess);

    const displayRanks = state.orientation === "w" ? RANKS : [...RANKS].reverse();
    const displayFiles = state.orientation === "w" ? FILES : [...FILES].reverse();

    for (let rIdx = 0; rIdx < 8; rIdx++) {
      const rank = displayRanks[rIdx];
      const boardRow = 8 - rank;

      for (let fIdx = 0; fIdx < 8; fIdx++) {
        const file = displayFiles[fIdx];
        const boardCol = FILES.indexOf(file);
        const sq = `${file}${rank}`;
        const isDark = (boardRow + boardCol) % 2 === 1;
        const piece = board[boardRow][boardCol];

        const classes = ["square", isDark ? "dark" : "light"];
        if (!state.interactive) classes.push("readonly");
        if (state.lastMove && (state.lastMove.from === sq || state.lastMove.to === sq)) {
          classes.push("last-move");
        }
        if (state.selected === sq) {
          classes.push("selected");
        }
        if (checkSquare === sq) {
          classes.push("in-check");
        }

        const btn = el("button", {
          type: "button",
          class: classes.join(" "),
          dataset: { square: sq },
          "aria-label": piece
            ? `${sq} ${piece.color === "w" ? "white" : "black"} ${piece.type}`
            : sq,
          onClick: () => onSquareClick(sq),
        });

        if (fIdx === 0) {
          btn.appendChild(el("span", { class: "coord-rank", text: String(rank) }));
        }
        if (rIdx === 7) {
          btn.appendChild(el("span", { class: "coord-file", text: file }));
        }

        if (piece) {
          btn.appendChild(createPieceSvg(piece.type, piece.color));
        }

        if (state.legalTargets.has(sq)) {
          btn.appendChild(el("span", { class: piece ? "move-ring" : "move-dot" }));
        }

        grid.appendChild(btn);
      }
    }
  }

  function update(next) {
    const fenChanged = next.fen !== undefined && next.fen !== state.fen;
    state = { ...state, ...next };
    if (fenChanged || !state.interactive) {
      clearSelection();
    }
    render();
  }

  render();

  return {
    element: wrap,
    update,
  };
}
