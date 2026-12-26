import { createBoard } from "../board.js";
import { buildTemplateMoveComment } from "../chess-explain.js";
import { Chess, buildReplaySnapshots, computeMaterialFromFen, pairMoves } from "../chess-engine.js";
import { createCoachPanel } from "../coach.js";
import {
  bestMoveArrow,
  checkEngineLock,
  createCapturedStrip,
  createEvalBar,
  createReplayController,
  renderEngineLockedView,
} from "../components.js";
import { alertBox, clear, el, formatResultLabel, loadingState, scrollListToItem } from "../dom.js";
import {
  REVIEW_LABELS,
  REVIEW_SCAN_DEPTH,
  REVIEW_VERIFY_DEPTH,
  classifyMove,
  createEmptyLabelCounts,
  createStockfish,
  estimateGameRating,
  explainMoveLabel,
  formatScore,
  getCachedReview,
  needsHighDepthRecheck,
  pvToSan,
  scoreToWinChance,
  setCachedReview,
  verifySacrificeByPv,
  winLossToAccuracy,
} from "../engine.js";
import { createGameOptionsMenu, getStoredGameOptions } from "../game-options.js";
import { loadOpeningsBook, lookupBookMove } from "../openings.js";
import { createLabelIconSvg } from "../review-icons.js";
import { playSound } from "../sound.js";
import {
  coachAction,
  fetchCachedGameComments,
  fetchGameById,
  fetchProfilesByIds,
  saveCachedGameComments,
} from "../supabase.js";

let pendingComputerReview = null;

export function setPendingComputerReview(data) {
  pendingComputerReview = data;
}

