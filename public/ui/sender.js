import { setupAuth } from "./auth-ui.js";
import { startPresence } from "./presence.js";
import { buildClientRow, subscribeClientDirectory } from "./directory.js";
import { mountShotGallery, saveVideoShot } from "./shots.js";
import { mountPanelTabs } from "./panel-tabs.js";
import {
  addCameraTracks,
  createCameraVideoStream,
  startCameraPreview,
  stopCameraStream
} from "../cam.js";
import { auth, database } from "../firebase.js";
import {
  playRemoteMicrophone,
  prepareToReceiveMicrophone,
  stopRemoteMicrophone
} from "../mic.js";
import {
  createSessionPasswordSalt,
  deriveSessionPasswordProof
} from "../session-password.js";
import { getIceServers } from "../turn-config.js";
import {
  get,
  onChildAdded,
  onDisconnect,
  onValue,
  push,
  ref,
  remove,
  serverTimestamp,
  set,
  update
} from "https://www.gstatic.com/firebasejs/11.6.0/firebase-database.js";

const startButton = document.querySelector("#start-camera");
const stopButton = document.querySelector("#stop-camera");
const sessionPasswordInput = document.querySelector("#session-password");
const status = document.querySelector("#host-status");
const localVideo = document.querySelector("#local-video");
const stageFrame = document.querySelector(".stage-frame");
const stageEmpty = document.querySelector("#stage-empty");
const streamingChip = document.querySelector("#streaming-chip");
const viewerAudio = document.querySelector("#viewer-audio");
const participantList = document.querySelector("#participant-list");
const streamerCount = document.querySelector("#streamer-count");
const screenshotButton = document.querySelector("#screenshot");
const panelTabs = mountPanelTabs({
  tabs: [document.querySelector("#tab-clients"), document.querySelector("#tab-screenshots")],
  panels: [
    document.querySelector("#panel-clients"),
    document.querySelector("#panel-screenshots")
  ]
});
const shotGallery = mountShotGallery({
  list: document.querySelector("#shot-list"),
  count: document.querySelector("#shot-count"),
  status: document.querySelector("#shots-status"),
  clearButton: document.querySelector("#clear-shots"),
  emptyText: "No screenshots yet. Use the camera button under the video."
});
const muteViewerButton = document.querySelector("#mute-viewer");
const toggleCameraButton = document.querySelector("#toggle-camera");
const settingsSheet = document.querySelector("#settings-sheet");
const closeSettingsButton = document.querySelector("#close-settings");
const roomOwnerName = document.querySelector("#room-owner-name");
const signedInAsElement = document.querySelector("#signed-in-as");
const signedInAsCopy = document.querySelector("#signed-in-as-copy");
const headerAvatar = document.querySelector("#header-avatar");
const openSettingsButtons = ["#open-settings", "#account-button"]
  .map((selector) => document.querySelector(selector))
  .filter(Boolean);

let roomRef;
let directoryRef;
let roomDisconnect;
let directoryDisconnect;
let roomCreated = false;
let directoryCreated = false;
let peerConnection;
let localStream;
let outgoingVideoStream;
let joinRequestsUnsubscribe;
let viewerCandidatesUnsubscribe;
let viewerUidUnsubscribe;
let viewerDisconnectUnsubscribe;
let answerUnsubscribe;
let sessionPasswordVerifier;
let sessionRequiresPassword = true;
let acceptedViewerUid;
let viewerDisconnectTimeout;
let failedPasswordAttempts = new Map();
let joinRequestQueue = Promise.resolve();
let pendingCandidates = [];
let answerApplied = false;
let offerCreated = false;
let stopPresence;
let presenceUid;
let directoryUnsubscribe;
let directoryEntries = [];
let directoryError = "";
let selfUid;

function showError(message) {
  status.textContent = message;
  status.classList.add("error");
}

function setStatus(message) {
  status.textContent = message;
  status.classList.remove("error");
}

function displayName() {
  const name = (signedInAsElement?.textContent || "").trim();
  return name || "You";
}

function cameraIsOn() {
  return Boolean(
    localStream && localStream.getVideoTracks().some((track) => track.enabled)
  );
}

