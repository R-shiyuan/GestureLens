import { startCamera, stopCamera } from "./camera.js";
import { HandTracker } from "./handTracker.js";
import { GestureClassifier } from "./gestureClassifier.js";
import { drawHandLandmarks } from "./drawLandmarks.js";
import { DEFAULT_SETTINGS } from "../shared/defaultSettings.js";

const video = document.getElementById("sourceVideo");
const canvas = document.getElementById("previewCanvas");
const cameraFrame = document.querySelector(".camera-frame");
const previewPlaceholder = document.getElementById("previewPlaceholder");
const miniModeHint = document.getElementById("miniModeHint");
const ctx = canvas.getContext("2d");

const startBtn = document.getElementById("startBtn");
const stopBtn = document.getElementById("stopBtn");
const navBackBtn = document.getElementById("navBackBtn");
const navForwardBtn = document.getElementById("navForwardBtn");
const shotRectBtn = document.getElementById("shotRectBtn");
const shotElementBtn = document.getElementById("shotElementBtn");
const voiceBtn = document.getElementById("voiceBtn");
const rebindBtn = document.getElementById("rebindBtn");
const homeBtn = document.getElementById("homeBtn");
const settingsBtn = document.getElementById("settingsBtn");
const miniModeBtn = document.getElementById("miniModeBtn");

const statusText = document.getElementById("statusText");
const gestureText = document.getElementById("gestureText");
const fpsText = document.getElementById("fpsText");
const pinchText = document.getElementById("pinchText");
const coordText = document.getElementById("coordText");
const voiceText = document.getElementById("voiceText");

let stream = null;
let running = false;
let starting = false;
let startingSessionId = 0;
let trackingSessionId = 0;
let miniMode = false;
let frameCount = 0;
let lastFrameTime = performance.now();
let controlCursorEl = null;
let lastPointerRoute = "target";
let panelDrag = null;
let lastZoomResetTime = 0;
let controlClickRequiresRelease = false;
let recognition = null;
let voiceListening = false;
let targetToolModeUntil = 0;
let lastControlClickTime = 0;

const tracker = new HandTracker();
const classifier = new GestureClassifier(DEFAULT_SETTINGS);

const gestureLabelMap = {
  NO_HAND: "无手部",
  CURSOR_MOVE: "光标移动",
  PINCH_CANDIDATE: "捏合就绪",
  LENS_START: "放大镜启动",
  LENS_MOVE: "放大镜移动",
  LENS_HIDE: "放大镜隐藏",
  CLICK: "点击",
  SCROLL: "滚动",
  SCROLL_READY: "滚动就绪",
  NAV_BACK: "返回上一页",
  NAV_FORWARD: "前进下一页",
  SCREENSHOT_FULL: "截屏中…"
};

chrome.storage.local.get("settings", ({ settings }) => {
  classifier.updateSettings({ ...DEFAULT_SETTINGS, ...settings });
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "local" && changes.settings?.newValue) {
    classifier.updateSettings(changes.settings.newValue);
  }
});

startBtn.addEventListener("click", () => {
  resetControlInteractionState();
  startTracking().catch((error) => {
    console.error(error);
  });
});

installControlZoomGuards();

stopBtn.addEventListener("click", () => {
  stopTracking();
});

navBackBtn?.addEventListener("click", () => {
  triggerHistoryNavigation("NAV_BACK");
});

navForwardBtn?.addEventListener("click", () => {
  triggerHistoryNavigation("NAV_FORWARD");
});

shotRectBtn?.addEventListener("click", () => {
  startScreenshotMode("SCREENSHOT_RECT_START");
});

shotElementBtn?.addEventListener("click", () => {
  startScreenshotMode("SCREENSHOT_ELEMENT_START");
});

voiceBtn?.addEventListener("click", () => {
  toggleVoiceInput();
});

miniModeBtn.addEventListener("click", () => {
  const task = miniMode ? exitMiniMode() : enterMiniMode();
  task.catch((error) => {
    console.error(error);
  });
});

cameraFrame.addEventListener("click", () => {
  if (!miniMode) return;

  exitMiniMode().catch((error) => {
    console.error(error);
  });
});

