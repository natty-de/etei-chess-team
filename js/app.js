import { createVisitorNotice, initActivityTracker, logActivityEvent } from "./activity.js";
import { createChallengeNotifier } from "./challenge-notifier.js";
import { createChatNotifier } from "./chat-notifier.js";
import { CONFIG, isConfigured } from "./config.js";
import { alertBox, clear, closeModal, el, loadingState, showModal } from "./dom.js";
import { createNavIcon } from "./icons.js";
import { createHelpWidget } from "./help-widget.js";
import { createBrandMark } from "./pieces.js";
import { createPresenceManager } from "./presence.js";
import { setMuted } from "./sound.js";
import { fetchMyAccountMeta, fetchMyPreferences, fetchMyProfile, getSupabase, signOut } from "./supabase.js";
import { applyTheme, loadLocalPrefs, normalizePrefs, saveLocalPrefs } from "./theme.js";
import { renderAdmin } from "./views/admin.js";
import { renderAnalysis } from "./views/analysis.js";
import { renderChat } from "./views/chat.js";
import { renderComputer } from "./views/computer.js";
import { renderCredits } from "./views/credits.js";
import { renderDeepReview } from "./views/deep-review.js";
import { renderGame } from "./views/game.js";
import { renderGeminiGuide } from "./views/gemini-guide.js";
import { renderHome } from "./views/home.js";
import { renderLogin } from "./views/login.js";
import { renderMyCoach } from "./views/my-coach.js";
import { renderPlay } from "./views/play.js";
import { renderPlayer } from "./views/player.js";
import { renderPlayers } from "./views/players.js";
import { renderProfile } from "./views/profile.js";
import { renderConfirmEmail, renderForgotPassword, renderResetPassword } from "./views/recovery.js";
import { renderReview } from "./views/review.js";
import { renderSettings } from "./views/settings.js";
import { renderSocial } from "./views/social.js";

const headerEl = document.getElementById("app-header");
const appEl = document.getElementById("app");
const drawerRoot = document.getElementById("drawer-root");

let currentProfile = null;
let currentAccountMeta = null;
let currentPrefs = applyTheme(loadLocalPrefs());
let routeCleanup = null;
let drawerOpen = false;
let hasPendingChallenge = false;
let chatUnreadCount = 0;
const routeHistory = [];
let lastHash = "";
let goingBack = false;

const presence = createPresenceManager();

const helpWidget = createHelpWidget({ getProfile: () => currentProfile });
document.body.appendChild(helpWidget.element);

const challengeNotifier = createChallengeNotifier({
  onPendingChange: (pending) => {
    hasPendingChallenge = pending;
    renderHeader(parseRoute());
  },
});

const chatNotifier = createChatNotifier({
  onUnreadChange: (count) => {
    chatUnreadCount = count;
    renderHeader(parseRoute());
  },
  getCurrentHash: () => window.location.hash || "#/",
});

function createBackBar() {
  return el(
    "div",
    { class: "back-bar" },
    el(
      "button",
      {
        type: "button",
        class: "back-arrow-btn",
        "aria-label": "Go back",
        title: "Go back",
        onClick: () => {
          const prev = routeHistory.pop();
          if (prev && prev !== (window.location.hash || "#/")) {
            goingBack = true;
            window.location.hash = prev;
          } else {
            goingBack = true;
            window.location.hash = "#/";
          }
        },
      },
      createNavIcon("backArrow", 20),
    ),
  );
}

