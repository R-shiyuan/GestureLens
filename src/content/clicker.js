export function performClick(nx, ny) {
  const x = nx * window.innerWidth;
  const y = ny * window.innerHeight;

  showRippleEffect(x, y);

  const target = document.elementFromPoint(x, y);
  if (!target) return;

  const activatable = target.closest?.(
    'a[href], button, input, select, textarea, summary, label, [role="button"]'
  );

  if (activatable) {
    const editable = getEditableTarget(activatable);

    if (dispatchPointerSequence(activatable, x, y)) {
      if (editable) focusEditableElement(editable);
      return;
    }

    if (editable) {
      focusEditableElement(editable);
      return;
    }

    if (activatable instanceof HTMLAnchorElement && activatable.href) {
      window.location.href = activatable.href;
      return;
    }

    if (typeof activatable.click === "function") {
      activatable.click();
      return;
    }
  }

  if (dispatchPointerSequence(target, x, y)) {
    return;
  }

  target.click?.();
}

function getEditableTarget(element) {
  if (!element) return null;

  if (isEditableElement(element)) return element;

  if (element instanceof HTMLLabelElement && isEditableElement(element.control)) {
    return element.control;
  }

  return element.querySelector?.("input, textarea, [contenteditable='true'], [role='textbox']") || null;
}

function isEditableElement(element) {
  return (
    element instanceof HTMLTextAreaElement ||
    (element instanceof HTMLInputElement && isTextInputType(element.type)) ||
    Boolean(element?.isContentEditable) ||
    element?.getAttribute?.("role") === "textbox"
  );
}

function isTextInputType(type = "") {
  return ![
    "button",
    "checkbox",
    "color",
    "file",
    "hidden",
    "image",
    "radio",
    "range",
    "reset",
    "submit"
  ].includes(String(type).toLowerCase());
}

function focusEditableElement(element) {
  element.focus?.({ preventScroll: true });

  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
    const end = element.value.length;
    try {
      element.setSelectionRange(end, end);
    } catch (_) {}
  }
}

function dispatchPointerSequence(target, x, y) {
  const options = {
    bubbles: true,
    cancelable: true,
    composed: true,
    view: window,
    clientX: x,
    clientY: y,
    button: 0,
    buttons: 1
  };

  if (typeof PointerEvent === "function") {
    target.dispatchEvent(new PointerEvent("pointerdown", options));
    target.dispatchEvent(new PointerEvent("pointerup", options));
  }

  target.dispatchEvent(new MouseEvent("mousedown", options));
  target.dispatchEvent(new MouseEvent("mouseup", options));

  return target.dispatchEvent(new MouseEvent("click", options));
}

function showRippleEffect(x, y) {
  const ripple = document.createElement("div");
  ripple.className = "gesture-click-ripple";
  ripple.style.left = `${x}px`;
  ripple.style.top = `${y}px`;

  document.documentElement.appendChild(ripple);

  setTimeout(() => {
    ripple.remove();
  }, 260);
}
