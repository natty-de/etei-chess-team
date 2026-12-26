import {
  isSmallTalk,
  replyToSmallTalk,
  resolveWhatIfQuestion,
  stripMarkdown,
} from "./chess-explain.js";
import { Chess, computeMaterialFromFen } from "./chess-engine.js";
import { alertBox, clear, el } from "./dom.js";
import { createStockfish, formatScore, pvToSan } from "./engine.js";
import {
  appendCoachMessage,
  coachAction,
  createCoachConversation,
  fetchCoachMessages,
} from "./supabase.js";

const COACH_DEPTH = 16;
const COACH_MULTIPV = 3;

const QUICK_QUESTIONS = [
  "Why was this bad?",
  "What was better?",
  "What is the threat?",
  "Explain simply",
];

function makeFlipTurnFen(fen) {
  const parts = String(fen || "").split(" ");
  if (parts.length < 4) return null;
  const chess = new Chess();
  try {
    chess.load(fen);
    if (chess.inCheck() || chess.isGameOver()) return null;
  } catch {
    return null;
  }
  parts[1] = parts[1] === "w" ? "b" : "w";
  parts[3] = "-";
  const flipped = parts.join(" ");
  try {
    new Chess(flipped);
    return flipped;
  } catch {
    return null;
  }
}

function describeMaterial(fen) {
  const mat = computeMaterialFromFen(fen);
  const diff = mat.advantage;
  if (diff === 0) return "Equal material";
  return diff > 0 ? `White +${diff}` : `Black +${Math.abs(diff)}`;
}

function formatLinesForFacts(fen, res) {
  if (!res) return [];
  const out = [];
  if (Array.isArray(res.lines) && res.lines.length > 0) {
    for (const l of res.lines.slice(0, 3)) {
      out.push({
        score: formatScore(l.score),
        pvSan: pvToSan(fen, l.pv, 6),
        depth: l.depth || COACH_DEPTH,
      });
    }
  } else if (res.pv?.length) {
    out.push({
      score: formatScore(res.score),
      pvSan: pvToSan(fen, res.pv, 6),
      depth: res.depth || COACH_DEPTH,
    });
  }
  return out;
}

/**
 * Reusable Wave 4 AI Coach component.
 * Supports:
 * - mode: "bubble" (compact speech bubble at top of Game Review & Computer)
 * - mode: "panel"  (full panel in Analysis)
 * Features:
 * - Saved private conversations per account (reopen, rename, delete in My Coach)
 * - Conversation memory (follow-ups like "why?" and "and then?")
 * - Small talk replied naturally with zero engine dump
 * - Exact chess.js diagnosis for impossible moves (e.g. "no Black rook can reach e7")
 * - Runs Stockfish MultiPV 3 depth 16 BEFORE calling Gemini for any legal what-if
 * - Zero raw markdown (`**` stripped), zero innerHTML
 * - Google Gemini privacy disclosure note
 */
