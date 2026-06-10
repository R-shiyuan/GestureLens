import { DEFAULT_SETTINGS } from "../shared/defaultSettings.js";
import { enablePageGestureControl } from "./pageGesture.js";

enablePageGestureControl();

const state = {
  lensZoom: DEFAULT_SETTINGS.lensZoom,
  lensSize: DEFAULT_SETTINGS.lensSize,
  pinchThreshold: DEFAULT_SETTINGS.pinchThreshold,
  scrollFactor: DEFAULT_SETTINGS.scrollFactor,
  scrollDeadZone: DEFAULT_SETTINGS.scrollDeadZone,
  scrollMaxPerFrame: DEFAULT_SETTINGS.scrollMaxPerFrame,
  scrollSmoothing: DEFAULT_SETTINGS.scrollSmoothing,
  navHoldTime: DEFAULT_SETTINGS.navHoldTime,
  navMoveThreshold: DEFAULT_SETTINGS.navMoveThreshold,
  navCooldown: DEFAULT_SETTINGS.navCooldown
};

let toastTimer = null;

document.addEventListener("DOMContentLoaded", init);

async function init() {
  const { settings } = await chrome.storage.local.get("settings");
  Object.assign(state, DEFAULT_SETTINGS, settings);

  bindChoiceGroup("lensZoom");
  bindChoiceGroup("lensSize");
  bindChoiceGroup("pinchThreshold");
  bindChoiceGroup("scrollFactor");
  bindChoiceGroup("scrollDeadZone");
  bindChoiceGroup("scrollMaxPerFrame");
  bindChoiceGroup("scrollSmoothing");
  syncChoiceUi();
  renderPreview();

  document.getElementById("saveBtn").addEventListener("click", saveSettings);
  document.getElementById("homeBtn").addEventListener("click", () => {
    location.href = "./home.html";
  });
  document.getElementById("controlBtn")?.addEventListener("click", () => {
    location.href = "../control/control.html";
  });
}

function bindChoiceGroup(key) {
  const group = document.getElementById(key);
  if (!group) return;
  const buttons = Array.from(group.querySelectorAll("[data-value]"));

  for (const button of buttons) {
    button.type = "button";
    button.addEventListener("click", () => {
      state[key] = Number(button.dataset.value);
      syncChoiceUi();
      renderPreview();
    });
  }
}

function syncChoiceUi() {
  updateGroupActive("lensZoom", state.lensZoom);
  updateGroupActive("lensSize", state.lensSize);
  updateGroupActive("pinchThreshold", state.pinchThreshold);
  updateGroupActive("scrollFactor", state.scrollFactor);
  updateGroupActive("scrollDeadZone", state.scrollDeadZone);
  updateGroupActive("scrollMaxPerFrame", state.scrollMaxPerFrame);
  updateGroupActive("scrollSmoothing", state.scrollSmoothing);
}

function updateGroupActive(id, currentValue) {
  const buttons = document.querySelectorAll(`#${id} [data-value]`);

  for (const button of buttons) {
    button.dataset.active = String(Number(button.dataset.value) === Number(currentValue));
  }
}

function renderPreview() {
  document.getElementById("previewLensZoom").textContent = `${state.lensZoom.toFixed(1)}x`;
  document.getElementById("previewLensSize").textContent = String(state.lensSize);
  document.getElementById("previewPinchThreshold").textContent = pinchLabel(state.pinchThreshold);
  document.getElementById("previewScrollFactor").textContent = scrollLabel(state.scrollFactor);
  document.getElementById("previewScrollStability").textContent =
    `${state.scrollDeadZone.toFixed(3)} / ${state.scrollMaxPerFrame}`;
}

function pinchLabel(value) {
  if (value <= 0.28) return "低";
  if (value >= 0.42) return "高";
  return "中";
}

function scrollLabel(value) {
  if (value <= 1000) return "慢";
  if (value >= 2500) return "快";
  return "中";
}

async function saveSettings() {
  const newSettings = {
    lensZoom: state.lensZoom,
    lensSize: state.lensSize,
    pinchThreshold: state.pinchThreshold,
    scrollFactor: state.scrollFactor,
    scrollDeadZone: state.scrollDeadZone,
    scrollMaxPerFrame: state.scrollMaxPerFrame,
    scrollSmoothing: state.scrollSmoothing,
    navHoldTime: state.navHoldTime,
    navMoveThreshold: state.navMoveThreshold,
    navCooldown: state.navCooldown
  };

  await chrome.storage.local.set({ settings: newSettings });
  showToast();
}

function showToast() {
  const toast = document.getElementById("status");
  toast.dataset.visible = "true";

  if (toastTimer) {
    clearTimeout(toastTimer);
  }

  toastTimer = setTimeout(() => {
    toast.dataset.visible = "false";
  }, 1500);
}
