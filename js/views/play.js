import {
  alertBox,
  clear,
  confirmDialog,
  el,
  emptyState,
  formatDateTime,
  formatMode,
  formatResultLabel,
  loadingState,
} from "../dom.js";
import {
  fetchActivePlayers,
  fetchMyGames,
  fetchProfilesByIds,
  gameAction,
  getSupabase,
} from "../supabase.js";

export function renderPlay(container, { profile }) {
  clear(container);

  if (!profile) {
    window.location.hash = "#/login";
    return () => {};
  }
  if (profile.role !== "player") {
    container.appendChild(
      el(
        "div",
        { class: "stack" },
        alertBox("Only players can challenge and play games.", "info"),
        el("a", { href: "#/admin", class: "btn btn-ghost", text: "Go to Admin" }),
      ),
    );
    return () => {};
  }

  let disposed = false;
  let channel = null;
  let selectedMode = "online";

  const root = el("div", { class: "stack" });
  root.appendChild(el("h1", { text: "Play" }));

  const msgSlot = el("div");
  const currentCard = el("div");
  const confirmCard = el("div");
  const challengeCard = el("section", { class: "card stack" });
  const incomingCard = el("section", { class: "card" });
  const outgoingCard = el("section", { class: "card" });

  root.appendChild(msgSlot);
  root.appendChild(currentCard);
  root.appendChild(confirmCard);
  root.appendChild(challengeCard);
  root.appendChild(incomingCard);
  root.appendChild(outgoingCard);
  container.appendChild(root);

  function showMessage(text, kind = "info") {
    clear(msgSlot);
    msgSlot.appendChild(alertBox(text, kind));
  }

  async function refresh() {
    if (disposed) return;

    try {
      const [players, myGames] = await Promise.all([
        fetchActivePlayers(),
        fetchMyGames(profile.id),
      ]);
      if (disposed) return;

      const allIds = myGames.flatMap((g) => [g.white_id, g.black_id, g.challenger_id]);
      const profiles = await fetchProfilesByIds(allIds);
      if (disposed) return;

      const nameOf = (id) => profiles.get(id)?.display_name || "Unknown";
      const otherOf = (g) => (g.white_id === profile.id ? g.black_id : g.white_id);

      const activeGames = myGames.filter((g) => g.status === "active");
      const waitingConfirmForMe = myGames.filter(
        (g) => g.status === "awaiting_confirmation" && g.challenger_id !== profile.id,
      );
      const waitingConfirmFromOther = myGames.filter(
        (g) => g.status === "awaiting_confirmation" && g.challenger_id === profile.id,
      );
      const incoming = myGames.filter(
        (g) => g.status === "invited" && g.challenger_id !== profile.id,
      );
      const outgoing = myGames.filter(
        (g) => g.status === "invited" && g.challenger_id === profile.id,
      );
      const isBusy = activeGames.length > 0 || waitingConfirmForMe.length > 0 || waitingConfirmFromOther.length > 0;

      // Current game section
      clear(currentCard);
      if (activeGames.length > 0 || waitingConfirmFromOther.length > 0) {
        const card = el("section", { class: "card stack-sm" });
        card.appendChild(el("h2", { text: "My current game" }));
        for (const g of [...activeGames, ...waitingConfirmFromOther]) {
          const oppName = nameOf(otherOf(g));
          const isAwaiting = g.status === "awaiting_confirmation";
          const note = isAwaiting
            ? `Waiting for ${oppName} to confirm (${formatResultLabel(g.result)})`
            : `${formatMode(g.mode)} · ${g.white_id === profile.id ? "White" : "Black"}`;

          card.appendChild(
            el(
              "div",
              { class: "list-item" },
              el(
                "div",
                { class: "list-item-main" },
                el("a", {
                  class: "game-link-title",
                  href: `#/game/${g.id}`,
                  text: `vs ${oppName}`,
                }),
                el("span", { class: "small muted", text: note }),
              ),
              el("a", {
                href: `#/game/${g.id}`,
                class: "btn btn-sm btn-primary",
                text: isAwaiting ? "View" : "Open",
              }),
            ),
          );
        }
        currentCard.appendChild(card);
      }

      // Results waiting for my confirmation
      clear(confirmCard);
      if (waitingConfirmForMe.length > 0) {
        const card = el("section", { class: "card stack-sm" });
        card.appendChild(el("h2", { text: "Results waiting for my confirmation" }));
        for (const g of waitingConfirmForMe) {
          const oppName = nameOf(otherOf(g));
          card.appendChild(
            el(
              "div",
              { class: "list-item" },
              el(
                "div",
                { class: "list-item-main" },
                el("a", {
                  class: "game-link-title",
                  href: `#/game/${g.id}`,
                  text: `vs ${oppName}`,
                }),
                el("span", {
                  class: "small muted",
                  text: `Proposed: ${formatResultLabel(g.result)}`,
                }),
              ),
              el("a", {
                href: `#/game/${g.id}`,
                class: "btn btn-sm btn-primary",
                text: "Review",
              }),
            ),
          );
        }
        confirmCard.appendChild(card);
      }

      // New challenge form
      clear(challengeCard);
      challengeCard.appendChild(el("h2", { text: "New challenge" }));

      const opponents = players.filter((p) => p.id !== profile.id);
      if (isBusy) {
        challengeCard.appendChild(
          alertBox("Finish or confirm your current game before sending a new challenge.", "info"),
        );
      } else if (opponents.length === 0) {
        challengeCard.appendChild(emptyState("No other active players available yet."));
      } else {
        const oppSelect = el(
          "select",
          { id: "challenge-opponent", class: "select", required: true },
          el("option", { value: "", text: "Select an opponent..." }),
          ...opponents.map((p) =>
            el("option", { value: p.id, text: p.display_name }),
          ),
        );

        const onlineBtn = el("button", {
          type: "button",
          class: selectedMode === "online" ? "active" : "",
          text: "Online",
          onClick: () => {
            selectedMode = "online";
            onlineBtn.classList.add("active");
            boardBtn.classList.remove("active");
            modeHint.textContent = "Each player uses their own phone with live sync.";
          },
        });
        const boardBtn = el("button", {
          type: "button",
          class: selectedMode === "board" ? "active" : "",
          text: "On board",
          onClick: () => {
            selectedMode = "board";
            boardBtn.classList.add("active");
            onlineBtn.classList.remove("active");
            modeHint.textContent = "Real board. Your phone records moves or just the result.";
          },
        });

        const modeHint = el("p", {
          class: "small dim",
          style: "margin: 0;",
          text:
            selectedMode === "online"
              ? "Each player uses their own phone with live sync."
              : "Real board. Your phone records moves or just the result.",
        });

        const sendBtn = el("button", {
          type: "submit",
          class: "btn btn-primary",
          text: "Send challenge",
        });

        const form = el(
          "form",
          {
            class: "stack-sm",
            onSubmit: async (e) => {
              e.preventDefault();
              clear(msgSlot);
              if (!oppSelect.value) {
                showMessage("Please select an opponent.", "error");
                return;
              }
              sendBtn.disabled = true;
              sendBtn.textContent = "Sending...";
              try {
                await gameAction({
                  action: "challenge",
                  opponent_id: oppSelect.value,
                  mode: selectedMode,
                });
                showMessage("Challenge sent! Colors will be assigned randomly on accept.", "info");
                await refresh();
              } catch (err) {
                showMessage(err.message || "Could not send challenge.", "error");
              } finally {
                sendBtn.disabled = false;
                sendBtn.textContent = "Send challenge";
              }
            },
          },
          el(
            "div",
            { class: "form-field" },
            el("label", { for: "challenge-opponent", text: "Opponent" }),
            oppSelect,
          ),
          el(
            "div",
            { class: "form-field" },
            el("label", { text: "Mode" }),
            el("div", { class: "segmented" }, onlineBtn, boardBtn),
            modeHint,
          ),
          el("div", { class: "row", style: "margin-top: 0.25rem;" }, sendBtn),
        );

        challengeCard.appendChild(form);
      }

      // Incoming challenges
      clear(incomingCard);
      incomingCard.appendChild(el("div", { class: "card-header" }, el("h2", { text: "Incoming challenges" })));
      if (incoming.length === 0) {
        incomingCard.appendChild(emptyState("No incoming challenges."));
      } else {
        const list = el("div", { class: "list" });
        for (const g of incoming) {
          const senderName = nameOf(g.challenger_id);
          const acceptBtn = el("button", {
            type: "button",
            class: "btn btn-sm btn-primary",
            disabled: isBusy,
            text: "Accept",
            onClick: async () => {
              clear(msgSlot);
              acceptBtn.disabled = true;
              try {
                const { game } = await gameAction({ action: "accept", game_id: g.id });
                window.location.hash = `#/game/${game.id}`;
              } catch (err) {
                showMessage(err.message || "Could not accept challenge.", "error");
                await refresh();
              }
            },
          });
          const declineBtn = el("button", {
            type: "button",
            class: "btn btn-sm btn-ghost",
            text: "Decline",
            onClick: async () => {
              clear(msgSlot);
              declineBtn.disabled = true;
              try {
                await gameAction({ action: "decline", game_id: g.id });
                showMessage("Challenge declined.", "info");
                await refresh();
              } catch (err) {
                showMessage(err.message || "Could not decline challenge.", "error");
                await refresh();
              }
            },
          });

          list.appendChild(
            el(
              "div",
              { class: "list-item" },
              el(
                "div",
                { class: "list-item-main" },
                el("span", { class: "game-link-title", text: senderName }),
                el("span", {
                  class: "small dim",
                  text: `${formatMode(g.mode)} · ${formatDateTime(g.created_at)}`,
                }),
              ),
              el("div", { class: "row" }, acceptBtn, declineBtn),
            ),
          );
        }
        incomingCard.appendChild(list);
      }

      // Outgoing challenges
      clear(outgoingCard);
      outgoingCard.appendChild(el("div", { class: "card-header" }, el("h2", { text: "Outgoing challenges" })));
      if (outgoing.length === 0) {
        outgoingCard.appendChild(emptyState("No outgoing challenges."));
      } else {
        const list = el("div", { class: "list" });
        for (const g of outgoing) {
          const oppName = nameOf(otherOf(g));
          const cancelBtn = el("button", {
            type: "button",
            class: "btn btn-sm btn-danger",
            text: "Cancel",
            onClick: async () => {
              const ok = await confirmDialog({
                title: "Cancel challenge?",
                message: `Cancel your challenge to ${oppName}?`,
                confirmLabel: "Cancel challenge",
                danger: true,
              });
              if (!ok) return;
              clear(msgSlot);
              try {
                await gameAction({ action: "cancel", game_id: g.id });
                showMessage("Challenge cancelled.", "info");
                await refresh();
              } catch (err) {
                showMessage(err.message || "Could not cancel challenge.", "error");
                await refresh();
              }
            },
          });

          list.appendChild(
            el(
              "div",
              { class: "list-item" },
              el(
                "div",
                { class: "list-item-main" },
                el("span", { class: "game-link-title", text: `To ${oppName}` }),
                el("span", {
                  class: "small dim",
                  text: `${formatMode(g.mode)} · ${formatDateTime(g.created_at)}`,
                }),
              ),
              cancelBtn,
            ),
          );
        }
        outgoingCard.appendChild(list);
      }
    } catch (err) {
      if (disposed) return;
      showMessage(err.message || "Could not load challenges.", "error");
    }
  }

  // Initial load placeholders
  currentCard.appendChild(el("div"));
  challengeCard.appendChild(loadingState("Loading players..."));
  incomingCard.appendChild(el("div", { class: "card-header" }, el("h2", { text: "Incoming challenges" })));
  outgoingCard.appendChild(el("div", { class: "card-header" }, el("h2", { text: "Outgoing challenges" })));

  refresh();

  const sb = getSupabase();
  if (sb) {
    channel = sb
      .channel(`play-${profile.id}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "games" },
        () => {
          refresh();
        },
      )
      .subscribe();
  }

  const onVisible = () => {
    if (document.visibilityState === "visible") refresh();
  };
  document.addEventListener("visibilitychange", onVisible);

  return () => {
    disposed = true;
    document.removeEventListener("visibilitychange", onVisible);
    if (channel && sb) {
      sb.removeChannel(channel);
    }
  };
}
