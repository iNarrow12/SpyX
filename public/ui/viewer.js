import { setupAuth } from "./auth-ui.js";
import { startPresence } from "./presence.js";
import { mountShotGallery, saveVideoShot } from "./shots.js";
import { mountPanelTabs } from "./panel-tabs.js";
import {
  buildClientRow,
  shortUid,
  subscribeClientDirectory
} from "./directory.js";
import { auth, database } from "../firebase.js";
import {
  configureMicrophoneAnswer,
  requestMicrophoneStream,
  setMicrophoneEnabled,
  stopMicrophoneStream
} from "../mic.js";
import { deriveSessionPasswordProof } from "../session-password.js";
import { getIceServers } from "../turn-config.js";
import {
  get,
  onChildAdded,
  onDisconnect,
  onValue,
  push,
  ref,
  remove,
  set
} from "https://www.gstatic.com/firebasejs/11.6.0/firebase-database.js";

const joinForm = document.querySelector("#join-form");
const sessionPasswordInput = document.querySelector("#session-password");
const passwordField = document.querySelector("#password-field");
const joinButton = document.querySelector("#join-session");
const cancelSelectionButton = document.querySelector("#cancel-selection");
const disconnectStreamButton = document.querySelector("#disconnect-stream");
const toggleMicrophoneButton = document.querySelector("#toggle-microphone");
const selectedStreamerId = document.querySelector("#selected-streamer-id");
const streamListStatus = document.querySelector("#stream-list-status");
const streamerList = document.querySelector("#streamer-list");
const status = document.querySelector("#viewer-status");
const microphoneStatus = document.querySelector("#microphone-status");
const remoteVideo = document.querySelector("#remote-video");
const videoPlaceholder = document.querySelector("#video-placeholder");
const liveChip = document.querySelector("#live-chip");
const stageHostName = document.querySelector("#stage-host-name");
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
const settingsSheet = document.querySelector("#settings-sheet");
const closeSettingsButton = document.querySelector("#close-settings");
const signedInAsElement = document.querySelector("#signed-in-as");
const signedInAsCopy = document.querySelector("#signed-in-as-copy");
const headerAvatar = document.querySelector("#header-avatar");
const openSettingsButtons = ["#open-settings", "#account-button"]
  .map((selector) => document.querySelector(selector))
  .filter(Boolean);
let directoryUnsubscribe;
let directoryEntries = [];
let currentViewerUid;
let stopPresence;
let selectedStreamerUid;
let selectedStreamerRequiresPassword = true;
let selectedRoomUnsubscribe;
let selectedRoomPresenceUnsubscribe;
let peerConnection;
let viewerDisconnectRef;
let viewerDisconnectRegistration;
let accessRequestUnsubscribe;
let rejectPendingAccess;
let pendingRequestRef;
let hostCandidatesUnsubscribe;
let offerUnsubscribe;
let rejectPendingOffer;
let pendingCandidates = [];
let joinAttemptNumber = 0;
let activeJoinAttempt;
let sessionConnected = false;
let microphoneStream;
let suppressRoomEndedHandling = false;
let pendingSessionPassword = "";
let autoReconnectWanted = false;
let autoJoinArmed = false;
let lastSeenRoomHostUid;

function setMicrophoneStatus(message, visible = true) {
  if (microphoneStatus) {
    microphoneStatus.textContent = message;
    microphoneStatus.hidden = !visible;
  } else if (message) {
    status.textContent = message;
  }
}

function showError(message) {
  status.textContent = message;
  status.classList.add("error");
}

function openSettings() {
  if (settingsSheet) {
    settingsSheet.hidden = false;
  }
}

function closeSettings() {
  if (settingsSheet) {
    settingsSheet.hidden = true;
  }
}

async function saveFrameAsScreenshot() {
  try {
    const record = await saveVideoShot(remoteVideo, {
      source: "remote",
      label: (stageHostName?.textContent || "").trim()
    });
    if (!record) {
      showError("There is no camera feed to capture yet.");
      return;
    }
    await shotGallery.refresh();
    panelTabs.select(document.querySelector("#tab-screenshots"));
    status.classList.remove("error");
    status.textContent = `Screenshot saved in this browser (${record.width}×${record.height}).`;
  } catch (error) {
    showError(`Could not save the screenshot: ${error.message}`);
  }
}

