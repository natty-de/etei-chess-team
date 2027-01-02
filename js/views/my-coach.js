import { buildReplaySnapshots, Chess } from "../chess-engine.js";
import { fetchChessComGames } from "../chesscom.js";
import { checkEngineLock, renderEngineLockedView } from "../components.js";
import { alertBox, clear, confirmDialog, el, emptyState, loadingState, showModal, closeModal } from "../dom.js";
import {
  classifyMove,
  createStockfish,
  formatScore,
  scoreToWinChance,
  verifySacrificeByPv,
  winLossToAccuracy,
} from "../engine.js";
import {
  coachAction,
  deleteCoachConversation,
  fetchAnalysisProfile,
  fetchAnalyzedGames,
  fetchCoachMessages,
  fetchMyGames,
  listCoachConversations,
  renameCoachConversation,
  saveAnalysisProfile,
  saveAnalyzedGame,
} from "../supabase.js";
import { stripMarkdown } from "../chess-explain.js";

const SCAN_DEPTH = 8; // Fast Web Worker scan for batch 30-game weakness profiling

function parseClockSeconds(pgn) {
  // Extracts [%clk H:MM:SS] values in order of plies
  const out = [];
  const re = /\[%clk\s+(\d+):(\d+):(\d+(?:\.\d+)?)\]/g;
  let m;
  while ((m = re.exec(String(pgn || ""))) !== null) {
    out.push(Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]));
  }
  return out;
}

function getGamePhase(fen) {
  const board = fen.split(" ")[0];
  let nonKingPieces = 0;
  for (const ch of board) {
    if ("qrbnQRBN".includes(ch)) nonKingPieces++;
  }
  if (nonKingPieces >= 12) return "opening";
  if (nonKingPieces >= 6) return "middlegame";
  return "endgame";
}

function computeAggregateWeaknesses(analyzedRows) {
  const total = analyzedRows.length;
  const byColor = {
    w: { games: 0, wins: 0, draws: 0, losses: 0 },
    b: { games: 0, wins: 0, draws: 0, losses: 0 },
  };
  const openings = new Map(); // name -> { games, wins, draws, losses }
  const phaseAcc = { opening: [], middlegame: [], endgame: [] };
  let hungPieces = 0;
  let hungExamples = [];
  let missedTactics = 0;
  let missedExamples = [];
  let endgameGames = 0;
  let endgameWins = 0;
  let endgameLosses = 0;
  let timeTroubleGames = 0;
  let timeTroubleBlunders = 0;
  let timeExamples = [];
  let totalPlayerMoves = 0;

  for (const row of analyzedRows) {
    const col = row.player_color === "b" ? "b" : "w";
    byColor[col].games++;
    if (row.result === "win") byColor[col].wins++;
    else if (row.result === "loss") byColor[col].losses++;
    else byColor[col].draws++;

    if (row.opening_name) {
      const entry = openings.get(row.opening_name) || { name: row.opening_name, games: 0, wins: 0, draws: 0, losses: 0 };
      entry.games++;
      if (row.result === "win") entry.wins++;
      else if (row.result === "loss") entry.losses++;
      else entry.draws++;
      openings.set(row.opening_name, entry);
    }

    const st = row.stats_json || {};
    totalPlayerMoves += Number(st.playerMoves || 0);
    hungPieces += Number(st.hungPieces || 0);
    missedTactics += Number(st.missedTactics || 0);
    for (const ex of st.hungExamples || []) {
      if (hungExamples.length < 3) hungExamples.push(ex);
    }
    for (const ex of st.missedExamples || []) {
      if (missedExamples.length < 3) missedExamples.push(ex);
    }
    for (const ph of ["opening", "middlegame", "endgame"]) {
      if (Array.isArray(st.phaseAcc?.[ph])) phaseAcc[ph].push(...st.phaseAcc[ph]);
    }
    if (st.reachedEndgame) {
      endgameGames++;
      if (row.result === "win") endgameWins++;
      if (row.result === "loss") endgameLosses++;
    }
    if (row.has_clocks) {
      timeTroubleGames++;
      timeTroubleBlunders += Number(st.timeTroubleBlunders || 0);
      for (const ex of st.timeExamples || []) {
        if (timeExamples.length < 3) timeExamples.push(ex);
      }
    }
  }

  const avg = (arr) => (arr.length ? Math.round((arr.reduce((a, b) => a + b, 0) / arr.length) * 10) / 10 : null);

  return {
    total,
    totalPlayerMoves,
    hungPieces,
    hungExamples,
    missedTactics,
    missedExamples,
    byColor,
    openings: [...openings.values()].filter((o) => o.games >= 2).sort((a, b) => b.games - a.games).slice(0, 6),
    phaseAvg: {
      opening: avg(phaseAcc.opening),
      middlegame: avg(phaseAcc.middlegame),
      endgame: avg(phaseAcc.endgame),
      counts: {
        opening: phaseAcc.opening.length,
        middlegame: phaseAcc.middlegame.length,
        endgame: phaseAcc.endgame.length,
      },
    },
    endgames: { games: endgameGames, wins: endgameWins, losses: endgameLosses },
    timeTrouble: { gamesWithClocks: timeTroubleGames, blunders: timeTroubleBlunders, examples: timeExamples },
  };
}

