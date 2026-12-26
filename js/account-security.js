import { alertBox, clear, confirmDialog, el, loadingState } from "./dom.js";
import { changeMyPassword, fetchMyRecoveryEmail, recoveryAction } from "./supabase.js";

/**
 * Shared password change card (used in Profile and Settings so zero logic is duplicated).
 */
export function createChangePasswordCard() {
  const pwMsg = el("div");
  const newPwInput = el("input", {
    class: "input",
    type: "password",
    minlength: "6",
    autocomplete: "new-password",
    required: true,
    placeholder: "At least 6 characters",
  });
  const confirmPwInput = el("input", {
    class: "input",
    type: "password",
    minlength: "6",
    autocomplete: "new-password",
    required: true,
    placeholder: "Repeat new password",
  });
  const pwBtn = el("button", { type: "submit", class: "btn btn-primary", text: "Change password" });

  return el(
    "form",
    {
      class: "card stack-sm",
      onSubmit: async (e) => {
        e.preventDefault();
        clear(pwMsg);
        if (newPwInput.value !== confirmPwInput.value) {
          pwMsg.appendChild(alertBox("Passwords do not match.", "error"));
          return;
        }
        pwBtn.disabled = true;
        pwBtn.textContent = "Updating...";
        try {
          await changeMyPassword(newPwInput.value);
          newPwInput.value = "";
          confirmPwInput.value = "";
          pwMsg.appendChild(alertBox("Password updated.", "info"));
        } catch (err) {
          pwMsg.appendChild(alertBox(err.message || "Could not update password.", "error"));
        } finally {
          pwBtn.disabled = false;
          pwBtn.textContent = "Change password";
        }
      },
    },
    el("h2", { text: "Change password" }),
    pwMsg,
    el("div", { class: "form-field" }, el("label", { text: "New password" }), newPwInput),
    el("div", { class: "form-field" }, el("label", { text: "Confirm new password" }), confirmPwInput),
    el("div", { class: "row" }, pwBtn),
  );
}

/**
 * Shared recovery email card (used in Profile and Settings for both players & admin).
 * - Shows inputs ONLY when no email is saved, or after tapping "Change".
 * - Otherwise displays saved email as plain text (with "Confirmed" / "Pending" badge) and a "Change" button.
 */
export function createRecoveryEmailCard() {
  const card = el("section", { class: "card stack-sm" }, loadingState("Loading recovery email..."));
  let editing = false;

  async function loadRecovery(notice = null, forceEdit = false) {
    editing = forceEdit;
    clear(card);
    card.appendChild(el("h2", { text: "Recovery email (optional)" }));
    card.appendChild(
      el("p", {
        class: "small muted",
        style: "margin: 0;",
        text: "Add a private Gmail address so you can reset a forgotten password. It is never shown publicly.",
      }),
    );

    const rec = await fetchMyRecoveryEmail();
    const hasSaved = Boolean(rec?.confirmed_email || rec?.pending_email);
    const recMsg = el("div");
    if (notice) recMsg.appendChild(alertBox(notice, "info"));
    card.appendChild(recMsg);

    // Saved view: plain text email + Confirmed / Pending badge + Change button (no input shown!)
    if (hasSaved && !editing) {
      if (rec?.confirmed_email) {
        card.appendChild(
          el(
            "div",
            { class: "report-details-box row-between" },
            el("span", { class: "small", text: rec.confirmed_email }),
            el("span", { class: "badge badge-cyan", text: "Confirmed" }),
          ),
        );
      }
      if (rec?.pending_email) {
        card.appendChild(
          el(
            "div",
            { class: "report-details-box stack-sm", style: "gap: 0.25rem;" },
            el(
              "div",
              { class: "row-between" },
              el("span", { class: "small", text: rec.pending_email }),
              el("span", { class: "badge", text: "Pending" }),
            ),
            el("span", {
              class: "small dim",
              text: "Check your Gmail inbox and click the confirmation link.",
            }),
          ),
        );
      }
      card.appendChild(
        el(
          "div",
          { class: "row" },
          el("button", {
            type: "button",
            class: "btn btn-sm btn-primary",
            text: "Change",
            onClick: () => loadRecovery(null, true),
          }),
        ),
      );
      return;
    }

    // Input view: shown when no recovery email is saved OR after tapping "Change"
    const emailInput = el("input", {
      class: "input",
      type: "email",
      required: true,
      placeholder: "yourname@gmail.com",
    });
    const pwInput = el("input", {
      class: "input",
      type: "password",
      autocomplete: "current-password",
      required: true,
      placeholder: "Enter your current password",
    });
    const sendBtn = el("button", {
      type: "submit",
      class: "btn btn-primary",
      text: hasSaved ? "Send new confirmation link" : "Send confirmation link",
    });

    card.appendChild(
      el(
        "form",
        {
          class: "stack-sm",
          onSubmit: async (e) => {
            e.preventDefault();
            clear(recMsg);
            sendBtn.disabled = true;
            sendBtn.textContent = "Sending...";
            try {
              await recoveryAction({
                action: "request_add_email",
                email: emailInput.value.trim(),
                current_password: pwInput.value,
              });
              emailInput.value = "";
              pwInput.value = "";
              await loadRecovery("Confirmation link sent! Check your Gmail inbox and click the link.", false);
            } catch (err) {
              recMsg.appendChild(alertBox(err.message || "Could not send confirmation link.", "error"));
              sendBtn.disabled = false;
              sendBtn.textContent = hasSaved ? "Send new confirmation link" : "Send confirmation link";
            }
          },
        },
        el("div", { class: "form-field" }, el("label", { text: "Gmail address" }), emailInput),
        el("div", { class: "form-field" }, el("label", { text: "Current password" }), pwInput),
        el(
          "div",
          { class: "row" },
          sendBtn,
          hasSaved
            ? el("button", {
              type: "button",
              class: "btn btn-ghost",
              text: "Cancel",
              onClick: () => loadRecovery(null, false),
            })
            : null,
          hasSaved
            ? el("button", {
              type: "button",
              class: "btn btn-danger",
              text: "Remove email",
              onClick: async () => {
                if (!pwInput.value) {
                  clear(recMsg);
                  recMsg.appendChild(alertBox("Enter your current password above to remove your recovery email.", "error"));
                  return;
                }
                const ok = await confirmDialog({
                  title: "Remove recovery email?",
                  message: "You will no longer be able to reset your password by email.",
                  confirmLabel: "Remove",
                  danger: true,
                });
                if (!ok) return;
                clear(recMsg);
                try {
                  await recoveryAction({ action: "remove_email", current_password: pwInput.value });
                  await loadRecovery("Recovery email removed.", false);
                } catch (err) {
                  recMsg.appendChild(alertBox(err.message || "Could not remove email.", "error"));
                }
              },
            })
            : null,
        ),
      ),
    );
  }

  loadRecovery(null, false);
  return card;
}
