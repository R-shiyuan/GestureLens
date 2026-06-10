const DEFAULT_CONTROL_BOUNDS = {
  width: 480,
  height: 820
};

const MINI_CONTROL_BOUNDS = {
  width: 320,
  height: 270
};

let targetTabId = null;
let controlWindowId = null;
let controlWindowBounds = null;
let miniModeActive = false;
let movingControlWindow = false;
let controlRefocusTimers = [];
let controlRefocusPausedUntil = 0;

initializeTargetTracking();

chrome.action.onClicked.addListener(async (tab) => {
  if (isBindableTab(tab)) {
    await bindTarget(tab);
  } else if (isNavigableTab(tab)) {
    await rememberNavigationTarget(tab);
  } else {
    const fallbackTab = await getBestTargetTab();
    if (fallbackTab) {
      await bindTarget(fallbackTab);
    }
  }

  const controlWindow = await chrome.windows.create({
    url: chrome.runtime.getURL("src/control/control.html"),
    type: "popup",
    width: DEFAULT_CONTROL_BOUNDS.width,
    height: DEFAULT_CONTROL_BOUNDS.height,
    focused: true
  });

  controlWindowId = controlWindow.id ?? null;
  controlWindowBounds = {
    width: controlWindow.width ?? DEFAULT_CONTROL_BOUNDS.width,
    height: controlWindow.height ?? DEFAULT_CONTROL_BOUNDS.height,
    left: controlWindow.left ?? 80,
    top: controlWindow.top ?? 60
  };
});

chrome.windows.onRemoved.addListener((windowId) => {
  if (windowId === controlWindowId) {
    clearControlRefocusTimers();
    cleanupAllInjectedUi().catch((error) => {
      console.debug("UI cleanup skipped:", error);
    });
    controlWindowId = null;
    controlWindowBounds = null;
  }
});

chrome.windows.onBoundsChanged?.addListener((window) => {
  if (window.id !== controlWindowId) return;
  if (miniModeActive) return;
  if (movingControlWindow) return;

  controlWindowBounds = {
    width: window.width ?? controlWindowBounds?.width ?? DEFAULT_CONTROL_BOUNDS.width,
    height: window.height ?? controlWindowBounds?.height ?? DEFAULT_CONTROL_BOUNDS.height,
    left: window.left ?? controlWindowBounds?.left ?? 80,
    top: window.top ?? controlWindowBounds?.top ?? 60
  };
});

chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  try {
    const tab = await chrome.tabs.get(tabId);
    if (isBindableTab(tab)) {
      await bindTarget(tab);
      scheduleControlRefocus();
    } else if (isNavigableTab(tab)) {
      await rememberNavigationTarget(tab);
      scheduleControlRefocus();
    }
  } catch (error) {
    console.debug("Tab activation sync skipped:", error);
  }
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  const shouldTrackNavigation = tabId === targetTabId || isActiveNavigableTab(tab);
  if (!shouldTrackNavigation) return;

  if (changeInfo.status === "loading") {
    if (isNavigableTab(tab)) {
      rememberNavigationTarget(tab).catch((error) => {
        console.debug("Navigation target update skipped:", error);
      });
    }
    scheduleControlRefocus();
    return;
  }

  if (changeInfo.status === "complete") {
    if (isBindableTab(tab)) {
      targetTabId = tabId;
      ensureContentScriptInjected(tabId).catch((error) => {
        console.debug("Post-navigation injection skipped:", error);
      });
    }
    scheduleControlRefocus();
  }
});