function parseRoute() {
  const raw = window.location.hash || "#/";
  const path = raw.startsWith("#") ? raw.slice(1) : raw;
  const [cleanPath, queryStr = ""] = path.split("?");
  const params = new URLSearchParams(queryStr);
  const parts = (cleanPath || "/").split("/").filter(Boolean);

  if (parts.length === 0) return { name: "home" };
  if (parts[0] === "login") return { name: "login" };
  if (parts[0] === "forgot") return { name: "forgot" };
  if (parts[0] === "reset" && parts[1]) return { name: "reset", token: parts[1] };
  if (parts[0] === "confirm-email" && parts[1]) return { name: "confirm-email", token: parts[1] };
  if (parts[0] === "admin") return { name: "admin" };
  if (parts[0] === "players") return { name: "players" };
  if (parts[0] === "chat" && parts[1] === "team") return { name: "chat-team" };
  if (parts[0] === "chat" && parts[1] === "dm" && parts[2]) return { name: "chat-dm", peerId: parts[2] };
  if (parts[0] === "chat") return { name: "chat" };
  if (parts[0] === "my-coach") return { name: "my-coach" };
  if (parts[0] === "deep-review") return { name: "deep-review" };
  if (parts[0] === "social") return { name: "social" };
  if (parts[0] === "invite" && parts[1]) return { name: "invite", code: parts[1] };
  if (parts[0] === "gemini-guide") return { name: "gemini-guide" };
  if (parts[0] === "play") return { name: "play", challengePeerId: params.get("challenge") || null };
  if (parts[0] === "profile") return { name: "profile" };
  if (parts[0] === "settings") return { name: "settings" };
  if (parts[0] === "computer" && parts[1] === "review") return { name: "computer-review" };
  if (parts[0] === "computer") return { name: "computer" };
  if (parts[0] === "play-coach") return { name: "play-coach", trainMode: params.get("train") === "1" };
  if (parts[0] === "analysis") return { name: "analysis", gameId: params.get("game") || null, fen: params.get("fen") || null };
  if (parts[0] === "credits") return { name: "credits" };
  if (parts[0] === "player" && parts[1]) return { name: "player", id: parts[1] };
  if (parts[0] === "game" && parts[1] && parts[2] === "review") return { name: "review", id: parts[1] };
  if (parts[0] === "game" && parts[1]) return { name: "game", id: parts[1] };
  return { name: "home" };
}

function closeDrawer() {
  if (!drawerOpen) return;
  drawerOpen = false;
  document.removeEventListener("keydown", onDrawerKey);
  clear(drawerRoot);
}

function onDrawerKey(e) {
  if (e.key === "Escape") closeDrawer();
}

function openDrawer() {
  if (drawerOpen) {
    closeDrawer();
    return;
  }
  drawerOpen = true;
  clear(drawerRoot);

  const items = [];
  if (currentProfile) {
    items.push(
      el(
        "div",
        { class: "drawer-user" },
        el("div", { class: "drawer-user-name", text: currentProfile.display_name || currentProfile.username }),
        el(
          "div",
          { class: "row", style: "gap: 0.35rem; margin-top: 0.2rem;" },
          el("span", { class: "small dim", text: `@${currentProfile.username}` }),
          el("span", {
            class: "badge badge-cyan",
            text: currentProfile.role === "admin" ? "Admin" : "Player",
          }),
        ),
      ),
      el("a", { href: "#/profile", class: "drawer-link", onClick: closeDrawer }, createNavIcon("profile", 19), el("span", { text: "Profile" })),
      el("a", { href: "#/social", class: "drawer-link", onClick: closeDrawer }, createNavIcon("players", 19), el("span", { text: "Friends & Quick Match" })),
      el("a", { href: "#/my-coach", class: "drawer-link", onClick: closeDrawer }, createNavIcon("coach", 19), el("span", { text: "My Coach" })),
      el("a", { href: "#/deep-review", class: "drawer-link", onClick: closeDrawer }, createNavIcon("coach", 19), el("span", { text: "Coach Lab" })),
      el("a", { href: "#/computer", class: "drawer-link", onClick: closeDrawer }, createNavIcon("computer", 19), el("span", { text: "Vs Computer" })),
      currentProfile.role === "player"
        ? el("a", { href: "#/play-coach", class: "drawer-link", onClick: closeDrawer }, createNavIcon("coach", 19), el("span", { text: "Play Coach" }))
        : null,
      currentProfile.role === "admin"
        ? el("a", { href: "#/admin", class: "drawer-link", onClick: closeDrawer }, createNavIcon("admin", 19), el("span", { text: "Admin" }))
        : null,
      el("a", { href: "#/settings", class: "drawer-link", onClick: closeDrawer }, createNavIcon("settings", 19), el("span", { text: "Settings" })),
      el("div", { class: "divider" }),
      el(
        "button",
        {
          type: "button",
          class: "drawer-link drawer-logout",
          onClick: async () => {
            closeDrawer();
            challengeNotifier.stop();
            chatNotifier.stop();
            presence.stop();
            await signOut();
            currentProfile = null;
            currentAccountMeta = null;
            helpWidget.syncAccount(null);
            window.location.hash = "#/";
            renderRoute();
          },
        },
        createNavIcon("logout", 19),
        el("span", { text: "Log out" }),
      ),
    );
  } else {
    items.push(
      el(
        "div",
        { class: "drawer-user" },
        el("div", { class: "drawer-user-name", text: "Visitor" }),
      ),
      el("a", { href: "#/computer", class: "drawer-link", onClick: closeDrawer }, createNavIcon("computer", 19), el("span", { text: "Vs Computer" })),
      el("a", { href: "#/settings", class: "drawer-link", onClick: closeDrawer }, createNavIcon("settings", 19), el("span", { text: "Settings" })),
      el("a", { href: "#/login", class: "drawer-link drawer-primary", onClick: closeDrawer }, createNavIcon("login", 19), el("span", { text: "Log in" })),
    );
  }

  const panel = el(
    "aside",
    { class: "drawer-panel", role: "dialog", "aria-label": "Account menu" },
    el(
      "div",
      { class: "row-between", style: "margin-bottom: 0.6rem;" },
      el("strong", { text: "Menu" }),
      el(
        "button",
        {
          type: "button",
          class: "icon-btn",
          "aria-label": "Close menu",
          onClick: closeDrawer,
        },
        createNavIcon("close", 20),
      ),
    ),
    el("div", { class: "stack-sm" }, ...items),
  );

  const backdrop = el(
    "div",
    {
      class: "drawer-backdrop",
      onClick: (e) => {
        if (e.target === backdrop) closeDrawer();
      },
    },
    panel,
  );

  document.addEventListener("keydown", onDrawerKey);
  drawerRoot.appendChild(backdrop);
}

