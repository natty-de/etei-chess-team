import { el, svgEl } from "./dom.js";

// Original crisp 20x20 stroke SVG icons (no external icon fonts, zero innerHTML).

const ICON_PATHS = {
  home: [
    { tag: "path", attrs: { d: "M3 10.5L12 3l9 7.5" } },
    { tag: "path", attrs: { d: "M5 9.5V20h5v-6h4v6h5V9.5" } },
  ],
  play: [
    { tag: "circle", attrs: { cx: "12", cy: "12", r: "9" } },
    { tag: "polygon", attrs: { points: "10,8 16.5,12 10,16", fill: "currentColor", stroke: "none" } },
  ],
  computer: [
    { tag: "rect", attrs: { x: "3", y: "4", width: "18", height: "12", rx: "2" } },
    { tag: "line", attrs: { x1: "8", y1: "20", x2: "16", y2: "20" } },
    { tag: "line", attrs: { x1: "12", y1: "16", x2: "12", y2: "20" } },
  ],
  analysis: [
    { tag: "circle", attrs: { cx: "10.5", cy: "10.5", r: "6.5" } },
    { tag: "line", attrs: { x1: "15.5", y1: "15.5", x2: "20.5", y2: "20.5" } },
    { tag: "path", attrs: { d: "M7.5 12l2-2 1.8 1.6 2.5-3" } },
  ],
  admin: [
    { tag: "path", attrs: { d: "M12 3l7.5 3.5V12c0 4.8-3.3 8.1-7.5 9.5C7.8 20.1 4.5 16.8 4.5 12V6.5L12 3z" } },
    { tag: "path", attrs: { d: "M9 12.2l2 2 4-4.2" } },
  ],
  profile: [
    { tag: "circle", attrs: { cx: "12", cy: "8.2", r: "3.8" } },
    { tag: "path", attrs: { d: "M4.5 20c0-3.8 3.4-6.4 7.5-6.4s7.5 2.6 7.5 6.4" } },
  ],
  settings: [
    { tag: "circle", attrs: { cx: "12", cy: "12", r: "3" } },
    {
      tag: "path",
      attrs: {
        d: "M19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-1.8-.3 1.6 1.6 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.6 1.6 0 0 0-1-1.5 1.6 1.6 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.6 1.6 0 0 0 .3-1.8 1.6 1.6 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.6 1.6 0 0 0 1.5-1 1.6 1.6 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.6 1.6 0 0 0 1.8.3h.1a1.6 1.6 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.6 1.6 0 0 0 1 1.5 1.6 1.6 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0-.3 1.8v.1a1.6 1.6 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.5 1z",
      },
    },
  ],
  logout: [
    { tag: "path", attrs: { d: "M9 4H5a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h4" } },
    { tag: "polyline", attrs: { points: "16 17 21 12 16 7" } },
    { tag: "line", attrs: { x1: "21", y1: "12", x2: "9", y2: "12" } },
  ],
  login: [
    { tag: "path", attrs: { d: "M15 4h4a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-4" } },
    { tag: "polyline", attrs: { points: "10 17 15 12 10 7" } },
    { tag: "line", attrs: { x1: "15", y1: "12", x2: "3", y2: "12" } },
  ],
  close: [
    { tag: "line", attrs: { x1: "6", y1: "6", x2: "18", y2: "18" } },
    { tag: "line", attrs: { x1: "18", y1: "6", x2: "6", y2: "18" } },
  ],
  info: [
    { tag: "circle", attrs: { cx: "12", cy: "12", r: "9" } },
    { tag: "line", attrs: { x1: "12", y1: "11", x2: "12", y2: "16" } },
    { tag: "circle", attrs: { cx: "12", cy: "7.8", r: "0.8", fill: "currentColor", stroke: "none" } },
  ],
  backArrow: [
    { tag: "line", attrs: { x1: "19", y1: "12", x2: "5", y2: "12" } },
    { tag: "polyline", attrs: { points: "12 19 5 12 12 5" } },
  ],
  first: [
    { tag: "line", attrs: { x1: "6", y1: "5", x2: "6", y2: "19" } },
    { tag: "polygon", attrs: { points: "19,5 9,12 19,19", fill: "currentColor", stroke: "none" } },
  ],
  prev: [
    { tag: "polygon", attrs: { points: "16,5 7,12 16,19", fill: "currentColor", stroke: "none" } },
  ],
  next: [
    { tag: "polygon", attrs: { points: "8,5 17,12 8,19", fill: "currentColor", stroke: "none" } },
  ],
  last: [
    { tag: "polygon", attrs: { points: "5,5 15,12 5,19", fill: "currentColor", stroke: "none" } },
    { tag: "line", attrs: { x1: "18", y1: "5", x2: "18", y2: "19" } },
  ],
  playSolid: [
    { tag: "polygon", attrs: { points: "7,4.5 19.5,12 7,19.5", fill: "currentColor", stroke: "none" } },
  ],
  pauseSolid: [
    { tag: "rect", attrs: { x: "6", y: "5", width: "4.5", height: "14", rx: "1", fill: "currentColor", stroke: "none" } },
    { tag: "rect", attrs: { x: "13.5", y: "5", width: "4.5", height: "14", rx: "1", fill: "currentColor", stroke: "none" } },
  ],
};

export function createNavIcon(name, size = 20) {
  const svg = svgEl("svg", {
    viewBox: "0 0 24 24",
    width: String(size),
    height: String(size),
    class: "nav-icon-svg",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": "2",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "aria-hidden": "true",
    focusable: "false",
  });
  const nodes = ICON_PATHS[name] || [];
  for (const n of nodes) {
    svg.appendChild(svgEl(n.tag, n.attrs));
  }
  return svg;
}

/**
 * Accessible game outcome icons:
 * - win: green '+'
 * - loss: red '−'
 * - draw: grey '='
 */
export function createOutcomeIcon(kind) {
  const map = {
    win: { label: "Win", symbol: "+", cls: "outcome-win" },
    loss: { label: "Loss", symbol: "−", cls: "outcome-loss" },
    draw: { label: "Draw", symbol: "=", cls: "outcome-draw" },
  };
  const info = map[kind] || map.draw;
  return el("span", {
    class: `outcome-icon ${info.cls}`,
    role: "img",
    "aria-label": info.label,
    title: info.label,
    text: info.symbol,
  });
}