chrome.windows.onFocusChanged.addListener(async (windowId) => {
  if (windowId === chrome.windows.WINDOW_ID_NONE) return;

  try {
    if (miniModeActive && controlWindowId && windowId !== controlWindowId) {
      await chrome.windows.update(controlWindowId, { focused: true });
      return;
    }

    const tabs = await chrome.tabs.query({ active: true, windowId });
    const navigableTab = tabs.find(isNavigableTab);
    if (controlWindowId && windowId !== controlWindowId && navigableTab) {
      await rememberNavigationTarget(navigableTab);
      scheduleControlRefocus();
    }

    const bindableTab = tabs.find(isBindableTab);
    if (bindableTab) {
      await bindTarget(bindableTab);
    }
  } catch (error) {
    console.debug("Window focus sync skipped:", error);
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === "GESTURE_EVENT") {
    sendGestureToTarget(message).then((success) => {
      sendResponse({ success });
    });
    return true;
  }

  if (message.type === "HIDE_TARGET_UI") {
    cleanupTargetUi().finally(() => {
      sendResponse({ success: true });
    });
    return true;
  }

  if (message.type === "SUPPRESS_TARGET_GESTURES") {
    suppressTargetGestures(message.durationMs)
      .then(() => sendResponse({ success: true }))
      .catch((error) => sendResponse({ success: false, error: String(error) }));
    return true;
  }

  if (message.type === "MOVE_CONTROL_WINDOW") {
    moveControlWindow(message.bounds)
      .then(() => sendResponse({ success: true }))
      .catch((error) => sendResponse({ success: false, error: String(error) }));
    return true;
  }

  if (message.type === "RESET_CONTROL_ZOOM") {
    resetControlZoom()
      .then(() => sendResponse({ success: true }))
      .catch((error) => sendResponse({ success: false, error: String(error) }));
    return true;
  }

  if (message.type === "REBIND_ACTIVE_TAB") {
    getBestTargetTab().then(async (tab) => {
      if (tab?.id) {
        await bindTarget(tab);
        sendResponse({ success: true, tabId: targetTabId });
      } else {
        sendResponse({ success: false });
      }
    });
    return true;
  }

  if (message.type === "NAV_BACK" || message.type === "NAV_FORWARD") {
    const isForward = message.type === "NAV_FORWARD";
    (async () => {
      try {
        const tab = await navigateTargetHistory(isForward);
        if (tab?.id) {
          sendResponse({ success: true });
        } else {
          sendResponse({ success: false, error: "no_target_tab" });
        }
      } catch (error) {
        // 历史栈到底
        console.debug(`${message.type} skipped:`, error);
        sendResponse({ success: false, error: String(error) });
      }
    })();
    return true;
  }

  if (message.type === "SCREENSHOT_FULL") {
    (async () => {
      try {
        if (!targetTabId) {
          const fallback = await getBestTargetTab();
          if (fallback?.id) targetTabId = fallback.id;
        }
        const tab = targetTabId ? await chrome.tabs.get(targetTabId) : null;
        const windowId = tab?.windowId;
        const dataUrl = await chrome.tabs.captureVisibleTab(windowId, { format: "png" });
        const ts = formatShotTimestamp(new Date());
        await chrome.downloads.download({
          url: dataUrl,
          filename: `gesturelens-${ts}.png`,
          saveAs: false
        });
        if (targetTabId) {
          try { await chrome.tabs.sendMessage(targetTabId, { type: "SCREENSHOT_FLASH" }); } catch (_) {}
        }
        sendResponse({ success: true });
      } catch (error) {
        console.debug("SCREENSHOT_FULL failed:", error);
        sendResponse({ success: false, error: String(error) });
      }
    })();
    return true;
  }

  if (message.type === "SCREENSHOT_RECT_START" || message.type === "SCREENSHOT_ELEMENT_START") {
    startTargetScreenshotMode(message.type)
      .then(() => sendResponse({ success: true }))
      .catch((error) => sendResponse({ success: false, error: String(error) }));
    return true;
  }

  if (message.type === "SCREENSHOT_CROP_SAVE") {
    saveCroppedScreenshot(message.rect, message.mode)
      .then(() => sendResponse({ success: true }))
      .catch((error) => sendResponse({ success: false, error: String(error) }));
    return true;
  }

  if (message.type === "VOICE_TEXT") {
    sendVoiceTextToTarget(message.text)
      .then((success) => sendResponse({ success }))
      .catch((error) => sendResponse({ success: false, error: String(error) }));
    return true;
  }

  if (message.type === "VOICE_EDIT") {
    sendVoiceEditToTarget(message.action)
      .then((success) => sendResponse({ success }))
      .catch((error) => sendResponse({ success: false, error: String(error) }));
    return true;
  }

  if (message.type === "SEARCH_WEB") {
    openSearchPage(message.query, message.provider)
      .then(() => sendResponse({ success: true }))
      .catch((error) => sendResponse({ success: false, error: String(error) }));
    return true;
  }

  if (message.type === "ENTER_MINI_MODE") {
    enterMiniMode()
      .then(() => sendResponse({ success: true }))
      .catch((error) => sendResponse({ success: false, error: String(error) }));
    return true;
  }

  if (message.type === "EXIT_MINI_MODE") {
    exitMiniMode()
      .then(() => sendResponse({ success: true }))
      .catch((error) => sendResponse({ success: false, error: String(error) }));
    return true;
  }
});

