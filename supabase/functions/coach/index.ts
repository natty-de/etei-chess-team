import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { Chess } from "https://esm.sh/chess.js@1.4.0";
import { corsHeaders, errorResponse, jsonResponse } from "../_shared/cors.ts";

const RATE_PER_MIN = 5;
const RATE_PER_DAY = 30;
const DEFAULT_SITE_DAILY_LIMIT = 300;
const MAX_QUESTION_LEN = 500;
const MAX_ROUNDS = 2;

interface EngineLine {
  score: string;
  pvSan: string[];
  depth: number;
}

interface VerifiedFacts {
  fen: string;
  beforeFen?: string | null;
  playedMoveSan?: string | null;
  moveHistorySan?: string[];
  moveLabel?: string | null;
  evalBefore?: string | null;
  evalAfter?: string | null;
  material?: string | null;
  turn?: string;
  topLines?: EngineLine[];
  beforeTopLines?: EngineLine[];
  threatLine?: EngineLine | null;
  whatIfResults?: Array<{
    requested: string;
    legal: boolean;
    error?: string;
    fen?: string;
    eval?: string;
    topLines?: EngineLine[];
  }>;
  weaknessStats?: Record<string, unknown> | null;
}

interface ChatTurn {
  role: "user" | "coach";
  text: string;
}

const SYSTEM_PROMPT = `You are a concise, friendly, honest chess coach inside a chess team app.
CRITICAL RULES:
1. Stockfish already calculated ALL chess facts below. NEVER calculate or invent moves yourself.
2. Only cite chess moves (SAN like e4, Nf3, Bxf7+, O-O) that appear verbatim in the provided facts, history, topLines, threatLine, or whatIfResults.
3. Never use raw markdown symbols like **, *, #, or backticks. Write clean plain English sentences only.
4. Keep answers short (2 to 4 sentences), clear, and encouraging.
5. If a move in whatIfResults has legal: false, repeat its exact error reason clearly.
6. Never mention player names, emails, or team/private chat messages.
7. If you aren't sure from the facts, say so honestly instead of guessing.
8. Only call request_engine_analysis if the user asks about a specific move NOT already in whatIfResults or topLines.`;