function navIconLink(routeName, href, iconName, label, isActive, showPulse = false, badgeCount = 0) {
  const fullLabel = badgeCount > 0
    ? `${label} (${badgeCount} unread)`
    : showPulse
      ? `${label} (pending challenge)`
      : label;
  return el(
    "a",
    {
      href,
      class: `icon-nav-link${isActive ? " active" : ""}`,
      "aria-label": fullLabel,
      title: fullLabel,
      "aria-current": isActive ? "page" : false,
    },
    createNavIcon(iconName, 20),
    badgeCount > 0
      ? el("span", { class: "nav-unread-badge", "aria-hidden": "true", text: badgeCount > 99 ? "99+" : String(badgeCount) })
      : showPulse
        ? el("span", { class: "nav-pulse-dot", "aria-hidden": "true" })
        : null,
  );
}

function openPlayPicker() {
  const choices = [];
  if (currentProfile?.role === "player") {
    choices.push(
      el("a", { href: "#/play", class: "btn btn-primary btn-block", text: "Play vs player (Online / On board)", onClick: () => closeModal(null) }),
      el("a", { href: "#/play-coach", class: "btn btn-block", text: "Play Coach", onClick: () => closeModal(null) }),
    );
  }
  choices.push(
    el("a", { href: "#/computer", class: "btn btn-block", text: "Vs Computer", onClick: () => closeModal(null) }),
  );
  showModal({
    title: "Play",
    bodyNode: el("div", { class: "stack-sm", style: "margin-top: 0.6rem;" }, ...choices),
    buttons: [{ label: "Close", value: null, class: "btn btn-ghost" }],
  });
}

function renderHeader(route) {
  clear(headerEl);
  document.title = CONFIG.TEAM_NAME;

  const isPlayActive = route.name === "play" || route.name === "game" || route.name === "computer" || route.name === "play-coach" || route.name === "computer-review";
  const playBtn = el(
    "button",
    {
      type: "button",
      class: `icon-nav-link${isPlayActive ? " active" : ""}`,
      "aria-label": hasPendingChallenge ? "Play (pending challenge)" : "Play",
      title: "Play",
      onClick: openPlayPicker,
    },
    createNavIcon("play", 20),
    hasPendingChallenge ? el("span", { class: "nav-pulse-dot", "aria-hidden": "true" }) : null,
  );

  // Un-crowded primary top icons; secondary items live in the Account menu drawer.
  const navItems = [
    navIconLink("home", "#/", "home", "Home", route.name === "home"),
    navIconLink("players", "#/players", "players", "Players", route.name === "players" || route.name === "player"),
    playBtn,
  ];

  if (currentProfile?.active) {
    navItems.push(
      navIconLink(
        "chat",
        "#/chat",
        "chat",
        "Chat",
        route.name === "chat" || route.name === "chat-team" || route.name === "chat-dm",
        false,
        chatUnreadCount,
      ),
    );
  }

  navItems.push(
    navIconLink(
      "analysis",
      "#/analysis",
      "analysis",
      "Analysis board",
      route.name === "analysis" || route.name === "review",
    ),
  );

  const profileBtn = el(
    "button",
    {
      type: "button",
      class: `icon-nav-link profile-trigger${route.name === "profile" || route.name === "settings" || route.name === "admin" || route.name === "my-coach" ? " active" : ""}`,
      "aria-label": currentProfile ? "Account menu" : "Account & settings",
      title: currentProfile ? "Account menu" : "Account & settings",
      onClick: openDrawer,
    },
    createNavIcon("profile", 20),
  );

  headerEl.appendChild(
    el(
      "div",
      { class: "header-inner" },
      el(
        "a",
        { href: "#/", class: "brand" },
        createBrandMark(),
        el("span", { class: "brand-name", text: CONFIG.TEAM_NAME }),
      ),
      el("nav", { class: "nav-links", "aria-label": "Main navigation" }, ...navItems, profileBtn),
    ),
  );
}

