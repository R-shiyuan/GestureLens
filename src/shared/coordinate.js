export function clamp01(value) {
  return Math.max(0, Math.min(1, value));
}

export function mirrorX(x) {
  return 1 - x;
}

export function mapCameraToScreen(x, y) {
  const safeZone = 0.6;
  const margin = (1 - safeZone) / 2;

  const mappedX = (x - margin) / safeZone;
  const mappedY = (y - margin) / safeZone;

  return {
    x: clamp01(mappedX),
    y: clamp01(mappedY)
  };
}
