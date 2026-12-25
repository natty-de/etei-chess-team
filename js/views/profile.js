import { alertBox, clear, el } from "../dom.js";
import { changeMyPassword, updateMyProfile } from "../supabase.js";

export function renderProfile(container, { profile, onProfileUpdated }) {
  clear(container);

  if (!profile) {
    window.location.hash = "#/login";
    return;
  }
  if (profile.role !== "player") {
    container.appendChild(
      el(
        "div",
        { class: "stack" },
        alertBox("Only player accounts have an editable profile.", "info"),
        el("a", { href: "#/admin", class: "btn btn-ghost", text: "Go to Admin" }),
      ),
    );
    return;
  }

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
  const saveBtn = el("button", {
    type: "submit",
    class: "btn btn-primary",
    text: "Save profile",
  });

  const profileForm = el(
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
          if (updated) {
            onProfileUpdated(updated);
          }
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
      el("a", {
        href: `#/player/${profile.id}`,
        class: "btn btn-sm btn-ghost",
        text: "View my page",
      }),
    ),
    el("p", {
      class: "small dim",
      style: "margin: 0;",
      text: `Username: ${profile.username}`,
    }),
    profileMsg,
    el(
      "div",
      { class: "form-field" },
      el("label", { for: "profile-name", text: "Display name" }),
      nameInput,
    ),
    el(
      "div",
      { class: "form-field" },
      el("label", { for: "profile-bio", text: "Bio" }),
      bioInput,
    ),
    el("div", { class: "row" }, saveBtn),
  );

  // Change password form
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
  const pwBtn = el("button", {
    type: "submit",
    class: "btn btn-primary",
    text: "Change password",
  });

  const pwForm = el(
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
    el(
      "div",
      { class: "form-field" },
      el("label", { for: "new-password", text: "New password" }),
      newPwInput,
    ),
    el(
      "div",
      { class: "form-field" },
      el("label", { for: "confirm-password", text: "Confirm new password" }),
      confirmPwInput,
    ),
    el("div", { class: "row" }, pwBtn),
  );

  container.appendChild(
    el(
      "div",
      { class: "stack" },
      el("h1", { text: "My profile" }),
      profileForm,
      pwForm,
    ),
  );
}