function selectStreamer(streamerUid, passwordRequired, streamerName) {
  selectedStreamerUid = streamerUid;
  selectedStreamerRequiresPassword = passwordRequired;
  const label = streamerName || shortUid(streamerUid);
  selectedStreamerId.textContent = label;
  if (stageHostName) {
    stageHostName.textContent = label;
  }
  sessionPasswordInput.value = "";
  sessionPasswordInput.required = passwordRequired;
  pendingSessionPassword = "";
  autoReconnectWanted = false;
  if (passwordField) {
    passwordField.hidden = !passwordRequired;
  }
  joinForm.hidden = false;
  cancelSelectionButton.hidden = false;
  joinButton.disabled = false;
  status.classList.remove("error");
  status.textContent = passwordRequired
    ? "Enter this streamer's password to connect."
    : "This stream is open to signed-in viewers.";
}

const CONNECT_HANDOFF_KEY = "liveframe:connect";

function consumeConnectHandoff() {
  let requestedUid;
  try {
    requestedUid = sessionStorage.getItem(CONNECT_HANDOFF_KEY);
  } catch (_error) {
    return;
  }
  if (!requestedUid) {
    return;
  }
  if (activeJoinAttempt !== undefined || sessionConnected) {
    sessionStorage.removeItem(CONNECT_HANDOFF_KEY);
    return;
  }
  const entry = directoryEntries.find((item) => item.uid === requestedUid);
  if (!entry) {
    return;
  }
  sessionStorage.removeItem(CONNECT_HANDOFF_KEY);
  if (!entry.streaming || entry.uid === currentViewerUid) {
    return;
  }
  connectFromDirectory(entry);
}

function connectFromDirectory(entry) {
  selectStreamer(entry.uid, entry.passwordRequired, entry.name);
  if (!entry.passwordRequired) {
    beginJoin();
  }
}

function renderDirectory() {
  streamerList.replaceChildren();
  const entries = directoryEntries;

  if (streamerCount) {
    streamerCount.textContent = String(entries.length);
  }

  if (entries.length === 0) {
    streamListStatus.hidden = false;
    streamListStatus.classList.remove("error");
    streamListStatus.textContent = "No clients online yet.";
    return;
  }

  const streamingCount = entries.filter((entry) => entry.streaming).length;
  streamListStatus.hidden = false;
  streamListStatus.classList.remove("error");
  streamListStatus.textContent = streamingCount
    ? `${streamingCount} streamer${streamingCount === 1 ? "" : "s"} live · ${
        entries.length
      } client${entries.length === 1 ? "" : "s"} online.`
    : `${entries.length} client${
        entries.length === 1 ? "" : "s"
      } online. Nobody is streaming yet.`;

  for (const entry of entries) {
    streamerList.append(
      buildClientRow(entry, {
        selfUid: currentViewerUid,
        watchingUid: sessionConnected ? selectedStreamerUid : undefined,
        onConnect: connectFromDirectory
      })
    );
  }

  consumeConnectHandoff();
}

function showDirectoryError(error) {
  streamListStatus.hidden = false;
  streamListStatus.classList.add("error");
  streamListStatus.textContent = `Could not load online clients: ${error.message}`;
}

function watchStreamers(viewerUid) {
  currentViewerUid = viewerUid;
  streamListStatus.classList.remove("error");
  streamListStatus.hidden = false;
  streamListStatus.textContent = "Loading online clients...";
  if (directoryUnsubscribe) {
    directoryUnsubscribe();
  }
  directoryEntries = [];
  directoryUnsubscribe = subscribeClientDirectory({
    onUpdate: (entries) => {
      directoryEntries = entries;
      renderDirectory();
    },
    onError: showDirectoryError
  });
}
async function addRemoteCandidate(candidateData) {
  if (!peerConnection) {
    return;
  }
  const candidate = new RTCIceCandidate(candidateData);
  if (peerConnection.remoteDescription) {
    await peerConnection.addIceCandidate(candidate);
    return;
  }
  pendingCandidates.push(candidate);
}