rebindBtn.addEventListener("click", () => {
  chrome.runtime.sendMessage({ type: "REBIND_ACTIVE_TAB" }, (response) => {
    statusText.textContent = response?.success
      ? `Rebound to Tab ${response.tabId}`
      : "Rebind failed";
  });
});

homeBtn.addEventListener("click", () => {
  location.href = "../pages/home.html";
});

settingsBtn.addEventListener("click", () => {
  location.href = "../pages/settings.html";
});

startTracking().catch((error) => {
  console.error(error);
});

async function startTracking() {
  if (running || starting) return;

  const sessionId = ++trackingSessionId;
  starting = true;
  startingSessionId = sessionId;
  statusText.textContent = "正在初始化追踪器";

  try {
    classifier.resetGestureState();
    resetTrackerFrameCache();
    await tracker.init();
    if (sessionId !== trackingSessionId) return;

    statusText.textContent = "请求摄像头权限";
    const nextStream = await startCamera(video);
    if (sessionId !== trackingSessionId) {
      stopCamera(nextStream, video);
      return;
    }

    stream = nextStream;
    await waitForVideoReady(video);
    if (sessionId !== trackingSessionId) {
      stopCamera(stream, video);
      if (stream === nextStream) stream = null;
      return;
    }

    running = true;
    cameraFrame.classList.add("has-feed");
    previewPlaceholder.hidden = true;
    statusText.textContent = "追踪中";
    gestureText.textContent = "无手部";
    syncCanvasSize();
    loop(sessionId);
  } catch (error) {
    if (sessionId !== trackingSessionId) return;

    statusText.textContent = "摄像头启动失败";
    statusText.textContent = formatCameraError(error);
    stopCamera(stream, video);
    stream = null;
    running = false;
    throw error;
  } finally {
    if (startingSessionId === sessionId) {
      starting = false;
      startingSessionId = 0;
    }
  }
}

function stopTracking() {
  trackingSessionId += 1;
  running = false;
  starting = false;
  startingSessionId = 0;
  resetControlInteractionState();
  classifier.resetGestureState();
  classifier.lastClickTime = 0;
  resetTrackerFrameCache();
  stopCamera(stream, video);
  stream = null;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  statusText.textContent = "已停止";
  gestureText.textContent = "无手部";
  fpsText.textContent = "0";
  pinchText.textContent = "-";
  coordText.textContent = "-";
  voiceText.textContent = "未启动";
  previewPlaceholder.hidden = false;
  cameraFrame.classList.remove("has-feed");
  hideControlCursor();
  guardTargetUi();
}

function resetControlInteractionState() {
  panelDrag = null;
  lastPointerRoute = "target";
  classifier.pinchClicked = false;
  classifier.isPinching = false;
  classifier.pinchStartTime = 0;
  classifier.pinchStartPoint = null;
  classifier.pinchAnchorPoint = null;
  classifier.lastClickTime = 0;
  hideControlCursor();
}

function resetTrackerFrameCache() {
  tracker.lastVideoTime = -1;
  tracker.lastResult = null;
}

function loop(sessionId) {
  if (!running || sessionId !== trackingSessionId) return;

  syncCanvasSize();

  const result = tracker.detect(video);
  const landmarks = result?.landmarks?.[0] ?? null;

  renderPreviewFrame(landmarks);

  const event = classifier.update(landmarks);
  applyGestureEvent(event);
  updateFps();

  if (running && sessionId === trackingSessionId) {
    requestAnimationFrame(() => loop(sessionId));
  }
}

function syncCanvasSize() {
  const nextWidth = video.videoWidth || 640;
  const nextHeight = video.videoHeight || 480;

  if (canvas.width !== nextWidth) canvas.width = nextWidth;
  if (canvas.height !== nextHeight) canvas.height = nextHeight;
}

function renderPreviewFrame(landmarks) {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.save();
  ctx.translate(canvas.width, 0);
  ctx.scale(-1, 1);
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  drawHandLandmarks(ctx, landmarks, canvas.width, canvas.height);
  ctx.restore();
}

