import "./content.css";

import {
  createCursor,
  updateCursor,
  hideCursor,
  setCursorHot,
  destroyCursor
} from "./cursor.js";
import {
  createLens,
  refreshLensSnapshot,
  updateLensPosition,
  hideLens,
  destroyLens
} from "./lens.js";
import { performClick } from "./clicker.js";
import { configureScroller, performScroll, startMomentum, stopMomentum } from "./scroller.js";

let screenshotMode = null;
let selectionOverlay = null;
let selectionBox = null;
let selectionAnchor = null;
let selectionLastPoint = null;
let selectionAnchorTime = 0;
let highlightedElement = null;
let lastEditableElement = null;

if (window.__gestureLensContentLoaded) {
  console.debug("GestureLens content script already loaded.");
} else {
  window.__gestureLensContentLoaded = true;

  createCursor();
  createLens();
  syncScrollerSettings();

  let suppressGesturesUntil = 0;

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === "local" && changes.settings?.newValue) {
      applyScrollerSettings(changes.settings.newValue);
    }
  });

  const cleanupOverlays = () => {
    hideCursor();
    hideLens();
    if (screenshotMode) return;
    cleanupScreenshotMode();
  };

  const destroyOverlays = () => {
    cleanupOverlays();
    destroyCursor();
    destroyLens();
    window.__gestureLensContentLoaded = false;
  };

  const flashScreen = () => {
    const flash = document.createElement("div");
    flash.className = "gesture-screenshot-flash";
    document.documentElement.appendChild(flash);
    setTimeout(() => flash.remove(), 350);
  };

  const handleGestureMessage = (message, _sender, sendResponse) => {
    if (message.type === "CLEANUP_UI") {
      if (screenshotMode) {
        hideLens();
        return;
      }

      cleanupOverlays();
      return;
    }

    if (message.type === "START_RECT_SCREENSHOT") {
      startScreenshotMode("rect");
      sendResponse?.({ success: true });
      return true;
    }

    if (message.type === "START_ELEMENT_SCREENSHOT") {
      startScreenshotMode("element");
      sendResponse?.({ success: true });
      return true;
    }

    if (message.type === "VOICE_TEXT_INSERT") {
      sendResponse?.({ success: insertVoiceText(message.text || "") });
      return true;
    }

    if (message.type === "VOICE_EDIT") {
      sendResponse?.({ success: performVoiceEdit(message.action || "") });
      return true;
    }

    if (message.type === "SCREENSHOT_FLASH") {
      flashScreen();
      return;
    }

    if (message.type === "SCREENSHOT_HIDE_UI") {
      hideScreenshotCaptureUi();
      return;
    }

    if (message.type === "SUPPRESS_GESTURE_EVENTS") {
      const durationMs = Number.isFinite(message.durationMs) ? message.durationMs : 900;
      suppressGesturesUntil = Math.max(suppressGesturesUntil, performance.now() + durationMs);
      if (screenshotMode) {
        hideLens();
      } else {
        cleanupOverlays();
      }
      return;
    }

    if (message.type !== "GESTURE_EVENT") return;

    const event = normalizeGestureEvent(message.payload);

    if (screenshotMode && handleScreenshotGesture(event)) {
      return;
    }

    if (performance.now() < suppressGesturesUntil) {
      if (["LENS_START", "LENS_MOVE", "LENS_HIDE", "PINCH_CANDIDATE", "CLICK"].includes(event.gesture)) {
        cleanupOverlays();
        return;
      }
    }

    switch (event.gesture) {
      case "CURSOR_MOVE":
        setCursorHot(false);
        updateCursor(event.x, event.y);
        break;

      case "PINCH_CANDIDATE":
        setCursorHot(true);
        updateCursor(event.x, event.y);
        break;

      case "LENS_START":
        setCursorHot(true);
        updateCursor(event.x, event.y);
        refreshLensSnapshot();
        updateLensPosition(event.x, event.y);
        break;

      case "LENS_MOVE":
        setCursorHot(true);
        updateCursor(event.x, event.y);
        updateLensPosition(event.x, event.y);
        break;

      case "LENS_HIDE":
        setCursorHot(false);
        hideLens();
        break;

      case "CLICK":
        setCursorHot(true);
        updateCursor(event.x, event.y);
        performClick(event.x, event.y);
        break;

      case "SCROLL":
        setCursorHot(false);
        performScroll(event.deltaY);
        break;

      case "SCROLL_END":
        setCursorHot(false);
        startMomentum(event.velocity);
        break;

      case "NO_HAND":
        setCursorHot(false);
        hideCursor();
        hideLens();
        break;

      default:
        break;
    }
  };

  chrome.runtime.onMessage.addListener(handleGestureMessage);

  document.addEventListener("focusin", (event) => {
    if (isEditableElement(event.target)) {
      lastEditableElement = event.target;
    }
  });

  window.addEventListener("pagehide", destroyOverlays, { once: true });
  window.addEventListener("beforeunload", destroyOverlays, { once: true });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      cleanupOverlays();
    }
  });
}

