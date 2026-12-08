import { setupAuth } from "./auth-ui.js";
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

const hostInput = document.querySelector("#host-id");
const passwordInput = document.querySelector("#session-password");
const connectBtn = document.querySelector("#connect-btn");
const disconnectBtn = document.querySelector("#disconnect-btn");
const micBtn = document.querySelector("#mic-btn");
const statusEl = document.querySelector("#status");
const micStatusEl = document.querySelector("#mic-status");
const remoteVideo = document.querySelector("#remote-video");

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
let selectedRoomUnsubscribe;
let microphoneStream;
let sessionConnected = false;
let activeJoinAttempt;
let joinAttemptNumber = 0;
let suppressRoomEndedHandling = false;
let pendingSessionPassword = "";
let autoReconnectWanted = false;
let autoJoinArmed = false;
let lastSeenRoomHostUid;

function setStatus(message, isError = false) {
  statusEl.textContent = message;
  statusEl.classList.toggle("error", isError);
}

function setMicStatus(message = "") {
  micStatusEl.textContent = message;
}

function setUiConnected(connected) {
  connectBtn.disabled = connected;
  disconnectBtn.hidden = !connected;
  hostInput.disabled = connected;
  passwordInput.disabled = connected;
  micBtn.hidden = !(connected && microphoneStream);
}

function stopWatchingSelectedRoom() {
  if (selectedRoomUnsubscribe) {
    selectedRoomUnsubscribe();
    selectedRoomUnsubscribe = undefined;
  }
}

function addRemoteCandidate(candidateData) {
  if (!peerConnection) return Promise.resolve();
  const candidate = new RTCIceCandidate(candidateData);
  if (peerConnection.remoteDescription) {
    return peerConnection.addIceCandidate(candidate);
  }
  pendingCandidates.push(candidate);
  return Promise.resolve();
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
      if (completed) return;
      completed = true;
      clearTimeout(timeoutId);
      if (unsubscribe) unsubscribe();
      if (accessRequestUnsubscribe === unsubscribe) accessRequestUnsubscribe = undefined;
      if (rejectPendingAccess === cancel) rejectPendingAccess = undefined;
      callback(value);
    };
    const cancel = (error) => finish(reject, error);

    unsubscribe = onValue(requestRef, (snapshot) => {
      const requestStatus = snapshot.child("status").val();
      const proof = snapshot.child("proof").val();
      if (requestStatus === "approved" && proof === null) {
        finish(resolve);
      } else if (requestStatus === "denied" && proof === null) {
        finish(reject, new Error(passwordRequired
          ? "The password was incorrect, or this streamer already has a viewer."
          : "This streamer already has a viewer."));
      }
    }, (error) => finish(reject, error));

    accessRequestUnsubscribe = unsubscribe;
    rejectPendingAccess = cancel;
    // No wait limit: keep waiting until host approves/denies or user cancels.
  });
}

async function connectToHost(roomPath, hostUid, viewerUid) {
  const iceServers = await getIceServers();
  peerConnection = new RTCPeerConnection({ iceServers });
  const connection = peerConnection;

  connection.ontrack = (event) => {
    if (peerConnection !== connection) return;
    remoteVideo.srcObject = event.streams[0];
  };

  connection.onicecandidate = (event) => {
    if (event.candidate && peerConnection === connection) {
      set(push(ref(database, `${roomPath}/candidates/${viewerUid}`)), event.candidate.toJSON())
        .catch((error) => setStatus(`Could not send ICE candidate: ${error.message}`, true));
    }
  };

  connection.onconnectionstatechange = () => {
    if (peerConnection !== connection) return;
    setStatus(`Connection: ${connection.connectionState}`);
    if (connection.connectionState === "failed") {
      disconnectViewer(true).catch((error) => {
        setStatus(`Could not stop failed connection: ${error.message}`, true);
      });
    }
  };

  hostCandidatesUnsubscribe = onChildAdded(ref(database, `${roomPath}/candidates/${hostUid}`), (snapshot) => {
    addRemoteCandidate(snapshot.val()).catch((error) => {
      setStatus(`Could not add host ICE candidate: ${error.message}`, true);
    });
  });

  await new Promise((resolve, reject) => {
    rejectPendingOffer = reject;
    offerUnsubscribe = onValue(ref(database, `${roomPath}/offer`), async (snapshot) => {
      const offer = snapshot.val();
      if (!offer) return;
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
        resolve();
      } catch (error) {
        reject(error);
      }
    }, reject);
  });
}