function formatShotTimestamp(d) {
  const pad = (n) => String(n).padStart(2, "0");
  return (
    d.getFullYear() +
    pad(d.getMonth() + 1) +
    pad(d.getDate()) +
    "-" +
    pad(d.getHours()) +
    pad(d.getMinutes()) +
    pad(d.getSeconds())
  );
}

async function startTargetScreenshotMode(type) {
  const tabId = await ensureTargetTabId();
  if (!tabId) throw new Error("no_target_tab");

  await chrome.tabs.sendMessage(tabId, {
    type: type === "SCREENSHOT_RECT_START" ? "START_RECT_SCREENSHOT" : "START_ELEMENT_SCREENSHOT"
  });
}

async function saveCroppedScreenshot(rect, mode = "crop") {
  const tabId = await ensureTargetTabId();
  if (!tabId) throw new Error("no_target_tab");

  const tab = await chrome.tabs.get(tabId);
  try {
    await chrome.tabs.sendMessage(tabId, {
      type: "SUPPRESS_GESTURE_EVENTS",
      durationMs: 700
    });
  } catch (_) {}
  try {
    await chrome.tabs.sendMessage(tabId, { type: "SCREENSHOT_HIDE_UI" });
  } catch (_) {}
  await forceHideCaptureUi(tabId);
  await waitForPaint();
  let dataUrl;
  try {
    dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" });
  } finally {
    await restoreCaptureUi(tabId);
  }
  const cropUrl = await cropScreenshotDataUrl(dataUrl, rect);
  const ts = formatShotTimestamp(new Date());
  const suffix = mode === "element" ? "element" : "selection";

  await chrome.downloads.download({
    url: cropUrl,
    filename: `gesturelens-${suffix}-${ts}.png`,
    saveAs: false
  });

  try {
    await chrome.tabs.sendMessage(tabId, { type: "SCREENSHOT_FLASH" });
  } catch (_) {}
}

function waitForPaint() {
  return new Promise((resolve) => setTimeout(resolve, 120));
}

async function forceHideCaptureUi(tabId) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        document.querySelectorAll(".gesture-click-ripple").forEach((element) => element.remove());

        for (const id of ["gesture-lens-cursor", "gesture-lens-magnifier", "gesture-shot-overlay"]) {
          const element = document.getElementById(id);
          if (element) {
            element.style.setProperty("display", "none", "important");
            element.style.setProperty("visibility", "hidden", "important");
            element.style.setProperty("opacity", "0", "important");
          }
        }

        let style = document.getElementById("gesture-lens-capture-hide-style");
        if (!style) {
          style = document.createElement("style");
          style.id = "gesture-lens-capture-hide-style";
          document.documentElement.appendChild(style);
        }

        style.textContent = `
          #gesture-lens-cursor,
          #gesture-lens-magnifier,
          #gesture-shot-overlay,
          .gesture-click-ripple {
            display: none !important;
            visibility: hidden !important;
            opacity: 0 !important;
          }
        `;
      }
    });
  } catch (_) {}
}

async function restoreCaptureUi(tabId) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        document.getElementById("gesture-lens-capture-hide-style")?.remove();
      }
    });
  } catch (_) {}
}

async function cropScreenshotDataUrl(dataUrl, rect = {}) {
  const response = await fetch(dataUrl);
  const blob = await response.blob();
  const bitmap = await createImageBitmap(blob);
  const viewportWidth = Math.max(1, rect.viewportWidth || bitmap.width);
  const viewportHeight = Math.max(1, rect.viewportHeight || bitmap.height);
  const scaleX = bitmap.width / viewportWidth;
  const scaleY = bitmap.height / viewportHeight;
  const sourceX = Math.max(0, Math.round((rect.left || 0) * scaleX));
  const sourceY = Math.max(0, Math.round((rect.top || 0) * scaleY));
  const sourceWidth = Math.max(1, Math.min(bitmap.width - sourceX, Math.round((rect.width || viewportWidth) * scaleX)));
  const sourceHeight = Math.max(1, Math.min(bitmap.height - sourceY, Math.round((rect.height || viewportHeight) * scaleY)));
  const canvas = new OffscreenCanvas(sourceWidth, sourceHeight);
  const ctx = canvas.getContext("2d");

  ctx.drawImage(bitmap, sourceX, sourceY, sourceWidth, sourceHeight, 0, 0, sourceWidth, sourceHeight);
  const cropBlob = await canvas.convertToBlob({ type: "image/png" });

  return await blobToDataUrl(cropBlob);
}

