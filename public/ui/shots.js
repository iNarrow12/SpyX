/**
 * Local screenshot storage.
 *
 * Screenshots are kept in IndexedDB inside this browser profile. Nothing is
 * uploaded to Firebase or anywhere else, and clearing site data removes them.
 * Captures are saved automatically the moment they are taken; the gallery only
 * offers Delete so the list can be managed by hand.
 */

const DB_NAME = "liveframe-shots";
const DB_VERSION = 1;
const STORE_NAME = "shots";
const MAX_SHOTS = 24;

let dbPromise;

function openDatabase() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      if (typeof indexedDB === "undefined") {
        reject(new Error("This browser cannot store screenshots locally."));
        return;
      }
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: "id" });
          store.createIndex("createdAt", "createdAt");
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () =>
        reject(request.error || new Error("Could not open local screenshot storage."));
      request.onblocked = () =>
        reject(new Error("Local screenshot storage is blocked by another tab."));
    });
  }
  return dbPromise;
}

async function withStore(mode, action) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(STORE_NAME, mode);
    const store = transaction.objectStore(STORE_NAME);
    let request;
    try {
      request = action(store);
    } catch (error) {
      reject(error);
      return;
    }
    transaction.oncomplete = () => resolve(request ? request.result : undefined);
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error || new Error("Screenshot storage was aborted."));
  });
}

function makeId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function captureVideoFrame(video) {
  if (!video || !video.videoWidth || !video.videoHeight) {
    return null;
  }
  const canvas = document.createElement("canvas");
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  const context = canvas.getContext("2d");
  if (!context) {
    return null;
  }
  context.drawImage(video, 0, 0, canvas.width, canvas.height);
  return {
    blob: canvas.toDataURL("image/png"),
    width: canvas.width,
    height: canvas.height
  };
}

/**
 * Capture the current frame and store it in IndexedDB automatically.
 * Returns the saved record or null when there is no frame.
 */
export async function saveVideoShot(video, meta = {}) {
  const frame = captureVideoFrame(video);
  if (!frame) {
    return null;
  }
  const record = {
    id: makeId(),
    createdAt: Date.now(),
    width: frame.width,
    height: frame.height,
    dataUrl: frame.blob,
    label: typeof meta.label === "string" ? meta.label : "",
    source: meta.source === "remote" ? "remote" : "local"
  };
  await withStore("readwrite", (store) => store.put(record));
  await trimOldShots();
  return record;
}

export function listShots() {
  return withStore("readonly", (store) => store.getAll()).then((shots) =>
    (shots || []).sort((a, b) => b.createdAt - a.createdAt)
  );
}

export function getShot(id) {
  if (!id) {
    return Promise.resolve(undefined);
  }
  return withStore("readonly", (store) => store.get(id));
}

export async function deleteShot(id) {
  await withStore("readwrite", (store) => store.delete(id));
}

export async function clearShots() {
  await withStore("readwrite", (store) => store.clear());
}

async function trimOldShots() {
  const shots = await listShots();
  const extra = shots.slice(MAX_SHOTS);
  for (const shot of extra) {
    await deleteShot(shot.id);
  }
}

export function formatShotTime(timestamp) {
  try {
    return new Date(timestamp).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit"
    });
  } catch {
    return "";
  }
}

function formatShotDate(timestamp) {
  try {
    return new Date(timestamp).toLocaleDateString([], {
      month: "short",
      day: "numeric"
    });
  } catch {
    return "";
  }
}

