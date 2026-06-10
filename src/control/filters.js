export class EMAFilter {
  constructor(alpha = 0.35) {
    this.alpha = alpha;
    this.last = null;
  }

  update(point) {
    if (!this.last) {
      this.last = point;
      return point;
    }

    const filtered = {
      x: this.alpha * point.x + (1 - this.alpha) * this.last.x,
      y: this.alpha * point.y + (1 - this.alpha) * this.last.y
    };

    this.last = filtered;
    return filtered;
  }

  reset() {
    this.last = null;
  }
}

export function distance2D(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function distance3D(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y, (a.z || 0) - (b.z || 0));
}
