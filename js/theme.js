// Theme manager: 6 board color sets + customizable accent color with automatic
// WCAG contrast adjustment so text remains readable on any chosen color.

export const DEFAULT_BOARD_THEME = "cyan";
export const DEFAULT_ACCENT_COLOR = "#22d3ee";
const PREFS_STORAGE_KEY = "chess_team_prefs_v3";

export const BOARD_THEMES = {
  cyan: {
    id: "cyan",
    name: "Cyan Slate",
    light: "#d7e7eb",
    dark: "#25414c",
    coordLight: "#163039",
    coordDark: "#d7e7eb",
  },
  classic: {
    id: "classic",
    name: "Classic Wood",
    light: "#f0d9b5",
    dark: "#b58863",
    coordLight: "#7c5432",
    coordDark: "#f7e8d0",
  },
  forest: {
    id: "forest",
    name: "Emerald",
    light: "#eeeed2",
    dark: "#769656",
    coordLight: "#4c6633",
    coordDark: "#f5f5dc",
  },
  ice: {
    id: "ice",
    name: "Arctic Blue",
    light: "#dee3e6",
    dark: "#5e829c",
    coordLight: "#334d61",
    coordDark: "#eef4f8",
  },
  graphite: {
    id: "graphite",
    name: "Mono",
    light: "#d4d4d8",
    dark: "#52525b",
    coordLight: "#27272a",
    coordDark: "#f4f4f5",
  },
  midnight: {
    id: "midnight",
    name: "Midnight",
    light: "#94a3b8",
    dark: "#1e293b",
    coordLight: "#0f172a",
    coordDark: "#e2e8f0",
  },
};

export const ACCENT_PRESETS = [
  { name: "Cyan", hex: "#22d3ee" },
  { name: "Sky", hex: "#38bdf8" },
  { name: "Emerald", hex: "#34d399" },
  { name: "Amber", hex: "#f59e0b" },
  { name: "Violet", hex: "#a78bfa" },
  { name: "Rose", hex: "#fb7185" },
];

function isValidHex(hex) {
  return typeof hex === "string" && /^#[0-9a-fA-F]{6}$/.test(hex.trim());
}

function hexToRgb(hex) {
  const clean = hex.replace("#", "");
  return {
    r: parseInt(clean.slice(0, 2), 16),
    g: parseInt(clean.slice(2, 4), 16),
    b: parseInt(clean.slice(4, 6), 16),
  };
}

