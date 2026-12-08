import {
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut
} from "https://www.gstatic.com/firebasejs/11.6.0/firebase-auth.js";
import { auth, isFirebaseConfigured } from "../firebase.js";

const USERNAME_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{2,23}$/;
const USERNAME_EMAIL_DOMAIN = "accounts.example.com";

function usernameToAuthEmail(username) {
  if (!USERNAME_PATTERN.test(username)) {
    throw new Error(
      "Use 3-24 characters for your username: letters, numbers, underscores, or hyphens."
    );
  }
  return `${username.toLowerCase()}@${USERNAME_EMAIL_DOMAIN}`;
}

function getAuthEmail(identifier) {
  const value = identifier.trim();
  return value.includes("@") ? value.toLowerCase() : usernameToAuthEmail(value);
}

function displayAccountName(user) {
  const email = user.email || "";
  const suffix = `@${USERNAME_EMAIL_DOMAIN}`;
  return email.toLowerCase().endsWith(suffix)
    ? email.slice(0, -suffix.length)
    : email;
}

function authErrorMessage(error, isCreatingAccount) {
  if (error.code === "auth/configuration-not-found") {
    return "Email/Password Authentication is not enabled for this Firebase project. In Firebase Console, open Authentication > Sign-in method, enable Email/Password, and save. Make sure this is the project configured in public/firebase-config.js.";
  }
  if (error.code === "auth/email-already-in-use") {
    return "That username is already taken.";
  }
  if (
    error.code === "auth/user-not-found" ||
    error.code === "auth/wrong-password" ||
    error.code === "auth/invalid-credential"
  ) {
    return isCreatingAccount
      ? error.message
      : "Username or password is incorrect. Check that you are using the same environment where you created the account (local emulator or deployed app). Existing accounts can also sign in with their email.";
  }
  return error.message;
}

export function setupAuth(onSignedIn, onBeforeSignOut = async () => {}) {
  const authPanel = document.querySelector("#auth-panel");
  const appPanel = document.querySelector("#app-panel");
  const authForm = document.querySelector("#auth-form");
  const authMessage = document.querySelector("#auth-message");
  const environmentNote = document.querySelector("#auth-environment-note");
  const secureContextWarning = document.querySelector(
    "#secure-context-warning"
  );
  const signOutButton = document.querySelector("#sign-out");
  const refreshAppButton = document.querySelector("#refresh-app");
  const refreshStatus = document.querySelector("#refresh-status");
  const signInButton = authForm.querySelector('button[type="submit"]');
  const createAccountButton = document.querySelector("#create-account");
  const usernameInput = document.querySelector("#username");
  const passwordInput = document.querySelector("#password");
  const usingLocalEmulator = ["localhost", "127.0.0.1"].includes(
    window.location.hostname
  );

  environmentNote.textContent = usingLocalEmulator
    ? "Using the local Firebase Auth emulator. These accounts are separate from production."
    : "Using production Firebase Auth. Local emulator accounts are separate.";

  if (!window.isSecureContext) {
    secureContextWarning.hidden = false;
    secureContextWarning.textContent =
      "This HTTP LAN address is not secure. On a phone, use the deployed HTTPS URL; localhost works only when the app is running on that same phone.";
  } else if (!window.crypto || !window.crypto.subtle) {
    secureContextWarning.hidden = false;
    secureContextWarning.textContent =
      "This browser does not provide Web Crypto for password verification. Update the browser or open the app in a supported browser.";
  }

  if (!isFirebaseConfigured) {
    authMessage.textContent =
      "Add your Firebase web app settings to public/firebase-config.js to get started.";
    authForm.querySelectorAll("button, input").forEach((input) => {
      input.disabled = true;
    });
    return;
  }

  let authRequestInFlight = false;
  const runAuthRequest = async (
    pendingMessage,
    successMessage,
    isCreatingAccount,
    request
  ) => {
    if (authRequestInFlight) {
      return;
    }

    authRequestInFlight = true;
    signInButton.disabled = true;
    createAccountButton.disabled = true;
    authMessage.textContent = pendingMessage;
    try {
      await request();
      authMessage.textContent = successMessage;
    } catch (error) {
      authMessage.textContent = authErrorMessage(error, isCreatingAccount);
    } finally {
      authRequestInFlight = false;
      signInButton.disabled = false;
      createAccountButton.disabled = false;
    }
  };

  if (refreshAppButton && refreshStatus) {
    refreshAppButton.addEventListener("click", async () => {
      refreshAppButton.disabled = true;
      refreshStatus.hidden = false;
      refreshStatus.textContent =
        "Refreshing app files. Your signed-in account will be kept.";

      const currentPath = window.location.pathname;
      const isViewerPage =
        currentPath.endsWith("/viewer") ||
        currentPath.endsWith("/viewer.html");
      const entryScript = isViewerPage
        ? "/ui/viewer.js"
        : "/ui/sender.js";
      const appFiles = [
        currentPath,
        "/ui/styles.css",
        "/ui/auth-ui.js",
        "/ui/presence.js",
        "/ui/directory.js",
        "/ui/shots.js",
        "/ui/panel-tabs.js",
        "/ui/liquid-glass.js",
        "/firebase.js",
        "/firebase-config.js",
        "/session-password.js",
        "/cam.js",
        "/mic.js",
        entryScript
      ];

      try {
        await Promise.all(
          appFiles.map(async (path) => {
            const response = await fetch(new URL(path, window.location.origin), {
              cache: "reload"
            });
            if (!response.ok) {
              throw new Error(`${path} returned HTTP ${response.status}.`);
            }
            await response.arrayBuffer();
          })
        );
        window.location.reload();
      } catch (error) {
        refreshAppButton.disabled = false;
        refreshStatus.textContent = `Could not refresh app files: ${error.message}`;
      }
    });
  }

  authForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    await runAuthRequest(
      "Signing in...",
      "Signed in. Loading your account...",
      false,
      () =>
        signInWithEmailAndPassword(
          auth,
          getAuthEmail(usernameInput.value),
          passwordInput.value
        )
    );
  });

  createAccountButton.addEventListener("click", async () => {
    await runAuthRequest(
      "Creating account...",
      "Account created. Loading your account...",
      true,
      () =>
        createUserWithEmailAndPassword(
          auth,
          usernameToAuthEmail(usernameInput.value.trim()),
          passwordInput.value
        )
    );
  });

  signOutButton.addEventListener("click", async () => {
    try {
      await onBeforeSignOut();
      await signOut(auth);
    } catch (error) {
      authMessage.textContent = error.message;
    }
  });

  onAuthStateChanged(auth, (user) => {
    authPanel.hidden = Boolean(user);
    appPanel.hidden = !user;

    if (user) {
      document.querySelector("#signed-in-as").textContent =
        displayAccountName(user);
      Promise.resolve(onSignedIn(user)).catch((error) => {
        console.error("Could not initialize the app:", error);
      });
    }
  });
}
