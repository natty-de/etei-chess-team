import { el } from "./dom.js";
import { isConfigured } from "./config.js";
import { activityAction } from "./supabase.js";

// Lightweight batched activity logger.
// Never records passwords, typed text, chat contents, raw IP addresses, or URL tokens.

const FLUSH_INTERVAL_MS = 8000;
const MAX_BUFFER = 10;
const NOTICE_DISMISSED_KEY = "etei_activity_notice_ok";
const VISIT_KEY = "etei_activity_visit_sent";

let queue = [];
let flushTimer = null;
let lastPageView = "";
let profileGetter = () => null;
let initialized = false;

function safePage(raw) {
  const s = String(raw ?? window.location.hash ?? "#/").trim();
  const idx = s.indexOf("#");
  let hash = idx !== -1 ? s.slice(idx) : s;
  hash = hash.split("?")[0];
  hash = hash.replace(/(#\/(?:reset|confirm-email)\/).+$/i, "$1[redacted]");
  return hash.slice(0, 120) || "#/";
}

function getScreenSize() {
  const w = Math.round(window.innerWidth || screen.width || 0);
  const h = Math.round(window.innerHeight || screen.height || 0);
  if (w > 0 && h > 0) return `${w}x${h}`;
  return "";
}

async function flush() {
  if (!isConfigured() || queue.length === 0) return;
  const batch = queue.splice(0, 20);
  const prof = profileGetter();
  try {
    await activityAction(
      {
        action: "log_batch",
        screen_size: getScreenSize(),
        events: batch,
      },
      { requireAuth: Boolean(prof && prof.active) },
    );
  } catch {
    // Non-critical telemetry — silently drop on error or rate limit
  }
}

function scheduleFlush() {
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    flush();
  }, FLUSH_INTERVAL_MS);
}

export function logActivityEvent(eventType, { target = "", page = null } = {}) {
  if (!isConfigured()) return;
  const cleanPage = safePage(page);
  if (eventType === "page_view") {
    if (cleanPage === lastPageView) return;
    lastPageView = cleanPage;
  }
  queue.push({
    event_type: eventType,
    page: cleanPage,
    target: String(target || "").slice(0, 80),
  });
  if (queue.length >= MAX_BUFFER) {
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    flush();
  } else {
    scheduleFlush();
  }
}

export function initActivityTracker({ getProfile }) {
  profileGetter = getProfile;
  if (initialized) return;
  initialized = true;

  // Record one visit per browser session
  try {
    if (!window.sessionStorage.getItem(VISIT_KEY)) {
      window.sessionStorage.setItem(VISIT_KEY, "1");
      logActivityEvent("visit");
    }
  } catch {
    logActivityEvent("visit");
  }

  // Record key button/link clicks safely (explicit labels only — never typed inputs or chat bodies)
  document.addEventListener(
    "click",
    (e) => {
      const target = e.target?.closest?.("a[href], button[data-track]");
      if (!target) return;
      if (target.closest(".chat-messages") || target.closest(".chat-composer")) return;
      const trackLabel = target.getAttribute("data-track")
        || target.getAttribute("aria-label")
        || (target.tagName === "A" ? target.getAttribute("href") : "");
      if (!trackLabel) return;
      const clean = String(trackLabel)
        .replace(/#\/(?:reset|confirm-email)\/[^\s?#]+/gi, "#/auth/[redacted]")
        .split("?")[0]
        .trim()
        .slice(0, 60);
      if (clean) logActivityEvent("click", { target: clean });
    },
    { passive: true },
  );

  window.addEventListener("pagehide", () => flush());
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flush();
  });
}

// Short subtle notice shown to visitors about basic anonymous activity logging
export function createVisitorNotice() {
  try {
    if (window.localStorage.getItem(NOTICE_DISMISSED_KEY) === "1") return null;
  } catch {}
  const bar = el(
    "div",
    { class: "visitor-notice", role: "status" },
    el("span", {
      class: "small muted",
      text: "Basic visits and clicks are logged for team stats — never passwords, messages, or raw IP addresses.",
    }),
    el("button", {
      type: "button",
      class: "btn btn-sm btn-ghost",
      text: "Got it",
      onClick: () => {
        try { window.localStorage.setItem(NOTICE_DISMISSED_KEY, "1"); } catch {}
        bar.remove();
      },
    }),
  );
  return bar;
}
