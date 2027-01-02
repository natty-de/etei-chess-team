import { clear, el } from "../dom.js";

export function renderGeminiGuide(container) {
  clear(container);
  container.appendChild(
    el(
      "div",
      { class: "stack", style: "max-width: 640px; margin: 0 auto;" },
      el(
        "div",
        { class: "card stack-sm" },
        el("h1", { text: "Get a Gemini API key" }),
        el(
          "div",
          { class: "alert alert-warn" },
          "Google's Gemini API terms require users to be 18+ and restrict services likely to be accessed by under-18s.",
        ),
        el(
          "ol",
          { class: "stack-sm", style: "padding-left: 1.25rem; margin: 0.4rem 0;" },
          el("li", { text: "Go to Google AI Studio (aistudio.google.com) and sign in with your Google account." }),
          el("li", { text: "Click 'Get API key' in the left sidebar." }),
          el("li", { text: "Click 'Create API key' and copy the key." }),
          el("li", { text: "Open Settings → AI Coach Key, confirm you are 18+, paste your key, and save." }),
        ),
        el("p", { class: "small muted", style: "margin: 0;", text: "Your key is stored encrypted on the server and is never returned to the browser. You can delete it anytime." }),
        el("div", { class: "row" }, el("a", { href: "#/settings", class: "btn btn-primary btn-sm", text: "Back to Settings" })),
      ),
    ),
  );
}