const SAN_TOKEN_RE = /\b(?:O-O-O|O-O|[KQRBN][a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?[+#]?|[a-h]x[a-h][1-8](?:=[QRBN])?[+#]?|[a-h][1-8](?:=[QRBN])?[+#]?)\b/g;

function normalizeSan(s: string): string {
  return String(s || "").replace(/[!?+#]+$/g, "").trim();
}

function stripMarkdown(text: string): string {
  return String(text ?? "")
    .replace(/\*\*(.*?)\*\*/g, "$1")
    .replace(/\*(.*?)\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*[-*]\s+/gm, "• ")
    .trim();
}

function collectAllowedSans(facts: VerifiedFacts): Set<string> {
  const allowed = new Set<string>();
  const add = (m?: string | null) => {
    if (!m) return;
    const norm = normalizeSan(m);
    if (norm) allowed.add(norm);
  };
  add(facts.playedMoveSan);
  for (const m of facts.moveHistorySan ?? []) add(m);
  for (const l of facts.topLines ?? []) {
    for (const m of l.pvSan ?? []) add(m);
  }
  for (const l of facts.beforeTopLines ?? []) {
    for (const m of l.pvSan ?? []) add(m);
  }
  for (const m of facts.threatLine?.pvSan ?? []) add(m);
  for (const wi of facts.whatIfResults ?? []) {
    if (wi.requested) add(wi.requested);
    for (const l of wi.topLines ?? []) {
      for (const m of l.pvSan ?? []) add(m);
    }
  }
  return allowed;
}

function findUnsupportedMoves(answerText: string, facts: VerifiedFacts): string[] {
  const allowed = collectAllowedSans(facts);
  const bad = new Set<string>();
  const matches = answerText.match(SAN_TOKEN_RE) ?? [];
  for (const raw of matches) {
    const norm = normalizeSan(raw);
    if (norm && !allowed.has(norm)) bad.add(raw);
  }
  return [...bad];
}

function buildVerifiedFallback(facts: VerifiedFacts, reasonNote: string): string {
  const parts: string[] = [];
  if (reasonNote) parts.push(reasonNote);
  if (facts.playedMoveSan && facts.moveLabel) {
    parts.push(`Played move: ${facts.playedMoveSan} (${facts.moveLabel}).`);
  }
  if (facts.evalBefore && facts.evalAfter) {
    parts.push(`Evaluation: ${facts.evalBefore} to ${facts.evalAfter} (White's side).`);
  } else if (facts.topLines?.[0]?.score) {
    parts.push(`Evaluation: ${facts.topLines[0].score} (White's side).`);
  }
  if (facts.beforeTopLines?.[0]?.pvSan?.length) {
    parts.push(`Best move before was ${facts.beforeTopLines[0].pvSan[0]} (line: ${facts.beforeTopLines[0].pvSan.slice(0, 5).join(" ")}).`);
  } else if (facts.topLines?.[0]?.pvSan?.length) {
    parts.push(`Top engine line: ${facts.topLines[0].pvSan.slice(0, 5).join(" ")}.`);
  }
  if (facts.threatLine?.pvSan?.length) {
    parts.push(`Main threat: ${facts.threatLine.pvSan.slice(0, 4).join(" ")}.`);
  }
  for (const wi of facts.whatIfResults ?? []) {
    if (!wi.legal) {
      parts.push(wi.error || `"${wi.requested}" is illegal here.`);
    } else if (wi.topLines?.[0]) {
      parts.push(`After ${wi.requested}: eval ${wi.eval || wi.topLines[0].score}, best reply line ${wi.topLines[0].pvSan.slice(0, 4).join(" ")}.`);
    }
  }
  return stripMarkdown(parts.join(" "));
}

function validateMovesFromFen(fen: string, movesSan: string[]): { legal: boolean; endFen?: string; cleanSans?: string[]; error?: string } {
  const c = new Chess();
  try {
    c.load(fen);
  } catch {
    return { legal: false, error: "Invalid FEN." };
  }
  const cleanSans: string[] = [];
  for (const m of movesSan.slice(0, 6)) {
    try {
      const res = c.move(String(m).trim());
      if (!res) return { legal: false, error: `"${m}" is not legal here.` };
      cleanSans.push(res.san);
    } catch {
      return { legal: false, error: `"${m}" is not legal here.` };
    }
  }
  return { legal: true, endFen: c.fen(), cleanSans };
}

function extractShowableLines(facts: VerifiedFacts): Array<{ label: string; fen: string; sanMoves: string[] }> {
  const out: Array<{ label: string; fen: string; sanMoves: string[] }> = [];
  if (facts.beforeFen && facts.beforeTopLines?.[0]?.pvSan?.length) {
    out.push({
      label: `Best: ${facts.beforeTopLines[0].pvSan[0]}`,
      fen: facts.beforeFen,
      sanMoves: facts.beforeTopLines[0].pvSan.slice(0, 6),
    });
  }
  if (facts.topLines?.[0]?.pvSan?.length) {
    out.push({
      label: `Top line (${facts.topLines[0].score})`,
      fen: facts.fen,
      sanMoves: facts.topLines[0].pvSan.slice(0, 6),
    });
  }
  if (facts.threatLine?.pvSan?.length) {
    const parts = facts.fen.split(" ");
    parts[1] = parts[1] === "w" ? "b" : "w";
    parts[3] = "-";
    out.push({
      label: "Threat line",
      fen: parts.join(" "),
      sanMoves: facts.threatLine.pvSan.slice(0, 5),
    });
  }
  for (const wi of facts.whatIfResults ?? []) {
    if (wi.legal && wi.fen && wi.topLines?.[0]?.pvSan?.length) {
      out.push({
        label: `After ${wi.requested}`,
        fen: wi.fen,
        sanMoves: wi.topLines[0].pvSan.slice(0, 5),
      });
    }
  }
  return out;
}

async function callGemini({
  apiKey,
  model,
  contents,
  systemText = SYSTEM_PROMPT,
  allowTools = false,
  maxTokens = 320,
}: {
  apiKey: string;
  model: string;
  contents: Array<{ role: string; parts: Array<{ text: string }> }>;
  systemText?: string;
  allowTools?: boolean;
  maxTokens?: number;
}) {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const body: Record<string, unknown> = {
    system_instruction: { parts: [{ text: systemText }] },
    contents,
    generationConfig: {
      temperature: 0.25,
      maxOutputTokens: maxTokens,
    },
  };

  if (allowTools) {
    body.tools = [
      {
        functionDeclarations: [
          {
            name: "request_engine_analysis",
            description: "Ask Stockfish to verify a specific alternative move or short move sequence from a FEN.",
            parameters: {
              type: "OBJECT",
              properties: {
                fen: { type: "STRING", description: "Starting FEN for the line" },
                moves_san: {
                  type: "ARRAY",
                  items: { type: "STRING" },
                  description: "1 to 4 SAN moves to test from that FEN",
                },
              },
              required: ["fen", "moves_san"],
            },
          },
        ],
      },
    ];
  }

  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
    },
    body: JSON.stringify(body),
  });

  let data: Record<string, unknown> = {};
  try {
    data = await res.json();
  } catch {
    // ignore
  }

  if (!res.ok) {
    const errObj = data?.error as { message?: string; status?: string } | undefined;
    const msg = errObj?.message || `Gemini request failed (${res.status})`;
    const isQuota = res.status === 429 || errObj?.status === "RESOURCE_EXHAUSTED";
    const isMissingModel = res.status === 404;
    return { ok: false as const, status: res.status, message: msg, isQuota, isMissingModel };
  }

  const candidates = (data.candidates as Array<{ content?: { parts?: Array<{ text?: string; functionCall?: { name: string; args?: Record<string, unknown> } }> } }>) ?? [];
  const firstParts = candidates[0]?.content?.parts ?? [];
  const toolCalls = firstParts.filter((p) => p.functionCall?.name === "request_engine_analysis").map((p) => p.functionCall!);
  const text = stripMarkdown(firstParts.map((p) => p.text || "").join(""));

  return { ok: true as const, toolCalls, text };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return errorResponse("Method not allowed.", 405);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const geminiKey = Deno.env.get("GEMINI_API_KEY") || "";
  const geminiModel = Deno.env.get("GEMINI_MODEL") || "gemini-2.5-flash";
  const siteDailyLimit = Math.max(20, Number(Deno.env.get("COACH_SITE_DAILY_LIMIT")) || DEFAULT_SITE_DAILY_LIMIT);

  if (!supabaseUrl || !supabaseAnonKey || !serviceRoleKey) {
    return errorResponse("Server is not configured.", 500);
  }

  const authHeader = req.headers.get("Authorization");
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return errorResponse("Please log in first.", 401);
  }
  const token = authHeader.slice(7).trim();

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return errorResponse("Invalid JSON body.", 400);
  }

  const authClient = createClient(supabaseUrl, supabaseAnonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: userData, error: authErr } = await authClient.auth.getUser(token);
  if (authErr || !userData?.user) {
    return errorResponse("Invalid or expired session. Please log in again.", 401);
  }
  const userId = userData.user.id;

  const { data: caller } = await admin
    .from("profiles")
    .select("id, role, active")
    .eq("id", userId)
    .maybeSingle();

  if (!caller || !caller.active) {
    return errorResponse("Active account required.", 403);
  }

  // Active-game lock for players (always locked during player-vs-player games)
  if (caller.role === "player") {
    const { data: activeGames } = await admin
      .from("games")
      .select("id")
      .eq("status", "active")
      .or(`white_id.eq.${userId},black_id.eq.${userId}`)
      .limit(1);
    if ((activeGames?.length ?? 0) > 0) {
      return errorResponse("AI Coach is locked while you have an active game.", 403);
    }
  }

  const action = typeof body.action === "string" ? body.action : "ask";

  async function checkAndRecordRateLimit(): Promise<Response | null> {
    const nowMs = Date.now();
    const minAgo = new Date(nowMs - 60 * 1000).toISOString();
    const dayAgo = new Date(nowMs - 24 * 60 * 60 * 1000).toISOString();
    const [minRes, dayRes, siteRes] = await Promise.all([
      admin.from("coach_usage").select("id", { count: "exact", head: true }).eq("user_id", userId).gte("created_at", minAgo),
      admin.from("coach_usage").select("id", { count: "exact", head: true }).eq("user_id", userId).gte("created_at", dayAgo),
      admin.from("coach_usage").select("id", { count: "exact", head: true }).gte("created_at", dayAgo),
    ]);
    if ((minRes.count ?? 0) >= RATE_PER_MIN) {
      return errorResponse(`Coach limit reached (${RATE_PER_MIN} requests per minute). Please wait a moment.`, 429);
    }
    if ((dayRes.count ?? 0) >= RATE_PER_DAY) {
      return errorResponse(`Daily Coach limit reached (${RATE_PER_DAY} requests per day). Try again tomorrow.`, 429);
    }
    if ((siteRes.count ?? 0) >= siteDailyLimit) {
      return errorResponse("Site-wide daily Coach limit reached. Please try again tomorrow.", 429);
    }
    await admin.from("coach_usage").insert({ user_id: userId });
    return null;
  }

  // ---- Action 1: Batch key-moment comments for Game Review (ONE request per game!) ----
  if (action === "batch_review") {
    const moments = Array.isArray(body.moments) ? body.moments.slice(0, 14) : [];
    const openingName = typeof body.openingName === "string" ? body.openingName.slice(0, 80) : "";
    const resultText = typeof body.result === "string" ? body.result.slice(0, 16) : "*";

    if (!geminiKey) {
      return jsonResponse({ comments: {}, summary: "", fallback: true, setup_required: true, model: geminiModel });
    }
    const rlErr = await checkAndRecordRateLimit();
    if (rlErr) return rlErr;

    const batchPrompt = [
      `Summarize this game in 1 short sentence (opening: ${openingName || "unknown"}, result: ${resultText}) and write 1 short plain-English comment (max 20 words, NO markdown, ONLY citing moves given) for each key moment.`,
      "Return ONLY valid JSON: {\"summary\": \"...\", \"comments\": {\"<ply>\": \"...\"}}",
      "KEY MOMENTS:",
      JSON.stringify(moments),
    ].join("\n");

    const g = await callGemini({
      apiKey: geminiKey,
      model: geminiModel,
      contents: [{ role: "user", parts: [{ text: batchPrompt }] }],
      allowTools: false,
      maxTokens: 600,
    });
    if (!g.ok) {
      return jsonResponse({ comments: {}, summary: "", fallback: true, quota_hit: g.isQuota, model: geminiModel });
    }
    try {
      const jsonMatch = g.text.match(/\{[\s\S]*\}/);
      const parsed = jsonMatch ? JSON.parse(jsonMatch[0]) : {};
      const cleanComments: Record<string, string> = {};
      if (parsed.comments && typeof parsed.comments === "object") {
        for (const [ply, txt] of Object.entries(parsed.comments)) {
          cleanComments[String(ply)] = stripMarkdown(String(txt || ""));
        }
      }
      return jsonResponse({
        summary: stripMarkdown(String(parsed.summary || "")),
        comments: cleanComments,
        fallback: false,
        model: geminiModel,
      });
    } catch {
      return jsonResponse({ comments: {}, summary: "", fallback: true, model: geminiModel });
    }
  }

  // ---- Action 2: Explain a player's computed My Coach weakness ----
  if (action === "explain_weakness") {
    const title = typeof body.title === "string" ? body.title.slice(0, 80) : "Weakness";
    const stats = body.stats && typeof body.stats === "object" ? body.stats : {};
    if (!geminiKey) {
      return jsonResponse({
        answer: `Coach AI is not connected yet (admin must set GEMINI_API_KEY). Counted data for "${title}": ${JSON.stringify(stats)}`,
        fallback: true,
        setup_required: true,
        model: geminiModel,
      });
    }
    const rlErr = await checkAndRecordRateLimit();
    if (rlErr) return rlErr;

    const p = `Explain this measured chess habit in 2 to 3 short encouraging sentences of plain English (NO markdown, NO invented moves, ONLY use the numbers provided) and give 1 practical training tip.\nArea: ${title}\nStats: ${JSON.stringify(stats)}`;
    const g = await callGemini({
      apiKey: geminiKey,
      model: geminiModel,
      contents: [{ role: "user", parts: [{ text: p }] }],
      allowTools: false,
      maxTokens: 220,
    });
    if (!g.ok) {
      return jsonResponse({
        answer: g.isQuota
          ? `Free Coach quota reached right now. Counted facts for ${title}: ${JSON.stringify(stats)}`
          : `Coach temporarily unavailable. Counted facts for ${title}: ${JSON.stringify(stats)}`,
        fallback: true,
        quota_hit: g.isQuota,
        model: geminiModel,
      });
    }
    return jsonResponse({ answer: stripMarkdown(g.text), fallback: false, model: geminiModel });
  }

  // ---- Action 3: Interactive Coach question (with conversation history & tool rounds) ----
  const question = typeof body.question === "string" ? body.question.trim() : "";
  const facts = (body.facts && typeof body.facts === "object" ? body.facts : null) as VerifiedFacts | null;
  const round = Number(body.round ?? 0);
  const rawHistory = Array.isArray(body.history) ? body.history : [];
  const history: ChatTurn[] = rawHistory
    .slice(-6)
    .filter((h) => h && (h.role === "user" || h.role === "coach") && typeof h.text === "string")
    .map((h) => ({ role: h.role, text: h.text.slice(0, 600) }));

  if (!question) return errorResponse("Question cannot be empty.");
  if (question.length > MAX_QUESTION_LEN) {
    return errorResponse(`Question must be ${MAX_QUESTION_LEN} characters or fewer.`);
  }
  if (!facts || typeof facts.fen !== "string") {
    return errorResponse("Missing verified position facts.");
  }

  try {
    new Chess(facts.fen);
  } catch {
    return errorResponse("Invalid FEN.");
  }

  const lines = extractShowableLines(facts);

  // If user asked about an illegal move (diagnosed deterministically in browser/chess.js),
  // answer immediately and precisely with zero hallucination risk!
  const illegalWi = Array.isArray(facts.whatIfResults)
    ? facts.whatIfResults.filter((w) => !w.legal)
    : [];
  if (illegalWi.length > 0 && question.length < 60 && /what if|could|can|instead|try|play/i.test(question)) {
    return jsonResponse({
      answer: stripMarkdown(illegalWi.map((w) => w.error || `"${w.requested}" is illegal here.`).join(" ")),
      lines,
      fallback: false,
      deterministic: true,
      model: "chess.js",
    });
  }

  if (!geminiKey) {
    return jsonResponse({
      answer: buildVerifiedFallback(
        facts,
        "Coach AI is not connected yet (admin must set GEMINI_API_KEY in Supabase secrets). Here are the verified Stockfish facts:",
      ),
      lines,
      fallback: true,
      setup_required: true,
      model: geminiModel,
    });
  }

  if (round === 0) {
    const rlErr = await checkAndRecordRateLimit();
    if (rlErr) return rlErr;
  }

  const sanitizedFacts: VerifiedFacts = {
    fen: facts.fen,
    beforeFen: facts.beforeFen || null,
    playedMoveSan: facts.playedMoveSan || null,
    moveHistorySan: Array.isArray(facts.moveHistorySan) ? facts.moveHistorySan.slice(-30) : [],
    moveLabel: facts.moveLabel || null,
    evalBefore: facts.evalBefore || null,
    evalAfter: facts.evalAfter || null,
    material: facts.material || null,
    turn: facts.turn || (facts.fen.split(" ")[1] === "b" ? "Black" : "White"),
    topLines: Array.isArray(facts.topLines) ? facts.topLines.slice(0, 3) : [],
    beforeTopLines: Array.isArray(facts.beforeTopLines) ? facts.beforeTopLines.slice(0, 3) : [],
    threatLine: facts.threatLine || null,
    whatIfResults: Array.isArray(facts.whatIfResults) ? facts.whatIfResults.slice(0, 4) : [],
  };

  // Build Gemini multi-turn contents using ONLY the recent part of THIS coach chat
  const contents: Array<{ role: string; parts: Array<{ text: string }> }> = [];
  for (const h of history) {
    contents.push({
      role: h.role === "coach" ? "model" : "user",
      parts: [{ text: h.text }],
    });
  }
  const userPrompt = [
    `USER QUESTION: ${question}`,
    "",
    "VERIFIED STOCKFISH FACTS (JSON):",
    JSON.stringify(sanitizedFacts),
  ].join("\n");
  contents.push({ role: "user", parts: [{ text: userPrompt }] });

  const allowTools = round < MAX_ROUNDS;
  const g1 = await callGemini({ apiKey: geminiKey, model: geminiModel, contents, allowTools });

  if (!g1.ok) {
    const note = g1.isQuota
      ? "The free AI Coach quota is reached right now — please try again later. Verified Stockfish facts:"
      : g1.isMissingModel
        ? `Configured GEMINI_MODEL ("${geminiModel}") was not found. Verified Stockfish facts:`
        : "The AI Coach is temporarily unavailable. Verified Stockfish facts:";
    return jsonResponse({
      answer: buildVerifiedFallback(sanitizedFacts, note),
      lines,
      fallback: true,
      quota_hit: g1.isQuota,
      model: geminiModel,
    });
  }

  if (allowTools && g1.toolCalls.length > 0) {
    const validatedCalls = [];
    for (const tc of g1.toolCalls.slice(0, 2)) {
      const fen = typeof tc.args?.fen === "string" ? tc.args.fen : sanitizedFacts.fen;
      const movesSan = Array.isArray(tc.args?.moves_san) ? tc.args.moves_san.map(String) : [];
      const check = validateMovesFromFen(fen, movesSan);
      validatedCalls.push({ fen, moves_san: movesSan, ...check });
    }
    return jsonResponse({
      needs_engine: true,
      calls: validatedCalls,
      round: round + 1,
      model: geminiModel,
    });
  }

  let candidateAnswer = stripMarkdown(g1.text);
  let badMoves = findUnsupportedMoves(candidateAnswer, sanitizedFacts);

  if (!candidateAnswer || badMoves.length > 0) {
    const feedback = !candidateAnswer
      ? "Give a short plain-English answer citing only moves present in the verified JSON. No markdown."
      : `Rewrite in plain English without markdown and remove unsupported moves (${badMoves.join(", ")}). Use ONLY moves from the JSON.`;
    const retryContents = [
      ...contents,
      { role: "user", parts: [{ text: `CORRECTION: ${feedback}` }] },
    ];
    const g2 = await callGemini({ apiKey: geminiKey, model: geminiModel, contents: retryContents, allowTools: false });
    if (g2.ok && g2.text) {
      const clean2 = stripMarkdown(g2.text);
      const bad2 = findUnsupportedMoves(clean2, sanitizedFacts);
      if (bad2.length === 0) {
        return jsonResponse({ answer: clean2, lines, fallback: false, retried: true, model: geminiModel });
      }
      badMoves = bad2;
    }
    return jsonResponse({
      answer: buildVerifiedFallback(
        sanitizedFacts,
        "I couldn't verify every move in the explanation, so here are the verified Stockfish facts only:",
      ),
      lines,
      fallback: true,
      unverified_filtered: badMoves,
      model: geminiModel,
    });
  }

  return jsonResponse({ answer: candidateAnswer, lines, fallback: false, model: geminiModel });
});