async function blobToDataUrl(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const chunkSize = 0x8000;
  let binary = "";

  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }

  return `data:${blob.type || "image/png"};base64,${btoa(binary)}`;
}

async function sendVoiceTextToTarget(text = "") {
  const tabId = await ensureTargetTabId();
  if (!tabId || !text.trim()) return false;

  try {
    const response = await chrome.tabs.sendMessage(tabId, {
      type: "VOICE_TEXT_INSERT",
      text
    });
    return Boolean(response?.success);
  } catch (error) {
    console.debug("Voice text insert ignored:", error);
    return false;
  }
}

async function sendVoiceEditToTarget(action = "") {
  const tabId = await ensureTargetTabId();
  if (!tabId || !action) return false;

  try {
    const response = await chrome.tabs.sendMessage(tabId, {
      type: "VOICE_EDIT",
      action
    });
    return Boolean(response?.success);
  } catch (error) {
    console.debug("Voice edit skipped:", error);
    return false;
  }
}

async function ensureTargetTabId() {
  const current = targetTabId ? await safeGetTab(targetTabId) : null;

  if (!isBindableTab(current)) {
    const fallback = await getBestTargetTab();
    if (fallback?.id) await bindTarget(fallback);
  }

  if (targetTabId) {
    await ensureContentScriptInjected(targetTabId);
  }

  return targetTabId;
}

async function bindTarget(tab) {
  const previousTargetTabId = targetTabId;
  targetTabId = tab.id ?? null;

  if (previousTargetTabId && previousTargetTabId !== targetTabId) {
    await cleanupUiInTab(previousTargetTabId);
  }

  if (targetTabId) {
    await ensureContentScriptInjected(targetTabId);
  }
}

async function rememberNavigationTarget(tab) {
  if (!isNavigableTab(tab)) return;

  const previousTargetTabId = targetTabId;
  targetTabId = tab.id ?? null;

  if (previousTargetTabId && previousTargetTabId !== targetTabId) {
    await cleanupUiInTab(previousTargetTabId);
  }
}

function isBindableTab(tab) {
  const url = tab?.url || "";
  return Boolean(
    tab?.id &&
    tab.windowId !== undefined &&
    typeof tab.url === "string" &&
    isSupportedTargetUrl(url)
  );
}

function isSupportedTargetUrl(url) {
  return /^(https?:|file:)/.test(url);
}

function isNavigableTab(tab) {
  const url = tab?.url || "";
  return Boolean(
    tab?.id &&
    tab.windowId !== undefined &&
    typeof tab.url === "string" &&
    !url.startsWith("chrome-extension://")
  );
}

function isActiveNavigableTab(tab) {
  return Boolean(tab?.active && isNavigableTab(tab));
}

async function initializeTargetTracking() {
  const tab = await getBestTargetTab();
  if (tab) {
    await bindTarget(tab);
  }
}

async function getBestTargetTab() {
  const windows = await chrome.windows.getAll({ populate: true });
  const normalWindows = windows.filter((win) => win.type === "normal");

  for (const win of normalWindows) {
    const activeTab = win.tabs?.find((tab) => tab.active && isBindableTab(tab));
    if (activeTab) return activeTab;
  }

  for (const win of normalWindows) {
    const candidate = win.tabs?.find(isBindableTab);
    if (candidate) return candidate;
  }

  return null;
}

async function getBestNavigationTab() {
  const windows = await chrome.windows.getAll({ populate: true });
  const normalWindows = windows.filter((win) => win.type === "normal");

  for (const win of normalWindows) {
    const activeTab = win.tabs?.find((tab) => tab.active && isNavigableTab(tab));
    if (activeTab) return activeTab;
  }

  return null;
}

async function getTargetOrFallbackTab() {
  const current = targetTabId ? await safeGetTab(targetTabId) : null;
  if (isNavigableTab(current)) return current;

  const fallback = await getBestTargetTab();
  if (fallback?.id) {
    await bindTarget(fallback);
    return fallback;
  }

  targetTabId = null;
  return null;
}

