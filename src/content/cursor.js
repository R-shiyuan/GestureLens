let cursorEl = null;

export function createCursor() {
  if (cursorEl) return;

  cursorEl = document.createElement("div");
  cursorEl.id = "gesture-lens-cursor";
  document.documentElement.appendChild(cursorEl);
}

export function updateCursor(nx, ny) {
  if (!cursorEl) return;

  const x = nx * window.innerWidth;
  const y = ny * window.innerHeight;

  cursorEl.style.display = "block";
  cursorEl.style.transform = `translate(${x}px, ${y}px)`;
}

export function setCursorHot(isHot) {
  if (!cursorEl) return;
  cursorEl.dataset.hot = isHot ? "true" : "false";
}

export function hideCursor() {
  if (!cursorEl) return;
  cursorEl.style.display = "none";
  cursorEl.dataset.hot = "false";
}

export function destroyCursor() {
  if (!cursorEl) return;
  cursorEl.remove();
  cursorEl = null;
}
