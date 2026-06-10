export class HandTracker {
  constructor() {
    this.handLandmarker = null;
    this.lastVideoTime = -1;
    this.lastResult = null;
    this.initAttempted = false;
  }

  async init() {
    if (this.initAttempted) return;
    this.initAttempted = true;

    try {
      const pkg = await import("@mediapipe/tasks-vision");
      const { FilesetResolver, HandLandmarker } = pkg;
      const vision = await FilesetResolver.forVisionTasks(chrome.runtime.getURL("wasm"));

      this.handLandmarker = await HandLandmarker.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath: chrome.runtime.getURL("models/hand_landmarker.task"),
          delegate: "GPU"
        },
        runningMode: "VIDEO",
        numHands: 1,
        minHandDetectionConfidence: 0.55,
        minHandPresenceConfidence: 0.55,
        minTrackingConfidence: 0.55
      });
    } catch (error) {
      console.warn("Hand tracker is not fully available yet:", error);
      this.handLandmarker = null;
    }
  }

  detect(video) {
    if (!this.handLandmarker || !video) return this.lastResult;
    if (video.currentTime === this.lastVideoTime) return this.lastResult;

    this.lastVideoTime = video.currentTime;

    try {
      this.lastResult = this.handLandmarker.detectForVideo(video, performance.now());
      return this.lastResult;
    } catch (error) {
      console.warn("Detection failed:", error);
      return this.lastResult;
    }
  }
}
