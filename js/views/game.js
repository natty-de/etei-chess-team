import { createBoard } from "../board.js";
import { buildReplaySnapshots, loadChess, pairMoves } from "../chess-engine.js";
import {
  alertBox,
  clear,
  confirmDialog,
  el,
  formatDateTime,
  formatEndReason,
  formatMode,
  formatResultLabel,
  loadingState,
  shortResult,
} from "../dom.js";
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
  let timer = null;
  let currentGame = null;
  let profiles = new Map();
  let busy = false;

  // Replay & UI state preserved across re-renders of the same game
  let replayPly = null;
  let flipped = false;
  let boardEntryMode = "moves"; // 'moves' or 'result' (on-board challenger only)
  let resultOnlyPick = "1-0";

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

  function setMsg(text, kind = "error") {
    clear(msgSlot);
    if (text) msgSlot.appendChild(alertBox(text, kind));
  }

  function nameOf(id) {
    return profiles.get(id)?.display_name || "Unknown";
  }

  async function runAction(payload, okText = null) {
    if (busy) return;
    busy = true;
    setMsg("");
    try {
      const data = await gameAction(payload);
      if (disposed) return;
      if (data?.game) {
        currentGame = data.game;
        replayPly = null;
        renderCurrent();
      }
      if (okText) setMsg(okText, "info");
    } catch (err) {
      if (disposed) return;
      if (err.status === 409) {
        await loadAndRender(false);
      }
      setMsg(err.message || "Action failed.", "error");
    } finally {
      busy = false;
      if (!disposed && currentGame) {
        renderCurrent();
      }
    }
  }

  function buildMovesPanel(snapshots, activePly, onSelectPly) {
    if (snapshots.length <= 1) {
      return el("div", { class: "small dim", text: "No moves yet." });
    }
    const pairs = pairMoves(snapshots);
    const list = el("div", { class: "moves-list" });
    for (const pair of pairs) {
      list.appendChild(el("span", { class: "move-num", text: `${pair.moveNumber}.` }));
      if (pair.white) {
        const wBtn = el("button", {
          type: "button",
          class: `move-btn${activePly === pair.white.ply ? " active" : ""}`,
          text: pair.white.san,
          onClick: onSelectPly ? () => onSelectPly(pair.white.ply) : undefined,
        });
        if (!onSelectPly) wBtn.disabled = true;
        list.appendChild(wBtn);
      } else {
        list.appendChild(el("span"));
      }
      if (pair.black) {
        const bBtn = el("button", {
          type: "button",
          class: `move-btn${activePly === pair.black.ply ? " active" : ""}`,
          text: pair.black.san,
          onClick: onSelectPly ? () => onSelectPly(pair.black.ply) : undefined,
        });
        if (!onSelectPly) bBtn.disabled = true;
        list.appendChild(bBtn);
      } else {
        list.appendChild(el("span"));
      }
    }
    return list;
  }

  function playerBar(playerId, color, isTurn) {
    return el(
      "div",
      { class: `player-bar${isTurn ? " turn" : ""}` },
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
      isTurn ? el("span", { class: "badge badge-cyan", text: "Turn" }) : null,
    );
  }

  function renderFinishedOrReplay(game, headerNode, extraSidebarNode = null) {
    const snapshots = buildReplaySnapshots(game.pgn);
    const hasMoves = snapshots.length > 1;
    const isResultOnly = game.end_reason === "result_only" || !hasMoves;

    if (isResultOnly) {
      const box = el(
        "div",
        { class: "card stack" },
        headerNode,
        el(
          "div",
          { class: "result-only-box stack-sm" },
          el("div", { class: "result-only-score", text: shortResult(game.result) }),
          el("div", { style: "font-weight: 600;", text: formatResultLabel(game.result) }),
          el(
            "div",
            { class: "small muted" },
            el("a", { href: `#/player/${game.white_id}`, text: nameOf(game.white_id) }),
            " (White) vs ",
            el("a", { href: `#/player/${game.black_id}`, text: nameOf(game.black_id) }),
            " (Black)",
          ),
          el("div", {
            class: "small dim",
            text: game.end_reason === "result_only"
              ? "Result-only game (no moves recorded)"
              : "No moves recorded",
          }),
        ),
        extraSidebarNode,
        el("div", { class: "row" }, el("a", { href: "#/", class: "btn btn-ghost", text: "Back to home" })),
      );
      clear(container);
      container.appendChild(el("div", { class: "stack" }, msgSlot, box));
      return;
    }

    if (replayPly === null || replayPly >= snapshots.length) {
      replayPly = snapshots.length - 1;
    }
    if (replayPly < 0) replayPly = 0;

    const board = createBoard();
    let activeFlip = flipped;

    const topBarSlot = el("div");
    const bottomBarSlot = el("div");
    const movesSlot = el("div");
    const counterEl = el("span", { class: "small muted" });

    const firstBtn = el("button", { type: "button", class: "btn btn-sm", text: "«", title: "First", "aria-label": "First position" });
    const prevBtn = el("button", { type: "button", class: "btn btn-sm", text: "‹", title: "Previous", "aria-label": "Previous move" });
    const nextBtn = el("button", { type: "button", class: "btn btn-sm", text: "›", title: "Next", "aria-label": "Next move" });
    const lastBtn = el("button", { type: "button", class: "btn btn-sm", text: "»", title: "Last", "aria-label": "Last position" });

    function updateReplay() {
      const snap = snapshots[replayPly];
      board.update({
        fen: snap.fen,
        orientation: activeFlip ? "b" : "w",
        interactive: false,
        lastMove: snap.lastMove,
      });

      clear(topBarSlot);
      clear(bottomBarSlot);
      if (activeFlip) {
        topBarSlot.appendChild(playerBar(game.white_id, "w", false));
        bottomBarSlot.appendChild(playerBar(game.black_id, "b", false));
      } else {
        topBarSlot.appendChild(playerBar(game.black_id, "b", false));
        bottomBarSlot.appendChild(playerBar(game.white_id, "w", false));
      }

      firstBtn.disabled = replayPly === 0;
      prevBtn.disabled = replayPly === 0;
      nextBtn.disabled = replayPly === snapshots.length - 1;
      lastBtn.disabled = replayPly === snapshots.length - 1;
      counterEl.textContent = `Move ${replayPly} / ${snapshots.length - 1}`;

      clear(movesSlot);
      movesSlot.appendChild(
        buildMovesPanel(snapshots, replayPly, (ply) => {
          replayPly = ply;
          updateReplay();
        }),
      );
    }

    firstBtn.addEventListener("click", () => {
      replayPly = 0;
      updateReplay();
    });
    prevBtn.addEventListener("click", () => {
      if (replayPly > 0) replayPly--;
      updateReplay();
    });
    nextBtn.addEventListener("click", () => {
      if (replayPly < snapshots.length - 1) replayPly++;
      updateReplay();
    });
    lastBtn.addEventListener("click", () => {
      replayPly = snapshots.length - 1;
      updateReplay();
    });

    const flipBtn = el("button", {
      type: "button",
      class: "btn btn-sm btn-ghost",
      text: "Flip board",
      onClick: () => {
        activeFlip = !activeFlip;
        flipped = activeFlip;
        updateReplay();
      },
    });

    const layout = el(
      "div",
      { class: "game-layout has-sidebar" },
      el(
        "div",
        { class: "board-shell" },
        topBarSlot,
        board.element,
        bottomBarSlot,
      ),
      el(
        "div",
        { class: "card stack-sm" },
        headerNode,
        el("div", { class: "replay-controls" }, firstBtn, prevBtn, nextBtn, lastBtn),
        el("div", { class: "row-between" }, counterEl, flipBtn),
        movesSlot,
        extraSidebarNode,
        el("div", { class: "row", style: "margin-top: 0.25rem;" },
          el("a", { href: "#/", class: "btn btn-sm btn-ghost", text: "Back to home" }),
        ),
      ),
    );

    clear(container);
    container.appendChild(el("div", { class: "stack" }, msgSlot, layout));
    updateReplay();
  }

  function renderOnlineActive(game) {
    const myColor = game.white_id === profile?.id ? "w" : game.black_id === profile?.id ? "b" : null;
    const chess = loadChess(game.pgn, game.fen);
    const turn = chess.turn();
    const isMyTurn = myColor !== null && turn === myColor;
    const snapshots = buildReplaySnapshots(game.pgn);
    const lastSnap = snapshots[snapshots.length - 1];

    const orientation = flipped
      ? myColor === "b" ? "w" : "b"
      : myColor === "b" ? "b" : "w";

    const board = createBoard();
    board.update({
      fen: game.fen,
      orientation,
      interactive: isMyTurn && !busy,
      allowedColor: myColor,
      lastMove: lastSnap?.lastMove || null,
      onMove: ({ from, to, promotion }) => {
        runAction({
          action: "move",
          game_id: game.id,
          from,
          to,
          promotion,
          expected_fen: game.fen,
        });
      },
    });

    const topId = orientation === "w" ? game.black_id : game.white_id;
    const topColor = orientation === "w" ? "b" : "w";
    const bottomId = orientation === "w" ? game.white_id : game.black_id;
    const bottomColor = orientation === "w" ? "w" : "b";

    // Draw / abort negotiation banners
    const negotiationNodes = [];
    if (game.draw_offer_by) {
      if (game.draw_offer_by === profile.id) {
        negotiationNodes.push(alertBox("Draw offer sent. Waiting for opponent's reply.", "info"));
      } else {
        negotiationNodes.push(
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
        negotiationNodes.push(alertBox("Abort request sent. Waiting for opponent's reply.", "info"));
      } else {
        negotiationNodes.push(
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

    // 24h timeout abort eligibility
    const refTime = Date.parse(game.last_move_at || game.created_at);
    const elapsedMs = Date.now() - refTime;
    const canClaimTimeout = !isMyTurn && elapsedMs >= ABORT_TIMEOUT_MS;

    let timeoutHint = null;
    if (!isMyTurn && !canClaimTimeout && Number.isFinite(refTime)) {
      const remainingMs = ABORT_TIMEOUT_MS - elapsedMs;
      const hrs = Math.floor(remainingMs / (60 * 60 * 1000));
      const mins = Math.max(1, Math.ceil((remainingMs % (60 * 60 * 1000)) / (60 * 1000)));
      timeoutHint = el("p", {
        class: "small dim",
        style: "margin: 0;",
        text: `If opponent doesn't return, you can abort in ${hrs}h ${mins}m.`,
      });
    }

    const actionButtons = el(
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
    );

    const claimTimeoutBtn = canClaimTimeout
      ? el("button", {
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
      })
      : null;

    const statusLine = isMyTurn
      ? chess.inCheck()
        ? "Your turn — you are in check!"
        : "Your turn — tap a piece to move."
      : chess.inCheck()
        ? "Opponent's turn (in check)."
        : "Waiting for opponent's move...";

    const layout = el(
      "div",
      { class: "game-layout has-sidebar" },
      el(
        "div",
        { class: "board-shell" },
        playerBar(topId, topColor, turn === topColor),
        board.element,
        playerBar(bottomId, bottomColor, turn === bottomColor),
      ),
      el(
        "div",
        { class: "card stack-sm" },
        el(
          "div",
          { class: "row-between" },
          el("span", { class: "badge badge-cyan", text: "Online game" }),
          el("button", {
            type: "button",
            class: "btn btn-sm btn-ghost",
            text: "Flip board",
            onClick: () => {
              flipped = !flipped;
              renderCurrent();
            },
          }),
        ),
        el("div", {
          style: isMyTurn ? "font-weight: 700; color: var(--cyan-bright);" : "font-weight: 600;",
          text: statusLine,
        }),
        ...negotiationNodes,
        actionButtons,
        claimTimeoutBtn,
        timeoutHint,
        el("div", { class: "divider" }),
        el("h3", { text: "Moves" }),
        buildMovesPanel(snapshots, snapshots.length - 1, null),
        el("div", { class: "row", style: "margin-top: 0.25rem;" },
          el("a", { href: "#/play", class: "btn btn-sm btn-ghost", text: "Back to Play" }),
        ),
      ),
    );

    clear(container);
    container.appendChild(el("div", { class: "stack" }, msgSlot, layout));
  }

  function renderBoardActive(game) {
    const isChallenger = profile?.id === game.challenger_id;
    const chess = loadChess(game.pgn, game.fen);
    const turn = chess.turn();
    const snapshots = buildReplaySnapshots(game.pgn);
    const lastSnap = snapshots[snapshots.length - 1];
    const hasMoves = snapshots.length > 1;

    if (!isChallenger) {
      // Opponent just sees live read-only board while challenger records
      const header = el(
        "div",
        { class: "stack-sm" },
        el("span", { class: "badge badge-cyan", text: "On-board game" }),
        el("p", {
          class: "muted small",
          style: "margin: 0;",
          text: `${nameOf(game.challenger_id)} is recording this game on their phone. Once finished, you will confirm the result here.`,
        }),
      );
      const board = createBoard();
      board.update({
        fen: game.fen,
        orientation: flipped ? "b" : "w",
        interactive: false,
        lastMove: lastSnap?.lastMove || null,
      });

      clear(container);
      container.appendChild(
        el(
          "div",
          { class: "stack" },
          msgSlot,
          el(
            "div",
            { class: "game-layout has-sidebar" },
            el(
              "div",
              { class: "board-shell" },
              playerBar(flipped ? game.white_id : game.black_id, flipped ? "w" : "b", turn === (flipped ? "w" : "b")),
              board.element,
              playerBar(flipped ? game.black_id : game.white_id, flipped ? "b" : "w", turn === (flipped ? "b" : "w")),
            ),
            el(
              "div",
              { class: "card stack-sm" },
              header,
              buildMovesPanel(snapshots, snapshots.length - 1, null),
              el("a", { href: "#/play", class: "btn btn-sm btn-ghost", text: "Back to Play" }),
            ),
          ),
        ),
      );
      return;
    }

    // Challenger view
    const rejectedBanner =
      game.end_reason === "rejected_by_opponent"
        ? alertBox(
          "Your opponent rejected the previous result. Please correct and resend, or discard this game.",
          "warn",
        )
        : null;

    const recordTab = el("button", {
      type: "button",
      class: boardEntryMode === "moves" ? "active" : "",
      text: "Record moves",
      onClick: () => {
        boardEntryMode = "moves";
        renderCurrent();
      },
    });
    const resultTab = el("button", {
      type: "button",
      class: boardEntryMode === "result" ? "active" : "",
      text: "Just save the result",
      onClick: () => {
        boardEntryMode = "result";
        renderCurrent();
      },
    });

    const discardBtn = el("button", {
      type: "button",
      class: "btn btn-sm btn-danger",
      text: "Discard game",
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

    if (boardEntryMode === "result") {
      const options = [
        { value: "1-0", label: `White wins (${nameOf(game.white_id)})` },
        { value: "0-1", label: `Black wins (${nameOf(game.black_id)})` },
        { value: "1/2-1/2", label: "Draw (½-½)" },
      ];

      const submitBtn = el("button", {
        type: "button",
        class: "btn btn-primary btn-block",
        text: "Send result for confirmation",
        onClick: () =>
          runAction({
            action: "submit_board_result",
            game_id: game.id,
            result: resultOnlyPick,
            result_only: true,
          }),
      });

      const card = el(
        "div",
        { class: "card stack" },
        el("div", { class: "row-between" }, el("h1", { text: "On-board game" }), el("span", { class: "badge badge-cyan", text: "Recording" })),
        rejectedBanner,
        el("div", { class: "segmented" }, recordTab, resultTab),
        el("p", {
          class: "small muted",
          style: "margin: 0;",
          text: "Choose the result (no moves will be saved). Your opponent must confirm before it becomes public.",
        }),
        el(
          "div",
          { class: "stack-sm" },
          ...options.map((opt) =>
            el(
              "button",
              {
                type: "button",
                class: resultOnlyPick === opt.value ? "btn btn-primary" : "btn",
                text: opt.label,
                onClick: () => {
                  resultOnlyPick = opt.value;
                  renderCurrent();
                },
              },
            ),
          ),
        ),
        submitBtn,
        el("div", { class: "row-between" },
          el("a", { href: "#/play", class: "btn btn-sm btn-ghost", text: "Back to Play" }),
          discardBtn,
        ),
      );

      clear(container);
      container.appendChild(el("div", { class: "stack" }, msgSlot, card));
      return;
    }

    // Record moves mode
    const orientation = flipped ? "b" : "w";
    const board = createBoard();
    board.update({
      fen: game.fen,
      orientation,
      interactive: !busy,
      allowedColor: "both",
      lastMove: lastSnap?.lastMove || null,
      onMove: ({ from, to, promotion }) => {
        runAction({
          action: "move",
          game_id: game.id,
          from,
          to,
          promotion,
          expected_fen: game.fen,
        });
      },
    });

    const layout = el(
      "div",
      { class: "game-layout has-sidebar" },
      el(
        "div",
        { class: "board-shell" },
        playerBar(orientation === "w" ? game.black_id : game.white_id, orientation === "w" ? "b" : "w", turn === (orientation === "w" ? "b" : "w")),
        board.element,
        playerBar(orientation === "w" ? game.white_id : game.black_id, orientation === "w" ? "w" : "b", turn === (orientation === "w" ? "w" : "b")),
      ),
      el(
        "div",
        { class: "card stack-sm" },
        el(
          "div",
          { class: "row-between" },
          el("span", { class: "badge badge-cyan", text: "On-board recorder" }),
          el("button", {
            type: "button",
            class: "btn btn-sm btn-ghost",
            text: "Flip board",
            onClick: () => {
              flipped = !flipped;
              renderCurrent();
            },
          }),
        ),
        rejectedBanner,
        el("div", { class: "segmented" }, recordTab, resultTab),
        el("div", {
          style: "font-weight: 600;",
          text: `${turn === "w" ? "White" : "Black"} to move`,
        }),
        el(
          "div",
          { class: "row" },
          el("button", {
            type: "button",
            class: "btn btn-sm",
            disabled: !hasMoves,
            text: "Undo",
            onClick: () =>
              runAction({
                action: "undo",
                game_id: game.id,
                expected_fen: game.fen,
              }),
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
        ),
        el("div", { class: "divider" }),
        el("h3", { text: "Moves" }),
        buildMovesPanel(snapshots, snapshots.length - 1, null),
        el("div", { class: "row-between", style: "margin-top: 0.25rem;" },
          el("a", { href: "#/play", class: "btn btn-sm btn-ghost", text: "Back to Play" }),
          discardBtn,
        ),
      ),
    );

    clear(container);
    container.appendChild(el("div", { class: "stack" }, msgSlot, layout));
  }

  function renderAwaitingConfirmation(game) {
    const isChallenger = profile?.id === game.challenger_id;
    const reason = formatEndReason(game.end_reason);
    const header = el(
      "div",
      { class: "stack-sm" },
      el("span", { class: "badge badge-cyan", text: "Awaiting confirmation" }),
      el("h2", { text: formatResultLabel(game.result) }),
      reason ? el("div", { class: "small muted", text: reason }) : null,
    );

    const extra = isChallenger
      ? alertBox(
        `Waiting for ${nameOf(game.white_id === profile.id ? game.black_id : game.white_id)} to confirm this result. It will become public only after confirmation.`,
        "info",
      )
      : el(
        "div",
        { class: "stack-sm" },
        el("p", {
          class: "small muted",
          style: "margin: 0;",
          text: `${nameOf(game.challenger_id)} submitted this result. Confirm if it is correct, or reject so they can fix or discard it.`,
        }),
        el(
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
            onClick: async () => {
              const ok = await confirmDialog({
                title: "Reject this result?",
                message: "The game will return to your opponent so they can correct and resend, or discard it.",
                confirmLabel: "Reject",
                danger: true,
              });
              if (!ok) return;
              runAction({ action: "confirm_result", game_id: game.id, accept: false });
            },
          }),
        ),
      );

    renderFinishedOrReplay(game, header, extra);
  }

  function renderInvited(game) {
    const isChallenger = profile?.id === game.challenger_id;
    const otherId = game.white_id === profile?.id ? game.black_id : game.white_id;

    const card = el(
      "div",
      { class: "card stack" },
      el("div", { class: "row-between" }, el("h1", { text: "Challenge" }), el("span", { class: "badge", text: "Pending" })),
      el("p", {
        style: "margin: 0;",
        text: isChallenger
          ? `You challenged ${nameOf(otherId)} (${formatMode(game.mode)}).`
          : `${nameOf(game.challenger_id)} challenged you (${formatMode(game.mode)}).`,
      }),
      el("p", {
        class: "small dim",
        style: "margin: 0;",
        text: "Colors will be assigned randomly when accepted.",
      }),
      isChallenger
        ? el(
          "div",
          { class: "row" },
          el("button", {
            type: "button",
            class: "btn btn-danger",
            text: "Cancel challenge",
            onClick: () => runAction({ action: "cancel", game_id: game.id }),
          }),
          el("a", { href: "#/play", class: "btn btn-ghost", text: "Back to Play" }),
        )
        : el(
          "div",
          { class: "row" },
          el("button", {
            type: "button",
            class: "btn btn-primary",
            text: "Accept",
            onClick: () => runAction({ action: "accept", game_id: game.id }),
          }),
          el("button", {
            type: "button",
            class: "btn btn-ghost",
            text: "Decline",
            onClick: () => runAction({ action: "decline", game_id: game.id }),
          }),
        ),
    );

    clear(container);
    container.appendChild(el("div", { class: "stack" }, msgSlot, card));
  }

  function renderClosed(game) {
    const labelMap = {
      declined: "Challenge declined",
      cancelled: "Game cancelled",
      aborted: "Game aborted",
    };
    const reason = formatEndReason(game.end_reason);
    const card = el(
      "div",
      { class: "card stack-sm" },
      el("h1", { text: labelMap[game.status] || game.status }),
      reason ? el("p", { class: "muted", style: "margin: 0;", text: reason }) : null,
      el("p", {
        class: "small dim",
        style: "margin: 0;",
        text: "This game does not count in standings.",
      }),
      el("div", { class: "row", style: "margin-top: 0.4rem;" },
        el("a", { href: profile ? "#/play" : "#/", class: "btn btn-ghost", text: profile ? "Back to Play" : "Back to home" }),
      ),
    );

    clear(container);
    container.appendChild(el("div", { class: "stack" }, msgSlot, card));
  }

  function renderCurrent() {
    if (disposed || !currentGame) return;
    const game = currentGame;
    const isParticipant = profile && (game.white_id === profile.id || game.black_id === profile.id);

    if (game.status === "finished") {
      const reason = formatEndReason(game.end_reason);
      const dateStr = formatDateTime(game.finished_at || game.created_at);
      const header = el(
        "div",
        { class: "stack-sm" },
        el(
          "div",
          { class: "row-between" },
          el("span", { class: "badge badge-cyan", text: formatMode(game.mode) }),
          el("span", { class: "result-pill", text: shortResult(game.result) }),
        ),
        el("div", { style: "font-weight: 700;", text: formatResultLabel(game.result) }),
        el("div", {
          class: "small dim",
          text: [reason, dateStr].filter(Boolean).join(" · "),
        }),
      );
      renderFinishedOrReplay(game, header);
      return;
    }

    if (game.status === "invited" && isParticipant) {
      renderInvited(game);
      return;
    }

    if (game.status === "active" && isParticipant) {
      if (game.mode === "online") renderOnlineActive(game);
      else renderBoardActive(game);
      return;
    }

    if (game.status === "awaiting_confirmation" && isParticipant) {
      renderAwaitingConfirmation(game);
      return;
    }

    if (["declined", "cancelled", "aborted"].includes(game.status)) {
      renderClosed(game);
      return;
    }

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

  async function loadAndRender(showSpinner = true) {
    if (showSpinner) {
      clear(container);
      container.appendChild(loadingState("Loading game..."));
    }
    try {
      const game = await fetchGameById(idNum);
      if (disposed) return;
      if (!game) {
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

      currentGame = game;
      profiles = await fetchProfilesByIds([game.white_id, game.black_id, game.challenger_id]);
      if (disposed) return;
      renderCurrent();
    } catch (err) {
      if (disposed) return;
      clear(container);
      container.appendChild(
        el(
          "div",
          { class: "stack" },
          alertBox(err.message || "Could not load game.", "error"),
          el("a", { href: "#/", class: "btn btn-ghost", text: "Back to home" }),
        ),
      );
    }
  }

  loadAndRender(true);

  const sb = getSupabase();
  if (sb) {
    channel = sb
      .channel(`game-${idNum}`)
      .on(
        "postgres_changes",
        { event: "UPDATE", schema: "public", table: "games", filter: `id=eq.${idNum}` },
        async (payload) => {
          if (disposed || !payload?.new) return;
          currentGame = payload.new;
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
          renderCurrent();
        },
      )
      .subscribe();
  }

  // Periodically refresh timeout countdown on active online games (only when waiting for opponent)
  timer = window.setInterval(() => {
    if (!disposed && currentGame?.status === "active" && currentGame.mode === "online" && !busy) {
      const chess = loadChess(currentGame.pgn, currentGame.fen);
      const turnPlayerId = chess.turn() === "w" ? currentGame.white_id : currentGame.black_id;
      if (profile && turnPlayerId !== profile.id) {
        renderCurrent();
      }
    }
  }, 60 * 1000);

  const onVisible = () => {
    if (document.visibilityState === "visible") {
      loadAndRender(false);
    }
  };
  document.addEventListener("visibilitychange", onVisible);

  return () => {
    disposed = true;
    document.removeEventListener("visibilitychange", onVisible);
    if (timer) window.clearInterval(timer);
    if (channel && sb) {
      sb.removeChannel(channel);
    }
  };
}