async function navigateTargetHistory(isForward) {
  const tab = await getTargetOrFallbackTab() || await getBestNavigationTab();
  if (!tab?.id) return null;

  pauseControlRefocus(1200);

  try {
    await chrome.tabs.update(tab.id, { active: true });
  } catch (error) {
    console.debug("History target tab activation skipped:", error);
  }

  try {
    await chrome.windows.update(tab.windowId, { focused: true });
  } catch (error) {
    console.debug("History target window focus skipped:", error);
  }

  await wait(90);

  try {
    if (isForward) {
      await chrome.tabs.goForward(tab.id);
    } else {
      await chrome.tabs.goBack(tab.id);
    }
  } catch (error) {
    const fallbackSucceeded = await runPageHistoryFallback(tab.id, isForward);
    if (!fallbackSucceeded) throw error;
  } finally {
    targetTabId = tab.id;
    scheduleTargetUiRestore(tab.id);
    controlRefocusPausedUntil = 0;
    scheduleControlRefocus([180, 420, 900, 1600], { force: true });
  }

  return tab;
}

async function runPageHistoryFallback(tabId, isForward) {
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: (forward) => {
        if (forward) {
          history.forward();
        } else {
          history.back();
        }
        return true;
      },
      args: [isForward]
    });

    return Boolean(results?.[0]?.result);
  } catch (error) {
    console.debug("Page history fallback skipped:", error);
    return false;
  }
}

async function openSearchPage(query, provider = "bing") {
  const trimmed = String(query || "").trim();
  if (!trimmed) throw new Error("empty_query");

  const engine = provider === "google" ? "google" : "bing";
  const searchUrl = engine === "google"
    ? `https://www.google.com/search?q=${encodeURIComponent(trimmed)}`
    : `https://www.bing.com/search?q=${encodeURIComponent(trimmed)}`;
  let tab = targetTabId ? await safeGetTab(targetTabId) : null;

  if (!isNavigableTab(tab)) {
    tab = await getBestNavigationTab();
  }

  if (!isNavigableTab(tab)) {
    tab = await getBestTargetTab();
  }

  if (tab?.id) {
    await chrome.tabs.update(tab.id, { url: searchUrl, active: true });
    targetTabId = tab.id;
  } else {
    const created = await chrome.tabs.create({ url: searchUrl, active: true });
    if (created?.id) targetTabId = created.id;
  }

  scheduleControlRefocus();
}

async function safeGetTab(tabId) {
  try {
    return await chrome.tabs.get(tabId);
  } catch (_) {
    return null;
  }
}

function pauseControlRefocus(durationMs = 900) {
  controlRefocusPausedUntil = Date.now() + durationMs;
  clearControlRefocusTimers();
}

function scheduleControlRefocus(delays = [60, 160, 320, 650, 1100, 1800, 2800, 4200], options = {}) {
  if (!controlWindowId) return;
  if (!options.force && Date.now() < controlRefocusPausedUntil) return;
  clearControlRefocusTimers();

  controlRefocusTimers = delays.map((delay) =>
    setTimeout(() => {
      bringControlWindowToFront().catch((error) => {
        console.debug("Control refocus skipped:", error);
      });
    }, delay)
  );
}

function clearControlRefocusTimers() {
  for (const timer of controlRefocusTimers) {
    clearTimeout(timer);
  }
  controlRefocusTimers = [];
}

