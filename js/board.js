import { Chessground } from "../vendor/chessground/chessground.min.js";
import { Chess, getCheckedKingSquare } from "./chess-engine.js";
import { clear, el, showModal } from "./dom.js";
import { createPieceSvg } from "./pieces.js";
import { squareCornerPercent } from "./review-icons.js";

const INITIAL_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

// High-contrast thick brushes for arrows (easily visible on both light and dark squares)
const CUSTOM_BRUSHES = {
  cyan: { key: "cyan", color: "#06b6d4", opacity: 0.96, lineWidth: 14 },
  green: { key: "g", color: "#22c55e", opacity: 0.96, lineWidth: 14 },
  amber: { key: "amber", color: "#f59e0b", opacity: 0.96, lineWidth: 14 },
  red: { key: "r", color: "#ef4444", opacity: 0.96, lineWidth: 14 },
  paleBlue: { key: "pb", color: "#06b6d4", opacity: 0.96, lineWidth: 14 },
  paleGreen: { key: "pg", color: "#22c55e", opacity: 0.96, lineWidth: 14 },
};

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

function buildDests(chess) {
  const dests = new Map();
  const moves = chess.moves({ verbose: true });
  for (const m of moves) {
    if (!dests.has(m.from)) dests.set(m.from, []);
    const list = dests.get(m.from);
    if (!list.includes(m.to)) list.push(m.to);
  }
  return dests;
}

function sameLastMove(a, b) {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return a.from === b.from && a.to === b.to;
}

function arrowsKey(arrows) {
  if (!arrows || arrows.length === 0) return "";
  return arrows.map((s) => `${s.orig}:${s.dest}:${s.brush || ""}`).join(",");
}

