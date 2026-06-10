// 连续拖动 + 释放惯性的滚动器

let momentumVelocity = 0; // px / ms
let momentumRaf = null;
let lastFrameTime = 0;
let maxPerFrame = 34;
let decayConstant = 250; // ms（指数衰减时间常数，可被设置覆盖）

export function configureScroller(opts = {}) {
  if (typeof opts.decayConstant === "number" && opts.decayConstant > 0) {
    decayConstant = opts.decayConstant;
  }
  if (typeof opts.maxPerFrame === "number" && opts.maxPerFrame > 0) {
    maxPerFrame = opts.maxPerFrame;
  }
}

export function performScroll(deltaY) {
  // 用户主动拖动：取消任何正在进行的惯性，立刻滚动
  stopMomentum();
  const safeDelta = Math.max(-maxPerFrame, Math.min(maxPerFrame, deltaY || 0));
  if (Math.abs(safeDelta) < 0.5) return;

  window.scrollBy({
    top: safeDelta,
    left: 0,
    behavior: "auto"
  });
}

export function startMomentum(initialVelocity) {
  // 启动惯性循环：每帧根据剩余速度滚动，并按指数衰减
  stopMomentum();
  if (!isFinite(initialVelocity) || Math.abs(initialVelocity) < 0.1) return;

  momentumVelocity = initialVelocity;
  lastFrameTime = performance.now();

  const step = (now) => {
    const dt = Math.max(1, now - lastFrameTime);
    lastFrameTime = now;

    const dy = Math.max(-maxPerFrame, Math.min(maxPerFrame, momentumVelocity * dt));
    window.scrollBy({
      top: dy,
      left: 0,
      behavior: "auto"
    });

    // 指数衰减：v(t+dt) = v(t) * exp(-dt / τ)
    const decay = Math.exp(-dt / decayConstant);
    momentumVelocity *= decay;

    if (Math.abs(momentumVelocity) > 0.05) {
      momentumRaf = requestAnimationFrame(step);
    } else {
      momentumRaf = null;
      momentumVelocity = 0;
    }
  };

  momentumRaf = requestAnimationFrame(step);
}

export function stopMomentum() {
  if (momentumRaf) {
    cancelAnimationFrame(momentumRaf);
    momentumRaf = null;
  }
  momentumVelocity = 0;
}
