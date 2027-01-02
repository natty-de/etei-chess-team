import { Chess, buildReplaySnapshots } from "./chess-engine.js";
import { checkEngineLock } from "./components.js";
import { clear, el, formatEndReason, formatResultLabel, shortResult } from "./dom.js";
import {
  REVIEW_DEPTH,
  REVIEW_LABELS,
  classifyMove,
  createEmptyLabelCounts,
  createStockfish,
  getCachedReview,
  scoreToWinChance,
  setCachedReview,
  verifySacrificeByPv,
  winLossToAccuracy,
} from "./engine.js";
import { createNavIcon } from "./icons.js";
import { loadOpeningsBook, lookupBookMove } from "./openings.js";
import { createLabelIconSvg } from "./review-icons.js";

/**
 * Shows the Wave 1 Game-over pop-up when a live, on-board, or computer game ends.
 * Runs review analysis asynchronously with a progress bar without blocking
 * the Game Review or Close buttons. Respects the active-game engine lock.
 */
export function showGameOverModal({
  profile,
  result,
  endReason,
  whiteName,
  blackName,
  pgn,
  reviewHref,
  onOpenReview = null,
  onRematch = null,
}) {
  const root = document.getElementById("modal-root");
  if (!root) return;
  clear(root);

  let closed = false;
  let engine = null;

  function closeModal() {
    if (closed) return;
    closed = true;
    document.removeEventListener("keydown", onKey);
    if (engine) {
      engine.dispose();
      engine = null;
    }
    clear(root);
  }

  function onKey(e) {
    if (e.key === "Escape") closeModal();
  }

  const progressFill = el("div", { class: "progress-fill", style: "width: 0%;" });
  const progressText = el("span", { class: "small muted", text: "Preparing summary..." });
  const progressWrap = el(
    "div",
    { class: "stack-sm" },
    progressText,
    el("div", { class: "progress-track" }, progressFill),
  );
  const statsSlot = el("div", { class: "stack-sm" });

  const reviewBtn = el("button", {
    type: "button",
    class: "btn btn-primary",
    text: "Game Review",
    onClick: () => {
      closeModal();
      if (typeof onOpenReview === "function") onOpenReview();
      else if (reviewHref) window.location.hash = reviewHref;
    },
  });

  const rematchBtn = typeof onRematch === "function"
    ? el("button", { type: "button", class: "btn", text: "Rematch", onClick: () => { closeModal(); onRematch(); } })
    : null;

  const closeBtn = el("button", {
    type: "button",
    class: "btn btn-ghost",
    text: "Close",
    onClick: closeModal,
  });

  const topClose = el(
    "button",
    {
      type: "button",
      class: "icon-btn",
      "aria-label": "Close pop-up",
      onClick: closeModal,
    },
    createNavIcon("close", 20),
  );

  const reasonText = formatEndReason(endReason);
  const card = el(
    "div",
    { class: "modal-card game-over-card stack-sm", role: "dialog", "aria-modal": "true" },
    el(
      "div",
      { class: "row-between" },
      el("h2", { text: "Game over" }),
      topClose,
    ),
    el(
      "div",
      { class: "result-only-box stack-sm", style: "padding: 0.9rem;" },
      el("div", { class: "result-only-score", style: "font-size: 1.7rem;", text: shortResult(result) }),
      el("div", { style: "font-weight: 700;", text: formatResultLabel(result) }),
      reasonText ? el("div", { class: "small muted", text: reasonText }) : null,
      el("div", { class: "small dim", text: `${whiteName} (W) vs ${blackName} (B)` }),
    ),
    progressWrap,
    statsSlot,
    el("div", { class: "row", style: "justify-content: flex-end; margin-top: 0.35rem;" }, rematchBtn, closeBtn, reviewBtn),
  );

  const backdrop = el(
    "div",
    {
      class: "modal-backdrop",
      onClick: (e) => {
        if (e.target === backdrop) closeModal();
      },
    },
    card,
  );

  document.addEventListener("keydown", onKey);
  root.appendChild(backdrop);

  function renderCounts({ whiteAcc, blackAcc, whiteCounts, blackCounts }) {
    clear(statsSlot);
    statsSlot.appendChild(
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
    );

    const pills = [];
    for (const label of REVIEW_LABELS) {
      const wc = whiteCounts[label] || 0;
      const bc = blackCounts[label] || 0;
      if (wc === 0 && bc === 0) continue;
      pills.push(
        el(
          "div",
          { class: "gameover-label-pill" },
          createLabelIconSvg(label, 16),
          el("span", { class: "small", text: `${label}: ${wc} / ${bc}` }),
        ),
      );
    }
    if (pills.length > 0) {
      statsSlot.appendChild(el("div", { class: "gameover-pills" }, ...pills));
    }
  }

  // Non-blocking background analysis (skipped if engine locked or no moves)
  (async () => {
    const hasMoves = Boolean(pgn && pgn.trim());
    if (!hasMoves) {
      progressWrap.hidden = true;
      reviewBtn.hidden = true;
      return;
    }

    const activeId = await checkEngineLock(profile);
    if (closed) return;
    if (activeId) {
      progressWrap.hidden = true;
      reviewBtn.disabled = true;
      statsSlot.appendChild(
        el("div", {
          class: "alert alert-warn small",
          text: "Engine review is locked while you have another active game.",
        }),
      );
      return;
    }

    await loadOpeningsBook();
    if (closed) return;

    const snapshots = buildReplaySnapshots(pgn);
    const totalPositions = snapshots.length;
    const sanHistory = snapshots.slice(1).map((s) => s.san);
    const cacheKey = `${pgn.trim()}|d${REVIEW_DEPTH}|mpv2`;
    const cached = getCachedReview(cacheKey);

    function computeFromReviews(moveReviews) {
      const wAcc = [];
      const bAcc = [];
      const whiteCounts = createEmptyLabelCounts();
      const blackCounts = createEmptyLabelCounts();
      for (let i = 1; i < totalPositions; i++) {
        const rev = moveReviews[i];
        if (!rev) continue;
        if (i % 2 === 1) {
          whiteCounts[rev.label]++;
          if (rev.label !== "Book") wAcc.push(rev.accuracy);
        } else {
          blackCounts[rev.label]++;
          if (rev.label !== "Book") bAcc.push(rev.accuracy);
        }
      }
      const avg = (a) => (a.length ? Math.round((a.reduce((x, y) => x + y, 0) / a.length) * 10) / 10 : null);
      return { whiteAcc: avg(wAcc), blackAcc: avg(bAcc), whiteCounts, blackCounts };
    }

    if (cached) {
      progressFill.style.width = "100%";
      progressText.textContent = "Analysis ready.";
      renderCounts(computeFromReviews(cached.moveReviews));
      return;
    }

    const positionEvals = new Array(totalPositions).fill(null);
    const moveReviews = new Array(totalPositions).fill(null);

    try {
      engine = createStockfish();
      await engine.init();
      let prevOpponentLoss = 0;

      for (let i = 0; i < totalPositions; i++) {
        if (closed) break;
        progressText.textContent = `Analyzing move ${i + 1} of ${totalPositions}...`;
        progressFill.style.width = `${Math.round(((i + 1) / totalPositions) * 100)}%`;

        await new Promise((r) => window.setTimeout(r, 0));
        if (closed) break;

        const res = await engine.analyze(snapshots[i].fen, {
          depth: REVIEW_DEPTH,
          multiPv: 2,
          clearState: true,
        });
        if (closed || !res) break;
        positionEvals[i] = res;

        if (i > 0 && positionEvals[i - 1]) {
          const prev = positionEvals[i - 1];
          const movedByWhite = i % 2 === 1;
          const beforeWin = movedByWhite ? scoreToWinChance(prev.score) : 100 - scoreToWinChance(prev.score);
          const afterWin = movedByWhite ? scoreToWinChance(res.score) : 100 - scoreToWinChance(res.score);
          const secondBestWin = prev.secondScore
            ? (movedByWhite ? scoreToWinChance(prev.secondScore) : 100 - scoreToWinChance(prev.secondScore))
            : null;
          const loss = Math.max(0, beforeWin - afterWin);
          const playedMove = snapshots[i].lastMove;
          const playedUci = `${playedMove.from}${playedMove.to}`;
          const isBestMove = Boolean(prev.bestMove && prev.bestMove.startsWith(playedUci));
          const bookInfo = lookupBookMove(sanHistory.slice(0, i));
          const beforeChess = new Chess(snapshots[i - 1].fen);
          const legalMovesCount = beforeChess.moves().length;
          const isSac = !bookInfo.isBook && verifySacrificeByPv(
            snapshots[i - 1].fen,
            playedMove.from,
            playedMove.to,
            res.pv,
          );
          const label = classifyMove({
            beforeWin,
            afterWin,
            secondBestWin,
            isBestMove,
            isBook: bookInfo.isBook,
            isSacrifice: isSac,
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
          renderCounts(computeFromReviews(moveReviews));
        }
      }

      if (!closed) {
        setCachedReview(cacheKey, { positionEvals, moveReviews });
        progressText.textContent = "Analysis complete!";
      }
    } catch {
      if (!closed) progressText.textContent = "Open Game Review to analyze this game.";
    } finally {
      if (engine) {
        engine.dispose();
        engine = null;
      }
    }
  })();
}
