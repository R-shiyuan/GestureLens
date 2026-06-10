let lensEl = null;
let lensViewportEl = null;

let currentSettings = {
  lensZoom: 2.0,
  lensSize: 220
};

export function createLens() {
  if (lensEl) return;

  lensEl = document.createElement("div");
  lensEl.id = "gesture-lens-magnifier";
  lensEl.dataset.zoom = "2.0x";

  lensViewportEl = document.createElement("div");
  lensViewportEl.className = "gesture-lens-viewport";
  lensEl.appendChild(lensViewportEl);

  document.documentElement.appendChild(lensEl);

  chrome.storage.local.get("settings", ({ settings }) => {
    if (settings) {
      currentSettings = { ...currentSettings, ...settings };
    }
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === "local" && changes.settings?.newValue) {
      currentSettings = {
        ...currentSettings,
        ...changes.settings.newValue
      };
    }
  });
}

export function refreshLensSnapshot() {
  if (!lensViewportEl) return;

  lensViewportEl.replaceChildren();

  const snapshot = document.body.cloneNode(true);
  snapshot.classList.add("gesture-lens-snapshot");

  for (const el of snapshot.querySelectorAll("#gesture-lens-cursor, #gesture-lens-magnifier, script")) {
    el.remove();
  }

  lensViewportEl.appendChild(snapshot);
}

export function updateLensPosition(nx, ny) {
  if (!lensEl || !lensViewportEl) return;

  const viewportX = nx * window.innerWidth;
  const viewportY = ny * window.innerHeight;
  const pageX = window.scrollX + viewportX;
  const pageY = window.scrollY + viewportY;

  const size = currentSettings.lensSize || 220;
  const zoom = currentSettings.lensZoom || 2.0;
  const radius = size / 2;

  lensEl.dataset.zoom = `${Number(zoom).toFixed(1)}x`;
  lensEl.style.display = "block";
  lensEl.style.width = `${size}px`;
  lensEl.style.height = `${size}px`;
  lensEl.style.left = `${viewportX - radius}px`;
  lensEl.style.top = `${viewportY - radius}px`;

  const snapshot = lensViewportEl.firstElementChild;
  if (!snapshot) return;

  snapshot.style.width = `${document.documentElement.scrollWidth}px`;
  snapshot.style.height = `${document.documentElement.scrollHeight}px`;
  snapshot.style.transformOrigin = "0 0";
  snapshot.style.transform =
    `translate(${radius - pageX * zoom}px, ${radius - pageY * zoom}px) scale(${zoom})`;
}

export function hideLens() {
  if (!lensEl || !lensViewportEl) return;
  lensEl.style.display = "none";
  lensViewportEl.replaceChildren();
}

export function destroyLens() {
  if (!lensEl || !lensViewportEl) return;
  lensViewportEl.replaceChildren();
  lensEl.remove();
  lensViewportEl = null;
  lensEl = null;
}
