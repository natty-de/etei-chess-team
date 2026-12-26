import { el } from "./dom.js";
import { createNavIcon } from "./icons.js";
import { setMuted } from "./sound.js";
import { saveMyPreferences } from "./supabase.js";
import { loadLocalPrefs, normalizeGameOptions, saveLocalPrefs } from "./theme.js";

// Shared game options popover triggered by a gear icon.
// mode === "engine": Analysis, Review, and vs Computer options.
// mode === "play": Player-vs-player options (ZERO engine features!).

const ENGINE_ITEMS = [
  { key: "evalBar", label: "Eval bar" },
  { key: "bestMoveArrow", label: "Best-move arrow" },
  { key: "engine", label: "Engine" },
  { key: "moveLabels", label: "Move labels & icons" },
  { key: "sound", label: "Sound" },
  { key: "coordinates", label: "Coordinates" },
  { key: "legalMoveDots", label: "Legal-move dots" },
  { key: "capturedPieces", label: "Captured pieces" },
];

const PLAY_ITEMS = [
  { key: "premoves", label: "Premoves" },
  { key: "sound", label: "Sound" },
  { key: "coordinates", label: "Coordinates" },
  { key: "legalMoveDots", label: "Legal-move dots" },
  { key: "pieceAnimation", label: "Piece animation" },
  { key: "autoQueen", label: "Auto-queen" },
  { key: "moveConfirmation", label: "Move confirmation" },
];

let activeCloseFn = null;

export function getStoredGameOptions(mode) {
  const prefs = loadLocalPrefs();
  const normalized = normalizeGameOptions(prefs.game_options);
  return mode === "play" ? { ...normalized.play } : { ...normalized.engine };
}

export function persistGameOptions(mode, nextModeOpts, profile) {
  const prefs = loadLocalPrefs();
  const mergedGameOpts = normalizeGameOptions({
    ...prefs.game_options,
    [mode]: nextModeOpts,
  });
  const saved = saveLocalPrefs({
    ...prefs,
    game_options: mergedGameOpts,
  });

  // Keep global sound.js mute state aligned with the Sound switch
  if (typeof nextModeOpts.sound === "boolean") {
    setMuted(!nextModeOpts.sound);
  }

  if (profile) {
    saveMyPreferences({
      board_theme: saved.board_theme,
      accent_color: saved.accent_color,
      game_options: saved.game_options,
    }).catch(() => {
      // Keep local preference if offline
    });
  }
  return mergedGameOpts[mode];
}

export function createGameOptionsMenu({ mode = "engine", profile = null, onChange = null } = {}) {
  const items = mode === "play" ? PLAY_ITEMS : ENGINE_ITEMS;
  let opts = getStoredGameOptions(mode);
  let open = false;

  const anchor = el("div", { class: "options-anchor" });
  const btn = el(
    "button",
    {
      type: "button",
      class: "options-btn",
      "aria-label": mode === "play" ? "Game options" : "Board and engine options",
      title: mode === "play" ? "Game options" : "Board and engine options",
      "aria-expanded": "false",
    },
    createNavIcon("settings", 18),
  );

  const popover = el("div", {
    class: "options-popover",
    role: "dialog",
    "aria-label": mode === "play" ? "Play options" : "Study options",
    hidden: true,
  });
  popover.appendChild(
    el("div", {
      class: "options-popover-title",
      text: mode === "play" ? "Play options" : "Board & engine options",
    }),
  );

  const inputs = new Map();

  for (const item of items) {
    const input = el("input", {
      type: "checkbox",
      checked: Boolean(opts[item.key]),
      onChange: () => {
        opts = { ...opts, [item.key]: Boolean(input.checked) };
        persistGameOptions(mode, opts, profile);
        if (typeof onChange === "function") onChange({ ...opts });
      },
    });
    inputs.set(item.key, input);

    popover.appendChild(
      el(
        "label",
        { class: "option-row" },
        el("span", { text: item.label }),
        el("span", { class: "toggle-switch" }, input, el("span", { class: "toggle-slider" })),
      ),
    );
  }

  function close() {
    if (!open) return;
    open = false;
    popover.hidden = true;
    btn.setAttribute("aria-expanded", "false");
    document.removeEventListener("mousedown", onOutside);
    document.removeEventListener("keydown", onKey);
    if (activeCloseFn === close) activeCloseFn = null;
  }

  function onOutside(e) {
    if (!anchor.contains(e.target)) close();
  }

  function onKey(e) {
    if (e.key === "Escape") close();
  }

  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    if (open) {
      close();
      return;
    }
    if (activeCloseFn) activeCloseFn();
    // Refresh from storage in case another screen changed a shared option
    opts = getStoredGameOptions(mode);
    for (const [k, input] of inputs.entries()) {
      input.checked = Boolean(opts[k]);
    }
    open = true;
    popover.hidden = false;
    btn.setAttribute("aria-expanded", "true");
    activeCloseFn = close;
    document.addEventListener("mousedown", onOutside);
    document.addEventListener("keydown", onKey);
  });

  anchor.appendChild(btn);
  anchor.appendChild(popover);

  return {
    element: anchor,
    getOptions: () => ({ ...opts }),
    close,
  };
}