async function syncAccountPreferences() {
  if (!currentProfile) return;
  try {
    const remote = await fetchMyPreferences();
    if (remote) {
      const local = loadLocalPrefs();
      const merged = normalizePrefs({
        board_theme: remote.board_theme ?? local.board_theme,
        accent_color: remote.accent_color ?? local.accent_color,
        game_options: remote.game_options ?? local.game_options,
      });
      currentPrefs = applyTheme(saveLocalPrefs(merged));
      setMuted(!merged.game_options.play.sound);
    }
  } catch {
    // Keep local theme if offline
  }
}

const BIT_HIDDEN_ROUTES = new Set([
  "game",
  "computer",
  "play-coach",
  "analysis",
  "review",
  "computer-review",
  "chat",
  "chat-team",
  "chat-dm",
]);

function renderRoute() {
  closeDrawer();
  if (typeof routeCleanup === "function") {
    routeCleanup();
    routeCleanup = null;
  }

  const currentHash = window.location.hash || "#/";
  if (!goingBack && lastHash && lastHash !== currentHash) {
    routeHistory.push(lastHash);
    if (routeHistory.length > 30) routeHistory.shift();
  }
  goingBack = false;
  lastHash = currentHash;

  const route = parseRoute();
  helpWidget.syncAccount(currentProfile);
  helpWidget.setVisible(!BIT_HIDDEN_ROUTES.has(route.name));
  document.body.classList.toggle("has-chat-open", route.name === "chat-team" || route.name === "chat-dm");
  logActivityEvent("page_view", { page: currentHash });
  renderHeader(route);

  // Back arrow at top left of every inner page (except Home)
  let viewTarget = appEl;
  clear(appEl);
  if (route.name !== "home") {
    appEl.appendChild(createBackBar());
    viewTarget = el("div");
    appEl.appendChild(viewTarget);
  }

  switch (route.name) {
    case "home":
      renderHome(viewTarget, { profile: currentProfile, accountMeta: currentAccountMeta });
      break;
    case "players":
      if (currentProfile && currentProfile.role !== "admin" && currentAccountMeta?.is_team_member === false) {
        viewTarget.appendChild(alertBox("Team pages are private to ETEI team members.", "warn"));
        break;
      }
      routeCleanup = renderPlayers(viewTarget, { profile: currentProfile, presence });
      break;
    case "player":
      if (currentProfile && currentProfile.role !== "admin" && currentAccountMeta?.is_team_member === false) {
        viewTarget.appendChild(alertBox("Team pages are private to ETEI team members.", "warn"));
        break;
      }
      renderPlayer(viewTarget, route.id, { profile: currentProfile, presence });
      break;
    case "chat":
      if (currentProfile && currentProfile.role !== "admin" && currentAccountMeta?.is_team_member === false) {
        viewTarget.appendChild(alertBox("Chat is for ETEI team members only.", "warn"));
        break;
      }
      routeCleanup = renderChat(viewTarget, { profile: currentProfile, presence, chatNotifier, mode: "list" });
      break;
    case "chat-team":
      if (currentProfile && currentProfile.role !== "admin" && currentAccountMeta?.is_team_member === false) {
        viewTarget.appendChild(alertBox("Chat is for ETEI team members only.", "warn"));
        break;
      }
      routeCleanup = renderChat(viewTarget, { profile: currentProfile, presence, chatNotifier, mode: "team" });
      break;
    case "chat-dm":
      if (currentProfile && currentProfile.role !== "admin" && currentAccountMeta?.is_team_member === false) {
        viewTarget.appendChild(alertBox("Chat is for ETEI team members only.", "warn"));
        break;
      }
      routeCleanup = renderChat(viewTarget, {
        profile: currentProfile,
        presence,
        chatNotifier,
        mode: "dm",
        peerId: route.peerId,
      });
      break;
    case "game":
      routeCleanup = renderGame(viewTarget, route.id, { profile: currentProfile });
      break;
    case "review":
      routeCleanup = renderReview(viewTarget, route.id, { profile: currentProfile });
      break;
    case "computer":
      routeCleanup = renderComputer(viewTarget, { profile: currentProfile, mode: "computer" });
      break;
    case "play-coach":
      routeCleanup = renderComputer(viewTarget, { profile: currentProfile, mode: "coach", trainMode: route.trainMode });
      break;
    case "computer-review":
      routeCleanup = renderReview(viewTarget, null, { profile: currentProfile, isComputer: true });
      break;
    case "my-coach":
      routeCleanup = renderMyCoach(viewTarget, { profile: currentProfile });
      break;
    case "deep-review":
      routeCleanup = renderDeepReview(viewTarget, { profile: currentProfile });
      break;
    case "social":
      routeCleanup = renderSocial(viewTarget, { profile: currentProfile });
      break;
    case "invite":
      routeCleanup = renderSocial(viewTarget, { profile: currentProfile, inviteCode: route.code });
      break;
    case "gemini-guide":
      renderGeminiGuide(viewTarget);
      break;
    case "analysis":
      routeCleanup = renderAnalysis(viewTarget, { profile: currentProfile, gameId: route.gameId, initialFen: route.fen });
      break;
    case "credits":
      renderCredits(viewTarget);
      break;
    case "settings":
      renderSettings(viewTarget, {
        profile: currentProfile,
        currentPrefs,
        onPrefsChanged: (next) => {
          currentPrefs = next;
        },
      });
      break;
    case "login":
      renderLogin(viewTarget, {
        currentProfile,
        onSignedIn: async (profile) => {
          currentProfile = profile;
          currentAccountMeta = await fetchMyAccountMeta().catch(() => null);
          helpWidget.syncAccount(profile);
          logActivityEvent("login");
          await syncAccountPreferences();
          presence.start(profile);
          challengeNotifier.start(profile);
          chatNotifier.start(profile);
        },
      });
      break;
    case "forgot":
      renderForgotPassword(viewTarget);
      break;
    case "reset":
      renderResetPassword(viewTarget, route.token);
      break;
    case "confirm-email":
      renderConfirmEmail(viewTarget, route.token);
      break;
    case "admin":
      routeCleanup = renderAdmin(viewTarget, { profile: currentProfile });
      break;
    case "play":
      routeCleanup = renderPlay(viewTarget, { profile: currentProfile, challengePeerId: route.challengePeerId });
      challengeNotifier.refresh();
      break;
    case "profile":
      renderProfile(viewTarget, {
        profile: currentProfile,
        onProfileUpdated: (updated) => {
          currentProfile = updated;
          renderHeader(parseRoute());
        },
      });
      break;
    default:
      renderHome(viewTarget, { profile: currentProfile });
      break;
  }
}

