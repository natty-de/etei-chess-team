import { alertBox, clear, confirmDialog, el, emptyState, loadingState } from "../dom.js";
import { copyText } from "../export.js";
import { socialAction } from "../supabase.js";

export function renderSocial(container, { profile, inviteCode = null }) {
  clear(container);
  if (!profile || !profile.active) {
    container.appendChild(
      el(
        "div",
        { class: "card stack-sm", style: "max-width: 440px; margin: 1rem auto;" },
        el("h1", { text: "Friends & Quick Match" }),
        alertBox("Log in to add friends, quick match, or use invite links.", "warn"),
        el("a", { href: "#/login", class: "btn btn-primary", text: "Log in" }),
      ),
    );
    return () => {};
  }

  let disposed = false;
  let matchTimer = null;
  let waitSec = 0;
  let inQueue = false;

  const msgSlot = el("div");
  const matchCard = el("section", { class: "card stack-sm" });
  const inviteCard = el("section", { class: "card stack-sm" });
  const friendsCard = el("section", { class: "card stack-sm" }, loadingState("Loading friends..."));
  const searchCard = el("section", { class: "card stack-sm" });

  function setMsg(text, kind = "info") {
    clear(msgSlot);
    if (text) msgSlot.appendChild(alertBox(text, kind));
  }

  function stopQueue() {
    inQueue = false;
    if (matchTimer) { clearInterval(matchTimer); matchTimer = null; }
    socialAction({ action: "quick_match_leave" }).catch(() => {});
  }

  function renderMatchCard(offerComputer = false) {
    clear(matchCard);
    matchCard.appendChild(el("h2", { text: "Quick Match" }));
    if (inQueue) {
      matchCard.appendChild(el("div", { class: "small muted", text: `Searching for an opponent... ${waitSec}s` }));
      matchCard.appendChild(
        el("div", { class: "row" },
          el("button", { type: "button", class: "btn btn-sm btn-ghost", text: "Cancel", onClick: () => { stopQueue(); renderMatchCard(); } }),
        ),
      );
      return;
    }
    if (offerComputer) {
      matchCard.appendChild(alertBox("No player found in 30 seconds. Want to play a computer opponent at your level? (Clearly labelled as a computer.)", "warn"));
      matchCard.appendChild(
        el("div", { class: "row" },
          el("a", { href: "#/computer", class: "btn btn-primary btn-sm", text: "Play computer" }),
          el("button", { type: "button", class: "btn btn-sm btn-ghost", text: "Try again", onClick: startQuickMatch }),
        ),
      );
      return;
    }
    matchCard.appendChild(
      el("div", { class: "row" },
        el("button", { type: "button", class: "btn btn-primary btn-sm", text: "Find opponent (5+0)", onClick: startQuickMatch }),
      ),
    );
  }

  async function startQuickMatch() {
    setMsg("");
    inQueue = true;
    waitSec = 0;
    renderMatchCard();
    try {
      const res = await socialAction({ action: "quick_match_join", time_initial_ms: 300000, time_increment_ms: 0 });
      if (res.matched && res.game?.id) {
        inQueue = false;
        window.location.hash = `#/game/${res.game.id}`;
        return;
      }
      matchTimer = setInterval(async () => {
        if (disposed || !inQueue) return;
        waitSec += 3;
        renderMatchCard();
        if (waitSec >= 30) {
          stopQueue();
          renderMatchCard(true);
          return;
        }
        try {
          const poll = await socialAction({ action: "quick_match_join", time_initial_ms: 300000, time_increment_ms: 0 });
          if (poll.matched && poll.game?.id) {
            stopQueue();
            window.location.hash = `#/game/${poll.game.id}`;
          }
        } catch {}
      }, 3000);
    } catch (err) {
      inQueue = false;
      renderMatchCard();
      setMsg(err.message || "Could not join quick match.", "error");
    }
  }

  function renderInviteCard() {
    clear(inviteCard);
    inviteCard.appendChild(el("h2", { text: "Invite link" }));
    const btn = el("button", {
      type: "button",
      class: "btn btn-sm",
      text: "Create shareable game link",
      onClick: async () => {
        try {
          const res = await socialAction({ action: "create_invite", time_initial_ms: 300000, time_increment_ms: 0 });
          const link = `${window.location.origin}${window.location.pathname}#/invite/${res.code}`;
          const ok = await copyText(link);
          setMsg(ok ? `Invite link copied: ${link}` : link, "info");
        } catch (err) {
          setMsg(err.message || "Could not create invite.", "error");
        }
      },
    });
    inviteCard.appendChild(el("div", { class: "row" }, btn));
  }

  async function loadFriends() {
    try {
      const res = await socialAction({ action: "list_friends" });
      if (disposed) return;
      const list = res.friends || [];
      clear(friendsCard);
      friendsCard.appendChild(el("h2", { text: "Friends & requests" }));
      if (list.length === 0) {
        friendsCard.appendChild(emptyState("No friends yet."));
        return;
      }
      const wrap = el("div", { class: "list" });
      for (const f of list) {
        const actions = [];
        if (f.status === "pending" && f.incoming) {
          actions.push(
            el("button", {
              type: "button",
              class: "btn btn-sm btn-primary",
              text: "Accept",
              onClick: async () => {
                await socialAction({ action: "respond_friend", friendship_id: f.id, accept: true });
                loadFriends();
              },
            }),
            el("button", {
              type: "button",
              class: "btn btn-sm btn-ghost",
              text: "Decline",
              onClick: async () => {
                await socialAction({ action: "respond_friend", friendship_id: f.id, accept: false });
                loadFriends();
              },
            }),
          );
        } else if (f.status === "accepted") {
          actions.push(
            el("a", { href: `#/play?challenge=${encodeURIComponent(f.peer_id)}`, class: "btn btn-sm btn-primary", text: "Challenge" }),
            el("button", {
              type: "button",
              class: "btn btn-sm btn-ghost",
              text: "Report",
              onClick: async () => {
                const reason = window.prompt("Report reason (short):", "Unsporting behavior");
                if (!reason) return;
                await socialAction({ action: "report_user", target_user_id: f.peer_id, reason });
                setMsg("Report submitted.", "info");
              },
            }),
            el("button", {
              type: "button",
              class: "btn btn-sm btn-danger",
              text: "Remove",
              onClick: async () => {
                const ok = await confirmDialog({ title: `Remove ${f.display_name}?`, confirmLabel: "Remove", danger: true });
                if (!ok) return;
                await socialAction({ action: "remove_friend", friendship_id: f.id });
                loadFriends();
              },
            }),
          );
        } else {
          actions.push(el("span", { class: "small dim", text: "Pending" }));
        }
        wrap.appendChild(
          el("div", { class: "list-item" },
            el("div", { class: "list-item-main" },
              el("strong", { text: f.display_name }),
              el("span", { class: "small dim", text: `Rating ~${f.rating}` }),
            ),
            el("div", { class: "row" }, ...actions),
          ),
        );
      }
      friendsCard.appendChild(wrap);
    } catch (err) {
      if (!disposed) {
        clear(friendsCard);
        friendsCard.appendChild(alertBox(err.message || "Could not load friends.", "error"));
      }
    }
  }

  function renderSearch() {
    clear(searchCard);
    const inp = el("input", { class: "input", type: "text", placeholder: "Search player name..." });
    const outSlot = el("div", { class: "list" });
    const runSearch = async () => {
      clear(outSlot);
      if (inp.value.trim().length < 2) return;
      try {
        const res = await socialAction({ action: "search_players", query: inp.value.trim() });
        const rows = res.players || [];
        if (rows.length === 0) {
          outSlot.appendChild(emptyState("No players found."));
          return;
        }
        for (const p of rows) {
          outSlot.appendChild(
            el("div", { class: "list-item" },
              el("div", { class: "list-item-main" }, el("strong", { text: p.display_name }), el("span", { class: "small dim", text: `Rating ~${p.rating}` })),
              el("button", {
                type: "button",
                class: "btn btn-sm btn-primary",
                text: "Add friend",
                onClick: async () => {
                  try {
                    await socialAction({ action: "request_friend", target_id: p.id });
                    setMsg(`Friend request sent to ${p.display_name}.`, "info");
                    loadFriends();
                  } catch (err) {
                    setMsg(err.message || "Could not send request.", "error");
                  }
                },
              }),
            ),
          );
        }
      } catch (err) {
        setMsg(err.message || "Search failed.", "error");
      }
    };
    const btn = el("button", { type: "submit", class: "btn btn-sm btn-primary", text: "Search" });
    searchCard.appendChild(el("h2", { text: "Find players" }));
    searchCard.appendChild(el("form", { class: "row", style: "flex-wrap: nowrap;", onSubmit: (e) => { e.preventDefault(); runSearch(); } }, inp, btn));
    searchCard.appendChild(outSlot);
  }

  renderMatchCard();
  renderInviteCard();
  renderSearch();
  loadFriends();

  if (inviteCode) {
    (async () => {
      try {
        const res = await socialAction({ action: "claim_invite", code: inviteCode });
        if (res?.game?.id) window.location.hash = `#/game/${res.game.id}`;
      } catch (err) {
        setMsg(err.message || "Could not join invite link.", "error");
      }
    })();
  }

  container.appendChild(
    el("div", { class: "stack" }, el("h1", { text: "Friends & Play" }), msgSlot, matchCard, inviteCard, searchCard, friendsCard),
  );

  return () => {
    disposed = true;
    stopQueue();
  };
}