export function createBoard(initialOptions = {}) {
  const wrap = el("div", { class: "cg-board-wrap" });
  const cgEl = el("div", { class: "cg-wrap" });
  const badgeLayer = el("div", { class: "board-badge-layer", "aria-hidden": "true" });
  wrap.appendChild(cgEl);
  wrap.appendChild(badgeLayer);

  let state = {
    fen: INITIAL_FEN,
    orientation: "w",
    interactive: false,
    allowedColor: null,
    lastMove: null,
    arrows: [],
    onMove: null,
    ...initialOptions,
  };

  let badgeSpec = null; // { square, node }
  let applied = null;
  let cg = null;
  let handlingMove = false;
  let resizeObserver = null;
  let lastWidth = 0;
  let lastHeight = 0;

  function buildChess(fen = state.fen) {
    const c = new Chess();
    try {
      c.load(fen);
    } catch {
      // Fallback
    }
    return c;
  }

  function renderBadge() {
    clear(badgeLayer);
    if (!badgeSpec || !badgeSpec.square || !badgeSpec.node) return;
    const pos = squareCornerPercent(badgeSpec.square, state.orientation);
    if (!pos) return;
    const holder = el(
      "div",
      {
        class: "square-corner-badge",
        style: `left: ${pos.leftPct}%; top: ${pos.topPct}%;`,
      },
      badgeSpec.node,
    );
    badgeLayer.appendChild(holder);
  }

  function computeFullConfig() {
    const chess = buildChess();
    const turn = chess.turn();
    const turnColor = turn === "w" ? "white" : "black";
    const orientation = state.orientation === "b" ? "black" : "white";
    const checkSq = getCheckedKingSquare(chess);

    let movableColor;
    let dests = new Map();
    if (state.interactive) {
      if (state.allowedColor === "both" || state.allowedColor === turn) {
        movableColor = turnColor;
        dests = buildDests(chess);
      }
    }

    return {
      meta: {
        fen: state.fen,
        orientation,
        interactive: state.interactive,
        allowedColor: state.allowedColor,
        lastMove: state.lastMove ? { ...state.lastMove } : null,
        checkSq: checkSq || false,
        arrowsKey: arrowsKey(state.arrows),
      },
      cfg: {
        fen: state.fen,
        orientation,
        turnColor,
        coordinates: true,
        autoCastle: true,
        check: checkSq || false,
        lastMove: state.lastMove ? [state.lastMove.from, state.lastMove.to] : undefined,
        viewOnly: false,
        highlight: {
          lastMove: true,
          check: true,
        },
        animation: {
          enabled: true,
          duration: 180,
        },
        movable: {
          free: false,
          color: movableColor,
          dests,
          showDests: true,
          rookCastle: false,
          events: {
            after: handleMove,
          },
        },
        draggable: {
          enabled: state.interactive,
          showGhost: true,
        },
        selectable: {
          enabled: state.interactive,
        },
        premovable: {
          enabled: false,
        },
        drawable: {
          enabled: true,
          brushes: CUSTOM_BRUSHES,
          autoShapes: state.arrows || [],
        },
      },
    };
  }

  function scheduleRedraw() {
    window.requestAnimationFrame(() => {
      if (!cg) return;
      const rect = cgEl.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        cg.redrawAll();
      }
    });
  }

  function ensureResizeObserver() {
    if (resizeObserver || typeof ResizeObserver === "undefined") return;
    resizeObserver = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry || !cg) return;
      const w = Math.round(entry.contentRect.width);
      const h = Math.round(entry.contentRect.height);
      if (w > 0 && h > 0 && (w !== lastWidth || h !== lastHeight)) {
        lastWidth = w;
        lastHeight = h;
        cg.redrawAll();
      }
    });
    resizeObserver.observe(wrap);
  }

  async function handleMove(orig, dest) {
    if (handlingMove || !state.interactive) return;
    handlingMove = true;

    try {
      const chess = buildChess();
      const legal = chess.moves({ square: orig, verbose: true }).filter((m) => m.to === dest);
      if (legal.length === 0) {
        syncBoard(true);
        return;
      }

      const needsPromo = legal.some((m) => m.flags.includes("p"));
      let promotion;
      if (needsPromo) {
        promotion = await askPromotion(chess.turn());
        if (!promotion) {
          syncBoard(true);
          return;
        }
      }

      const appliedMove = chess.move(
        promotion ? { from: orig, to: dest, promotion } : { from: orig, to: dest },
      );
      if (!appliedMove) {
        syncBoard(true);
        return;
      }

      const nextFen = chess.fen();
      const nextLastMove = { from: orig, to: dest };
      if (applied && !needsPromo) {
        applied.fen = nextFen;
        applied.lastMove = nextLastMove;
      }

      if (typeof state.onMove === "function") {
        const payload = {
          from: orig,
          to: dest,
          promotion,
          move: appliedMove,
          nextFen,
        };
        window.setTimeout(() => {
          if (typeof state.onMove === "function") {
            state.onMove(payload);
          }
        }, 0);
      }
    } finally {
      handlingMove = false;
    }
  }

  function syncBoard(force = false) {
    const { meta, cfg } = computeFullConfig();

    if (!cg) {
      cg = Chessground(cgEl, cfg);
      applied = meta;
      ensureResizeObserver();
      scheduleRedraw();
      renderBadge();
      return;
    }

    if (!force && applied) {
      const fenChanged = meta.fen !== applied.fen;
      const orientChanged = meta.orientation !== applied.orientation;
      const interactChanged =
        meta.interactive !== applied.interactive || meta.allowedColor !== applied.allowedColor;
      const lastMoveChanged = !sameLastMove(meta.lastMove, applied.lastMove);
      const checkChanged = meta.checkSq !== applied.checkSq;
      const arrowsChanged = meta.arrowsKey !== applied.arrowsKey;

      if (!fenChanged && !orientChanged && !interactChanged && !lastMoveChanged && !checkChanged && !arrowsChanged) {
        return;
      }

      const patch = {};
      if (fenChanged) patch.fen = cfg.fen;
      if (orientChanged) patch.orientation = cfg.orientation;
      if (fenChanged || interactChanged) {
        patch.turnColor = cfg.turnColor;
        patch.movable = cfg.movable;
        patch.draggable = cfg.draggable;
        patch.selectable = cfg.selectable;
      }
      if (fenChanged || lastMoveChanged) patch.lastMove = cfg.lastMove;
      if (fenChanged || checkChanged) patch.check = cfg.check;
      if (arrowsChanged) cg.setAutoShapes(state.arrows || []);

      if (Object.keys(patch).length > 0) {
        cg.set(patch);
      }
      applied = meta;
      if (orientChanged) renderBadge();
    } else {
      cg.set(cfg);
      applied = meta;
      renderBadge();
    }

    const rect = cgEl.getBoundingClientRect();
    const w = Math.round(rect.width);
    const h = Math.round(rect.height);
    if (w > 0 && h > 0 && (w !== lastWidth || h !== lastHeight)) {
      lastWidth = w;
      lastHeight = h;
      cg.redrawAll();
    }
  }

  function update(next, { force = false } = {}) {
    state = { ...state, ...next };
    syncBoard(force);
  }

  function redrawAll() {
    if (cg) cg.redrawAll();
    scheduleRedraw();
    renderBadge();
  }

  function setArrows(arrows) {
    const nextArrows = arrows || [];
    const nextKey = arrowsKey(nextArrows);
    state.arrows = nextArrows;
    if (applied && applied.arrowsKey === nextKey) return;
    if (applied) applied.arrowsKey = nextKey;
    if (cg) cg.setAutoShapes(nextArrows);
  }

  function setBadge(square, iconNode) {
    badgeSpec = square && iconNode ? { square, node: iconNode } : null;
    renderBadge();
  }

  function destroy() {
    if (resizeObserver) {
      resizeObserver.disconnect();
      resizeObserver = null;
    }
    if (cg) {
      cg.destroy();
      cg = null;
    }
    applied = null;
    badgeSpec = null;
  }

  syncBoard(true);

  return {
    element: wrap,
    update,
    redrawAll,
    setArrows,
    setBadge,
    destroy,
  };
}
