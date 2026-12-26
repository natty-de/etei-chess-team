import { createBoard } from "../board.js";
import { Chess, buildReplaySnapshots, pairMoves } from "../chess-engine.js";
import {
  bestMoveArrow,
  checkEngineLock,
  createEvalBar,
  createMuteButton,
  renderEngineLockedView,
} from "../components.js";
import { alertBox, clear, el, formatResultLabel, loadingState } from "../dom.js";
import {
  REVIEW_LABELS,
  classifyMove,
  createEmptyLabelCounts,
  createStockfish,
  formatScore,
  getCachedReview,
  isMaterialSacrifice,
  scoreToWinChance,
  setCachedReview,
  winLossToAccuracy,
} from "../engine.js";
import { loadOpeningsBook, lookupBookMove } from "../openings.js";
import { createLabelIconSvg } from "../review-icons.js";
import { playSound } from "../sound.js";
import { fetchGameById, fetchProfilesByIds } from "../supabase.js";

const REVIEW_DEPTH = 10;

// Holds an unsaved computer game for instant review at #/computer/review
let pendingComputerReview = null;

export function setPendingComputerReview(data) {
  pendingComputerReview = data;
}

function buildSummaryCard({ whiteName, blackName, whiteAcc, blackAcc, whiteCounts, blackCounts }) {
  const rows = REVIEW_LABELS.map((label) =>
    el(
      "tr",
      {},
      el(
        "td",
        {},
        el("span", { class: "summary-label-cell" }, createLabelIconSvg(label, 19), el("span", { text: label })),
      ),
      el("td", { class: "summary-count", text: String(whiteCounts[label] || 0) }),
      el("td", { class: "summary-count", text: String(blackCounts[label] || 0) }),
    ),
  );

  return el(
    "section",
    { class: "card stack-sm" },
    el("h2", { text: "Game review summary" }),
    el(
      "div",
      { class: "accuracy-grid" },
      el(
        "div",
        { class: "accuracy-card" },
        el("span", { class: "small", text: `${whiteName} (W)` }),
        el("span", { class: "accuracy-num", text: whiteAcc !== null ? `${whiteAcc}%` : "–" }),
      ),
      el(
        "div",
        { class: "accuracy-card" },
        el("span", { class: "small", text: `${blackName} (B)` }),
        el("span", { class: "accuracy-num", text: blackAcc !== null ? `${blackAcc}%` : "–" }),
      ),
    ),
    el(
      "div",
      { class: "table-wrap" },
      el(
        "table",
        { class: "summary-table" },
        el(
          "thead",
          {},
          el(
            "tr",
            {},
            el("th", { text: "Move type" }),
            el("th", { class: "num", text: whiteName }),
            el("th", { class: "num", text: blackName }),
          ),
        ),
        el("tbody", {}, ...rows),
      ),
    ),
  );
}

