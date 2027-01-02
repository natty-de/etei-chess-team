import { askPromotion, createBoard } from "../board.js";
import { isChallengeExpired } from "../challenge-notifier.js";
import { buildReplaySnapshots, loadChess, pairMoves } from "../chess-engine.js";
import { createCapturedStrip, createReplayController } from "../components.js";
import {
  alertBox,
  clear,
  confirmDialog,
  el,
  formatClock,
  formatDateTime,
  formatEndReason,
  formatMode,
  formatResultLabel,
  formatTimeControl,
  loadingState,
  scrollListToItem,
  shortResult,
} from "../dom.js";
import {
  buildGamePgn,
  buildMoveListText,
  copyText,
  downloadBoardPng,
  downloadFile,
} from "../export.js";
import { createGameOptionsMenu, getStoredGameOptions } from "../game-options.js";
import { showGameOverModal } from "../game-over-modal.js";
import { playSound } from "../sound.js";
import {
  fetchGameById,
  fetchProfilesByIds,
  gameAction,
  getSupabase,
} from "../supabase.js";

const ABORT_TIMEOUT_MS = 24 * 60 * 60 * 1000;

export function renderGame(container, gameId, { profile }) {
  clear(container);
  container.appendChild(loadingState("Loading game..."));

  let disposed = false;
  let channel = null;
  let timeoutCheckInFlight = false;
  let abortRefreshTimer = null;
  let clockTimer = null;
  let currentGame = null;
  let profiles = new Map();
  let busy = false;
  let hasConnectedOnce = false;

  // Monotonic server timestamp tracking to ignore duplicate/stale Realtime events
  let lastAppliedUpdatedAtMs = 0;
  let lastAppliedSignature = "";
  let serverOffsetMs = 0;

  // Persistent UI state
  let replayPly = null; // null = follow latest move
  let flipped = false;
  let boardEntryMode = "moves"; // 'moves' | 'result' (on-board challenger)
  let resultOnlyPick = "1-0";
  let playOpts = getStoredGameOptions("play");
  let pendingConfirmMove = null; // { from, to, promotion, move, nextFen } | null

  // Persistent board shell references (so board NEVER rebuilds on moves/events/ticks)
  let shell = null;
  let nonBoardKind = null; // 'invited' | 'closed' | 'result_only' | 'error' | null
  let lastSnapshots = [];
  let lastControlsKey = "";
  let lastMovesKey = "";
  let lastHeaderKey = "";
  let lastBarKey = "";
  let gameOverPopupShown = false;

  const idNum = Number(gameId);
  if (!Number.isInteger(idNum) || idNum <= 0) {
    clear(container);
    container.appendChild(
      el(
        "div",
        { class: "stack" },
        alertBox("Invalid game ID.", "error"),
        el("a", { href: "#/", class: "btn btn-ghost", text: "Back to home" }),
      ),
    );
    return () => {};
  }

  const msgSlot = el("div");
  const exportFeedback = el("span", { class: "small", style: "color: var(--cyan-bright);" });

  function setMsg(text, kind = "error") {
    clear(msgSlot);
    if (text) msgSlot.appendChild(alertBox(text, kind));
  }

  function showExportMsg(msg) {
    exportFeedback.textContent = msg;
    window.setTimeout(() => {
      if (exportFeedback.textContent === msg) exportFeedback.textContent = "";
    }, 2200);
  }

  function nameOf(id) {
    if (!id) return "Deleted player";
    return profiles.get(id)?.display_name || "Deleted player";
  }

  function gameSignature(g) {
    return [
      g.status,
      g.fen,
      g.result || "",
      g.end_reason || "",
      g.draw_offer_by || "",
      g.abort_request_by || "",
      g.white_time_ms ?? "",
      g.black_time_ms ?? "",
      g.turn_started_at || "",
      g.edited_at || "",
    ].join("|");
  }

  function recordServerTime(serverNowIso) {
    if (!serverNowIso) return;
    const ms = Date.parse(serverNowIso);
    if (Number.isFinite(ms)) serverOffsetMs = ms - Date.now();
  }

  function getServerNowMs() {
    return Date.now() + serverOffsetMs;
  }

  function playMoveSoundFromPgn(pgn, fen) {
    try {
      const chess = loadChess(pgn, fen);
      if (chess.isGameOver()) playSound("end");
      else if (chess.inCheck()) playSound("check");
      else {
        const hist = chess.history({ verbose: true });
        const last = hist[hist.length - 1];
        if (last && (last.flags.includes("c") || last.flags.includes("e"))) {
          playSound("capture");
        } else {
          playSound("move");
        }
      }
    } catch {
      playSound("move");
    }
  }

  function applyIncomingGame(nextGame, { fromRealtime = false } = {}) {
    if (!nextGame) return false;
    const nextMs = nextGame.updated_at ? Date.parse(nextGame.updated_at) : 0;
    const nextSig = gameSignature(nextGame);

    if (fromRealtime) {
      if (nextMs && lastAppliedUpdatedAtMs && nextMs < lastAppliedUpdatedAtMs) {
        return false;
      }
      if (nextMs && nextMs === lastAppliedUpdatedAtMs && nextSig === lastAppliedSignature) {
        return false;
      }
    }

    const prevGame = currentGame;
    currentGame = nextGame;
    if (nextMs && nextMs >= lastAppliedUpdatedAtMs) lastAppliedUpdatedAtMs = nextMs;
    lastAppliedSignature = nextSig;

    if (
      prevGame &&
      (prevGame.status === "active" || prevGame.status === "awaiting_confirmation") &&
      nextGame.status === "finished"
    ) {
      if (fromRealtime) playSound("end");
      maybeShowGameOverPopup(nextGame);
    } else if (fromRealtime && prevGame && prevGame.fen !== nextGame.fen && nextGame.pgn) {
      playMoveSoundFromPgn(nextGame.pgn, nextGame.fen);
    }
    return true;
  }

  function maybeShowGameOverPopup(game) {
    if (gameOverPopupShown || disposed || !game || game.status !== "finished") return;
    gameOverPopupShown = true;
    showGameOverModal({
      profile,
      result: game.result,
      endReason: game.end_reason,
      whiteName: nameOf(game.white_id),
      blackName: nameOf(game.black_id),
      pgn: game.pgn,
      reviewHref: `#/game/${game.id}/review`,
    });
  }

  function disposeShell() {
    if (shell) {
      if (shell.replay) shell.replay.destroy();
      shell.board.destroy();
      shell = null;
    }
    lastControlsKey = "";
    lastMovesKey = "";
    lastHeaderKey = "";
    lastBarKey = "";
  }

  function computeDisplayedClocks(game) {
    if (game.time_initial_ms === null || game.time_initial_ms === undefined) return null;
    let whiteMs = game.white_time_ms ?? game.time_initial_ms;
    let blackMs = game.black_time_ms ?? game.time_initial_ms;
    let runningColor = null;

    if (game.status === "active" && game.mode === "online" && game.turn_started_at) {
      const turn = (game.fen.split(" ")[1] || "w") === "b" ? "b" : "w";
      runningColor = turn;
      const startedMs = Date.parse(game.turn_started_at);
      if (Number.isFinite(startedMs)) {
        const elapsed = Math.max(0, getServerNowMs() - startedMs);
        if (turn === "w") whiteMs = Math.max(0, whiteMs - elapsed);
        else blackMs = Math.max(0, blackMs - elapsed);
      }
    }
    return { whiteMs, blackMs, runningColor };
  }

  function tickClocks() {
    if (disposed || !shell || !currentGame) return;
    const g = currentGame;
    const c = computeDisplayedClocks(g);
    if (!c) return;

    if (shell.whiteClockEl) {
      shell.whiteClockEl.textContent = formatClock(c.whiteMs);
      shell.whiteClockEl.classList.toggle("running", c.runningColor === "w");
      shell.whiteClockEl.classList.toggle("low", c.whiteMs <= 20000);
    }
    if (shell.blackClockEl) {
      shell.blackClockEl.textContent = formatClock(c.blackMs);
      shell.blackClockEl.classList.toggle("running", c.runningColor === "b");
      shell.blackClockEl.classList.toggle("low", c.blackMs <= 20000);
    }

    const isParticipant = profile && (g.white_id === profile.id || g.black_id === profile.id);
    if (
      isParticipant &&
      g.status === "active" &&
      g.mode === "online" &&
      g.turn_started_at &&
      ((c.runningColor === "w" && c.whiteMs <= 0) || (c.runningColor === "b" && c.blackMs <= 0))
    ) {
      triggerTimeoutCheck();
    }
  }

  async function triggerTimeoutCheck() {
    if (timeoutCheckInFlight || disposed || !currentGame) return;
    const isParticipant = profile && (currentGame.white_id === profile.id || currentGame.black_id === profile.id);
    if (!isParticipant || currentGame.status !== "active" || currentGame.time_initial_ms === null) return;

    timeoutCheckInFlight = true;
    try {
      const res = await gameAction({ action: "check_timeout", game_id: currentGame.id });
      if (disposed) return;
      recordServerTime(res?.server_now);
      if (res?.game) {
        const changed = res.flagged || res.game.status !== currentGame.status;
        applyIncomingGame(res.game);
        if (changed) {
          if (res.flagged) playSound("end");
          syncView();
        }
      }
    } catch {
      // retry next tick
    } finally {
      timeoutCheckInFlight = false;
    }
  }

  async function runAction(payload, okText = null) {
    if (busy) return;
    busy = true;
    setMsg("");
    try {
      const data = await gameAction(payload);
      if (disposed) return;
      recordServerTime(data?.server_now);
      if (data?.game) {
        applyIncomingGame(data.game);
        replayPly = null;
        syncView();
      }
      if (okText) setMsg(okText, "info");
    } catch (err) {
      if (disposed) return;
      if (err.status === 409) {
        await loadAndSync(false);
      }
      setMsg(err.message || "Action failed.", "error");
    } finally {
      busy = false;
      if (!disposed && currentGame) syncView();
    }
  }

  async function sendOptimisticMove({ from, to, promotion, nextFen }) {
    if (busy || !currentGame) return;
    const prevGame = { ...currentGame };
    const prevUpdatedAtMs = lastAppliedUpdatedAtMs;
    const prevSig = lastAppliedSignature;
    const expectedFen = prevGame.fen;

    let optimisticPgn = prevGame.pgn;
    try {
      const c = loadChess(prevGame.pgn, prevGame.fen);
      const played = c.move(promotion ? { from, to, promotion } : { from, to });
      if (!played) return;
      optimisticPgn = c.pgn();

      if (c.isGameOver()) playSound("end");
      else if (c.inCheck()) playSound("check");
      else if (played.flags.includes("c") || played.flags.includes("e")) playSound("capture");
      else playSound("move");
    } catch {
      return;
    }

    busy = true;
    setMsg("");
    replayPly = null;

    currentGame = {
      ...prevGame,
      fen: nextFen,
      pgn: optimisticPgn,
    };
    syncView();

    try {
      const data = await gameAction({
        action: "move",
        game_id: prevGame.id,
        from,
        to,
        promotion,
        expected_fen: expectedFen,
      });
      if (disposed) return;
      recordServerTime(data?.server_now);
      if (data?.game) {
        applyIncomingGame(data.game);
        replayPly = null;
      }
    } catch (err) {
      if (disposed) return;
      currentGame = prevGame;
      lastAppliedUpdatedAtMs = prevUpdatedAtMs;
      lastAppliedSignature = prevSig;
      if (err.status === 409) {
        await loadAndSync(false);
      } else {
        syncView();
      }
      setMsg(err.message || "Move rejected by server and rolled back.", "error");
    } finally {
      busy = false;
      if (!disposed && currentGame) syncView();
    }
  }

  function getActivePly(snapshots) {
    if (snapshots.length === 0) return 0;
    if (replayPly === null || replayPly >= snapshots.length) {
      return snapshots.length - 1;
    }
    if (replayPly < 0) return 0;
    return replayPly;
  }

  function stepPly(deltaOrAbsolute, isAbsolute = false) {
    if (!lastSnapshots.length) return;
    const maxPly = lastSnapshots.length - 1;
    const cur = getActivePly(lastSnapshots);
    const next = isAbsolute
      ? Math.max(0, Math.min(maxPly, deltaOrAbsolute))
      : Math.max(0, Math.min(maxPly, cur + deltaOrAbsolute));
    if (next === cur) return;
    replayPly = next === maxPly ? null : next;
    if (!isAbsolute) playSound("move");
    syncView();
  }

  function buildExportBar(getSnapFn) {
    return el(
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
            if (!currentGame) return;
            const ok = await copyText(buildGamePgn(currentGame, nameOf(currentGame.white_id), nameOf(currentGame.black_id)));
            showExportMsg(ok ? "PGN copied!" : "Copy failed");
          },
        }),
        el("button", {
          type: "button",
          class: "btn btn-sm btn-ghost",
          text: "Download .pgn",
          onClick: () => {
            if (!currentGame) return;
            downloadFile(
              `game-${currentGame.id}.pgn`,
              buildGamePgn(currentGame, nameOf(currentGame.white_id), nameOf(currentGame.black_id)),
              "application/x-chess-pgn",
            );
          },
        }),
        el("button", {
          type: "button",
          class: "btn btn-sm btn-ghost",
          text: "Copy FEN",
          onClick: async () => {
            if (!currentGame) return;
            const snap = getSnapFn();
            const ok = await copyText(snap?.fen || currentGame.fen);
            showExportMsg(ok ? "FEN copied!" : "Copy failed");
          },
        }),
        el("button", {
          type: "button",
          class: "btn btn-sm btn-ghost",
          text: "Copy moves",
          onClick: async () => {
            if (!currentGame) return;
            const text = buildMoveListText(currentGame.pgn);
            const ok = await copyText(text || shortResult(currentGame.result));
            showExportMsg(ok ? "Moves copied!" : "Copy failed");
          },
        }),
        el("button", {
          type: "button",
          class: "btn btn-sm btn-ghost",
          text: "Board PNG",
          onClick: () => {
            if (!currentGame) return;
            const snap = getSnapFn();
            downloadBoardPng({
              fen: snap?.fen || currentGame.fen,
              orientation: getOrientation(currentGame),
              lastMove: snap?.lastMove || null,
              whiteName: nameOf(currentGame.white_id),
              blackName: nameOf(currentGame.black_id),
              result: shortResult(currentGame.result),
              filename: `game-${currentGame.id}.png`,
            });
          },
        }),
      ),
      exportFeedback,
    );
  }

  function getOrientation(game) {
    const myColor = game.white_id === profile?.id ? "w" : game.black_id === profile?.id ? "b" : null;
    if (game.status === "active" && game.mode === "online" && myColor === "b") {
      return flipped ? "w" : "b";
    }
    return flipped ? "b" : "w";
  }

  /**
   * Mounts the ONE persistent unified game layout used by ALL board screens:
   * active online, active on-board, awaiting confirmation, and finished replay.
   */
  function ensureShellMounted() {
    if (shell) return shell;
    nonBoardKind = null;

    const board = createBoard({
      interactive: false,
      coordinates: playOpts.coordinates,
      showDests: playOpts.legalMoveDots,
      animationEnabled: playOpts.pieceAnimation,
      autoQueen: playOpts.autoQueen,
    });
    const topBarSlot = el("div");
    const bottomBarSlot = el("div");
    const headerBadges = el("div", { class: "row" });
    const statusEl = el("div", { style: "font-weight: 600;" });
    const confirmMoveSlot = el("div");
    const alertSlot = el("div", { class: "stack-sm" });
    const modeControlsSlot = el("div", { class: "stack-sm" });
    const counterEl = el("span", { class: "small muted" });
    const movesSlot = el("div");
    const backLink = el("a", { class: "btn btn-sm btn-ghost", href: "#/", text: "Back to home" });

    const whiteClockEl = el("span", { class: "clock" });
    const blackClockEl = el("span", { class: "clock" });

    const replay = createReplayController({
      getPly: () => getActivePly(lastSnapshots),
      getMaxPly: () => Math.max(0, lastSnapshots.length - 1),
      onStep: (val, isAbsolute) => stepPly(val, isAbsolute),
    });

    const flipBtn = el("button", {
      type: "button",
      class: "btn btn-sm btn-ghost",
      text: "Flip",
      onClick: () => {
        flipped = !flipped;
        syncView();
      },
    });

    const optionsMenu = createGameOptionsMenu({
      mode: "play",
      profile,
      onChange: (next) => {
        playOpts = next;
        if (!playOpts.moveConfirmation && pendingConfirmMove) {
          pendingConfirmMove = null;
        }
        if (!playOpts.premoves) {
          board.cancelPremove();
        }
        syncView();
      },
    });

    const exportBar = buildExportBar(() => {
      const ply = getActivePly(lastSnapshots);
      return lastSnapshots[ply] || null;
    });

    const sidebar = el(
      "div",
      { class: "card stack-sm" },
      // 1. Consistent Header (badges + Flip + Play Options gear)
      el(
        "div",
        { class: "row-between" },
        headerBadges,
        el("div", { class: "row" }, flipBtn, optionsMenu.element),
      ),
      // 2. Status line
      statusEl,
      // 2b. Move confirmation bar (only when Move Confirmation is ON)
      confirmMoveSlot,
      // 3. Alerts / negotiations
      alertSlot,
      // 4. Mode-specific buttons (online: draw/abort/resign; board: undo/save result/resign; finished: review)
      modeControlsSlot,
      el("div", { class: "divider" }),
      // 5. Consistent Replay controls
      replay.element,
      el("div", { class: "row-between" }, counterEl),
      // 6. Consistent Clickable Move List
      movesSlot,
      el("div", { class: "divider" }),
      // 7. Consistent Export bar
      exportBar,
      // 8. Back link
      el("div", { class: "row", style: "margin-top: 0.25rem;" }, backLink),
    );

    const layout = el(
      "div",
      { class: "game-layout has-sidebar" },
      el("div", { class: "board-shell" }, topBarSlot, board.element, bottomBarSlot),
      sidebar,
    );

    clear(container);
    container.appendChild(el("div", { class: "stack" }, msgSlot, layout));

    shell = {
      board,
      topBarSlot,
      bottomBarSlot,
      headerBadges,
      statusEl,
      confirmMoveSlot,
      alertSlot,
      modeControlsSlot,
      replay,
      counterEl,
      movesSlot,
      backLink,
      whiteClockEl,
      blackClockEl,
    };
    return shell;
  }

  function makePlayerBar(playerId, color, isTurn, showClock, capturedInfo) {
    const right = showClock
      ? color === "w" ? shell.whiteClockEl : shell.blackClockEl
      : isTurn ? el("span", { class: "badge badge-cyan", text: "Turn" }) : null;

    const pieces = color === "w" ? capturedInfo?.byWhite : capturedInfo?.byBlack;
    const oppColor = color === "w" ? "b" : "w";
    const adv = capturedInfo
      ? (color === "w" ? (capturedInfo.advantage > 0 ? capturedInfo.advantage : 0) : (capturedInfo.advantage < 0 ? -capturedInfo.advantage : 0))
      : 0;

    return el(
      "div",
      { class: `player-bar${isTurn ? " turn" : ""}` },
      el(
        "div",
        { class: "player-bar-left" },
        el(
          "div",
          { class: "player-bar-name" },
          el("span", { class: `color-dot ${color}` }),
          el("a", {
            href: `#/player/${playerId}`,
            style: "color: var(--text);",
            text: nameOf(playerId),
          }),
        ),
        createCapturedStrip(pieces || [], oppColor, adv),
      ),
      right,
    );
  }

  function updateMovesList(snapshots, activePly) {
    const key = `${snapshots.length}:${activePly}:${snapshots[snapshots.length - 1]?.san || ""}`;
    if (key === lastMovesKey) return;
    lastMovesKey = key;

    clear(shell.movesSlot);
    if (snapshots.length <= 1) {
      shell.movesSlot.appendChild(el("div", { class: "small dim", text: "No moves yet." }));
      return;
    }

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
    shell.movesSlot.appendChild(list);
    if (activeBtn) {
      // Scroll strictly inside move list container (never scrolls the page!)
      scrollListToItem(list, activeBtn);
    }
  }

  function syncUnifiedBoardScreen(game) {
    const s = ensureShellMounted();
    const isParticipant = profile && (game.white_id === profile.id || game.black_id === profile.id);
    const isChallenger = profile?.id === game.challenger_id;
    const myColor = game.white_id === profile?.id ? "w" : game.black_id === profile?.id ? "b" : null;

    const snapshots = buildReplaySnapshots(game.pgn);
    lastSnapshots = snapshots;
    const maxPly = snapshots.length - 1;
    const activePly = getActivePly(snapshots);
    const activeSnap = snapshots[activePly];
    const viewingLatest = activePly === maxPly;

    const chess = loadChess(game.pgn, game.fen);
    const turn = chess.turn();
    const orientation = getOrientation(game);
    const hasClock = game.mode === "online" && game.time_initial_ms !== null && game.time_initial_ms !== undefined;

    // Can the user currently drag/tap a piece?
    let interactive = false;
    let allowedColor = null;
    if (game.status === "active" && isParticipant && viewingLatest && !busy) {
      if (game.mode === "online" && myColor === turn) {
        interactive = true;
        allowedColor = myColor;
      } else if (game.mode === "board" && isChallenger && boardEntryMode === "moves") {
        interactive = true;
        allowedColor = "both";
      }
    }

    // Update the ONE persistent Chessground instance in place (no blink, smooth animation!)
    const canPremoveNow = Boolean(
      playOpts.premoves &&
      game.status === "active" &&
      game.mode === "online" &&
      isParticipant &&
      viewingLatest &&
      myColor &&
      myColor !== turn &&
      !busy,
    );

    // Clear stale move confirmation if board state changed
    if (pendingConfirmMove && (game.status !== "active" || !viewingLatest || pendingConfirmMove.fromFen !== game.fen)) {
      pendingConfirmMove = null;
    }

    const displayFen = pendingConfirmMove ? pendingConfirmMove.nextFen : activeSnap.fen;
    const displayLastMove = pendingConfirmMove
      ? { from: pendingConfirmMove.from, to: pendingConfirmMove.to }
      : activeSnap.lastMove;

    s.board.update({
      fen: displayFen,
      orientation,
      interactive: interactive && !pendingConfirmMove,
      allowedColor,
      lastMove: displayLastMove,
      coordinates: playOpts.coordinates,
      showDests: playOpts.legalMoveDots,
      animationEnabled: playOpts.pieceAnimation,
      autoQueen: playOpts.autoQueen,
      allowPremoves: canPremoveNow,
      premoveColor: canPremoveNow ? myColor : null,
      onMove: (mv) => {
        if (playOpts.moveConfirmation && game.mode === "online") {
          pendingConfirmMove = { ...mv, fromFen: game.fen };
          syncView();
          return;
        }
        sendOptimisticMove(mv);
      },
    });

    // Move confirmation bar
    clear(s.confirmMoveSlot);
    if (pendingConfirmMove) {
      s.confirmMoveSlot.appendChild(
        el(
          "div",
          { class: "confirm-move-bar" },
          el("span", {
            class: "small",
            style: "font-weight: 700;",
            text: `Confirm ${pendingConfirmMove.move?.san || `${pendingConfirmMove.from}-${pendingConfirmMove.to}`}?`,
          }),
          el(
            "div",
            { class: "row" },
            el("button", {
              type: "button",
              class: "btn btn-sm btn-primary",
              text: "Confirm",
              onClick: () => {
                const mv = pendingConfirmMove;
                pendingConfirmMove = null;
                sendOptimisticMove(mv);
              },
            }),
            el("button", {
              type: "button",
              class: "btn btn-sm btn-ghost",
              text: "Cancel",
              onClick: () => {
                pendingConfirmMove = null;
                syncView();
              },
            }),
          ),
        ),
      );
    }

    // Execute queued premove strictly if legal now that our turn has arrived!
    if (interactive && game.mode === "online" && myColor === turn && !pendingConfirmMove) {
      const premove = s.board.consumePremoveIfLegal();
      if (premove) {
        if (premove.needsPromoChoice) {
          askPromotion(myColor).then((promo) => {
            if (!disposed && promo && currentGame && currentGame.fen === game.fen) {
              const c = loadChess(currentGame.pgn, currentGame.fen);
              const applied = c.move({ from: premove.from, to: premove.to, promotion: promo });
              if (applied) {
                sendOptimisticMove({
                  from: premove.from,
                  to: premove.to,
                  promotion: promo,
                  move: applied,
                  nextFen: c.fen(),
                });
              }
            }
          });
        } else {
          sendOptimisticMove(premove);
        }
      }
    }

    // Update player bars (including captured pieces & +N at the shown ply!)
    const topId = orientation === "w" ? game.black_id : game.white_id;
    const topColor = orientation === "w" ? "b" : "w";
    const bottomId = orientation === "w" ? game.white_id : game.black_id;
    const bottomColor = orientation === "w" ? "w" : "b";
    const capKey = `${activePly}:${activeSnap.captured?.byWhite.join("")}|${activeSnap.captured?.byBlack.join("")}|${activeSnap.captured?.advantage}`;
    const barKey = `${orientation}|${game.status}|${turn}|${hasClock}|${nameOf(topId)}|${nameOf(bottomId)}|${capKey}`;
    if (barKey !== lastBarKey) {
      lastBarKey = barKey;
      clear(s.topBarSlot);
      clear(s.bottomBarSlot);
      const liveTurn = game.status === "active";
      s.topBarSlot.appendChild(makePlayerBar(topId, topColor, liveTurn && turn === topColor, hasClock, activeSnap.captured));
      s.bottomBarSlot.appendChild(makePlayerBar(bottomId, bottomColor, liveTurn && turn === bottomColor, hasClock, activeSnap.captured));
    }

    // Header badges
    const tc = formatTimeControl(game.time_initial_ms, game.time_increment_ms);
    const headerKey = `${game.mode}|${game.status}|${tc}|${game.result || ""}|${Boolean(game.edited_by_admin)}`;
    if (headerKey !== lastHeaderKey) {
      lastHeaderKey = headerKey;
      clear(s.headerBadges);
      s.headerBadges.appendChild(el("span", { class: "badge badge-cyan", text: formatMode(game.mode) }));
      if (tc) s.headerBadges.appendChild(el("span", { class: "badge", text: tc }));
      if (game.status === "finished") {
        s.headerBadges.appendChild(el("span", { class: "result-pill", text: shortResult(game.result) }));
      }
      if (game.edited_by_admin) {
        s.headerBadges.appendChild(el("span", { class: "edited-tag", text: "edited by admin" }));
      }
    }

    // Status text
    let statusText = "";
    let statusHighlight = false;
    if (game.status === "finished") {
      const reason = formatEndReason(game.end_reason);
      const dateStr = formatDateTime(game.finished_at || game.created_at);
      statusText = [formatResultLabel(game.result), reason, dateStr].filter(Boolean).join(" · ");
      statusHighlight = true;
    } else if (game.status === "awaiting_confirmation") {
      statusText = `Awaiting confirmation: ${formatResultLabel(game.result)}`;
      statusHighlight = true;
    } else if (!viewingLatest) {
      statusText = `Viewing move ${activePly} of ${maxPly} — press End to return live.`;
    } else if (game.mode === "online") {
      if (myColor === turn) {
        statusHighlight = true;
        statusText = chess.inCheck()
          ? "Your turn — check!"
          : hasClock && !game.turn_started_at
            ? "Your turn — clock starts after White's first move."
            : "Your turn — drag or tap to move.";
      } else {
        statusText = chess.inCheck() ? "Check" : "";
      }
    } else {
      statusText = isChallenger
        ? `${turn === "w" ? "White" : "Black"} to move (recording on board)`
        : `${nameOf(game.challenger_id)} is recording this on-board game.`;
    }
    s.statusEl.textContent = statusText;
    s.statusEl.style.color = statusHighlight ? "var(--cyan-bright)" : "var(--text)";

    // Navigation buttons + counter
    s.replay.syncButtons(activePly, maxPly);
    s.counterEl.textContent = maxPly === 0 ? "Starting position" : `Move ${activePly} / ${maxPly}`;

    // Back link
    s.backLink.href = isParticipant ? "#/play" : "#/";
    s.backLink.textContent = isParticipant ? "Back to Play" : "Back to home";

    // Clickable move list
    updateMovesList(snapshots, activePly);

    // Alerts + Mode-specific controls (rebuild ONLY when relevant state changes)
    const refTime = Date.parse(game.last_move_at || game.created_at);
    const elapsedMs = getServerNowMs() - refTime;
    const isMyTurn = game.mode === "online" && myColor === turn;
    const canClaimTimeout = game.status === "active" && game.mode === "online" && !isMyTurn && elapsedMs >= ABORT_TIMEOUT_MS;
    const remainMin = !isMyTurn && !canClaimTimeout && Number.isFinite(refTime)
      ? Math.max(1, Math.ceil((ABORT_TIMEOUT_MS - elapsedMs) / 60000))
      : 0;

    const controlsKey = [
      game.status,
      game.mode,
      isParticipant,
      isChallenger,
      boardEntryMode,
      resultOnlyPick,
      maxPly > 0,
      game.draw_offer_by || "",
      game.abort_request_by || "",
      game.end_reason || "",
      canClaimTimeout,
      remainMin,
      game.result || "",
    ].join("|");

    if (controlsKey !== lastControlsKey) {
      lastControlsKey = controlsKey;
      clear(s.alertSlot);
      clear(s.modeControlsSlot);

      if (game.status === "finished") {
        const oppId = game.white_id === profile?.id ? game.black_id : game.white_id;
        const rematchBtn = (isParticipant && oppId && profile?.role === "player")
          ? el("button", {
            type: "button",
            class: "btn btn-sm",
            text: "Rematch",
            onClick: async () => {
              await runAction({
                action: "challenge",
                opponent_id: oppId,
                mode: game.mode,
                time_initial_ms: game.time_initial_ms,
                time_increment_ms: game.time_increment_ms,
              }, "Rematch challenge sent!");
            },
          })
          : null;
        if (maxPly > 0 || rematchBtn) {
          s.modeControlsSlot.appendChild(
            el("div", { class: "row" },
              maxPly > 0
                ? el("a", {
                  href: `#/game/${game.id}/review`,
                  class: "btn btn-sm btn-primary",
                  text: "Review game",
                })
                : null,
              rematchBtn,
            ),
          );
        }
      } else if (game.status === "awaiting_confirmation" && isParticipant) {
        if (isChallenger) {
          s.alertSlot.appendChild(
            alertBox(
              `Waiting for ${nameOf(game.white_id === profile.id ? game.black_id : game.white_id)} to confirm. This game becomes public after confirmation.`,
              "info",
            ),
          );
        } else {
          s.alertSlot.appendChild(
            alertBox(
              `${nameOf(game.challenger_id)} submitted this result. Confirm if it is correct, or reject so they can fix or discard it.`,
              "warn",
            ),
          );
          s.modeControlsSlot.appendChild(
            el(
              "div",
              { class: "row" },
              el("button", {
                type: "button",
                class: "btn btn-sm btn-primary",
                text: "Confirm result",
                onClick: () => runAction({ action: "confirm_result", game_id: game.id, accept: true }),
              }),
              el("button", {
                type: "button",
                class: "btn btn-sm btn-danger",
                text: "Reject",
                onClick: async () => {
                  const ok = await confirmDialog({
                    title: "Reject this result?",
                    message: "The game returns to your opponent so they can correct and resend, or discard it.",
                    confirmLabel: "Reject",
                    danger: true,
                  });
                  if (!ok) return;
                  runAction({ action: "confirm_result", game_id: game.id, accept: false });
                },
              }),
            ),
          );
        }
      } else if (game.status === "active" && game.mode === "online" && isParticipant) {
        if (game.draw_offer_by) {
          if (game.draw_offer_by === profile.id) {
            s.alertSlot.appendChild(alertBox("Draw offer sent. Waiting for opponent's reply.", "info"));
          } else {
            s.alertSlot.appendChild(
              el(
                "div",
                { class: "alert alert-warn stack-sm" },
                el("div", { text: `${nameOf(game.draw_offer_by)} offered a draw.` }),
                el(
                  "div",
                  { class: "row" },
                  el("button", {
                    type: "button",
                    class: "btn btn-sm btn-primary",
                    text: "Accept draw",
                    onClick: () => runAction({ action: "respond_draw", game_id: game.id, accept: true }),
                  }),
                  el("button", {
                    type: "button",
                    class: "btn btn-sm btn-ghost",
                    text: "Decline",
                    onClick: () => runAction({ action: "respond_draw", game_id: game.id, accept: false }),
                  }),
                ),
              ),
            );
          }
        }
        if (game.abort_request_by) {
          if (game.abort_request_by === profile.id) {
            s.alertSlot.appendChild(alertBox("Abort request sent. Waiting for opponent's reply.", "info"));
          } else {
            s.alertSlot.appendChild(
              el(
                "div",
                { class: "alert alert-warn stack-sm" },
                el("div", { text: `${nameOf(game.abort_request_by)} asked to abort this game.` }),
                el(
                  "div",
                  { class: "row" },
                  el("button", {
                    type: "button",
                    class: "btn btn-sm btn-danger",
                    text: "Accept abort",
                    onClick: () => runAction({ action: "respond_abort", game_id: game.id, accept: true }),
                  }),
                  el("button", {
                    type: "button",
                    class: "btn btn-sm btn-ghost",
                    text: "Keep playing",
                    onClick: () => runAction({ action: "respond_abort", game_id: game.id, accept: false }),
                  }),
                ),
              ),
            );
          }
        }

        s.modeControlsSlot.appendChild(
          el(
            "div",
            { class: "row" },
            el("button", {
              type: "button",
              class: "btn btn-sm",
              disabled: Boolean(game.draw_offer_by),
              text: "Offer draw",
              onClick: () => runAction({ action: "offer_draw", game_id: game.id }, "Draw offer sent."),
            }),
            el("button", {
              type: "button",
              class: "btn btn-sm btn-ghost",
              disabled: Boolean(game.abort_request_by),
              text: "Request abort",
              onClick: () => runAction({ action: "request_abort", game_id: game.id }, "Abort request sent."),
            }),
            el("button", {
              type: "button",
              class: "btn btn-sm btn-danger",
              text: "Resign",
              onClick: async () => {
                const ok = await confirmDialog({
                  title: "Resign this game?",
                  message: "Your opponent will win and this result will be counted.",
                  confirmLabel: "Resign",
                  danger: true,
                });
                if (!ok) return;
                runAction({ action: "resign", game_id: game.id });
              },
            }),
          ),
        );

        if (canClaimTimeout) {
          s.modeControlsSlot.appendChild(
            el("button", {
              type: "button",
              class: "btn btn-sm btn-danger",
              text: "Abort (opponent inactive 24h)",
              onClick: async () => {
                const ok = await confirmDialog({
                  title: "Abort inactive game?",
                  message: "No move has been made for over 24 hours. Aborted games do not count.",
                  confirmLabel: "Abort game",
                  danger: true,
                });
                if (!ok) return;
                runAction({ action: "claim_abort", game_id: game.id });
              },
            }),
          );
        } else if (remainMin > 0) {
          const hrs = Math.floor(remainMin / 60);
          const mins = remainMin % 60;
          s.modeControlsSlot.appendChild(
            el("p", {
              class: "small dim",
              style: "margin: 0;",
              text: `If opponent doesn't return, you can abort in ${hrs}h ${mins}m.`,
            }),
          );
        }
      } else if (game.status === "active" && game.mode === "board" && isChallenger) {
        if (game.end_reason === "rejected_by_opponent") {
          s.alertSlot.appendChild(
            alertBox(
              "Your opponent rejected the previous result. Please correct and resend, or discard this game.",
              "warn",
            ),
          );
        }

        const recordTab = el("button", {
          type: "button",
          class: boardEntryMode === "moves" ? "active" : "",
          text: "Record moves",
          onClick: () => {
            boardEntryMode = "moves";
            syncView();
          },
        });
        const resultTab = el("button", {
          type: "button",
          class: boardEntryMode === "result" ? "active" : "",
          text: "Save result",
          onClick: () => {
            boardEntryMode = "result";
            syncView();
          },
        });
        s.modeControlsSlot.appendChild(el("div", { class: "segmented" }, recordTab, resultTab));

        const discardBtn = el("button", {
          type: "button",
          class: "btn btn-sm btn-danger",
          text: "Discard",
          onClick: async () => {
            const ok = await confirmDialog({
              title: "Discard this on-board game?",
              message: "The game will be aborted and will not count in standings.",
              confirmLabel: "Discard",
              danger: true,
            });
            if (!ok) return;
            runAction({ action: "discard_game", game_id: game.id });
          },
        });

        if (boardEntryMode === "moves") {
          s.modeControlsSlot.appendChild(
            el(
              "div",
              { class: "row" },
              el("button", {
                type: "button",
                class: "btn btn-sm",
                disabled: maxPly === 0,
                text: "Undo",
                onClick: () => runAction({ action: "undo", game_id: game.id, expected_fen: game.fen }),
              }),
              el("button", {
                type: "button",
                class: "btn btn-sm",
                text: "Draw",
                onClick: async () => {
                  const ok = await confirmDialog({
                    title: "Submit draw?",
                    message: "Your opponent must confirm before this draw is public.",
                    confirmLabel: "Submit draw",
                  });
                  if (!ok) return;
                  runAction({ action: "submit_board_result", game_id: game.id, result: "1/2-1/2", result_only: false });
                },
              }),
              el("button", {
                type: "button",
                class: "btn btn-sm btn-danger",
                text: "White resigns",
                onClick: async () => {
                  const ok = await confirmDialog({
                    title: "White resigns?",
                    message: `${nameOf(game.black_id)} wins (0-1). Your opponent will confirm.`,
                    confirmLabel: "Send result",
                    danger: true,
                  });
                  if (!ok) return;
                  runAction({ action: "resign", game_id: game.id, side: "white" });
                },
              }),
              el("button", {
                type: "button",
                class: "btn btn-sm btn-danger",
                text: "Black resigns",
                onClick: async () => {
                  const ok = await confirmDialog({
                    title: "Black resigns?",
                    message: `${nameOf(game.white_id)} wins (1-0). Your opponent will confirm.`,
                    confirmLabel: "Send result",
                    danger: true,
                  });
                  if (!ok) return;
                  runAction({ action: "resign", game_id: game.id, side: "black" });
                },
              }),
              discardBtn,
            ),
          );
        } else {
          const opts = [
            { value: "1-0", label: `White wins (${nameOf(game.white_id)})` },
            { value: "0-1", label: `Black wins (${nameOf(game.black_id)})` },
            { value: "1/2-1/2", label: "Draw (½-½)" },
          ];
          s.modeControlsSlot.appendChild(
            el(
              "div",
              { class: "stack-sm" },
              el("p", {
                class: "small muted",
                style: "margin: 0;",
                text: "Save just the result (no moves). Your opponent must confirm.",
              }),
              ...opts.map((opt) =>
                el("button", {
                  type: "button",
                  class: resultOnlyPick === opt.value ? "btn btn-sm btn-primary" : "btn btn-sm",
                  text: opt.label,
                  onClick: () => {
                    resultOnlyPick = opt.value;
                    syncView();
                  },
                }),
              ),
              el(
                "div",
                { class: "row" },
                el("button", {
                  type: "button",
                  class: "btn btn-sm btn-primary",
                  text: "Send result",
                  onClick: () =>
                    runAction({
                      action: "submit_board_result",
                      game_id: game.id,
                      result: resultOnlyPick,
                      result_only: true,
                    }),
                }),
                discardBtn,
              ),
            ),
          );
        }
      }
    }

    if (hasClock) tickClocks();
  }

  function renderResultOnly(game) {
    disposeShell();
    nonBoardKind = "result_only";
    const isParticipant = profile && (game.white_id === profile.id || game.black_id === profile.id);
    const isChallenger = profile?.id === game.challenger_id;
    const tc = formatTimeControl(game.time_initial_ms, game.time_increment_ms);
    const reason = formatEndReason(game.end_reason);
    const dateStr = formatDateTime(game.finished_at || game.created_at);

    const extra = game.status === "awaiting_confirmation" && isParticipant
      ? isChallenger
        ? alertBox(`Waiting for ${nameOf(game.white_id === profile.id ? game.black_id : game.white_id)} to confirm this result.`, "info")
        : el(
          "div",
          { class: "row" },
          el("button", {
            type: "button",
            class: "btn btn-primary",
            text: "Confirm result",
            onClick: () => runAction({ action: "confirm_result", game_id: game.id, accept: true }),
          }),
          el("button", {
            type: "button",
            class: "btn btn-danger",
            text: "Reject",
            onClick: () => runAction({ action: "confirm_result", game_id: game.id, accept: false }),
          }),
        )
      : null;

    clear(container);
    container.appendChild(
      el(
        "div",
        { class: "stack" },
        msgSlot,
        el(
          "div",
          { class: "card stack" },
          el(
            "div",
            { class: "row-between" },
            el(
              "div",
              { class: "row" },
              el("span", { class: "badge badge-cyan", text: formatMode(game.mode) }),
              tc ? el("span", { class: "badge", text: tc }) : null,
              game.edited_by_admin ? el("span", { class: "edited-tag", text: "edited by admin" }) : null,
            ),
            el("span", { class: "result-pill", text: shortResult(game.result) }),
          ),
          el(
            "div",
            { class: "result-only-box stack-sm" },
            el("div", { class: "result-only-score", text: shortResult(game.result) }),
            el("div", { style: "font-weight: 600;", text: formatResultLabel(game.result) }),
            el(
              "div",
              { class: "small muted" },
              game.white_id
                ? el("a", { href: `#/player/${game.white_id}`, text: nameOf(game.white_id) })
                : el("span", { class: "muted", text: "Deleted player" }),
              " (White) vs ",
              game.black_id
                ? el("a", { href: `#/player/${game.black_id}`, text: nameOf(game.black_id) })
                : el("span", { class: "muted", text: "Deleted player" }),
              " (Black)",
            ),
            el("div", { class: "small dim", text: [reason || "Result only (no moves)", dateStr].filter(Boolean).join(" · ") }),
          ),
          extra,
          buildExportBar(() => null),
          el("div", { class: "row" }, el("a", { href: isParticipant ? "#/play" : "#/", class: "btn btn-ghost", text: isParticipant ? "Back to Play" : "Back to home" })),
        ),
      ),
    );
  }

  function renderInvited(game) {
    disposeShell();
    nonBoardKind = "invited";
    const isChallenger = profile?.id === game.challenger_id;
    const otherId = game.white_id === profile?.id ? game.black_id : game.white_id;
    const tc = formatTimeControl(game.time_initial_ms, game.time_increment_ms);
    const expired = isChallengeExpired(game);

    clear(container);
    container.appendChild(
      el(
        "div",
        { class: "stack" },
        msgSlot,
        el(
          "div",
          { class: "card stack" },
          el(
            "div",
            { class: "row-between" },
            el("h1", { text: "Challenge" }),
            el("span", { class: expired ? "badge badge-danger" : "badge", text: expired ? "Expired" : "Pending" }),
          ),
          expired
            ? alertBox("This challenge has expired (10 minute limit).", "warn")
            : el("p", {
              style: "margin: 0;",
              text: isChallenger
                ? `You challenged ${nameOf(otherId)} (${formatMode(game.mode)}${tc ? `, ${tc}` : game.mode === "online" ? ", no timer" : ""}).`
                : `${nameOf(game.challenger_id)} challenged you (${formatMode(game.mode)}${tc ? `, ${tc}` : game.mode === "online" ? ", no timer" : ""}).`,
            }),
          expired ? null : el("p", { class: "small dim", style: "margin: 0;", text: "Colors will be assigned randomly when accepted." }),
          expired
            ? el("div", { class: "row" }, el("a", { href: "#/play", class: "btn btn-ghost", text: "Back to Play" }))
            : isChallenger
              ? el(
                "div",
                { class: "row" },
                el("button", { type: "button", class: "btn btn-danger", text: "Cancel challenge", onClick: () => runAction({ action: "cancel", game_id: game.id }) }),
                el("a", { href: "#/play", class: "btn btn-ghost", text: "Back to Play" }),
              )
              : el(
                "div",
                { class: "row" },
                el("button", { type: "button", class: "btn btn-primary", text: "Accept", onClick: () => runAction({ action: "accept", game_id: game.id }) }),
                el("button", { type: "button", class: "btn btn-ghost", text: "Decline", onClick: () => runAction({ action: "decline", game_id: game.id }) }),
              ),
        ),
      ),
    );
  }

  function renderClosed(game) {
    disposeShell();
    nonBoardKind = "closed";
    const labelMap = {
      declined: "Challenge declined",
      cancelled: "Game cancelled",
      aborted: "Game aborted",
    };
    const reason = formatEndReason(game.end_reason);
    clear(container);
    container.appendChild(
      el(
        "div",
        { class: "stack" },
        msgSlot,
        el(
          "div",
          { class: "card stack-sm" },
          el("h1", { text: labelMap[game.status] || game.status }),
          reason ? el("p", { class: "muted", style: "margin: 0;", text: reason }) : null,
          el("p", { class: "small dim", style: "margin: 0;", text: "This game does not count in standings." }),
          el("div", { class: "row", style: "margin-top: 0.4rem;" },
            el("a", { href: profile ? "#/play" : "#/", class: "btn btn-ghost", text: profile ? "Back to Play" : "Back to home" }),
          ),
        ),
      ),
    );
  }

  function syncView() {
    if (disposed || !currentGame) return;
    const game = currentGame;
    const isParticipant = profile && (game.white_id === profile.id || game.black_id === profile.id);
    const hasMoves = Boolean(game.pgn && game.pgn.trim());

    if ((game.status === "finished" || (game.status === "awaiting_confirmation" && isParticipant)) && (!hasMoves || game.end_reason === "result_only")) {
      renderResultOnly(game);
      return;
    }

    if (game.status === "finished" || (isParticipant && (game.status === "active" || game.status === "awaiting_confirmation"))) {
      syncUnifiedBoardScreen(game);
      return;
    }

    if (game.status === "invited" && isParticipant) {
      renderInvited(game);
      return;
    }

    if (["declined", "cancelled", "aborted"].includes(game.status)) {
      renderClosed(game);
      return;
    }

    disposeShell();
    nonBoardKind = "error";
    clear(container);
    container.appendChild(
      el(
        "div",
        { class: "stack" },
        alertBox("This game is not available.", "error"),
        el("a", { href: "#/", class: "btn btn-ghost", text: "Back to home" }),
      ),
    );
  }

  async function loadAndSync(showSpinner = true) {
    if (showSpinner && !shell) {
      clear(container);
      container.appendChild(loadingState("Loading game..."));
    }
    try {
      const game = await fetchGameById(idNum);
      if (disposed) return;
      if (!game) {
        disposeShell();
        clear(container);
        container.appendChild(
          el(
            "div",
            { class: "stack" },
            alertBox("Game not found or not yet public.", "error"),
            el("a", { href: "#/", class: "btn btn-ghost", text: "Back to home" }),
          ),
        );
        return;
      }

      applyIncomingGame(game, { fromRealtime: false });
      const needNames = [game.white_id, game.black_id, game.challenger_id].some((pid) => pid && !profiles.has(pid));
      if (needNames || profiles.size === 0) {
        profiles = await fetchProfilesByIds([game.white_id, game.black_id, game.challenger_id]);
      }
      if (disposed) return;
      syncView();

      if (game.status === "active" && game.mode === "online" && game.time_initial_ms !== null && game.turn_started_at) {
        const c = computeDisplayedClocks(game);
        if (c && ((c.runningColor === "w" && c.whiteMs <= 0) || (c.runningColor === "b" && c.blackMs <= 0))) {
          triggerTimeoutCheck();
        }
      }
    } catch (err) {
      if (disposed) return;
      if (!shell) {
        clear(container);
        container.appendChild(
          el(
            "div",
            { class: "stack" },
            alertBox(err.message || "Could not load game.", "error"),
            el("a", { href: "#/", class: "btn btn-ghost", text: "Back to home" }),
          ),
        );
      } else {
        setMsg(err.message || "Could not refresh game.", "error");
      }
    }
  }

  function onKeyDown(e) {
    if (nonBoardKind !== null || !shell) return;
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
  loadAndSync(true);

  const sb = getSupabase();
  if (sb) {
    channel = sb
      .channel(`game-${idNum}`)
      .on(
        "postgres_changes",
        { event: "UPDATE", schema: "public", table: "games", filter: `id=eq.${idNum}` },
        async (payload) => {
          if (disposed || !payload?.new) return;
          const applied = applyIncomingGame(payload.new, { fromRealtime: true });
          if (!applied) return;
          const needNames = [currentGame.white_id, currentGame.black_id, currentGame.challenger_id].some(
            (pid) => pid && !profiles.has(pid),
          );
          if (needNames) {
            profiles = await fetchProfilesByIds([
              currentGame.white_id,
              currentGame.black_id,
              currentGame.challenger_id,
            ]);
          }
          syncView();
        },
      )
      .subscribe((status) => {
        if (status === "SUBSCRIBED") {
          if (hasConnectedOnce) loadAndSync(false);
          hasConnectedOnce = true;
        }
      });
  }

  clockTimer = window.setInterval(tickClocks, 100);
  abortRefreshTimer = window.setInterval(() => {
    if (!disposed && currentGame?.status === "active" && currentGame.mode === "online" && !busy && shell) {
      const chess = loadChess(currentGame.pgn, currentGame.fen);
      const turnPlayerId = chess.turn() === "w" ? currentGame.white_id : currentGame.black_id;
      if (profile && turnPlayerId !== profile.id) {
        syncView();
      }
    }
  }, 60 * 1000);

  const onVisible = () => {
    if (document.visibilityState === "visible") loadAndSync(false);
  };
  const onOnline = () => loadAndSync(false);
  document.addEventListener("visibilitychange", onVisible);
  window.addEventListener("online", onOnline);

  return () => {
    disposed = true;
    disposeShell();
    document.removeEventListener("keydown", onKeyDown);
    document.removeEventListener("visibilitychange", onVisible);
    window.removeEventListener("online", onOnline);
    if (clockTimer) window.clearInterval(clockTimer);
    if (abortRefreshTimer) window.clearInterval(abortRefreshTimer);
    if (channel && sb) sb.removeChannel(channel);
  };
}
