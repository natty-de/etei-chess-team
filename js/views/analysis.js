import { createBoard } from "../board.js";
import { Chess, INITIAL_FEN, pairMoves } from "../chess-engine.js";
import {
  bestMoveArrow,
  checkEngineLock,
  createEvalBar,
  createMuteButton,
  renderEngineLockedView,
} from "../components.js";
import { alertBox, clear, el, loadingState } from "../dom.js";
import { createStockfish, formatScore, scoreToWinChance } from "../engine.js";
import { copyText } from "../export.js";
import { playSound } from "../sound.js";

export function renderAnalysis(container, { profile }) {
  clear(container);
  container.appendChild(loadingState("Loading analysis board..."));

  let disposed = false;
  let engine = null;
  let engineOn = true;
  let board = null;
  let flipped = false;
  let analyzeRunId = 0;

  // Full snapshot history so Start / Back / Forward / End + branching work seamlessly
  let baseFen = INITIAL_FEN;
  let snapshots = [{ fen: INITIAL_FEN, lastMove: null, san: null, ply: 0 }];
  let activePly = 0;
  let evalCache = new Map(); // fen -> { score, depth, bestMove, pv }
  let stepFn = null;

  function onKeyDown(e) {
    if (!stepFn) return;
    const tag = e.target?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      stepFn(-1);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      stepFn(1);
    }
  }

  function cleanup() {
    disposed = true;
    analyzeRunId++;
    document.removeEventListener("keydown", onKeyDown);
    if (engine) {
      engine.dispose();
      engine = null;
    }
    if (board) {
      board.destroy();
      board = null;
    }
  }

  document.addEventListener("keydown", onKeyDown);

  (async () => {
    const activeId = await checkEngineLock(profile);
    if (disposed) return;
    if (activeId) {
      clear(container);
      renderEngineLockedView(container, activeId, "Analysis board");
      return;
    }

    const evalBar = createEvalBar();
    const engineInfo = el("div", { class: "small muted", text: "Starting Stockfish..." });
    const msgSlot = el("div");
    const counterEl = el("span", { class: "small muted" });
    const movesSlot = el("div");
    const fenInput = el("input", {
      type: "text",
      class: "input small",
      placeholder: "Paste FEN...",
    });
    const pgnArea = el("textarea", {
      class: "textarea small",
      style: "min-height: 68px;",
      placeholder: "Or paste PGN...",
    });

    board = createBoard({ interactive: true });

    const firstBtn = el("button", { type: "button", class: "btn btn-sm", text: "« Start", onClick: () => goToPly(0) });
    const prevBtn = el("button", { type: "button", class: "btn btn-sm", text: "‹ Back", onClick: () => goToPly(activePly - 1) });
    const nextBtn = el("button", { type: "button", class: "btn btn-sm", text: "Forward ›", onClick: () => goToPly(activePly + 1) });
    const endBtn = el("button", { type: "button", class: "btn btn-sm", text: "End »", onClick: () => goToPly(snapshots.length - 1) });

    function loadSnapshotsFromChess(chessInstance, initialFen = INITIAL_FEN) {
      const moves = chessInstance.history({ verbose: true });
      const replay = new Chess();
      if (initialFen !== INITIAL_FEN) {
        replay.load(initialFen);
      }
      baseFen = replay.fen();
      const nextSnaps = [{ fen: baseFen, lastMove: null, san: null, ply: 0 }];
      for (let i = 0; i < moves.length; i++) {
        const m = replay.move(moves[i]);
        if (!m) break;
        nextSnaps.push({
          fen: replay.fen(),
          lastMove: { from: m.from, to: m.to },
          san: m.san,
          ply: i + 1,
        });
      }
      snapshots = nextSnaps;
      activePly = nextSnaps.length - 1;
    }

    async function runEval() {
      const runId = ++analyzeRunId;
      const curSnap = snapshots[activePly];
      if (!curSnap) return;
      const fen = curSnap.fen;

      if (!engineOn) {
        board.setArrows([]);
        engineInfo.textContent = "Engine paused.";
        evalBar.update(50, "Off");
        return;
      }

      // Show cached eval instantly if available!
      const cached = evalCache.get(fen);
      if (cached) {
        evalBar.update(scoreToWinChance(cached.score), formatScore(cached.score));
        engineInfo.textContent = cached.terminal
          ? `Game over · ${formatScore(cached.score)}`
          : `Depth ${cached.depth} · ${formatScore(cached.score)}${cached.bestMove ? ` · Best: ${cached.bestMove}` : ""}`;
        board.setArrows(cached.bestMove ? bestMoveArrow(cached.bestMove, "cyan") : []);
        return;
      }

      board.setArrows([]);
      engineInfo.textContent = "Analyzing...";

      if (!engine) engine = createStockfish();
      try {
        const res = await engine.analyze(fen, {
          depth: 12,
          minDisplayDepth: 8,
          onInfo: (info) => {
            if (disposed || runId !== analyzeRunId) return;
            evalBar.update(scoreToWinChance(info.score), formatScore(info.score));
            engineInfo.textContent = `Depth ${info.depth} · ${formatScore(info.score)} · ${info.pv.slice(0, 6).join(" ")}`;
            if (info.pv[0]) board.setArrows(bestMoveArrow(info.pv[0], "cyan"));
          },
        });
        if (disposed || runId !== analyzeRunId || !res) return;
        evalCache.set(fen, res);
        evalBar.update(scoreToWinChance(res.score), formatScore(res.score));
        engineInfo.textContent = res.terminal
          ? `Game over · ${formatScore(res.score)}`
          : `Depth ${res.depth} · ${formatScore(res.score)}${res.bestMove ? ` · Best: ${res.bestMove}` : ""}`;
        board.setArrows(res.bestMove ? bestMoveArrow(res.bestMove, "cyan") : []);
      } catch (err) {
        if (disposed || runId !== analyzeRunId) return;
        engineInfo.textContent = `Engine error: ${err.message || "unavailable"}`;
      }
    }

    function goToPly(next, silent = false) {
      const clamped = Math.max(0, Math.min(snapshots.length - 1, next));
      if (clamped === activePly && !silent) return;
      activePly = clamped;
      if (!silent) playSound("move");
      sync();
    }

    stepFn = (delta) => goToPly(activePly + delta, false);

    function sync() {
      const snap = snapshots[activePly];
      const maxPly = snapshots.length - 1;

      board.update({
        fen: snap.fen,
        orientation: flipped ? "b" : "w",
        interactive: true,
        allowedColor: "both",
        lastMove: snap.lastMove,
        onMove: ({ from, to, promotion }) => {
          const c = new Chess();
          try {
            c.load(snapshots[activePly].fen);
          } catch {
            return;
          }
          const played = c.move(promotion ? { from, to, promotion } : { from, to });
          if (!played) return;

          // Branch cleanly from the currently shown move!
          snapshots = snapshots.slice(0, activePly + 1);
          snapshots.push({
            fen: c.fen(),
            lastMove: { from, to },
            san: played.san,
            ply: activePly + 1,
          });
          activePly = snapshots.length - 1;

          if (c.inCheck()) playSound("check");
          else if (played.flags.includes("c") || played.flags.includes("e")) playSound("capture");
          else playSound("move");
          sync();
        },
      });

      fenInput.value = snap.fen;
      firstBtn.disabled = activePly === 0;
      prevBtn.disabled = activePly === 0;
      nextBtn.disabled = activePly === maxPly;
      endBtn.disabled = activePly === maxPly;
      counterEl.textContent = maxPly === 0 ? "Starting position" : `Move ${activePly} / ${maxPly}`;

      clear(movesSlot);
      if (maxPly === 0) {
        movesSlot.appendChild(el("div", { class: "small dim", text: "Move pieces freely on the board." }));
      } else {
        const pairs = pairMoves(snapshots);
        const list = el("div", { class: "moves-list" });
        let activeBtn = null;
        for (const pair of pairs) {
          list.appendChild(el("span", { class: "move-num", text: `${pair.moveNumber}.` }));
          for (const sideSnap of [pair.white, pair.black]) {
            if (!sideSnap) {
              list.appendChild(el("span"));
              continue;
            }
            const isActive = activePly === sideSnap.ply;
            const btn = el("button", {
              type: "button",
              class: `move-btn${isActive ? " active" : ""}`,
              text: sideSnap.san,
              onClick: () => goToPly(sideSnap.ply, false),
            });
            if (isActive) activeBtn = btn;
            list.appendChild(btn);
          }
        }
        movesSlot.appendChild(list);
        if (activeBtn) activeBtn.scrollIntoView({ block: "nearest", behavior: "auto" });
      }

      runEval();
    }

    const engineToggleBtn = el("button", {
      type: "button",
      class: "btn btn-sm btn-primary",
      text: "Engine: On",
      onClick: () => {
        engineOn = !engineOn;
        engineToggleBtn.textContent = engineOn ? "Engine: On" : "Engine: Off";
        engineToggleBtn.classList.toggle("btn-primary", engineOn);
        if (!engineOn && engine) engine.stop();
        runEval();
      },
    });

    const layout = el(
      "div",
      { class: "game-layout has-sidebar" },
      el("div", { class: "board-shell" }, evalBar.element, board.element),
      el(
        "div",
        { class: "card stack-sm" },
        el(
          "div",
          { class: "row-between" },
          el("h2", { text: "Analysis board" }),
          el("div", { class: "row" }, engineToggleBtn, createMuteButton()),
        ),
        engineInfo,
        msgSlot,
        el("div", { class: "replay-controls" }, firstBtn, prevBtn, nextBtn, endBtn),
        el(
          "div",
          { class: "row-between" },
          counterEl,
          el(
            "div",
            { class: "row" },
            el("button", {
              type: "button",
              class: "btn btn-sm btn-ghost",
              text: "Flip",
              onClick: () => {
                flipped = !flipped;
                sync();
              },
            }),
            el("button", {
              type: "button",
              class: "btn btn-sm btn-danger",
              text: "Restart",
              onClick: () => {
                baseFen = INITIAL_FEN;
                snapshots = [{ fen: INITIAL_FEN, lastMove: null, san: null, ply: 0 }];
                activePly = 0;
                pgnArea.value = "";
                clear(msgSlot);
                sync();
              },
            }),
          ),
        ),
        el(
          "div",
          { class: "row" },
          el("button", {
            type: "button",
            class: "btn btn-sm",
            text: "Undo last",
            onClick: () => {
              if (snapshots.length <= 1) return;
              snapshots = snapshots.slice(0, -1);
              activePly = Math.min(activePly, snapshots.length - 1);
              sync();
            },
          }),
          el("button", {
            type: "button",
            class: "btn btn-sm btn-ghost",
            text: "Copy FEN",
            onClick: async () => {
              const ok = await copyText(snapshots[activePly].fen);
              clear(msgSlot);
              msgSlot.appendChild(alertBox(ok ? "FEN copied!" : "Copy failed.", "info"));
            },
          }),
        ),
        movesSlot,
        el("div", { class: "divider" }),
        el(
          "div",
          { class: "form-field" },
          el("label", { text: "Load FEN" }),
          el(
            "div",
            { class: "row" },
            fenInput,
            el("button", {
              type: "button",
              class: "btn btn-sm",
              text: "Load",
              onClick: () => {
                clear(msgSlot);
                try {
                  const next = new Chess();
                  next.load(fenInput.value.trim());
                  baseFen = next.fen();
                  snapshots = [{ fen: baseFen, lastMove: null, san: null, ply: 0 }];
                  activePly = 0;
                  sync();
                } catch {
                  msgSlot.appendChild(alertBox("Invalid FEN string.", "error"));
                }
              },
            }),
          ),
        ),
        el(
          "div",
          { class: "form-field" },
          el("label", { text: "Load PGN" }),
          pgnArea,
          el("button", {
            type: "button",
            class: "btn btn-sm",
            text: "Load PGN",
            onClick: () => {
              clear(msgSlot);
              try {
                const next = new Chess();
                next.loadPgn(pgnArea.value.trim());
                loadSnapshotsFromChess(next, INITIAL_FEN);
                sync();
              } catch {
                msgSlot.appendChild(alertBox("Invalid PGN string.", "error"));
              }
            },
          }),
        ),
      ),
    );

    clear(container);
    container.appendChild(layout);
    sync();
  })();

  return cleanup;
}