async function applyPendingCandidates() {
  const candidates = pendingCandidates;
  pendingCandidates = [];
  for (const candidate of candidates) {
    await peerConnection.addIceCandidate(candidate);
  }
}

function waitForHostApproval(requestRef, passwordRequired) {
  return new Promise((resolve, reject) => {
    let completed = false;
    let timeoutId;
    let unsubscribe;

    const finish = (callback, value) => {
      if (completed) {
        return;
      }
      completed = true;
      clearTimeout(timeoutId);
      if (unsubscribe) {
        unsubscribe();
      }
      if (accessRequestUnsubscribe === unsubscribe) {
        accessRequestUnsubscribe = undefined;
      }
      if (rejectPendingAccess === cancel) {
        rejectPendingAccess = undefined;
      }
      callback(value);
    };
    const cancel = (error) => finish(reject, error);

    unsubscribe = onValue(
      requestRef,
      (snapshot) => {
        const requestStatus = snapshot.child("status").val();
        const proof = snapshot.child("proof").val();
        // The host is the only trusted approver. Require the host-side state
        // transition (proof cleared + explicit status) before proceeding.
        if (requestStatus === "approved" && proof === null) {
          finish(resolve);
        } else if (requestStatus === "denied" && proof === null) {
          finish(
            reject,
            new Error(
              passwordRequired
                ? "The password was incorrect, or this streamer already has a viewer."
                : "This streamer already has a viewer."
            )
          );
        }
      },
      (error) => finish(reject, error)
    );
    accessRequestUnsubscribe = unsubscribe;
    rejectPendingAccess = cancel;
    // No wait limit: keep waiting until host approves/denies or user cancels.
  });
}

async function connectToHost(roomPath, hostUid, viewerUid) {
  const iceServers = await getIceServers();
  peerConnection = new RTCPeerConnection({
    iceServers
  });
  const connection = peerConnection;
  connection.ontrack = (event) => {
    if (peerConnection === connection) {
      remoteVideo.srcObject = event.streams[0];
      remoteVideo.play().catch(() => {
        // Autoplay can be blocked; the player controls still start the feed.
      });
      if (videoPlaceholder) {
        videoPlaceholder.hidden = true;
      }
      if (liveChip) {
        liveChip.hidden = false;
      }
      if (screenshotButton) {
        screenshotButton.disabled = false;
      }
    }
  };
  connection.onicecandidate = (event) => {
    if (event.candidate) {
      set(
        push(ref(database, `${roomPath}/candidates/${viewerUid}`)),
        event.candidate.toJSON()
      ).catch((error) => {
        showError(`Could not send an ICE candidate: ${error.message}`);
      });
    }
  };
  connection.onconnectionstatechange = () => {
    if (peerConnection === connection) {
      status.textContent = `Connection: ${connection.connectionState}`;
      if (connection.connectionState === "failed") {
        disconnectViewer(true)
          .then(() => {
            showError(
              "The connection failed. Your microphone was stopped; you can try connecting again."
            );
          })
          .catch((error) => {
            showError(`Could not stop the failed connection: ${error.message}`);
          });
      }
    }
  };

  hostCandidatesUnsubscribe = onChildAdded(
    ref(database, `${roomPath}/candidates/${hostUid}`),
    (snapshot) => {
      addRemoteCandidate(snapshot.val()).catch((error) => {
        showError(`Could not add a host ICE candidate: ${error.message}`);
      });
    }
  );

  await new Promise((resolve, reject) => {
    rejectPendingOffer = reject;
    offerUnsubscribe = onValue(
      ref(database, `${roomPath}/offer`),
      async (snapshot) => {
        const offer = snapshot.val();
        if (!offer) {
          return;
        }
        offerUnsubscribe();
        offerUnsubscribe = undefined;
        rejectPendingOffer = undefined;
        try {
          await connection.setRemoteDescription(offer);
          await applyPendingCandidates();
          await configureMicrophoneAnswer(connection, microphoneStream);
          const answer = await connection.createAnswer();
          await connection.setLocalDescription(answer);
          await set(ref(database, `${roomPath}/answer`), {
            type: connection.localDescription.type,
            sdp: connection.localDescription.sdp
          });
          status.textContent = "Answer sent. Connecting to the camera...";
          resolve();
        } catch (error) {
          reject(error);
        }
      },
      reject
    );
  });
}