function syncViewerMuteButton() {
  if (!muteViewerButton) {
    return;
  }
  const hasAudio = Boolean(viewerAudio?.srcObject);
  muteViewerButton.disabled = !hasAudio;
  muteViewerButton.classList.toggle(
    "is-off",
    Boolean(hasAudio && viewerAudio.muted)
  );
  muteViewerButton.title =
    hasAudio && viewerAudio.muted
      ? "Unmute the viewer microphone"
      : "Mute the viewer microphone in your speakers";
}

const clientListStatus = document.querySelector("#client-list-status");
const CONNECT_HANDOFF_KEY = "liveframe:connect";

function selfEntry() {
  return {
    uid: selfUid || "self",
    name: displayName(),
    streaming: Boolean(localStream),
    passwordRequired: sessionRequiresPassword
  };
}

function panelEntries() {
  const entries = directoryEntries.map((entry) =>
    selfUid && entry.uid === selfUid
      ? { ...entry, streaming: Boolean(localStream) }
      : entry
  );
  if (selfUid && !entries.some((entry) => entry.uid === selfUid)) {
    entries.unshift(selfEntry());
  }
  return entries.length ? entries : [selfEntry()];
}

function openStreamInViewer(entry) {
  try {
    sessionStorage.setItem(CONNECT_HANDOFF_KEY, entry.uid);
  } catch (_error) {
    // Session storage can be unavailable; the watch page still opens.
  }
  window.location.href = "/viewer";
}

function renderParticipants() {
  if (!participantList) {
    return;
  }
  participantList.replaceChildren();
  const entries = panelEntries();

  if (streamerCount) {
    streamerCount.textContent = String(entries.length);
  }
  if (clientListStatus) {
    if (directoryError) {
      clientListStatus.hidden = false;
      clientListStatus.classList.add("error");
      clientListStatus.textContent = `Could not load online clients: ${directoryError}`;
    } else {
      const streamingCount = entries.filter((entry) => entry.streaming).length;
      clientListStatus.hidden = false;
      clientListStatus.classList.remove("error");
      clientListStatus.textContent = streamingCount
        ? `${streamingCount} streamer${streamingCount === 1 ? "" : "s"} live · ${
            entries.length
          } client${entries.length === 1 ? "" : "s"} online.`
        : `${entries.length} client${
            entries.length === 1 ? "" : "s"
          } online. Nobody is streaming yet.`;
    }
  }

  for (const entry of entries) {
    const isOther = Boolean(selfUid) && entry.uid !== selfUid;
    participantList.append(
      buildClientRow(entry, {
        selfUid,
        extraTag: isOther && entry.uid === acceptedViewerUid ? "Watching you" : "",
        connectBlockedReason:
          isOther && localStream
            ? "End your stream before watching another client."
            : "",
        onConnect: openStreamInViewer
      })
    );
  }

  syncViewerMuteButton();
}

function syncCameraUi() {
  const live = Boolean(localStream);
  const on = cameraIsOn();
  if (toggleCameraButton) {
    toggleCameraButton.classList.toggle("is-off", live && !on);
  }
  localVideo?.classList.toggle("is-paused", live && !on);
  stageFrame?.classList.toggle("is-camera-off", live && !on);
  renderParticipants();
}

function syncStreamingUi() {
  const live = Boolean(localStream);
  if (streamingChip) {
    streamingChip.hidden = !live;
  }
  if (stageEmpty) {
    stageEmpty.hidden = live;
  }
  if (toggleCameraButton) {
    toggleCameraButton.disabled = !live;
  }
  if (screenshotButton) {
    screenshotButton.disabled = !live;
  }
  syncCameraUi();
}

function openSettings() {
  if (!settingsSheet) {
    return;
  }
  settingsSheet.hidden = false;
}

function closeSettings() {
  if (!settingsSheet) {
    return;
  }
  settingsSheet.hidden = true;
}

async function saveFrameAsScreenshot() {
  try {
    const record = await saveVideoShot(localVideo, {
      source: "local",
      label: displayName()
    });
    if (!record) {
      showError("There is no camera frame to save yet.");
      return;
    }
    await shotGallery.refresh();
    panelTabs.select(document.querySelector("#tab-screenshots"));
    setStatus(
      `Screenshot saved in this browser (${record.width}×${record.height}).`
    );
  } catch (error) {
    showError(`Could not save the screenshot: ${error.message}`);
  }
}