function startScreenshotMode(mode) {
  screenshotMode = mode;
  selectionAnchor = null;
  selectionLastPoint = null;
  selectionAnchorTime = 0;
  highlightedElement = null;
  hideLens();
  createSelectionOverlay();
  selectionOverlay.dataset.mode = mode;
  selectionOverlay.dataset.phase = "anchor";
  selectionOverlay.dataset.active = "true";
  selectionBox.hidden = mode !== "rect";
}

function createSelectionOverlay() {
  if (selectionOverlay) return;

  selectionOverlay = document.createElement("div");
  selectionOverlay.id = "gesture-shot-overlay";
  selectionBox = document.createElement("div");
  selectionBox.id = "gesture-shot-box";
  selectionOverlay.appendChild(selectionBox);
  document.documentElement.appendChild(selectionOverlay);
}

function cleanupScreenshotMode() {
  screenshotMode = null;
  selectionAnchor = null;
  selectionLastPoint = null;
  selectionAnchorTime = 0;
  highlightedElement = null;
  selectionOverlay?.remove();
  selectionOverlay = null;
  selectionBox = null;
}

function hideScreenshotCaptureUi() {
  hideCursor();
  hideLens();
  document.querySelectorAll(".gesture-click-ripple").forEach((element) => element.remove());
  cleanupScreenshotMode();
}

function handleScreenshotGesture(event) {
  if (!event) return false;

  if (event.gesture === "NO_HAND") {
    setCursorHot(false);
    hideCursor();
    return true;
  }

  updateCursor(event.x, event.y);

  if (screenshotMode === "rect") {
    handleRectScreenshotGesture(event);
    return true;
  }

  if (screenshotMode === "element") {
    handleElementScreenshotGesture(event);
    return true;
  }

  return false;
}

function handleRectScreenshotGesture(event) {
  const point = event.gesture === "PINCH_CANDIDATE" ? getEventLivePoint(event) : getEventPoint(event);

  if (selectionAnchor && event.gesture !== "NO_HAND") {
    selectionLastPoint = point;
    updateSelectionBox(normalizeRect(selectionAnchor, selectionLastPoint));
  }

  if (event.gesture === "PINCH_CANDIDATE") {
    setCursorHot(true);
    return;
  }

  if (event.gesture === "CLICK" && !selectionAnchor) {
    selectionAnchor = getEventPoint(event);
    selectionLastPoint = selectionAnchor;
    selectionAnchorTime = performance.now();
    if (selectionOverlay) selectionOverlay.dataset.phase = "resize";
    updateSelectionBox({
      left: selectionAnchor.x,
      top: selectionAnchor.y,
      width: 1,
      height: 1
    });
    return;
  }

  if (event.gesture === "CLICK" && selectionAnchor && selectionLastPoint) {
    const rect = normalizeRect(selectionAnchor, selectionLastPoint);
    const hasSettled = performance.now() - selectionAnchorTime >= 350;

    if (hasSettled && rect.width >= 16 && rect.height >= 16) {
      saveSelectionRect(rect, "selection");
    }
    return;
  }

  if (event.gesture !== "PINCH_CANDIDATE") {
    setCursorHot(false);
  }
}

function handleElementScreenshotGesture(event) {
  const point = getEventPoint(event);
  const element = findScreenshotElement(point.x, point.y);
  highlightedElement = element;
  updateElementHighlight(element);
  setCursorHot(event.gesture === "PINCH_CANDIDATE" || event.gesture === "CLICK");

  if (event.gesture === "CLICK" && element) {
    const rect = element.getBoundingClientRect();
    saveSelectionRect(
      {
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height
      },
      "element"
    );
  }
}

function updateSelectionBox(rect) {
  if (!selectionBox) return;

  selectionBox.hidden = false;
  selectionBox.style.left = `${rect.left}px`;
  selectionBox.style.top = `${rect.top}px`;
  selectionBox.style.width = `${rect.width}px`;
  selectionBox.style.height = `${rect.height}px`;
}

