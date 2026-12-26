import { CONFIG, isConfigured } from "./config.js";
import { clear, el } from "./dom.js";
import { createBrandMark } from "./pieces.js";
import { fetchMyProfile, getSupabase, signOut } from "./supabase.js";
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

const headerEl = document.getElementById("app-header");
const appEl = document.getElementById("app");

let currentProfile = null;
let routeCleanup = null;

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
  if (parts[0] === "computer" && parts[1] === "review") return { name: "computer-review" };
  if (parts[0] === "computer") return { name: "computer" };
  if (parts[0] === "analysis") return { name: "analysis" };
  if (parts[0] === "credits") return { name: "credits" };
  if (parts[0] === "player" && parts[1]) return { name: "player", id: parts[1] };
  if (parts[0] === "game" && parts[1] && parts[2] === "review") return { name: "review", id: parts[1] };
  if (parts[0] === "game" && parts[1]) return { name: "game", id: parts[1] };
  return { name: "home" };
}

function renderHeader(route) {
  clear(headerEl);
  document.title = CONFIG.TEAM_NAME;

  const navItems = [
    el("a", {
      href: "#/",
      class: `nav-link${route.name === "home" ? " active" : ""}`,
      text: "Home",
    }),
  ];

  if (currentProfile?.role === "player") {
    navItems.push(
      el("a", {
        href: "#/play",
        class: `nav-link${route.name === "play" ? " active" : ""}`,
        text: "Play",
      }),
    );
  }

  if (currentProfile?.role === "admin") {
    navItems.push(
      el("a", {
        href: "#/admin",
        class: `nav-link${route.name === "admin" ? " active" : ""}`,
        text: "Admin",
      }),
    );
  }

  if (currentProfile) {
    navItems.push(
      el("a", {
        href: "#/profile",
        class: `nav-link${route.name === "profile" ? " active" : ""}`,
        text: "Profile",
      }),
    );
    navItems.push(
      el("button", {
        type: "button",
        class: "nav-link",
        text: "Log out",
        onClick: async () => {
          await signOut();
          currentProfile = null;
          window.location.hash = "#/";
          renderRoute();
        },
      }),
    );
  } else {
    navItems.push(
      el("a", {
        href: "#/login",
        class: `nav-link login-btn${route.name === "login" ? " active" : ""}`,
        text: "Log in",
      }),
    );
  }

  headerEl.appendChild(
    el(
      "div",
      { class: "header-inner" },
      el(
        "a",
        { href: "#/", class: "brand" },
        createBrandMark(),
        el("span", { text: CONFIG.TEAM_NAME }),
      ),
      el("nav", { class: "nav-links", "aria-label": "Main navigation" }, ...navItems),
    ),
  );
}

function renderRoute() {
  if (typeof routeCleanup === "function") {
    routeCleanup();
    routeCleanup = null;
  }

  const route = parseRoute();
  renderHeader(route);

  switch (route.name) {
    case "home":
      renderHome(appEl);
      break;
    case "player":
      renderPlayer(appEl, route.id);
      break;
    case "game":
      routeCleanup = renderGame(appEl, route.id, { profile: currentProfile });
      break;
    case "review":
      routeCleanup = renderReview(appEl, route.id, { profile: currentProfile });
      break;
    case "computer":
      routeCleanup = renderComputer(appEl, { profile: currentProfile });
      break;
    case "computer-review":
      routeCleanup = renderReview(appEl, null, { profile: currentProfile, isComputer: true });
      break;
    case "analysis":
      routeCleanup = renderAnalysis(appEl, { profile: currentProfile });
      break;
    case "credits":
      renderCredits(appEl);
      break;
    case "login":
      renderLogin(appEl, {
        currentProfile,
        onSignedIn: async (profile) => {
          currentProfile = profile;
        },
      });
      break;
    case "forgot":
      renderForgotPassword(appEl);
      break;
    case "reset":
      renderResetPassword(appEl, route.token);
      break;
    case "confirm-email":
      renderConfirmEmail(appEl, route.token);
      break;
    case "admin":
      routeCleanup = renderAdmin(appEl, { profile: currentProfile });
      break;
    case "play":
      routeCleanup = renderPlay(appEl, { profile: currentProfile });
      break;
    case "profile":
      renderProfile(appEl, {
        profile: currentProfile,
        onProfileUpdated: (updated) => {
          currentProfile = updated;
          renderHeader(parseRoute());
        },
      });
      break;
    default:
      renderHome(appEl);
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
      }
    } catch {
      currentProfile = null;
    }

    const sb = getSupabase();
    if (sb) {
      sb.auth.onAuthStateChange((event) => {
        if (event === "SIGNED_OUT") {
          currentProfile = null;
          renderHeader(parseRoute());
        }
      });
    }
  }

  window.addEventListener("hashchange", renderRoute);
  renderRoute();
}

init();