function applyGestureEvent(event) {
  if (!event) return;

  if (!voiceListening) statusText.textContent = "追踪中";
  gestureText.textContent = formatGestureLabel(event.gesture);
  coordText.textContent =
    typeof event.x === "number" && typeof event.y === "number"
      ? `${event.x.toFixed(3)}, ${event.y.toFixed(3)}`
      : "-";
  pinchText.textContent =
    typeof event.pinchDistance === "number" ? event.pinchDistance.toFixed(3) : "-";

  const routedEvent = attachScreenPoint(event);
  const pointerRoute = getPointerRoute(routedEvent);

  if (!["CLICK", "PINCH_CANDIDATE"].includes(event.gesture)) {
    controlClickRequiresRelease = false;
  }

  if (pointerRoute === "control") {
    suppressTargetGestureState();
  }

  updateControlCursorFromEvent(routedEvent, pointerRoute);

  if (miniMode && routedEvent.gesture === "CLICK" && isPointInsideElement(cameraFrame, routedEvent.controlX, routedEvent.controlY)) {
    exitMiniMode().catch((error) => {
      console.error(error);
    });
    guardTargetUi();
    return;
  }

  if (handlePanelDrag(routedEvent, pointerRoute)) {
    guardTargetUi();
    return;
  }

  if (pointerRoute === "control") {
    lastPointerRoute = "control";

    if (event.gesture === "CLICK") {
      if (!controlClickRequiresRelease || performance.now() - lastControlClickTime > 900) {
        const result = performControlClick(routedEvent);
        if (!result?.preserveTargetUi) {
          guardTargetUi();
        }
      }
    } else if (event.gesture !== "PINCH_CANDIDATE") {
      controlClickRequiresRelease = false;
      guardTargetUi();
    } else {
      guardTargetUi();
    }
    return;
  }

  if (pointerRoute === "target") {
    lastPointerRoute = "target";
  }

  if (event.gesture === "NAV_BACK") {
    triggerHistoryNavigation("NAV_BACK");
    return;
  }

  if (event.gesture === "NAV_FORWARD") {
    triggerHistoryNavigation("NAV_FORWARD");
    return;
  }

  if (event.gesture === "SCREENSHOT_FULL") {
    chrome.runtime.sendMessage({ type: "SCREENSHOT_FULL" });
    return;
  }

  if (event.gesture !== "SCROLL_READY") {
    chrome.runtime.sendMessage({
      type: "GESTURE_EVENT",
      payload: routedEvent
    });
  }
}

function triggerHistoryNavigation(type) {
  chrome.runtime.sendMessage({ type }, (response) => {
    if (response?.success === false) {
      statusText.textContent = type === "NAV_BACK" ? "后退不可用" : "前进不可用";
    } else {
      statusText.textContent = type === "NAV_BACK" ? "已后退" : "已前进";
    }
  });
}

function startScreenshotMode(type) {
  targetToolModeUntil = performance.now() + 15000;
  chrome.runtime.sendMessage({ type }, (response) => {
    statusText.textContent = response?.success
      ? (type === "SCREENSHOT_RECT_START" ? "选区截图中" : "元素截图中")
      : "截图模式不可用";
  });
}

