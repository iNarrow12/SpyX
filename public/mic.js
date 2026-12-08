export async function requestMicrophoneStream() {
  if (
    !navigator.mediaDevices ||
    typeof navigator.mediaDevices.getUserMedia !== "function"
  ) {
    const error = new Error(
      "Microphone access is not available in this browser or page context."
    );
    error.name = "NotSupportedError";
    throw error;
  }

  return navigator.mediaDevices.getUserMedia({
    audio: true,
    video: false
  });
}

export function prepareToReceiveMicrophone(connection) {
  return connection.addTransceiver("audio", { direction: "recvonly" });
}

export async function configureMicrophoneAnswer(connection, stream) {
  const transceiver = connection
    .getTransceivers()
    .find((item) => item.receiver.track.kind === "audio");
  if (!transceiver) {
    throw new Error("The streamer did not provide an audio channel.");
  }

  if (stream) {
    const [audioTrack] = stream.getAudioTracks();
    if (!audioTrack) {
      throw new Error("The microphone stream contains no audio track.");
    }
    await transceiver.sender.replaceTrack(audioTrack);
    transceiver.direction = "sendonly";
  } else {
    transceiver.direction = "inactive";
  }
}

export function setMicrophoneEnabled(stream, enabled) {
  stream.getAudioTracks().forEach((track) => {
    track.enabled = enabled;
  });
}

export function stopMicrophoneStream(stream) {
  stream.getTracks().forEach((track) => track.stop());
}

export async function playRemoteMicrophone(audioElement, event) {
  audioElement.srcObject =
    event.streams[0] || new MediaStream([event.track]);
  audioElement.hidden = false;
  try {
    await audioElement.play();
    return true;
  } catch {
    return false;
  }
}

export function stopRemoteMicrophone(audioElement) {
  if (!audioElement) {
    return;
  }
  audioElement.pause();
  audioElement.srcObject = null;
  audioElement.hidden = true;
}
