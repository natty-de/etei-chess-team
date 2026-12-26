import { createBoard } from "../board.js";
import { Chess, INITIAL_FEN, computeCapturedFromFen, pairMoves } from "../chess-engine.js";
import {
  bestMoveArrow,
  checkEngineLock,
  createCapturedStrip,
  createEvalBar,
  createReplayController,
  renderEngineLockedView,
} from "../components.js";
import { alertBox, clear, closeModal, el, loadingState, scrollListToItem, showModal } from "../dom.js";
import { createStockfish, formatScore, scoreToWinChance } from "../engine.js";
import { copyText } from "../export.js";
import { createGameOptionsMenu, getStoredGameOptions } from "../game-options.js";
import { playSound } from "../sound.js";

export function renderAnalysis(container, { profile }) {
  clear(container);
  container.appendChild(loadingState("Loading analysis board..."));

  let disposed = false;
  let engine = null;
  let opts = getStoredGameOptions("engine");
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

  let replay = null;

  function cleanup() {
    disposed = true;
    analyzeRunId++;
    if (replay) replay.destroy();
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
    const topCapBar = el("div", { class: "player-bar" });
    const botCapBar = el("div", { class: "player-bar" });
    const engineInfo = el("div", { class: "small muted", text: "Starting Stockfish..." });
    const msgSlot = el("div");
    const counterEl = el("span", { class: "small muted" });
    const movesSlot = el("div");

    board = createBoard({
      interactive: true,
      coordinates: opts.coordinates,
      showDests: opts.legalMoveDots,
    });

    replay = createReplayController({
      getPly: () => activePly,
      getMaxPly: () => Math.max(0, snapshots.length - 1),
      onStep: (val, isAbsolute) => goToPly(isAbsolute ? val : activePly + val, isAbsolute && val === 0),
    });

    function openLoadModal() {
      const pasteInput = el("textarea", {
        class: "textarea small",
        style: "min-height: 110px;",
        placeholder: "Paste a FEN or PGN here...",
      });
      const fileInput = el("input", {
        type: "file",
        accept: ".pgn,.fen,.txt,text/plain",
        style: "display: none;",
      });
      const fileLabel = el("span", { class: "small dim", text: "Accepts .pgn, .fen, or .txt" });
      const errSlot = el("div");

      function loadFromText(rawText) {
        const text = String(rawText || "").trim();
        clear(errSlot);
        if (!text) {
          errSlot.appendChild(alertBox("Paste a FEN/PGN or choose a file first.", "error"));
          return;
        }
        // Try FEN first if it looks like a single-line FEN string
        if (!text.includes("\n") && text.split("/").length === 8) {
          try {
            const next = new Chess();
            next.load(text);
            baseFen = next.fen();
            snapshots = [{ fen: baseFen, lastMove: null, san: null, ply: 0 }];
            activePly = 0;
            replay.stop();
            clear(msgSlot);
            closeModal(null);
            sync();
            return;
          } catch {
            // Fall through and try PGN
          }
        }
        try {
          const next = new Chess();
          next.loadPgn(text);
          loadSnapshotsFromChess(next, INITIAL_FEN);
          replay.stop();
          clear(msgSlot);
          closeModal(null);
          sync();
        } catch {
          errSlot.appendChild(alertBox("Could not parse as valid FEN or PGN.", "error"));
        }
      }

      fileInput.addEventListener("change", async () => {
        const file = fileInput.files?.[0];
        if (!file) return;
        fileLabel.textContent = file.name;
        const content = await file.text();
        pasteInput.value = content;
        loadFromText(content);
      });

      const uploadBtn = el("button", {
        type: "button",
        class: "btn btn-sm btn-ghost",
        text: "Upload file (.pgn / .fen)",
        onClick: () => fileInput.click(),
      });
      const loadBtn = el("button", {
        type: "button",
        class: "btn btn-primary btn-block",
        text: "Load position / game",
        onClick: () => loadFromText(pasteInput.value),
      });

      showModal({
        title: "Load FEN or PGN",
        bodyNode: el(
          "div",
          { class: "stack-sm", style: "margin-top: 0.6rem;" },
          errSlot,
          pasteInput,
          el("div", { class: "row-between" }, uploadBtn, fileLabel, fileInput),
          loadBtn,
        ),
        buttons: [{ label: "Close", value: null, class: "btn btn-ghost" }],
      });
    }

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

      if (!opts.engine) {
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
        board.setArrows(opts.bestMoveArrow && cached.bestMove ? bestMoveArrow(cached.bestMove, "cyan") : []);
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
            if (disposed || runId !== analyzeRunId || !opts.engine) return;
            evalBar.update(scoreToWinChance(info.score), formatScore(info.score));
            engineInfo.textContent = `Depth ${info.depth} · ${formatScore(info.score)} · ${info.pv.slice(0, 6).join(" ")}`;
            if (opts.bestMoveArrow && info.pv[0]) board.setArrows(bestMoveArrow(info.pv[0], "cyan"));
            else board.setArrows([]);
          },
        });
        if (disposed || runId !== analyzeRunId || !res || !opts.engine) return;
        evalCache.set(fen, res);
        evalBar.update(scoreToWinChance(res.score), formatScore(res.score));
        engineInfo.textContent = res.terminal
          ? `Game over · ${formatScore(res.score)}`
          : `Depth ${res.depth} · ${formatScore(res.score)}${res.bestMove ? ` · Best: ${res.bestMove}` : ""}`;
        board.setArrows(opts.bestMoveArrow && res.bestMove ? bestMoveArrow(res.bestMove, "cyan") : []);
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
        coordinates: opts.coordinates,
        showDests: opts.legalMoveDots,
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

      replay.syncButtons(activePly, maxPly);
      counterEl.textContent = maxPly === 0 ? "Starting position" : `Move ${activePly} / ${maxPly}`;

      evalBar.element.hidden = !opts.evalBar;
      const cap = computeCapturedFromFen(snap.fen);
      const topIsWhite = flipped;
      clear(topCapBar);
      clear(botCapBar);
      topCapBar.appendChild(
        el(
          "div",
          { class: "player-bar-left" },
          el("span", { class: "small", style: "font-weight: 600;", text: topIsWhite ? "White" : "Black" }),
          opts.capturedPieces
            ? createCapturedStrip(topIsWhite ? cap.byWhite : cap.byBlack, topIsWhite ? "b" : "w", topIsWhite ? Math.max(0, cap.advantage) : Math.max(0, -cap.advantage))
            : null,
        ),
      );
      botCapBar.appendChild(
        el(
          "div",
          { class: "player-bar-left" },
          el("span", { class: "small", style: "font-weight: 600;", text: topIsWhite ? "Black" : "White" }),
          opts.capturedPieces
            ? createCapturedStrip(topIsWhite ? cap.byBlack : cap.byWhite, topIsWhite ? "w" : "b", topIsWhite ? Math.max(0, -cap.advantage) : Math.max(0, cap.advantage))
            : null,
        ),
      );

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
        if (activeBtn) scrollListToItem(list, activeBtn);
      }

      runEval();
    }

    const optionsMenu = createGameOptionsMenu({
      mode: "engine",
      profile,
      onChange: (next) => {
        const wasEngine = opts.engine;
        opts = next;
        if (!opts.engine && engine) engine.stop();
        if (wasEngine !== opts.engine || !opts.bestMoveArrow) {
          board.setArrows([]);
        }
        sync();
      },
    });

    const layout = el(
      "div",
      { class: "game-layout has-sidebar" },
      el("div", { class: "board-shell" }, evalBar.element, topCapBar, board.element, botCapBar),
      el(
        "div",
        { class: "card stack-sm" },
        el(
          "div",
          { class: "row-between" },
          el("h2", { text: "Analysis board" }),
          el("div", { class: "row" }, optionsMenu.element),
        ),
        engineInfo,
        msgSlot,
        replay.element,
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
                replay.stop();
                baseFen = INITIAL_FEN;
                snapshots = [{ fen: INITIAL_FEN, lastMove: null, san: null, ply: 0 }];
                activePly = 0;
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
            class: "btn btn-sm btn-primary",
            text: "Load",
            onClick: openLoadModal,
          }),
          el("button", {
            type: "button",
            class: "btn btn-sm",
            text: "Undo last",
            onClick: () => {
              replay.stop();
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
      ),
    );

    clear(container);
    container.appendChild(layout);
    sync();
  })();

  return cleanup;
}