async function toggleVoiceInput() {
  if (voiceListening) {
    voiceText.textContent = "正在停止";
    recognition?.stop();
    return;
  }

  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognition) {
    statusText.textContent = "语音不可用";
    voiceText.textContent = "当前浏览器不支持";
    return;
  }

  try {
    voiceText.textContent = "请求麦克风";
    await ensureMicrophoneAccess();
  } catch (error) {
    voiceListening = false;
    voiceBtn?.classList.remove("is-listening");
    statusText.textContent = "麦克风不可用";
    voiceText.textContent = formatMicrophoneError(error);
    console.error(error);
    return;
  }

  if (!recognition) {
    recognition = new SpeechRecognition();
    recognition.lang = "zh-CN";
    recognition.continuous = false;
    recognition.interimResults = false;

    recognition.addEventListener("start", () => {
      voiceText.textContent = "请说话";
    });

    recognition.addEventListener("speechstart", () => {
      voiceText.textContent = "正在听";
    });

    recognition.addEventListener("result", (event) => {
      const text = Array.from(event.results)
        .map((result) => result[0]?.transcript || "")
        .join("")
        .trim();

      voiceText.textContent = text ? `识别：${text}` : "未识别到文字";
      if (text) handleVoiceText(text);
    });

    recognition.addEventListener("nomatch", () => {
      voiceText.textContent = "未听清";
      statusText.textContent = "语音未匹配";
    });

    recognition.addEventListener("end", () => {
      voiceListening = false;
      voiceBtn?.classList.remove("is-listening");
      if (statusText.textContent === "语音聆听中") statusText.textContent = "追踪中";
    });

    recognition.addEventListener("error", (event) => {
      voiceListening = false;
      voiceBtn?.classList.remove("is-listening");
      statusText.textContent = "语音识别失败";
      voiceText.textContent = formatVoiceError(event.error);
    });
  }

  voiceListening = true;
  voiceBtn?.classList.add("is-listening");
  statusText.textContent = "语音聆听中";
  voiceText.textContent = "准备聆听";
  try {
    recognition.start();
  } catch (error) {
    voiceListening = false;
    voiceBtn?.classList.remove("is-listening");
    statusText.textContent = "语音启动失败";
    voiceText.textContent = error?.message || "启动失败";
    console.error(error);
  }
}

async function ensureMicrophoneAccess() {
  if (!navigator.mediaDevices?.getUserMedia) return;

  const audioStream = await navigator.mediaDevices.getUserMedia({ audio: true });
  audioStream.getTracks().forEach((track) => track.stop());
}

