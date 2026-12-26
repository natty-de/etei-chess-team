import { svgEl } from "./dom.js";

// Original high-contrast vector badges for all 10 Chess.com-style move labels.
// Built strictly via DOM SVG API (no innerHTML).

export const LABEL_META = {
  Brilliant: { color: "#06b6d4", bg: "#083344", text: "#ecfeff", short: "!!" },
  Great: { color: "#38bdf8", bg: "#0c2e44", text: "#f0f9ff", short: "!" },
  Best: { color: "#2dd4bf", bg: "#0c3532", text: "#f0fdfa", short: "★" },
  Excellent: { color: "#34d399", bg: "#0c3526", text: "#ecfdf5", short: "✓" },
  Good: { color: "#94a3b8", bg: "#1e293b", text: "#f1f5f9", short: "○" },
  Book: { color: "#d6b98c", bg: "#332615", text: "#fef3c7", short: "B" },
  Inaccuracy: { color: "#facc15", bg: "#3a3006", text: "#fefce8", short: "?!" },
  Mistake: { color: "#fb923c", bg: "#42210b", text: "#fff7ed", short: "?" },
  Miss: { color: "#f87171", bg: "#421616", text: "#fef2f2", short: "×" },
  Blunder: { color: "#ef4444", bg: "#450a0a", text: "#fef2f2", short: "??" },
};

export function createLabelIconSvg(label, size = 22) {
  const meta = LABEL_META[label] || LABEL_META.Good;
  const svg = svgEl("svg", {
    viewBox: "0 0 28 28",
    width: String(size),
    height: String(size),
    class: "label-icon-svg",
    "aria-label": label,
    role: "img",
  });

  // Solid circular badge with crisp dark border so it pops over any square or piece
  svg.appendChild(
    svgEl("circle", {
      cx: "14",
      cy: "14",
      r: "12.2",
      fill: meta.color,
      stroke: "#070b0f",
      "stroke-width": "2.2",
    }),
  );

  if (label === "Brilliant") {
    // Original bold double-exclamation with spark cut
    svg.appendChild(svgEl("rect", { x: "8.8", y: "6.4", width: "3.4", height: "10.2", rx: "1.5", fill: "#070b0f" }));
    svg.appendChild(svgEl("circle", { cx: "10.5", cy: "20.2", r: "2.0", fill: "#070b0f" }));
    svg.appendChild(svgEl("rect", { x: "15.8", y: "6.4", width: "3.4", height: "10.2", rx: "1.5", fill: "#070b0f" }));
    svg.appendChild(svgEl("circle", { cx: "17.5", cy: "20.2", r: "2.0", fill: "#070b0f" }));
  } else if (label === "Great") {
    svg.appendChild(svgEl("rect", { x: "12.1", y: "6.2", width: "3.8", height: "10.6", rx: "1.6", fill: "#070b0f" }));
    svg.appendChild(svgEl("circle", { cx: "14", cy: "20.3", r: "2.2", fill: "#070b0f" }));
  } else if (label === "Best") {
    // Crisp 5-point star
    svg.appendChild(
      svgEl("path", {
        d: "M14 5.8l2.5 5.1 5.6.8-4 4 .9 5.6L14 18.7l-5 2.6.9-5.6-4-4 5.6-.8L14 5.8z",
        fill: "#070b0f",
      }),
    );
  } else if (label === "Excellent") {
    // Crisp checkmark
    svg.appendChild(
      svgEl("path", {
        d: "M8.1 14.5l4.1 4.1 7.8-8.2",
        fill: "none",
        stroke: "#070b0f",
        "stroke-width": "3.1",
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
      }),
    );
  } else if (label === "Good") {
    // Clean solid dot / ring mark
    svg.appendChild(
      svgEl("path", {
        d: "M9.5 14.5l3.2 3.2 6.1-6.5",
        fill: "none",
        stroke: "#070b0f",
        "stroke-width": "2.6",
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
      }),
    );
  } else if (label === "Book") {
    // Original open-book glyph
    svg.appendChild(
      svgEl("path", {
        d: "M6.8 9.2c2.8-.6 5.2-.1 7.2 1.2 2-1.3 4.4-1.8 7.2-1.2v10.2c-2.8-.6-5.2-.1-7.2 1.2-2-1.3-4.4-1.8-7.2-1.2V9.2z",
        fill: "#070b0f",
      }),
    );
    svg.appendChild(
      svgEl("line", {
        x1: "14",
        y1: "10.6",
        x2: "14",
        y2: "20.2",
        stroke: meta.color,
        "stroke-width": "1.6",
      }),
    );
  } else if (label === "Inaccuracy") {
    const t = svgEl("text", {
      x: "14",
      y: "18.8",
      "text-anchor": "middle",
      "font-size": "13.5",
      "font-weight": "900",
      "font-family": "system-ui, sans-serif",
      fill: "#070b0f",
    });
    t.textContent = "?!";
    svg.appendChild(t);
  } else if (label === "Mistake") {
    const t = svgEl("text", {
      x: "14",
      y: "19.5",
      "text-anchor": "middle",
      "font-size": "17",
      "font-weight": "900",
      "font-family": "system-ui, sans-serif",
      fill: "#070b0f",
    });
    t.textContent = "?";
    svg.appendChild(t);
  } else if (label === "Miss") {
    // Crisp cross / missed-chance mark
    svg.appendChild(
      svgEl("path", {
        d: "M9.3 9.3l9.4 9.4M18.7 9.3l-9.4 9.4",
        stroke: "#fef2f2",
        "stroke-width": "3.1",
        "stroke-linecap": "round",
      }),
    );
  } else if (label === "Blunder") {
    const t = svgEl("text", {
      x: "14",
      y: "18.8",
      "text-anchor": "middle",
      "font-size": "13.5",
      "font-weight": "900",
      "font-family": "system-ui, sans-serif",
      fill: "#fef2f2",
    });
    t.textContent = "??";
    svg.appendChild(t);
  }

  return svg;
}

/**
 * Computes exact CSS percentage coordinates for the top-right corner of a board
 * square, respecting board orientation ('w' or 'b').
 */
export function squareCornerPercent(square, orientation = "w") {
  if (!square || square.length < 2) return null;
  const fileIdx = "abcdefgh".indexOf(square[0]);
  const rankIdx = Number(square[1]) - 1;
  if (fileIdx < 0 || rankIdx < 0 || rankIdx > 7) return null;

  const col = orientation === "b" ? 7 - fileIdx : fileIdx;
  const row = orientation === "b" ? rankIdx : 7 - rankIdx;

  // Returns percentage position of the square box (12.5% x 12.5%);
  // CSS places the badge cleanly at the top-right corner of that square.
  return {
    leftPct: col * 12.5,
    topPct: row * 12.5,
  };
}