async function joinSession(
  streamerUid,
  sessionPassword,
  selectedPasswordRequired,
  attemptNumber
) {
  joinButton.disabled = true;
  status.classList.remove("error");
  status.textContent = "Checking that the streamer is still live...";
  let requestRef;

  try {
    const roomPath = `rooms/${streamerUid}`;
    const [
      directorySnapshot,
      hostSnapshot,
      saltSnapshot,
      passwordRequiredSnapshot
    ] = await Promise.all([
      get(ref(database, `streamDirectory/${streamerUid}`)),
      get(ref(database, `${roomPath}/hostUid`)),
      get(ref(database, `${roomPath}/passwordSalt`)),
      get(ref(database, `${roomPath}/passwordRequired`))
    ]);
    if (attemptNumber !== joinAttemptNumber) {
      return;
    }
    const hostUid = hostSnapshot.val();
    const salt = saltSnapshot.val();
    const roomPasswordRequired = passwordRequiredSnapshot.exists()
      ? passwordRequiredSnapshot.val()
      : Boolean(salt);
    const listedPasswordRequired = directorySnapshot
      .child("passwordRequired")
      .val();
    if (
      !directorySnapshot.exists() ||
      directorySnapshot.child("uid").val() !== streamerUid ||
      hostUid !== streamerUid ||
      typeof roomPasswordRequired !== "boolean" ||
      (roomPasswordRequired && !salt) ||
      (listedPasswordRequired !== null &&
        listedPasswordRequired !== undefined &&
        listedPasswordRequired !== roomPasswordRequired)
    ) {
      throw new Error("That streamer is no longer live.");
    }

    // Keep local UI/state in sync if host toggled password mode between restarts.
    selectedStreamerRequiresPassword = roomPasswordRequired;
    sessionPasswordInput.required = roomPasswordRequired;
    if (passwordField) {
      passwordField.hidden = !roomPasswordRequired;
    }

    if (attemptNumber !== joinAttemptNumber) {
      return;
    }
    // Remember password for auto-reconnect attempts (in-memory only).
    pendingSessionPassword = roomPasswordRequired ? sessionPassword : "";
    autoReconnectWanted = true;
    autoJoinArmed = false;
    watchSelectedRoom(roomPath, hostUid);

    const viewerUid = auth.currentUser.uid;
    if (viewerUid === streamerUid) {
      throw new Error("You cannot view your own stream.");
    }
    const request = { uid: viewerUid };
    if (roomPasswordRequired) {
      request.proof = await deriveSessionPasswordProof(sessionPassword, salt);
      if (attemptNumber !== joinAttemptNumber) {
        return;
      }
    }
    status.textContent =
      "Requesting microphone access. You can deny it and still watch.";
    try {
      const requestedMicrophone = await requestMicrophoneStream();
      if (attemptNumber !== joinAttemptNumber) {
        stopMicrophoneStream(requestedMicrophone);
        return;
      }
      microphoneStream = requestedMicrophone;
      setMicrophoneEnabled(microphoneStream, false);
      setMicrophoneStatus("Microphone ready; it will turn on when connected.");
    } catch (error) {
      if (attemptNumber !== joinAttemptNumber) {
        return;
      }
      if (
        ![
          "NotAllowedError",
          "PermissionDeniedError",
          "NotFoundError",
          "DevicesNotFoundError",
          "NotReadableError",
          "NotSupportedError"
        ].includes(error.name)
      ) {
        throw error;
      }
      setMicrophoneStatus(
        `Microphone unavailable (${error.message}). You can still watch in listen-only mode.`
      );
    }
    sessionPasswordInput.value = "";
    requestRef = push(ref(database, `${roomPath}/joinRequests`));
    await set(requestRef, request);
    pendingRequestRef = requestRef;
    if (attemptNumber !== joinAttemptNumber) {
      await remove(requestRef);
      pendingRequestRef = undefined;
      return;
    }
    status.textContent = roomPasswordRequired
      ? "Waiting for the streamer to verify the password (no time limit)..."
      : "Waiting for the streamer to come online / approve (no time limit)...";
    await waitForHostApproval(requestRef, roomPasswordRequired);
    if (attemptNumber !== joinAttemptNumber) {
      return;
    }
    await remove(requestRef);
    pendingRequestRef = undefined;
    if (attemptNumber !== joinAttemptNumber) {
      return;
    }

    viewerDisconnectRef = ref(
      database,
      `${roomPath}/viewerDisconnects/${viewerUid}`
    );
    viewerDisconnectRegistration = onDisconnect(viewerDisconnectRef);
    await viewerDisconnectRegistration.set(true);
    if (attemptNumber !== joinAttemptNumber) {
      return;
    }

    status.textContent = selectedPasswordRequired
      ? "Password accepted. Connecting..."
      : "Streamer approved. Connecting...";
    await connectToHost(roomPath, hostUid, viewerUid);
    if (attemptNumber !== joinAttemptNumber) {
      return;
    }
    if (
      !peerConnection ||
      peerConnection.connectionState === "failed" ||
      peerConnection.connectionState === "closed"
    ) {
      throw new Error("The WebRTC connection failed before it was established.");
    }
    if (microphoneStream && toggleMicrophoneButton) {
      setMicrophoneEnabled(microphoneStream, true);
      toggleMicrophoneButton.hidden = false;
      toggleMicrophoneButton.classList.remove("is-off");
      toggleMicrophoneButton.title = "Mute your microphone";
      toggleMicrophoneButton.setAttribute("aria-label", "Mute your microphone");
      setMicrophoneStatus("Your microphone is live. The streamer can hear you.");
    } else if (microphoneStream) {
      setMicrophoneEnabled(microphoneStream, false);
      setMicrophoneStatus(
        "Microphone kept muted because the mute control is unavailable. Refresh the app to enable it."
      );
    }
    sessionConnected = true;
    renderDirectory();
    sessionPasswordInput.disabled = true;
    cancelSelectionButton.hidden = true;
    joinForm.hidden = true;
    if (disconnectStreamButton) {
      disconnectStreamButton.hidden = false;
    }
  } catch (error) {
    if (attemptNumber !== joinAttemptNumber) {
      if (requestRef && pendingRequestRef === requestRef) {
        try {
          await remove(requestRef);
          pendingRequestRef = undefined;
        } catch (cleanupError) {
          showError(`Could not clear the cancelled join request: ${cleanupError.message}`);
        }
      }
      return;
    }
    let cleanupMessage = "";
    const shouldKeepWaiting =
      autoReconnectWanted &&
      selectedStreamerUid === streamerUid &&
      /no longer live/i.test(error?.message || "");
    try {
      await disconnectViewer(true, {
        preserveSelection: shouldKeepWaiting,
        keepReconnectState: shouldKeepWaiting,
        keepRoomWatch: shouldKeepWaiting
      });
    } catch (cleanupError) {
      cleanupMessage = ` Could not clear the join request: ${cleanupError.message}`;
    }
    if (shouldKeepWaiting) {
      autoJoinArmed = true;
      joinButton.disabled = false;
      status.classList.remove("error");
      status.textContent = `Streamer is offline. Waiting for them to come back online (no time limit)...${cleanupMessage}`;
      return;
    }
    showError(`Could not join stream: ${error.message}${cleanupMessage}`);
    joinButton.disabled = false;
  }
}