function watchSelectedRoom(roomPath, hostUid) {
  stopWatchingSelectedRoom();
  // Watch readable hostUid field (full room has mixed permissions).
  selectedRoomUnsubscribe = onValue(ref(database, `${roomPath}/hostUid`), async (snapshot) => {
    const roomHost = snapshot.val();
    const roomExists = roomHost === hostUid;
    if (!roomExists) {
      if (suppressRoomEndedHandling) return;
      const wasActive = sessionConnected || Boolean(peerConnection) || Boolean(pendingRequestRef) || Boolean(activeJoinAttempt);
      if (wasActive) {
        joinAttemptNumber += 1;
        activeJoinAttempt = undefined;
        try {
          await disconnectViewer(false, { preserveSelection: true, keepReconnectState: true, keepRoomWatch: true });
        } catch (e) { console.error(e); }
      }
      lastSeenRoomHostUid = undefined;
      if (autoReconnectWanted && hostInput.value.trim() === hostUid) {
        autoJoinArmed = true;
        setUiConnected(false);
        connectBtn.disabled = false;
        setStatus(wasActive ? "Streamer disconnected. Waiting for them to come back online (no time limit)..." : "Streamer is offline. Waiting for them to come back online (no time limit)...");
      }
      return;
    }

    if (!autoReconnectWanted || hostInput.value.trim() !== hostUid) return;
    if (sessionConnected || activeJoinAttempt || peerConnection || pendingRequestRef) return;
    const justCameOnline = lastSeenRoomHostUid !== hostUid;
    lastSeenRoomHostUid = hostUid;
    if (!autoJoinArmed && !justCameOnline) return;
    autoJoinArmed = false;
    setStatus("Streamer is online. Connecting...");
    const attemptNumber = ++joinAttemptNumber;
    activeJoinAttempt = attemptNumber;
    joinStream({ passwordOverride: pendingSessionPassword }).finally(() => {
      if (activeJoinAttempt === attemptNumber) {
        activeJoinAttempt = undefined;
        if (!sessionConnected) connectBtn.disabled = false;
      }
    });
  }, (error) => setStatus(`Could not monitor stream: ${error.message}`, true));
}

async function disconnectViewer(removeRequest = false, options = {}) {
  const keepRoomWatch = options.keepRoomWatch === true;
  const keepReconnectState = options.keepReconnectState === true;
  suppressRoomEndedHandling = true;
  try {
    if (!keepRoomWatch) stopWatchingSelectedRoom();
    if (!keepReconnectState) { autoReconnectWanted = false; pendingSessionPassword = ""; }
    if (hostCandidatesUnsubscribe) hostCandidatesUnsubscribe();
    if (offerUnsubscribe) offerUnsubscribe();
    if (accessRequestUnsubscribe) accessRequestUnsubscribe();
    if (rejectPendingAccess) rejectPendingAccess(new Error("Cancelled while joining."));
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
    if (rejectPendingOffer) rejectPendingOffer(new Error("Cancelled while joining."));
    rejectPendingOffer = undefined;

    if (disconnectRegistrationToCancel) {
      try { await disconnectRegistrationToCancel.cancel(); } catch {}
    }
    if (disconnectRefToSignal) {
      try { await set(disconnectRefToSignal, true); } catch {}
    }
    if (peerConnection) {
      const c = peerConnection;
      peerConnection = undefined;
      c.close();
    }
    remoteVideo.srcObject = null;
    if (microphoneStream) {
      stopMicrophoneStream(microphoneStream);
      microphoneStream = undefined;
    }
    micBtn.hidden = true;
    micBtn.textContent = "Mute microphone";
    setMicStatus("");
    pendingCandidates = [];
    sessionConnected = false;
    setUiConnected(false);
    if (requestToRemove) {
      try { await remove(requestToRemove); } catch {}
    }
  } finally {
    suppressRoomEndedHandling = false;
  }
}