function toggleViewerAudio() {
  if (!viewerAudio || !viewerAudio.srcObject) {
    return;
  }
  viewerAudio.muted = !viewerAudio.muted;
  syncViewerMuteButton();
  renderParticipants();
}

function clearViewerAudio() {
  stopRemoteMicrophone(viewerAudio);
}

function waitForDatabaseConnection(timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    let unsubscribe = () => {};
    const timeoutId = setTimeout(() => {
      unsubscribe();
      reject(
        new Error(
          "Timed out connecting to Firebase Realtime Database. Check the database URL and your internet connection."
        )
      );
    }, timeoutMs);

    unsubscribe = onValue(
      ref(database, ".info/connected"),
      (snapshot) => {
        if (snapshot.val() === true) {
          clearTimeout(timeoutId);
          unsubscribe();
          resolve();
        }
      },
      (error) => {
        clearTimeout(timeoutId);
        unsubscribe();
        reject(error);
      }
    );
  });
}

function addRemoteCandidate(candidateData, connection) {
  if (peerConnection !== connection) {
    return Promise.resolve();
  }
  const candidate = new RTCIceCandidate(candidateData);
  if (connection.remoteDescription) {
    return connection.addIceCandidate(candidate);
  }
  pendingCandidates.push(candidate);
  return Promise.resolve();
}

async function applyPendingCandidates(connection) {
  if (peerConnection !== connection) {
    return;
  }
  const candidates = pendingCandidates;
  pendingCandidates = [];
  for (const candidate of candidates) {
    if (peerConnection !== connection) {
      return;
    }
    await connection.addIceCandidate(candidate);
  }
}

function watchCandidates(uid, connection) {
  if (viewerCandidatesUnsubscribe) {
    viewerCandidatesUnsubscribe();
    viewerCandidatesUnsubscribe = undefined;
  }
  const candidatesRef = ref(
    database,
    `rooms/${roomRef.key}/candidates/${uid}`
  );
  viewerCandidatesUnsubscribe = onChildAdded(candidatesRef, (snapshot) => {
    addRemoteCandidate(snapshot.val(), connection).catch(showError);
  });
}

async function createOffer(connection) {
  if (offerCreated || peerConnection !== connection) {
    return;
  }
  offerCreated = true;

  try {
    const offer = await connection.createOffer();
    if (peerConnection !== connection) {
      return;
    }
    await connection.setLocalDescription(offer);
    if (peerConnection !== connection) {
      return;
    }
    await set(ref(database, `rooms/${roomRef.key}/offer`), {
      type: connection.localDescription.type,
      sdp: connection.localDescription.sdp
    });
    status.textContent = "Waiting for the viewer to connect...";
  } catch (error) {
    if (peerConnection === connection) {
      offerCreated = false;
      showError(`Could not create the WebRTC offer: ${error.message}`);
    }
  }
}

async function createHostPeerConnection() {
  const iceServers = await getIceServers();
  const connection = new RTCPeerConnection({
    iceServers
  });
  peerConnection = connection;
  addCameraTracks(connection, outgoingVideoStream);
  prepareToReceiveMicrophone(connection);
  connection.ontrack = (event) => {
    if (
      peerConnection !== connection ||
      event.track.kind !== "audio" ||
      !viewerAudio
    ) {
      return;
    }
    playRemoteMicrophone(viewerAudio, event)
      .then((isPlaying) => {
        syncViewerMuteButton();
        renderParticipants();
        if (!isPlaying && peerConnection === connection) {
          status.textContent =
            "Viewer microphone is connected. Press Play in the audio controls to hear them.";
        }
      })
      .catch((error) => {
        if (peerConnection === connection) {
          showError(`Could not play viewer audio: ${error.message}`);
        }
      });
  };
  connection.onicecandidate = (event) => {
    if (event.candidate && peerConnection === connection) {
      set(
        push(
          ref(
            database,
            `rooms/${roomRef.key}/candidates/${auth.currentUser.uid}`
          )
        ),
        event.candidate.toJSON()
      ).catch(showError);
    }
  };
  connection.onconnectionstatechange = () => {
    if (peerConnection !== connection) {
      return;
    }
    const connectionState = connection.connectionState;
    status.textContent = `Connection: ${connectionState}`;
    const viewerUid = acceptedViewerUid;
    if (!viewerUid) {
      return;
    }

    if (connectionState === "connected" || connectionState === "checking") {
      if (viewerDisconnectTimeout) {
        clearTimeout(viewerDisconnectTimeout);
        viewerDisconnectTimeout = undefined;
      }
    } else if (connectionState === "failed") {
      if (viewerDisconnectTimeout) {
        clearTimeout(viewerDisconnectTimeout);
      }
      viewerDisconnectTimeout = setTimeout(() => {
        viewerDisconnectTimeout = undefined;
        releaseViewerConnection(connection, viewerUid).catch((error) => {
          showError(`Could not release the viewer slot: ${error.message}`);
        });
      }, 0);
    } else if (
      connectionState === "disconnected" &&
      !viewerDisconnectTimeout
    ) {
      viewerDisconnectTimeout = setTimeout(() => {
        viewerDisconnectTimeout = undefined;
        if (
          connection.connectionState === "disconnected" ||
          connection.connectionState === "failed"
        ) {
          releaseViewerConnection(connection, viewerUid).catch((error) => {
            showError(`Could not release the viewer slot: ${error.message}`);
          });
        }
      }, 15000);
    }
  };
  return connection;
}