function stopWatchingSelectedRoom() {
  if (selectedRoomUnsubscribe) {
    selectedRoomUnsubscribe();
    selectedRoomUnsubscribe = undefined;
  }
  if (selectedRoomPresenceUnsubscribe) {
    selectedRoomPresenceUnsubscribe();
    selectedRoomPresenceUnsubscribe = undefined;
  }
}

function watchSelectedRoom(roomPath, hostUid) {
  stopWatchingSelectedRoom();
  // Watch a readable field (hostUid) rather than the whole room root, because
  // room children have different read permissions.
  selectedRoomUnsubscribe = onValue(
    ref(database, `${roomPath}/hostUid`),
    async (snapshot) => {
      const roomHost = snapshot.val();
      const roomExists = roomHost === hostUid;

      if (!roomExists) {
        if (suppressRoomEndedHandling) {
          return;
        }
        const wasActive =
          sessionConnected ||
          Boolean(peerConnection) ||
          Boolean(pendingRequestRef) ||
          Boolean(activeJoinAttempt);
        if (wasActive) {
          joinAttemptNumber += 1;
          activeJoinAttempt = undefined;
          try {
            await disconnectViewer(false, {
              preserveSelection: true,
              keepReconnectState: true,
              keepRoomWatch: true
            });
          } catch (error) {
            console.error("Could not clean up after host disconnect:", error);
          }
        }
        lastSeenRoomHostUid = undefined;
        if (autoReconnectWanted && selectedStreamerUid === hostUid) {
          autoJoinArmed = true;
          sessionPasswordInput.required = selectedStreamerRequiresPassword;
          if (passwordField) {
            passwordField.hidden = !selectedStreamerRequiresPassword;
          }
          joinForm.hidden = false;
          cancelSelectionButton.hidden = false;
          disconnectStreamButton.hidden = true;
          status.classList.remove("error");
          status.textContent = wasActive
            ? "Streamer disconnected. Waiting for them to come back online (no time limit)..."
            : "Streamer is offline. Waiting for them to come back online (no time limit)...";
        }
        return;
      }

      // Room exists. If the user asked to connect and we're not already connected/joining,
      // auto-join (useful when streamer restarts or comes back online).
      if (!autoReconnectWanted || selectedStreamerUid !== hostUid) {
        return;
      }
      if (sessionConnected || activeJoinAttempt || peerConnection || pendingRequestRef) {
        return;
      }
      const justCameOnline = lastSeenRoomHostUid !== hostUid;
      lastSeenRoomHostUid = hostUid;
      if (!autoJoinArmed && !justCameOnline) {
        return;
      }
      autoJoinArmed = false;
      status.classList.remove("error");
      status.textContent = "Streamer is online. Connecting...";
      const attemptNumber = ++joinAttemptNumber;
      activeJoinAttempt = attemptNumber;
      joinSession(
        hostUid,
        pendingSessionPassword,
        selectedStreamerRequiresPassword,
        attemptNumber
      ).finally(() => {
        if (activeJoinAttempt === attemptNumber) {
          activeJoinAttempt = undefined;
          if (!sessionConnected) {
            joinButton.disabled = false;
          }
        }
      });
    },
    (error) => {
      showError(`Could not monitor the selected stream: ${error.message}`);
    }
  );
}

