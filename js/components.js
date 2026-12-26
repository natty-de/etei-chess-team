import { alertBox, el } from "./dom.js";
import { createNavIcon } from "./icons.js";
import { createPieceSvg } from "./pieces.js";
import { isMuted, toggleMuted } from "./sound.js";
import { fetchMyActiveGameId } from "./supabase.js";

/**
 * Clean icon-only replay button (no text, accessible aria-label & title).
 */
export function createReplayButton(iconName, label, onClick) {
  return el(
    "button",
    {
      type: "button",
      class: "btn btn-sm",
      "aria-label": label,
      title: label,
      onClick,
    },
    createNavIcon(iconName, 18),
  );
}

/**
 * Shared 5-button replay bar: [Start, Back, Play/Pause, Forward, End].
 * Plays slowly (~1.2s per move) from the current move, stopping cleanly at the end
 * or on any manual navigation.
 */
export function createReplayController({ getPly, getMaxPly, onStep, intervalMs = 1200 }) {
  let playing = false;
  let timer = null;

  const firstBtn = createReplayButton("first", "Start", () => {
    stop();
    onStep(0, true);
  });
  const prevBtn = createReplayButton("prev", "Back", () => {
    stop();
    onStep(-1, false);
  });
  const playBtn = el("button", {
    type: "button",
    class: "btn btn-sm",
    "aria-label": "Play",
    title: "Play",
    onClick: () => {
      if (playing) stop();
      else start();
    },
  });
  const nextBtn = createReplayButton("next", "Forward", () => {
    stop();
    onStep(1, false);
  });
  const endBtn = createReplayButton("last", "End", () => {
    stop();
    onStep(getMaxPly(), true);
  });

  function renderPlayIcon() {
    while (playBtn.firstChild) playBtn.removeChild(playBtn.firstChild);
    playBtn.appendChild(createNavIcon(playing ? "pauseSolid" : "playSolid", 18));
    playBtn.setAttribute("aria-label", playing ? "Pause" : "Play");
    playBtn.setAttribute("title", playing ? "Pause" : "Play");
    playBtn.classList.toggle("btn-primary", playing);
  }

  function stop() {
    if (!playing && !timer) return;
    playing = false;
    if (timer) {
      window.clearInterval(timer);
      timer = null;
    }
    renderPlayIcon();
  }

  function start() {
    const maxPly = getMaxPly();
    if (maxPly <= 0) return;
    if (getPly() >= maxPly) {
      onStep(0, true);
    }
    playing = true;
    renderPlayIcon();
    timer = window.setInterval(() => {
      const cur = getPly();
      const max = getMaxPly();
      if (cur >= max) {
        stop();
        return;
      }
      onStep(cur + 1, true);
      if (getPly() >= max) {
        stop();
      }
    }, intervalMs);
  }

  function syncButtons(curPly, maxPly) {
    firstBtn.disabled = curPly <= 0;
    prevBtn.disabled = curPly <= 0;
    playBtn.disabled = maxPly <= 0;
    nextBtn.disabled = curPly >= maxPly;
    endBtn.disabled = curPly >= maxPly;
    if (playing && curPly >= maxPly) {
      stop();
    }
  }

  renderPlayIcon();

  return {
    element: el("div", { class: "replay-controls" }, firstBtn, prevBtn, playBtn, nextBtn, endBtn),
    syncButtons,
    stop,
    isPlaying: () => playing,
    destroy: stop,
  };
}

/**
 * Renders grouped captured pieces (q, r, b, n, p) with `+N` material advantage.
 */
export function createCapturedStrip(capturedTypes, pieceColor, advantage) {
  const wrap = el("div", { class: "captured-strip" });
  if (Array.isArray(capturedTypes) && capturedTypes.length > 0) {
    for (const type of capturedTypes) {
      wrap.appendChild(createPieceSvg(type, pieceColor, "captured-piece-svg"));
    }
  }
  if (advantage > 0) {
    wrap.appendChild(el("span", { class: "material-adv", text: `+${advantage}` }));
  }
  return wrap;
}

export function createMuteButton() {
  const btn = el("button", {
    type: "button",
    class: "btn btn-sm btn-ghost",
    "aria-label": isMuted() ? "Unmute sounds" : "Mute sounds",
    text: isMuted() ? "Sound: Off" : "Sound: On",
  });
  btn.addEventListener("click", () => {
    const muted = toggleMuted();
    btn.textContent = muted ? "Sound: Off" : "Sound: On";
    btn.setAttribute("aria-label", muted ? "Unmute sounds" : "Mute sounds");
  });
  return btn;
}