export function renderMyCoach(container, { profile }) {
  clear(container);

  if (!profile || !profile.active) {
    window.location.hash = "#/login";
    return () => {};
  }

  let disposed = false;
  let activeTab = "weaknesses"; // 'weaknesses' | 'chats'
  let engine = null;
  let paused = false;
  let running = false;
  let fetchedQueue = [];
  let analyzedRows = [];
  let chesscomOffset = 0;
  let chesscomUsername = "";

  const root = el("div", { class: "stack" });
  root.appendChild(el("h1", { text: "My Coach" }));
  const tabsSlot = el("div", { class: "segmented" });
  const bodySlot = el("div", { class: "stack" });
  root.appendChild(tabsSlot);
  root.appendChild(bodySlot);
  container.appendChild(root);

  function cleanup() {
    disposed = true;
    paused = true;
    if (engine) {
      engine.dispose();
      engine = null;
    }
  }

  function renderTabs() {
    clear(tabsSlot);
    for (const [k, label] of [
      ["weaknesses", "Weaknesses & Games"],
      ["chats", "Saved Coach Chats"],
    ]) {
      tabsSlot.appendChild(
        el("button", {
          type: "button",
          class: activeTab === k ? "active" : "",
          text: label,
          onClick: () => {
            activeTab = k;
            renderTabs();
            if (k === "weaknesses") renderWeaknessesTab();
            else renderSavedChatsTab();
          },
        }),
      );
    }
  }

  async function analyzeSingleGame(gameItem, onProgress) {
    const snaps = buildReplaySnapshots(gameItem.pgn);
    if (snaps.length < 3) return null;
    const clocks = gameItem.has_clocks ? parseClockSeconds(gameItem.pgn) : [];
    const playerIsWhite = gameItem.player_color === "w";
    if (!engine) engine = createStockfish();

    let prevRes = null;
    let prevOppLoss = 0;
    let playerMoves = 0;
    let hungPieces = 0;
    let missedTactics = 0;
    let timeTroubleBlunders = 0;
    const hungExamples = [];
    const missedExamples = [];
    const timeExamples = [];
    const phaseAcc = { opening: [], middlegame: [], endgame: [] };
    let reachedEndgame = false;

    for (let i = 0; i < snaps.length; i++) {
      if (disposed || paused) return null;
      if (onProgress) onProgress(i + 1, snaps.length);
      await new Promise((r) => window.setTimeout(r, 0));
      if (disposed || paused) return null;

      const res = await engine.analyze(snaps[i].fen, { depth: SCAN_DEPTH, multiPv: 2, clearState: true });
      if (!res?.completed) break;

      if (i > 0 && prevRes) {
        const movedByWhite = i % 2 === 1;
        const bw = movedByWhite ? scoreToWinChance(prevRes.score) : 100 - scoreToWinChance(prevRes.score);
        const aw = movedByWhite ? scoreToWinChance(res.score) : 100 - scoreToWinChance(res.score);
        const sbw = prevRes.secondScore ? (movedByWhite ? scoreToWinChance(prevRes.secondScore) : 100 - scoreToWinChance(prevRes.secondScore)) : null;
        const loss = Math.max(0, bw - aw);
        const isBest = Boolean(prevRes.bestMove && prevRes.bestMove.startsWith(snaps[i].lastMove.from + snaps[i].lastMove.to));
        const isSac = verifySacrificeByPv(snaps[i - 1].fen, snaps[i].lastMove.from, snaps[i].lastMove.to, res.pv);
        const label = classifyMove({
          beforeWin: bw,
          afterWin: aw,
          secondBestWin: sbw,
          isBestMove: isBest,
          isBook: false,
          isSacrifice: isSac,
          prevOpponentLoss: prevOppLoss,
          legalMovesCount: new Chess(snaps[i - 1].fen).moves().length,
        });
        const phase = getGamePhase(snaps[i - 1].fen);
        if (phase === "endgame") reachedEndgame = true;

        if (movedByWhite === playerIsWhite) {
          playerMoves++;
          phaseAcc[phase].push(winLossToAccuracy(loss));
          if (label === "Blunder" && loss >= 18) {
            if (isSac) {
              hungPieces++;
              if (hungExamples.length < 2) hungExamples.push({ fen: snaps[i].fen, san: snaps[i].san, evalAfter: formatScore(res.score) });
            }
            const clkIdx = i - 1;
            if (clocks[clkIdx] !== undefined && clocks[clkIdx] < 60) {
              timeTroubleBlunders++;
              if (timeExamples.length < 2) timeExamples.push({ fen: snaps[i].fen, san: snaps[i].san, clockSec: Math.round(clocks[clkIdx]) });
            }
          }
          if (label === "Miss") {
            missedTactics++;
            if (missedExamples.length < 2) missedExamples.push({ fen: snaps[i - 1].fen, san: snaps[i].san, best: prevRes.bestMove });
          }
        }
        prevOppLoss = loss;
      }
      prevRes = res;
    }

    return {
      playerMoves,
      hungPieces,
      missedTactics,
      timeTroubleBlunders,
      hungExamples,
      missedExamples,
      timeExamples,
      phaseAcc,
      reachedEndgame,
    };
  }

  function renderWeaknessCard(title, bodyText, examples = [], askStats = null) {
    const card = el(
      "div",
      { class: "weakness-card stack-sm" },
      el("strong", { text: title }),
      el("div", { class: "small muted", text: bodyText }),
    );
    if (examples.length > 0) {
      const exRow = el("div", { class: "row", style: "gap: 0.3rem;" });
      for (let i = 0; i < examples.length; i++) {
        const ex = examples[i];
        exRow.appendChild(
          el("a", {
            href: `#/analysis?fen=${encodeURIComponent(ex.fen)}`,
            class: "btn btn-sm btn-ghost",
            style: "min-height: 28px; padding: 0.15rem 0.5rem; font-size: 0.78rem;",
            text: `Example ${i + 1}${ex.san ? ` (${ex.san})` : ""}`,
          }),
        );
      }
      card.appendChild(exRow);
    }
    if (askStats) {
      const tipSlot = el("div", { class: "small" });
      const askBtn = el("button", {
        type: "button",
        class: "btn btn-sm coach-line-btn",
        text: "Ask Coach about this",
        onClick: async () => {
          askBtn.disabled = true;
          tipSlot.textContent = "Coach is reading your stats...";
          try {
            const res = await coachAction({ action: "explain_weakness", title, stats: askStats });
            tipSlot.textContent = stripMarkdown(res.answer || "No tip available.");
          } catch (err) {
            tipSlot.textContent = err.message || "Coach unavailable.";
          } finally {
            askBtn.disabled = false;
          }
        },
      });
      card.appendChild(el("div", { class: "row" }, askBtn));
      card.appendChild(tipSlot);
    }
    return card;
  }

  function renderWeaknessesTab() {
    clear(bodySlot);
    const msgSlot = el("div");
    const usernameInput = el("input", {
      type: "text",
      class: "input",
      placeholder: "Enter public chess.com username (no password)",
      value: chesscomUsername,
      "aria-label": "Chess.com username",
    });
    const fetchBtn = el("button", { type: "submit", class: "btn btn-primary", text: "Import last 30" });
    const moreBtn = el("button", { type: "button", class: "btn btn-sm btn-ghost", text: "Load 30 more" });
    const progressText = el("span", { class: "small muted", text: "" });
    const progressFill = el("div", { class: "progress-fill", style: "width: 0%;" });
    const runBtn = el("button", { type: "button", class: "btn btn-sm btn-primary", text: "Analyze new games" });
    const pauseBtn = el("button", { type: "button", class: "btn btn-sm btn-danger", hidden: true, text: "Pause" });
    const summarySlot = el("div", { class: "stack-sm" });

    function drawSummary() {
      clear(summarySlot);
      const w = computeAggregateWeaknesses(analyzedRows);
      summarySlot.appendChild(el("h2", { text: `Your profile (${w.total} analyzed game${w.total === 1 ? "" : "s"})` }));

      if (w.total < 3) {
        summarySlot.appendChild(alertBox("Not enough games yet — import and analyze at least 3 games so we report real facts instead of guessing.", "info"));
        return;
      }

      summarySlot.appendChild(
        renderWeaknessCard(
          "Hung pieces",
          `${w.hungPieces} detected across ${w.total} games (${w.totalPlayerMoves} moves).`,
          w.hungExamples,
          { hungPieces: w.hungPieces, games: w.total, moves: w.totalPlayerMoves },
        ),
      );
      summarySlot.appendChild(
        renderWeaknessCard(
          "Missed tactics",
          `${w.missedTactics} missed chances across ${w.total} games.`,
          w.missedExamples,
          { missedTactics: w.missedTactics, games: w.total },
        ),
      );
      const ph = w.phaseAvg;
      summarySlot.appendChild(
        renderWeaknessCard(
          "Accuracy by game phase",
          `Opening: ${ph.opening ?? "–"}% (${ph.counts.opening} moves) · Middlegame: ${ph.middlegame ?? "–"}% (${ph.counts.middlegame}) · Endgame: ${ph.endgame ?? "–"}% (${ph.counts.endgame})`,
          [],
          ph,
        ),
      );
      summarySlot.appendChild(
        renderWeaknessCard(
          "Endgames",
          w.endgames.games >= 2
            ? `Reached endgame in ${w.endgames.games} games (${w.endgames.wins}W / ${w.endgames.losses}L). Endgame accuracy: ${ph.endgame ?? "–"}%.`
            : "Not enough endgame games yet.",
          [],
          w.endgames.games >= 2 ? { ...w.endgames, endgameAcc: ph.endgame } : null,
        ),
      );
      summarySlot.appendChild(
        renderWeaknessCard(
          "Time trouble (< 60s left)",
          w.timeTrouble.gamesWithClocks >= 2
            ? `${w.timeTrouble.blunders} blunders in time trouble across ${w.timeTrouble.gamesWithClocks} games with clock data.`
            : "Not enough games with clock timestamps yet.",
          w.timeTrouble.examples,
          w.timeTrouble.gamesWithClocks >= 2 ? w.timeTrouble : null,
        ),
      );
      summarySlot.appendChild(
        renderWeaknessCard(
          "Results by color",
          `White: ${w.byColor.w.wins}W ${w.byColor.w.draws}D ${w.byColor.w.losses}L (${w.byColor.w.games} games) · Black: ${w.byColor.b.wins}W ${w.byColor.b.draws}D ${w.byColor.b.losses}L (${w.byColor.b.games} games)`,
          [],
          w.byColor,
        ),
      );
      if (w.openings.length > 0) {
        const opText = w.openings.map((o) => `${o.name}: ${o.wins}W/${o.draws}D/${o.losses}L (${o.games})`).join(" · ");
        summarySlot.appendChild(renderWeaknessCard("Opening results", opText, [], { openings: w.openings }));
      }
    }

    async function loadGamesBatch(resetOffset = true) {
      clear(msgSlot);
      const u = usernameInput.value.trim().toLowerCase();
      if (!u) {
        msgSlot.appendChild(alertBox("Enter your chess.com username first.", "error"));
        return;
      }
      if (resetOffset) chesscomOffset = 0;
      fetchBtn.disabled = true;
      moreBtn.disabled = true;
      try {
        await saveAnalysisProfile(u);
        chesscomUsername = u;
        const [ccRes, siteGames] = await Promise.all([
          fetchChessComGames(u, { offset: chesscomOffset, limit: 30 }),
          fetchMyGames(profile.id).catch(() => []),
        ]);
        if (disposed) return;

        const existingKeys = new Set(analyzedRows.map((r) => `${r.source}:${r.external_id}`));
        const localFormatted = (siteGames || [])
          .filter((g) => g.status === "finished" && g.pgn && g.pgn.trim())
          .map((g) => {
            const isW = g.white_id === profile.id;
            let res = "draw";
            if (g.result === "1-0") res = isW ? "win" : "loss";
            else if (g.result === "0-1") res = isW ? "loss" : "win";
            return {
              source: "local",
              external_id: `local-${g.id}`,
              pgn: g.pgn,
              played_at: g.finished_at || g.created_at,
              time_class: g.mode,
              player_color: isW ? "w" : "b",
              result: res,
              opening_name: "",
              has_clocks: false,
            };
          });

        const fresh = [...localFormatted, ...ccRes.games].filter(
          (g) => !existingKeys.has(`${g.source}:${g.external_id}`) && !fetchedQueue.some((q) => q.source === g.source && q.external_id === g.external_id),
        );
        fetchedQueue.push(...fresh);
        chesscomOffset += ccRes.games.length;
        progressText.textContent = `${fetchedQueue.length} unanalyzed game(s) queued (${analyzedRows.length} already saved).`;
        msgSlot.appendChild(alertBox(`Loaded ${ccRes.games.length} public chess.com games + ${localFormatted.length} team games.`, "info"));
      } catch (err) {
        if (!disposed) msgSlot.appendChild(alertBox(err.message || "Could not load games.", "error"));
      } finally {
        fetchBtn.disabled = false;
        moreBtn.disabled = false;
      }
    }

    async function runQueue() {
      if (running || fetchedQueue.length === 0) return;
      running = true;
      paused = false;
      runBtn.hidden = true;
      pauseBtn.hidden = false;
      const totalStart = fetchedQueue.length;
      let done = 0;

      while (fetchedQueue.length > 0 && !paused && !disposed) {
        const nextGame = fetchedQueue[0];
        progressText.textContent = `Analyzing game ${done + 1} / ${totalStart}...`;
        progressFill.style.width = `${Math.round((done / totalStart) * 100)}%`;

        const stats = await analyzeSingleGame(nextGame, (p, tp) => {
          progressText.textContent = `Game ${done + 1}/${totalStart} · move ${p}/${tp}`;
        });
        if (paused || disposed) break;

        fetchedQueue.shift();
        done++;
        if (stats) {
          const saved = await saveAnalyzedGame({ ...nextGame, stats_json: stats });
          analyzedRows.unshift(saved || { ...nextGame, stats_json: stats });
          drawSummary();
        }
      }

      running = false;
      runBtn.hidden = false;
      pauseBtn.hidden = true;
      if (paused) {
        progressText.textContent = `Paused (${fetchedQueue.length} game(s) remaining). Click Analyze new games to resume.`;
      } else {
        progressFill.style.width = "100%";
        progressText.textContent = `Done! Analyzed ${done} game(s).`;
      }
    }

    runBtn.addEventListener("click", runQueue);
    pauseBtn.addEventListener("click", () => {
      paused = true;
      if (engine) engine.stop();
    });
    moreBtn.addEventListener("click", () => loadGamesBatch(false));

    bodySlot.appendChild(
      el(
        "form",
        {
          class: "card stack-sm",
          onSubmit: (e) => {
            e.preventDefault();
            loadGamesBatch(true);
          },
        },
        el("h2", { text: "Import your games" }),
        el("p", {
          class: "small muted",
          style: "margin: 0;",
          text: "Uses the official public chess.com API (no password) plus your finished team games. Analyzed games are cached so nothing is analyzed twice.",
        }),
        msgSlot,
        el("div", { class: "row", style: "flex-wrap: nowrap;" }, usernameInput, fetchBtn),
        el("div", { class: "row" }, moreBtn, runBtn, pauseBtn),
        el("div", { class: "row-between" }, progressText),
        el("div", { class: "progress-track" }, progressFill),
      ),
    );
    bodySlot.appendChild(el("section", { class: "card stack-sm" }, summarySlot));
    drawSummary();
  }

  async function renderSavedChatsTab() {
    clear(bodySlot);
    bodySlot.appendChild(loadingState("Loading saved coach chats..."));
    const rows = await listCoachConversations();
    if (disposed) return;
    clear(bodySlot);

    const card = el("section", { class: "card stack-sm" }, el("h2", { text: "Saved Coach Chats" }));
    if (rows.length === 0) {
      card.appendChild(emptyState("No saved coach chats yet. Ask a question in Review, Analysis, or vs Computer."));
      bodySlot.appendChild(card);
      return;
    }

    const list = el("div", { class: "list" });
    for (const c of rows) {
      list.appendChild(
        el(
          "div",
          { class: "list-item" },
          el(
            "div",
            { class: "list-item-main" },
            el("span", { class: "game-link-title", text: c.title }),
            el("span", {
              class: "small dim",
              text: `${new Date(c.updated_at).toLocaleDateString()}${c.link_href ? ` · ${c.link_href}` : ""}`,
            }),
          ),
          el(
            "div",
            { class: "row", style: "gap: 0.3rem;" },
            el("button", {
              type: "button",
              class: "btn btn-sm btn-primary",
              text: "Open",
              onClick: async () => {
                const msgs = await fetchCoachMessages(c.id);
                showModal({
                  title: c.title,
                  bodyNode: el(
                    "div",
                    { class: "stack-sm", style: "max-height: 55vh; overflow-y: auto; margin-top: 0.5rem;" },
                    ...(msgs.length
                      ? msgs.map((m) =>
                        el(
                          "div",
                          { class: `chat-bubble ${m.role === "user" ? "mine" : "theirs"}` },
                          el("span", { class: "small dim", text: m.role === "user" ? "You" : "Coach" }),
                          el("div", { class: "small", text: m.body }),
                        ),
                      )
                      : [emptyState("Empty conversation.")]),
                  ),
                  buttons: [
                    ...(c.link_href
                      ? [{
                        label: "Open position",
                        value: "open",
                        class: "btn btn-primary",
                      }]
                      : []),
                    { label: "Close", value: null, class: "btn btn-ghost" },
                  ],
                }).then((val) => {
                  if (val === "open" && c.link_href) {
                    window.location.hash = c.link_href;
                  }
                });
              },
            }),
            el("button", {
              type: "button",
              class: "btn btn-sm btn-ghost",
              text: "Rename",
              onClick: () => {
                const inp = el("input", { class: "input", value: c.title, maxlength: "80", style: "margin-top: 0.5rem;" });
                const saveBtn = el("button", {
                  type: "button",
                  class: "btn btn-primary btn-block",
                  style: "margin-top: 0.5rem;",
                  text: "Save title",
                  onClick: async () => {
                    try {
                      await renameCoachConversation(c.id, inp.value);
                      closeModal(null);
                      renderSavedChatsTab();
                    } catch {
                      // ignore
                    }
                  },
                });
                inp.addEventListener("keydown", (e) => {
                  if (e.key === "Enter") { e.preventDefault(); saveBtn.click(); }
                });
                showModal({
                  title: "Rename coach chat",
                  bodyNode: el("div", {}, inp, saveBtn),
                  buttons: [{ label: "Cancel", value: null, class: "btn btn-ghost" }],
                });
              },
            }),
            el("button", {
              type: "button",
              class: "btn btn-sm btn-danger",
              text: "Delete",
              onClick: async () => {
                const ok = await confirmDialog({
                  title: "Delete coach chat?",
                  message: "This permanently removes this saved conversation.",
                  confirmLabel: "Delete",
                  danger: true,
                });
                if (!ok) return;
                await deleteCoachConversation(c.id);
                renderSavedChatsTab();
              },
            }),
          ),
        ),
      );
    }
    card.appendChild(list);
    bodySlot.appendChild(card);
  }

  (async () => {
    const activeId = await checkEngineLock(profile);
    if (disposed) return;
    if (activeId) {
      clear(bodySlot);
      renderEngineLockedView(bodySlot, activeId, "My Coach");
      return;
    }
    const [prof, savedGames] = await Promise.all([
      fetchAnalysisProfile(),
      fetchAnalyzedGames(),
    ]);
    if (disposed) return;
    chesscomUsername = prof?.chesscom_username || "";
    analyzedRows = savedGames || [];
    renderTabs();
    renderWeaknessesTab();
  })();

  return cleanup;
}