function formatBytes(bytes) {
  if (!bytes) {
    return "";
  }
  const megabytes = bytes / (1024 * 1024);
  if (megabytes >= 1) {
    return `${megabytes.toFixed(1)} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function shotDetail(shot) {
  return [
    shot.source === "remote" ? "watched stream" : "your camera",
    shot.width && shot.height ? `${shot.width}×${shot.height}` : "",
    formatBytes(shot.dataUrl?.length)
  ]
    .filter(Boolean)
    .join(" · ");
}

function shotTitle(shot) {
  return `${formatShotDate(shot.createdAt)} · ${formatShotTime(shot.createdAt)}`;
}

/**
 * Opens one saved screenshot in a new tab. The tab is a real page
 * (/ui/shot.html) because a generated blob page cannot use the app's external
 * stylesheet under the site's Content-Security-Policy, which left the image
 * unstyled in the corner instead of centered.
 */
export function openShotInNewTab(shot) {
  const id = shot?.id;
  if (!id) {
    return false;
  }
  const opened = window.open(
    `/ui/shot.html?id=${encodeURIComponent(id)}`,
    "_blank"
  );
  if (!opened) {
    return false;
  }
  try {
    opened.opener = null;
  } catch {
    /* ignore */
  }
  return true;
}

function buildDeleteIcon() {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.8");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  const lid = document.createElementNS("http://www.w3.org/2000/svg", "path");
  lid.setAttribute("d", "M4 7h16M9.5 7V5.5h5V7M6.5 7l.8 12h9.4l.8-12");
  svg.append(lid);
  return svg;
}

/**
 * Wire the Screenshots tab to IndexedDB. Returns { refresh } so the page can
 * update the list and tab count after saving a new screenshot.
 */
export function mountShotGallery({ list, count, status, clearButton, emptyText }) {
  function render(shots) {
    if (count) {
      count.textContent = String(shots.length);
    }
    if (!list) {
      return;
    }
    list.replaceChildren();
    if (!shots.length) {
      if (status) {
        status.hidden = false;
        status.textContent = emptyText;
      }
      if (clearButton) {
        clearButton.hidden = true;
      }
      return;
    }
    if (status) {
      status.hidden = true;
    }
    if (clearButton) {
      clearButton.hidden = false;
    }

    const fragment = document.createDocumentFragment();
    shots.forEach((shot) => {
      const item = document.createElement("li");
      item.className = "shot-item";

      const row = document.createElement("button");
      row.type = "button";
      row.className = "shot-row";
      row.title = "Open this screenshot in a new tab";
      row.setAttribute(
        "aria-label",
        `Open the screenshot from ${shotTitle(shot)} in a new tab`
      );

      const thumbnail = document.createElement("img");
      thumbnail.className = "shot-thumb";
      thumbnail.alt = shot.label ? `Screenshot of ${shot.label}` : "Saved screenshot";
      thumbnail.src = shot.dataUrl;
      thumbnail.loading = "lazy";

      const copy = document.createElement("span");
      copy.className = "shot-copy";
      const title = document.createElement("span");
      title.className = "shot-name";
      title.textContent = shotTitle(shot);
      const detail = document.createElement("span");
      detail.className = "shot-detail";
      detail.textContent = shotDetail(shot);
      copy.append(title, detail);

      row.append(thumbnail, copy);
      row.addEventListener("click", () => {
        if (!openShotInNewTab(shot) && status) {
          status.hidden = false;
          status.textContent = "Could not open the screenshot. Allow pop-ups for this site.";
        }
      });

      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "shot-delete";
      remove.title = "Delete this screenshot";
      remove.setAttribute("aria-label", `Delete the screenshot from ${shotTitle(shot)}`);
      remove.append(buildDeleteIcon());
      remove.addEventListener("click", async () => {
        try {
          await deleteShot(shot.id);
          await refresh();
        } catch (error) {
          if (status) {
            status.hidden = false;
            status.textContent = `Could not delete the screenshot: ${error.message}`;
          }
        }
      });

      item.append(row, remove);
      fragment.append(item);
    });
    list.append(fragment);
  }

  async function refresh() {
    try {
      const shots = await listShots();
      render(shots);
    } catch (error) {
      if (status) {
        status.hidden = false;
        status.textContent = `Local screenshots are unavailable: ${error.message}`;
      }
    }
  }

  clearButton?.addEventListener("click", async () => {
    try {
      await clearShots();
      await refresh();
    } catch (error) {
      if (status) {
        status.hidden = false;
        status.textContent = `Could not clear screenshots: ${error.message}`;
      }
    }
  });

  refresh();

  return { refresh };
}
