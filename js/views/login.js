import { alertBox, clear, el } from "../dom.js";
import { signInWithEmailPassword, signInWithOAuthProvider, signInWithUsername, socialAction } from "../supabase.js";

export function renderLogin(container, { onSignedIn, currentProfile }) {
  clear(container);
  if (currentProfile) {
    window.location.hash = currentProfile.role === "admin" ? "#/admin" : "#/play";
    return;
  }

  let mode = "login"; // 'login' | 'signup'
  const msgSlot = el("div");
  const tabsSlot = el("div", { class: "tabs" });
  const bodySlot = el("div", { class: "stack-sm" });

  function renderTabs() {
    clear(tabsSlot);
    for (const [k, label] of [["login", "Log in"], ["signup", "Sign up"]]) {
      tabsSlot.appendChild(
        el("button", {
          type: "button",
          class: mode === k ? "active" : "",
          text: label,
          onClick: () => { mode = k; clear(msgSlot); renderTabs(); renderBody(); },
        }),
      );
    }
  }

  function renderBody() {
    clear(bodySlot);
    if (mode === "login") {
      const idInput = el("input", {
        id: "login-username",
        class: "input",
        type: "text",
        autocomplete: "username",
        autocapitalize: "none",
        spellcheck: "false",
        required: true,
        placeholder: "Username or email",
      });
      const pwInput = el("input", {
        id: "login-password",
        class: "input",
        type: "password",
        autocomplete: "current-password",
        required: true,
        placeholder: "Password",
      });
      const submitBtn = el("button", { type: "submit", class: "btn btn-primary btn-block", text: "Log in" });

      bodySlot.appendChild(
        el(
          "form",
          {
            class: "stack-sm",
            onSubmit: async (e) => {
              e.preventDefault();
              clear(msgSlot);
              submitBtn.disabled = true;
              submitBtn.textContent = "Logging in...";
              try {
                const raw = idInput.value.trim();
                const res = raw.includes("@")
                  ? await signInWithEmailPassword(raw, pwInput.value)
                  : await signInWithUsername(raw, pwInput.value);
                await onSignedIn(res.profile);
                window.location.hash = res.profile.role === "admin" ? "#/admin" : "#/";
              } catch (err) {
                msgSlot.appendChild(alertBox(err.message || "Could not log in.", "error"));
              } finally {
                submitBtn.disabled = false;
                submitBtn.textContent = "Log in";
              }
            },
          },
          el("div", { class: "form-field" }, el("label", { for: "login-username", text: "Username or email" }), idInput),
          el("div", { class: "form-field" }, el("label", { for: "login-password", text: "Password" }), pwInput),
          submitBtn,
          el("div", { style: "text-align: center;" }, el("a", { href: "#/forgot", class: "small", text: "Forgot password?" })),
        ),
      );
      idInput.focus();
    } else {
      const nameInput = el("input", { class: "input", type: "text", maxlength: "60", required: true, placeholder: "Full name" });
      const emailInput = el("input", { class: "input", type: "email", required: true, placeholder: "you@example.com" });
      const pwInput = el("input", { class: "input", type: "password", minlength: "6", required: true, placeholder: "6+ characters" });
      const btn = el("button", { type: "submit", class: "btn btn-primary btn-block", text: "Create account" });
      bodySlot.appendChild(
        el(
          "form",
          {
            class: "stack-sm",
            onSubmit: async (e) => {
              e.preventDefault();
              clear(msgSlot);
              btn.disabled = true;
              btn.textContent = "Creating...";
              try {
                const res = await socialAction(
                  { action: "public_signup", display_name: nameInput.value.trim(), email: emailInput.value.trim(), password: pwInput.value },
                  { requireAuth: false },
                );
                msgSlot.appendChild(alertBox(res.message || "Account created!", "info"));
                mode = "login";
                renderTabs();
                renderBody();
              } catch (err) {
                msgSlot.appendChild(alertBox(err.message || "Could not sign up.", "error"));
              } finally {
                btn.disabled = false;
                btn.textContent = "Create account";
              }
            },
          },
          el("div", { class: "form-field" }, el("label", { text: "Name" }), nameInput),
          el("div", { class: "form-field" }, el("label", { text: "Email" }), emailInput),
          el("div", { class: "form-field" }, el("label", { text: "Password" }), pwInput),
          btn,
        ),
      );
    }
  }

  const oauthRow = el(
    "div",
    { class: "stack-sm" },
    el("div", { class: "divider" }),
    el(
      "div",
      { class: "row", style: "gap: 0.5rem;" },
      el("button", {
        type: "button",
        class: "btn btn-sm",
        style: "flex: 1;",
        text: "Google",
        onClick: async () => {
          clear(msgSlot);
          try { await signInWithOAuthProvider("google"); }
          catch (err) { msgSlot.appendChild(alertBox(err.message || "Google sign-in requires OAuth setup.", "warn")); }
        },
      }),
      el("button", {
        type: "button",
        class: "btn btn-sm",
        style: "flex: 1;",
        text: "Facebook",
        onClick: async () => {
          clear(msgSlot);
          try { await signInWithOAuthProvider("facebook"); }
          catch (err) { msgSlot.appendChild(alertBox(err.message || "Facebook sign-in requires OAuth setup.", "warn")); }
        },
      }),
      el("button", {
        type: "button",
        class: "btn btn-sm",
        style: "flex: 1;",
        text: "Microsoft",
        onClick: async () => {
          clear(msgSlot);
          try { await signInWithOAuthProvider("azure"); }
          catch (err) { msgSlot.appendChild(alertBox(err.message || "Microsoft sign-in requires OAuth setup.", "warn")); }
        },
      }),
    ),
  );

  renderTabs();
  renderBody();

  container.appendChild(
    el(
      "div",
      { class: "stack", style: "max-width: 420px; margin: 1rem auto 0;" },
      el("div", { class: "card stack-sm" }, el("h1", { text: "Account" }), tabsSlot, msgSlot, bodySlot, oauthRow),
    ),
  );
}
