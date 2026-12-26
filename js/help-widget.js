import { alertBox, clear, el } from "./dom.js";
import { createNavIcon } from "./icons.js";
import { helpAction } from "./supabase.js";

// Floating BIT Help Assistant widget shown on every page for EVERYONE (including visitors).
// - Original theme-aware BIT icon (replaces "?").
// - Clears chat history and report draft on login, logout, or account switch.
// - Role-aware (role verified on the server: visitor / player / admin).
// - Plain Report form works even if Groq is down or out of quota.
// - Rejects empty or meaningless filler reports like "nothing".
// - Zero innerHTML anywhere (strictly textContent / DOM nodes).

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

export function createHelpWidget({ getProfile }) {
  let open = false;
  let activeTab = "ask"; // 'ask' | 'report' | 'mine'
  let history = []; // [{ role: 'user' | 'assistant', text }]
  let sending = false;
  let pendingReportConfirm = null;
  let draft = { summary: "", did: "", happened: "", expected: "" };
  let lastAccountKey = profileKey(getProfile());

  const roleBadge = el("span", { class: "badge badge-cyan small", text: "Visitor", style: "font-size: 0.68rem; padding: 0.1rem 0.42rem;" });

  const fab = el(
    "button",
    {
      type: "button",
      class: "help-fab",
      "aria-label": "Open BIT help assistant",
      title: "BIT",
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

  function updateRoleBadge() {
    const prof = getProfile();
    if (prof && prof.active && prof.role === "admin") roleBadge.textContent = "Admin";
    else if (prof && prof.active) roleBadge.textContent = "Player";
    else roleBadge.textContent = "Visitor";
  }

  function resetState() {
    history = [];
    sending = false;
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

  function greetingForRole() {
    const prof = getProfile();
    if (prof && prof.active && prof.role === "admin") {
      return "Hey! I'm BIT. I can chat, explain any admin tool, summarize open reports, group duplicates, or draft a fix list.";
    }
    if (prof && prof.active) {
      return "Hey! I'm BIT. Ask how any feature works, chat for a second, or switch to Report to flag a bug.";
    }
    return "Hey! I'm BIT. Ask about public pages, how to log in, or just say hi — or switch to Report to flag an issue.";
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
      placeholder: "Chat with BIT or ask for help...",
      "aria-label": "Message BIT",
    });
    const sendBtn = el("button", { type: "submit", class: "btn btn-sm btn-primary", text: "Send" });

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

    const switchReportBtn = el("button", {
      type: "button",
      class: "btn btn-sm btn-ghost",
      text: "Report a problem instead",
      onClick: () => {
        activeTab = "report";
        renderTabs();
        renderBody();
      },
    });

    bodySlot.appendChild(msgLog);
    bodySlot.appendChild(errSlot);
    bodySlot.appendChild(form);
    bodySlot.appendChild(switchReportBtn);
    drawLog();
  }

  function renderReportTab() {
    clear(bodySlot);
    const errSlot = el("div");
    const summaryInput = el("input", {
      type: "text",
      class: "input small",
      maxlength: "160",
      required: true,
      value: draft.summary,
      placeholder: "Short summary (e.g. Save button stuck)",
    });
    const didInput = el("textarea", {
      class: "textarea small",
      rows: "2",
      maxlength: "600",
      required: true,
      placeholder: "What did you do?",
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

    if (pendingReportConfirm) {
      const confirmCard = el(
        "div",
        { class: "help-summary-box stack-sm" },
        el("strong", { text: "Review your report" }),
        el("div", { class: "small", text: `Summary: ${pendingReportConfirm.summary}` }),
        el("div", { class: "small muted", style: "white-space: pre-wrap;", text: pendingReportConfirm.details }),
        el("div", { class: "small dim", text: `Page: ${pendingReportConfirm.page}` }),
        el("div", { class: "small dim", text: "Never include passwords or reset tokens." }),
      );
      const sendBtn = el("button", {
        type: "button",
        class: "btn btn-sm btn-primary",
        text: "Send report",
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
            bodySlot.appendChild(alertBox("Report sent! Thanks for letting us know.", "info"));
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
      el("button", { type: "submit", class: "btn btn-sm btn-primary", text: "Review summary" }),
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
      const wrap = el("div", { class: "stack-sm", style: "max-height: 280px; overflow-y: auto;" });
      for (const r of list) {
        wrap.appendChild(
          el(
            "div",
            { class: "help-summary-box stack-sm", style: "gap: 0.2rem;" },
            el(
              "div",
              { class: "row-between" },
              el("strong", { class: "small", text: r.summary }),
              el("span", {
                class: r.status === "fixed" ? "badge badge-cyan" : "badge",
                text: r.status,
              }),
            ),
            el("div", { class: "small dim", text: `${r.page || "Home"} · ${new Date(r.created_at).toLocaleDateString()}` }),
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

  const root = el("div", { class: "help-widget-root" }, panel, fab);
  return {
    element: root,
    close,
    reset: resetState,
    syncAccount,
  };
}