async function releaseViewerConnection(connection, viewerUid) {
  if (
    !viewerUid ||
    (connection && peerConnection !== connection) ||
    acceptedViewerUid !== viewerUid
  ) {
    return;
  }

  if (viewerDisconnectTimeout) {
    clearTimeout(viewerDisconnectTimeout);
    viewerDisconnectTimeout = undefined;
  }
  if (viewerCandidatesUnsubscribe) viewerCandidatesUnsubscribe();
  viewerCandidatesUnsubscribe = undefined;
  if (connection) {
    peerConnection = undefined;
    connection.close();
  }
  clearViewerAudio();
  pendingCandidates = [];
  answerApplied = false;
  offerCreated = false;

  const roomPath = `rooms/${roomRef.key}`;
  await Promise.all([
    remove(ref(database, `${roomPath}/answer`)),
    remove(ref(database, `${roomPath}/offer`)),
    remove(ref(database, `${roomPath}/viewerDisconnects/${viewerUid}`)),
    remove(ref(database, `${roomPath}/candidates/${viewerUid}`)),
    remove(ref(database, `${roomPath}/candidates/${auth.currentUser.uid}`))
  ]);
  await remove(ref(database, `${roomPath}/viewerUid`));
  acceptedViewerUid = undefined;
  renderParticipants();
  status.textContent = "Viewer disconnected. The stream is ready for another viewer.";
}

async function processJoinRequest(snapshot) {
  const requestRef = snapshot.ref;
  const currentRequest = await get(requestRef);
  if (!currentRequest.exists()) {
    return;
  }

  const request = currentRequest.val();
  if (typeof request.uid !== "string" || request.uid.length === 0) {
    return;
  }

  if (acceptedViewerUid) {
    await update(requestRef, { proof: null, status: "denied" });
    return;
  }

  const viewerUidRef = ref(database, `rooms/${roomRef.key}/viewerUid`);
  const existingViewerSnapshot = await get(viewerUidRef);
  if (existingViewerSnapshot.exists()) {
    await update(requestRef, { proof: null, status: "denied" });
    return;
  }

  if (sessionRequiresPassword) {
    const attempts = failedPasswordAttempts.get(request.uid) || 0;
    if (
      typeof request.proof !== "string" ||
      attempts >= 5 ||
      request.proof !== sessionPasswordVerifier
    ) {
      failedPasswordAttempts.set(request.uid, attempts + 1);
      await update(requestRef, { proof: null, status: "denied" });
      return;
    }
  } else {
    // For open streams, never accept unexpected proof payloads.
    if (Object.prototype.hasOwnProperty.call(request, "proof")) {
      await update(requestRef, { proof: null, status: "denied" });
      return;
    }
  }

  acceptedViewerUid = request.uid;
  try {
    await update(ref(database), {
      [`rooms/${roomRef.key}/viewerUid`]: request.uid,
      [`rooms/${roomRef.key}/joinRequests/${snapshot.key}/proof`]: null,
      [`rooms/${roomRef.key}/joinRequests/${snapshot.key}/status`]: "approved"
    });
    status.textContent = sessionRequiresPassword
      ? "Password accepted. Connecting to the viewer..."
      : "Viewer approved. Connecting to the viewer...";
  } catch (error) {
    acceptedViewerUid = undefined;
    // If the viewer slot was assigned but the request update failed, roll it back
    // so the stream does not get stuck in an unjoinable state.
    try {
      const currentViewerSnapshot = await get(viewerUidRef);
      if (currentViewerSnapshot.val() === request.uid) {
        await remove(viewerUidRef);
      }
    } catch (_rollbackError) {
      // Best-effort rollback; original error is surfaced below.
    }
    throw error;
  }
}

