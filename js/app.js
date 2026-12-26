import { createChallengeNotifier } from "./challenge-notifier.js";
import { CONFIG, isConfigured } from "./config.js";
import { clear, el } from "./dom.js";
import { createNavIcon } from "./icons.js";
import { createBrandMark } from "./pieces.js";
import { setMuted } from "./sound.js";
import { fetchMyPreferences, fetchMyProfile, getSupabase, signOut } from "./supabase.js";
import { applyTheme, loadLocalPrefs, normalizePrefs, saveLocalPrefs } from "./theme.js";
import { renderAdmin } from "./views/admin.js";
import { renderAnalysis } from "./views/analysis.js";
import { renderComputer } from "./views/computer.js";
import { renderCredits } from "./views/credits.js";
import { renderGame } from "./views/game.js";
import { renderHome } from "./views/home.js";
import { renderLogin } from "./views/login.js";
import { renderPlay } from "./views/play.js";
import { renderPlayer } from "./views/player.js";
import { renderProfile } from "./views/profile.js";
import { renderConfirmEmail, renderForgotPassword, renderResetPassword } from "./views/recovery.js";
import { renderReview } from "./views/review.js";
import { renderSettings } from "./views/settings.js";

const headerEl = document.getElementById("app-header");
const appEl = document.getElementById("app");
const drawerRoot = document.getElementById("drawer-root");

let currentProfile = null;
let currentPrefs = applyTheme(loadLocalPrefs());
let routeCleanup = null;
let drawerOpen = false;
let hasPendingChallenge = false;
const routeHistory = [];
let lastHash = "";
let goingBack = false;

const challengeNotifier = createChallengeNotifier({
  onPendingChange: (pending) => {
    hasPendingChallenge = pending;
    renderHeader(parseRoute());
  },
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
  const clean = path.split("?")[0] || "/";
  const parts = clean.split("/").filter(Boolean);

  if (parts.length === 0) return { name: "home" };
  if (parts[0] === "login") return { name: "login" };
  if (parts[0] === "forgot") return { name: "forgot" };
  if (parts[0] === "reset" && parts[1]) return { name: "reset", token: parts[1] };
  if (parts[0] === "confirm-email" && parts[1]) return { name: "confirm-email", token: parts[1] };
  if (parts[0] === "admin") return { name: "admin" };
  if (parts[0] === "play") return { name: "play" };
  if (parts[0] === "profile") return { name: "profile" };
  if (parts[0] === "settings") return { name: "settings" };
  if (parts[0] === "computer" && parts[1] === "review") return { name: "computer-review" };
  if (parts[0] === "computer") return { name: "computer" };
  if (parts[0] === "analysis") return { name: "analysis" };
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
      el(
        "a",
        { href: "#/profile", class: "drawer-link", onClick: closeDrawer },
        createNavIcon("profile", 19),
        el("span", { text: "Profile" }),
      ),
      el(
        "a",
        { href: "#/settings", class: "drawer-link", onClick: closeDrawer },
        createNavIcon("settings", 19),
        el("span", { text: "Settings" }),
      ),
      el("div", { class: "divider" }),
      el(
        "button",
        {
          type: "button",
          class: "drawer-link drawer-logout",
          onClick: async () => {
            closeDrawer();
            challengeNotifier.stop();
            await signOut();
            currentProfile = null;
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
        el("div", { class: "small dim", text: "Log in to play or sync your theme." }),
      ),
      el(
        "a",
        { href: "#/settings", class: "drawer-link", onClick: closeDrawer },
        createNavIcon("settings", 19),
        el("span", { text: "Settings" }),
      ),
      el(
        "a",
        { href: "#/login", class: "drawer-link drawer-primary", onClick: closeDrawer },
        createNavIcon("login", 19),
        el("span", { text: "Log in" }),
      ),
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

function navIconLink(routeName, href, iconName, label, isActive, showPulse = false) {
  return el(
    "a",
    {
      href,
      class: `icon-nav-link${isActive ? " active" : ""}`,
      "aria-label": showPulse ? `${label} (pending challenge)` : label,
      title: showPulse ? `${label} (pending challenge)` : label,
      "aria-current": isActive ? "page" : false,
    },
    createNavIcon(iconName, 20),
    showPulse ? el("span", { class: "nav-pulse-dot", "aria-hidden": "true" }) : null,
  );
}

function renderHeader(route) {
  clear(headerEl);
  document.title = CONFIG.TEAM_NAME;

  const navItems = [
    navIconLink("home", "#/", "home", "Home", route.name === "home" || route.name === "player"),
  ];

  if (currentProfile?.role === "player") {
    navItems.push(
      navIconLink(
        "play",
        "#/play",
        "play",
        "Play",
        route.name === "play" || route.name === "game",
        hasPendingChallenge,
      ),
    );
  }

  navItems.push(
    navIconLink(
      "computer",
      "#/computer",
      "computer",
      "Play vs computer",
      route.name === "computer" || route.name === "computer-review",
    ),
    navIconLink(
      "analysis",
      "#/analysis",
      "analysis",
      "Analysis board",
      route.name === "analysis" || route.name === "review",
    ),
  );

  if (currentProfile?.role === "admin") {
    navItems.push(navIconLink("admin", "#/admin", "admin", "Admin", route.name === "admin"));
  }

  const profileBtn = el(
    "button",
    {
      type: "button",
      class: `icon-nav-link profile-trigger${route.name === "profile" || route.name === "settings" ? " active" : ""}`,
      "aria-label": currentProfile ? "Account menu" : "Settings and log in",
      title: currentProfile ? "Account menu" : "Settings and log in",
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
      renderHome(viewTarget);
      break;
    case "player":
      renderPlayer(viewTarget, route.id);
      break;
    case "game":
      routeCleanup = renderGame(viewTarget, route.id, { profile: currentProfile });
      break;
    case "review":
      routeCleanup = renderReview(viewTarget, route.id, { profile: currentProfile });
      break;
    case "computer":
      routeCleanup = renderComputer(viewTarget, { profile: currentProfile });
      break;
    case "computer-review":
      routeCleanup = renderReview(viewTarget, null, { profile: currentProfile, isComputer: true });
      break;
    case "analysis":
      routeCleanup = renderAnalysis(viewTarget, { profile: currentProfile });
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
          await syncAccountPreferences();
          challengeNotifier.start(profile);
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
      routeCleanup = renderPlay(viewTarget, { profile: currentProfile });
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
      renderHome(viewTarget);
      break;
  }
}

async function init() {
  if (isConfigured()) {
    try {
      currentProfile = await fetchMyProfile();
      if (currentProfile && !currentProfile.active) {
        await signOut();
        currentProfile = null;
      } else if (currentProfile) {
        await syncAccountPreferences();
        challengeNotifier.start(currentProfile);
      }
    } catch {
      currentProfile = null;
    }

    const sb = getSupabase();
    if (sb) {
      sb.auth.onAuthStateChange((event) => {
        if (event === "SIGNED_OUT") {
          currentProfile = null;
          challengeNotifier.stop();
          renderHeader(parseRoute());
        }
      });
    }
  }

  window.addEventListener("hashchange", renderRoute);
  renderRoute();
}

init();
