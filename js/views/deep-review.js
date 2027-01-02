import { createBoard } from "../board.js";
import { Chess, buildReplaySnapshots } from "../chess-engine.js";
import { fetchChessComGames } from "../chesscom.js";
import { createCoachPanel } from "../coach.js";
import { createReplayController } from "../components.js";
import { alertBox, clear, el, emptyState, loadingState } from "../dom.js";
import { createStockfish, formatScore, scoreToWinChance } from "../engine.js";
import {
  coachAction,
  fetchCoachDeepReview,
  fetchCoachHabits,
  saveCoachDeepReview,
  upsertCoachHabit,
} from "../supabase.js";

/**
 * Wave 3 Coach Workspace:
 * - 3a: Chess.com game picker with checkboxes
 * - 3b: Weakness lesson mode (board at player's real mistake; try a better move!)
 * - 3c: Deep game review (move-by-move, saved once per game in coach_deep_reviews)
 * - 3d: Tracked habits & improvement counts (coach_habits)
 */
export function renderDeepReview(container, { profile }) {
  clear(container);
  if (!profile || !profile.active) {
    container.appendChild(
      el("div", { class: "card stack-sm", style: "max-width: 440px; margin: 1rem auto;" },
        el("h1", { text: "Coach Lab" }),
        alertBox("Log in to use game picker, lessons, deep review, and habits.", "warn"),
        el("a", { href: "#/login", class: "btn btn-primary", text: "Log in" }),
      ),
    );
    return () => {};
  }

  let disposed = false;
  let activeBoard = null;
  let engine = null;
  let coach = null;
  let activeTab = "picker"; // 'picker' | 'review' | 'lesson' | 'habits'
  let fetchedGames = [];
  let selectedGameKeys = new Set();
  let currentGame = null; // { key, title, pgn, result }
  let replayCtrl = null;

  const tabsSlot = el("div", { class: "tabs" });
  const msgSlot = el("div");
  const bodySlot = el("div", { class: "stack" });

  function disposeInteractive() {
    if (replayCtrl) { replayCtrl.destroy(); replayCtrl = null; }
    if (coach) { coach.destroy(); coach = null; }
    if (activeBoard) { activeBoard.destroy(); activeBoard = null; }
  }

  function ensureEngine() {
    if (!engine) engine = createStockfish();
    return engine;
  }

  function renderTabs() {
    clear(tabsSlot);
    tabsSlot.style.gridTemplateColumns = "repeat(4, minmax(0, 1fr))";
    for (const [k, label] of [["picker", "Games"], ["review", "Deep review"], ["lesson", "Lesson"], ["habits", "Habits"]]) {
      tabsSlot.appendChild(
        el("button", {
          type: "button",
          class: activeTab === k ? "active" : "",
          text: label,
          onClick: () => { activeTab = k; clear(msgSlot); renderTabs(); renderBody(); },
        }),
      );
    }
  }

  // 3a: Game picker with checkboxes
  function renderPicker() {
    disposeInteractive();
    clear(bodySlot);
    const userInp = el("input", { class: "input", type: "text", placeholder: "chess.com username" });
    const listSlot = el("div", { class: "stack-sm" });
    const fetchBtn = el("button", { type: "submit", class: "btn btn-primary btn-sm", text: "Load games" });

    const form = el("form", {
      class: "row",
      style: "flex-wrap: nowrap;",
      onSubmit: async (e) => {
        e.preventDefault();
        clear(msgSlot);
        clear(listSlot);
        const u = userInp.value.trim();
        if (!u) return;
        fetchBtn.disabled = true;
        listSlot.appendChild(loadingState("Loading chess.com games..."));
        try {
          const games = await fetchChessComGames(u, 20);
          fetchedGames = games.map((g, idx) => ({
            key: g.id || g.url || `cc-${u}-${idx}`,
            title: `${g.white || "White"} vs ${g.black || "Black"} (${g.result || "*"})`,
            pgn: g.pgn || "",
            result: g.result || "*",
            timeClass: g.timeClass || "",
          })).filter((g) => g.pgn.trim());
          selectedGameKeys.clear();
          drawGamesList();
        } catch (err) {
          clear(listSlot);
          msgSlot.appendChild(alertBox(err.message || "Could not fetch games.", "error"));
        } finally {
          fetchBtn.disabled = false;
        }
      },
    }, userInp, fetchBtn);

    function drawGamesList() {
      clear(listSlot);
      if (fetchedGames.length === 0) {
        listSlot.appendChild(emptyState("No games found."));
        return;
      }
      const openSelectedBtn = el("button", {
        type: "button",
        class: "btn btn-sm btn-primary",
        text: "Open first selected in Deep Review",
        onClick: () => {
          const picked = fetchedGames.find((g) => selectedGameKeys.has(g.key)) || fetchedGames[0];
          if (!picked) return;
          currentGame = picked;
          activeTab = "review";
          renderTabs();
          renderBody();
        },
      });
      listSlot.appendChild(el("div", { class: "row-between" }, el("span", { class: "small muted", text: `${fetchedGames.length} games` }), openSelectedBtn));

      const ul = el("div", { class: "list" });
      for (const g of fetchedGames) {
        const cb = el("input", {
          type: "checkbox",
          class: "chat-select-cb",
          checked: selectedGameKeys.has(g.key),
          onChange: (e) => {
            if (e.target.checked) selectedGameKeys.add(g.key);
            else selectedGameKeys.delete(g.key);
          },
        });
        ul.appendChild(
          el("div", { class: "list-item" },
            el("div", { class: "row", style: "gap: 0.45rem;" }, cb, el("div", { class: "list-item-main" }, el("strong", { class: "small", text: g.title }), el("span", { class: "small dim", text: g.timeClass }))),
            el("button", {
              type: "button",
              class: "btn btn-sm btn-ghost",
              text: "Review",
              onClick: () => { currentGame = g; activeTab = "review"; renderTabs(); renderBody(); },
            }),
          ),
        );
      }
      listSlot.appendChild(ul);
    }

    bodySlot.appendChild(el("section", { class: "card stack-sm" }, el("h2", { text: "Import chess.com games" }), form, listSlot));
  }

  // 3c: Deep game review (saved once per game in coach_deep_reviews)
  async function renderDeepReviewTab() {
    disposeInteractive();
    clear(bodySlot);
    if (!currentGame || !currentGame.pgn) {
      bodySlot.appendChild(el("section", { class: "card stack-sm" }, emptyState("Pick a game from the Games tab first."), el("button", { type: "button", class: "btn btn-primary btn-sm", text: "Go to Games", onClick: () => { activeTab = "picker"; renderTabs(); renderBody(); } })));
      return;
    }

    const snaps = buildReplaySnapshots(currentGame.pgn);
    let ply = 0;
    let explanations = [];

    const board = createBoard({ interactive: false });
    activeBoard = board;
    const expEl = el("div", { class: "report-details-box small", text: "Loading saved review..." });
    const genBtn = el("button", { type: "button", class: "btn btn-sm btn-primary", text: "Generate & save review" });

    function drawPos() {
      const s = snaps[ply] || snaps[0];
      if (!s) return;
      board.update({ fen: s.fen, orientation: "w", interactive: false, lastMove: s.lastMove });
      const exp = explanations.find((x) => x.ply === ply);
      expEl.textContent = ply === 0
        ? "Starting position — step forward to inspect each move."
        : (exp?.text || `Move ${ply} (${s.san}): Click Generate & save review for explanations.`);
      if (replayCtrl) replayCtrl.syncButtons(ply, Math.max(0, snaps.length - 1));
    }

    replayCtrl = createReplayController({
      getPly: () => ply,
      getMaxPly: () => Math.max(0, snaps.length - 1),
      onStep: (v, abs) => { ply = abs ? v : Math.max(0, Math.min(snaps.length - 1, ply + v)); drawPos(); },
    });

    genBtn.addEventListener("click", async () => {
      genBtn.disabled = true;
      genBtn.textContent = "Generating...";
      clear(msgSlot);
      try {
        const sf = ensureEngine();
        const built = [];
        for (let i = 1; i < Math.min(snaps.length, 41); i++) {
          const before = await sf.analyze(snaps[i - 1].fen, { depth: 8 });
          const after = await sf.analyze(snaps[i].fen, { depth: 8 });
          const bWin = i % 2 === 1 ? scoreToWinChance(before.score) : 100 - scoreToWinChance(before.score);
          const aWin = i % 2 === 1 ? scoreToWinChance(after.score) : 100 - scoreToWinChance(after.score);
          const drop = Math.max(0, bWin - aWin);
          if (drop >= 14) {
            await upsertCoachHabit({ category: drop >= 22 ? "Blunder" : "Mistake", lastFen: snaps[i - 1].fen, improved: false });
          }
          let text = `${snaps[i].san} · Eval ${formatScore(after.score)}${before?.bestMove ? ` · Best: ${before.bestMove}` : ""}${drop >= 14 ? ` (drop ${drop.toFixed(0)}%)` : ""}`;
          built.push({ ply: i, san: snaps[i].san, text, drop });
        }
        // Optional single AI enrichment if coach endpoint is available
        try {
          const keyMoves = built.filter((b) => b.drop >= 10).slice(0, 6);
          if (keyMoves.length > 0) {
            const ai = await coachAction({
              action: "ask",
              question: `Briefly explain these key moments in plain English (one line each): ${keyMoves.map((m) => `Ply ${m.ply} ${m.text}`).join(" | ")}`,
              fen: snaps[Math.min(1, snaps.length - 1)]?.fen || "",
            });
            if (ai?.answer) built.push({ ply: 1, san: snaps[1]?.san || "", text: `${built[0]?.text || ""}\n\nCoach summary: ${ai.answer}` });
          }
        } catch {}
        explanations = built;
        await saveCoachDeepReview({ gameKey: currentGame.key, pgn: currentGame.pgn, explanations });
        drawPos();
      } catch (err) {
        msgSlot.appendChild(alertBox(err.message || "Could not generate review.", "error"));
      } finally {
        genBtn.disabled = false;
        genBtn.textContent = "Generate & save review";
      }
    });

    coach = createCoachPanel({
      profile,
      mode: "panel",
      title: "Ask Coach",
      linkHref: "#/deep-review",
      getContext: () => ({ fen: snaps[ply]?.fen, beforeFen: ply > 0 ? snaps[ply - 1].fen : null, playedMoveSan: snaps[ply]?.san }),
    });

    bodySlot.appendChild(
      el("div", { class: "game-layout has-sidebar" },
        el("div", { class: "board-shell" }, board.element),
        el("div", { class: "card stack-sm" },
          el("h2", { text: currentGame.title }),
          genBtn,
          replayCtrl.element,
          expEl,
          coach.element || null,
        ),
      ),
    );

    const saved = await fetchCoachDeepReview(currentGame.key);
    if (disposed) return;
    if (saved?.explanations_json) explanations = saved.explanations_json;
    drawPos();
  }

  // 3b: Weakness lesson — interactive board at real mistake FEN
  async function renderLessonTab() {
    disposeInteractive();
    clear(bodySlot);
    const habits = await fetchCoachHabits();
    if (disposed) return;
    const withFen = habits.find((h) => h.last_fen);
    if (!withFen) {
      bodySlot.appendChild(el("section", { class: "card stack-sm" }, emptyState("No recorded mistake position yet. Run a Deep Review first!")));
      return;
    }

    const chess = new Chess(withFen.last_fen);
    const board = createBoard({ interactive: true, allowedColor: chess.turn() });
    activeBoard = board;
    const feedback = el("div", { class: "report-details-box small", text: `Category: ${withFen.category}. Try a stronger move!` });

    board.update({
      fen: chess.fen(),
      orientation: chess.turn(),
      interactive: true,
      allowedColor: chess.turn(),
      onMove: async ({ from, to, promotion }) => {
        const before = chess.fen();
        const played = chess.move(promotion ? { from, to, promotion } : { from, to });
        if (!played) return;
        feedback.textContent = "Checking your move...";
        try {
          const sf = ensureEngine();
          const best = await sf.analyze(before, { depth: 10 });
          const uci = `${from}${to}${promotion || ""}`;
          if (best?.bestMove === uci) {
            feedback.textContent = `Great! ${played.san} matches the engine's best move!`;
            await upsertCoachHabit({ category: withFen.category, lastFen: before, improved: true });
          } else {
            feedback.textContent = `Good try (${played.san}), though best was ${best?.bestMove || "?"}. Reset to try again.`;
          }
        } catch {
          feedback.textContent = "Could not verify move right now.";
        }
      },
    });

    bodySlot.appendChild(
      el("div", { class: "game-layout has-sidebar" },
        el("div", { class: "board-shell" }, board.element),
        el("div", { class: "card stack-sm" },
          el("h2", { text: "Weakness lesson" }),
          feedback,
          el("button", { type: "button", class: "btn btn-sm btn-ghost", text: "Retry position", onClick: renderLessonTab }),
        ),
      ),
    );
  }

  // 3d: Habits & training
  async function renderHabitsTab() {
    disposeInteractive();
    clear(bodySlot);
    const habits = await fetchCoachHabits();
    if (disposed) return;
    const card = el("section", { class: "card stack-sm" }, el("h2", { text: "Tracked habits" }));
    if (habits.length === 0) {
      card.appendChild(emptyState("No habits tracked yet. Run a Deep Review to build your profile."));
    } else {
      const list = el("div", { class: "list" });
      for (const h of habits) {
        list.appendChild(
          el("div", { class: "list-item" },
            el("div", { class: "list-item-main" }, el("strong", { text: h.category }), el("span", { class: "small dim", text: `Seen ${h.count}× · Improved ${h.improved_count}×` })),
            h.last_fen
              ? el("button", { type: "button", class: "btn btn-sm btn-primary", text: "Practice", onClick: () => { activeTab = "lesson"; renderTabs(); renderBody(); } })
              : null,
          ),
        );
      }
      card.appendChild(list);
    }
    card.appendChild(el("div", { class: "row" }, el("a", { href: "#/play-coach?train=1", class: "btn btn-sm btn-primary", text: "Training game (weak spots)" })));
    bodySlot.appendChild(card);
  }

  function renderBody() {
    if (activeTab === "picker") renderPicker();
    else if (activeTab === "review") renderDeepReviewTab();
    else if (activeTab === "lesson") renderLessonTab();
    else renderHabitsTab();
  }

  renderTabs();
  renderBody();
  container.appendChild(el("div", { class: "stack" }, el("h1", { text: "Coach Lab" }), tabsSlot, msgSlot, bodySlot));

  return () => {
    disposed = true;
    disposeInteractive();
    if (engine) { engine.dispose(); engine = null; }
  };
}
