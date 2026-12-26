import { alertBox, clear, el } from "../dom.js";
import { signInWithUsername } from "../supabase.js";

export function renderLogin(container, { onSignedIn, currentProfile }) {
  clear(container);

  if (currentProfile) {
    const dest = currentProfile.role === "admin" ? "#/admin" : "#/play";
    window.location.hash = dest;
    return;
  }

  const msgSlot = el("div");
  const usernameInput = el("input", {
    id: "login-username",
    class: "input",
    type: "text",
    name: "username",
    autocomplete: "username",
    autocapitalize: "none",
    spellcheck: "false",
    required: true,
    placeholder: "e.g. girmaye",
  });
  const passwordInput = el("input", {
    id: "login-password",
    class: "input",
    type: "password",
    name: "password",
    autocomplete: "current-password",
    required: true,
    placeholder: "Enter your password",
  });
  const submitBtn = el("button", {
    type: "submit",
    class: "btn btn-primary btn-block",
    text: "Log in",
  });

  const form = el(
    "form",
    {
      class: "card stack",
      onSubmit: async (e) => {
        e.preventDefault();
        clear(msgSlot);
        submitBtn.disabled = true;
        submitBtn.textContent = "Logging in...";
        try {
          const { profile } = await signInWithUsername(
            usernameInput.value,
            passwordInput.value,
          );
          await onSignedIn(profile);
          window.location.hash = profile.role === "admin" ? "#/admin" : "#/play";
        } catch (err) {
          msgSlot.appendChild(alertBox(err.message || "Could not log in.", "error"));
        } finally {
          submitBtn.disabled = false;
          submitBtn.textContent = "Log in";
        }
      },
    },
    el("h1", { text: "Log in" }),
    el("p", {
      class: "muted small",
      style: "margin: 0;",
      text: "Accounts are created by the team admin. Use your username and password.",
    }),
    msgSlot,
    el("div", { class: "form-field" }, el("label", { for: "login-username", text: "Username" }), usernameInput),
    el("div", { class: "form-field" }, el("label", { for: "login-password", text: "Password" }), passwordInput),
    submitBtn,
    el(
      "div",
      { style: "text-align: center;" },
      el("a", { href: "#/forgot", class: "small", text: "Forgot password?" }),
    ),
  );

  container.appendChild(
    el("div", { class: "stack", style: "max-width: 420px; margin: 1rem auto 0;" }, form),
  );
  usernameInput.focus();
}
