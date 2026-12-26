import { createChangePasswordCard, createRecoveryEmailCard } from "../account-security.js";
import { alertBox, clear, el } from "../dom.js";
import { saveMyPreferences } from "../supabase.js";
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
      grid.appendChild(
        el("span", {
          style: `background: ${dark ? theme.dark : theme.light};`,
        }),
      );
    }
  }
  return grid;
}

export function renderSettings(container, { profile, currentPrefs, onPrefsChanged }) {
  clear(container);

  let prefs = { ...(currentPrefs || loadLocalPrefs()) };
  const root = el("div", { class: "stack" });
  root.appendChild(el("h1", { text: "Settings" }));

  const msgSlot = el("div");
  root.appendChild(msgSlot);

  let saveTimer = null;
  async function persistPrefs(next, showToast = true) {
    prefs = applyTheme(saveLocalPrefs(next));
    if (onPrefsChanged) onPrefsChanged(prefs);

    if (!profile) {
      if (showToast) {
        clear(msgSlot);
        msgSlot.appendChild(alertBox("Theme saved in this browser.", "info"));
      }
      return;
    }

    if (saveTimer) window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(async () => {
      try {
        await saveMyPreferences(prefs);
        if (showToast) {
          clear(msgSlot);
          msgSlot.appendChild(alertBox("Theme saved to your account (syncs across devices).", "info"));
        }
      } catch (err) {
        clear(msgSlot);
        msgSlot.appendChild(alertBox(err.message || "Could not sync theme to your account.", "error"));
      }
    }, 150);
  }

  // 1. Board theme picker (6 sets with miniature previews)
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

  root.appendChild(
    el(
      "section",
      { class: "card stack-sm" },
      el("h2", { text: "Board theme" }),
      el("p", {
        class: "small muted",
        style: "margin: 0;",
        text: profile
          ? "Saved to your account so it follows you to any device."
          : "Saved in your browser.",
      }),
      boardGrid,
    ),
  );

  // 2. Accent color picker (presets + custom color + reset to cyan)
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
    const btn = el(
      "button",
      {
        type: "button",
        class: "accent-chip",
        onClick: () => {
          persistPrefs({ ...prefs, accent_color: preset.hex });
          syncAccentSelection();
        },
      },
      el("span", { class: "accent-swatch", style: `background: ${preset.hex};` }),
      el("span", { class: "small", text: preset.name }),
    );
    presetBtns.set(preset.hex, btn);
    presetRow.appendChild(btn);
  }

  colorInput.addEventListener("input", () => {
    persistPrefs({ ...prefs, accent_color: colorInput.value }, false);
    syncAccentSelection();
  });
  colorInput.addEventListener("change", () => {
    persistPrefs({ ...prefs, accent_color: colorInput.value }, true);
    syncAccentSelection();
  });

  const resetBtn = el("button", {
    type: "button",
    class: "btn btn-sm btn-ghost",
    text: "Reset to cyan",
    onClick: () => {
      persistPrefs({ ...prefs, board_theme: DEFAULT_BOARD_THEME, accent_color: DEFAULT_ACCENT_COLOR });
      syncBoardSelection();
      syncAccentSelection();
    },
  });

  syncAccentSelection();

  root.appendChild(
    el(
      "section",
      { class: "card stack-sm" },
      el(
        "div",
        { class: "row-between" },
        el("h2", { text: "Accent color" }),
        resetBtn,
      ),
      el("p", {
        class: "small muted",
        style: "margin: 0;",
        text: "Text contrast adjusts automatically so buttons and links stay readable on any color.",
      }),
      presetRow,
      el(
        "div",
        { class: "row", style: "margin-top: 0.35rem;" },
        el("label", { class: "small muted", text: "Custom color:" }),
        colorInput,
        hexLabel,
        el("span", { class: "btn btn-sm btn-primary", style: "pointer-events: none;", text: "Preview" }),
      ),
    ),
  );

  // 3. Account security (logged in only: password change & recovery email)
  if (profile) {
    root.appendChild(createChangePasswordCard());
    root.appendChild(createRecoveryEmailCard());
  } else {
    root.appendChild(
      el(
        "section",
        { class: "card stack-sm" },
        el("h2", { text: "Account settings" }),
        el("p", {
          class: "small muted",
          style: "margin: 0;",
          text: "Log in to sync your theme across devices, change your password, or set a recovery email.",
        }),
        el("div", { class: "row" }, el("a", { href: "#/login", class: "btn btn-primary", text: "Log in" })),
      ),
    );
  }

  container.appendChild(root);
}
