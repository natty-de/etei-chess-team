import { logActivityEvent } from "../activity.js";
import { createBoard } from "../board.js";
import { Chess, buildReplaySnapshots, pairMoves } from "../chess-engine.js";
import { createCoachPanel } from "../coach.js";
import {
  bestMoveArrow,
  checkEngineLock,
  createCapturedStrip,
  createEvalBar,
  createReplayController,
  renderEngineLockedView,
} from "../components.js";
import { clear, confirmDialog, el, loadingState, scrollListToItem } from "../dom.js";
import {
  MAX_RATING,
  MIN_RATING,
  RATING_STEP,
  chooseHumanLikeMove,
  clampRating,
  createStockfish,
  formatScore,
  ratingToConfig,
  scoreToWinChance,
} from "../engine.js";
import { buildGamePgn, copyText, downloadFile } from "../export.js";
import { createGameOptionsMenu, getStoredGameOptions } from "../game-options.js";
import { showGameOverModal } from "../game-over-modal.js";
import { loadOpeningsBook, lookupBookMove } from "../openings.js";
import { playSound } from "../sound.js";
import { setPendingComputerReview } from "./review.js";
import { fetchCoachHabits, upsertCoachHabit } from "../supabase.js";

const COACH_MUTE_KEY = "chess_team_computer_coach_muted";
const RATING_KEY = "chess_team_engine_rating";

function describeRating(r) {
  if (r <= 450) return "Complete beginner";
  if (r <= 750) return "Novice";
  if (r <= 1100) return "Casual player";
  if (r <= 1450) return "Club beginner";
  if (r <= 1800) return "Intermediate";
  if (r <= 2200) return "Strong club";
  if (r <= 2650) return "Master level";
  return "Grandmaster+";
}

/**
 * Shared screen for both:
 * - mode === "computer": Play vs computer (NO coach talk)
 * - mode === "coach": Play Coach (live talking coach + replies)
 */
