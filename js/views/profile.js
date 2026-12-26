import { alertBox, clear, confirmDialog, el, loadingState } from "../dom.js";
import {
  changeMyPassword,
  fetchMyRecoveryEmail,
  recoveryAction,
  updateMyProfile,
} from "../supabase.js";

export function renderProfile(container, { profile, onProfileUpdated }) {
  clear(container);

  if (!profile) {
    window.location.hash = "#/login";
    return;
  }

  const root = el("div", { class: "stack" });
  root.appendChild(el("h1", { text: "My profile" }));

  // Public display name & bio (players only, matching v1 permissions)
  if (profile.role === "player") {
    const profileMsg = el("div");
    const nameInput = el("input", {
      id: "profile-name",
      class: "input",
      type: "text",
      maxlength: "60",
      required: true,
      value: profile.display_name || "",
    });
    const bioInput = el("textarea", {
      id: "profile-bio",
      class: "textarea",
      maxlength: "400",
      placeholder: "Short bio, favorite opening, etc.",
    });
    bioInput.value = profile.bio || "";
    const saveBtn = el("button", { type: "submit", class: "btn btn-primary", text: "Save profile" });

    root.appendChild(
      el(
        "form",
        {
          class: "card stack",
          onSubmit: async (e) => {
            e.preventDefault();
            clear(profileMsg);
            saveBtn.disabled = true;
            saveBtn.textContent = "Saving...";
            try {
              const updated = await updateMyProfile({
                display_name: nameInput.value,
                bio: bioInput.value,
              });
              if (updated) onProfileUpdated(updated);
              profileMsg.appendChild(alertBox("Profile saved.", "info"));
            } catch (err) {
              profileMsg.appendChild(alertBox(err.message || "Could not save profile.", "error"));
            } finally {
              saveBtn.disabled = false;
              saveBtn.textContent = "Save profile";
            }
          },
        },
        el(
          "div",
          { class: "row-between" },
          el("h2", { text: "Public info" }),
          el("a", { href: `#/player/${profile.id}`, class: "btn btn-sm btn-ghost", text: "View my page" }),
        ),
        el("p", { class: "small dim", style: "margin: 0;", text: `Username: ${profile.username}` }),
        profileMsg,
        el("div", { class: "form-field" }, el("label", { for: "profile-name", text: "Display name" }), nameInput),
        el("div", { class: "form-field" }, el("label", { for: "profile-bio", text: "Bio" }), bioInput),
        el("div", { class: "row" }, saveBtn),
      ),
    );
  } else {
    root.appendChild(
      el(
        "div",
        { class: "card stack-sm" },
        el("h2", { text: "Admin account" }),
        el("p", { class: "small dim", style: "margin: 0;", text: `Username: ${profile.username}` }),
        el("p", { class: "small muted", style: "margin: 0;", text: "You can add a private recovery email and change your password below." }),
      ),
    );
  }

  // Recovery email section (both players AND admin)
  const recoveryCard = el("section", { class: "card stack" }, loadingState("Loading recovery email..."));
  root.appendChild(recoveryCard);

  async function loadRecovery(notice = null) {
    clear(recoveryCard);
    recoveryCard.appendChild(el("h2", { text: "Recovery email (optional)" }));
    recoveryCard.appendChild(
      el("p", {
        class: "small muted",
        style: "margin: 0;",
        text: "Add a private Gmail address so you can reset a forgotten password. It is never shown publicly.",
      }),
    );

    const rec = await fetchMyRecoveryEmail();
    const recMsg = el("div");
    if (notice) recMsg.appendChild(alertBox(notice, "info"));

    if (rec?.confirmed_email) {
      recoveryCard.appendChild(
        alertBox(`Confirmed recovery email: ${rec.confirmed_email}`, "info"),
      );
    }
    if (rec?.pending_email) {
      recoveryCard.appendChild(
        alertBox(`Pending confirmation: ${rec.pending_email}. Check your inbox and click the link.`, "warn"),
      );
    }

    const emailInput = el("input", {
      id: "recovery-email",
      class: "input",
      type: "email",
      required: true,
      placeholder: "yourname@gmail.com",
    });
    const pwInput = el("input", {
      id: "recovery-current-pw",
      class: "input",
      type: "password",
      autocomplete: "current-password",
      required: true,
      placeholder: "Enter your current password",
    });
    const sendBtn = el("button", {
      type: "submit",
      class: "btn btn-primary",
      text: rec?.confirmed_email ? "Change recovery email" : "Send confirmation link",
    });

    recoveryCard.appendChild(recMsg);
    recoveryCard.appendChild(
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
              await loadRecovery("Confirmation link sent! Check your Gmail inbox and click the link.");
            } catch (err) {
              recMsg.appendChild(alertBox(err.message || "Could not send confirmation link.", "error"));
              sendBtn.disabled = false;
              sendBtn.textContent = rec?.confirmed_email ? "Change recovery email" : "Send confirmation link";
            }
          },
        },
        el("div", { class: "form-field" }, el("label", { for: "recovery-email", text: "Gmail address" }), emailInput),
        el("div", { class: "form-field" }, el("label", { for: "recovery-current-pw", text: "Current password" }), pwInput),
        el(
          "div",
          { class: "row" },
          sendBtn,
          rec?.confirmed_email || rec?.pending_email
            ? el("button", {
              type: "button",
              class: "btn btn-ghost",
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
                  await loadRecovery("Recovery email removed.");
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

  loadRecovery();

  // Change password section
  const pwMsg = el("div");
  const newPwInput = el("input", {
    id: "new-password",
    class: "input",
    type: "password",
    minlength: "6",
    autocomplete: "new-password",
    required: true,
    placeholder: "At least 6 characters",
  });
  const confirmPwInput = el("input", {
    id: "confirm-password",
    class: "input",
    type: "password",
    minlength: "6",
    autocomplete: "new-password",
    required: true,
    placeholder: "Repeat new password",
  });
  const pwBtn = el("button", { type: "submit", class: "btn btn-primary", text: "Change password" });

  root.appendChild(
    el(
      "form",
      {
        class: "card stack",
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
      el("div", { class: "form-field" }, el("label", { for: "new-password", text: "New password" }), newPwInput),
      el("div", { class: "form-field" }, el("label", { for: "confirm-password", text: "Confirm new password" }), confirmPwInput),
      el("div", { class: "row" }, pwBtn),
    ),
  );

  container.appendChild(root);
}