async function joinStream(options = {}) {
  if (!auth.currentUser) {
    setStatus("Sign in first.", true);
    return;
  }
  const hostUid = hostInput.value.trim();
  if (!hostUid) {
    setStatus("Enter a host UID / streamer ID.", true);
    return;
  }

  joinAttemptNumber += 1;
  const attemptNumber = joinAttemptNumber;
  activeJoinAttempt = attemptNumber;
  connectBtn.disabled = true;
  setStatus("Checking that the streamer is live...");

  let requestRef;
  try {
    const roomPath = `rooms/${hostUid}`;
    const [directorySnapshot, hostSnapshot, saltSnapshot, passwordRequiredSnapshot] = await Promise.all([
      get(ref(database, `streamDirectory/${hostUid}`)),
      get(ref(database, `${roomPath}/hostUid`)),
      get(ref(database, `${roomPath}/passwordSalt`)),
      get(ref(database, `${roomPath}/passwordRequired`))
    ]);

    if (attemptNumber !== joinAttemptNumber) return;

    const roomHostUid = hostSnapshot.val();
    const salt = saltSnapshot.val();
    const roomPasswordRequired = passwordRequiredSnapshot.exists() ? passwordRequiredSnapshot.val() : Boolean(salt);
    const listedPasswordRequired = directorySnapshot.child("passwordRequired").val();

    if (!directorySnapshot.exists() || directorySnapshot.child("uid").val() !== hostUid || roomHostUid !== hostUid ||
        typeof roomPasswordRequired !== "boolean" || (roomPasswordRequired && !salt) ||
        (listedPasswordRequired !== null && listedPasswordRequired !== undefined && listedPasswordRequired !== roomPasswordRequired)) {
      throw new Error("That streamer is no longer live.");
    }

    const viewerUid = auth.currentUser.uid;
    if (viewerUid === hostUid) throw new Error("You cannot view your own stream.");

    const request = { uid: viewerUid };
    const sessionPassword = options.passwordOverride ?? passwordInput.value;
    if (roomPasswordRequired) {
      if (!sessionPassword) throw new Error("This stream requires a password.");
      request.proof = await deriveSessionPasswordProof(sessionPassword, salt);
    }

    setStatus("Requesting microphone access. You can deny it and still watch.");
    try {
      const requestedMicrophone = await requestMicrophoneStream();
      if (attemptNumber !== joinAttemptNumber) {
        stopMicrophoneStream(requestedMicrophone);
        return;
      }
      microphoneStream = requestedMicrophone;
      setMicrophoneEnabled(microphoneStream, false);
      setMicStatus("Microphone ready; it will turn on when connected.");
    } catch (error) {
      if (attemptNumber !== joinAttemptNumber) return;
      setMicStatus(`Microphone unavailable (${error.message}). Listen-only mode.`);
    }

    pendingSessionPassword = roomPasswordRequired ? sessionPassword : "";
    autoReconnectWanted = true;
    autoJoinArmed = false;
    passwordInput.value = "";
    requestRef = push(ref(database, `${roomPath}/joinRequests`));
    await set(requestRef, request);
    pendingRequestRef = requestRef;
    if (attemptNumber !== joinAttemptNumber) {
      await remove(requestRef);
      pendingRequestRef = undefined;
      return;
    }

    watchSelectedRoom(roomPath, hostUid);

    setStatus(roomPasswordRequired ? "Waiting for the streamer to verify the password (no time limit)..." : "Waiting for the streamer to come online / approve (no time limit)...");
    await waitForHostApproval(requestRef, roomPasswordRequired);
    if (attemptNumber !== joinAttemptNumber) return;
    await remove(requestRef);
    pendingRequestRef = undefined;

    viewerDisconnectRef = ref(database, `${roomPath}/viewerDisconnects/${viewerUid}`);
    viewerDisconnectRegistration = onDisconnect(viewerDisconnectRef);
    await viewerDisconnectRegistration.set(true);
    if (attemptNumber !== joinAttemptNumber) return;

    setStatus(roomPasswordRequired ? "Password accepted. Connecting..." : "Streamer approved. Connecting...");
    await connectToHost(roomPath, hostUid, viewerUid);
    if (attemptNumber !== joinAttemptNumber) return;

    if (microphoneStream) {
      setMicrophoneEnabled(microphoneStream, true);
      micBtn.hidden = false;
      micBtn.textContent = "Mute microphone";
      setMicStatus("Your microphone is live. The streamer can hear you.");
    }

    sessionConnected = true;
    setUiConnected(true);
    setStatus("Connected.");
  } catch (error) {
    if (attemptNumber !== joinAttemptNumber) return;
    const shouldKeepWaiting =
      autoReconnectWanted &&
      hostInput.value.trim() === hostUid &&
      /no longer live/i.test(error?.message || "");
    try {
      await disconnectViewer(true, {
        preserveSelection: true,
        keepReconnectState: shouldKeepWaiting,
        keepRoomWatch: shouldKeepWaiting
      });
    } catch {}
    if (shouldKeepWaiting) {
      autoJoinArmed = true;
      setUiConnected(false);
      connectBtn.disabled = false;
      setStatus("Streamer is offline. Waiting for them to come back online (no time limit)...");
      return;
    }
    setStatus(error.message || "Could not join stream.", true);
    connectBtn.disabled = false;
  } finally {
    if (activeJoinAttempt === attemptNumber) activeJoinAttempt = undefined;
    if (!sessionConnected) connectBtn.disabled = false;
  }
}