function handleVoiceText(text) {
  const normalized = text.replace(/\s+/g, "");
  const searchRequest = extractSearchRequest(text);
  const searchQuery = searchRequest?.query || "";

  if (searchQuery) {
    voiceText.textContent = `命令：搜索（${searchQuery}）`;
    statusText.textContent = "搜索中";
    chrome.runtime.sendMessage({ type: "SEARCH_WEB", query: searchQuery, provider: searchRequest.provider }, (response) => {
      statusText.textContent = response?.success ? "已打开搜索" : "搜索失败";
      voiceText.textContent = response?.success ? `搜索：${searchQuery}` : `搜索失败：${searchQuery}`;
    });
    return;
  }

  if (isVoiceCommand(normalized, ["删除", "删除一个", "删一个", "退格", "退一格", "删掉一个字", "删掉"])) {
    voiceText.textContent = `命令：删除（${text}）`;
    chrome.runtime.sendMessage({ type: "VOICE_EDIT", action: "backspace" }, (response) => {
      statusText.textContent = response?.success ? "已删除" : "未找到输入框";
    });
    return;
  }

  if (isVoiceCommand(normalized, ["回车", "换行", "确认输入", "执行输入", "提交输入"])) {
    voiceText.textContent = `命令：回车（${text}）`;
    chrome.runtime.sendMessage({ type: "VOICE_EDIT", action: "enter" }, (response) => {
      statusText.textContent = response?.success ? "已回车" : "未找到输入框";
    });
    return;
  }

  if (isVoiceCommand(normalized, ["开始识别", "开始追踪", "启动识别", "启动追踪", "继续识别", "继续追踪"])) {
    voiceText.textContent = `命令：开始识别（${text}）`;
    startTracking().catch((error) => {
      statusText.textContent = "启动识别失败";
      voiceText.textContent = error?.message || "启动失败";
      console.error(error);
    });
    return;
  }

  if (isVoiceCommand(normalized, ["暂停识别", "停止识别", "暂停追踪", "停止追踪", "关闭识别", "先暂停"])) {
    voiceText.textContent = `命令：暂停识别（${text}）`;
    stopTracking();
    return;
  }

  if (
    /(选区|区域|矩形|范围|一块|框选|框一下|截一块|截取一块).*(截图|截屏|截图|截取|保存|拍一下)?/.test(normalized) ||
    /(截图|截屏|截取).*(选区|区域|矩形|范围|一块|框选)/.test(normalized)
  ) {
    voiceText.textContent = `命令：选区截图（${text}）`;
    startScreenshotMode("SCREENSHOT_RECT_START");
    return;
  }

  if (
    /(元素|组件|当前|这个|这里|这块|卡片|按钮|图片|图像).*(截图|截屏|截取|保存|拍一下)/.test(normalized) ||
    /(截图|截屏|截取).*(元素|组件|当前|这个|这里|这块|卡片|按钮|图片|图像)/.test(normalized)
  ) {
    voiceText.textContent = `命令：元素截图（${text}）`;
    startScreenshotMode("SCREENSHOT_ELEMENT_START");
    return;
  }

  if (
    /(全屏|整页|整个页面|当前页面|当前屏幕|可见区域).*(截图|截屏|截取|保存)/.test(normalized) ||
    /(截图|截屏|截取).*(全屏|整页|整个页面|当前页面|当前屏幕|可见区域)/.test(normalized)
  ) {
    voiceText.textContent = `命令：全屏截图（${text}）`;
    chrome.runtime.sendMessage({ type: "SCREENSHOT_FULL" });
    statusText.textContent = "全屏截图中";
    return;
  }

  if (isVoiceCommand(normalized, ["打开设置", "进入设置", "参数设置", "打开参数设置", "进入参数设置", "打开参数调校", "参数调校", "调参数"])) {
    voiceText.textContent = `命令：打开设置（${text}）`;
    location.href = "../pages/settings.html";
    return;
  }

  if (isVoiceCommand(normalized, ["打开首页", "返回首页", "回到首页", "去首页", "主页", "打开主页"])) {
    voiceText.textContent = `命令：打开首页（${text}）`;
    location.href = "../pages/home.html";
    return;
  }

  if (isVoiceCommand(normalized, ["返回控制台", "打开控制台", "回到控制台", "显示控制台", "控制台"])) {
    voiceText.textContent = `命令：返回控制台（${text}）`;
    location.href = "../control/control.html";
    return;
  }

  if (isVoiceCommand(normalized, ["后退", "返回上一页", "上一页", "回上一页", "退回去", "往后退"])) {
    voiceText.textContent = `命令：后退（${text}）`;
    triggerHistoryNavigation("NAV_BACK");
    return;
  }

  if (isVoiceCommand(normalized, ["前进", "下一页", "去下一页", "往前进", "前往下一页"])) {
    voiceText.textContent = `命令：前进（${text}）`;
    triggerHistoryNavigation("NAV_FORWARD");
    return;
  }

  chrome.runtime.sendMessage({ type: "VOICE_TEXT", text }, (response) => {
    if (response?.success) {
      chrome.runtime.sendMessage({ type: "VOICE_EDIT", action: "enter" });
    }
    statusText.textContent = response?.success ? "语音已输入" : "未找到输入框";
    voiceText.textContent = response?.success ? `输入：${text}` : `未匹配：${text}`;
  });
}

function isVoiceCommand(normalizedText, phrases) {
  return phrases.some((phrase) => normalizedText.includes(phrase));
}

function extractSearchRequest(text) {
  const raw = String(text || "").trim();
  if (!raw) return null;

  const compact = raw.replace(/\s+/g, "");
  const provider = /^(?:帮我)?(?:Google|谷歌)/i.test(compact) ? "google" : "bing";
  const match = compact.match(/^(?:帮我)?(?:(?:Google|谷歌|Bing|必应)?(?:搜索|搜一下)|查一下|查询|查找|百度一下|上网搜)(.+)$/i);
  const query = match?.[1]?.trim() || "";

  if (!query || /^(一下|一下子|内容|东西)$/.test(query)) return null;
  return { query: query.slice(0, 80), provider };
}

function formatVoiceError(error) {
  const labels = {
    "not-allowed": "麦克风未授权",
    "service-not-allowed": "语音服务不可用",
    "no-speech": "没有检测到声音",
    "audio-capture": "没有检测到麦克风",
    network: "语音网络服务失败",
    aborted: "语音已中止"
  };

  return labels[error] || `错误：${error || "未知"}`;
}

