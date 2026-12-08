// Password gate for the public API docs page.
// NOTE: this is a browser-side gate for a static hosting site — anyone who
// downloads the page can see the docs content in the source. For real
// protection, put the page behind Firebase Auth or an access proxy instead.
(() => {
  "use strict";

  const DOCS_PASSWORD = "test1";
  const STORAGE_KEY = "api-docs-unlocked";

  const lockView = document.getElementById("docs-lock");
  const docsView = document.getElementById("docs-content");
  const form = document.getElementById("docs-unlock-form");
  const input = document.getElementById("docs-password");
  const error = document.getElementById("docs-unlock-error");
  const lockButton = document.getElementById("docs-lock-button");
  if (!lockView || !docsView || !form || !input) return;

  let swaggerStarted = false;
  function initSwagger() {
    if (swaggerStarted) return;
    swaggerStarted = true;
    const container = document.getElementById("swagger-ui");
    if (!container || !window.SwaggerUIBundle) {
      if (container) container.textContent = "Swagger UI failed to load.";
      return;
    }
    try {
      window.SwaggerUIBundle({
        url: "/ui/openapi.yaml",
        dom_id: "#swagger-ui",
        deepLinking: true,
        presets: [
          window.SwaggerUIBundle.presets.apis,
          window.SwaggerUIStandalonePreset,
        ],
        layout: "BaseLayout",
      });
    } catch {
      container.textContent = "Swagger UI failed to load.";
    }
  }

  function showDocs() {
    lockView.hidden = true;
    docsView.hidden = false;
    initSwagger();
  }

  function showLock() {
    docsView.hidden = true;
    lockView.hidden = false;
    input.value = "";
    input.focus();
  }

  let alreadyUnlocked = false;
  try {
    alreadyUnlocked = sessionStorage.getItem(STORAGE_KEY) === "1";
  } catch {}
  if (alreadyUnlocked) showDocs();

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (input.value === DOCS_PASSWORD) {
      try {
        sessionStorage.setItem(STORAGE_KEY, "1");
      } catch {}
      error.hidden = true;
      showDocs();
    } else {
      error.hidden = false;
      input.value = "";
      input.focus();
    }
  });

  lockButton?.addEventListener("click", () => {
    try {
      sessionStorage.removeItem(STORAGE_KEY);
    } catch {}
    showLock();
  });
})();