connectBtn.addEventListener("click", () => { joinStream().catch((e) => setStatus(e.message, true)); });
disconnectBtn.addEventListener("click", async () => {
  joinAttemptNumber += 1;
  activeJoinAttempt = undefined;
  stopWatchingSelectedRoom();
  await disconnectViewer(true);
  setStatus("Disconnected.");
});

micBtn.addEventListener("click", () => {
  if (!microphoneStream || !sessionConnected) return;
  const enabled = microphoneStream.getAudioTracks().some((t) => t.enabled);
  setMicrophoneEnabled(microphoneStream, !enabled);
  micBtn.textContent = enabled ? "Unmute microphone" : "Mute microphone";
  setMicStatus(enabled ? "Microphone muted." : "Your microphone is live. The streamer can hear you.");
});

setupAuth(
  () => {
    const params = new URLSearchParams(window.location.search);
    const host = params.get("host") || params.get("room") || params.get("id");
    if (host && !hostInput.value) hostInput.value = host;
    const autoconnect = params.get("autoconnect") === "1" || params.get("autoconnect") === "true";
    if (autoconnect && hostInput.value && !sessionConnected && !activeJoinAttempt) {
      joinStream().catch((e) => setStatus(e.message, true));
    }
  },
  async () => {
    joinAttemptNumber += 1;
    activeJoinAttempt = undefined;
    stopWatchingSelectedRoom();
    await disconnectViewer(true);
  }
);

// Expose a tiny hook for embedding/debugging (optional)
window.liveframeEmbed = {
  connect: () => joinStream(),
  disconnect: () => disconnectViewer(true),
  getState: () => ({ connected: sessionConnected, host: hostInput.value.trim() || null })
};