export function renderComputer(container, { profile, mode = "computer", trainMode = false } = {}) {
  const isCoachMode = mode === "coach";
  const isPlayerAccount = Boolean(profile && profile.active && profile.role === "player");
  const pageTitle = isCoachMode ? (trainMode ? "Training Game" : "Play Coach") : "Play vs computer";
  let topHabit = null;
  const botShortName = (r) => (isCoachMode ? `Coach (~${r})` : `Computer (~${r})`);

  clear(container);

  // Play Coach is strictly for logged-in player accounts (hidden & blocked for visitors and admin).
  if (isCoachMode && !isPlayerAccount) {
    const isVisitor = !profile || !profile.active;
    container.appendChild(
      el(
        "div",
        { class: "stack", style: "max-width: 460px; margin: 0 auto;" },
        el(
          "div",
          { class: "card stack-sm" },
          el("h1", { text: "Play Coach" }),
          el(
            "div",
            { class: "alert alert-warn" },
            isVisitor
              ? "Play Coach is for logged-in players only. Log in as a player to play with the live coach."
              : "Play Coach is for player accounts only. Admin accounts can use Play vs computer instead.",
          ),
          el(
            "div",
            { class: "row" },
            isVisitor ? el("a", { href: "#/login", class: "btn btn-primary", text: "Log in" }) : null,
            el("a", { href: "#/computer", class: "btn btn-ghost", text: "Play vs computer" }),
            el("a", { href: "#/", class: "btn btn-ghost", text: "Home" }),
          ),
        ),
      ),
    );
    return () => {};
  }

  container.appendChild(loadingState("Loading..."));

  let disposed = false;
  let engine = null;
  let evalRunId = 0;
  let lastEvalRes = null;
  let lastEvalFen = "";
  let engineError = "";
  let engineLoading = false;
  let opts = getStoredGameOptions("engine");
  let playShell = null;
  let chess = new Chess();
  let humanColor = "w";
  let selectedColorChoice = "w";
  let rating = (() => {
    try {
      const saved = window.localStorage.getItem(RATING_KEY);
      return saved ? clampRating(Number(saved)) : 1000;
    } catch {
      return 1000;
    }
  })();
  let flipped = false;
  let thinking = false;
  let gameOver = false;
  let gameResult = "";
  let endReason = "";
  let endText = "";
  let replayPly = null; // null = live latest
  let lastSnapshots = [];
  let coach = null;
  let lastOpeningSpoken = "";
  let prevHumanScore = 50;

  function saveRating(r) {
    try { window.localStorage.setItem(RATING_KEY, String(r)); } catch {}
  }

  function loadCoachMuted() {
    try { return window.localStorage.getItem(COACH_MUTE_KEY) === "1"; } catch { return false; }
  }
  function saveCoachMuted(val) {
    try { window.localStorage.setItem(COACH_MUTE_KEY, val ? "1" : "0"); } catch {}
  }

  function disposePlayShell() {
    if (coach) {
      coach.destroy();
      coach = null;
    }
    if (playShell) {
      if (playShell.replay) playShell.replay.destroy();
      playShell.board.destroy();
      playShell = null;
    }
  }

  function cleanup() {
    disposed = true;
    evalRunId++;
    document.removeEventListener("keydown", onKeyDown);
    if (engine) {
      engine.dispose();
      engine = null;
    }
    disposePlayShell();
  }

  function ensureEngine() {
    if (!engine) engine = createStockfish();
    return engine;
  }

  function checkFinished() {
    if (!chess.isGameOver()) return false;
    gameOver = true;
    if (chess.isCheckmate()) {
      const winner = chess.turn() === "w" ? "b" : "w";
      gameResult = winner === "w" ? "1-0" : "0-1";
      endReason = "checkmate";
      endText = winner === humanColor ? "Checkmate — You win!" : `Checkmate — ${isCoachMode ? "Coach" : "Computer"} wins.`;
    } else if (chess.isStalemate()) {
      gameResult = "1/2-1/2";
      endReason = "stalemate";
      endText = "Draw by stalemate.";
    } else if (chess.isInsufficientMaterial()) {
      gameResult = "1/2-1/2";
      endReason = "insufficient_material";
      endText = "Draw by insufficient material.";
    } else if (chess.isThreefoldRepetition()) {
      gameResult = "1/2-1/2";
      endReason = "threefold_repetition";
      endText = "Draw by threefold repetition.";
    } else {
      gameResult = "1/2-1/2";
      endReason = "fifty_move_rule";
      endText = "Draw by 50-move rule.";
    }
    playSound("end");
    logActivityEvent("game_end", { target: `${isCoachMode ? "coach" : "computer"}:${rating}:${gameResult}` });
    const wName = humanColor === "w" ? (profile?.display_name || "You") : botShortName(rating);
    const bName = humanColor === "b" ? (profile?.display_name || "You") : botShortName(rating);
    if (isCoachMode && coach && !coach.isMuted()) {
      coach.setComment(`${endText} Tap Review game to inspect key moments.`);
    }
    setPendingComputerReview({
      pgn: chess.pgn(),
      result: gameResult || "*",
      whiteName: wName,
      blackName: bName,
      whiteRating: humanColor === "b" ? rating : null,
      blackRating: humanColor === "w" ? rating : null,
    });
    showGameOverModal({
      profile,
      result: gameResult || "*",
      endReason,
      whiteName: wName,
      blackName: bName,
      pgn: chess.pgn(),
      reviewHref: "#/computer/review",
      onRematch: () => {
        selectedColorChoice = humanColor === "w" ? "b" : "w";
        startNewGame();
      },
    });
    return true;
  }

  function getActivePly(snaps) {
    if (!snaps.length) return 0;
    if (replayPly === null || replayPly >= snaps.length) return snaps.length - 1;
    return Math.max(0, replayPly);
  }

  function stepPly(val, isAbsolute = false) {
    if (!lastSnapshots.length) return;
    const maxPly = lastSnapshots.length - 1;
    const cur = getActivePly(lastSnapshots);
    const next = isAbsolute
      ? Math.max(0, Math.min(maxPly, val))
      : Math.max(0, Math.min(maxPly, cur + val));
    if (next === cur) return;
    replayPly = next === maxPly ? null : next;
    if (!isAbsolute) playSound("move");
    syncPlaying();
  }

  function exportCurrentPgn() {
    const wName = humanColor === "w" ? (profile?.display_name || "Player") : botShortName(rating);
    const bName = humanColor === "b" ? (profile?.display_name || "Player") : botShortName(rating);
    return buildGamePgn(
      {
        id: isCoachMode ? "play-coach" : "computer",
        result: gameResult || "*",
        end_reason: endReason,
        pgn: chess.pgn(),
        created_at: new Date().toISOString(),
        time_initial_ms: null,
        time_increment_ms: null,
      },
      wName,
      bName,
    );
  }

  async function maybeComputerMove() {
    if (disposed || gameOver || chess.turn() === humanColor) return;
    evalRunId++; // Cancel any in-flight optional eval sharing the single Worker
    engineError = "";
    thinking = true;
    const sf = ensureEngine();
    engineLoading = !sf.isReady();
    syncPlaying();
    try {
      const cfg = ratingToConfig(rating);
      const fenNow = chess.fen();
      const res = await sf.analyze(fenNow, {
        skillLevel: cfg.skillLevel,
        uciLimitStrength: cfg.useUciElo,
        uciElo: cfg.uciElo,
        depth: cfg.depth,
        movetime: cfg.movetime,
        multiPv: cfg.multiPv,
      });
      if (disposed || gameOver || chess.fen() !== fenNow) return;
      const pickedUci = cfg.humanize ? chooseHumanLikeMove(fenNow, res, rating) : res?.bestMove;
      if (pickedUci) {
        const from = pickedUci.slice(0, 2);
        const to = pickedUci.slice(2, 4);
        const promotion = pickedUci.length >= 5 ? pickedUci[4] : undefined;
        const played = chess.move(promotion ? { from, to, promotion } : { from, to });
        if (played) {
          replayPly = null;
          if (!checkFinished()) {
            if (chess.inCheck()) playSound("check");
            else if (played.flags.includes("c") || played.flags.includes("e")) playSound("capture");
            else playSound("move");
          }
        }
      } else {
        engineError = "Engine did not return a move — tap Retry.";
      }
    } catch (err) {
      console.error("Computer move failed:", err);
      if (!disposed) {
        engineError = `Engine error: ${err?.message || "Could not load Stockfish."} Tap Retry.`;
        // Reset dead Worker so Retry starts cleanly
        if (engine) {
          engine.dispose();
          engine = null;
        }
      }
    } finally {
      engineLoading = false;
      thinking = false;
      if (!disposed) syncPlaying();
    }
  }

  function startNewGame() {
    chess = new Chess();
    gameOver = false;
    gameResult = "";
    endReason = "";
    endText = "";
    thinking = false;
    engineLoading = false;
    engineError = "";
    replayPly = null;
    lastOpeningSpoken = "";
    prevHumanScore = 50;
    lastEvalFen = "";
    lastEvalRes = null;
    humanColor = selectedColorChoice === "random"
      ? (Math.random() < 0.5 ? "w" : "b")
      : selectedColorChoice;
    flipped = humanColor === "b";
    logActivityEvent("game_start", { target: `${isCoachMode ? "coach" : "computer"}:${rating}` });
    mountPlayShell();
    syncPlaying();
    if (humanColor === "b") {
      maybeComputerMove();
    }
  }

  function renderSetup() {
    disposePlayShell();

    const ratingValEl = el("div", { class: "rating-display" }, el("strong", { text: `~${rating}` }), el("span", { class: "small muted", text: ` ${describeRating(rating)} (approximate)` }));
    const slider = el("input", {
      type: "range",
      class: "rating-slider",
      min: String(MIN_RATING),
      max: String(MAX_RATING),
      step: String(RATING_STEP),
      value: String(rating),
      "aria-label": "Approximate opponent rating",
    });

    function updateRating(next) {
      rating = clampRating(next);
      saveRating(rating);
      slider.value = String(rating);
      clear(ratingValEl);
      ratingValEl.appendChild(el("strong", { text: `~${rating}` }));
      ratingValEl.appendChild(el("span", { class: "small muted", text: ` ${describeRating(rating)} (approximate)` }));
    }

    slider.addEventListener("input", () => updateRating(Number(slider.value)));

    const minusBtn = el("button", {
      type: "button",
      class: "btn btn-sm",
      "aria-label": "Decrease rating by 50",
      text: "−",
      onClick: () => updateRating(rating - RATING_STEP),
    });
    const plusBtn = el("button", {
      type: "button",
      class: "btn btn-sm",
      "aria-label": "Increase rating by 50",
      text: "+",
      onClick: () => updateRating(rating + RATING_STEP),
    });

    const colorSeg = el("div", { class: "tabs" });
    function syncColors() {
      clear(colorSeg);
      for (const [k, label] of [
        ["w", "White"],
        ["random", "Random"],
        ["b", "Black"],
      ]) {
        colorSeg.appendChild(
          el("button", {
            type: "button",
            class: selectedColorChoice === k ? "active" : "",
            text: label,
            onClick: () => {
              selectedColorChoice = k;
              syncColors();
            },
          }),
        );
      }
    }
    syncColors();

    const modeSwitchRow = isPlayerAccount
      ? el(
        "div",
        { class: "row-between", style: "margin-top: 0.25rem;" },
        el("span", { class: "small dim", text: isCoachMode ? "Want quiet practice without coach comments?" : "Want live comments and Q&A while playing?" }),
        el("a", {
          href: isCoachMode ? "#/computer" : "#/play-coach",
          class: "btn btn-sm btn-ghost",
          text: isCoachMode ? "Vs Computer" : "Play Coach",
        }),
      )
      : null;

    clear(container);
    container.appendChild(
      el(
        "div",
        { class: "stack", style: "max-width: 480px; margin: 0 auto;" },
        el(
          "div",
          { class: "card stack" },
          el("h1", { text: pageTitle }),
          el("p", {
            class: "small muted",
            style: "margin: 0;",
            text: isCoachMode
              ? "Play against Stockfish with a live talking coach and replies. Practice only — not saved or counted in standings."
              : "Quiet practice against Stockfish in your browser (no coach talk). Never saved or counted in standings.",
          }),
          el(
            "div",
            { class: "form-field" },
            el("label", { text: "Opponent strength (approximate rating)" }),
            ratingValEl,
            el("div", { class: "rating-picker" }, minusBtn, slider, plusBtn),
            el("div", { class: "row-between small dim" }, el("span", { text: "250" }), el("span", { text: "3200" })),
          ),
          el("div", { class: "form-field" }, el("label", { text: "Your color" }), colorSeg),
          el("button", {
            type: "button",
            class: "btn btn-primary btn-block",
            text: isCoachMode ? "Start coach game" : "Start game",
            onClick: startNewGame,
          }),
          modeSwitchRow,
          el("a", { href: "#/", class: "btn btn-ghost", text: "Back to home" }),
        ),
      ),
    );
  }

  function mountPlayShell() {
    disposePlayShell();

    const evalBar = createEvalBar();
    const board = createBoard({
      interactive: true,
      coordinates: opts.coordinates,
      showDests: opts.legalMoveDots,
    });
    const topNameEl = el("span", { class: "player-bar-name" });
    const topCapSlot = el("div");
    const botNameEl = el("span", { class: "player-bar-name" });
    const botCapSlot = el("div");
    const ratingBadge = el("span", { class: "badge badge-cyan", text: `~${rating}` });
    const statusEl = el("div", { style: "font-weight: 600;" });
    const undoBtn = el("button", {
      type: "button",
      class: "btn btn-sm",
      text: "Undo",
      onClick: () => {
        if (thinking || gameOver || chess.history().length === 0) return;
        engineError = "";
        chess.undo();
        if (chess.turn() !== humanColor && chess.history().length > 0) chess.undo();
        replayPly = null;
        syncPlaying();
      },
    });
    const retryBtn = el("button", {
      type: "button",
      class: "btn btn-sm btn-primary",
      hidden: true,
      text: "Retry",
      onClick: () => {
        if (thinking || gameOver || chess.turn() === humanColor) return;
        maybeComputerMove();
      },
    });
    const resignBtn = el("button", {
      type: "button",
      class: "btn btn-sm btn-danger",
      text: "Resign",
      onClick: async () => {
        const ok = await confirmDialog({
          title: `Resign against ${isCoachMode ? "coach" : "computer"}?`,
          message: "This game is not saved.",
          confirmLabel: "Resign",
          danger: true,
        });
        if (!ok) return;
        if (engine) engine.stop();
        gameOver = true;
        gameResult = humanColor === "w" ? "0-1" : "1-0";
        endReason = "resignation";
        endText = "You resigned.";
        playSound("end");
        logActivityEvent("game_end", { target: `${isCoachMode ? "coach" : "computer"}:${rating}:resign` });
        syncPlaying();
        const wName = humanColor === "w" ? (profile?.display_name || "You") : botShortName(rating);
        const bName = humanColor === "b" ? (profile?.display_name || "You") : botShortName(rating);
        setPendingComputerReview({
          pgn: chess.pgn(),
          result: gameResult,
          whiteName: wName,
          blackName: bName,
          whiteRating: humanColor === "b" ? rating : null,
          blackRating: humanColor === "w" ? rating : null,
        });
        showGameOverModal({
          profile,
          result: gameResult,
          endReason,
          whiteName: wName,
          blackName: bName,
          pgn: chess.pgn(),
          reviewHref: "#/computer/review",
          onRematch: () => {
            selectedColorChoice = humanColor === "w" ? "b" : "w";
            startNewGame();
          },
        });
      },
    });
    const newGameBtn = el("button", {
      type: "button",
      class: "btn btn-sm btn-ghost",
      text: "New game",
      onClick: () => {
        if (engine) engine.stop();
        renderSetup();
      },
    });
    const reviewBtn = el("button", {
      type: "button",
      class: "btn btn-sm btn-primary",
      hidden: true,
      text: "Review game",
      onClick: () => {
        if (engine) engine.stop();
        const wName = humanColor === "w" ? (profile?.display_name || "You") : botShortName(rating);
        const bName = humanColor === "b" ? (profile?.display_name || "You") : botShortName(rating);
        setPendingComputerReview({
          pgn: chess.pgn(),
          result: gameResult || "*",
          whiteName: wName,
          blackName: bName,
          whiteRating: humanColor === "b" ? rating : null,
          blackRating: humanColor === "w" ? rating : null,
        });
        window.location.hash = "#/computer/review";
      },
    });
    const flipBtn = el("button", {
      type: "button",
      class: "btn btn-sm btn-ghost",
      text: "Flip",
      onClick: () => {
        flipped = !flipped;
        syncPlaying();
      },
    });

    const replay = createReplayController({
      getPly: () => getActivePly(lastSnapshots),
      getMaxPly: () => Math.max(0, lastSnapshots.length - 1),
      onStep: (val, isAbsolute) => stepPly(val, isAbsolute),
    });
    const counterEl = el("span", { class: "small muted" });
    const movesSlot = el("div");
    const copyFeedback = el("span", { class: "small", style: "color: var(--cyan-bright);" });

    const optionsMenu = createGameOptionsMenu({
      mode: "engine",
      profile,
      onChange: (next) => {
        opts = next;
        if (!opts.engine && engine && !thinking) engine.stop();
        syncPlaying();
        if ((opts.engine && (opts.evalBar || opts.bestMoveArrow)) || isCoachMode) runOptionalEval();
      },
    });

    // Only Play Coach mode shows the live talking coach & replies!
    if (isCoachMode) {
      loadOpeningsBook().catch(() => {});
      coach = createCoachPanel({
        profile,
        mode: "bubble",
        title: "Coach",
        linkHref: "#/play-coach",
        showMuteSwitch: true,
        muted: loadCoachMuted(),
        onMuteToggle: (m) => saveCoachMuted(m),
        extraButtons: [{ label: "Hint", question: "What is the best move here? Give a short hint." }],
        getContext: () => {
          const snaps = buildReplaySnapshots(chess.pgn());
          const ply = getActivePly(snaps);
          const snap = snaps[ply];
          return {
            fen: snap?.fen || chess.fen(),
            beforeFen: ply > 0 ? snaps[ply - 1].fen : null,
            playedMoveSan: snap?.san || null,
            moveHistorySan: snaps.slice(1, ply + 1).map((x) => x.san),
            userColor: humanColor,
          };
        },
      });
    }

    const layout = el(
      "div",
      { class: "game-layout has-sidebar" },
      el(
        "div",
        { class: "board-shell" },
        evalBar.element,
        el("div", { class: "player-bar" }, el("div", { class: "player-bar-left" }, topNameEl, topCapSlot)),
        board.element,
        el("div", { class: "player-bar" }, el("div", { class: "player-bar-left" }, botNameEl, botCapSlot)),
      ),
      el(
        "div",
        { class: "card stack-sm" },
        coach?.element || null,
        el("div", { class: "row-between" }, ratingBadge, el("div", { class: "row" }, flipBtn, optionsMenu.element)),
        statusEl,
        el("div", { class: "row" }, retryBtn, undoBtn, resignBtn, newGameBtn, reviewBtn),
        el("div", { class: "divider" }),
        replay.element,
        counterEl,
        movesSlot,
        el("div", { class: "divider" }),
        el(
          "div",
          { class: "export-row" },
          el("button", {
            type: "button",
            class: "btn btn-sm btn-ghost",
            text: "Copy PGN",
            onClick: async () => {
              const ok = await copyText(exportCurrentPgn());
              copyFeedback.textContent = ok ? "PGN copied!" : "Copy failed";
            },
          }),
          el("button", {
            type: "button",
            class: "btn btn-sm btn-ghost",
            text: "Download .pgn",
            onClick: () => downloadFile(`${isCoachMode ? "coach" : "computer"}-${rating}.pgn`, exportCurrentPgn(), "application/x-chess-pgn"),
          }),
        ),
        copyFeedback,
        el("div", { class: "small dim", text: "Practice game — approximate rating, not saved or counted in standings." }),
      ),
    );

    clear(container);
    container.appendChild(layout);

    playShell = {
      evalBar,
      board,
      topNameEl,
      topCapSlot,
      botNameEl,
      botCapSlot,
      statusEl,
      retryBtn,
      undoBtn,
      resignBtn,
      reviewBtn,
      replay,
      counterEl,
      movesSlot,
    };
  }

  async function runOptionalEval() {
    if (disposed || !playShell) return;
    if (!isCoachMode && (!opts.engine || (!opts.evalBar && !opts.bestMoveArrow))) return;
    if (thinking) return;
    const snapshots = buildReplaySnapshots(chess.pgn());
    const snap = snapshots[getActivePly(snapshots)];
    if (!snap) return;
    if (snap.fen === lastEvalFen && lastEvalRes) {
      if (opts.engine) {
        playShell.evalBar.update(scoreToWinChance(lastEvalRes.score), formatScore(lastEvalRes.score));
        playShell.board.setArrows(opts.bestMoveArrow && lastEvalRes.bestMove ? bestMoveArrow(lastEvalRes.bestMove, "cyan") : []);
      }
      return;
    }
    const runId = ++evalRunId;
    const sf = ensureEngine();
    try {
      const res = await sf.analyze(snap.fen, { depth: 10 });
      if (disposed || thinking || runId !== evalRunId || !res || !playShell) return;
      lastEvalFen = snap.fen;
      lastEvalRes = res;
      if (opts.engine) {
        playShell.evalBar.update(scoreToWinChance(res.score), formatScore(res.score));
        playShell.board.setArrows(opts.bestMoveArrow && res.bestMove ? bestMoveArrow(res.bestMove, "cyan") : []);
      }
      if (isCoachMode && coach && !coach.isMuted() && !gameOver) {
        const hist = chess.history();
        const book = lookupBookMove(hist);
        if (book?.isBook && book.name && book.name !== lastOpeningSpoken) {
          lastOpeningSpoken = book.name;
          coach.setComment(`Opening: ${book.name}.`);
        } else {
          const curHumanWin = humanColor === "w" ? scoreToWinChance(res.score) : 100 - scoreToWinChance(res.score);
          const drop = prevHumanScore - curHumanWin;
          if (drop >= 18) {
            const cat = trainMode && topHabit?.category ? topHabit.category : "Blunder";
            if (isCoachMode) upsertCoachHabit({ category: cat, lastFen: snap.fen, improved: false }).catch(() => {});
            coach.setComment(`Watch out (${cat}) — eval swung sharply (${formatScore(res.score)}). Ask "What was better?".`);
          } else if (drop <= -18) {
            if (trainMode && topHabit?.category) upsertCoachHabit({ category: topHabit.category, improved: true }).catch(() => {});
            coach.setComment(`Nice chance! Your position jumped to ${formatScore(res.score)}. Ask for a hint if you want.`);
          }
          prevHumanScore = curHumanWin;
        }
      }
    } catch (err) {
      if (disposed || runId !== evalRunId || err?.message === "Engine closed") return;
      console.error("Optional eval failed:", err);
      engineError = `Engine error: ${err?.message || "Could not load Stockfish."}`;
      if (engine) {
        engine.dispose();
        engine = null;
      }
      if (playShell) syncPlaying();
    }
  }

  function syncPlaying() {
    if (!playShell || disposed) return;
    const s = playShell;

    const snapshots = buildReplaySnapshots(chess.pgn());
    lastSnapshots = snapshots;
    const maxPly = snapshots.length - 1;
    const activePly = getActivePly(snapshots);
    const snap = snapshots[activePly];
    const viewingLatest = activePly === maxPly;
    const canMove = !gameOver && !thinking && viewingLatest && chess.turn() === humanColor;

    s.evalBar.element.hidden = !opts.evalBar;
    if (!opts.engine) {
      s.evalBar.update(50, "Off");
    } else if (snap.fen === lastEvalFen && lastEvalRes) {
      s.evalBar.update(scoreToWinChance(lastEvalRes.score), formatScore(lastEvalRes.score));
    }

    const arrows = opts.engine && opts.bestMoveArrow && snap.fen === lastEvalFen && lastEvalRes?.bestMove
      ? bestMoveArrow(lastEvalRes.bestMove, "cyan")
      : [];

    s.board.update({
      fen: snap.fen,
      orientation: flipped ? "b" : "w",
      interactive: canMove,
      allowedColor: humanColor,
      lastMove: snap.lastMove,
      arrows,
      coordinates: opts.coordinates,
      showDests: opts.legalMoveDots,
      onMove: ({ from, to, promotion }) => {
        const played = chess.move(promotion ? { from, to, promotion } : { from, to });
        if (!played) return;
        replayPly = null;
        if (!checkFinished()) {
          if (chess.inCheck()) playSound("check");
          else if (played.flags.includes("c") || played.flags.includes("e")) playSound("capture");
          else playSound("move");
        }
        syncPlaying();
        if (!gameOver) maybeComputerMove();
      },
    });

    if (!engineError && ((opts.engine && (opts.evalBar || opts.bestMoveArrow)) || isCoachMode) && !thinking && viewingLatest && chess.turn() === humanColor && snap.fen !== lastEvalFen) {
      runOptionalEval();
    }

    const humanName = profile?.display_name || "You";
    const botName = botShortName(rating);
    const topIsWhite = flipped;
    s.topNameEl.textContent = flipped ? humanName : botName;
    s.botNameEl.textContent = flipped ? botName : humanName;
    const cap = snap.captured || { byWhite: [], byBlack: [], advantage: 0 };
    clear(s.topCapSlot);
    clear(s.botCapSlot);
    if (opts.capturedPieces) {
      s.topCapSlot.appendChild(
        createCapturedStrip(
          topIsWhite ? cap.byWhite : cap.byBlack,
          topIsWhite ? "b" : "w",
          topIsWhite ? (cap.advantage > 0 ? cap.advantage : 0) : (cap.advantage < 0 ? -cap.advantage : 0),
        ),
      );
      s.botCapSlot.appendChild(
        createCapturedStrip(
          topIsWhite ? cap.byBlack : cap.byWhite,
          topIsWhite ? "w" : "b",
          topIsWhite ? (cap.advantage < 0 ? -cap.advantage : 0) : (cap.advantage > 0 ? cap.advantage : 0),
        ),
      );
    }

    let statusText;
    let statusColor = "var(--text)";
    if (gameOver) {
      statusText = endText;
      statusColor = "var(--cyan-bright)";
    } else if (engineError) {
      statusText = engineError;
      statusColor = "var(--danger-text)";
    } else if (!viewingLatest) {
      statusText = `Viewing move ${activePly} of ${maxPly} — press End to keep playing.`;
    } else if (thinking) {
      statusText = engineLoading
        ? "Loading engine (first time may take a moment)..."
        : `${botShortName(rating)} is thinking...`;
    } else if (chess.inCheck()) {
      statusText = "Your turn — check!";
    } else {
      statusText = "Your turn — drag or tap to move.";
    }

    s.statusEl.textContent = statusText;
    s.statusEl.style.color = statusColor;

    s.retryBtn.hidden = !(engineError && !gameOver && !thinking && chess.turn() !== humanColor);
    s.undoBtn.disabled = thinking || maxPly === 0 || gameOver;
    s.resignBtn.disabled = gameOver;
    s.reviewBtn.hidden = !(gameOver && maxPly > 0);
    s.replay.syncButtons(activePly, maxPly);
    s.counterEl.textContent = maxPly === 0 ? "Starting position" : `Move ${activePly} / ${maxPly}`;

    clear(s.movesSlot);
    if (maxPly === 0) {
      s.movesSlot.appendChild(el("div", { class: "small dim", text: "No moves yet." }));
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
            onClick: () => stepPly(sideSnap.ply, true),
          });
          if (isActive) activeBtn = btn;
          list.appendChild(btn);
        }
      }
      s.movesSlot.appendChild(list);
      if (activeBtn) scrollListToItem(list, activeBtn);
    }
  }

  function onKeyDown(e) {
    if (!playShell) return;
    const tag = e.target?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      stepPly(-1);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      stepPly(1);
    }
  }

  document.addEventListener("keydown", onKeyDown);

  (async () => {
    const activeId = await checkEngineLock(profile);
    if (disposed) return;
    if (activeId) {
      clear(container);
      renderEngineLockedView(container, activeId, pageTitle);
      return;
    }
    if (isCoachMode && trainMode) {
      try {
        const habits = await fetchCoachHabits();
        topHabit = habits[0] || null;
      } catch {}
    }
    renderSetup();
  })();

  return cleanup;
}