async function startSession() {
  if (!sessionPasswordInput.checkValidity()) {
    openSettings();
    sessionPasswordInput.reportValidity();
    return;
  }
  const sessionPassword = sessionPasswordInput.value;
  if (sessionPassword.length > 0 && sessionPassword.length < 8) {
    openSettings();
    showError("Use a password with at least 8 characters, or leave it blank for an open stream.");
    return;
  }

  if (!window.isSecureContext) {
    showError(
      "Camera streaming requires HTTPS. On a phone, open the deployed HTTPS URL; localhost works only when the app is running on that same phone."
    );
    return;
  }
  if (
    !navigator.mediaDevices ||
    typeof navigator.mediaDevices.getUserMedia !== "function"
  ) {
    showError("This browser does not support camera capture.");
    return;
  }

  startButton.disabled = true;
  status.classList.remove("error");
  status.textContent = "Connecting to Firebase...";

  try {
    await waitForDatabaseConnection();
    const streamerUid = auth.currentUser.uid;
    const [activeStream, existingRoom] = await Promise.all([
      get(ref(database, `streamDirectory/${streamerUid}`)),
      get(ref(database, `rooms/${streamerUid}/hostUid`))
    ]);
    if (activeStream.exists() || existingRoom.exists()) {
      throw new Error("This account already has an active stream.");
    }

    sessionRequiresPassword = sessionPassword.length > 0;
    let salt;
    if (sessionRequiresPassword) {
      status.textContent = "Preparing the session password...";
      salt = createSessionPasswordSalt();
      sessionPasswordVerifier = await deriveSessionPasswordProof(
        sessionPassword,
        salt
      );
    } else {
      sessionPasswordVerifier = undefined;
    }
    status.textContent = "Requesting camera access...";
    localStream = await startCameraPreview(localVideo);
    outgoingVideoStream = await createCameraVideoStream(localVideo);

    status.textContent = "Camera ready. Creating the session room...";
    roomRef = ref(database, `rooms/${streamerUid}`);
    await set(ref(database, `rooms/${streamerUid}/hostUid`), streamerUid);
    roomCreated = true;
    roomDisconnect = onDisconnect(roomRef);
    await roomDisconnect.remove();
    await set(
      ref(database, `rooms/${streamerUid}/passwordRequired`),
      sessionRequiresPassword
    );
    if (salt) {
      await set(ref(database, `rooms/${streamerUid}/passwordSalt`), salt);
    }
    await set(
      ref(database, `rooms/${streamerUid}/createdAt`),
      serverTimestamp()
    );
    sessionPasswordInput.value = "";
    status.textContent = "Session room created. Preparing WebRTC...";

    directoryRef = ref(database, `streamDirectory/${streamerUid}`);
    joinRequestsUnsubscribe = onChildAdded(
      ref(database, `rooms/${streamerUid}/joinRequests`),
      (snapshot) => {
        joinRequestQueue = joinRequestQueue
          .then(() => processJoinRequest(snapshot))
          .catch((error) => {
            showError(`Could not verify a session password: ${error.message}`);
          });
      }
    );
    const streamerName = (signedInAsElement?.textContent || "").trim();
    await set(directoryRef, {
      uid: streamerUid,
      ...(streamerName ? { name: streamerName } : {}),
      startedAt: serverTimestamp(),
      passwordRequired: sessionRequiresPassword
    });
    directoryCreated = true;
    directoryDisconnect = onDisconnect(directoryRef);
    await directoryDisconnect.remove();

    const viewerUidRef = ref(database, `rooms/${roomRef.key}/viewerUid`);
    viewerUidUnsubscribe = onValue(viewerUidRef, (snapshot) => {
      const viewerUid = snapshot.val();
      renderParticipants();
      if (viewerUid) {
        (async () => {
          const connection = peerConnection || (await createHostPeerConnection());
          watchCandidates(viewerUid, connection);
          await createOffer(connection);
        })().catch((error) => {
          showError(`Could not start the WebRTC connection: ${error.message}`);
        });
      }
    });
    viewerDisconnectUnsubscribe = onChildAdded(
      ref(database, `rooms/${roomRef.key}/viewerDisconnects`),
      (snapshot) => {
        const viewerUid = snapshot.key;
        if (
          snapshot.val() !== true ||
          !viewerUid ||
          acceptedViewerUid !== viewerUid
        ) {
          return;
        }
        releaseViewerConnection(peerConnection, viewerUid).catch((error) => {
          showError(`Could not release the viewer slot: ${error.message}`);
        });
      }
    );

    answerUnsubscribe = onValue(
      ref(database, `rooms/${roomRef.key}/answer`),
      async (snapshot) => {
        const answer = snapshot.val();
        if (!answer || answerApplied) {
          return;
        }
        const connection = peerConnection;
        if (!connection) {
          return;
        }
        answerApplied = true;
        try {
          await connection.setRemoteDescription(answer);
          await applyPendingCandidates(connection);
          status.textContent = "Viewer connected.";
        } catch (error) {
          if (peerConnection === connection) {
            showError(`Could not apply the viewer's answer: ${error.message}`);
          }
        }
      }
    );

    stopButton.disabled = false;
    status.textContent = sessionRequiresPassword
      ? "Your password-protected stream is live and listed for viewers."
      : "Your open stream is live and listed for viewers.";
    syncStreamingUi();
  } catch (error) {
    let cleanupMessage = "";
    try {
      await stopSession();
    } catch (cleanupError) {
      cleanupMessage = ` Session cleanup also failed: ${cleanupError.message}`;
    }
    const message =
      error.name === "NotAllowedError" ||
      error.name === "PermissionDeniedError"
        ? "Camera access was denied. Allow camera access for your browser in Windows and browser site settings, then reload."
        : error.message;
    showError(`Could not start the camera session: ${message}${cleanupMessage}`);
    startButton.disabled = false;
    syncStreamingUi();
  }
}