function updateElementHighlight(element) {
  if (!selectionBox) return;

  if (!element) {
    selectionBox.hidden = true;
    return;
  }

  const rect = element.getBoundingClientRect();
  selectionBox.hidden = false;
  selectionBox.style.left = `${rect.left}px`;
  selectionBox.style.top = `${rect.top}px`;
  selectionBox.style.width = `${rect.width}px`;
  selectionBox.style.height = `${rect.height}px`;
}

async function saveSelectionRect(rect, mode) {
  const payload = {
    left: Math.max(0, rect.left),
    top: Math.max(0, rect.top),
    width: Math.max(1, Math.min(window.innerWidth - rect.left, rect.width)),
    height: Math.max(1, Math.min(window.innerHeight - rect.top, rect.height)),
    viewportWidth: window.innerWidth,
    viewportHeight: window.innerHeight
  };

  hideScreenshotCaptureUi();
  await waitForOverlayPaint();
  chrome.runtime.sendMessage({
    type: "SCREENSHOT_CROP_SAVE",
    mode,
    rect: payload
  });
}

function waitForOverlayPaint() {
  return new Promise((resolve) => {
    requestAnimationFrame(() => {
      requestAnimationFrame(resolve);
    });
  });
}

function normalizeRect(a, b) {
  const left = Math.max(0, Math.min(a.x, b.x));
  const top = Math.max(0, Math.min(a.y, b.y));
  const right = Math.min(window.innerWidth, Math.max(a.x, b.x));
  const bottom = Math.min(window.innerHeight, Math.max(a.y, b.y));

  return {
    left,
    top,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top)
  };
}

function getEventPoint(event) {
  return {
    x: event.clientX ?? event.x * window.innerWidth,
    y: event.clientY ?? event.y * window.innerHeight
  };
}

function getEventLivePoint(event) {
  const fallback = getEventPoint(event);

  return {
    x: event.liveClientX ?? (typeof event.liveX === "number" ? event.liveX * window.innerWidth : fallback.x),
    y: event.liveClientY ?? (typeof event.liveY === "number" ? event.liveY * window.innerHeight : fallback.y)
  };
}

function findScreenshotElement(x, y) {
  const element = document.elementFromPoint(x, y);
  if (!element) return null;

  return pickBestScreenshotElement(element, x, y);
}

function pickBestScreenshotElement(startElement, x, y) {
  let best = null;
  let bestScore = -Infinity;

  for (let element = startElement; element; element = element.parentElement) {
    if (element === document.documentElement || element === document.body) break;
    if (!isScreenshotElementCandidate(element, x, y)) continue;

    const score = scoreScreenshotElement(element);
    if (score > bestScore) {
      best = element;
      bestScore = score;
    }
  }

  return best;
}

function isScreenshotElementCandidate(element, x, y) {
  if (!(element instanceof Element)) return false;
  if (element.id?.startsWith("gesture-") || element.classList?.contains("gesture-click-ripple")) return false;

  const rect = element.getBoundingClientRect();
  if (rect.width < 8 || rect.height < 8) return false;
  if (rect.right <= 0 || rect.bottom <= 0 || rect.left >= window.innerWidth || rect.top >= window.innerHeight) return false;
  if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) return false;

  const style = window.getComputedStyle(element);
  if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return false;

  return true;
}

function scoreScreenshotElement(element) {
  const tag = element.tagName.toLowerCase();
  const rect = element.getBoundingClientRect();
  const viewportArea = Math.max(1, window.innerWidth * window.innerHeight);
  const areaRatio = (rect.width * rect.height) / viewportArea;
  let score = 0;

  if (["img", "video", "canvas", "picture"].includes(tag)) score += 130;
  else if (["button", "input", "textarea", "select", "summary", "label"].includes(tag)) score += 115;
  else if (tag === "a" || isInteractiveRole(element)) score += 110;
  else if (["h1", "h2", "h3", "h4", "h5", "h6", "p", "li"].includes(tag)) score += 80;
  else if (["svg", "span", "strong", "em"].includes(tag)) score += 55;
  else if (["article", "section", "main", "aside", "header", "footer", "nav"].includes(tag)) score += 45;
  else if (tag === "div") score += 35;

  if (element.matches?.("[contenteditable='true'], [role='textbox']")) score += 85;
  if (element.children.length === 1 && element.querySelector?.("img, video, canvas, picture")) score += 35;
  if (areaRatio > 0.65) score -= 120;
  else if (areaRatio > 0.35) score -= 70;
  else if (areaRatio > 0.18) score -= 30;
  if (rect.width < 18 || rect.height < 18) score -= 30;
  if (rect.width > window.innerWidth * 0.95 || rect.height > window.innerHeight * 0.95) score -= 80;

  return score;
}

