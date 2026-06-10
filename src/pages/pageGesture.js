import { startCamera, stopCamera } from "../control/camera.js";
import { HandTracker } from "../control/handTracker.js";
import { GestureClassifier } from "../control/gestureClassifier.js";
import { DEFAULT_SETTINGS } from "../shared/defaultSettings.js";

const tracker = new HandTracker();
const classifier = new GestureClassifier(DEFAULT_SETTINGS);

let stream = null;
let video = null;
let running = false;
let starting = false;
let cursorEl = null;
let clickRequiresRelease = false;
let rafId = 0;
let momentumId = 0;
let momentumVelocity = 0;

export function enablePageGestureControl() {
  if (starting || running) return;

  starting = true;
  setupGestureVideo();

  chrome.storage.local.get("settings", ({ settings }) => {
    classifier.updateSettings({ ...DEFAULT_SETTINGS, ...settings });
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === "local" && changes.settings?.newValue) {
      classifier.updateSettings(changes.settings.newValue);
    }
  });

  start().catch((error) => {
    console.warn("Page gesture control is not available:", error);
    stop();
  });

  window.addEventListener("pagehide", stop, { once: true });
}

async function start() {
  classifier.resetGestureState();
  await tracker.init();
  stream = await startCamera(video);
  running = true;
  starting = false;
  loop();
}

function stop() {
  running = false;
  starting = false;
  cancelAnimationFrame(rafId);
  cancelAnimationFrame(momentumId);
  stopCamera(stream, video);
  stream = null;
  hideCursor();
  classifier.resetGestureState();
  tracker.lastVideoTime = -1;
  tracker.lastResult = null;
}

function setupGestureVideo() {
  if (video) return;

  video = document.createElement("video");
  video.autoplay = true;
  video.muted = true;
  video.playsInline = true;
  video.setAttribute("aria-hidden", "true");
  video.className = "gesture-page-video";
  document.body.appendChild(video);
}

function loop() {
  if (!running) return;

  const result = tracker.detect(video);
  const landmarks = result?.landmarks?.[0] ?? null;
  const event = classifier.update(landmarks);
  applyGestureEvent(event);

  rafId = requestAnimationFrame(loop);
}

function applyGestureEvent(event) {
  if (!event) return;

  if (!["CLICK", "PINCH_CANDIDATE"].includes(event.gesture)) {
    clickRequiresRelease = false;
  }

  if (event.gesture === "NO_HAND") {
    hideCursor();
    return;
  }

  if (event.gesture === "SCROLL") {
    cancelAnimationFrame(momentumId);
    window.scrollBy({ top: event.deltaY, left: 0, behavior: "auto" });
    updateCursor(event);
    return;
  }

  if (event.gesture === "SCROLL_END") {
    startMomentum(event.velocity);
    return;
  }

  if (event.gesture === "NAV_BACK") {
    history.back();
    return;
  }

  if (event.gesture === "NAV_FORWARD") {
    history.forward();
    return;
  }

  updateCursor(event);

  if (event.gesture === "CLICK" && !clickRequiresRelease) {
    performPageClick(event);
  }
}

function updateCursor(event) {
  if (!["CURSOR_MOVE", "PINCH_CANDIDATE", "CLICK", "LENS_START", "LENS_MOVE"].includes(event.gesture)) {
    return;
  }

  const point = event.gesture === "PINCH_CANDIDATE" && typeof event.liveX === "number"
    ? normalizedToViewportPoint(event.liveX, event.liveY)
    : normalizedToViewportPoint(event.x, event.y);

  if (!point) return;

  const cursor = ensureCursor();
  cursor.dataset.hot = event.gesture === "PINCH_CANDIDATE" || event.gesture === "CLICK" ? "true" : "false";
  cursor.style.display = "block";
  cursor.style.transform = `translate(${point.x}px, ${point.y}px)`;
}

function ensureCursor() {
  if (cursorEl) return cursorEl;

  cursorEl = document.createElement("div");
  cursorEl.id = "gesture-page-cursor";
  document.documentElement.appendChild(cursorEl);
  return cursorEl;
}

function hideCursor() {
  if (!cursorEl) return;
  cursorEl.style.display = "none";
  cursorEl.dataset.hot = "false";
}

function performPageClick(event) {
  const point = normalizedToViewportPoint(event.x, event.y);
  if (!point) return false;

  const target = document.elementFromPoint(point.x, point.y);
  const controlTarget = target?.closest?.("button, a, input, select, textarea, [role='button']");

  if (!controlTarget || controlTarget === document.body || controlTarget === document.documentElement) {
    return false;
  }

  clickRequiresRelease = true;
  controlTarget.click();
  return true;
}

function normalizedToViewportPoint(x, y) {
  if (typeof x !== "number" || typeof y !== "number") return null;

  return {
    x: Math.max(0, Math.min(window.innerWidth - 1, x * window.innerWidth)),
    y: Math.max(0, Math.min(window.innerHeight - 1, y * window.innerHeight))
  };
}

function startMomentum(velocity) {
  cancelAnimationFrame(momentumId);
  momentumVelocity = velocity || 0;

  const tick = () => {
    if (Math.abs(momentumVelocity) < 0.4) return;
    window.scrollBy({ top: momentumVelocity, left: 0, behavior: "auto" });
    momentumVelocity *= 0.88;
    momentumId = requestAnimationFrame(tick);
  };

  momentumId = requestAnimationFrame(tick);
}