async function stopSession() {
  const roomToRemove = roomRef;
  const directoryToRemove = directoryRef;
  const roomWasCreated = roomCreated;
  const directoryWasCreated = directoryCreated;
  const roomDisconnectToCancel = roomDisconnect;
  const directoryDisconnectToCancel = directoryDisconnect;
  if (joinRequestsUnsubscribe) joinRequestsUnsubscribe();
  if (viewerDisconnectTimeout) {
    clearTimeout(viewerDisconnectTimeout);
    viewerDisconnectTimeout = undefined;
  }
  if (viewerUidUnsubscribe) viewerUidUnsubscribe();
  if (viewerDisconnectUnsubscribe) viewerDisconnectUnsubscribe();
  if (viewerCandidatesUnsubscribe) viewerCandidatesUnsubscribe();
  if (answerUnsubscribe) answerUnsubscribe();
  viewerUidUnsubscribe = undefined;
  viewerDisconnectUnsubscribe = undefined;
  viewerCandidatesUnsubscribe = undefined;
  answerUnsubscribe = undefined;

  if (peerConnection) {
    peerConnection.close();
    peerConnection = undefined;
  }
  stopCameraStream(outgoingVideoStream);
  outgoingVideoStream = undefined;
  stopCameraStream(localStream, localVideo);
  localStream = undefined;
  clearViewerAudio();

  roomRef = undefined;
  directoryRef = undefined;
  roomDisconnect = undefined;
  directoryDisconnect = undefined;
  roomCreated = false;
  directoryCreated = false;
  sessionPasswordVerifier = undefined;
  sessionRequiresPassword = true;
  acceptedViewerUid = undefined;
  failedPasswordAttempts.clear();
  joinRequestQueue = Promise.resolve();
  sessionPasswordInput.value = "";
  stopButton.disabled = true;
  startButton.disabled = true;
  pendingCandidates = [];
  answerApplied = false;
  offerCreated = false;

  const cleanupErrors = [];
  let directoryRemoved = !directoryWasCreated;
  let roomRemoved = !roomWasCreated;
  if (directoryWasCreated && directoryToRemove) {
    try {
      await remove(directoryToRemove);
      directoryRemoved = true;
    } catch (error) {
      cleanupErrors.push(`Could not remove the stream listing: ${error.message}`);
    }
  }
  if (roomWasCreated && roomToRemove) {
    try {
      await remove(roomToRemove);
      roomRemoved = true;
    } catch (error) {
      cleanupErrors.push(`Could not remove the session room: ${error.message}`);
    }
  }
  if (directoryRemoved && directoryDisconnectToCancel) {
    try {
      await directoryDisconnectToCancel.cancel();
    } catch (error) {
      cleanupErrors.push(`Could not cancel directory cleanup: ${error.message}`);
    }
  }
  if (roomRemoved && roomDisconnectToCancel) {
    try {
      await roomDisconnectToCancel.cancel();
    } catch (error) {
      cleanupErrors.push(`Could not cancel room cleanup: ${error.message}`);
    }
  }
  startButton.disabled = false;
  syncStreamingUi();
  if (cleanupErrors.length) {
    throw new Error(cleanupErrors.join(" "));
  }
}

