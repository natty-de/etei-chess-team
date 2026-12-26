import { svgEl } from "./dom.js";

// Clean, high-contrast vector chess pieces styled via CSS variables.
// Built strictly with SVG DOM nodes (no innerHTML).

const PIECE_SHAPES = {
  p: [
    { tag: "circle", attrs: { cx: "22.5", cy: "14.5", r: "4.6" } },
    {
      tag: "path",
      attrs: {
        d: "M17.2 21.5c1.4-2.5 9.2-2.5 10.6 0l-1.3 4.8 4.2 7.2v2.2H14.3v-2.2l4.2-7.2-1.3-4.8z",
      },
    },
    { tag: "rect", attrs: { x: "11.5", y: "35.5", width: "22", height: "3.2", rx: "1.4" } },
  ],
  r: [
    {
      tag: "path",
      attrs: {
        d: "M12 10h4.5v3.5h3.5V10h5v3.5h3.5V10H33v6.8l-3.5 3.1v10.2l3.8 3.9v2H11.7v-2l3.8-3.9V19.9L12 16.8V10z",
      },
    },
    { tag: "line", attrs: { x1: "15.5", y1: "19.9", x2: "29.5", y2: "19.9", accent: true } },
    { tag: "line", attrs: { x1: "15.5", y1: "30.1", x2: "29.5", y2: "30.1", accent: true } },
    { tag: "rect", attrs: { x: "10.5", y: "35.8", width: "24", height: "3.2", rx: "1.4" } },
  ],
  n: [
    {
      tag: "path",
      attrs: {
        d: "M13.5 35.8c0-6 2.5-10.3 4.8-13.5l-4.2 1.2-2.1-3.1 4.6-6.2 1.4-4.5 3.2 2.4c3.6-1.2 8.2.2 10.2 3.8 2.2 3.9 2.4 10.3 1.4 19.9H13.5z",
      },
    },
    { tag: "circle", attrs: { cx: "18.8", cy: "16.8", r: "1.3", eye: true } },
    {
      tag: "path",
      attrs: { d: "M24.2 13.5c2.5 2.4 3.5 7.4 2.4 14.5", accent: true },
    },
    { tag: "rect", attrs: { x: "11", y: "35.8", width: "23", height: "3.2", rx: "1.4" } },
  ],
  b: [
    { tag: "circle", attrs: { cx: "22.5", cy: "9.5", r: "2.3" } },
    {
      tag: "path",
      attrs: {
        d: "M22.5 12c-4.7 3.7-6.8 8.3-6.2 13.6l3.2 3.6-3.8 4.4v2.2h13.6v-2.2l-3.8-4.4 3.2-3.6c.6-5.3-1.5-9.9-6.2-13.6z",
      },
    },
    { tag: "line", attrs: { x1: "22.5", y1: "17.5", x2: "22.5", y2: "24", accent: true } },
    { tag: "line", attrs: { x1: "19.3", y1: "20.7", x2: "25.7", y2: "20.7", accent: true } },
    { tag: "rect", attrs: { x: "11.5", y: "35.8", width: "22", height: "3.2", rx: "1.4" } },
  ],
  q: [
    { tag: "circle", attrs: { cx: "10", cy: "13", r: "2.1" } },
    { tag: "circle", attrs: { cx: "16.2", cy: "10.3", r: "2.1" } },
    { tag: "circle", attrs: { cx: "22.5", cy: "9", r: "2.2" } },
    { tag: "circle", attrs: { cx: "28.8", cy: "10.3", r: "2.1" } },
    { tag: "circle", attrs: { cx: "35", cy: "13", r: "2.1" } },
    {
      tag: "path",
      attrs: {
        d: "M10.8 15.2l4.4 10.6 1.5-13.4 4.2 12.8 1.6-14 1.6 14 4.2-12.8 1.5 13.4 4.4-10.6L31.4 31v4.8H13.6V31l-2.8-15.8z",
      },
    },
    { tag: "line", attrs: { x1: "13.6", y1: "31.2", x2: "31.4", y2: "31.2", accent: true } },
    { tag: "rect", attrs: { x: "11.2", y: "35.8", width: "22.6", height: "3.2", rx: "1.4" } },
  ],
  k: [
    { tag: "line", attrs: { x1: "22.5", y1: "6.5", x2: "22.5", y2: "14", cross: true } },
    { tag: "line", attrs: { x1: "18.8", y1: "9.8", x2: "26.2", y2: "9.8", cross: true } },
    {
      tag: "path",
      attrs: {
        d: "M14.5 29.8c-4.5-3.4-5.2-10-1-12.8 3.2-2.1 7-.2 9 3.2 2-3.4 5.8-5.3 9-3.2 4.2 2.8 3.5 9.4-1 12.8l1.2 6H13.3l1.2-6z",
      },
    },
    { tag: "line", attrs: { x1: "13.5", y1: "31.5", x2: "31.5", y2: "31.5", accent: true } },
    { tag: "rect", attrs: { x: "11.2", y: "35.8", width: "22.6", height: "3.2", rx: "1.4" } },
  ],
};

export function createPieceSvg(type, color, className = "piece-svg") {
  const isWhite = color === "w";
  const fill = isWhite ? "var(--piece-white-fill)" : "var(--piece-black-fill)";
  const stroke = isWhite ? "var(--piece-white-stroke)" : "var(--piece-black-stroke)";
  const accentStroke = isWhite ? "#1e3a46" : "var(--cyan-bright)";

  const svg = svgEl("svg", {
    viewBox: "0 0 45 45",
    class: className,
    "aria-hidden": "true",
    focusable: "false",
  });

  const shapes = PIECE_SHAPES[type];
  if (!shapes) return svg;

  for (const s of shapes) {
    const attrs = { ...s.attrs };
    const isAccent = attrs.accent;
    const isEye = attrs.eye;
    const isCross = attrs.cross;
    delete attrs.accent;
    delete attrs.eye;
    delete attrs.cross;

    if (isEye) {
      attrs.fill = stroke;
      attrs.stroke = "none";
    } else if (isCross) {
      attrs.stroke = isWhite ? stroke : accentStroke;
      attrs["stroke-width"] = "2.6";
      attrs["stroke-linecap"] = "round";
    } else if (isAccent) {
      attrs.fill = "none";
      attrs.stroke = accentStroke;
      attrs["stroke-width"] = "1.7";
      attrs["stroke-linecap"] = "round";
    } else {
      attrs.fill = fill;
      attrs.stroke = stroke;
      attrs["stroke-width"] = "1.8";
      attrs["stroke-linejoin"] = "round";
      attrs["stroke-linecap"] = "round";
    }
    svg.appendChild(svgEl(s.tag, attrs));
  }

  return svg;
}

export function createBrandMark() {
  const svg = svgEl("svg", {
    viewBox: "0 0 32 32",
    class: "brand-mark",
    "aria-hidden": "true",
  });
  svg.appendChild(
    svgEl("rect", {
      width: "32",
      height: "32",
      rx: "7",
      style: "fill: var(--cyan-soft); stroke: var(--cyan-deep); stroke-width: 1.5;",
    }),
  );
  svg.appendChild(svgEl("circle", { cx: "16", cy: "9.5", r: "3.3", style: "fill: var(--accent);" }));
  svg.appendChild(
    svgEl("path", {
      d: "M11.5 14.5h9l-1 4.2 3 6.3v2h-13v-2l3-6.3-1-4.2z",
      style: "fill: var(--accent);",
    }),
  );
  return svg;
}