function buildSummaryCard({
  whiteName,
  blackName,
  whiteAcc,
  blackAcc,
  whiteGameRating,
  blackGameRating,
  whiteCounts,
  blackCounts,
  partialNote = "",
}) {
  const formatEst = (est) => {
    if (!est || est.notEnough) return "Not enough moves";
    return `~${est.rating}`;
  };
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
    partialNote ? alertBox(partialNote, "warn") : null,
    el(
      "div",
      { class: "accuracy-grid" },
      el(
        "div",
        { class: "accuracy-card" },
        el("span", { class: "small", text: `${whiteName} (W)` }),
        el("span", { class: "accuracy-num", text: whiteAcc !== null ? `${whiteAcc}%` : "–" }),
        el("span", {
          class: "small muted",
          style: "margin-top: 0.25rem;",
          text: `Est. rating: ${formatEst(whiteGameRating)}`,
        }),
      ),
      el(
        "div",
        { class: "accuracy-card" },
        el("span", { class: "small", text: `${blackName} (B)` }),
        el("span", { class: "accuracy-num", text: blackAcc !== null ? `${blackAcc}%` : "–" }),
        el("span", {
          class: "small muted",
          style: "margin-top: 0.25rem;",
          text: `Est. rating: ${formatEst(blackGameRating)}`,
        }),
      ),
    ),
    el("div", {
      class: "small dim",
      text: "Game rating is estimated from accuracy, move quality, and opponent strength (when known). Short games show \"Not enough moves\".",
    }),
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
  let reviewEngine = null;
  let exploreEngine = null;
  let exploreRunId = 0;
  let board = null;
  let flipped = false;
  let activePly = 0;
  let totalPositions = 0;
  let stepFn = null;

  // Explore state ("Play during review") — never modifies saved game or review cache!
  let exploring = false;
  let exploreStack = []; // [{ fen, lastMove, san, captured, evalRes, label }]
  let showExplain = false;
  let replay = null;
  let coach = null;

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
    exploreRunId++;
    if (replay) replay.destroy();
    if (coach) coach.destroy();
    document.removeEventListener("keydown", onKeyDown);
    if (reviewEngine) {
      reviewEngine.dispose();
      reviewEngine = null;
    }
    if (exploreEngine) {
      exploreEngine.dispose();
      exploreEngine = null;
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
    let whiteKnownRating = null;
    let blackKnownRating = null;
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
      whiteKnownRating = Number.isFinite(Number(pendingComputerReview.whiteRating)) ? Number(pendingComputerReview.whiteRating) : null;
      blackKnownRating = Number.isFinite(Number(pendingComputerReview.blackRating)) ? Number(pendingComputerReview.blackRating) : null;
      backHref = pendingComputerReview.backHref || "#/computer";
      backText = pendingComputerReview.backText || "Play vs computer";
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
      whiteName = game.white_id ? (profiles.get(game.white_id)?.display_name || "Deleted player") : "Deleted player";
      blackName = game.black_id ? (profiles.get(game.black_id)?.display_name || "Deleted player") : "Deleted player";
      backHref = `#/game/${game.id}`;
      backText = "Back to game";
    }

    await loadOpeningsBook();
    if (disposed) return;

    const snapshots = buildReplaySnapshots(game.pgn);
    totalPositions = snapshots.length;
    const sanHistory = snapshots.slice(1).map((s) => s.san);

    // Deterministic cache keyed by exact PGN + scan/verify depths + strict label version
    const reviewCacheKey = `${game.pgn.trim()}|d${REVIEW_SCAN_DEPTH}-v${REVIEW_VERIFY_DEPTH}|mpv2|lbl-v2`;
    const cachedReview = getCachedReview(reviewCacheKey);

    let positionEvals = cachedReview ? cachedReview.positionEvals.slice() : new Array(totalPositions).fill(null);
    let moveReviews = cachedReview ? cachedReview.moveReviews.slice() : new Array(totalPositions).fill(null);
    let batchCoachComments = {}; // { summary, comments: { [ply]: string } }
    let verifiedSet = new Set();
    let analysisStatus = cachedReview ? "complete" : "idle"; // 'idle' | 'running' | 'stopped' | 'complete' | 'error'
    let opts = getStoredGameOptions("engine");

    const evalBar = createEvalBar();
    const topBar = el("div", { class: "player-bar" });
    const botBar = el("div", { class: "player-bar" });
    board = createBoard({
      interactive: true,
      coordinates: opts.coordinates,
      showDests: opts.legalMoveDots,
    });

    const progressFill = el("div", { class: "progress-fill", style: `width: ${cachedReview ? 100 : 0}%;` });
    const progressText = el("span", {
      class: "small muted",
      text: cachedReview
        ? `Loaded cached review (depth ${REVIEW_SCAN_DEPTH}, verified at depth ${REVIEW_VERIFY_DEPTH}).`
        : `Preparing Stockfish (0 / ${totalPositions})...`,
    });
    const cancelBtn = el("button", {
      type: "button",
      class: "btn btn-sm btn-danger",
      hidden: Boolean(cachedReview),
      text: "Cancel",
      onClick: () => {
        cancelled = true;
        analysisStatus = "stopped";
        if (reviewEngine) {
          reviewEngine.dispose();
          reviewEngine = null;
        }
        const analyzedMoves = countAnalyzedMoves();
        const totalMoves = Math.max(0, totalPositions - 1);
        progressFill.style.width = `${totalMoves ? Math.round((analyzedMoves / totalMoves) * 100) : 0}%`;
        progressText.textContent = `Analysis stopped (${analyzedMoves} / ${totalMoves} moves analyzed).`;
        syncProgressButtons();
        updateSummary();
      },
    });
    const resumeBtn = el("button", {
      type: "button",
      class: "btn btn-sm btn-primary",
      hidden: true,
      text: "Resume",
      onClick: () => {
        runReviewAnalysis({ reset: false });
      },
    });
    const restartBtn = el("button", {
      type: "button",
      class: "btn btn-sm btn-ghost",
      hidden: true,
      text: "Restart",
      onClick: () => {
        runReviewAnalysis({ reset: true });
      },
    });

    function countAnalyzedMoves() {
      let n = 0;
      for (let i = 1; i < totalPositions; i++) {
        if (moveReviews[i]) n++;
      }
      return n;
    }

    function syncProgressButtons() {
      const running = analysisStatus === "running";
      const stopped = analysisStatus === "stopped" || analysisStatus === "error";
      const hasRemaining = countAnalyzedMoves() < Math.max(0, totalPositions - 1);
      cancelBtn.hidden = !running;
      resumeBtn.hidden = !(stopped && hasRemaining);
      restartBtn.hidden = !(stopped || analysisStatus === "complete");
    }

    const progressBox = el(
      "div",
      { class: "card stack-sm" },
      el(
        "div",
        { class: "row-between" },
        progressText,
        el("div", { class: "row" }, cancelBtn, resumeBtn, restartBtn),
      ),
      el("div", { class: "progress-track" }, progressFill),
    );

    const summarySlot = el("div");
    const exploringSlot = el("div");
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

      const whiteAcc = avg(wAcc);
      const blackAcc = avg(bAcc);
      const wScore = game.result === "1-0" ? 1 : game.result === "0-1" ? 0 : game.result === "1/2-1/2" ? 0.5 : null;
      const bScore = game.result === "0-1" ? 1 : game.result === "1-0" ? 0 : game.result === "1/2-1/2" ? 0.5 : null;
      const whiteGameRating = estimateGameRating({
        accuracy: whiteAcc,
        counts: whiteCounts,
        nonBookMoves: wAcc.length,
        opponentRating: blackKnownRating,
        score: wScore,
      });
      const blackGameRating = estimateGameRating({
        accuracy: blackAcc,
        counts: blackCounts,
        nonBookMoves: bAcc.length,
        opponentRating: whiteKnownRating,
        score: bScore,
      });

      return {
        whiteAcc,
        blackAcc,
        whiteGameRating,
        blackGameRating,
        whiteCounts,
        blackCounts,
      };
    }

    function exitExploring() {
      exploring = false;
      exploreStack = [];
      exploreRunId++;
      if (exploreEngine) {
        exploreEngine.stop();
      }
      updateUi();
    }

    function handleBoardMove({ from, to, promotion, move }) {
      const baseSnap = exploring && exploreStack.length > 0
        ? exploreStack[exploreStack.length - 1]
        : {
          fen: snapshots[activePly].fen,
          captured: snapshots[activePly].captured,
          evalRes: positionEvals[activePly],
        };

      const c = new Chess(baseSnap.fen);
      const played = c.move(promotion ? { from, to, promotion } : { from, to });
      if (!played) {
        updateUi();
        return;
      }

      if (c.inCheck()) playSound("check");
      else if (played.flags.includes("c") || played.flags.includes("e")) playSound("capture");
      else playSound("move");

      const prevCap = baseSnap.captured || { byWhite: [], byBlack: [], advantage: 0 };
      const byWhite = [...prevCap.byWhite];
      const byBlack = [...prevCap.byBlack];
      if (played.captured) {
        if (played.color === "w") byWhite.push(played.captured);
        else byBlack.push(played.captured);
      }
      const mat = computeMaterialFromFen(c.fen());
      const order = ["q", "r", "b", "n", "p"];
      byWhite.sort((a, b) => order.indexOf(a) - order.indexOf(b));
      byBlack.sort((a, b) => order.indexOf(a) - order.indexOf(b));

      const nextEntry = {
        fen: c.fen(),
        lastMove: { from, to },
        san: played.san,
        moverColor: played.color,
        captured: { byWhite, byBlack, advantage: mat.advantage },
        beforeFen: baseSnap.fen,
        beforeEval: baseSnap.evalRes || null,
        evalRes: null,
        label: null,
      };

      if (!exploring) {
        exploring = true;
        exploreStack = [nextEntry];
      } else {
        exploreStack.push(nextEntry);
      }

      updateUi();
      analyzeExploreEntry(nextEntry);
    }

    async function analyzeExploreEntry(entry) {
      if (!opts.engine) return;
      const runId = ++exploreRunId;
      if (!exploreEngine) exploreEngine = createStockfish();

      try {
        // Ensure we have evaluation BEFORE the tried move too so we can label it!
        let beforeRes = entry.beforeEval;
        if (!beforeRes) {
          beforeRes = await exploreEngine.analyze(entry.beforeFen, {
            depth: REVIEW_SCAN_DEPTH,
            multiPv: 2,
            clearState: true,
          });
          if (disposed || runId !== exploreRunId || !beforeRes) return;
          entry.beforeEval = beforeRes;
        }

        const afterRes = await exploreEngine.analyze(entry.fen, {
          depth: REVIEW_SCAN_DEPTH,
          multiPv: 2,
          clearState: true,
        });
        if (disposed || runId !== exploreRunId || !afterRes) return;
        entry.evalRes = afterRes;

        const movedByWhite = entry.moverColor === "w";
        const beforeWin = movedByWhite
          ? scoreToWinChance(beforeRes.score)
          : 100 - scoreToWinChance(beforeRes.score);
        const afterWin = movedByWhite
          ? scoreToWinChance(afterRes.score)
          : 100 - scoreToWinChance(afterRes.score);
        const secondBestWin = beforeRes.secondScore
          ? (movedByWhite ? scoreToWinChance(beforeRes.secondScore) : 100 - scoreToWinChance(beforeRes.secondScore))
          : null;
        const playedUci = `${entry.lastMove.from}${entry.lastMove.to}`;
        const isBestMove = Boolean(beforeRes.bestMove && beforeRes.bestMove.startsWith(playedUci));
        const legalCount = new Chess(entry.beforeFen).moves().length;
        const isSac = verifySacrificeByPv(entry.beforeFen, entry.lastMove.from, entry.lastMove.to, afterRes.pv);
        const loss = Math.max(0, beforeWin - afterWin);
        const gap = secondBestWin !== null ? Math.max(0, beforeWin - secondBestWin) : 0;
        const bestLineSan = pvToSan(entry.beforeFen, beforeRes.pv, 6);
        const bestMoveSan = bestLineSan[0] || (beforeRes.bestMove ? pvToSan(entry.beforeFen, [beforeRes.bestMove], 1)[0] : "") || beforeRes.bestMove || "";

        entry.label = classifyMove({
          beforeWin,
          afterWin,
          secondBestWin,
          isBestMove,
          isBook: false,
          isSacrifice: isSac,
          prevOpponentLoss: 0,
          legalMovesCount: legalCount,
        });
        entry.bestMoveBefore = beforeRes.bestMove;
        entry.meta = {
          label: entry.label,
          loss,
          gap,
          evalBeforeStr: formatScore(beforeRes.score),
          evalAfterStr: formatScore(afterRes.score),
          bestMove: beforeRes.bestMove,
          bestMoveSan,
          bestLineSan,
          reason: explainMoveLabel({ label: entry.label, loss, gap, bestMoveSan }),
        };

        if (!disposed && runId === exploreRunId) updateUi();
      } catch {
        // Ignore transient stop/cancel errors
      }
    }

    function goToPly(next, silent = false) {
      if (exploring) exitExploring();
      const clamped = Math.max(0, Math.min(totalPositions - 1, next));
      if (clamped === activePly && !silent) return;
      activePly = clamped;
      if (!silent) playSound("move");
      updateUi();
    }

    stepFn = (delta) => {
      if (exploring) {
        if (delta < 0) {
          exploreStack.pop();
          if (exploreStack.length === 0) exitExploring();
          else updateUi();
        }
        return;
      }
      goToPly(activePly + delta, false);
    };

    replay = createReplayController({
      getPly: () => activePly,
      getMaxPly: () => Math.max(0, totalPositions - 1),
      onStep: (val, isAbsolute) => {
        if (isAbsolute) goToPly(val, false);
        else stepFn(val);
      },
    });

    let lastSummaryKey = "";
    function updateSummary() {
      const stats = computeStats();
      const analyzedMoves = countAnalyzedMoves();
      const totalMoves = Math.max(0, totalPositions - 1);
      const isPartial = (analysisStatus === "stopped" || analysisStatus === "error") && analyzedMoves < totalMoves;
      const partialNote = isPartial
        ? `Partial summary — only ${analyzedMoves} of ${totalMoves} moves were analyzed. Click Resume to finish or Restart to re-run.`
        : "";
      const key = `${analysisStatus}|${analyzedMoves}|${stats.whiteAcc}|${stats.blackAcc}|${stats.whiteGameRating?.rating}|${stats.blackGameRating?.rating}|${JSON.stringify(stats.whiteCounts)}|${JSON.stringify(stats.blackCounts)}`;
      if (key === lastSummaryKey) return;
      lastSummaryKey = key;
      clear(summarySlot);
      summarySlot.appendChild(
        buildSummaryCard({
          whiteName,
          blackName,
          whiteAcc: stats.whiteAcc,
          blackAcc: stats.blackAcc,
          whiteGameRating: stats.whiteGameRating,
          blackGameRating: stats.blackGameRating,
          whiteCounts: stats.whiteCounts,
          blackCounts: stats.blackCounts,
          partialNote,
        }),
      );
    }

    function updatePlayerBars(cap) {
      const topIsWhite = flipped;
      clear(topBar);
      clear(botBar);
      topBar.appendChild(
        el(
          "div",
          { class: "player-bar-left" },
          el("span", { class: "small", style: "font-weight: 600;", text: topIsWhite ? whiteName : blackName }),
          opts.capturedPieces
            ? createCapturedStrip(
              topIsWhite ? cap.byWhite : cap.byBlack,
              topIsWhite ? "b" : "w",
              topIsWhite ? Math.max(0, cap.advantage) : Math.max(0, -cap.advantage),
            )
            : null,
        ),
      );
      botBar.appendChild(
        el(
          "div",
          { class: "player-bar-left" },
          el("span", { class: "small", style: "font-weight: 600;", text: topIsWhite ? blackName : whiteName }),
          opts.capturedPieces
            ? createCapturedStrip(
              topIsWhite ? cap.byBlack : cap.byWhite,
              topIsWhite ? "w" : "b",
              topIsWhite ? Math.max(0, -cap.advantage) : Math.max(0, cap.advantage),
            )
            : null,
        ),
      );
    }

    function updateUi() {
      const expEntry = exploring && exploreStack.length > 0 ? exploreStack[exploreStack.length - 1] : null;
      const snap = expEntry || snapshots[activePly];
      const evalBefore = expEntry ? expEntry.beforeEval : (activePly > 0 ? positionEvals[activePly - 1] : null);
      const curEval = expEntry ? expEntry.evalRes : positionEvals[activePly];
      const revNow = expEntry
        ? (expEntry.meta || (expEntry.label ? { label: expEntry.label, bestMove: expEntry.bestMoveBefore } : null))
        : (activePly > 0 ? moveReviews[activePly] : null);

      const isError = revNow && ["Inaccuracy", "Mistake", "Miss", "Blunder"].includes(revNow.label);
      const showArrows = opts.engine && opts.bestMoveArrow;
      const arrow = !showArrows
        ? []
        : isError && evalBefore?.bestMove
          ? bestMoveArrow(evalBefore.bestMove, "green")
          : curEval?.bestMove
            ? bestMoveArrow(curEval.bestMove, "cyan")
            : [];

      board.update({
        fen: snap.fen,
        orientation: flipped ? "b" : "w",
        interactive: true, // Always interactive so user can explore lines from any position!
        allowedColor: "both",
        lastMove: snap.lastMove,
        arrows: arrow,
        coordinates: opts.coordinates,
        showDests: opts.legalMoveDots,
        onMove: handleBoardMove,
      });

      if (opts.moveLabels && revNow && snap.lastMove?.to) {
        board.setBadge(snap.lastMove.to, createLabelIconSvg(revNow.label, 24), {
          label: `Why ${revNow.label}?`,
          onClick: () => {
            showExplain = !showExplain;
            updateUi();
          },
        });
      } else {
        board.setBadge(null, null);
      }

      evalBar.element.hidden = !opts.evalBar;
      updatePlayerBars(snap.captured || { byWhite: [], byBlack: [], advantage: 0 });

      if (!opts.engine) {
        evalBar.update(50, "Off");
      } else if (curEval) {
        evalBar.update(scoreToWinChance(curEval.score), formatScore(curEval.score));
      } else {
        evalBar.update(50, "...");
      }

      // Exploring banner
      clear(exploringSlot);
      if (exploring) {
        exploringSlot.appendChild(
          el(
            "div",
            { class: "exploring-bar" },
            el("span", { class: "small", style: "font-weight: 700; color: var(--cyan-bright);", text: `Exploring: ${exploreStack.map((e) => e.san).join(" ")}` }),
            el("button", { type: "button", class: "btn btn-sm btn-primary", text: "Back to game", onClick: exitExploring }),
          ),
        );
      }

      replay.syncButtons(exploring ? 0 : activePly, exploring ? 0 : Math.max(0, totalPositions - 1));
      counterEl.textContent = exploring
        ? `Exploring (+${exploreStack.length} move${exploreStack.length === 1 ? "" : "s"})`
        : activePly === 0 ? "Starting position" : `Move ${activePly} / ${totalPositions - 1}`;

      updateSummary();

      // Coach speech bubble at the top replaces the old "Why?" button & bottom panel!
      clear(detailSlot);
      if (coach && !exploring) {
        if (activePly === 0) {
          const openingSum = batchCoachComments?.summary
            || "Game loaded. Step through the moves or ask me anything about this game.";
          coach.setComment(openingSum);
        } else if (revNow) {
          const keyComment = batchCoachComments?.comments?.[String(activePly)];
          const text = keyComment || buildTemplateMoveComment({
            san: snap.san,
            label: revNow.label,
            evalBefore: revNow.evalBeforeStr,
            evalAfter: revNow.evalAfterStr,
            bestMoveSan: revNow.bestMoveSan,
            openingName: revNow.openingName,
          });
          coach.setComment(`${snap.san} (${revNow.label}): ${text}`);
        } else {
          coach.setComment(`${snap.san} — analyzing this move...`);
        }
      } else if (exploring && coach) {
        coach.setComment(
          revNow
            ? `Exploring ${snap.san} (${revNow.label}). ${revNow.reason || ""}`
            : `Exploring ${snap.san} — analyzing...`,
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
          const isActive = !exploring && activePly === sideSnap.ply;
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
              opts.moveLabels && r ? createLabelIconSvg(r.label, 14) : null,
            ),
          );
          if (isActive) activeBtn = btn;
          list.appendChild(btn);
        }
      }
      movesSlot.appendChild(list);
      if (activeBtn) scrollListToItem(list, activeBtn);
    }

    const optionsMenu = createGameOptionsMenu({
      mode: "engine",
      profile,
      onChange: (next) => {
        const engineTurnedOn = !opts.engine && next.engine;
        opts = next;
        if (!opts.engine) {
          if (exploreEngine) exploreEngine.stop();
        } else if (engineTurnedOn && exploring && exploreStack.length > 0) {
          analyzeExploreEntry(exploreStack[exploreStack.length - 1]);
        }
        updateUi();
      },
    });

    coach = createCoachPanel({
      profile,
      mode: "bubble",
      title: "Coach",
      linkHref: isComputer ? "#/computer/review" : `#/game/${game.id}/review`,
      getContext: () => {
        const expEntry = exploring && exploreStack.length > 0 ? exploreStack[exploreStack.length - 1] : null;
        const snap = expEntry || snapshots[activePly];
        const prevEval = expEntry ? expEntry.beforeEval : (activePly > 0 ? positionEvals[activePly - 1] : null);
        const curEval = expEntry ? expEntry.evalRes : positionEvals[activePly];
        const revNow = expEntry
          ? (expEntry.meta || null)
          : (activePly > 0 ? moveReviews[activePly] : null);
        return {
          fen: snap.fen,
          beforeFen: expEntry ? expEntry.beforeFen : (activePly > 0 ? snapshots[activePly - 1].fen : null),
          playedMoveSan: snap.san || null,
          moveHistorySan: sanHistory.slice(0, activePly),
          moveLabel: revNow?.label || null,
          evalBefore: prevEval ? formatScore(prevEval.score) : null,
          evalAfter: curEval ? formatScore(curEval.score) : null,
        };
      },
      onShowLine: (line) => {
        if (!line?.fen || !Array.isArray(line.sanMoves) || line.sanMoves.length === 0) return;
        const c = new Chess();
        try {
          c.load(line.fen);
        } catch {
          return;
        }
        exploring = true;
        exploreStack = [];
        for (const san of line.sanMoves) {
          const mv = c.move(san);
          if (!mv) break;
          exploreStack.push({
            fen: c.fen(),
            lastMove: { from: mv.from, to: mv.to },
            san: mv.san,
            moverColor: mv.color,
            captured: { byWhite: [], byBlack: [], advantage: computeMaterialFromFen(c.fen()).advantage },
            beforeFen: null,
            beforeEval: null,
            evalRes: null,
            label: null,
          });
        }
        updateUi();
      },
    });

    const layout = el(
      "div",
      { class: "game-layout has-sidebar" },
      el("div", { class: "board-shell" }, evalBar.element, topBar, board.element, botBar),
      el(
        "div",
        { class: "card stack-sm" },
        coach.element || null,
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
            optionsMenu.element,
          ),
        ),
        el("div", { class: "small muted", text: `${whiteName} vs ${blackName} · ${formatResultLabel(game.result)}` }),
        el("div", { class: "small dim", text: "Tip: move any piece on the board to try a line." }),
        exploringSlot,
        detailSlot,
        replay.element,
        el("div", { class: "row-between" }, counterEl, el("a", { href: backHref, class: "small", text: backText })),
        movesSlot,
      ),
    );

    clear(container);
    container.appendChild(el("div", { class: "stack" }, summarySlot, progressBox, layout));

    async function loadOrGenerateBatchComments() {
      if (!profile || !profile.active) return;
      try {
        const cached = await fetchCachedGameComments(reviewCacheKey);
        if (cached && !disposed) {
          batchCoachComments = cached;
          updateUi();
          return;
        }
        const keyMoments = [];
        let firstOpening = "";
        for (let i = 1; i < totalPositions; i++) {
          const r = moveReviews[i];
          if (!r) continue;
          if (!firstOpening && r.openingName) firstOpening = r.openingName;
          if (["Brilliant", "Great", "Mistake", "Miss", "Blunder"].includes(r.label)) {
            keyMoments.push({
              ply: i,
              san: snapshots[i].san,
              label: r.label,
              evalBefore: r.evalBeforeStr,
              evalAfter: r.evalAfterStr,
              bestMove: r.bestMoveSan || r.bestMove || "",
            });
          }
        }
        const res = await coachAction({
          action: "batch_review",
          openingName: firstOpening,
          result: game.result || "*",
          moments: keyMoments,
        });
        if (!disposed && res && !res.fallback) {
          batchCoachComments = { summary: res.summary || "", comments: res.comments || {} };
          saveCachedGameComments(reviewCacheKey, batchCoachComments).catch(() => {});
          updateUi();
        }
      } catch {
        // Silently fall back to template comments built from engine facts
      }
    }
    syncProgressButtons();
    updateUi();

    // Two-stage deterministic analysis:
    // Stage 1: Fixed depth 12, MultiPV 2, ucinewgame between positions (no time limits!)
    // Stage 2: Re-check any Brilliant/Great/Mistake/Miss/Blunder candidate at depth 16!
    function evaluateMoveAt(i, prev, cur, prevOppLoss) {
      const movedByWhite = i % 2 === 1;
      const beforeWin = movedByWhite ? scoreToWinChance(prev.score) : 100 - scoreToWinChance(prev.score);
      const afterWin = movedByWhite ? scoreToWinChance(cur.score) : 100 - scoreToWinChance(cur.score);
      const secondBestWin = prev.secondScore
        ? (movedByWhite ? scoreToWinChance(prev.secondScore) : 100 - scoreToWinChance(prev.secondScore))
        : null;
      const loss = Math.max(0, beforeWin - afterWin);
      const playedMove = snapshots[i].lastMove;
      const playedUci = `${playedMove.from}${playedMove.to}`;
      const isBestMove = Boolean(prev.bestMove && prev.bestMove.startsWith(playedUci));
      const bookInfo = lookupBookMove(sanHistory.slice(0, i));
      const legalMovesCount = new Chess(snapshots[i - 1].fen).moves().length;
      const isSac = !bookInfo.isBook && verifySacrificeByPv(
        snapshots[i - 1].fen,
        playedMove.from,
        playedMove.to,
        cur.pv,
      );
      const label = classifyMove({
        beforeWin,
        afterWin,
        secondBestWin,
        isBestMove,
        isBook: bookInfo.isBook,
        isSacrifice: isSac,
        prevOpponentLoss: prevOppLoss,
        legalMovesCount,
      });
      const bestLineSan = pvToSan(snapshots[i - 1].fen, prev.pv, 6);
      const bestMoveSan = bestLineSan[0] || (prev.bestMove ? pvToSan(snapshots[i - 1].fen, [prev.bestMove], 1)[0] : "") || prev.bestMove || "";
      const gap = secondBestWin !== null ? Math.max(0, beforeWin - secondBestWin) : 0;
      return {
        label,
        loss,
        gap,
        accuracy: bookInfo.isBook ? 100 : winLossToAccuracy(loss),
        bestMove: prev.bestMove,
        bestMoveSan,
        bestLineSan,
        evalBeforeStr: formatScore(prev.score),
        evalAfterStr: formatScore(cur.score),
        openingName: bookInfo.name,
        reason: explainMoveLabel({ label, loss, gap, bestMoveSan, openingName: bookInfo.name }),
        verifiedDepth: Math.min(prev.depth || REVIEW_SCAN_DEPTH, cur.depth || REVIEW_SCAN_DEPTH),
      };
    }

    async function runReviewAnalysis({ reset = false } = {}) {
      if (disposed) return;
      if (reviewEngine) {
        reviewEngine.dispose();
        reviewEngine = null;
      }
      if (reset) {
        positionEvals = new Array(totalPositions).fill(null);
        moveReviews = new Array(totalPositions).fill(null);
        verifiedSet = new Set();
        progressFill.style.width = "0%";
      }
      cancelled = false;
      analysisStatus = "running";
      syncProgressButtons();
      updateSummary();

      try {
        reviewEngine = createStockfish();
        await reviewEngine.init();
        const startedMs = performance.now();

        for (let i = 0; i < totalPositions; i++) {
          if (disposed || cancelled) break;
          if (positionEvals[i] && (i === 0 || moveReviews[i])) continue;

          progressText.textContent = `Scanning position ${i + 1} of ${totalPositions} (depth ${REVIEW_SCAN_DEPTH})...`;
          progressFill.style.width = `${Math.round(((i + 1) / totalPositions) * 80)}%`;

          await new Promise((r) => window.setTimeout(r, 0));
          if (disposed || cancelled) break;

          if (!positionEvals[i]) {
            const res = await reviewEngine.analyze(snapshots[i].fen, {
              depth: REVIEW_SCAN_DEPTH,
              multiPv: 2,
              clearState: true,
            });
            if (disposed || cancelled || !res?.completed) break;
            positionEvals[i] = res;
          }

          if (i > 0 && positionEvals[i - 1] && positionEvals[i]) {
            const prevOppLoss = i > 1 && moveReviews[i - 1] && moveReviews[i - 1].label !== "Book"
              ? moveReviews[i - 1].loss
              : 0;
            moveReviews[i] = evaluateMoveAt(i, positionEvals[i - 1], positionEvals[i], prevOppLoss);
          }
          updateUi();
        }

        // Stage 2: Deep re-check (depth 16) for Brilliant, Great, Mistake, Miss, Blunder candidates!
        if (!disposed && !cancelled) {
          const candidates = [];
          for (let i = 1; i < totalPositions; i++) {
            if (moveReviews[i] && needsHighDepthRecheck(moveReviews[i].label) && !verifiedSet.has(i)) {
              candidates.push(i);
            }
          }

          let verifiedCount = 0;
          for (const i of candidates) {
            if (disposed || cancelled) break;
            verifiedCount++;
            progressText.textContent = `Double-checking key move ${verifiedCount}/${candidates.length} at depth ${REVIEW_VERIFY_DEPTH}...`;
            progressFill.style.width = `${80 + Math.round((verifiedCount / Math.max(1, candidates.length)) * 20)}%`;

            await new Promise((r) => window.setTimeout(r, 0));
            if (disposed || cancelled) break;

            const prevDeep = await reviewEngine.analyze(snapshots[i - 1].fen, {
              depth: REVIEW_VERIFY_DEPTH,
              multiPv: 2,
              clearState: true,
            });
            if (disposed || cancelled || !prevDeep?.completed) break;
            const curDeep = await reviewEngine.analyze(snapshots[i].fen, {
              depth: REVIEW_VERIFY_DEPTH,
              multiPv: 2,
              clearState: true,
            });
            if (disposed || cancelled || !curDeep?.completed) break;

            positionEvals[i - 1] = prevDeep;
            positionEvals[i] = curDeep;
            const prevLoss = i > 1 && moveReviews[i - 1] && moveReviews[i - 1].label !== "Book"
              ? moveReviews[i - 1].loss
              : 0;
            moveReviews[i] = evaluateMoveAt(i, prevDeep, curDeep, prevLoss);
            verifiedSet.add(i);
            updateUi();
          }
        }

        if (!disposed && !cancelled) {
          const elapsedSec = ((performance.now() - startedMs) / 1000).toFixed(1);
          analysisStatus = "complete";
          setCachedReview(reviewCacheKey, {
            positionEvals: positionEvals.slice(),
            moveReviews: moveReviews.slice(),
          });
          progressFill.style.width = "100%";
          progressText.textContent = `Review complete in ${elapsedSec}s! Move any piece to explore.`;
          syncProgressButtons();
          updateSummary();
          loadOrGenerateBatchComments();
        }
      } catch (err) {
        if (!disposed && !cancelled) {
          analysisStatus = "error";
          progressText.textContent = `Engine error: ${err.message || "could not finish review."}`;
          syncProgressButtons();
          updateSummary();
        }
      } finally {
        if (reviewEngine) {
          reviewEngine.dispose();
          reviewEngine = null;
        }
      }
    }

    if (cachedReview) {
      loadOrGenerateBatchComments();
      return;
    }
    runReviewAnalysis({ reset: false });
  })();

  return cleanup;
}