startButton.addEventListener("click", () => {
  startSession();
});

toggleCameraButton?.addEventListener("click", () => {
  if (!localStream) {
    return;
  }
  const nextEnabled = !cameraIsOn();
  [localStream, outgoingVideoStream].forEach((stream) => {
    stream?.getVideoTracks().forEach((track) => {
      track.enabled = nextEnabled;
    });
  });
  syncCameraUi();
  setStatus(
    nextEnabled
      ? "Camera on."
      : "Camera off. Your viewer sees a black frame until you turn it back on."
  );
});

screenshotButton?.addEventListener("click", saveFrameAsScreenshot);

muteViewerButton?.addEventListener("click", toggleViewerAudio);

openSettingsButtons.forEach((button) => {
  button.addEventListener("click", openSettings);
});

closeSettingsButton?.addEventListener("click", closeSettings);

document.querySelector("#sign-out")?.addEventListener("click", closeSettings);

settingsSheet?.addEventListener("click", (event) => {
  if (event.target === settingsSheet) {
    closeSettings();
  }
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && settingsSheet && !settingsSheet.hidden) {
    closeSettings();
  }
});

stopButton.addEventListener("click", async () => {
  try {
    await stopSession();
    status.classList.remove("error");
    status.textContent = "Session ended.";
  } catch (error) {
    showError(`Could not end the session: ${error.message}`);
  }
});

setupAuth(
  async (user) => {
    startButton.disabled = false;
    const name = displayName();
    if (roomOwnerName) {
      roomOwnerName.textContent = name;
    }
    if (signedInAsCopy) {
      signedInAsCopy.value = name;
    }
    if (headerAvatar) {
      headerAvatar.textContent = name.slice(0, 1).toUpperCase();
    }
    if (user?.uid) {
      // The same browser can switch accounts in another tab; stop publishing
      // the previous account before listing the new one.
      if (presenceUid !== user.uid && stopPresence) {
        const stop = stopPresence;
        stopPresence = undefined;
        try {
          await stop();
        } catch (_error) {
          // onDisconnect cleans up the old entry when the tab closes.
        }
      }
      presenceUid = user.uid;
      selfUid = user.uid;
      if (directoryUnsubscribe) {
        directoryUnsubscribe();
      }
      directoryError = "";
      directoryUnsubscribe = subscribeClientDirectory({
        onUpdate: (entries) => {
          directoryEntries = entries;
          renderParticipants();
        },
        onError: (error) => {
          directoryError = error.message;
          renderParticipants();
        }
      });
      renderParticipants();
      syncStreamingUi();
      startPresence(user.uid, name)
        .then((stop) => {
          stopPresence = stop;
        })
        .catch((error) => {
          showError(`Could not publish your online status: ${error.message}`);
        });
    }
  },
  async () => {
    try {
      await stopSession();
    } catch (error) {
      showError(`Could not end the session before signing out: ${error.message}`);
      throw error;
    }
    if (directoryUnsubscribe) {
      directoryUnsubscribe();
      directoryUnsubscribe = undefined;
    }
    directoryEntries = [];
    directoryError = "";
    selfUid = undefined;
    presenceUid = undefined;
    if (stopPresence) {
      const stop = stopPresence;
      stopPresence = undefined;
      await stop();
    }
  }
);
