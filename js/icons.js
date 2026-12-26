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
  players: [
    { tag: "circle", attrs: { cx: "9", cy: "8", r: "3.3" } },
    { tag: "path", attrs: { d: "M3 19.5c0-3.2 2.7-5.5 6-5.5s6 2.3 6 5.5" } },
    { tag: "circle", attrs: { cx: "16.8", cy: "9.2", r: "2.5" } },
    { tag: "path", attrs: { d: "M15.8 14.3c2.8.3 5.2 2.2 5.2 5.2" } },
  ],
  chat: [
    { tag: "path", attrs: { d: "M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H10l-4.5 4v-4H6.5A2.5 2.5 0 0 1 4 13.5v-8z" } },
  ],
  send: [
    { tag: "line", attrs: { x1: "22", y1: "2", x2: "11", y2: "13" } },
    { tag: "polygon", attrs: { points: "22 2 15 22 11 13 2 9 22 2" } },
  ],
  trash: [
    { tag: "polyline", attrs: { points: "3 6 5 6 21 6" } },
    { tag: "path", attrs: { d: "M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2" } },
    { tag: "path", attrs: { d: "M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" } },
  ],
  edit: [
    { tag: "path", attrs: { d: "M12 20h9" } },
    { tag: "path", attrs: { d: "M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" } },
  ],
  coach: [
    { tag: "path", attrs: { d: "M12 3a6 6 0 0 0-3.8 10.6c.7.6 1.1 1.4 1.2 2.4h5.2c.1-1 .5-1.8 1.2-2.4A6 6 0 0 0 12 3z" } },
    { tag: "line", attrs: { x1: "9.5", y1: "19", x2: "14.5", y2: "19" } },
    { tag: "line", attrs: { x1: "10.5", y1: "22", x2: "13.5", y2: "22" } },
  ],
  // Original BIT assistant emblem: friendly pixel-spark bot badge
  bit: [
    { tag: "line", attrs: { x1: "12", y1: "2.8", x2: "12", y2: "5.5" } },
    { tag: "rect", attrs: { x: "10.6", y: "1.6", width: "2.8", height: "2.8", rx: "0.7", fill: "currentColor", stroke: "none" } },
    { tag: "rect", attrs: { x: "4", y: "6", width: "16", height: "11.5", rx: "4.2" } },
    { tag: "path", attrs: { d: "M8.5 17.5L6.5 21l4.6-3.5" } },
    { tag: "rect", attrs: { x: "8.2", y: "10.2", width: "2.2", height: "2.8", rx: "0.9", fill: "currentColor", stroke: "none" } },
    { tag: "rect", attrs: { x: "13.6", y: "10.2", width: "2.2", height: "2.8", rx: "0.9", fill: "currentColor", stroke: "none" } },
    { tag: "path", attrs: { d: "M10.4 14.7c1 .7 2.2.7 3.2 0" } },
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