async function disconnectViewer(removeRequest = false, options = {}) {
  const preserveSelection = options.preserveSelection === true;
  const keepRoomWatch = options.keepRoomWatch === true;
  const keepReconnectState = options.keepReconnectState === true;
  suppressRoomEndedHandling = true;
  try {
  if (!keepRoomWatch) {
    stopWatchingSelectedRoom();
  }
  if (!keepReconnectState) {
    autoReconnectWanted = false;
    pendingSessionPassword = "";
  }
  if (hostCandidatesUnsubscribe) hostCandidatesUnsubscribe();
  if (offerUnsubscribe) offerUnsubscribe();
  if (accessRequestUnsubscribe) accessRequestUnsubscribe();
  if (rejectPendingAccess) {
    rejectPendingAccess(new Error("Cancelled while joining."));
  }
  const requestToRemove = removeRequest ? pendingRequestRef : undefined;
  const disconnectRefToSignal = removeRequest ? viewerDisconnectRef : undefined;
  const disconnectRegistrationToCancel = viewerDisconnectRegistration;
  pendingRequestRef = undefined;
  viewerDisconnectRef = undefined;
  viewerDisconnectRegistration = undefined;
  hostCandidatesUnsubscribe = undefined;
  offerUnsubscribe = undefined;
  accessRequestUnsubscribe = undefined;
  rejectPendingAccess = undefined;
  if (rejectPendingOffer) {
    rejectPendingOffer(new Error("Cancelled while joining."));
  }
  rejectPendingOffer = undefined;
  const cleanupErrors = [];
  if (disconnectRegistrationToCancel) {
    try {
      await disconnectRegistrationToCancel.cancel();
    } catch (error) {
      cleanupErrors.push(`Could not cancel disconnect cleanup: ${error.message}`);
    }
  }
  if (disconnectRefToSignal) {
    try {
      await set(disconnectRefToSignal, true);
    } catch (error) {
      cleanupErrors.push(`Could not notify the streamer: ${error.message}`);
    }
  }
  if (peerConnection) {
    const connection = peerConnection;
    peerConnection = undefined;
    connection.close();
  }
  remoteVideo.srcObject = null;
  if (videoPlaceholder) {
    videoPlaceholder.hidden = false;
  }
  if (liveChip) {
    liveChip.hidden = true;
  }
  if (screenshotButton) {
    screenshotButton.disabled = true;
  }
  if (stageHostName) {
    stageHostName.textContent = "Streamer";
  }
  if (microphoneStream) {
    stopMicrophoneStream(microphoneStream);
    microphoneStream = undefined;
  }
  if (toggleMicrophoneButton) {
    toggleMicrophoneButton.hidden = true;
    toggleMicrophoneButton.classList.remove("is-off");
    toggleMicrophoneButton.title = "Mute your microphone";
    toggleMicrophoneButton.setAttribute("aria-label", "Mute your microphone");
  }
  setMicrophoneStatus("", false);
  pendingCandidates = [];
  sessionConnected = false;
  renderDirectory();
  if (disconnectStreamButton) {
    disconnectStreamButton.hidden = true;
  }
  if (preserveSelection) {
    sessionPasswordInput.disabled = false;
    joinButton.disabled = false;
    cancelSelectionButton.hidden = false;
    joinForm.hidden = false;
  } else {
    selectedStreamerRequiresPassword = true;
    if (passwordField) {
      passwordField.hidden = true;
    }
    sessionPasswordInput.required = false;
    sessionPasswordInput.disabled = false;
    joinButton.disabled = false;
  }
  if (requestToRemove) {
    try {
      await remove(requestToRemove);
    } catch (error) {
      cleanupErrors.push(`Could not clear the join request: ${error.message}`);
    }
  }
  if (cleanupErrors.length > 0) {
    throw new Error(cleanupErrors.join(" "));
  }
  } finally {
    suppressRoomEndedHandling = false;
  }
}