export const TIME_PRESETS = [
  { key: "none", label: "No timer", initialMs: null, incrementMs: null },
  { key: "3+2", label: "3+2", initialMs: 3 * 60 * 1000, incrementMs: 2 * 1000 },
  { key: "5+0", label: "5+0", initialMs: 5 * 60 * 1000, incrementMs: 0 },
  { key: "10+0", label: "10+0", initialMs: 10 * 60 * 1000, incrementMs: 0 },
  { key: "15+10", label: "15+10", initialMs: 15 * 60 * 1000, incrementMs: 10 * 1000 },
  { key: "custom", label: "Custom", initialMs: null, incrementMs: null },
];

export function createTimeControlPicker(initialKey = "none") {
  let selectedKey = initialKey;
  const customRow = el("div", { class: "row", style: "margin-top: 0.4rem;" });
  const minInput = el("input", {
    type: "number",
    class: "input",
    min: "1",
    max: "180",
    step: "1",
    value: "10",
    style: "width: 90px;",
    "aria-label": "Minutes",
  });
  const incInput = el("input", {
    type: "number",
    class: "input",
    min: "0",
    max: "60",
    step: "1",
    value: "0",
    style: "width: 90px;",
    "aria-label": "Increment seconds",
  });
  customRow.appendChild(el("span", { class: "small muted", text: "Min:" }));
  customRow.appendChild(minInput);
  customRow.appendChild(el("span", { class: "small muted", text: "Inc (s):" }));
  customRow.appendChild(incInput);

  const chipRow = el("div", { class: "tc-grid" });
  const buttons = new Map();

  function syncUi() {
    for (const [k, btn] of buttons.entries()) {
      btn.classList.toggle("active", k === selectedKey);
    }
    customRow.hidden = selectedKey !== "custom";
  }

  for (const preset of TIME_PRESETS) {
    const btn = el("button", {
      type: "button",
      class: "tc-chip",
      text: preset.label,
      onClick: () => {
        selectedKey = preset.key;
        syncUi();
      },
    });
    buttons.set(preset.key, btn);
    chipRow.appendChild(btn);
  }

  syncUi();

  return {
    element: el("div", { class: "stack-sm" }, chipRow, customRow),
    getValue() {
      if (selectedKey === "none") return { time_initial_ms: null, time_increment_ms: null };
      if (selectedKey === "custom") {
        const mins = Math.max(1, Math.min(180, Math.round(Number(minInput.value) || 10)));
        const inc = Math.max(0, Math.min(60, Math.round(Number(incInput.value) || 0)));
        return {
          time_initial_ms: mins * 60 * 1000,
          time_increment_ms: inc * 1000,
        };
      }
      const p = TIME_PRESETS.find((t) => t.key === selectedKey);
      return {
        time_initial_ms: p?.initialMs ?? null,
        time_increment_ms: p?.incrementMs ?? null,
      };
    },
  };
}

/**
 * Checks whether the signed-in player has an active game.
 * Returns the active game ID if engine screens must be locked, otherwise null.
 */
export async function checkEngineLock(profile) {
  if (!profile || profile.role !== "player") return null;
  try {
    return await fetchMyActiveGameId(profile.id);
  } catch {
    return null;
  }
}

export function renderEngineLockedView(container, activeGameId, featureName) {
  container.appendChild(
    el(
      "div",
      { class: "card stack" },
      el("h1", { text: featureName }),
      alertBox(
        "Engine screens are locked while you have an active game. Finish your current game first to use the computer, review, or analysis board.",
        "warn",
      ),
      el(
        "div",
        { class: "row" },
        el("a", {
          href: `#/game/${activeGameId}`,
          class: "btn btn-primary",
          text: "Open active game",
        }),
        el("a", { href: "#/", class: "btn btn-ghost", text: "Back to home" }),
      ),
    ),
  );
}

export function createEvalBar() {
  const fill = el("div", { class: "eval-fill" });
  const label = el("span", { class: "eval-label", text: "0.0" });
  const bar = el("div", { class: "eval-bar", role: "meter", "aria-label": "Engine evaluation" }, fill, label);

  function update(whiteWinPct, text) {
    const pct = Math.max(2, Math.min(98, whiteWinPct));
    fill.style.width = `${pct}%`;
    label.textContent = text;
  }

  return { element: bar, update };
}

export function uciToMove(uci) {
  if (!uci || uci.length < 4) return null;
  return {
    from: uci.slice(0, 2),
    to: uci.slice(2, 4),
    promotion: uci.length >= 5 ? uci[4] : undefined,
  };
}

export function bestMoveArrow(uci, brush = "cyan") {
  const m = uciToMove(uci);
  if (!m) return [];
  return [{ orig: m.from, dest: m.to, brush }];
}
