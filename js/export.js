import { Chess } from "./chess-engine.js";
import { CONFIG } from "./config.js";
import { formatEndReason, formatTimeControl } from "./dom.js";

function escapePgnTag(value) {
  return String(value ?? "")
    .replace(/[\r\n]+/g, " ")
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .trim();
}

function formatPgnDate(iso) {
  const d = iso ? new Date(iso) : new Date();
  if (Number.isNaN(d.getTime())) return "????.??.??";
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}.${m}.${day}`;
}

function formatPgnTimeControl(initialMs, incrementMs) {
  if (initialMs === null || initialMs === undefined) return "-";
  const sec = Math.round(initialMs / 1000);
  const inc = Math.round((incrementMs || 0) / 1000);
  return `${sec}+${inc}`;
}

function cleanMovetext(pgn) {
  if (!pgn || !pgn.trim()) return "";
  try {
    const chess = new Chess();
    chess.loadPgn(pgn);
    const moves = chess.history();
    if (moves.length === 0) return "";
    const parts = [];
    for (let i = 0; i < moves.length; i += 2) {
      const n = Math.floor(i / 2) + 1;
      parts.push(`${n}. ${moves[i]}${moves[i + 1] ? ` ${moves[i + 1]}` : ""}`);
    }
    return parts.join(" ");
  } catch {
    return "";
  }
}

export function buildMoveListText(pgn) {
  return cleanMovetext(pgn);
}

export function buildGamePgn(game, whiteName, blackName) {
  const result = game.result || "*";
  const reason = formatEndReason(game.end_reason);
  const headers = [
    `[Event "${escapePgnTag(CONFIG.TEAM_NAME)}"]`,
    `[Site "${escapePgnTag(CONFIG.SITE_URL || window.location.origin)}"]`,
    `[Date "${formatPgnDate(game.finished_at || game.created_at)}"]`,
    `[White "${escapePgnTag(whiteName || "White")}"]`,
    `[Black "${escapePgnTag(blackName || "Black")}"]`,
    `[Result "${escapePgnTag(result)}"]`,
    `[TimeControl "${escapePgnTag(formatPgnTimeControl(game.time_initial_ms, game.time_increment_ms))}"]`,
  ];
  if (reason) {
    headers.push(`[Termination "${escapePgnTag(reason)}"]`);
  }
  if (game.edited_by_admin) {
    headers.push(`[Annotator "Edited by admin"]`);
  }

  const moves = cleanMovetext(game.pgn);
  const body = moves ? `${moves} ${result}` : result;
  return `${headers.join("\n")}\n\n${body}\n`;
}

export function buildAllGamesPgn(games, profilesMap) {
  return games
    .map((g) => {
      const w = g.white_id ? (profilesMap.get(g.white_id)?.display_name || "Deleted player") : "Deleted player";
      const b = g.black_id ? (profilesMap.get(g.black_id)?.display_name || "Deleted player") : "Deleted player";
      return buildGamePgn(g, w, b);
    })
    .join("\n");
}

/**
 * Prevent CSV formula injection (=, +, -, @, tab, CR) and quote per RFC 4180.
 */
function csvCell(raw) {
  let str = String(raw ?? "");
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function buildPlayerCsv(games, profilesMap) {
  const header = [
    "Date",
    "White",
    "Black",
    "Result",
    "Mode",
    "Time Control",
    "End Reason",
    "Edited By Admin",
    "Game ID",
    "PGN",
  ];
  const rows = [header.map(csvCell).join(",")];

  for (const g of games) {
    const w = g.white_id ? (profilesMap.get(g.white_id)?.display_name || "Deleted player") : "Deleted player";
    const b = g.black_id ? (profilesMap.get(g.black_id)?.display_name || "Deleted player") : "Deleted player";
    const date = (g.finished_at || g.created_at || "").slice(0, 10);
    const tc = formatTimeControl(g.time_initial_ms, g.time_increment_ms) || "No timer";
    const row = [
      date,
      w,
      b,
      g.result || "",
      g.mode === "board" ? "On board" : "Online",
      tc,
      formatEndReason(g.end_reason),
      g.edited_by_admin ? "Yes" : "No",
      g.id,
      cleanMovetext(g.pgn),
    ];
    rows.push(row.map(csvCell).join(","));
  }
  return `${rows.join("\r\n")}\r\n`;
}

export async function copyText(text) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below
    }
  }
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.focus();
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  document.body.removeChild(ta);
  return ok;
}

export function downloadFile(filename, content, mimeType = "text/plain;charset=utf-8") {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const UNICODE_PIECES = {
  wp: "♙", wn: "♘", wb: "♗", wr: "♖", wq: "♕", wk: "♔",
  bp: "♟", bn: "♞", bb: "♝", br: "♜", bq: "♛", bk: "♚",
};

/**
 * Renders the currently shown chess board position to a crisp PNG download.
 */
export async function downloadBoardPng({
  fen,
  orientation = "w",
  lastMove = null,
  whiteName = "White",
  blackName = "Black",
  result = "",
  filename = "chess-board.png",
}) {
  const size = 640;
  const sq = size / 8;
  const padTop = 52;
  const padBottom = 52;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size + padTop + padBottom;
  const ctx = canvas.getContext("2d");

  // Background
  ctx.fillStyle = "#070b0f";
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const topName = orientation === "w" ? `${blackName} (Black)` : `${whiteName} (White)`;
  const botName = orientation === "w" ? `${whiteName} (White)` : `${blackName} (Black)`;

  // Top & bottom bars
  ctx.fillStyle = "#f3f7fa";
  ctx.font = "bold 20px system-ui, -apple-system, sans-serif";
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.fillText(topName, 16, padTop / 2);
  ctx.fillText(botName, 16, padTop + size + padBottom / 2);

  if (result) {
    ctx.fillStyle = "#22d3ee";
    ctx.textAlign = "right";
    ctx.fillText(result, size - 16, padTop + size + padBottom / 2);
  }

  const chess = new Chess();
  try {
    chess.load(fen);
  } catch {
    // keep default
  }
  const board = chess.board();
  const files = "abcdefgh";

  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const boardRow = orientation === "w" ? r : 7 - r;
      const boardCol = orientation === "w" ? c : 7 - c;
      const squareName = `${files[boardCol]}${8 - boardRow}`;
      const isDark = (boardRow + boardCol) % 2 === 1;

      ctx.fillStyle = isDark ? "#25414c" : "#d7e7eb";
      ctx.fillRect(c * sq, padTop + r * sq, sq, sq);

      if (lastMove && (lastMove.from === squareName || lastMove.to === squareName)) {
        ctx.fillStyle = "rgba(34, 211, 238, 0.42)";
        ctx.fillRect(c * sq, padTop + r * sq, sq, sq);
      }

      // Coordinates
      ctx.font = "bold 11px system-ui, sans-serif";
      ctx.fillStyle = isDark ? "#d7e7eb" : "#163039";
      if (c === 0) {
        ctx.textAlign = "left";
        ctx.textBaseline = "top";
        ctx.fillText(String(8 - boardRow), c * sq + 4, padTop + r * sq + 3);
      }
      if (r === 7) {
        ctx.textAlign = "right";
        ctx.textBaseline = "bottom";
        ctx.fillText(files[boardCol], (c + 1) * sq - 4, padTop + (r + 1) * sq - 2);
      }

      const piece = board[boardRow][boardCol];
      if (piece) {
        const glyph = UNICODE_PIECES[`${piece.color}${piece.type}`];
        ctx.font = `${Math.round(sq * 0.78)}px "Segoe UI Symbol", "DejaVu Sans", "Noto Sans Symbols 2", serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        const cx = c * sq + sq / 2;
        const cy = padTop + r * sq + sq / 2 + 2;
        if (piece.color === "w") {
          ctx.lineWidth = 3;
          ctx.strokeStyle = "#0b141a";
          ctx.strokeText(glyph, cx, cy);
          ctx.fillStyle = "#ffffff";
          ctx.fillText(glyph, cx, cy);
        } else {
          ctx.lineWidth = 2;
          ctx.strokeStyle = "#67e8f9";
          ctx.strokeText(glyph, cx, cy);
          ctx.fillStyle = "#0d151c";
          ctx.fillText(glyph, cx, cy);
        }
      }
    }
  }

  canvas.toBlob((blob) => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, "image/png");
}
