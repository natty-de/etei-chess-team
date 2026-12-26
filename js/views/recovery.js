import { alertBox, clear, el, loadingState } from "../dom.js";
import { recoveryPublicAction } from "../supabase.js";

const GENERIC_RESET_MSG =
  "If that account has a confirmed recovery email, a password reset link has been sent.";

export function renderForgotPassword(container) {
  clear(container);

  const msgSlot = el("div");
  const usernameInput = el("input", {
    id: "forgot-username",
    class: "input",
    type: "text",
    autocapitalize: "none",
    spellcheck: "false",
    required: true,
    placeholder: "Enter your username",
  });
  const btn = el("button", { type: "submit", class: "btn btn-primary btn-block", text: "Send reset link" });

  container.appendChild(
    el(
      "div",
      { class: "stack", style: "max-width: 420px; margin: 1rem auto 0;" },
      el(
        "form",
        {
          class: "card stack",
          onSubmit: async (e) => {
            e.preventDefault();
            clear(msgSlot);
            btn.disabled = true;
            btn.textContent = "Sending...";
            try {
              await recoveryPublicAction({
                action: "request_reset",
                username: usernameInput.value.trim().toLowerCase(),
              });
            } catch {
              // Always show identical message regardless of error/existence
            } finally {
              msgSlot.appendChild(alertBox(GENERIC_RESET_MSG, "info"));
              btn.disabled = false;
              btn.textContent = "Send reset link";
            }
          },
        },
        el("h1", { text: "Forgot password" }),
        el("p", {
          class: "small muted",
          style: "margin: 0;",
          text: "Enter your username. If you have a confirmed Gmail recovery address, we will email you a single-use reset link valid for 30 minutes.",
        }),
        msgSlot,
        el("div", { class: "form-field" }, el("label", { for: "forgot-username", text: "Username" }), usernameInput),
        btn,
        el("div", { style: "text-align: center;" }, el("a", { href: "#/login", class: "small", text: "Back to Log in" })),
      ),
    ),
  );
  usernameInput.focus();
}

export function renderResetPassword(container, token) {
  clear(container);

  const msgSlot = el("div");
  const pwInput = el("input", {
    id: "reset-pw",
    class: "input",
    type: "password",
    minlength: "6",
    autocomplete: "new-password",
    required: true,
    placeholder: "At least 6 characters",
  });
  const confirmInput = el("input", {
    id: "reset-pw-confirm",
    class: "input",
    type: "password",
    minlength: "6",
    autocomplete: "new-password",
    required: true,
    placeholder: "Repeat new password",
  });
  const btn = el("button", { type: "submit", class: "btn btn-primary btn-block", text: "Set new password" });

  container.appendChild(
    el(
      "div",
      { class: "stack", style: "max-width: 420px; margin: 1rem auto 0;" },
      el(
        "form",
        {
          class: "card stack",
          onSubmit: async (e) => {
            e.preventDefault();
            clear(msgSlot);
            if (pwInput.value !== confirmInput.value) {
              msgSlot.appendChild(alertBox("Passwords do not match.", "error"));
              return;
            }
            btn.disabled = true;
            btn.textContent = "Updating...";
            try {
              await recoveryPublicAction({
                action: "reset_password",
                token,
                new_password: pwInput.value,
              });
              pwInput.value = "";
              confirmInput.value = "";
              msgSlot.appendChild(alertBox("Password updated! You can now log in with your new password.", "info"));
              btn.hidden = true;
            } catch (err) {
              msgSlot.appendChild(alertBox(err.message || "Reset link is invalid or expired.", "error"));
              btn.disabled = false;
              btn.textContent = "Set new password";
            }
          },
        },
        el("h1", { text: "Reset password" }),
        msgSlot,
        el("div", { class: "form-field" }, el("label", { for: "reset-pw", text: "New password" }), pwInput),
        el("div", { class: "form-field" }, el("label", { for: "reset-pw-confirm", text: "Confirm password" }), confirmInput),
        btn,
        el("div", { style: "text-align: center;" }, el("a", { href: "#/login", class: "small", text: "Go to Log in" })),
      ),
    ),
  );
}

export async function renderConfirmEmail(container, token) {
  clear(container);
  container.appendChild(loadingState("Confirming recovery email..."));

  try {
    const res = await recoveryPublicAction({ action: "confirm_email", token });
    clear(container);
    container.appendChild(
      el(
        "div",
        { class: "card stack", style: "max-width: 440px; margin: 1rem auto 0;" },
        el("h1", { text: "Email confirmed" }),
        alertBox(`Your recovery email (${res.email}) is now confirmed and active.`, "info"),
        el("a", { href: "#/profile", class: "btn btn-primary", text: "Go to My profile" }),
      ),
    );
  } catch (err) {
    clear(container);
    container.appendChild(
      el(
        "div",
        { class: "card stack", style: "max-width: 440px; margin: 1rem auto 0;" },
        el("h1", { text: "Confirmation failed" }),
        alertBox(err.message || "This confirmation link is invalid or has expired.", "error"),
        el("a", { href: "#/profile", class: "btn btn-ghost", text: "Go to My profile" }),
      ),
    );
  }
}