function formatMicrophoneError(error) {
  const name = error?.name || "";
  const labels = {
    NotAllowedError: "麦克风未授权",
    NotFoundError: "没有检测到麦克风",
    NotReadableError: "麦克风被占用",
    OverconstrainedError: "麦克风参数不支持",
    SecurityError: "麦克风被安全策略阻止"
  };

  return labels[name] || error?.message || "麦克风启动失败";
}

function formatCameraError(error) {
  const labels = {
    NotAllowedError: "摄像头权限被拒绝，请在浏览器或系统设置中允许",
    PermissionDeniedError: "摄像头权限被拒绝，请在浏览器或系统设置中允许",
    NotFoundError: "未检测到可用摄像头",
    DevicesNotFoundError: "未检测到可用摄像头",
    NotReadableError: "摄像头无法读取，可能正被其他程序占用",
    TrackStartError: "摄像头无法启动，可能正被其他程序占用",
    OverconstrainedError: "摄像头不支持当前采集参数",
    ConstraintNotSatisfiedError: "摄像头不支持当前采集参数",
    SecurityError: "摄像头访问被浏览器安全策略阻止",
    NotSupportedError: "当前环境不支持摄像头访问",
    AbortError: "摄像头启动被中断"
  };

  return labels[error?.name] || error?.message || "摄像头启动失败";
}

function updateControlCursorFromEvent(event, pointerRoute = getPointerRoute(event)) {
  if (event.gesture === "NO_HAND") {
    hideControlCursor();
    return;
  }

  if (pointerRoute !== "control") {
    hideControlCursor();
    return;
  }

  if (typeof event.controlX !== "number" || typeof event.controlY !== "number") return;
  if (!["CURSOR_MOVE", "PINCH_CANDIDATE", "CLICK", "LENS_START", "LENS_MOVE"].includes(event.gesture)) return;

  const cursor = ensureControlCursor();
  cursor.dataset.hot = event.gesture === "PINCH_CANDIDATE" || event.gesture === "CLICK" ? "true" : "false";
  cursor.style.display = "block";
  const x = event.gesture === "PINCH_CANDIDATE" ? event.liveControlX : event.controlX;
  const y = event.gesture === "PINCH_CANDIDATE" ? event.liveControlY : event.controlY;
  cursor.style.transform = `translate(${x}px, ${y}px)`;
}

function ensureControlCursor() {
  if (controlCursorEl) return controlCursorEl;

  controlCursorEl = document.createElement("div");
  controlCursorEl.id = "gesture-control-cursor";
  document.documentElement.appendChild(controlCursorEl);
  return controlCursorEl;
}

function hideControlCursor() {
  if (!controlCursorEl) return;
  controlCursorEl.style.display = "none";
  controlCursorEl.dataset.hot = "false";
}

function performControlClick(event) {
  if (typeof event.controlX !== "number" || typeof event.controlY !== "number") {
    return { handled: false, preserveTargetUi: false };
  }

  const x = event.controlX;
  const y = event.controlY;
  const target = document.elementFromPoint(x, y);
  const controlTarget = target?.closest?.("button, a, input, select, textarea, [role='button']");

  if (!controlTarget || controlTarget === document.body || controlTarget === document.documentElement) {
    return { handled: false, preserveTargetUi: false };
  }

  const preserveTargetUi =
    controlTarget.id === "shotRectBtn" ||
    controlTarget.id === "shotElementBtn";

  if (preserveTargetUi) {
    targetToolModeUntil = performance.now() + 15000;
  }

  controlClickRequiresRelease = true;
  lastControlClickTime = performance.now();
  controlTarget.click();
  return { handled: true, preserveTargetUi };
}

