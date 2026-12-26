// Safe plain-text + http/https link renderer using pure DOM nodes (ZERO innerHTML).

const URL_RE = /(https?:\/\/[^\s<>"'()]+)/gi;

function isSafeHttpUrl(raw) {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Appends `text` safely into `parent`, turning only valid http:// and https:// URLs
 * into clickable links that open safely in a new tab (`noopener noreferrer`).
 */
export function appendSafeLinkedText(parent, text) {
  const src = String(text ?? "");
  let lastIdx = 0;

  URL_RE.lastIndex = 0;
  let match;
  while ((match = URL_RE.exec(src)) !== null) {
    const start = match.index;
    if (start > lastIdx) {
      parent.appendChild(document.createTextNode(src.slice(lastIdx, start)));
    }

    // Strip trailing punctuation commonly attached to URLs in sentences
    let url = match[0];
    let trailing = "";
    while (url.length > 0 && /[.,!?;:]+$/.test(url)) {
      trailing = url.slice(-1) + trailing;
      url = url.slice(0, -1);
    }

    if (isSafeHttpUrl(url)) {
      const a = document.createElement("a");
      a.href = url;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.className = "chat-link";
      a.textContent = url;
      parent.appendChild(a);
    } else {
      parent.appendChild(document.createTextNode(url));
    }

    if (trailing) {
      parent.appendChild(document.createTextNode(trailing));
    }
    lastIdx = start + match[0].length;
  }

  if (lastIdx < src.length) {
    parent.appendChild(document.createTextNode(src.slice(lastIdx)));
  }
  return parent;
}
