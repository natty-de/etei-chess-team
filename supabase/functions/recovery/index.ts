import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { corsHeaders, errorResponse, jsonResponse } from "../_shared/cors.ts";
import { sendGmailSmtp } from "../_shared/smtp.ts";

const USERNAME_RE = /^[a-z0-9_]{3,24}$/;
const GMAIL_RE = /^[a-z0-9._%+-]+@(gmail\.com|googlemail\.com)$/i;
const RESET_TTL_MS = 30 * 60 * 1000;
const CONFIRM_TTL_MS = 24 * 60 * 60 * 1000;
const RATE_WINDOW_MS = 60 * 60 * 1000;
const GENERIC_RESET_MSG =
  "If that account has a confirmed recovery email, a password reset link has been sent.";

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function generateToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return toBase64Url(bytes);
}

async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const hash = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function buildSiteUrl(): string {
  const raw = Deno.env.get("SITE_URL") || "https://natty-de.github.io/etei-chess-team/";
  return raw.endsWith("/") ? raw : `${raw}/`;
}

function getClientIp(req: Request): string {
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0].trim();
  return req.headers.get("cf-connecting-ip") || "unknown";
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
  const smtpUser = Deno.env.get("GMAIL_SMTP_USER") || "";
  const smtpPass = Deno.env.get("GMAIL_APP_PASSWORD") || "";

  if (!supabaseUrl || !supabaseAnonKey || !serviceRoleKey) {
    return errorResponse("Server is not configured.", 500);
  }

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const authClient = createClient(supabaseUrl, supabaseAnonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return errorResponse("Invalid JSON body.", 400);
  }

  const action = typeof body.action === "string" ? body.action : "";

  async function isRateLimited(scope: string, rawKey: string, maxCount: number): Promise<boolean> {
    const keyHash = await sha256Hex(`${scope}:${rawKey}`);
    const sinceIso = new Date(Date.now() - RATE_WINDOW_MS).toISOString();

    const { count, error } = await admin
      .from("email_rate_limits")
      .select("id", { count: "exact", head: true })
      .eq("scope", scope)
      .eq("key_hash", keyHash)
      .gte("created_at", sinceIso);

    if (error) return false;
    if ((count ?? 0) >= maxCount) return true;

    await admin.from("email_rate_limits").insert({ scope, key_hash: keyHash });
    return false;
  }

  async function requireSignedInUser() {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return { error: errorResponse("Please log in first.", 401) };
    }
    const token = authHeader.slice(7).trim();
    const { data: userData, error: authError } = await authClient.auth.getUser(token);
    if (authError || !userData?.user) {
      return { error: errorResponse("Invalid or expired session. Please log in again.", 401) };
    }
    const { data: profile } = await admin
      .from("profiles")
      .select("id, username, display_name, role, active")
      .eq("id", userData.user.id)
      .maybeSingle();

    if (!profile || !profile.active) {
      return { error: errorResponse("Your account is not active.", 403) };
    }
    return { user: userData.user, profile };
  }

  function smtpConfigured(): boolean {
    return smtpUser.trim().length > 0 && smtpPass.trim().length > 0;
  }

  try {
    switch (action) {
      case "request_add_email": {
        const ctx = await requireSignedInUser();
        if (ctx.error) return ctx.error;

        const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
        const currentPassword = typeof body.current_password === "string" ? body.current_password : "";

        if (!GMAIL_RE.test(email) || email.length > 254) {
          return errorResponse("Please enter a valid Gmail address (ending in @gmail.com).");
        }
        if (!currentPassword) {
          return errorResponse("Please enter your current password.");
        }
        if (!smtpConfigured()) {
          return errorResponse("Recovery email sending is not configured yet on the server.", 503);
        }

        // Verify current password against Supabase Auth
        const authEmail = ctx.user!.email;
        if (!authEmail) {
          return errorResponse("Account email missing.", 500);
        }
        const { error: pwError } = await authClient.auth.signInWithPassword({
          email: authEmail,
          password: currentPassword,
        });
        if (pwError) {
          return errorResponse("Current password is incorrect.", 403);
        }

        if (await isRateLimited("confirm_user", ctx.profile!.id, 3)) {
          return errorResponse("Too many confirmation emails sent. Please wait an hour and try again.", 429);
        }

        const rawToken = generateToken();
        const tokenHash = await sha256Hex(rawToken);
        const expiresIso = new Date(Date.now() + CONFIRM_TTL_MS).toISOString();

        const { error: upsertErr } = await admin
          .from("recovery_emails")
          .upsert(
            {
              user_id: ctx.profile!.id,
              pending_email: email,
              confirm_token_hash: tokenHash,
              confirm_expires_at: expiresIso,
              updated_at: new Date().toISOString(),
            },
            { onConflict: "user_id" },
          );

        if (upsertErr) {
          return errorResponse("Could not save pending recovery email.", 500);
        }

        const confirmUrl = `${buildSiteUrl()}#/confirm-email/${rawToken}`;
        await sendGmailSmtp({
          user: smtpUser,
          appPassword: smtpPass,
          to: email,
          subject: "Confirm your recovery email — ETEI chess team",
          textBody: [
            `Hi ${ctx.profile!.display_name},`,
            "",
            "Please confirm this Gmail address as the recovery email for your ETEI chess team account:",
            confirmUrl,
            "",
            "This link expires in 24 hours. If you did not request this, you can safely ignore this email.",
          ].join("\n"),
        });

        return jsonResponse({ sent: true, pending_email: email });
      }

      case "confirm_email": {
        const rawToken = typeof body.token === "string" ? body.token.trim() : "";
        if (rawToken.length < 16) {
          return errorResponse("Invalid confirmation link.");
        }
        const tokenHash = await sha256Hex(rawToken);
        const nowIso = new Date().toISOString();

        const { data: row } = await admin
          .from("recovery_emails")
          .select("user_id, pending_email, confirm_expires_at")
          .eq("confirm_token_hash", tokenHash)
          .maybeSingle();

        if (!row || !row.pending_email || !row.confirm_expires_at || row.confirm_expires_at <= nowIso) {
          return errorResponse("This confirmation link is invalid or has expired.", 400);
        }

        const { error } = await admin
          .from("recovery_emails")
          .update({
            email: row.pending_email,
            pending_email: null,
            confirm_token_hash: null,
            confirm_expires_at: null,
            confirmed_at: nowIso,
            updated_at: nowIso,
          })
          .eq("user_id", row.user_id)
          .eq("confirm_token_hash", tokenHash);

        if (error) return errorResponse("Could not confirm recovery email.", 500);
        return jsonResponse({ confirmed: true, email: row.pending_email });
      }

      case "remove_email": {
        const ctx = await requireSignedInUser();
        if (ctx.error) return ctx.error;

        const currentPassword = typeof body.current_password === "string" ? body.current_password : "";
        if (!currentPassword) {
          return errorResponse("Please enter your current password.");
        }

        const { error: pwError } = await authClient.auth.signInWithPassword({
          email: ctx.user!.email!,
          password: currentPassword,
        });
        if (pwError) {
          return errorResponse("Current password is incorrect.", 403);
        }

        await admin.from("recovery_emails").delete().eq("user_id", ctx.profile!.id);
        return jsonResponse({ removed: true });
      }

      case "request_reset": {
        const username = typeof body.username === "string" ? body.username.trim().toLowerCase() : "";
        const ip = getClientIp(req);

        // Always return the exact same message regardless of outcome (prevents user enumeration)
        if (!USERNAME_RE.test(username) || !smtpConfigured()) {
          return jsonResponse({ ok: true, message: GENERIC_RESET_MSG });
        }

        const [ipLimited, userLimited] = await Promise.all([
          isRateLimited("reset_ip", ip, 10),
          isRateLimited("reset_user", username, 3),
        ]);
        if (ipLimited || userLimited) {
          return jsonResponse({ ok: true, message: GENERIC_RESET_MSG });
        }

        const { data: profile } = await admin
          .from("profiles")
          .select("id, display_name, active")
          .eq("username", username)
          .maybeSingle();

        if (!profile || !profile.active) {
          return jsonResponse({ ok: true, message: GENERIC_RESET_MSG });
        }

        const { data: rec } = await admin
          .from("recovery_emails")
          .select("email, confirmed_at")
          .eq("user_id", profile.id)
          .maybeSingle();

        if (!rec || !rec.email || !rec.confirmed_at) {
          return jsonResponse({ ok: true, message: GENERIC_RESET_MSG });
        }

        const rawToken = generateToken();
        const tokenHash = await sha256Hex(rawToken);
        const expiresIso = new Date(Date.now() + RESET_TTL_MS).toISOString();

        const { error: insErr } = await admin
          .from("password_reset_tokens")
          .insert({
            user_id: profile.id,
            token_hash: tokenHash,
            expires_at: expiresIso,
          });

        if (insErr) {
          console.error("reset token insert error:", insErr);
          return jsonResponse({ ok: true, message: GENERIC_RESET_MSG });
        }

        const resetUrl = `${buildSiteUrl()}#/reset/${rawToken}`;
        try {
          await sendGmailSmtp({
            user: smtpUser,
            appPassword: smtpPass,
            to: rec.email,
            subject: "Reset your password — ETEI chess team",
            textBody: [
              `Hi ${profile.display_name},`,
              "",
              "Use this single-use link to set a new password for your ETEI chess team account:",
              resetUrl,
              "",
              "This link expires in 30 minutes. If you did not request a password reset, you can safely ignore this email.",
            ].join("\n"),
          });
        } catch (smtpErr) {
          console.error("SMTP reset email error:", smtpErr);
        }

        return jsonResponse({ ok: true, message: GENERIC_RESET_MSG });
      }

      case "reset_password": {
        const rawToken = typeof body.token === "string" ? body.token.trim() : "";
        const newPassword = typeof body.new_password === "string" ? body.new_password : "";

        if (rawToken.length < 16) {
          return errorResponse("Invalid reset link.");
        }
        if (newPassword.length < 6) {
          return errorResponse("New password must be at least 6 characters.");
        }

        const tokenHash = await sha256Hex(rawToken);
        const nowIso = new Date().toISOString();

        // Atomically mark token used (single-use enforcement)
        const { data: consumed } = await admin
          .from("password_reset_tokens")
          .update({ used_at: nowIso })
          .eq("token_hash", tokenHash)
          .is("used_at", null)
          .gt("expires_at", nowIso)
          .select("id, user_id")
          .maybeSingle();

        if (!consumed) {
          return errorResponse("This reset link is invalid, already used, or expired.", 400);
        }

        const { data: profile } = await admin
          .from("profiles")
          .select("id, active")
          .eq("id", consumed.user_id)
          .maybeSingle();

        if (!profile || !profile.active) {
          return errorResponse("This account is no longer active.", 403);
        }

        const { error: pwErr } = await admin.auth.admin.updateUserById(consumed.user_id, {
          password: newPassword,
        });

        if (pwErr) {
          return errorResponse(pwErr.message || "Could not update password.", 500);
        }

        // Invalidate any other unused reset tokens for this user
        await admin
          .from("password_reset_tokens")
          .update({ used_at: nowIso })
          .eq("user_id", consumed.user_id)
          .is("used_at", null);

        return jsonResponse({ reset: true });
      }

      default:
        return errorResponse("Unknown action.", 400);
    }
  } catch (err) {
    console.error("recovery function error:", err);
    return errorResponse("Unexpected server error.", 500);
  }
});
