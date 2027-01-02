import { createBoard } from "../board.js";
import { Chess, INITIAL_FEN, computeCapturedFromFen, pairMoves } from "../chess-engine.js";
import { createCoachPanel } from "../coach.js";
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
import { copyText, downloadBoardPng, downloadFile } from "../export.js";
import { createGameOptionsMenu, getStoredGameOptions } from "../game-options.js";
import { playSound } from "../sound.js";
import { fetchGameById } from "../supabase.js";
import { setPendingComputerReview } from "./review.js";

/**
 * Serializes a move tree (root + children) into standard PGN movetext
 * including RAV variations in parentheses `( ... )`!
 */
export function serializeTreeToPgn(rootNode, includeHeaders = true) {
  function writeLine(children, isStartOfLine) {
    if (!children || children.length === 0) return "";
    const parts = [];
    const main = children[0];
    const alts = children.slice(1);

    const isWhite = main.parent.fen.split(" ")[1] !== "b";
    const fullMoveNo = Number(main.parent.fen.split(" ")[5]) || 1;
    if (isWhite) {
      parts.push(`${fullMoveNo}. ${main.san}`);
    } else if (isStartOfLine) {
      parts.push(`${fullMoveNo}... ${main.san}`);
    } else {
      parts.push(main.san);
    }

    for (const alt of alts) {
      const altStart = alt.parent.fen.split(" ")[1] !== "b"
        ? `${fullMoveNo}. ${alt.san}`
        : `${fullMoveNo}... ${alt.san}`;
      const altRest = writeLine(alt.children, false);
      parts.push(`(${altStart}${altRest ? ` ${altRest}` : ""})`);
    }

    const mainRest = writeLine(main.children, alts.length > 0 && isWhite);
    if (mainRest) parts.push(mainRest);
    return parts.join(" ");
  }

  const movetext = writeLine(rootNode.children, true);
  if (!includeHeaders) return movetext;
  const headers = [
    `[Event "Analysis"]`,
    `[Date "${new Date().toISOString().slice(0, 10).replace(/-/g, ".")}"]`,
    `[White "White"]`,
    `[Black "Black"]`,
    `[Result "*"]`,
  ];
  if (rootNode.fen !== INITIAL_FEN) {
    headers.push(`[SetUp "1"]`, `[FEN "${rootNode.fen}"]`);
  }
  return `${headers.join("\n")}\n\n${movetext ? `${movetext} *` : "*"}\n`;
}