async function bringControlWindowToFront() {
  if (!controlWindowId) return;
  if (Date.now() < controlRefocusPausedUntil) return;

  await chrome.windows.update(controlWindowId, {
    focused: true
  });
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function sendGestureToTarget(message) {
  if (!targetTabId) return false;

  try {
    await chrome.tabs.sendMessage(targetTabId, message);
    return true;
  } catch (error) {
    const fallbackTab = await getBestTargetTab();

    if (fallbackTab?.id && fallbackTab.id !== targetTabId) {
      await bindTarget(fallbackTab);
    } else {
      await ensureContentScriptInjected(targetTabId);
    }

    try {
      await chrome.tabs.sendMessage(targetTabId, message);
      return true;
    } catch (retryError) {
      console.debug("Gesture event ignored:", retryError);
      return false;
    }
  }
}

function scheduleTargetUiRestore(tabId) {
  for (const delay of [120, 450, 1000]) {
    setTimeout(() => {
      ensureContentScriptInjected(tabId).catch((error) => {
        console.debug("Scheduled target restore skipped:", error);
      });
    }, delay);
  }
}

async function ensureContentScriptInjected(tabId) {
  const contentScript = chrome.runtime.getManifest().content_scripts?.[0];
  if (!contentScript || !tabId) return;

  if (contentScript.css?.length) {
    try {
      await chrome.scripting.insertCSS({
        target: { tabId },
        files: contentScript.css
      });
    } catch (error) {
      console.debug("CSS injection skipped:", error);
    }
  }

  if (contentScript.js?.length) {
    try {
      await chrome.scripting.executeScript({
        target: { tabId },
        files: contentScript.js
      });
    } catch (error) {
      console.debug("Script injection skipped:", error);
    }
  }
}

async function enterMiniMode() {
  if (!controlWindowId) return;

  const controlWindow = await chrome.windows.get(controlWindowId);
  controlWindowBounds = {
    width: controlWindow.width ?? DEFAULT_CONTROL_BOUNDS.width,
    height: controlWindow.height ?? DEFAULT_CONTROL_BOUNDS.height,
    left: controlWindow.left ?? 80,
    top: controlWindow.top ?? 60
  };

  const left = Math.max(0, (controlWindow.left ?? 0) + (controlWindow.width ?? 0) - MINI_CONTROL_BOUNDS.width);
  const top = Math.max(0, (controlWindow.top ?? 0) + (controlWindow.height ?? 0) - MINI_CONTROL_BOUNDS.height);

  miniModeActive = true;

  await chrome.windows.update(controlWindowId, {
    left,
    top,
    width: MINI_CONTROL_BOUNDS.width,
    height: MINI_CONTROL_BOUNDS.height,
    focused: true
  });

}

async function exitMiniMode() {
  if (!controlWindowId || !controlWindowBounds) return;

  const restoreBounds = normalizeControlBounds(controlWindowBounds);

  await chrome.windows.update(controlWindowId, {
    left: restoreBounds.left,
    top: restoreBounds.top,
    width: restoreBounds.width,
    height: restoreBounds.height,
    focused: true
  });

  controlWindowBounds = restoreBounds;
  miniModeActive = false;
}

async function moveControlWindow(bounds = {}) {
  if (!controlWindowId) return;

  const baseBounds = normalizeControlBounds(controlWindowBounds);
  const updateInfo = {};

  if (Number.isFinite(bounds.left)) updateInfo.left = Math.round(bounds.left);
  if (Number.isFinite(bounds.top)) updateInfo.top = Math.round(bounds.top);

  if (!Object.keys(updateInfo).length) return;

  movingControlWindow = true;
  try {
    await chrome.windows.update(controlWindowId, {
      ...updateInfo,
      width: baseBounds.width,
      height: baseBounds.height
    });
  } finally {
    movingControlWindow = false;
  }

  controlWindowBounds = {
    ...baseBounds,
    left: updateInfo.left ?? baseBounds.left,
    top: updateInfo.top ?? baseBounds.top
  };
}

async function resetControlZoom() {
  if (!controlWindowId) return;

  const tabs = await chrome.tabs.query({ windowId: controlWindowId });
  const controlTab = tabs[0];
  if (!controlTab?.id) return;

  await chrome.tabs.setZoom(controlTab.id, 1);
}

function normalizeControlBounds(bounds = {}) {
  const width = Math.max(bounds.width ?? DEFAULT_CONTROL_BOUNDS.width, DEFAULT_CONTROL_BOUNDS.width);
  const height = Math.max(bounds.height ?? DEFAULT_CONTROL_BOUNDS.height, DEFAULT_CONTROL_BOUNDS.height);

  return {
    width,
    height,
    left: bounds.left ?? 80,
    top: bounds.top ?? 60
  };
}

async function cleanupTargetUi() {
  if (!targetTabId) return;

  await cleanupUiInTab(targetTabId);
}

async function suppressTargetGestures(durationMs = 900) {
  if (!targetTabId) return;

  try {
    await chrome.tabs.sendMessage(targetTabId, {
      type: "SUPPRESS_GESTURE_EVENTS",
      durationMs
    });
  } catch (error) {
    console.debug("Target gesture suppression ignored:", error);
  }
}

async function cleanupUiInTab(tabId) {
  try {
    await chrome.tabs.sendMessage(tabId, { type: "CLEANUP_UI" });
  } catch (error) {
    console.debug("Target UI cleanup message ignored:", error);
  }
}

async function cleanupAllInjectedUi() {
  const tabs = await chrome.tabs.query({});

  await Promise.all(
    tabs
      .filter((tab) => isBindableTab(tab))
      .map((tab) => cleanupUiInTab(tab.id))
  );
}