function beginJoin() {
  if (
    selectedStreamerUid &&
    (!selectedStreamerRequiresPassword || sessionPasswordInput.value) &&
    activeJoinAttempt === undefined &&
    !sessionConnected
  ) {
    const attemptNumber = ++joinAttemptNumber;
    activeJoinAttempt = attemptNumber;
    joinSession(
      selectedStreamerUid,
      sessionPasswordInput.value,
      selectedStreamerRequiresPassword,
      attemptNumber
    ).finally(() => {
      if (activeJoinAttempt === attemptNumber) {
        activeJoinAttempt = undefined;
        if (!sessionConnected) {
          joinButton.disabled = false;
        }
      }
    });
  }
}

joinForm.addEventListener("submit", (event) => {
  event.preventDefault();
  beginJoin();
});

cancelSelectionButton.addEventListener("click", async () => {
  joinAttemptNumber += 1;
  try {
    await disconnectViewer(true);
    selectedStreamerUid = undefined;
    selectedStreamerId.textContent = "";
    sessionPasswordInput.value = "";
    joinForm.hidden = true;
    cancelSelectionButton.hidden = true;
    joinButton.disabled = activeJoinAttempt !== undefined;
    status.classList.remove("error");
    status.textContent = "Select an active streamer.";
  } catch (error) {
    showError(`Could not cancel the join request: ${error.message}`);
  }
});

