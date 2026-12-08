export async function startCameraPreview(videoElement) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: true
  });
  videoElement.srcObject = stream;
  return stream;
}

// Returns the outgoing video stream for a viewer. The camera track is cloned
// straight from the preview stream instead of being redrawn into a canvas:
// a canvas capture stream depends on repaint callbacks, and browsers stop
// those while the studio tab/window is hidden, which left viewers with a
// frozen black image.
export async function createCameraVideoStream(videoElement) {
  const previewStream = videoElement?.srcObject;
  const [cameraTrack] = previewStream
    ? previewStream.getVideoTracks()
    : [];
  if (!cameraTrack || cameraTrack.readyState !== "live") {
    throw new Error("The camera stream is not ready yet.");
  }

  if (!videoElement.videoWidth && videoElement.readyState < 1) {
    await new Promise((resolve, reject) => {
      const handleLoadedMetadata = () => {
        videoElement.removeEventListener("error", handleError);
        resolve();
      };
      const handleError = () => {
        videoElement.removeEventListener(
          "loadedmetadata",
          handleLoadedMetadata
        );
        reject(new Error("Could not read the camera frame dimensions."));
      };
      videoElement.addEventListener(
        "loadedmetadata",
        handleLoadedMetadata,
        { once: true }
      );
      videoElement.addEventListener("error", handleError, { once: true });
    });
  }

  videoElement.play?.().catch(() => {
    // The preview may need a user gesture; the outgoing track still carries frames.
  });

  return new MediaStream([cameraTrack.clone()]);
}

export function addCameraTracks(connection, stream) {
  stream.getVideoTracks().forEach((track) => {
    connection.addTrack(track, stream);
  });
}

export function stopCameraStream(stream, videoElement) {
  if (stream) {
    stream.getTracks().forEach((track) => track.stop());
  }
  if (videoElement) {
    videoElement.srcObject = null;
  }
}
