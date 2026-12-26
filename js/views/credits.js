import { clear, el } from "../dom.js";

export function renderCredits(container) {
  clear(container);
  container.appendChild(
    el(
      "div",
      { class: "card stack" },
      el("h1", { text: "Credits & Licenses" }),
      el("p", {
        class: "muted small",
        style: "margin: 0;",
        text: "This site uses the following open-source libraries and assets:",
      }),
      el(
        "div",
        { class: "stack-sm" },
        el(
          "div",
          { class: "card-tight" },
          el("strong", { text: "Chessground 10.5.0 (GPL-3.0-or-later)" }),
          el("p", {
            class: "small muted",
            style: "margin: 0.2rem 0 0;",
            text: "Lichess chessboard UI library, vendored in vendor/chessground/ with LICENSE.",
          }),
        ),
        el(
          "div",
          { class: "card-tight" },
          el("strong", { text: "Cburnett Chess Pieces" }),
          el("p", {
            class: "small muted",
            style: "margin: 0.2rem 0 0;",
            text: "Vector piece set by Colin M.L. Burnett (bundled in chessground.cburnett.css under GPL-3.0-or-later).",
          }),
        ),
        el(
          "div",
          { class: "card-tight" },
          el("strong", { text: "Stockfish 19.0.2 Lite Single-Threaded WASM (GPL-3.0)" }),
          el("p", {
            class: "small muted",
            style: "margin: 0.2rem 0 0;",
            text: "Chess engine running locally in your browser via Web Worker, vendored in vendor/stockfish/ with Copying.txt.",
          }),
        ),
        el(
          "div",
          { class: "card-tight" },
          el("strong", { text: "chess.js 1.4.0 (BSD-2-Clause) & Supabase JS 2.49.4 (MIT)" }),
          el("p", {
            class: "small muted",
            style: "margin: 0.2rem 0 0;",
            text: "Chess rules validation and backend client.",
          }),
        ),
        el(
          "div",
          { class: "card-tight" },
          el("strong", { text: "Lichess Chess Openings (CC0-1.0)" }),
          el("p", {
            class: "small muted",
            style: "margin: 0.2rem 0 0;",
            text: "3,865 ECO opening lines stored in vendor/openings/openings.json with LICENSE-CC0.txt.",
          }),
        ),
        el(
          "div",
          { class: "card-tight" },
          el("strong", { text: "Inter Font (OFL-1.1)" }),
          el("p", {
            class: "small muted",
            style: "margin: 0.2rem 0 0;",
            text: "Bundled locally in vendor/fonts/ for identical typography across browsers.",
          }),
        ),
        el(
          "div",
          { class: "card-tight" },
          el("strong", { text: "Move & Capture Sounds (CC0-1.0)" }),
          el("p", {
            class: "small muted",
            style: "margin: 0.2rem 0 0;",
            text: "Original procedural Web Audio API sound effects generated in js/sound.js.",
          }),
        ),
      ),
      el("a", { href: "#/", class: "btn btn-ghost", text: "Back to home" }),
    ),
  );
}