if (disconnectStreamButton) {
  disconnectStreamButton.addEventListener("click", async () => {
    try {
      await disconnectViewer(true);
      selectedStreamerUid = undefined;
      selectedStreamerId.textContent = "";
      sessionPasswordInput.value = "";
      joinForm.hidden = true;
      cancelSelectionButton.hidden = true;
      status.classList.remove("error");
      status.textContent =
        "Disconnected. The streamer is releasing the slot; try again in a moment.";
    } catch (error) {
      showError(`Could not disconnect from the stream: ${error.message}`);
    }
  });
}

if (toggleMicrophoneButton) {
  toggleMicrophoneButton.addEventListener("click", () => {
    if (!microphoneStream || !sessionConnected) {
      return;
    }
    const microphoneEnabled = microphoneStream
      .getAudioTracks()
      .some((track) => track.enabled);
    setMicrophoneEnabled(microphoneStream, !microphoneEnabled);
    toggleMicrophoneButton.classList.toggle("is-off", microphoneEnabled);
    toggleMicrophoneButton.title = microphoneEnabled
      ? "Unmute your microphone"
      : "Mute your microphone";
    toggleMicrophoneButton.setAttribute(
      "aria-label",
      toggleMicrophoneButton.title
    );
    setMicrophoneStatus(
      microphoneEnabled
        ? "Microphone muted."
        : "Your microphone is live. The streamer can hear you."
    );
  });
}

screenshotButton?.addEventListener("click", saveFrameAsScreenshot);

document.querySelector("#sign-out")?.addEventListener("click", () => {
  closeSettings();
});

openSettingsButtons.forEach((button) => {
  button.addEventListener("click", openSettings);
});

closeSettingsButton?.addEventListener("click", closeSettings);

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

let presenceUid;

setupAuth(
  async (user) => {
    const name = (signedInAsElement?.textContent || "").trim();
    if (name) {
      if (signedInAsCopy) {
        signedInAsCopy.value = name;
      }
      if (headerAvatar) {
        headerAvatar.textContent = name.slice(0, 1).toUpperCase();
      }
    }

    // The same browser can switch accounts (for example when the studio page
    // in another tab signs in as the streamer). Drop the previous account's
    // stream and presence before publishing the new one.
    if (currentViewerUid && currentViewerUid !== user.uid) {
      joinAttemptNumber += 1;
      try {
        await disconnectViewer(true);
      } catch (error) {
        console.error("Could not reset the previous account's stream:", error);
      }
      selectedStreamerUid = undefined;
      selectedStreamerId.textContent = "";
      sessionPasswordInput.value = "";
      joinForm.hidden = true;
      cancelSelectionButton.hidden = true;
    }
    if (presenceUid !== user.uid && stopPresence) {
      const stop = stopPresence;
      stopPresence = undefined;
      try {
        await stop();
      } catch (_error) {
        // The previous presence entry is cleaned up on disconnect anyway.
      }
    }
    presenceUid = user.uid;

    watchStreamers(user.uid);
    startPresence(user.uid, name)
      .then((stop) => {
        stopPresence = stop;
      })
      .catch((error) => {
        showError(`Could not publish your online status: ${error.message}`);
      });
  },
  async () => {
    joinAttemptNumber += 1;
    if (directoryUnsubscribe) {
      directoryUnsubscribe();
      directoryUnsubscribe = undefined;
    }
    directoryEntries = [];
    currentViewerUid = undefined;
    presenceUid = undefined;
    if (stopPresence) {
      const stop = stopPresence;
      stopPresence = undefined;
      await stop();
    }
    await disconnectViewer(true);
    selectedStreamerUid = undefined;
    selectedStreamerId.textContent = "";
    sessionPasswordInput.value = "";
    joinForm.hidden = true;
  }
);