import { alertBox, clear, el } from "./dom.js";
import { createNavIcon } from "./icons.js";
import { helpAction } from "./supabase.js";

// Floating BIT Help Assistant widget:
// - Original theme-aware BIT icon.
// - Draggable, clamped inside viewport, position remembered across reloads, tap opens it.
// - Hidden on live game, vs computer, play coach, analysis, review, and chat screens.
// - Drafts a clear plain-language bug note from chat -> confirm before filing (works for admin too).
// - Readable layout in "My reports".
// - Clears chat history and report draft on login, logout, or account switch.
// - Plain Report form works even if Groq is down or out of quota.
// - Rejects empty/filler reports like "nothing".
// - Zero innerHTML anywhere.

const POS_KEY = "etei_bit_pos_v1";
const MARGIN = 10;

const FILLER_PHRASES = new Set([
  "nothing", "none", "no", "nope", "nah", "na", "n a", "nil", "null", "void",
  "empty", "blank", "idk", "dont know", "i dont know", "not sure", "dunno",
  "same", "ok", "okay", "k", "fine", "good", "great", "cool", "hi", "hey",
  "hello", "yo", "test", "testing", "asdf", "qwerty", "abc", "xyz", "xxx",
  "bug", "issue", "problem", "error", "help", "pls", "please", "meh",
  "whatever", "anything", "something", "everything", "stuff", "things",
  "nvm", "never mind", "nevermind", "skip", "pass", "dot", "dash", "zero",
  "no idea", "nothing happened", "nothing much", "just testing", "test report",
]);

export function isMeaningfulReportText(raw, minLen = 4) {
  const s = String(raw ?? "").trim();
  if (!s) return false;
  const alnum = s.toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
  if (alnum.length < minLen) return false;
  if (FILLER_PHRASES.has(alnum)) return false;
  const compact = alnum.replace(/\s+/g, "");
  if (new Set(compact).size < 2) return false;
  return true;
}

