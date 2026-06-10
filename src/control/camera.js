export async function startCamera(videoElement) {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new DOMException("Camera API is unavailable.", "NotSupportedError");
  }

  const stream = await navigator.mediaDevices.getUserMedia({
    video: {
      width: { ideal: 640 },
      height: { ideal: 480 },
      frameRate: { ideal: 30 },
      facingMode: "user"
    },
    audio: false
  });

  videoElement.srcObject = stream;

  if (videoElement.paused) {
    await videoElement.play();
  }

  await waitForVideoMetadata(videoElement);
  return stream;
}

export function stopCamera(stream, videoElement = null) {
  if (stream) {
    stream.getTracks().forEach((track) => track.stop());
  }

  if (!videoElement) return;

  videoElement.pause();
  videoElement.onloadedmetadata = null;
  videoElement.srcObject = null;
  videoElement.removeAttribute("src");
  videoElement.load();
}

function waitForVideoMetadata(videoElement) {
  if (videoElement.readyState >= 2 && videoElement.videoWidth > 0 && videoElement.videoHeight > 0) {
    return Promise.resolve();
  }

  return new Promise((resolve, reject) => {
    const timeoutId = setTimeout(() => {
      cleanup();
      reject(new Error("Video metadata did not become ready in time."));
    }, 5000);

    const handleReady = () => {
      if (videoElement.videoWidth === 0 || videoElement.videoHeight === 0) return;
      cleanup();
      resolve();
    };

    const cleanup = () => {
      clearTimeout(timeoutId);
      videoElement.removeEventListener("loadedmetadata", handleReady);
      videoElement.removeEventListener("loadeddata", handleReady);
      videoElement.removeEventListener("canplay", handleReady);
    };

    videoElement.addEventListener("loadedmetadata", handleReady);
    videoElement.addEventListener("loadeddata", handleReady);
    videoElement.addEventListener("canplay", handleReady);
    requestAnimationFrame(handleReady);
  });
}