function withTimeout(promise, ms, label = "Request") {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`${label} timed out`)), ms)),
  ]);
}

async function init() {
  // Always render header + loading state immediately so refresh never shows only Credits & Licenses!
  renderHeader(parseRoute());
  clear(appEl);
  appEl.appendChild(loadingState("Loading..."));

  if (isConfigured()) {
    try {
      currentProfile = await withTimeout(fetchMyProfile(), 10000, "Session check");
      if (currentProfile && !currentProfile.active) {
        await signOut();
        currentProfile = null;
        currentAccountMeta = null;
        helpWidget.syncAccount(null);
      } else if (currentProfile) {
        helpWidget.syncAccount(currentProfile);
        currentAccountMeta = await fetchMyAccountMeta().catch(() => null);
        // Do not block first paint on preference sync
        syncAccountPreferences().catch(() => {});
        presence.start(currentProfile);
        challengeNotifier.start(currentProfile);
        chatNotifier.start(currentProfile);
      }
    } catch {
      currentProfile = null;
      clear(appEl);
      appEl.appendChild(
        el(
          "div",
          { class: "card stack-sm", style: "max-width: 420px; margin: 1rem auto;" },
          alertBox("Connection is slow or unavailable.", "warn"),
          el("button", { type: "button", class: "btn btn-primary", text: "Retry", onClick: () => init() }),
        ),
      );
      window.addEventListener("hashchange", renderRoute);
      return;
    }

    const sb = getSupabase();
    if (sb) {
      sb.auth.onAuthStateChange((event) => {
        if (event === "SIGNED_OUT") {
          currentProfile = null;
          currentAccountMeta = null;
          helpWidget.syncAccount(null);
          presence.stop();
          challengeNotifier.stop();
          chatNotifier.stop();
          renderHeader(parseRoute());
        }
      });
    }
  }

  initActivityTracker({ getProfile: () => currentProfile });
  if (!currentProfile) {
    const notice = createVisitorNotice();
    if (notice) document.body.appendChild(notice);
  }
  window.addEventListener("hashchange", renderRoute);
  renderRoute();
}

init();
