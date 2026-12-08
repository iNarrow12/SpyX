import { database } from "../firebase.js";
import {
  onValue,
  ref
} from "https://www.gstatic.com/firebasejs/11.6.0/firebase-database.js";

/**
 * Shared client directory used by both the studio and the viewer page.
 *
 * `streamDirectory/{uid}` only exists while an account is streaming, while
 * `presence/{uid}` exists for every signed-in client. Merging the two gives one
 * "Clients" list that contains watchers and streamers together.
 */

export function shortUid(uid) {
  return uid && uid.length > 10 ? `${uid.slice(0, 6)}…${uid.slice(-4)}` : uid;
}

function mergeDirectory(streams, presence) {
  const entries = new Map();

  for (const [uid, stream] of Object.entries(streams || {})) {
    if (!stream || stream.uid !== uid) {
      continue;
    }
    entries.set(uid, {
      uid,
      name: typeof stream.name === "string" ? stream.name.trim() : "",
      streaming: true,
      passwordRequired: stream.passwordRequired !== false
    });
  }

  for (const [uid, client] of Object.entries(presence || {})) {
    if (!client) {
      continue;
    }
    const name = typeof client.name === "string" ? client.name.trim() : "";
    const existing = entries.get(uid);
    if (existing) {
      if (!existing.name && name) {
        existing.name = name;
      }
      continue;
    }
    entries.set(uid, { uid, name, streaming: false, passwordRequired: true });
  }

  return [...entries.values()].sort((left, right) => {
    if (left.streaming !== right.streaming) {
      return left.streaming ? -1 : 1;
    }
    return (left.name || left.uid).localeCompare(right.name || right.uid);
  });
}

/**
 * Subscribes to both live nodes and reports the merged, sorted client list.
 * Returns a function that unsubscribes.
 */
export function subscribeClientDirectory({ onUpdate, onError }) {
  let streams = {};
  let presence = {};

  const publish = () => onUpdate(mergeDirectory(streams, presence));
  const fail = (error) => onError?.(error);

  const stopStreams = onValue(
    ref(database, "streamDirectory"),
    (snapshot) => {
      streams = snapshot.val() || {};
      publish();
    },
    fail
  );
  const stopPresence = onValue(
    ref(database, "presence"),
    (snapshot) => {
      presence = snapshot.val() || {};
      publish();
    },
    fail
  );

  return () => {
    stopStreams();
    stopPresence();
  };
}

/**
 * Builds one row for the "Clients" panel: avatar, name, role tag, full UID and
 * a Connect button that is enabled only for a stream you can actually watch.
 */
export function buildClientRow(entry, options = {}) {
  const {
    selfUid,
    watchingUid,
    onConnect,
    extraTag,
    connectBlockedReason
  } = options;
  const isSelf = Boolean(selfUid) && entry.uid === selfUid;
  const watching = Boolean(watchingUid) && entry.uid === watchingUid;
  const displayName = entry.name || shortUid(entry.uid);

  const item = document.createElement("li");
  const row = document.createElement("div");
  row.className = "participant-row";
  row.classList.toggle("is-selected", watching);
  row.classList.toggle("is-self", isSelf);

  const avatar = document.createElement("span");
  avatar.className = entry.streaming
    ? "participant-avatar"
    : "participant-avatar is-guest";
  avatar.textContent = displayName.slice(0, 1).toUpperCase() || "?";
  avatar.setAttribute("aria-hidden", "true");

  const copy = document.createElement("span");
  copy.className = "participant-copy";
  const name = document.createElement("span");
  name.className = "participant-name";
  name.textContent = displayName;
  name.title = entry.name || entry.uid;
  const meta = document.createElement("span");
  meta.className = "participant-meta";

  const roleTag = document.createElement("span");
  roleTag.className = `role-tag ${entry.streaming ? "is-streamer" : "is-client"}`;
  roleTag.textContent = isSelf
    ? `${entry.streaming ? "Streamer" : "Client"} · you`
    : entry.streaming
      ? "Streamer"
      : "Client";

  meta.append(roleTag);
  if (extraTag) {
    const tag = document.createElement("span");
    tag.className = "role-tag is-watching";
    tag.textContent = extraTag;
    meta.append(tag);
  }

  const uidLine = document.createElement("span");
  uidLine.className = "participant-uid";
  uidLine.textContent = entry.uid;
  uidLine.title = `UID: ${entry.uid}`;
  meta.append(uidLine);
  copy.append(name, meta);

  const actions = document.createElement("span");
  actions.className = "participant-actions";
  const connect = document.createElement("button");
  connect.type = "button";
  connect.className = "connect-button";

  if (watching) {
    connect.textContent = "Watching";
    connect.disabled = true;
    connect.title = "You are watching this stream";
  } else if (isSelf) {
    connect.textContent = "You";
    connect.disabled = true;
    connect.title = entry.streaming
      ? "This is your own stream. Sign in on another device or browser profile to watch it."
      : "You are online as a client. Start streaming from the studio page.";
  } else if (!entry.streaming) {
    connect.textContent = "Connect";
    connect.disabled = true;
    connect.title = "This client is not streaming";
  } else if (connectBlockedReason) {
    connect.textContent = "Connect";
    connect.disabled = true;
    connect.title = connectBlockedReason;
  } else {
    connect.textContent = "Connect";
    connect.disabled = false;
    connect.title = entry.passwordRequired
      ? "Connect to this stream (password required)"
      : "Connect to this stream";
  }

  connect.addEventListener("click", () => {
    if (!connect.disabled) {
      onConnect?.(entry);
    }
  });
  actions.append(connect);

  row.append(avatar, copy, actions);
  item.append(row);
  return item;
}