export function renderAnalysis(container, { profile, gameId = null, initialFen = null }) {
  clear(container);
  container.appendChild(loadingState("Loading analysis board..."));

  let disposed = false;
  let engine = null;
  let opts = getStoredGameOptions("engine");
  let board = null;
  let coach = null;
  let flipped = false;
  let analyzeRunId = 0;

  // Move tree so branching preserves ALL variations for PGN export!
  let nextNodeId = 1;
  function makeNode({ fen, lastMove = null, san = null, ply = 0, parent = null }) {
    return { id: nextNodeId++, fen, lastMove, san, ply, parent, children: [] };
  }

  let rootNode = makeNode({ fen: INITIAL_FEN, ply: 0 });
  let activeNode = rootNode;
  let evalCache = new Map();
  let stepFn = null;
  let replay = null;

  function getActivePath() {
    const path = [];
    let cur = activeNode;
    while (cur) {
      path.push(cur);
      cur = cur.parent;
    }
    return path.reverse();
  }

  function getMainLineFrom(node) {
    const path = getActivePath();
    let cur = node;
    while (cur.children.length > 0) {
      cur = cur.children[0];
      path.push(cur);
    }
    return path;
  }

  function getActivePathPgn() {
    const path = getActivePath().slice(1);
    const parts = [];
    for (let i = 0; i < path.length; i++) {
      const n = path[i];
      const isW = n.parent.fen.split(" ")[1] !== "b";
      const mvNo = Number(n.parent.fen.split(" ")[5]) || 1;
      if (isW) parts.push(`${mvNo}. ${n.san}`);
      else if (i === 0) parts.push(`${mvNo}... ${n.san}`);
      else parts.push(n.san);
    }
    return parts.join(" ");
  }

  function hasAnyMoves() {
    return rootNode.children.length > 0;
  }

  function addOrFollowMove(parent, played) {
    const existing = parent.children.find(
      (c) => c.lastMove?.from === played.from && c.lastMove?.to === played.to && c.san === played.san,
    );
    if (existing) return existing;
    const child = makeNode({
      fen: played.afterFen,
      lastMove: { from: played.from, to: played.to },
      san: played.san,
      ply: parent.ply + 1,
      parent,
    });
    parent.children.push(child);
    return child;
  }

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
    if (replay) replay.destroy();
    if (coach) coach.destroy();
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
    const exportFeedback = el("span", { class: "small", style: "color: var(--cyan-bright);" });
    const counterEl = el("span", { class: "small muted" });
    const variationSlot = el("div");
    const movesSlot = el("div");

    function showExportMsg(txt) {
      exportFeedback.textContent = txt;
      window.setTimeout(() => {
        if (exportFeedback.textContent === txt) exportFeedback.textContent = "";
      }, 2200);
    }

    board = createBoard({
      interactive: true,
      coordinates: opts.coordinates,
      showDests: opts.legalMoveDots,
    });

    function loadTreeFromChess(chessInstance, initialFen = INITIAL_FEN) {
      const moves = chessInstance.history({ verbose: true });
      const replayChess = new Chess();
      if (initialFen !== INITIAL_FEN) replayChess.load(initialFen);
      rootNode = makeNode({ fen: replayChess.fen(), ply: 0 });
      let cur = rootNode;
      for (const m of moves) {
        const played = replayChess.move(m);
        if (!played) break;
        cur = addOrFollowMove(cur, {
          from: played.from,
          to: played.to,
          san: played.san,
          afterFen: replayChess.fen(),
        });
      }
      activeNode = cur;
    }

    function getActiveLineNodes() {
      return getMainLineFrom(activeNode);
    }

    function goToIndexInLine(idx, silent = false) {
      const line = getActiveLineNodes();
      const clamped = Math.max(0, Math.min(line.length - 1, idx));
      const target = line[clamped];
      if (!target || (target === activeNode && !silent)) return;
      activeNode = target;
      if (!silent) playSound("move");
      sync();
    }

    replay = createReplayController({
      getPly: () => activeNode.ply,
      getMaxPly: () => Math.max(0, getActiveLineNodes().length - 1),
      onStep: (val, isAbsolute) => {
        if (isAbsolute) goToIndexInLine(val, val === 0);
        else goToIndexInLine(activeNode.ply + val, false);
      },
    });

    const reviewBtn = el("button", {
      type: "button",
      class: "btn btn-sm btn-primary",
      hidden: true,
      text: "Game Review",
      onClick: () => {
        const pathPgn = getActivePathPgn();
        if (!pathPgn) return;
        setPendingComputerReview({
          pgn: pathPgn,
          result: "*",
          whiteName: "White",
          blackName: "Black",
          backHref: "#/analysis",
          backText: "Back to analysis",
        });
        window.location.hash = "#/computer/review";
      },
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
        if (!text.includes("\n") && text.split("/").length === 8) {
          try {
            const next = new Chess();
            next.load(text);
            rootNode = makeNode({ fen: next.fen(), ply: 0 });
            activeNode = rootNode;
            replay.stop();
            clear(msgSlot);
            closeModal(null);
            sync();
            return;
          } catch {
            // Fall through to PGN
          }
        }
        try {
          const next = new Chess();
          next.loadPgn(text);
          loadTreeFromChess(next, INITIAL_FEN);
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

      pasteInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey || !pasteInput.value.includes("\n"))) {
          e.preventDefault();
          loadBtn.click();
        }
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

    async function runEval() {
      const runId = ++analyzeRunId;
      const fen = activeNode.fen;

      if (!opts.engine) {
        board.setArrows([]);
        engineInfo.textContent = "Engine paused.";
        evalBar.update(50, "Off");
        return;
      }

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

    stepFn = (delta) => goToIndexInLine(activeNode.ply + delta, false);

    function sync() {
      const lineNodes = getActiveLineNodes();
      const maxPly = Math.max(0, lineNodes.length - 1);

      board.update({
        fen: activeNode.fen,
        orientation: flipped ? "b" : "w",
        interactive: true,
        allowedColor: "both",
        lastMove: activeNode.lastMove,
        coordinates: opts.coordinates,
        showDests: opts.legalMoveDots,
        onMove: ({ from, to, promotion }) => {
          const c = new Chess();
          try {
            c.load(activeNode.fen);
          } catch {
            return;
          }
          const played = c.move(promotion ? { from, to, promotion } : { from, to });
          if (!played) return;

          // Keep ALL variations as branches in the tree!
          activeNode = addOrFollowMove(activeNode, {
            from,
            to,
            san: played.san,
            afterFen: c.fen(),
          });

          if (c.inCheck()) playSound("check");
          else if (played.flags.includes("c") || played.flags.includes("e")) playSound("capture");
          else playSound("move");
          sync();
        },
      });

      replay.syncButtons(activeNode.ply, maxPly);
      reviewBtn.hidden = !hasAnyMoves();
      counterEl.textContent = maxPly === 0 ? "Starting position" : `Move ${activeNode.ply} / ${maxPly}`;

      evalBar.element.hidden = !opts.evalBar;
      const cap = computeCapturedFromFen(activeNode.fen);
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

      // Show variation switcher when current node has multiple branches
      clear(variationSlot);
      if (activeNode.children.length > 1) {
        const bar = el("div", { class: "variation-bar" }, el("span", { class: "small dim", text: "Lines:" }));
        for (const child of activeNode.children) {
          bar.appendChild(
            el("button", {
              type: "button",
              class: "btn btn-sm btn-ghost",
              style: "min-height: 26px; padding: 0.12rem 0.45rem; font-size: 0.78rem;",
              text: child.san,
              onClick: () => {
                activeNode = child;
                playSound("move");
                sync();
              },
            }),
          );
        }
        variationSlot.appendChild(bar);
      }

      clear(movesSlot);
      if (maxPly === 0) {
        movesSlot.appendChild(el("div", { class: "small dim", text: "Move pieces freely on the board." }));
      } else {
        const pairs = pairMoves(lineNodes);
        const list = el("div", { class: "moves-list" });
        let activeBtn = null;
        for (const pair of pairs) {
          list.appendChild(el("span", { class: "move-num", text: `${pair.moveNumber}.` }));
          for (const sideSnap of [pair.white, pair.black]) {
            if (!sideSnap) {
              list.appendChild(el("span"));
              continue;
            }
            const isActive = activeNode.ply === sideSnap.ply;
            const hasAlt = sideSnap.parent && sideSnap.parent.children.length > 1;
            const btn = el("button", {
              type: "button",
              class: `move-btn${isActive ? " active" : ""}`,
              text: hasAlt ? `${sideSnap.san}*` : sideSnap.san,
              title: hasAlt ? "Has alternate variation" : sideSnap.san,
              onClick: () => goToIndexInLine(sideSnap.ply, false),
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

    const exportBar = el(
      "div",
      { class: "stack-sm" },
      el(
        "div",
        { class: "export-row" },
        el("button", {
          type: "button",
          class: "btn btn-sm btn-ghost",
          text: "Copy PGN",
          onClick: async () => {
            const ok = await copyText(serializeTreeToPgn(rootNode, true));
            showExportMsg(ok ? "PGN (with variations) copied!" : "Copy failed");
          },
        }),
        el("button", {
          type: "button",
          class: "btn btn-sm btn-ghost",
          text: "Download .pgn",
          onClick: () => {
            downloadFile("analysis.pgn", serializeTreeToPgn(rootNode, true), "application/x-chess-pgn");
          },
        }),
        el("button", {
          type: "button",
          class: "btn btn-sm btn-ghost",
          text: "Copy FEN",
          onClick: async () => {
            const ok = await copyText(activeNode.fen);
            showExportMsg(ok ? "FEN copied!" : "Copy failed");
          },
        }),
        el("button", {
          type: "button",
          class: "btn btn-sm btn-ghost",
          text: "Copy moves",
          onClick: async () => {
            const txt = serializeTreeToPgn(rootNode, false);
            const ok = await copyText(txt || "(no moves)");
            showExportMsg(ok ? "Move list copied!" : "Copy failed");
          },
        }),
        el("button", {
          type: "button",
          class: "btn btn-sm btn-ghost",
          text: "Board PNG",
          onClick: () => {
            downloadBoardPng({
              fen: activeNode.fen,
              orientation: flipped ? "b" : "w",
              lastMove: activeNode.lastMove,
              whiteName: "White",
              blackName: "Black",
              filename: "analysis-board.png",
            });
          },
        }),
      ),
      exportFeedback,
    );

    coach = createCoachPanel({
      profile,
      mode: "panel",
      title: "Coach",
      linkHref: "#/analysis",
      getContext: () => ({
        fen: activeNode.fen,
        beforeFen: activeNode.parent?.fen || null,
        playedMoveSan: activeNode.san || null,
        moveHistorySan: getActivePath().slice(1).map((n) => n.san),
        moveLabel: null,
        evalBefore: activeNode.parent && evalCache.get(activeNode.parent.fen)
          ? formatScore(evalCache.get(activeNode.parent.fen).score)
          : null,
        evalAfter: evalCache.get(activeNode.fen)
          ? formatScore(evalCache.get(activeNode.fen).score)
          : null,
      }),
      onShowLine: (line) => {
        if (!line?.fen || !Array.isArray(line.sanMoves) || line.sanMoves.length === 0) return;
        const c = new Chess();
        try {
          c.load(line.fen);
        } catch {
          return;
        }
        // If line starts from current node or its parent, branch directly in tree
        let anchor = activeNode.fen === line.fen
          ? activeNode
          : activeNode.parent?.fen === line.fen
            ? activeNode.parent
            : null;
        if (!anchor) {
          // Load temporary branch from line.fen if different
          rootNode = makeNode({ fen: line.fen, ply: 0 });
          anchor = rootNode;
        }
        for (const san of line.sanMoves) {
          const mv = c.move(san);
          if (!mv) break;
          anchor = addOrFollowMove(anchor, {
            from: mv.from,
            to: mv.to,
            san: mv.san,
            afterFen: c.fen(),
          });
        }
        activeNode = anchor;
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
                rootNode = makeNode({ fen: INITIAL_FEN, ply: 0 });
                activeNode = rootNode;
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
            text: "Load",
            onClick: openLoadModal,
          }),
          reviewBtn,
          el("button", {
            type: "button",
            class: "btn btn-sm btn-ghost",
            text: "Undo",
            onClick: () => {
              replay.stop();
              if (!activeNode.parent) return;
              const parent = activeNode.parent;
              if (activeNode.children.length === 0) {
                parent.children = parent.children.filter((c) => c !== activeNode);
              }
              activeNode = parent;
              sync();
            },
          }),
        ),
        variationSlot,
        movesSlot,
        el("div", { class: "divider" }),
        exportBar,
      ),
    );

    clear(container);
    const wrapNodes = [layout];
    if (coach.element) wrapNodes.push(coach.element);
    container.appendChild(el("div", { class: "stack" }, ...wrapNodes));

    // Optional deep link from player profile (#/analysis?game=<id>) or My Coach (#/analysis?fen=...)
    if (initialFen) {
      try {
        const next = new Chess();
        next.load(initialFen);
        rootNode = makeNode({ fen: next.fen(), ply: 0 });
        activeNode = rootNode;
      } catch {
        // leave starting position if invalid FEN
      }
    } else if (gameId) {
      const idNum = Number(gameId);
      if (Number.isInteger(idNum) && idNum > 0) {
        try {
          const g = await fetchGameById(idNum);
          if (!disposed && g?.pgn && g.pgn.trim()) {
            const next = new Chess();
            next.loadPgn(g.pgn);
            loadTreeFromChess(next, INITIAL_FEN);
          }
        } catch {
          // leave starting position on error
        }
      }
    }

    sync();
  })();

  return cleanup;
}