function attachScreenPoint(event) {
  if (typeof event.x !== "number" || typeof event.y !== "number") return event;

  const screenPoint = normalizedToScreenPoint(event.x, event.y);
  const liveScreenPoint =
    typeof event.liveX === "number" && typeof event.liveY === "number"
      ? normalizedToScreenPoint(event.liveX, event.liveY)
      : screenPoint;
  const controlPoint = screenToControlPoint(screenPoint.x, screenPoint.y);
  const liveControlPoint = screenToControlPoint(liveScreenPoint.x, liveScreenPoint.y);

  return {
    ...event,
    screenX: screenPoint.x,
    screenY: screenPoint.y,
    liveScreenX: liveScreenPoint.x,
    liveScreenY: liveScreenPoint.y,
    controlX: controlPoint.x,
    controlY: controlPoint.y,
    liveControlX: liveControlPoint.x,
    liveControlY: liveControlPoint.y,
    coordinateSpace: "screen"
  };
}

function normalizedToScreenPoint(nx, ny) {
  const left = Number.isFinite(screen.availLeft) ? screen.availLeft : 0;
  const top = Number.isFinite(screen.availTop) ? screen.availTop : 0;
  const width = screen.availWidth || screen.width || window.outerWidth;
  const height = screen.availHeight || screen.height || window.outerHeight;

  return {
    x: left + nx * width,
    y: top + ny * height
  };
}

function screenToControlPoint(screenX, screenY) {
  const borderX = Math.max(0, (window.outerWidth - window.innerWidth) / 2);
  const topChrome = Math.max(0, window.outerHeight - window.innerHeight - borderX);
  const rawPoint = {
    x: screenX - window.screenX,
    y: screenY - window.screenY
  };
  const adjustedPoint = {
    x: rawPoint.x - borderX,
    y: rawPoint.y - topChrome
  };

  return isPointInsideViewport(adjustedPoint) ? adjustedPoint : rawPoint;
}

function getPointerRoute(event) {
  if (event.gesture === "NO_HAND") {
    panelDrag = null;
    return "none";
  }

  if (panelDrag && event.gesture === "PINCH_CANDIDATE") {
    return "control";
  }

  if (isInsideControlWindow(event)) {
    return "control";
  }

  if (typeof event.controlX === "number" && typeof event.controlY === "number") {
    const inset = 2;
    if (
      event.controlX >= -inset &&
      event.controlY >= -inset &&
      event.controlX <= window.innerWidth + inset &&
      event.controlY <= window.innerHeight + inset
    ) {
      return "control";
    }
  }

  if (["SCROLL", "SCROLL_END", "SCROLL_READY"].includes(event.gesture)) {
    return lastPointerRoute;
  }

  return "target";
}

function handlePanelDrag(event, pointerRoute) {
  if (event.gesture !== "PINCH_CANDIDATE" || pointerRoute !== "control") {
    if (event.gesture !== "PINCH_CANDIDATE") panelDrag = null;
    return false;
  }

  if (
    miniMode ||
    isInteractiveControlPoint(event.controlX, event.controlY) ||
    !isControlDragPoint(event.controlX, event.controlY)
  ) {
    panelDrag = null;
    return false;
  }

  const now = performance.now();

  if (!panelDrag) {
    panelDrag = {
      startTime: now,
      screenX: event.liveScreenX,
      screenY: event.liveScreenY,
      windowX: window.screenX,
      windowY: window.screenY,
      active: true
    };
    return true;
  }

  const dx = event.liveScreenX - panelDrag.screenX;
  const dy = event.liveScreenY - panelDrag.screenY;

  chrome.runtime.sendMessage({
    type: "MOVE_CONTROL_WINDOW",
    bounds: {
      left: panelDrag.windowX + dx,
      top: panelDrag.windowY + dy
    }
  });

  return true;
}

function installControlZoomGuards() {
  const preventZoom = (event) => {
    if (!event.ctrlKey) return;
    event.preventDefault();
    event.stopPropagation();
    resetControlZoom();
  };

  document.addEventListener("wheel", preventZoom, { passive: false, capture: true });
  document.addEventListener("keydown", (event) => {
    if (!event.ctrlKey) return;
    if (!["+", "=", "-", "_", "0"].includes(event.key)) return;

    event.preventDefault();
    event.stopPropagation();
    resetControlZoom();
  }, { capture: true });
}

