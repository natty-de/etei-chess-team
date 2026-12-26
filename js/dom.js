const SVG_NS = "http://www.w3.org/2000/svg";

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === null || value === undefined || value === false) continue;
    if (key === "class") {
      node.className = value;
    } else if (key === "text") {
      node.textContent = String(value);
    } else if (key === "dataset" && typeof value === "object") {
      for (const [dk, dv] of Object.entries(value)) {
        if (dv !== undefined && dv !== null) {
          node.dataset[dk] = String(dv);
        }
      }
    } else if (key.startsWith("on") && typeof value === "function") {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (value === true) {
      node.setAttribute(key, "");
    } else {
      node.setAttribute(key, String(value));
    }
  }
  for (const child of children) {
    appendChildSafe(node, child);
  }
  return node;
}

function appendChildSafe(parent, child) {
  if (child === null || child === undefined || child === false) return;
  if (Array.isArray(child)) {
    for (const c of child) appendChildSafe(parent, c);
    return;
  }
  if (child instanceof Node) {
    parent.appendChild(child);
  } else {
    parent.appendChild(document.createTextNode(String(child)));
  }
}

export function svgEl(tag, attrs = {}, ...children) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === null || value === undefined) continue;
    node.setAttribute(key, String(value));
  }
  for (const child of children) {
    if (child) node.appendChild(child);
  }
  return node;
}

export function clear(node) {
  while (node.firstChild) {
    node.removeChild(node.firstChild);
  }
}

export function formatPoints(points) {
  const num = Number(points ?? 0);
  return Number.isInteger(num) ? String(num) : num.toFixed(1);
}

export function formatDate(iso) {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

export function formatDateTime(iso) {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function formatEndReason(reason) {
  const labels = {
    checkmate: "Checkmate",
    stalemate: "Stalemate",
    insufficient_material: "Insufficient material",
    threefold_repetition: "Threefold repetition",
    fifty_move_rule: "50-move rule",
    resignation: "Resignation",
    agreement: "Draw by agreement",
    result_only: "Result only",
    timeout: "Time out",
    timeout_draw: "Time out (draw — insufficient material)",
    aborted_agreement: "Aborted by agreement",
    aborted_timeout: "Aborted (24h inactive)",
    player_removed: "Cancelled (player removed)",
    discarded: "Discarded",
    expired: "Expired",
    rejected_by_opponent: "Rejected by opponent",
  };
  return labels[reason] || "";
}

export function formatTimeControl(initialMs, incrementMs) {
  if (initialMs === null || initialMs === undefined) return "";
  const mins = Math.round(initialMs / 60000);
  const inc = Math.round((incrementMs || 0) / 1000);
  return `${mins}+${inc}`;
}

export function formatClock(ms) {
  if (ms === null || ms === undefined) return "";
  const clamped = Math.max(0, ms);
  if (clamped < 20000) {
    const secs = Math.floor(clamped / 1000);
    const tenths = Math.floor((clamped % 1000) / 100);
    return `0:${String(secs).padStart(2, "0")}.${tenths}`;
  }
  const totalSec = Math.ceil(clamped / 1000);
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hours > 0) {
    return `${hours}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

export function formatResultLabel(result) {
  if (result === "1-0") return "White wins (1-0)";
  if (result === "0-1") return "Black wins (0-1)";
  if (result === "1/2-1/2") return "Draw (½-½)";
  return "No result";
}

export function shortResult(result) {
  if (result === "1/2-1/2") return "½-½";
  return result || "–";
}

export function formatMode(mode) {
  return mode === "board" ? "On board" : "Online";
}

let activeModalClose = null;

export function closeModal(value = null) {
  if (activeModalClose) {
    const fn = activeModalClose;
    activeModalClose = null;
    fn(value);
  } else {
    const root = document.getElementById("modal-root");
    if (root) clear(root);
  }
}

export function showModal({ title, message, bodyNode, buttons = [] }) {
  const root = document.getElementById("modal-root");
  if (activeModalClose) {
    const prev = activeModalClose;
    activeModalClose = null;
    prev(null);
  }
  clear(root);

  return new Promise((resolve) => {
    let settled = false;
    function close(value) {
      if (settled) return;
      settled = true;
      if (activeModalClose === close) activeModalClose = null;
      document.removeEventListener("keydown", onKey);
      clear(root);
      resolve(value);
    }

    activeModalClose = close;

    function onKey(e) {
      if (e.key === "Escape") close(null);
    }

    const buttonRow = el(
      "div",
      { class: "row", style: "margin-top: 1rem; justify-content: flex-end;" },
      ...buttons.map((b) =>
        el(
          "button",
          {
            type: "button",
            class: b.class || "btn",
            text: b.label,
            onClick: () => close(b.value),
          },
        ),
      ),
    );

    const card = el(
      "div",
      { class: "modal-card", role: "dialog", "aria-modal": "true" },
      title ? el("h2", { text: title, style: "margin-bottom: 0.45rem;" }) : null,
      message ? el("p", { class: "muted small", style: "margin: 0;", text: message }) : null,
      bodyNode || null,
      buttons.length ? buttonRow : null,
    );

    const backdrop = el(
      "div",
      {
        class: "modal-backdrop",
        onClick: (e) => {
          if (e.target === backdrop) close(null);
        },
      },
      card,
    );

    document.addEventListener("keydown", onKey);
    root.appendChild(backdrop);
  });
}

export function confirmDialog({ title, message, confirmLabel = "Confirm", danger = false }) {
  return showModal({
    title,
    message,
    buttons: [
      { label: "Cancel", value: false, class: "btn btn-ghost" },
      {
        label: confirmLabel,
        value: true,
        class: danger ? "btn btn-danger" : "btn btn-primary",
      },
    ],
  }).then((res) => res === true);
}

export function emptyState(text) {
  return el("div", { class: "empty-state", text });
}

export function loadingState(text = "Loading...") {
  return el("div", { class: "loading", text });
}

export function alertBox(text, kind = "info") {
  return el("div", { class: `alert alert-${kind}`, text });
}

/**
 * Scrolls ONLY inside `listEl` (never scrolls the page or window!).
 */
export function scrollListToItem(listEl, activeEl) {
  if (!listEl || !activeEl) return;
  const itemTop = activeEl.offsetTop - listEl.offsetTop;
  const itemBottom = itemTop + activeEl.offsetHeight;
  const viewTop = listEl.scrollTop;
  const viewBottom = viewTop + listEl.clientHeight;
  if (itemTop < viewTop) {
    listEl.scrollTop = Math.max(0, itemTop - 4);
  } else if (itemBottom > viewBottom) {
    listEl.scrollTop = itemBottom - listEl.clientHeight + 4;
  }
}
