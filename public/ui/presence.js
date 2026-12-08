import { database } from "../firebase.js";
import {
  onDisconnect,
  ref,
  remove,
  serverTimestamp,
  set
} from "https://www.gstatic.com/firebasejs/11.6.0/firebase-database.js";

/**
 * Publishes this signed-in account under `presence/{uid}` so every client can
 * see who is online, whether or not they are streaming.
 *
 * Returns a function that removes the entry again (call it on sign-out).
 */
export async function startPresence(uid, name) {
  const presenceRef = ref(database, `presence/${uid}`);
  const registration = onDisconnect(presenceRef);
  await registration.remove();
  await set(presenceRef, {
    uid,
    updatedAt: serverTimestamp(),
    ...(name ? { name } : {})
  });

  let stopped = false;
  return async function stopPresence() {
    if (stopped) {
      return;
    }
    stopped = true;
    try {
      await registration.cancel();
    } catch (_error) {
      // The connection may already be gone; removing the entry is best effort.
    }
    try {
      await remove(presenceRef);
    } catch (_error) {
      // Same as above: onDisconnect handles the common case.
    }
  };
}