function isInteractiveControlPoint(x, y) {
  if (typeof x !== "number" || typeof y !== "number") return false;

  const target = document.elementFromPoint(x, y);
  return Boolean(target?.closest?.("button, a, input, select, textarea, [role='button']"));
}

function isControlDragPoint(x, y) {
  if (typeof x !== "number" || typeof y !== "number") return false;

  const target = document.elementFromPoint(x, y);
  return Boolean(target?.closest?.(".deck-topbar, .camera-frame"));
}

function isInsideControlWindow(event) {
  if (typeof event.screenX !== "number" || typeof event.screenY !== "number") return false;

  return (
    event.screenX >= window.screenX &&
    event.screenY >= window.screenY &&
    event.screenX <= window.screenX + window.outerWidth &&
    event.screenY <= window.screenY + window.outerHeight
  );
}

function isPointInsideViewport(point) {
  return (
    typeof point?.x === "number" &&
    typeof point?.y === "number" &&
    point.x >= 0 &&
    point.y >= 0 &&
    point.x <= window.innerWidth &&
    point.y <= window.innerHeight
  );
}

function isPointInsideElement(element, x, y) {
  if (!element || typeof x !== "number" || typeof y !== "number") return false;

  const rect = element.getBoundingClientRect();
  return x >= rect.left && y >= rect.top && x <= rect.right && y <= rect.bottom;
}

function hideTargetUi() {
  chrome.runtime.sendMessage({ type: "HIDE_TARGET_UI" });
}

function guardTargetUi() {
  if (performance.now() < targetToolModeUntil) {
    resetControlZoom();
    return;
  }

  hideTargetUi();
  resetControlZoom();
  chrome.runtime.sendMessage({
    type: "SUPPRESS_TARGET_GESTURES",
    durationMs: 1200
  });
}

function suppressTargetGestureState() {
  classifier.lensActive = false;
  classifier.lensHoldStart = 0;
}

function resetControlZoom() {
  const now = performance.now();
  if (now - lastZoomResetTime < 300) return;

  lastZoomResetTime = now;
  chrome.runtime.sendMessage({ type: "RESET_CONTROL_ZOOM" });
}

function updateFps() {
  frameCount += 1;
  const now = performance.now();
  const elapsed = now - lastFrameTime;

  if (elapsed < 500) return;

  fpsText.textContent = String(Math.round((frameCount * 1000) / elapsed));
  frameCount = 0;
  lastFrameTime = now;
}

function formatGestureLabel(gesture) {
  return gestureLabelMap[gesture] || gesture || "无手部";
}

async function enterMiniMode() {
  const response = await chrome.runtime.sendMessage({ type: "ENTER_MINI_MODE" });
  if (response?.success === false) {
    throw new Error(response.error || "Failed to enter mini mode.");
  }

  miniMode = true;
  document.body.classList.add("mini-mode");
  miniModeBtn.textContent = "恢复控制台";
  miniModeHint.hidden = false;
}

async function exitMiniMode() {
  const response = await chrome.runtime.sendMessage({ type: "EXIT_MINI_MODE" });
  if (response?.success === false) {
    throw new Error(response.error || "Failed to exit mini mode.");
  }

  miniMode = false;
  document.body.classList.remove("mini-mode");
  miniModeBtn.textContent = "悬浮窗";
  miniModeHint.hidden = true;
}

function waitForVideoReady(targetVideo) {
  if (targetVideo.readyState >= 2 && targetVideo.videoWidth > 0 && targetVideo.videoHeight > 0) {
    return Promise.resolve();
  }

  return new Promise((resolve, reject) => {
    const timeoutId = setTimeout(() => {
      cleanup();
      reject(new Error("Video stream did not become ready in time."));
    }, 5000);

    const handleReady = () => {
      cleanup();
      resolve();
    };

    const cleanup = () => {
      clearTimeout(timeoutId);
      targetVideo.removeEventListener("loadedmetadata", handleReady);
      targetVideo.removeEventListener("canplay", handleReady);
    };

    targetVideo.addEventListener("loadedmetadata", handleReady, { once: true });
    targetVideo.addEventListener("canplay", handleReady, { once: true });
  });
}
