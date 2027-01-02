import { svgEl } from "./dom.js";

// Original compact vector badges with chess.com-inspired move-label colors only.
// Site theme (cyan, black, white) is untouched. Built strictly via DOM SVG API.

export const LABEL_META = {
  Brilliant: { color: "#1baca6", bg: "#0d4a47", text: "#ffffff", short: "!!" },
  Great: { color: "#5c8bb0", bg: "#243b4e", text: "#ffffff", short: "!" },
  Best: { color: "#96bc4b", bg: "#3a4c18", text: "#ffffff", short: "★" },
  Excellent: { color: "#81b64c", bg: "#2f4719", text: "#ffffff", short: "✓" },
  Good: { color: "#96af8b", bg: "#384434", text: "#ffffff", short: "○" },
  Book: { color: "#a88865", bg: "#473726", text: "#ffffff", short: "B" },
  Inaccuracy: { color: "#f7c631", bg: "#5a4608", text: "#1f1802", short: "?!" },
  Mistake: { color: "#e58f2a", bg: "#58340b", text: "#ffffff", short: "?" },
  Miss: { color: "#ff7769", bg: "#5b201b", text: "#ffffff", short: "×" },
  Blunder: { color: "#ca3431", bg: "#4d1211", text: "#ffffff", short: "??" },
};

export function createLabelIconSvg(label, size = 18) {
  const meta = LABEL_META[label] || LABEL_META.Good;
  const fg = label === "Inaccuracy" ? "#1f1802" : "#ffffff";
  const svg = svgEl("svg", {
    viewBox: "0 0 24 24",
    width: String(size),
    height: String(size),
    class: "label-icon-svg",
    "aria-label": label,
    role: "img",
  });

  // Compact badge circle with crisp ring
  svg.appendChild(
    svgEl("circle", {
      cx: "12",
      cy: "12",
      r: "10.6",
      fill: meta.color,
      stroke: "#070b0f",
      "stroke-width": "1.6",
    }),
  );

  if (label === "Brilliant") {
    // Original sharp double-bang with tiny corner spark
    svg.appendChild(svgEl("rect", { x: "7.6", y: "5.4", width: "2.8", height: "8.8", rx: "1.2", fill: fg }));
    svg.appendChild(svgEl("circle", { cx: "9", cy: "17.2", r: "1.55", fill: fg }));
    svg.appendChild(svgEl("rect", { x: "13.6", y: "5.4", width: "2.8", height: "8.8", rx: "1.2", fill: fg }));
    svg.appendChild(svgEl("circle", { cx: "15", cy: "17.2", r: "1.55", fill: fg }));
  } else if (label === "Great") {
    svg.appendChild(svgEl("rect", { x: "10.4", y: "5.2", width: "3.2", height: "9.2", rx: "1.4", fill: fg }));
    svg.appendChild(svgEl("circle", { cx: "12", cy: "17.4", r: "1.7", fill: fg }));
  } else if (label === "Best") {
    svg.appendChild(
      svgEl("path", {
        d: "M12 4.8l2.1 4.4 4.8.7-3.5 3.4.8 4.8L12 15.8l-4.2 2.3.8-4.8-3.5-3.4 4.8-.7L12 4.8z",
        fill: fg,
      }),
    );
  } else if (label === "Excellent") {
    svg.appendChild(
      svgEl("path", {
        d: "M6.8 12.6l3.4 3.4 7-7.2",
        fill: "none",
        stroke: fg,
        "stroke-width": "2.6",
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
      }),
    );
  } else if (label === "Good") {
    svg.appendChild(
      svgEl("circle", {
        cx: "12",
        cy: "12",
        r: "4.6",
        fill: "none",
        stroke: fg,
        "stroke-width": "2.4",
      }),
    );
  } else if (label === "Book") {
    svg.appendChild(
      svgEl("path", {
        d: "M5.8 7.8c2.4-.5 4.4-.1 6.2 1 1.8-1.1 3.8-1.5 6.2-1v8.7c-2.4-.5-4.4-.1-6.2 1-1.8-1.1-3.8-1.5-6.2-1V7.8z",
        fill: fg,
      }),
    );
    svg.appendChild(svgEl("line", { x1: "12", y1: "9", x2: "12", y2: "17.2", stroke: meta.color, "stroke-width": "1.3" }));
  } else if (label === "Inaccuracy") {
    const t = svgEl("text", {
      x: "12",
      y: "16",
      "text-anchor": "middle",
      "font-size": "11.5",
      "font-weight": "900",
      "font-family": "system-ui, sans-serif",
      fill: fg,
    });
    t.textContent = "?!";
    svg.appendChild(t);
  } else if (label === "Mistake") {
    const t = svgEl("text", {
      x: "12",
      y: "16.5",
      "text-anchor": "middle",
      "font-size": "14.5",
      "font-weight": "900",
      "font-family": "system-ui, sans-serif",
      fill: fg,
    });
    t.textContent = "?";
    svg.appendChild(t);
  } else if (label === "Miss") {
    svg.appendChild(
      svgEl("path", {
        d: "M7.8 7.8l8.4 8.4M16.2 7.8l-8.4 8.4",
        stroke: fg,
        "stroke-width": "2.6",
        "stroke-linecap": "round",
      }),
    );
  } else if (label === "Blunder") {
    const t = svgEl("text", {
      x: "12",
      y: "16",
      "text-anchor": "middle",
      "font-size": "11.5",
      "font-weight": "900",
      "font-family": "system-ui, sans-serif",
      fill: fg,
    });
    t.textContent = "??";
    svg.appendChild(t);
  }

  return svg;
}

export function squareCornerPercent(square, orientation = "w") {
  if (!square || square.length < 2) return null;
  const fileIdx = "abcdefgh".indexOf(square[0]);
  const rankIdx = Number(square[1]) - 1;
  if (fileIdx < 0 || rankIdx < 0 || rankIdx > 7) return null;
  const col = orientation === "b" ? 7 - fileIdx : fileIdx;
  const row = orientation === "b" ? rankIdx : 7 - rankIdx;
  return { leftPct: col * 12.5, topPct: row * 12.5 };
}