export function createCoachPanel({
  profile,
  getContext,
  onShowLine,
  mode = "panel",
  title = "Coach",
  linkHref = null,
  showMuteSwitch = false,
  muted = false,
  onMuteToggle = null,
  existingConvId = null,
  showQuickChips = true,
  extraButtons = [], // e.g. [{ label: "Hint", onClick }]
}) {
  if (!profile || !profile.active) {
    return { element: null, setComment: () => {}, destroy: () => {} };
  }

  let disposed = false;
  let busy = false;
  let sf = null;
  let convId = existingConvId || null;
  let chatHistory = []; // [{ role: "user" | "coach", text, lines? }]
  let isMuted = Boolean(muted);
  const cache = new Map();

  const root = el("section", {
    class: mode === "bubble" ? "coach-bubble-card stack-sm" : "card coach-panel stack-sm",
  });

  const muteBtn = showMuteSwitch
    ? el("button", {
      type: "button",
      class: isMuted ? "btn btn-sm btn-ghost" : "btn btn-sm btn-primary",
      style: "min-height: 28px; padding: 0.15rem 0.5rem; font-size: 0.76rem;",
      text: isMuted ? "Coach: Off" : "Coach: On",
      onClick: () => {
        isMuted = !isMuted;
        muteBtn.textContent = isMuted ? "Coach: Off" : "Coach: On";
        muteBtn.classList.toggle("btn-primary", !isMuted);
        muteBtn.classList.toggle("btn-ghost", isMuted);
        commentSlot.hidden = isMuted;
        if (typeof onMuteToggle === "function") onMuteToggle(isMuted);
      },
    })
    : null;

  const header = el(
    "div",
    { class: "row-between", style: "flex-wrap: nowrap;" },
    el(
      "div",
      { class: "row", style: "gap: 0.45rem; flex-wrap: nowrap;" },
      el("span", { class: "coach-avatar", "aria-hidden": "true", text: "C" }),
      el("strong", { text: title }),
    ),
    el("div", { class: "row", style: "gap: 0.35rem;" }, muteBtn),
  );

  const commentTextEl = el("div", {
    class: "coach-speech-text",
    text: mode === "bubble" ? "Analyzing move..." : "Ask anything about this position or move.",
  });
  const commentLinesSlot = el("div", { class: "row", style: "gap: 0.3rem;" });
  const evidenceSlot = el("div");
  const commentSlot = el(
    "div",
    { class: "coach-speech-bubble stack-sm", hidden: isMuted },
    commentTextEl,
    commentLinesSlot,
    evidenceSlot,
  );

  const chipsRow = showQuickChips ? el("div", { class: "coach-chips" }) : null;
  if (chipsRow) {
    for (const label of QUICK_QUESTIONS) {
      chipsRow.appendChild(
        el("button", {
          type: "button",
          class: "coach-chip",
          text: label,
          onClick: () => askQuestion(label),
        }),
      );
    }
    for (const eb of extraButtons) {
      chipsRow.appendChild(
        el("button", {
          type: "button",
          class: "coach-chip",
          text: eb.label,
          onClick: () => {
            if (typeof eb.onClick === "function") eb.onClick();
            else if (eb.question) askQuestion(eb.question);
          },
        }),
      );
    }
  }

  const qInput = el("input", {
    type: "text",
    class: "input small",
    maxlength: "500",
    placeholder: "Reply or ask (why, what if, what then)...",
    "aria-label": "Ask the AI Coach",
  });
  const askBtn = el("button", { type: "submit", class: "btn btn-sm btn-primary", text: "Ask" });
  const form = el(
    "form",
    {
      class: "row",
      style: "flex-wrap: nowrap;",
      onSubmit: (e) => {
        e.preventDefault();
        const text = qInput.value.trim();
        if (!text) return;
        qInput.value = "";
        askQuestion(text);
      },
    },
    qInput,
    askBtn,
  );

  const statusEl = el("div", { class: "small dim", hidden: true });
  const privacyNote = el("div", {
    class: "small dim",
    style: "font-size: 0.72rem;",
    text: "Questions are processed by Google Gemini. No names, emails, or team chats are sent.",
  });

  root.appendChild(header);
  root.appendChild(commentSlot);
  if (chipsRow) root.appendChild(chipsRow);
  root.appendChild(statusEl);
  root.appendChild(form);
  root.appendChild(privacyNote);

  // Load existing saved conversation if reopened from My Coach
  if (convId) {
    fetchCoachMessages(convId).then((rows) => {
      if (disposed || !rows.length) return;
      chatHistory = rows.map((r) => ({ role: r.role, text: r.body, lines: r.lines_json || [] }));
      const lastCoach = [...chatHistory].reverse().find((r) => r.role === "coach");
      if (lastCoach) {
        setComment(lastCoach.text, { lines: lastCoach.lines });
      }
    }).catch(() => {});
  }

  async function ensureSavedConv(firstQuestion, fen) {
    if (convId) return convId;
    const label = firstQuestion.trim().slice(0, 60) || "Coach chat";
    const created = await createCoachConversation({
      title: label,
      linkHref: linkHref || window.location.hash || "#/",
      contextFen: fen || null,
    });
    if (created?.id) convId = created.id;
    return convId;
  }

  async function persistTurn(role, text, lines = [], fen = null, seedTitle = null) {
    try {
      const id = await ensureSavedConv(seedTitle || text, fen);
      if (id) await appendCoachMessage(id, role, text, lines);
    } catch {
      // Non-fatal if offline
    }
  }

  function renderEvidence(facts) {
    clear(evidenceSlot);
    if (!facts) return;
    const items = [];
    if (facts.material) items.push(el("div", { class: "small", text: `Material: ${facts.material}` }));
    if (facts.evalBefore && facts.evalAfter) {
      items.push(el("div", { class: "small", text: `Eval: ${facts.evalBefore} → ${facts.evalAfter} (White's side)` }));
    }
    if (facts.beforeTopLines?.length) {
      items.push(el("div", { class: "small", style: "font-weight: 700; margin-top: 0.2rem;", text: "Before move:" }));
      for (const l of facts.beforeTopLines) {
        items.push(el("div", { class: "small muted", text: `[d${l.depth}] ${l.score}  ${l.pvSan.join(" ")}` }));
      }
    }
    if (facts.topLines?.length) {
      items.push(el("div", { class: "small", style: "font-weight: 700; margin-top: 0.2rem;", text: "Current position:" }));
      for (const l of facts.topLines) {
        items.push(el("div", { class: "small muted", text: `[d${l.depth}] ${l.score}  ${l.pvSan.join(" ")}` }));
      }
    }
    if (facts.threatLine?.pvSan?.length) {
      items.push(el("div", { class: "small", style: "font-weight: 700; margin-top: 0.2rem;", text: "Main threat:" }));
      items.push(el("div", { class: "small muted", text: `${facts.threatLine.score}  ${facts.threatLine.pvSan.join(" ")}` }));
    }
    for (const wi of facts.whatIfResults || []) {
      items.push(
        el("div", {
          class: "small muted",
          text: wi.legal
            ? `What-if ${wi.requested}: ${wi.eval}  ${wi.topLines?.[0]?.pvSan?.join(" ") || ""}`
            : `What-if ${wi.requested}: ${wi.error}`,
        }),
      );
    }

    if (items.length === 0) return;
    evidenceSlot.appendChild(
      el(
        "details",
        { class: "coach-evidence" },
        el("summary", { class: "small", style: "font-weight: 600; cursor: pointer;", text: "Engine evidence" }),
        el("div", { class: "stack-sm", style: "gap: 0.15rem; margin-top: 0.35rem;" }, ...items),
      ),
    );
  }

  function setComment(text, { lines = [], facts = null } = {}) {
    if (disposed) return;
    commentTextEl.textContent = stripMarkdown(text);
    clear(commentLinesSlot);
    if (Array.isArray(lines) && lines.length > 0 && typeof onShowLine === "function") {
      for (const line of lines) {
        commentLinesSlot.appendChild(
          el("button", {
            type: "button",
            class: "btn btn-sm coach-line-btn",
            text: `Show: ${line.label}`,
            onClick: () => onShowLine(line),
          }),
        );
      }
    }
    if (facts) renderEvidence(facts);
    else clear(evidenceSlot);
  }

  async function runStockfishMp3(fen) {
    const key = `${fen}|d${COACH_DEPTH}|mp${COACH_MULTIPV}`;
    if (cache.has(key)) return cache.get(key);
    if (!sf) sf = createStockfish();

    const byPv = new Map();
    const res = await sf.analyze(fen, {
      depth: COACH_DEPTH,
      multiPv: COACH_MULTIPV,
      clearState: true,
      minDisplayDepth: 1,
      onInfo: (info) => {
        if (!info || info.multipv < 1 || info.multipv > 3) return;
        const prev = byPv.get(info.multipv);
        if (!prev || info.depth >= prev.depth) byPv.set(info.multipv, info);
      },
    });
    if (!res) return null;

    const lines = [];
    for (let k = 1; k <= 3; k++) {
      const e = byPv.get(k);
      if (e) lines.push(e);
    }
    if (lines.length === 0 && res.pv?.length) {
      lines.push({ depth: res.depth, multipv: 1, score: res.score, pv: res.pv });
    }
    const enriched = { ...res, lines };
    cache.set(key, enriched);
    return enriched;
  }

  async function askQuestion(question) {
    if (busy || disposed) return;
    if (isMuted) {
      isMuted = false;
      if (muteBtn) {
        muteBtn.textContent = "Coach: On";
        muteBtn.classList.add("btn-primary");
        muteBtn.classList.remove("btn-ghost");
      }
      commentSlot.hidden = false;
    }

    // 1. Small talk ("thanks", "i see", "ok") -> natural short reply, ZERO engine dump!
    if (isSmallTalk(question)) {
      const reply = replyToSmallTalk(question);
      chatHistory.push({ role: "user", text: question }, { role: "coach", text: reply });
      setComment(reply);
      return;
    }

    const ctx = getContext();
    if (!ctx?.fen) return;

    busy = true;
    askBtn.disabled = true;
    statusEl.hidden = false;

    try {
      // 2. Check explicit what-if move with deterministic chess.js diagnosis & pronoun resolution!
      const whatIfParsed = resolveWhatIfQuestion(question, ctx);
      if (whatIfParsed?.ambiguous) {
        chatHistory.push({ role: "user", text: question }, { role: "coach", text: whatIfParsed.clarify });
        setComment(whatIfParsed.clarify);
        return;
      }

      if (whatIfParsed && !whatIfParsed.diagnosis.legal) {
        const msg = whatIfParsed.diagnosis.reason;
        chatHistory.push({ role: "user", text: question }, { role: "coach", text: msg });
        setComment(msg);
        persistTurn("user", question, [], ctx.fen, question);
        persistTurn("coach", msg, [], ctx.fen, question);
        return;
      }

      statusEl.textContent = `Running Stockfish (MultiPV ${COACH_MULTIPV}, depth ${COACH_DEPTH})...`;
      const curRes = await runStockfishMp3(ctx.fen);
      if (disposed) return;

      let beforeRes = null;
      if (ctx.beforeFen) {
        beforeRes = await runStockfishMp3(ctx.beforeFen);
        if (disposed) return;
      }

      let threatLine = null;
      const flippedFen = makeFlipTurnFen(ctx.fen);
      if (flippedFen) {
        const threatRes = await runStockfishMp3(flippedFen);
        if (disposed) return;
        const formatted = formatLinesForFacts(flippedFen, threatRes);
        if (formatted[0]?.pvSan?.length) threatLine = formatted[0];
      }

      const whatIfResults = [];
      if (whatIfParsed?.diagnosis?.legal) {
        const wiRes = await runStockfishMp3(whatIfParsed.diagnosis.afterFen);
        if (disposed) return;
        whatIfResults.push({
          requested: whatIfParsed.diagnosis.san,
          legal: true,
          fen: whatIfParsed.diagnosis.afterFen,
          eval: wiRes ? formatScore(wiRes.score) : "?",
          topLines: formatLinesForFacts(whatIfParsed.diagnosis.afterFen, wiRes),
        });
      }

      const facts = {
        fen: ctx.fen,
        beforeFen: ctx.beforeFen || null,
        playedMoveSan: ctx.playedMoveSan || null,
        moveHistorySan: Array.isArray(ctx.moveHistorySan) ? ctx.moveHistorySan.slice(-30) : [],
        moveLabel: ctx.moveLabel || null,
        evalBefore: beforeRes ? formatScore(beforeRes.score) : (ctx.evalBefore || null),
        evalAfter: curRes ? formatScore(curRes.score) : (ctx.evalAfter || null),
        material: describeMaterial(ctx.fen),
        turn: ctx.fen.split(" ")[1] === "b" ? "Black" : "White",
        topLines: formatLinesForFacts(ctx.fen, curRes),
        beforeTopLines: beforeRes ? formatLinesForFacts(ctx.beforeFen, beforeRes) : [],
        threatLine,
        whatIfResults,
      };

      statusEl.textContent = "Coach is thinking...";
      const historyPayload = chatHistory.slice(-6).map((h) => ({ role: h.role, text: h.text }));
      let round = 0;
      let resp = await coachAction({ action: "ask", question, facts, history: historyPayload, round });

      while (resp?.needs_engine && Array.isArray(resp.calls) && round < 2 && !disposed) {
        statusEl.textContent = "Verifying requested line with Stockfish...";
        for (const call of resp.calls) {
          if (!call.legal) {
            facts.whatIfResults.push({
              requested: (call.moves_san || []).join(" "),
              legal: false,
              error: call.error || "Illegal move sequence.",
            });
          } else if (call.endFen) {
            const extraRes = await runStockfishMp3(call.endFen);
            if (disposed) return;
            facts.whatIfResults.push({
              requested: (call.cleanSans || call.moves_san || []).join(" "),
              legal: true,
              fen: call.endFen,
              eval: extraRes ? formatScore(extraRes.score) : "?",
              topLines: formatLinesForFacts(call.endFen, extraRes),
            });
          }
        }
        round = Number(resp.round || round + 1);
        resp = await coachAction({ action: "ask", question, facts, history: historyPayload, round });
      }

      if (disposed) return;
      const answer = stripMarkdown(resp?.answer || "No explanation available.");
      const lines = resp?.lines || [];
      chatHistory.push({ role: "user", text: question }, { role: "coach", text: answer, lines });
      setComment(answer, { lines, facts });
      persistTurn("user", question, [], ctx.fen, question);
      persistTurn("coach", answer, lines, ctx.fen, question);
    } catch (err) {
      if (!disposed) {
        clear(evidenceSlot);
        evidenceSlot.appendChild(alertBox(err.message || "Could not reach AI Coach.", "error"));
      }
    } finally {
      busy = false;
      if (!disposed) {
        askBtn.disabled = false;
        statusEl.hidden = true;
      }
    }
  }

  function destroy() {
    disposed = true;
    if (sf) {
      sf.dispose();
      sf = null;
    }
  }

  return {
    element: root,
    setComment,
    askQuestion,
    isMuted: () => isMuted,
    destroy,
  };
}