function isInteractiveRole(element) {
  return ["button", "link", "menuitem", "option", "tab", "checkbox", "radio"].includes(
    element.getAttribute("role")
  );
}

function insertVoiceText(text) {
  const target = isEditableElement(document.activeElement)
    ? document.activeElement
    : lastEditableElement;
  if (!target || !text.trim()) return false;

  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
    target.focus({ preventScroll: true });
    const start = target.selectionStart ?? target.value.length;
    const end = target.selectionEnd ?? target.value.length;
    target.setRangeText(text, start, end, "end");
    target.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
    return true;
  }

  if (target.isContentEditable) {
    target.focus();
    document.execCommand("insertText", false, text);
    target.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
    return true;
  }

  return false;
}

function performVoiceEdit(action) {
  const target = isEditableElement(document.activeElement)
    ? document.activeElement
    : lastEditableElement;
  if (!target) return false;

  if (action === "backspace") {
    return deleteBeforeCaret(target);
  }

  if (action === "enter") {
    return pressEnter(target);
  }

  return false;
}

function deleteBeforeCaret(target) {
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
    target.focus({ preventScroll: true });
    const start = target.selectionStart ?? target.value.length;
    const end = target.selectionEnd ?? target.value.length;
    if (start === 0 && end === 0) return true;

    const deleteStart = start === end ? Math.max(0, start - 1) : start;
    target.setRangeText("", deleteStart, end, "end");
    target.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" }));
    return true;
  }

  if (target.isContentEditable) {
    target.focus();
    document.execCommand("delete", false);
    target.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" }));
    return true;
  }

  return false;
}

function pressEnter(target) {
  if (target instanceof HTMLTextAreaElement) {
    target.focus({ preventScroll: true });
    dispatchEnterKey(target);
    return true;
  }

  if (target.isContentEditable) {
    target.focus();
    dispatchEnterKey(target);
    return true;
  }

  if (target instanceof HTMLInputElement) {
    target.focus({ preventScroll: true });
    dispatchEnterKey(target);
    const form = target.form || target.closest?.("form");
    if (form?.requestSubmit) {
      form.requestSubmit();
    } else if (form) {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    }
    return true;
  }

  return false;
}

function dispatchEnterKey(target) {
  const options = { bubbles: true, cancelable: true, key: "Enter", code: "Enter", keyCode: 13, which: 13 };
  target.dispatchEvent(new KeyboardEvent("keydown", options));
  target.dispatchEvent(new KeyboardEvent("keypress", options));
  target.dispatchEvent(new KeyboardEvent("keyup", options));
}

function isEditableElement(element) {
  return (
    element instanceof HTMLInputElement ||
    element instanceof HTMLTextAreaElement ||
    Boolean(element?.isContentEditable)
  );
}

function normalizeGestureEvent(event) {
  if (!event || event.coordinateSpace !== "screen") return event;
  if (typeof event.screenX !== "number" || typeof event.screenY !== "number") {
    return event;
  }

  const point = screenToViewportPoint(event.screenX, event.screenY);
  const livePoint =
    typeof event.liveScreenX === "number" && typeof event.liveScreenY === "number"
      ? screenToViewportPoint(event.liveScreenX, event.liveScreenY)
      : point;

  return {
    ...event,
    x: point.x / window.innerWidth,
    y: point.y / window.innerHeight,
    liveX: livePoint.x / window.innerWidth,
    liveY: livePoint.y / window.innerHeight,
    clientX: point.x,
    clientY: point.y,
    liveClientX: livePoint.x,
    liveClientY: livePoint.y,
    coordinateSpace: "viewport"
  };
}

function screenToViewportPoint(screenX, screenY) {
  const borderX = Math.max(0, (window.outerWidth - window.innerWidth) / 2);
  const topChrome = Math.max(0, window.outerHeight - window.innerHeight - borderX);

  return {
    x: Math.max(0, Math.min(window.innerWidth, screenX - window.screenX - borderX)),
    y: Math.max(0, Math.min(window.innerHeight, screenY - window.screenY - topChrome))
  };
}

function syncScrollerSettings() {
  chrome.storage.local.get("settings", ({ settings }) => {
    applyScrollerSettings(settings || {});
  });
}

function applyScrollerSettings(settings) {
  configureScroller({
    decayConstant: settings.scrollMomentumDecay,
    maxPerFrame: settings.scrollMaxPerFrame
  });
}
