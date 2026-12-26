import { alertBox, clear, el } from "../dom.js";
import { updateMyProfile } from "../supabase.js";

/**
 * Profile page: profile information ONLY.
 * Password, recovery email, and themes live in Settings (#/settings).
 */
export function renderProfile(container, { profile, onProfileUpdated }) {
  clear(container);

  if (!profile) {
    window.location.hash = "#/login";
    return;
  }

  const root = el("div", { class: "stack" });
  root.appendChild(el("h1", { text: "My profile" }));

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
          class: "card stack-sm",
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
        el("p", { class: "small dim", style: "margin: 0;", text: `Username: @${profile.username}` }),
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
        el("p", { class: "small muted", style: "margin: 0;", text: `Display name: ${profile.display_name || profile.username}` }),
        el("p", { class: "small dim", style: "margin: 0;", text: `Username: @${profile.username}` }),
        el("p", { class: "small dim", style: "margin: 0;", text: "Role: Admin" }),
      ),
    );
  }

  container.appendChild(root);
}
