import { createChangePasswordCard, createRecoveryEmailCard } from "../account-security.js";
import { alertBox, clear, el } from "../dom.js";
import { createNavIcon } from "../icons.js";
import { saveMyPreferences, socialAction } from "../supabase.js";
import {
  ACCENT_PRESETS,
  BOARD_THEMES,
  DEFAULT_ACCENT_COLOR,
  DEFAULT_BOARD_THEME,
  applyTheme,
  loadLocalPrefs,
  saveLocalPrefs,
} from "../theme.js";

function createMiniBoardPreview(theme) {
  const grid = el("div", { class: "theme-mini-board", "aria-hidden": "true" });
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 4; c++) {
      const dark = (r + c) % 2 === 1;
      grid.appendChild(el("span", { style: `background: ${dark ? theme.dark : theme.light};` }));
    }
  }
  return grid;
}

export function renderSettings(container, { profile, currentPrefs, onPrefsChanged }) {
  clear(container);

  let prefs = { ...(currentPrefs || loadLocalPrefs()) };
  let activeSection = "theme"; // 'theme' | 'security' | 'help'

  const sections = [
    ["theme", "Theme"],
    ["security", "Security"],
    ["ai", "AI Coach Key"],
    ["help", "Help"],
  ];

  const msgSlot = el("div");
  const navSlot = el("div", { class: "settings-sidebar stack-sm" });
  const contentSlot = el("div", { class: "stack" });

  let saveTimer = null;
  async function persistPrefs(next, showToast = true) {
    prefs = applyTheme(saveLocalPrefs(next));
    if (onPrefsChanged) onPrefsChanged(prefs);
    if (!profile) {
      if (showToast) {
        clear(msgSlot);
        msgSlot.appendChild(alertBox("Saved in this browser.", "info"));
      }
      return;
    }
    if (saveTimer) window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(async () => {
      try {
        await saveMyPreferences(prefs);
        if (showToast) {
          clear(msgSlot);
          msgSlot.appendChild(alertBox("Saved to your account.", "info"));
        }
      } catch (err) {
        clear(msgSlot);
        msgSlot.appendChild(alertBox(err.message || "Could not save preferences.", "error"));
      }
    }, 150);
  }

  function renderThemeSection() {
    clear(contentSlot);
    const boardGrid = el("div", { class: "theme-board-grid" });
    const boardCards = new Map();
    function syncBoardSelection() {
      for (const [id, card] of boardCards.entries()) {
        const active = prefs.board_theme === id;
        card.classList.toggle("active", active);
        card.setAttribute("aria-pressed", String(active));
      }
    }
    for (const theme of Object.values(BOARD_THEMES)) {
      const card = el(
        "button",
        {
          type: "button",
          class: "theme-board-card",
          onClick: () => {
            persistPrefs({ ...prefs, board_theme: theme.id });
            syncBoardSelection();
          },
        },
        createMiniBoardPreview(theme),
        el("span", { class: "small", style: "font-weight: 600;", text: theme.name }),
      );
      boardCards.set(theme.id, card);
      boardGrid.appendChild(card);
    }
    syncBoardSelection();

    const colorInput = el("input", {
      type: "color",
      class: "color-picker",
      value: prefs.accent_color,
      "aria-label": "Custom accent color",
    });
    const hexLabel = el("span", { class: "small muted", text: prefs.accent_color });
    const presetBtns = new Map();
    function syncAccentSelection() {
      colorInput.value = prefs.accent_color;
      hexLabel.textContent = prefs.accent_color;
      for (const [hex, btn] of presetBtns.entries()) {
        const active = prefs.accent_color.toLowerCase() === hex.toLowerCase();
        btn.classList.toggle("active", active);
        btn.setAttribute("aria-pressed", String(active));
      }
    }
    const presetRow = el("div", { class: "accent-grid" });
    for (const preset of ACCENT_PRESETS) {
      const btn = el("button", {
        type: "button",
        class: "accent-swatch",
        title: preset.name,
        "aria-label": preset.name,
        style: `background: ${preset.hex};`,
        onClick: () => {
          persistPrefs({ ...prefs, accent_color: preset.hex });
          syncAccentSelection();
        },
      });
      presetBtns.set(preset.hex, btn);
      presetRow.appendChild(btn);
    }
    colorInput.addEventListener("input", () => {
      persistPrefs({ ...prefs, accent_color: colorInput.value }, false);
      syncAccentSelection();
    });
    syncAccentSelection();

    const resetBtn = el("button", {
      type: "button",
      class: "btn btn-sm btn-ghost",
      text: "Reset",
      onClick: () => {
        persistPrefs({ ...prefs, board_theme: DEFAULT_BOARD_THEME, accent_color: DEFAULT_ACCENT_COLOR });
        syncBoardSelection();
        syncAccentSelection();
      },
    });

    contentSlot.appendChild(
      el("section", { class: "card stack-sm" }, el("h2", { text: "Board theme" }), boardGrid),
    );
    contentSlot.appendChild(
      el(
        "section",
        { class: "card stack-sm" },
        el("div", { class: "row-between" }, el("h2", { text: "Accent color" }), resetBtn),
        presetRow,
        el("div", { class: "row", style: "margin-top: 0.35rem;" }, colorInput, hexLabel),
      ),
    );
  }

  function renderSecuritySection() {
    clear(contentSlot);
    if (profile) {
      contentSlot.appendChild(createChangePasswordCard());
      contentSlot.appendChild(createRecoveryEmailCard());
    } else {
      contentSlot.appendChild(
        el(
          "section",
          { class: "card stack-sm" },
          el("h2", { text: "Security" }),
          el("div", { class: "row" }, el("a", { href: "#/login", class: "btn btn-primary", text: "Log in" })),
        ),
      );
    }
  }

  function renderHelpSection() {
    clear(contentSlot);
    contentSlot.appendChild(
      el(
        "section",
        { class: "card stack-sm" },
        el("h2", { text: "Help & Credits" }),
        el("div", { class: "row" },
          el("a", { href: "#/credits", class: "btn btn-sm", text: "Credits & Licenses" }),
          el("a", { href: "#/analysis", class: "btn btn-sm btn-ghost", text: "Analysis board" }),
        ),
        el("p", { class: "small dim", style: "margin: 0;", text: "Tap the BIT icon on Home or Settings to ask questions or send a bug report." }),
      ),
    );
  }

  async function renderAiKeySection() {
    clear(contentSlot);
    if (!profile) {
      contentSlot.appendChild(
        el("section", { class: "card stack-sm" }, el("h2", { text: "AI Coach Key" }), el("a", { href: "#/login", class: "btn btn-primary btn-sm", text: "Log in" })),
      );
      return;
    }
    const card = el("section", { class: "card stack-sm" }, el("h2", { text: "AI Coach Key (Gemini)" }));
    const errSlot = el("div");
    let status = { has_key: false, key_hint: "", encryption_configured: true };
    try {
      status = await socialAction({ action: "get_ai_key_status" });
    } catch {}
    if (!status.encryption_configured) {
      card.appendChild(alertBox("Server secret COACH_KEY_SECRET is not configured yet.", "warn"));
    }
    if (status.has_key) {
      card.appendChild(
        el("div", { class: "report-details-box row-between" },
          el("span", { class: "small", text: `Saved key: ${status.key_hint}` }),
          el("span", { class: "badge badge-cyan", text: "Active" }),
        ),
      );
      card.appendChild(
        el("div", { class: "row" },
          el("button", {
            type: "button",
            class: "btn btn-sm btn-danger",
            text: "Delete key",
            onClick: async () => {
              await socialAction({ action: "delete_ai_key" });
              renderAiKeySection();
            },
          }),
          el("a", { href: "#/gemini-guide", class: "btn btn-sm btn-ghost", text: "How to get a key" }),
        ),
      );
    } else {
      const check18 = el("input", { type: "checkbox", id: "confirm-18-plus" });
      const keyInput = el("input", { type: "password", class: "input", placeholder: "Paste your Google Gemini API key", required: true });
      const saveBtn = el("button", { type: "submit", class: "btn btn-primary btn-sm", text: "Save encrypted key" });
      card.appendChild(errSlot);
      card.appendChild(
        el("form", {
          class: "stack-sm",
          onSubmit: async (e) => {
            e.preventDefault();
            clear(errSlot);
            if (!check18.checked) {
              errSlot.appendChild(alertBox("Confirm you are 18+ to add a Gemini API key.", "error"));
              return;
            }
            saveBtn.disabled = true;
            try {
              await socialAction({ action: "save_ai_key", api_key: keyInput.value.trim(), confirmed_18_plus: true });
              keyInput.value = "";
              renderAiKeySection();
            } catch (err) {
              errSlot.appendChild(alertBox(err.message || "Could not save key.", "error"));
              saveBtn.disabled = false;
            }
          },
        },
        el("label", { class: "row small", for: "confirm-18-plus", style: "gap: 0.45rem; cursor: pointer;" }, check18, el("span", { text: "I confirm I am 18 years of age or older." })),
        keyInput,
        el("div", { class: "row" }, saveBtn, el("a", { href: "#/gemini-guide", class: "btn btn-sm btn-ghost", text: "How to get a key" })),
        ),
      );
    }
    contentSlot.appendChild(card);
  }

  function renderSection() {
    clear(msgSlot);
    renderNav();
    if (activeSection === "theme") renderThemeSection();
    else if (activeSection === "security") renderSecuritySection();
    else if (activeSection === "ai") renderAiKeySection();
    else renderHelpSection();
  }

  function renderNav() {
    clear(navSlot);
    for (const [k, label] of sections) {
      navSlot.appendChild(
        el("button", {
          type: "button",
          class: `settings-nav-btn${activeSection === k ? " active" : ""}`,
          text: label,
          onClick: () => {
            activeSection = k;
            renderSection();
          },
        }),
      );
    }
  }

  function openMobileMenu() {
    const dRoot = document.getElementById("drawer-root") || document.body;
    clear(dRoot);
    const closePanel = () => clear(dRoot);
    const panel = el(
      "aside",
      { class: "drawer-panel", role: "dialog", "aria-label": "Settings menu" },
      el("div", { class: "row-between", style: "margin-bottom: 0.6rem;" }, el("strong", { text: "Settings" }), el("button", { type: "button", class: "icon-btn", "aria-label": "Close", onClick: closePanel }, createNavIcon("close", 18))),
      el(
        "div",
        { class: "stack-sm" },
        ...sections.map(([k, label]) =>
          el("button", {
            type: "button",
            class: `drawer-link${activeSection === k ? " drawer-primary" : ""}`,
            text: label,
            onClick: () => {
              closePanel();
              activeSection = k;
              renderSection();
            },
          }),
        ),
      ),
    );
    const backdrop = el("div", { class: "drawer-backdrop", onClick: (e) => { if (e.target === backdrop) closePanel(); } }, panel);
    dRoot.appendChild(backdrop);
  }

  const header = el(
    "div",
    { class: "row-between" },
    el("h1", { text: "Settings" }),
    el("button", {
      type: "button",
      class: "icon-btn settings-mobile-trigger",
      "aria-label": "Open settings menu",
      text: "☰",
      style: "font-size: 1.1rem;",
      onClick: openMobileMenu,
    }),
  );

  renderSection();

  container.appendChild(
    el(
      "div",
      { class: "stack" },
      header,
      msgSlot,
      el("div", { class: "settings-layout" }, navSlot, contentSlot),
    ),
  );
}