export function renderReview(container, gameId, { profile, isComputer = false } = {}) {
  clear(container);
  container.appendChild(loadingState("Loading game review..."));

  let disposed = false;
  let cancelled = false;
  let engine = null;
  let board = null;
  let flipped = false;
  let activePly = 0;
  let totalPositions = 0;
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
    cancelled = true;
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
    const activeGameId = await checkEngineLock(profile);
    if (disposed) return;
    if (activeGameId) {
      clear(container);
      renderEngineLockedView(container, activeGameId, "Game review");
      return;
    }

    let game = null;
    let whiteName = "White";
    let blackName = "Black";
    let backHref = "#/";
    let backText = "Back to home";

    if (isComputer) {
      if (!pendingComputerReview || !pendingComputerReview.pgn?.trim()) {
        clear(container);
        container.appendChild(
          el(
            "div",
            { class: "stack" },
            alertBox("No finished computer game to review yet.", "info"),
            el("a", { href: "#/computer", class: "btn btn-primary", text: "Play vs computer" }),
          ),
        );
        return;
      }
      game = {
        id: "computer",
        pgn: pendingComputerReview.pgn,
        result: pendingComputerReview.result || "*",
        status: "finished",
      };
      whiteName = pendingComputerReview.whiteName || "White";
      blackName = pendingComputerReview.blackName || "Black";
      backHref = "#/computer";
      backText = "Play vs computer";
    } else {
      const idNum = Number(gameId);
      game = Number.isInteger(idNum) && idNum > 0 ? await fetchGameById(idNum) : null;
      if (disposed) return;
      if (!game || game.status !== "finished" || !game.pgn || !game.pgn.trim()) {
        clear(container);
        container.appendChild(
          el(
            "div",
            { class: "stack" },
            alertBox("Game review is available for finished games with recorded moves.", "error"),
            el("a", { href: `#/game/${gameId}`, class: "btn btn-ghost", text: "Back to game" }),
          ),
        );
        return;
      }
      const profiles = await fetchProfilesByIds([game.white_id, game.black_id]);
      if (disposed) return;
      whiteName = profiles.get(game.white_id)?.display_name || "White";
      blackName = profiles.get(game.black_id)?.display_name || "Black";
      backHref = `#/game/${game.id}`;
      backText = "Back to game";
    }

    await loadOpeningsBook();
    if (disposed) return;

    const snapshots = buildReplaySnapshots(game.pgn);
    totalPositions = snapshots.length;
    const sanHistory = snapshots.slice(1).map((s) => s.san);

    // Deterministic review cache keyed by exact PGN + depth
    const reviewCacheKey = `${game.pgn.trim()}|d${REVIEW_DEPTH}|mpv2`;
    const cachedReview = getCachedReview(reviewCacheKey);

    const positionEvals = cachedReview ? cachedReview.positionEvals : new Array(totalPositions).fill(null);
    const moveReviews = cachedReview ? cachedReview.moveReviews : new Array(totalPositions).fill(null);

    const evalBar = createEvalBar();
    board = createBoard({ interactive: false });

    const progressFill = el("div", { class: "progress-fill", style: `width: ${cachedReview ? 100 : 0}%;` });
    const progressText = el("span", {
      class: "small muted",
      text: cachedReview
        ? "Loaded cached review (instant)."
        : `Preparing Stockfish (0 / ${totalPositions})...`,
    });
    const cancelBtn = el("button", {
      type: "button",
      class: "btn btn-sm btn-danger",
      hidden: Boolean(cachedReview),
      text: "Cancel",
      onClick: () => {
        cancelled = true;
        if (engine) {
          engine.dispose();
          engine = null;
        }
        cancelBtn.hidden = true;
        progressText.textContent = "Analysis stopped. Showing completed moves.";
      },
    });
    const progressBox = el(
      "div",
      { class: "card stack-sm" },
      el("div", { class: "row-between" }, progressText, cancelBtn),
      el("div", { class: "progress-track" }, progressFill),
    );

    const summarySlot = el("div");
    const detailSlot = el("div");
    const movesSlot = el("div");
    const counterEl = el("span", { class: "small muted" });

    function computeStats() {
      const wAcc = [];
      const bAcc = [];
      const whiteCounts = createEmptyLabelCounts();
      const blackCounts = createEmptyLabelCounts();

      for (let i = 1; i < totalPositions; i++) {
        const rev = moveReviews[i];
        if (!rev) continue;
        const isWhite = i % 2 === 1;
        if (isWhite) {
          whiteCounts[rev.label] = (whiteCounts[rev.label] || 0) + 1;
          if (rev.label !== "Book") wAcc.push(rev.accuracy);
        } else {
          blackCounts[rev.label] = (blackCounts[rev.label] || 0) + 1;
          if (rev.label !== "Book") bAcc.push(rev.accuracy);
        }
      }
      const avg = (arr) =>
        arr.length ? Math.round((arr.reduce((a, b) => a + b, 0) / arr.length) * 10) / 10 : null;

      return {
        whiteAcc: avg(wAcc),
        blackAcc: avg(bAcc),
        whiteCounts,
        blackCounts,
      };
    }

    function goToPly(next, silent = false) {
      const clamped = Math.max(0, Math.min(totalPositions - 1, next));
      if (clamped === activePly && !silent) return;
      activePly = clamped;
      if (!silent) playSound("move");
      updateUi();
    }

    stepFn = (delta) => goToPly(activePly + delta, false);

    const firstBtn = el("button", { type: "button", class: "btn btn-sm", text: "« Start", onClick: () => goToPly(0, false) });
    const prevBtn = el("button", { type: "button", class: "btn btn-sm", text: "‹ Back", onClick: () => goToPly(activePly - 1, false) });
    const nextBtn = el("button", { type: "button", class: "btn btn-sm", text: "Forward ›", onClick: () => goToPly(activePly + 1, false) });
    const endBtn = el("button", { type: "button", class: "btn btn-sm", text: "End »", onClick: () => goToPly(totalPositions - 1, false) });

    let lastSummaryKey = "";

    function updateSummary() {
      const stats = computeStats();
      const key = `${stats.whiteAcc}|${stats.blackAcc}|${JSON.stringify(stats.whiteCounts)}|${JSON.stringify(stats.blackCounts)}`;
      if (key === lastSummaryKey) return;
      lastSummaryKey = key;
      clear(summarySlot);
      summarySlot.appendChild(
        buildSummaryCard({
          whiteName,
          blackName,
          whiteAcc: stats.whiteAcc,
          blackAcc: stats.blackAcc,
          whiteCounts: stats.whiteCounts,
          blackCounts: stats.blackCounts,
        }),
      );
    }

    function updateUi() {
      const snap = snapshots[activePly];
      const evalBefore = activePly > 0 ? positionEvals[activePly - 1] : null;
      const curEval = positionEvals[activePly];
      const revNow = activePly > 0 ? moveReviews[activePly] : null;

      // Thick, high-contrast arrows:
      // Green arrow = missed better move on Inaccuracy/Mistake/Miss/Blunder
      // Cyan arrow = best move in current position
      const isError = revNow && ["Inaccuracy", "Mistake", "Miss", "Blunder"].includes(revNow.label);
      const arrow = isError && evalBefore?.bestMove
        ? bestMoveArrow(evalBefore.bestMove, "green")
        : curEval?.bestMove
          ? bestMoveArrow(curEval.bestMove, "cyan")
          : [];

      board.update({
        fen: snap.fen,
        orientation: flipped ? "b" : "w",
        interactive: false,
        lastMove: snap.lastMove,
        arrows: arrow,
      });

      // Corner badge icon on the destination square of the shown move (correct when flipped!)
      if (revNow && snap.lastMove?.to) {
        board.setBadge(snap.lastMove.to, createLabelIconSvg(revNow.label, 24));
      } else {
        board.setBadge(null, null);
      }

      if (curEval) {
        evalBar.update(scoreToWinChance(curEval.score), formatScore(curEval.score));
      } else {
        evalBar.update(50, "...");
      }

      firstBtn.disabled = activePly === 0;
      prevBtn.disabled = activePly === 0;
      nextBtn.disabled = activePly === totalPositions - 1;
      endBtn.disabled = activePly === totalPositions - 1;
      counterEl.textContent = activePly === 0 ? "Starting position" : `Move ${activePly} / ${totalPositions - 1}`;

      updateSummary();

      clear(detailSlot);
      if (revNow) {
        detailSlot.appendChild(
          el(
            "div",
            { class: "row-between", style: "padding: 0.25rem 0;" },
            el(
              "div",
              { class: "row" },
              createLabelIconSvg(revNow.label, 22),
              el("strong", { text: snap.san }),
              el("span", { class: `review-badge review-${revNow.label}`, text: revNow.label }),
            ),
            el(
              "span",
              {
                class: "small dim",
                text: revNow.openingName
                  ? revNow.openingName
                  : revNow.bestMove
                    ? `Best: ${revNow.bestMove}`
                    : "",
              },
            ),
          ),
        );
      } else if (curEval?.bestMove) {
        detailSlot.appendChild(
          el("div", { class: "small dim", style: "padding: 0.25rem 0;", text: `Best move: ${curEval.bestMove}` }),
        );
      }

      clear(movesSlot);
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
          const r = moveReviews[sideSnap.ply];
          const isActive = activePly === sideSnap.ply;
          const btn = el(
            "button",
            {
              type: "button",
              class: `move-btn${isActive ? " active" : ""}`,
              onClick: () => goToPly(sideSnap.ply, false),
            },
            el(
              "span",
              { class: "row", style: "gap: 0.28rem; flex-wrap: nowrap;" },
              el("span", { text: sideSnap.san }),
              r ? createLabelIconSvg(r.label, 14) : null,
            ),
          );
          if (isActive) activeBtn = btn;
          list.appendChild(btn);
        }
      }
      movesSlot.appendChild(list);
      if (activeBtn) activeBtn.scrollIntoView({ block: "nearest", behavior: "auto" });
    }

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
          el("h2", { text: "Moves" }),
          el(
            "div",
            { class: "row" },
            el("button", {
              type: "button",
              class: "btn btn-sm btn-ghost",
              text: "Flip",
              onClick: () => {
                flipped = !flipped;
                updateUi();
              },
            }),
            createMuteButton(),
          ),
        ),
        el("div", { class: "small muted", text: `${whiteName} vs ${blackName} · ${formatResultLabel(game.result)}` }),
        detailSlot,
        el("div", { class: "replay-controls" }, firstBtn, prevBtn, nextBtn, endBtn),
        el("div", { class: "row-between" }, counterEl, el("a", { href: backHref, class: "small", text: backText })),
        movesSlot,
      ),
    );

    // Summary shown FIRST, right at the top of Game Review!
    clear(container);
    container.appendChild(el("div", { class: "stack" }, summarySlot, progressBox, layout));
    updateUi();

    if (cachedReview) return;

    // Run deterministic MultiPV 2 Stockfish analysis (depth 10) once and cache!
    try {
      engine = createStockfish();
      await engine.init();

      let prevOpponentLoss = 0;

      for (let i = 0; i < totalPositions; i++) {
        if (disposed || cancelled) break;
        progressText.textContent = `Analyzing move ${i + 1} of ${totalPositions}...`;
        progressFill.style.width = `${Math.round(((i + 1) / totalPositions) * 100)}%`;

        // Yield to UI thread between positions so phones never freeze
        await new Promise((r) => window.setTimeout(r, 0));
        if (disposed || cancelled) break;

        const res = await engine.analyze(snapshots[i].fen, { depth: REVIEW_DEPTH, multiPv: 2 });
        if (disposed || cancelled || !res) break;
        positionEvals[i] = res;

        if (i > 0 && positionEvals[i - 1]) {
          const prev = positionEvals[i - 1];
          const movedByWhite = i % 2 === 1;
          const beforeWin = movedByWhite
            ? scoreToWinChance(prev.score)
            : 100 - scoreToWinChance(prev.score);
          const afterWin = movedByWhite
            ? scoreToWinChance(res.score)
            : 100 - scoreToWinChance(res.score);
          const secondBestWin = prev.secondScore
            ? movedByWhite
              ? scoreToWinChance(prev.secondScore)
              : 100 - scoreToWinChance(prev.secondScore)
            : null;
          const loss = Math.max(0, beforeWin - afterWin);
          const playedMove = snapshots[i].lastMove;
          const playedUci = `${playedMove.from}${playedMove.to}`;
          const isBestMove = Boolean(prev.bestMove && prev.bestMove.startsWith(playedUci));

          const bookInfo = lookupBookMove(sanHistory.slice(0, i));
          const beforeChess = new Chess(snapshots[i - 1].fen);
          const legalMovesCount = beforeChess.moves().length;
          const isSacrifice = !bookInfo.isBook && isMaterialSacrifice(
            snapshots[i - 1].fen,
            playedMove.from,
            playedMove.to,
            undefined,
          );

          const label = classifyMove({
            beforeWin,
            afterWin,
            secondBestWin,
            isBestMove,
            isBook: bookInfo.isBook,
            isSacrifice,
            prevOpponentLoss,
            legalMovesCount,
          });

          moveReviews[i] = {
            label,
            loss,
            accuracy: bookInfo.isBook ? 100 : winLossToAccuracy(loss),
            bestMove: prev.bestMove,
            openingName: bookInfo.name,
          };

          prevOpponentLoss = bookInfo.isBook ? 0 : loss;
        }
        updateUi();
      }

      if (!disposed && !cancelled) {
        setCachedReview(reviewCacheKey, { positionEvals, moveReviews });
        progressText.textContent = "Review complete! Use arrow keys or click moves.";
        cancelBtn.hidden = true;
      }
    } catch (err) {
      if (!disposed) {
        progressText.textContent = `Engine error: ${err.message || "could not finish review."}`;
        cancelBtn.hidden = true;
      }
    } finally {
      if (engine) {
        engine.dispose();
        engine = null;
      }
    }
  })();

  return cleanup;
}