function rgbToHex(r, g, b) {
  const clamp = (n) => Math.max(0, Math.min(255, Math.round(n)));
  return `#${[clamp(r), clamp(g), clamp(b)].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

function mixHex(aHex, bHex, weightB) {
  const a = hexToRgb(aHex);
  const b = hexToRgb(bHex);
  return rgbToHex(
    a.r + (b.r - a.r) * weightB,
    a.g + (b.g - a.g) * weightB,
    a.b + (b.b - a.b) * weightB,
  );
}

/**
 * WCAG 2.1 relative luminance for choosing readable foreground text.
 */
export function relativeLuminance(hex) {
  const { r, g, b } = hexToRgb(hex);
  const lin = [r, g, b].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
}

export function readableTextOn(bgHex) {
  const lum = relativeLuminance(bgHex);
  // Compare contrast against dark #070b0f vs white #ffffff
  const contrastDark = (lum + 0.05) / (relativeLuminance("#070b0f") + 0.05);
  const contrastLight = (relativeLuminance("#ffffff") + 0.05) / (lum + 0.05);
  return contrastDark >= contrastLight ? "#070b0f" : "#ffffff";
}

/**
 * Ensures accent text shown on dark card backgrounds (#121a23) stays clearly readable.
 */
export function readableAccentOnDark(hex) {
  const lum = relativeLuminance(hex);
  if (lum >= 0.22) return hex;
  // Brighten dark custom accent colors so links/labels stay legible on dark UI
  let out = hex;
  for (let i = 0; i < 6; i++) {
    out = mixHex(out, "#ffffff", 0.18);
    if (relativeLuminance(out) >= 0.28) return out;
  }
  return out;
}

export const DEFAULT_ENGINE_OPTIONS = {
  evalBar: true,
  bestMoveArrow: true,
  engine: true,
  moveLabels: true,
  sound: true,
  coordinates: true,
  legalMoveDots: true,
  capturedPieces: true,
};

export const DEFAULT_PLAY_OPTIONS = {
  premoves: false,
  sound: true,
  coordinates: true,
  legalMoveDots: true,
  pieceAnimation: true,
  autoQueen: false,
  moveConfirmation: false,
};

export function normalizeGameOptions(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const eng = src.engine && typeof src.engine === "object" ? src.engine : {};
  const play = src.play && typeof src.play === "object" ? src.play : {};

  const engineOut = {};
  for (const [k, def] of Object.entries(DEFAULT_ENGINE_OPTIONS)) {
    engineOut[k] = typeof eng[k] === "boolean" ? eng[k] : def;
  }
  const playOut = {};
  for (const [k, def] of Object.entries(DEFAULT_PLAY_OPTIONS)) {
    playOut[k] = typeof play[k] === "boolean" ? play[k] : def;
  }
  return { engine: engineOut, play: playOut };
}

export function normalizePrefs(raw) {
  const boardTheme = raw?.board_theme && BOARD_THEMES[raw.board_theme]
    ? raw.board_theme
    : DEFAULT_BOARD_THEME;
  const accentColor = isValidHex(raw?.accent_color)
    ? raw.accent_color.trim().toLowerCase()
    : DEFAULT_ACCENT_COLOR;
  return {
    board_theme: boardTheme,
    accent_color: accentColor,
    game_options: normalizeGameOptions(raw?.game_options),
  };
}

export function loadLocalPrefs() {
  try {
    const raw = window.localStorage.getItem(PREFS_STORAGE_KEY);
    if (!raw) return normalizePrefs(null);
    return normalizePrefs(JSON.parse(raw));
  } catch {
    return normalizePrefs(null);
  }
}

export function saveLocalPrefs(prefs) {
  const clean = normalizePrefs(prefs);
  try {
    window.localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(clean));
  } catch {
    // ignore storage errors
  }
  return clean;
}

export function applyTheme(prefs) {
  const clean = normalizePrefs(prefs);
  const root = document.documentElement;
  const board = BOARD_THEMES[clean.board_theme];
  const accent = clean.accent_color;
  const rgb = hexToRgb(accent);
  const bright = mixHex(accent, "#ffffff", 0.28);
  const deep = mixHex(accent, "#000000", 0.35);
  const soft = mixHex(accent, "#070b0f", 0.82);
  const onAccent = readableTextOn(accent);
  const accentText = readableAccentOnDark(accent);

  // Board variables
  root.style.setProperty("--sq-light", board.light);
  root.style.setProperty("--sq-dark", board.dark);
  root.style.setProperty("--sq-coord-light", board.coordLight);
  root.style.setProperty("--sq-coord-dark", board.coordDark);

  // Accent variables (mapped directly to existing --cyan* vars so whole app updates!)
  root.style.setProperty("--cyan", accentText);
  root.style.setProperty("--cyan-bright", bright);
  root.style.setProperty("--cyan-deep", deep);
  root.style.setProperty("--cyan-soft", soft);
  root.style.setProperty("--cyan-glow", `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.26)`);
  root.style.setProperty("--accent", accent);
  root.style.setProperty("--on-accent", onAccent);
  root.style.setProperty("--last-move-bg", `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.34)`);
  root.style.setProperty("--selected-bg", `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.56)`);
  root.style.setProperty("--dest-ring", `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.82)`);

  // Replace favicon node in <head> so Chromium/Firefox/Safari immediately drop cached cyan icon
  try {
    const encoded = encodeURIComponent(accent);
    const svgIcon = `data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='6' fill='%23070b0f'/%3E%3Cpath d='M16 5a3 3 0 1 1 0 6 3 3 0 0 1 0-6Zm-5 9h10l-1 4 3 7v2H9v-2l3-7-1-4Z' fill='${encoded}'/%3E%3C/svg%3E`;
    const oldIcons = document.querySelectorAll("link[rel*='icon']");
    for (const old of oldIcons) old.remove();
    const link = document.createElement("link");
    link.rel = "icon";
    link.type = "image/svg+xml";
    link.sizes = "any";
    link.href = svgIcon;
    document.head.appendChild(link);
  } catch {
    // ignore DOM errors in non-browser tests
  }

  return clean;
}
