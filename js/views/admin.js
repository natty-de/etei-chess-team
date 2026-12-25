import { alertBox, clear, confirmDialog, el, emptyState, loadingState } from "../dom.js";
import { adminAction } from "../supabase.js";

export async function renderAdmin(container, { profile }) {
  clear(container);

  if (!profile) {
    window.location.hash = "#/login";
    return;
  }
  if (profile.role !== "admin") {
    container.appendChild(alertBox("Admin access required.", "error"));
    return;
  }

  const root = el("div", { class: "stack" });
  root.appendChild(el("h1", { text: "Admin" }));

  const addMsg = el("div");
  const usernameInput = el("input", {
    id: "admin-username",
    class: "input",
    type: "text",
    pattern: "[a-z0-9_]{3,24}",
    autocapitalize: "none",
    spellcheck: "false",
    required: true,
    placeholder: "lowercase, numbers, _ (3–24 chars)",
  });
  const displayNameInput = el("input", {
    id: "admin-display-name",
    class: "input",
    type: "text",
    maxlength: "60",
    required: true,
    placeholder: "e.g. Alice",
  });
  const passwordInput = el("input", {
    id: "admin-password",
    class: "input",
    type: "password",
    minlength: "6",
    required: true,
    placeholder: "Starting password (6+ chars)",
  });
  const addBtn = el("button", {
    type: "submit",
    class: "btn btn-primary",
    text: "Add player",
  });

  const listCard = el(
    "section",
    { class: "card" },
    el("div", { class: "card-header" }, el("h2", { text: "Players" })),
    loadingState("Loading players..."),
  );

  const listMsg = el("div");

  const addForm = el(
    "form",
    {
      class: "card stack",
      onSubmit: async (e) => {
        e.preventDefault();
        clear(addMsg);
        addBtn.disabled = true;
        addBtn.textContent = "Adding...";
        try {
          const cleanUser = usernameInput.value.trim().toLowerCase();
          await adminAction({
            action: "add",
            username: cleanUser,
            display_name: displayNameInput.value.trim(),
            password: passwordInput.value,
          });
          usernameInput.value = "";
          displayNameInput.value = "";
          passwordInput.value = "";
          addMsg.appendChild(alertBox(`Added player "${cleanUser}".`, "info"));
          await loadList();
        } catch (err) {
          addMsg.appendChild(alertBox(err.message || "Could not add player.", "error"));
        } finally {
          addBtn.disabled = false;
          addBtn.textContent = "Add player";
        }
      },
    },
    el("h2", { text: "Add player" }),
    addMsg,
    el(
      "div",
      { class: "form-field" },
      el("label", { for: "admin-username", text: "Username" }),
      usernameInput,
    ),
    el(
      "div",
      { class: "form-field" },
      el("label", { for: "admin-display-name", text: "Display name" }),
      displayNameInput,
    ),
    el(
      "div",
      { class: "form-field" },
      el("label", { for: "admin-password", text: "Starting password" }),
      passwordInput,
    ),
    el("div", { class: "row" }, addBtn),
  );

  root.appendChild(addForm);
  root.appendChild(listMsg);
  root.appendChild(listCard);
  container.appendChild(root);

  async function loadList() {
    clear(listCard);
    listCard.appendChild(el("div", { class: "card-header" }, el("h2", { text: "Players" })));
    listCard.appendChild(loadingState("Loading players..."));

    try {
      const { players } = await adminAction({ action: "list" });
      clear(listCard);
      listCard.appendChild(el("div", { class: "card-header" }, el("h2", { text: "Players" })));

      if (!players || players.length === 0) {
        listCard.appendChild(emptyState("No players found."));
        return;
      }

      const list = el("div", { class: "list" });
      for (const p of players) {
        const badges = [];
        if (p.role === "admin") badges.push(el("span", { class: "badge badge-cyan", text: "Admin" }));
        if (!p.active) badges.push(el("span", { class: "badge badge-danger", text: "Removed" }));

        let rightNode = null;
        if (p.role === "player" && p.active) {
          rightNode = el("button", {
            type: "button",
            class: "btn btn-sm btn-danger",
            text: "Remove",
            onClick: async () => {
              const ok = await confirmDialog({
                title: `Remove ${p.display_name}?`,
                message:
                  "This will block their login, cancel their open games, and hide them from standings and the opponent list. Finished games stay.",
                confirmLabel: "Remove player",
                danger: true,
              });
              if (!ok) return;
              clear(listMsg);
              try {
                await adminAction({ action: "remove", player_id: p.id });
                listMsg.appendChild(alertBox(`${p.display_name} has been removed.`, "info"));
                await loadList();
              } catch (err) {
                listMsg.appendChild(alertBox(err.message || "Could not remove player.", "error"));
              }
            },
          });
        }

        list.appendChild(
          el(
            "div",
            { class: "list-item" },
            el(
              "div",
              { class: "list-item-main" },
              el(
                "div",
                { class: "row" },
                p.role === "player"
                  ? el("a", {
                    href: `#/player/${p.id}`,
                    class: "game-link-title",
                    text: p.display_name,
                  })
                  : el("span", { class: "game-link-title", text: p.display_name }),
                ...badges,
              ),
              el("span", { class: "small dim", text: `@${p.username}` }),
            ),
            rightNode,
          ),
        );
      }

      listCard.appendChild(list);
    } catch (err) {
      clear(listCard);
      listCard.appendChild(el("div", { class: "card-header" }, el("h2", { text: "Players" })));
      listCard.appendChild(alertBox(err.message || "Could not load players.", "error"));
    }
  }

  await loadList();
}