function safeCurrentRoute() {
  const raw = window.location.hash || "#/";
  return raw.split("?")[0].replace(/(#\/(?:reset|confirm-email)\/).+$/i, "$1[redacted]").slice(0, 120);
}

function profileKey(profile) {
  if (!profile || !profile.active || !profile.id) return "visitor";
  return `${profile.id}:${profile.role || "player"}`;
}

function renderFormattedDetails(detailsText) {
  const wrap = el("div", { class: "report-details-box stack-sm", style: "gap: 0.22rem;" });
  const lines = String(detailsText || "").split("\n").filter((x) => x.trim());
  for (const line of lines) {
    const colonIdx = line.indexOf(":");
    if (colonIdx > 0 && colonIdx < 28) {
      wrap.appendChild(
        el(
          "div",
          { class: "small" },
          el("strong", { text: `${line.slice(0, colonIdx + 1)} ` }),
          el("span", { class: "muted", text: line.slice(colonIdx + 1).trim() }),
        ),
      );
    } else {
      wrap.appendChild(el("div", { class: "small muted", text: line }));
    }
  }
  return wrap;
}

export function createHelpWidget({ getProfile }) {
  let open = false;
  let visible = true;
  let activeTab = "ask"; // 'ask' | 'report' | 'mine'
  let history = []; // [{ role: 'user' | 'assistant', text }]
  let sending = false;
  let drafting = false;
  let pendingReportConfirm = null; // { summary, details, page, device? }
  let draft = { summary: "", did: "", happened: "", expected: "" };
  let lastAccountKey = profileKey(getProfile());

  const roleBadge = el("span", {
    class: "badge badge-cyan small",
    text: "Visitor",
    style: "font-size: 0.68rem; padding: 0.1rem 0.42rem;",
  });

  const fab = el(
    "button",
    {
      type: "button",
      class: "help-fab",
      "aria-label": "Open BIT help assistant (drag to move)",
      title: "BIT (tap to open, drag to move)",
      "aria-expanded": "false",
    },
    createNavIcon("bit", 24),
  );

  const panel = el("aside", {
    class: "help-panel",
    role: "dialog",
    "aria-label": "BIT help assistant",
    hidden: true,
  });

  const tabsRow = el("div", { class: "help-tabs" });
  const bodySlot = el("div", { class: "help-body stack-sm" });

  const closeBtn = el(
    "button",
    {
      type: "button",
      class: "icon-btn",
      style: "width: 28px; height: 28px;",
      "aria-label": "Close BIT",
      onClick: close,
    },
    createNavIcon("close", 16),
  );

  panel.appendChild(
    el(
      "div",
      { class: "help-header row-between", style: "flex-wrap: nowrap;" },
      el(
        "div",
        { class: "row", style: "gap: 0.42rem; flex-wrap: nowrap; align-items: center;" },
        el("span", { class: "help-brand-icon", "aria-hidden": "true" }, createNavIcon("bit", 18)),
        el("strong", { text: "BIT" }),
        roleBadge,
      ),
      closeBtn,
    ),
  );
  panel.appendChild(tabsRow);
  panel.appendChild(bodySlot);

  const root = el("div", { class: "help-widget-root" }, panel, fab);

  // ---------------- Draggable position (remembered & clamped) ----------------
  let savedPos = null; // { right, bottom }
  try {
    const raw = window.localStorage.getItem(POS_KEY);
    if (raw) {
      const p = JSON.parse(raw);
      if (Number.isFinite(p?.right) && Number.isFinite(p?.bottom)) savedPos = p;
    }
  } catch {}

  function positionPanelNearFab() {
    if (!open) return;
    const fabRect = fab.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const pw = Math.min(vw - MARGIN * 2, 330);
    panel.style.position = "fixed";
    panel.style.width = `${pw}px`;
    const spaceAbove = fabRect.top - MARGIN * 2;
    const spaceBelow = vh - fabRect.bottom - MARGIN * 2;
    const openBelow = spaceAbove < 260 && spaceBelow > spaceAbove;
    const availH = Math.max(180, Math.min(460, openBelow ? spaceBelow : spaceAbove));
    panel.style.maxHeight = `${availH}px`;
    const left = Math.max(MARGIN, Math.min(vw - pw - MARGIN, fabRect.right - pw));
    panel.style.left = `${Math.round(left)}px`;
    panel.style.right = "auto";
    if (openBelow) {
      const top = Math.min(vh - availH - MARGIN, Math.round(fabRect.bottom + 8));
      panel.style.top = `${Math.max(MARGIN, top)}px`;
      panel.style.bottom = "auto";
    } else {
      const bottom = Math.min(vh - availH - MARGIN, Math.round(vh - fabRect.top + 8));
      panel.style.bottom = `${Math.max(MARGIN, bottom)}px`;
      panel.style.top = "auto";
    }
  }

  function clampAndApplyPosition() {
    const fabW = fab.offsetWidth || 44;
    const fabH = fab.offsetHeight || 44;
    const maxRight = Math.max(MARGIN, window.innerWidth - fabW - MARGIN);
    const maxBottom = Math.max(MARGIN, window.innerHeight - fabH - MARGIN);
    if (!savedPos) {
      root.style.right = "";
      root.style.bottom = "";
      root.classList.remove("align-left");
      positionPanelNearFab();
      return;
    }
    const right = Math.max(MARGIN, Math.min(maxRight, Math.round(savedPos.right)));
    const bottom = Math.max(MARGIN, Math.min(maxBottom, Math.round(savedPos.bottom)));
    savedPos = { right, bottom };
    root.style.right = `${right}px`;
    root.style.bottom = `${bottom}px`;
    root.classList.toggle("align-left", right > window.innerWidth / 2);
    positionPanelNearFab();
  }

  let dragState = null;
  let suppressNextClick = false;

  fab.addEventListener("pointerdown", (e) => {
    if (e.button !== undefined && e.button !== 0 && e.pointerType === "mouse") return;
    const rect = root.getBoundingClientRect();
    dragState = {
      id: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      origRight: window.innerWidth - rect.right,
      origBottom: window.innerHeight - rect.bottom,
      moved: false,
    };
    try { fab.setPointerCapture(e.pointerId); } catch {}
  });

  fab.addEventListener("pointermove", (e) => {
    if (!dragState || e.pointerId !== dragState.id) return;
    const dx = e.clientX - dragState.startX;
    const dy = e.clientY - dragState.startY;
    if (!dragState.moved && Math.hypot(dx, dy) >= 6) {
      dragState.moved = true;
      fab.classList.add("dragging");
    }
    if (dragState.moved) {
      savedPos = {
        right: dragState.origRight - dx,
        bottom: dragState.origBottom - dy,
      };
      clampAndApplyPosition();
    }
  });

  function endDrag(e) {
    if (!dragState || e.pointerId !== dragState.id) return;
    const wasMoved = dragState.moved;
    dragState = null;
    fab.classList.remove("dragging");
    if (wasMoved) {
      suppressNextClick = true;
      clampAndApplyPosition();
      try { window.localStorage.setItem(POS_KEY, JSON.stringify(savedPos)); } catch {}
    }
  }

  fab.addEventListener("pointerup", endDrag);
  fab.addEventListener("pointercancel", endDrag);
  window.addEventListener("resize", clampAndApplyPosition);

  // ---------------- Role / account lifecycle ----------------
  function updateRoleBadge() {
    const prof = getProfile();
    if (prof && prof.active && prof.role === "admin") roleBadge.textContent = "Admin";
    else if (prof && prof.active) roleBadge.textContent = "Player";
    else roleBadge.textContent = "Visitor";
  }

  function resetState() {
    history = [];
    sending = false;
    drafting = false;
    pendingReportConfirm = null;
    draft = { summary: "", did: "", happened: "", expected: "" };
    activeTab = "ask";
    updateRoleBadge();
    if (open) {
      close();
    } else {
      clear(bodySlot);
      renderTabs();
    }
  }

  function syncAccount(profile) {
    const nextKey = profileKey(profile);
    if (nextKey !== lastAccountKey) {
      lastAccountKey = nextKey;
      resetState();
    } else {
      updateRoleBadge();
    }
  }

  function setVisible(show) {
    visible = Boolean(show);
    root.hidden = !visible;
    if (!visible && open) close();
    if (visible) requestAnimationFrame(clampAndApplyPosition);
  }

  function greetingForRole() {
    const prof = getProfile();
    if (prof && prof.active && prof.role === "admin") {
      return "Hey! I'm BIT. I can chat, explain admin tools, summarize open reports, group duplicates, draft a fix list, or draft a bug note to confirm and file.";
    }
    if (prof && prof.active) {
      return "Hey! I'm BIT. Ask how any feature works, chat casually, or tell me about a bug and tap Draft bug note.";
    }
    return "Hey! I'm BIT. Ask about public pages, how to log in, or just say hi. Found a bug? Describe it here or use the Report tab.";
  }

  function renderTabs() {
    clear(tabsRow);
    const prof = getProfile();
    const items = [
      ["ask", "Ask"],
      ["report", "Report"],
    ];
    if (prof && prof.active) items.push(["mine", "My reports"]);
    else if (activeTab === "mine") activeTab = "ask";

    for (const [k, label] of items) {
      tabsRow.appendChild(
        el("button", {
          type: "button",
          class: activeTab === k ? "active" : "",
          text: label,
          onClick: () => {
            activeTab = k;
            renderTabs();
            renderBody();
          },
        }),
      );
    }
  }

  function renderAskTab() {
    clear(bodySlot);
    const msgLog = el("div", { class: "help-msg-log", role: "log", "aria-live": "polite" });
    const errSlot = el("div");
    const input = el("input", {
      type: "text",
      class: "input small",
      maxlength: "600",
      placeholder: "Chat with BIT or describe a bug...",
      "aria-label": "Message BIT",
    });
    const sendBtn = el("button", { type: "submit", class: "btn btn-sm btn-primary", text: "Send" });

    const draftNoteBtn = el("button", {
      type: "button",
      class: "btn btn-sm",
      text: "Draft bug note from chat",
      disabled: history.filter((h) => h.role === "user").length === 0,
      onClick: async () => {
        if (drafting || history.length === 0) return;
        clear(errSlot);
        drafting = true;
        draftNoteBtn.disabled = true;
        draftNoteBtn.textContent = "Drafting...";
        try {
          const prof = getProfile();
          const res = await helpAction(
            { action: "draft_report", history: history.slice(-12), page: safeCurrentRoute() },
            { requireAuth: Boolean(prof && prof.active) },
          );
          const d = res?.draft;
          if (!d) throw new Error("Could not draft bug note.");
          pendingReportConfirm = {
            summary: d.title,
            details: `Steps: ${d.steps}\nWhat happened: ${d.happened}\nWhat I expected: ${d.expected}`,
            page: d.page || safeCurrentRoute(),
            device: d.device || "",
          };
          draft = {
            summary: d.title,
            did: d.steps,
            happened: d.happened,
            expected: d.expected,
          };
          activeTab = "report";
          renderTabs();
          renderBody();
        } catch (err) {
          errSlot.appendChild(alertBox(err.message || "Could not draft a bug note. Try the Report tab.", "error"));
        } finally {
          drafting = false;
          draftNoteBtn.textContent = "Draft bug note from chat";
          draftNoteBtn.disabled = history.filter((h) => h.role === "user").length === 0;
        }
      },
    });

    function drawLog() {
      clear(msgLog);
      if (history.length === 0) {
        msgLog.appendChild(
          el("div", {
            class: "help-bubble bot",
            text: greetingForRole(),
          }),
        );
      } else {
        for (const h of history) {
          msgLog.appendChild(
            el("div", {
              class: `help-bubble ${h.role === "user" ? "me" : "bot"}`,
              text: h.text,
            }),
          );
        }
      }
      msgLog.scrollTop = msgLog.scrollHeight;
      draftNoteBtn.disabled = drafting || history.filter((h) => h.role === "user").length === 0;
    }

    const form = el(
      "form",
      {
        class: "row",
        style: "flex-wrap: nowrap;",
        onSubmit: async (e) => {
          e.preventDefault();
          if (sending) return;
          const text = input.value.trim();
          if (!text) return;
          clear(errSlot);
          sending = true;
          sendBtn.disabled = true;
          input.value = "";
          const priorHistory = history.slice(-10);
          history.push({ role: "user", text });
          drawLog();

          try {
            const prof = getProfile();
            const res = await helpAction(
              { action: "chat", message: text, history: priorHistory },
              { requireAuth: Boolean(prof && prof.active) },
            );
            history.push({ role: "assistant", text: res.answer || "No reply available." });
            drawLog();
          } catch (err) {
            errSlot.appendChild(alertBox(err.message || "BIT is unavailable right now — use the Report tab anytime.", "error"));
          } finally {
            sending = false;
            sendBtn.disabled = false;
            input.focus();
          }
        },
      },
      input,
      sendBtn,
    );

    const actionsRow = el(
      "div",
      { class: "row", style: "gap: 0.35rem;" },
      draftNoteBtn,
      el("button", {
        type: "button",
        class: "btn btn-sm btn-ghost",
        text: "Manual report",
        onClick: () => {
          activeTab = "report";
          renderTabs();
          renderBody();
        },
      }),
    );

    bodySlot.appendChild(msgLog);
    bodySlot.appendChild(errSlot);
    bodySlot.appendChild(form);
    bodySlot.appendChild(actionsRow);
    drawLog();
  }

  function renderReportTab() {
    clear(bodySlot);
    const errSlot = el("div");

    if (pendingReportConfirm) {
      const confirmCard = el(
        "div",
        { class: "help-summary-box stack-sm" },
        el("strong", { text: "Confirm bug note" }),
        el("div", { class: "small", style: "font-weight: 600;", text: pendingReportConfirm.summary }),
        renderFormattedDetails(pendingReportConfirm.details),
        el("div", {
          class: "small dim",
          text: [
            `Page: ${pendingReportConfirm.page}`,
            pendingReportConfirm.device ? `Device: ${pendingReportConfirm.device}` : "",
          ].filter(Boolean).join(" · "),
        }),
        el("div", { class: "small dim", text: "Nothing is saved until you tap Confirm & Send report." }),
      );
      const sendBtn = el("button", {
        type: "button",
        class: "btn btn-sm btn-primary",
        text: "Confirm & Send report",
        onClick: async () => {
          sendBtn.disabled = true;
          clear(errSlot);
          try {
            const prof = getProfile();
            await helpAction(
              {
                action: "submit_report",
                summary: pendingReportConfirm.summary,
                details: pendingReportConfirm.details,
                page: pendingReportConfirm.page,
              },
              { requireAuth: Boolean(prof && prof.active) },
            );
            pendingReportConfirm = null;
            draft = { summary: "", did: "", happened: "", expected: "" };
            clear(bodySlot);
            bodySlot.appendChild(alertBox("Report filed! Thanks for helping improve the site.", "info"));
            bodySlot.appendChild(
              el("button", {
                type: "button",
                class: "btn btn-sm btn-ghost",
                text: "Send another report",
                onClick: renderReportTab,
              }),
            );
          } catch (err) {
            errSlot.appendChild(alertBox(err.message || "Could not send report.", "error"));
            sendBtn.disabled = false;
          }
        },
      });
      const editBtn = el("button", {
        type: "button",
        class: "btn btn-sm btn-ghost",
        text: "Edit",
        onClick: () => {
          pendingReportConfirm = null;
          renderReportTab();
        },
      });
      bodySlot.appendChild(errSlot);
      bodySlot.appendChild(confirmCard);
      bodySlot.appendChild(el("div", { class: "row" }, sendBtn, editBtn));
      return;
    }

    const summaryInput = el("input", {
      type: "text",
      class: "input small",
      maxlength: "160",
      required: true,
      value: draft.summary,
      placeholder: "Short title (e.g. Save button stuck)",
    });
    const didInput = el("textarea", {
      class: "textarea small",
      rows: "2",
      maxlength: "600",
      required: true,
      placeholder: "Steps / what did you do?",
    });
    didInput.value = draft.did;
    const happenedInput = el("textarea", {
      class: "textarea small",
      rows: "2",
      maxlength: "600",
      required: true,
      placeholder: "What happened?",
    });
    happenedInput.value = draft.happened;
    const expectedInput = el("textarea", {
      class: "textarea small",
      rows: "2",
      maxlength: "600",
      required: true,
      placeholder: "What did you expect?",
    });
    expectedInput.value = draft.expected;

    summaryInput.addEventListener("input", () => { draft.summary = summaryInput.value; });
    didInput.addEventListener("input", () => { draft.did = didInput.value; });
    happenedInput.addEventListener("input", () => { draft.happened = happenedInput.value; });
    expectedInput.addEventListener("input", () => { draft.expected = expectedInput.value; });

    const form = el(
      "form",
      {
        class: "stack-sm",
        onSubmit: (e) => {
          e.preventDefault();
          clear(errSlot);
          const summary = summaryInput.value.trim();
          const did = didInput.value.trim();
          const hap = happenedInput.value.trim();
          const exp = expectedInput.value.trim();
          if (
            !isMeaningfulReportText(summary, 4)
            || !isMeaningfulReportText(did, 4)
            || !isMeaningfulReportText(hap, 4)
            || !isMeaningfulReportText(exp, 4)
          ) {
            errSlot.appendChild(
              alertBox("Please describe the problem briefly in each field — entries like \"nothing\" or \"test\" can't be sent.", "error"),
            );
            return;
          }
          draft = { summary, did, happened: hap, expected: exp };
          pendingReportConfirm = {
            summary,
            details: `What I did: ${did}\nWhat happened: ${hap}\nWhat I expected: ${exp}`,
            page: safeCurrentRoute(),
          };
          renderReportTab();
        },
      },
      el("p", {
        class: "small dim",
        style: "margin: 0;",
        text: "Works even if AI chat is offline. Never include passwords or reset links.",
      }),
      errSlot,
      summaryInput,
      didInput,
      happenedInput,
      expectedInput,
      el("button", { type: "submit", class: "btn btn-sm btn-primary", text: "Review bug note" }),
    );
    bodySlot.appendChild(form);
  }

  async function renderMyReportsTab() {
    clear(bodySlot);
    bodySlot.appendChild(el("div", { class: "small muted", text: "Loading your reports..." }));
    try {
      const res = await helpAction({ action: "list_my_reports" }, { requireAuth: true });
      clear(bodySlot);
      const list = res?.reports || [];
      if (list.length === 0) {
        bodySlot.appendChild(el("div", { class: "small muted", text: "You haven't sent any reports yet." }));
        return;
      }
      const wrap = el("div", { class: "stack-sm", style: "max-height: 300px; overflow-y: auto;" });
      for (const r of list) {
        wrap.appendChild(
          el(
            "div",
            { class: "help-summary-box report-card stack-sm", style: "gap: 0.3rem;" },
            el(
              "div",
              { class: "row-between", style: "align-items: flex-start;" },
              el("strong", { class: "small report-title", text: r.summary }),
              el("span", {
                class: r.status === "fixed" ? "badge badge-cyan" : "badge",
                text: r.status,
              }),
            ),
            r.details ? renderFormattedDetails(r.details) : null,
            el(
              "div",
              { class: "report-meta small dim" },
              el("span", { text: `Page: ${r.page || "Home"}` }),
              r.device_type ? el("span", { text: `${r.device_type}/${r.browser_type || "?"}` }) : null,
              el("span", { text: new Date(r.created_at).toLocaleDateString() }),
            ),
          ),
        );
      }
      bodySlot.appendChild(wrap);
    } catch (err) {
      clear(bodySlot);
      bodySlot.appendChild(alertBox(err.message || "Could not load your reports.", "error"));
    }
  }

  function renderBody() {
    if (activeTab === "ask") renderAskTab();
    else if (activeTab === "report") renderReportTab();
    else renderMyReportsTab();
  }

  function onKey(e) {
    if (e.key === "Escape") close();
  }

  function openPanel() {
    if (suppressNextClick) {
      suppressNextClick = false;
      return;
    }
    syncAccount(getProfile());
    if (open) {
      close();
      return;
    }
    open = true;
    panel.hidden = false;
    fab.setAttribute("aria-expanded", "true");
    document.addEventListener("keydown", onKey);
    renderTabs();
    renderBody();
    requestAnimationFrame(positionPanelNearFab);
  }

  function close() {
    if (!open) return;
    open = false;
    panel.hidden = true;
    fab.setAttribute("aria-expanded", "false");
    document.removeEventListener("keydown", onKey);
  }

  fab.addEventListener("click", openPanel);
  updateRoleBadge();

  return {
    element: root,
    close,
    reset: resetState,
    syncAccount,
    setVisible,
  };
}
