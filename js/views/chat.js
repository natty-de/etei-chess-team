import { alertBox, clear, closeModal, confirmDialog, el, emptyState, loadingState, showModal } from "../dom.js";
import { createNavIcon } from "../icons.js";
import { appendSafeLinkedText } from "../linkify.js";
import {
  chatAction,
  fetchActivePlayers,
  fetchChatSummary,
  fetchConversationMessages,
  fetchProfilesByIds,
} from "../supabase.js";

const MAX_LEN = 1000;
const PAGE_SIZE = 30;
const EDIT_WINDOW_MS = 60 * 60 * 1000;

function canEditMessage(msg, profile) {
  if (!msg || !profile || msg.deleted_at || msg.sender_id !== profile.id) return false;
  const createdMs = Date.parse(msg.created_at);
  return Number.isFinite(createdMs) && Date.now() - createdMs <= EDIT_WINDOW_MS;
}

function formatMsgTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  const timeStr = d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  if (sameDay) return timeStr;
  return `${d.toLocaleDateString(undefined, { month: "short", day: "numeric" })} ${timeStr}`;
}

export function renderChat(container, { profile, presence, chatNotifier, mode = "list", peerId = null }) {
  clear(container);

  if (!profile || !profile.active) {
    window.location.hash = "#/login";
    return () => {};
  }

  let disposed = false;
  let onlineIds = presence ? presence.getOnlineIds() : new Set();
  let summary = [];
  let activeConv = null; // { id, kind, peer_id, peer_name, blocked_by_me, blocked_by_peer }
  let messages = []; // ascending chronological order
  let hasOlder = false;
  let loadingOlder = false;
  let unsubPresence = null;
  let unsubMsgs = null;
  let msgListEl = null;
  let headerSlot = null;
  let statusSlot = null;
  let composerSlot = null;
  let roomErrSlot = null;
  let editingMsgId = null;
  let sending = false;
  let selectMode = false;
  const selectedIds = new Set();

  const isAdmin = profile.role === "admin";

  function cleanup() {
    disposed = true;
    if (chatNotifier) chatNotifier.setActiveConversation(null);
    if (unsubPresence) unsubPresence();
    if (unsubMsgs) unsubMsgs();
  }

  function renderListView() {
    if (chatNotifier) chatNotifier.setActiveConversation(null);
    clear(container);
    const root = el("div", { class: "stack" });
    const msgSlot = el("div");
    const listCard = el("section", { class: "card stack-sm" }, loadingState("Loading chats..."));
    const newDmCard = el("section", { class: "card stack-sm" });

    root.appendChild(
      el(
        "div",
        { class: "row-between" },
        el("h1", { text: "Chat" }),
        el("a", { href: "#/chat/team", class: "btn btn-sm btn-primary", text: "Team room" }),
      ),
    );
    root.appendChild(msgSlot);
    root.appendChild(listCard);
    root.appendChild(newDmCard);
    container.appendChild(root);

    function drawSummary() {
      clear(listCard);
      listCard.appendChild(el("h2", { text: "Conversations" }));
      if (summary.length === 0) {
        listCard.appendChild(emptyState("No conversations yet."));
        return;
      }
      const list = el("div", { class: "list" });
      for (const c of summary) {
        const isTeam = c.kind === "team";
        const href = isTeam ? "#/chat/team" : `#/chat/dm/${encodeURIComponent(c.peer_id)}`;
        const title = isTeam ? "Team room" : (c.peer_name || "Player");
        const online = !isTeam && onlineIds.has(c.peer_id);
        const unread = Number(c.unread_count || 0);

        let preview = isTeam ? "Chat with all active players and admin" : "Start a private chat";
        if (c.last_message_id) {
          const who = c.last_sender_id === profile.id ? "You: " : (c.last_sender_name ? `${c.last_sender_name}: ` : "");
          preview = c.last_deleted ? `${who}message deleted` : `${who}${String(c.last_body || "").slice(0, 60)}`;
        }

        list.appendChild(
          el(
            "a",
            { href, class: "list-item game-history-link" },
            el(
              "div",
              { class: "list-item-main" },
              el(
                "div",
                { class: "row", style: "gap: 0.45rem;" },
                !isTeam
                  ? el("span", {
                    class: `status-dot ${online ? "online" : "offline"}`,
                    title: online ? "Online" : "Offline",
                  })
                  : null,
                el("span", { class: "game-link-title", text: title }),
                isTeam ? el("span", { class: "badge badge-cyan", text: "Team" }) : null,
                (c.blocked_by_me || c.blocked_by_peer) ? el("span", { class: "badge badge-danger", text: "Blocked" }) : null,
              ),
              el("span", { class: "small dim", style: "overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 70vw;", text: preview }),
            ),
            unread > 0
              ? el("span", { class: "chat-unread-pill", text: unread > 99 ? "99+" : String(unread) })
              : null,
          ),
        );
      }
      listCard.appendChild(list);
    }

    async function loadList() {
      try {
        const [sum, activePlayers] = await Promise.all([
          fetchChatSummary(),
          fetchActivePlayers(),
        ]);
        if (disposed) return;
        summary = sum;
        drawSummary();

        clear(newDmCard);
        newDmCard.appendChild(el("h2", { text: "New private message" }));
        const others = activePlayers.filter((p) => p.id !== profile.id);
        if (others.length === 0) {
          newDmCard.appendChild(emptyState("No other active players yet."));
        } else {
          const select = el(
            "select",
            { class: "select" },
            el("option", { value: "", text: "Choose a player..." }),
            ...others.map((p) => el("option", { value: p.id, text: p.display_name })),
          );
          const startBtn = el("button", {
            type: "button",
            class: "btn btn-sm btn-primary",
            text: "Open chat",
            onClick: () => {
              if (!select.value) return;
              window.location.hash = `#/chat/dm/${encodeURIComponent(select.value)}`;
            },
          });
          newDmCard.appendChild(el("div", { class: "row", style: "flex-wrap: nowrap;" }, select, startBtn));
        }
      } catch (err) {
        if (!disposed) {
          clear(listCard);
          listCard.appendChild(alertBox(err.message || "Could not load chats.", "error"));
        }
      }
    }

    if (presence) {
      unsubPresence = presence.subscribe((next) => {
        onlineIds = next;
        if (!disposed && summary.length > 0) drawSummary();
      });
    }
    if (chatNotifier) {
      unsubMsgs = chatNotifier.subscribeMessages(() => {
        if (!disposed) loadList();
      });
    }
    loadList();
  }

  function renderRoomShell() {
    clear(container);
    headerSlot = el("div", { class: "chat-room-header" });
    roomErrSlot = el("div");
    statusSlot = el("div");
    msgListEl = el("div", { class: "chat-messages", role: "log", "aria-live": "polite" });
    composerSlot = el("div", { class: "chat-composer-wrap" });

    msgListEl.addEventListener("scroll", () => {
      if (msgListEl.scrollTop <= 40 && hasOlder && !loadingOlder && activeConv) {
        loadOlderMessages();
      }
    });

    const shell = el(
      "div",
      { class: "chat-shell" },
      headerSlot,
      roomErrSlot,
      statusSlot,
      msgListEl,
      composerSlot,
    );
    container.appendChild(shell);
  }

  function openResetTeamChatModal() {
    const confirmInput = el("input", {
      type: "text",
      class: "input",
      placeholder: "Type RESET TEAM CHAT",
      autocomplete: "off",
      style: "margin-top: 0.6rem;",
    });
    const errEl = el("div", { style: "margin-top: 0.45rem;" });
    const goBtn = el("button", {
      type: "button",
      class: "btn btn-danger btn-block",
      style: "margin-top: 0.7rem;",
      disabled: true,
      text: "Reset team chat permanently",
      onClick: async () => {
        clear(errEl);
        if (confirmInput.value.trim() !== "RESET TEAM CHAT") {
          errEl.appendChild(alertBox('Type "RESET TEAM CHAT" exactly to confirm.', "error"));
          return;
        }
        goBtn.disabled = true;
        goBtn.textContent = "Resetting...";
        try {
          await chatAction({ action: "reset_team_chat", confirm_text: "RESET TEAM CHAT" });
          closeModal(null);
          messages = [];
          selectedIds.clear();
          selectMode = false;
          renderRoomHeader();
          renderMessages();
          if (chatNotifier) chatNotifier.refresh();
        } catch (err) {
          errEl.appendChild(alertBox(err.message || "Could not reset team chat.", "error"));
          goBtn.disabled = confirmInput.value.trim() !== "RESET TEAM CHAT";
          goBtn.textContent = "Reset team chat permanently";
        }
      },
    });
    confirmInput.addEventListener("input", () => {
      goBtn.disabled = confirmInput.value.trim() !== "RESET TEAM CHAT";
    });
    confirmInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !goBtn.disabled) { e.preventDefault(); goBtn.click(); }
    });
    showModal({
      title: "Reset team chat?",
      message: "This permanently deletes ALL messages in the Team room for everyone. Private chats are NOT affected.",
      bodyNode: el("div", {}, confirmInput, errEl, goBtn),
      buttons: [{ label: "Cancel", value: null, class: "btn btn-ghost" }],
    });
  }

  function renderRoomHeader() {
    if (!headerSlot || !activeConv) return;
    clear(headerSlot);
    const isTeam = activeConv.kind === "team";
    const online = !isTeam && onlineIds.has(activeConv.peer_id);

    const left = el(
      "div",
      { class: "row", style: "gap: 0.45rem; min-width: 0;" },
      !isTeam
        ? el("span", {
          class: `status-dot ${online ? "online" : "offline"}`,
          title: online ? "Online" : "Offline",
        })
        : null,
      el("h2", {
        style: "overflow: hidden; text-overflow: ellipsis; white-space: nowrap;",
        text: isTeam ? "Team room" : (activeConv.peer_name || "Private chat"),
      }),
      isTeam ? el("span", { class: "badge badge-cyan", text: "Everyone" }) : null,
    );

    const rightItems = [];
    if (isTeam && isAdmin) {
      rightItems.push(
        el("button", {
          type: "button",
          class: selectMode ? "btn btn-sm btn-primary" : "btn btn-sm btn-ghost",
          text: selectMode ? "Done" : "Select",
          onClick: () => {
            selectMode = !selectMode;
            if (!selectMode) selectedIds.clear();
            renderRoomHeader();
            renderMessages();
          },
        }),
      );
      if (selectMode && selectedIds.size > 0) {
        rightItems.push(
          el("button", {
            type: "button",
            class: "btn btn-sm btn-danger",
            text: `Delete (${selectedIds.size})`,
            onClick: async () => {
              const ids = [...selectedIds];
              const ok = await confirmDialog({
                title: `Permanently delete ${ids.length} message(s)?`,
                message: "These team messages will vanish for everyone with no placeholder.",
                confirmLabel: "Delete permanently",
                danger: true,
              });
              if (!ok) return;
              clear(roomErrSlot);
              try {
                const res = await chatAction({ action: "perm_delete_team", message_ids: ids });
                const gone = new Set(res?.deleted_ids || ids);
                messages = messages.filter((m) => !gone.has(m.id));
                selectedIds.clear();
                selectMode = false;
                renderRoomHeader();
                renderMessages();
                if (chatNotifier) chatNotifier.refresh();
              } catch (err) {
                roomErrSlot.appendChild(alertBox(err.message || "Could not delete selected messages.", "error"));
              }
            },
          }),
        );
      }
      rightItems.push(
        el("button", {
          type: "button",
          class: "btn btn-sm btn-danger",
          text: "Reset chat",
          onClick: () => openResetTeamChatModal(),
        }),
      );
    }
    if (!isTeam) {
      rightItems.push(
        el("a", {
          href: `#/player/${encodeURIComponent(activeConv.peer_id)}`,
          class: "btn btn-sm btn-ghost",
          text: "Profile",
        }),
      );
      rightItems.push(
        el("button", {
          type: "button",
          class: "btn btn-sm btn-ghost",
          text: "Delete chat",
          onClick: async () => {
            const ok = await confirmDialog({
              title: "Delete chat for you?",
              message: "This clears the chat for you only. The other player keeps their copy.",
              confirmLabel: "Delete for me",
              danger: true,
            });
            if (!ok) return;
            try {
              await chatAction({ action: "delete_chat_for_me", conversation_id: activeConv.id, peer_id: activeConv.peer_id });
              messages = [];
              window.location.hash = "#/chat";
            } catch (err) {
              roomErrSlot.appendChild(alertBox(err.message || "Could not delete chat.", "error"));
            }
          },
        }),
      );
      rightItems.push(
        el("button", {
          type: "button",
          class: activeConv.blocked_by_me ? "btn btn-sm btn-primary" : "btn btn-sm btn-danger",
          text: activeConv.blocked_by_me ? "Unblock" : "Block",
          onClick: async () => {
            clear(roomErrSlot);
            const action = activeConv.blocked_by_me ? "unblock" : "block";
            if (action === "block") {
              const ok = await confirmDialog({
                title: `Block ${activeConv.peer_name || "this user"}?`,
                message: "This stops private messages in both directions until you unblock them.",
                confirmLabel: "Block",
                danger: true,
              });
              if (!ok) return;
            }
            try {
              await chatAction({ action, peer_id: activeConv.peer_id });
              activeConv.blocked_by_me = action === "block";
              renderRoomHeader();
              renderComposer();
            } catch (err) {
              roomErrSlot.appendChild(alertBox(err.message || "Could not update block status.", "error"));
            }
          },
        }),
      );
    }

    headerSlot.appendChild(el("div", { class: "row-between" }, left, el("div", { class: "row" }, ...rightItems)));
  }

  function renderMessages({ scrollToBottom = false, preserveHeight = 0 } = {}) {
    if (!msgListEl) return;
    clear(msgListEl);

    if (hasOlder) {
      msgListEl.appendChild(
        el(
          "div",
          { style: "text-align: center; padding: 0.2rem 0 0.5rem;" },
          el("button", {
            type: "button",
            class: "btn btn-sm btn-ghost",
            disabled: loadingOlder,
            text: loadingOlder ? "Loading..." : "Load older messages",
            onClick: loadOlderMessages,
          }),
        ),
      );
    }

    if (messages.length === 0) {
      msgListEl.appendChild(emptyState("No messages yet. Say hello!"));
    } else {
      for (const m of messages) {
        const isMine = m.sender_id === profile.id;
        const isDeleted = Boolean(m.deleted_at);
        const isEdited = Boolean(!isDeleted && m.edited_at);
        const canEdit = canEditMessage(m, profile);
        const canDelete = !isDeleted && (isMine || (isAdmin && activeConv?.kind === "team"));

        const bodyNode = el("div", {
          class: isDeleted ? "chat-bubble-text deleted" : "chat-bubble-text",
        });

        if (editingMsgId === m.id && canEdit) {
          const editInput = el("textarea", {
            class: "textarea small",
            rows: "2",
            maxlength: String(MAX_LEN),
          });
          editInput.value = m.body;
          const saveEditBtn = el("button", {
            type: "button",
            class: "btn btn-sm btn-primary",
            text: "Save",
            onClick: async () => {
              const nextText = editInput.value.trim();
              clear(roomErrSlot);
              if (!nextText) return;
              saveEditBtn.disabled = true;
              try {
                const res = await chatAction({ action: "edit", message_id: m.id, body: nextText });
                editingMsgId = null;
                if (res?.message) {
                  const idx = messages.findIndex((x) => x.id === m.id);
                  if (idx !== -1) messages[idx] = { ...messages[idx], ...res.message };
                }
                renderMessages();
              } catch (err) {
                roomErrSlot.appendChild(alertBox(err.message || "Could not edit message.", "error"));
                saveEditBtn.disabled = false;
              }
            },
          });
          const cancelEditBtn = el("button", {
            type: "button",
            class: "btn btn-sm btn-ghost",
            text: "Cancel",
            onClick: () => {
              editingMsgId = null;
              renderMessages();
            },
          });
          bodyNode.appendChild(el("div", { class: "stack-sm", style: "gap: 0.3rem;" }, editInput, el("div", { class: "row" }, saveEditBtn, cancelEditBtn)));
        } else if (isDeleted) {
          bodyNode.textContent = "message deleted";
        } else {
          appendSafeLinkedText(bodyNode, m.body);
        }

        const actionsWrap = [];
        if (canEdit && editingMsgId !== m.id) {
          actionsWrap.push(
            el(
              "button",
              {
                type: "button",
                class: "chat-del-btn",
                "aria-label": "Edit message",
                title: "Edit message (within 1 hour)",
                onClick: () => {
                  editingMsgId = m.id;
                  renderMessages();
                },
              },
              createNavIcon("edit", 14),
            ),
          );
        }
        if (canDelete) {
          actionsWrap.push(
            el(
              "button",
              {
                type: "button",
                class: "chat-del-btn",
                "aria-label": isAdmin && activeConv?.kind === "team" ? "Permanently delete message" : "Delete message",
                title: isAdmin && activeConv?.kind === "team" ? "Delete permanently (no placeholder)" : "Delete message",
                onClick: async () => {
                  const permTeam = isAdmin && activeConv?.kind === "team";
                  const ok = await confirmDialog({
                    title: permTeam ? "Permanently delete message?" : "Delete message?",
                    message: permTeam
                      ? "It will be removed completely for everyone with no 'message deleted' placeholder."
                      : "It will be replaced with 'message deleted'.",
                    confirmLabel: permTeam ? "Delete permanently" : "Delete",
                    danger: true,
                  });
                  if (!ok) return;
                  try {
                    if (permTeam) {
                      await chatAction({ action: "perm_delete_team", message_ids: [m.id] });
                      if (editingMsgId === m.id) editingMsgId = null;
                      messages = messages.filter((x) => x.id !== m.id);
                      selectedIds.delete(m.id);
                      renderRoomHeader();
                      renderMessages();
                      if (chatNotifier) chatNotifier.refresh();
                    } else {
                      const res = await chatAction({ action: "delete", message_id: m.id });
                      if (editingMsgId === m.id) editingMsgId = null;
                      const idx = messages.findIndex((x) => x.id === m.id);
                      if (idx !== -1 && res?.message) {
                        messages[idx] = { ...messages[idx], body: "", deleted_at: res.message.deleted_at };
                        renderMessages();
                      }
                    }
                  } catch (err) {
                    clear(roomErrSlot);
                    roomErrSlot.appendChild(alertBox(err.message || "Could not delete message.", "error"));
                  }
                },
              },
              createNavIcon("trash", 14),
            ),
          );
        }

        const selectCheckbox = (isAdmin && activeConv?.kind === "team" && selectMode)
          ? el("input", {
            type: "checkbox",
            class: "chat-select-cb",
            checked: selectedIds.has(m.id),
            "aria-label": "Select message",
            onChange: (e) => {
              if (e.target.checked) selectedIds.add(m.id);
              else selectedIds.delete(m.id);
              renderRoomHeader();
            },
          })
          : null;

        const metaRow = el(
          "div",
          { class: "chat-bubble-meta" },
          selectCheckbox,
          el("span", {
            class: "chat-sender-name",
            text: isMine ? "You" : (m.sender_name || "Deleted player"),
          }),
          el("span", { class: "dim", text: formatMsgTime(m.created_at) }),
          isEdited ? el("span", { class: "edited-tag", text: "edited" }) : null,
          actionsWrap.length ? el("span", { class: "chat-actions" }, ...actionsWrap) : null,
        );

        msgListEl.appendChild(
          el(
            "div",
            { class: `chat-msg-row ${isMine ? "mine" : "theirs"}` },
            el("div", { class: `chat-bubble ${isMine ? "mine" : "theirs"}` }, metaRow, bodyNode),
          ),
        );
      }
    }

    if (scrollToBottom) {
      msgListEl.scrollTop = msgListEl.scrollHeight;
    } else if (preserveHeight > 0) {
      msgListEl.scrollTop = Math.max(0, msgListEl.scrollHeight - preserveHeight);
    }
  }

  function renderComposer() {
    if (!composerSlot || !activeConv) return;
    clear(composerSlot);
    clear(statusSlot);

    if (activeConv.kind === "dm" && (activeConv.blocked_by_me || activeConv.blocked_by_peer)) {
      statusSlot.appendChild(
        alertBox(
          activeConv.blocked_by_me
            ? "You blocked this user. Unblock them to send private messages."
            : "Private messaging is blocked with this user.",
          "warn",
        ),
      );
      return;
    }

    const input = el("textarea", {
      class: "textarea chat-input",
      rows: "1",
      maxlength: String(MAX_LEN),
      placeholder: "Write a message (emoji & http/https links OK)...",
      "aria-label": "Message",
    });
    const counter = el("span", { class: "small dim", text: `0 / ${MAX_LEN}` });
    const sendBtn = el(
      "button",
      {
        type: "submit",
        class: "btn btn-primary chat-send-btn",
        "aria-label": "Send message",
        title: "Send",
      },
      createNavIcon("send", 18),
    );

    function updateCounter() {
      const len = Array.from(input.value).length;
      counter.textContent = `${len} / ${MAX_LEN}`;
      counter.style.color = len > MAX_LEN ? "var(--danger-text)" : "var(--text-dim)";
    }

    input.addEventListener("input", updateCounter);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        form.requestSubmit();
      }
    });

    const form = el(
      "form",
      {
        class: "chat-composer",
        onSubmit: async (e) => {
          e.preventDefault();
          if (sending) return;
          clear(roomErrSlot);
          const text = input.value.trim();
          if (!text) return;
          if (Array.from(text).length > MAX_LEN) {
            roomErrSlot.appendChild(alertBox(`Message must be ${MAX_LEN} characters or fewer.`, "error"));
            return;
          }
          sending = true;
          sendBtn.disabled = true;
          try {
            const payload = activeConv.id
              ? { action: "send", conversation_id: activeConv.id, body: text }
              : { action: "send", peer_id: activeConv.peer_id, body: text };
            const res = await chatAction(payload);
            input.value = "";
            updateCounter();
            if (res?.message?.conversation_id && !activeConv.id) {
              activeConv.id = res.message.conversation_id;
              if (chatNotifier) chatNotifier.setActiveConversation(activeConv.id);
            }
            if (res?.message && !messages.some((x) => x.id === res.message.id)) {
              messages.push(res.message);
              renderMessages({ scrollToBottom: true });
            }
            if (chatNotifier) chatNotifier.refresh();
          } catch (err) {
            roomErrSlot.appendChild(alertBox(err.message || "Could not send message.", "error"));
          } finally {
            sending = false;
            sendBtn.disabled = false;
            input.focus();
          }
        },
      },
      input,
      sendBtn,
    );

    composerSlot.appendChild(form);
    composerSlot.appendChild(el("div", { class: "row-between", style: "margin-top: 0.2rem;" }, counter));
  }

  async function markCurrentRead() {
    if (!activeConv || messages.length === 0) return;
    const latestId = messages[messages.length - 1]?.id || 0;
    if (latestId <= 0) return;
    try {
      await chatAction({ action: "mark_read", conversation_id: activeConv.id, last_read_message_id: latestId });
      if (chatNotifier) chatNotifier.refresh();
    } catch {
      // ignore
    }
  }

  async function loadOlderMessages() {
    if (!activeConv || loadingOlder || !hasOlder || messages.length === 0) return;
    loadingOlder = true;
    const prevHeight = msgListEl ? msgListEl.scrollHeight : 0;
    const oldestId = messages[0].id;
    try {
      const older = await fetchConversationMessages(activeConv.id, oldestId, PAGE_SIZE);
      if (disposed) return;
      hasOlder = older.length >= PAGE_SIZE;
      const asc = older.slice().reverse();
      const existingIds = new Set(messages.map((m) => m.id));
      const uniqueOlder = asc.filter((m) => !existingIds.has(m.id));
      messages = [...uniqueOlder, ...messages];
      renderMessages({ preserveHeight: prevHeight });
    } catch {
      // ignore
    } finally {
      loadingOlder = false;
    }
  }

  async function initRoom() {
    renderRoomShell();
    msgListEl.appendChild(loadingState("Loading messages..."));

    try {
      if (mode === "team") {
        const sum = await fetchChatSummary();
        const team = sum.find((c) => c.kind === "team");
        if (!team) throw new Error("Team room is not available.");
        activeConv = {
          id: team.conversation_id,
          kind: "team",
          peer_id: null,
          peer_name: "Team room",
          blocked_by_me: false,
          blocked_by_peer: false,
        };
      } else {
        const res = await chatAction({ action: "open_dm", peer_id: peerId });
        activeConv = {
          id: res.conversation?.id || null, // null when no message has been sent yet!
          kind: "dm",
          peer_id: res.peer.id,
          peer_name: res.peer.display_name,
          blocked_by_me: Boolean(res.blocked_by_me),
          blocked_by_peer: Boolean(res.blocked_by_peer),
        };
      }

      if (disposed) return;
      if (chatNotifier) chatNotifier.setActiveConversation(activeConv.id);
      renderRoomHeader();
      renderComposer();

      if (activeConv.id) {
        const recent = await fetchConversationMessages(activeConv.id, null, PAGE_SIZE);
        if (disposed) return;
        hasOlder = recent.length >= PAGE_SIZE;
        messages = recent.slice().reverse();
      } else {
        hasOlder = false;
        messages = [];
      }
      renderMessages({ scrollToBottom: true });
      markCurrentRead();

      if (presence) {
        unsubPresence = presence.subscribe((next) => {
          onlineIds = next;
          if (!disposed) renderRoomHeader();
        });
      }

      if (chatNotifier) {
        unsubMsgs = chatNotifier.subscribeMessages(async (payload) => {
          if (disposed || !activeConv) return;

          if (payload?.eventType === "DELETE") {
            const oldId = payload?.old?.id;
            if (oldId) {
              const prevLen = messages.length;
              messages = messages.filter((m) => m.id !== oldId);
              selectedIds.delete(oldId);
              if (messages.length !== prevLen) renderMessages();
            } else {
              // Fallback: refresh team room if full reset or missing old.id
              const fresh = await fetchConversationMessages(activeConv.id, null, PAGE_SIZE).catch(() => null);
              if (!disposed && fresh) {
                messages = fresh.slice().reverse();
                renderMessages();
              }
            }
            return;
          }

          if (!payload?.new) return;
          const row = payload.new;
          if (row.conversation_id !== activeConv.id) return;

          if (payload.eventType === "UPDATE") {
            const idx = messages.findIndex((m) => m.id === row.id);
            if (idx !== -1) {
              messages[idx] = {
                ...messages[idx],
                body: row.deleted_at ? "" : row.body,
                deleted_at: row.deleted_at,
                edited_at: row.edited_at || messages[idx].edited_at || null,
              };
              renderMessages();
            }
            return;
          }

          if (payload.eventType === "INSERT" && !messages.some((m) => m.id === row.id)) {
            let senderName = row.sender_id === profile.id ? profile.display_name : "";
            if (!senderName && row.sender_id) {
              const profs = await fetchProfilesByIds([row.sender_id]).catch(() => new Map());
              senderName = profs.get(row.sender_id)?.display_name || "Deleted player";
            } else if (!row.sender_id) {
              senderName = "Deleted player";
            }
            if (disposed) return;
            const nearBottom = msgListEl
              ? msgListEl.scrollHeight - msgListEl.scrollTop - msgListEl.clientHeight < 120
              : true;
            messages.push({ ...row, sender_name: senderName });
            renderMessages({ scrollToBottom: nearBottom });
            if (row.sender_id !== profile.id) markCurrentRead();
          }
        });
      }
    } catch (err) {
      if (!disposed) {
        clear(msgListEl);
        roomErrSlot.appendChild(alertBox(err.message || "Could not open chat.", "error"));
      }
    }
  }

  if (mode === "list") renderListView();
  else initRoom();

  return cleanup;
}
