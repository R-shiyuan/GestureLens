import { EMAFilter, distance2D, distance3D } from "./filters.js";
import { mirrorX, mapCameraToScreen } from "../shared/coordinate.js";
import { DEFAULT_SETTINGS } from "../shared/defaultSettings.js";

function getPalmSize(landmarks) {
  return distance2D(landmarks[0], landmarks[9]);
}

function getPalmCenter(landmarks) {
  const ids = [0, 5, 9, 13, 17];
  const sum = ids.reduce(
    (acc, id) => {
      acc.x += landmarks[id].x;
      acc.y += landmarks[id].y;
      return acc;
    },
    { x: 0, y: 0 }
  );

  return {
    x: sum.x / ids.length,
    y: sum.y / ids.length
  };
}

function isFingerExtended(landmarks, tipId, pipId, ratio = 1.3) {
  const wrist = landmarks[0];
  const tipDistance = distance2D(landmarks[tipId], wrist);
  const pipDistance = distance2D(landmarks[pipId], wrist);
  return tipDistance > pipDistance * ratio;
}

function isTwoFingerGesture(landmarks) {
  const index = isFingerExtended(landmarks, 8, 6);
  const middle = isFingerExtended(landmarks, 12, 10);
  const ring = isFingerExtended(landmarks, 16, 14);
  const pinky = isFingerExtended(landmarks, 20, 18);

  if (!(index && middle && !ring && !pinky)) return false;

  // Use 2D fingertip distance so naturally joined or tilted fingers still count.
  const tipGap = distance2D(landmarks[8], landmarks[12]);
  const palmSize = distance2D(landmarks[0], landmarks[9]) || 1;
  const normalizedGap = tipGap / palmSize;
  return normalizedGap > 0.05 && normalizedGap < 0.85;
}

function isThumbExtended(landmarks) {
  return Math.abs(landmarks[4].x - landmarks[2].x) > Math.abs(landmarks[3].x - landmarks[2].x);
}

function isFingerFolded(landmarks, tipId, pipId, ratio = 1.16) {
  const wrist = landmarks[0];
  const tipDistance = distance2D(landmarks[tipId], wrist);
  const pipDistance = distance2D(landmarks[pipId], wrist);
  return tipDistance < pipDistance * ratio;
}

function isThumbNavGesture(landmarks) {
  const palmSize = getPalmSize(landmarks) || 1;
  const thumbLength = distance2D(landmarks[4], landmarks[2]) / palmSize;

  return (
    thumbLength > 0.45 &&
    isFingerFolded(landmarks, 8, 6) &&
    isFingerFolded(landmarks, 12, 10) &&
    isFingerFolded(landmarks, 16, 14) &&
    isFingerFolded(landmarks, 20, 18, 1.22)
  );
}

function isThumbFullyOpen(landmarks) {
  // 主要靠 x 偏移，再加一个轻量的 tip 比 IP 远 5% 的约束
  if (!isThumbExtended(landmarks)) return false;
  const wrist = landmarks[0];
  const tipToWrist = distance2D(landmarks[4], wrist);
  const ipToWrist = distance2D(landmarks[3], wrist);
  return tipToWrist > ipToWrist * 1.05;
}

function isFingerFullyOpen(landmarks, tipId, pipId) {
  // 比常规 isFingerExtended 略严一点：tip 到腕距 ≥ pip 到腕距 × 1.32
  // 加一个 tip 到 pip 的最小长度，避免明显弯指被误判
  const wrist = landmarks[0];
  const tipToWrist = distance2D(landmarks[tipId], wrist);
  const pipToWrist = distance2D(landmarks[pipId], wrist);
  const tipToPip = distance2D(landmarks[tipId], landmarks[pipId]);
  return tipToWrist > pipToWrist * 1.24 && tipToPip > pipToWrist * 0.24;
}

function isOkSign(landmarks) {
  // 拇指尖和食指尖距离很近（形成圆圈）
  const pinchInfo = getPinchInfo(landmarks);
  if (pinchInfo.normalized2D >= 0.25) return false;
  // 中指、无名、小指必须都伸出（OK 手势的独有标志）
  if (!isFingerExtended(landmarks, 12, 10)) return false;
  if (!isFingerExtended(landmarks, 16, 14)) return false;
  if (!isFingerExtended(landmarks, 20, 18, 1.12)) return false;
  return true;
}

function isRockSign(landmarks) {
  // 中指、无名指必须收起（用默认 1.3 严判定）
  if (isFingerExtended(landmarks, 12, 10)) return false;
  if (isFingerExtended(landmarks, 16, 14)) return false;
  // 食指伸出（默认 1.3 即可）
  if (!isFingerExtended(landmarks, 8, 6)) return false;
  // 小指本身短，阈值放宽到 1.12
  if (!isFingerExtended(landmarks, 20, 18, 1.12)) return false;
  // 不判定拇指——食指+小指 + 中无指收起已经唯一
  return true;
}

function isOpenPalmGesture(landmarks) {
  return (
    isThumbFullyOpen(landmarks) &&
    isFingerFullyOpen(landmarks, 8, 6) &&
    isFingerFullyOpen(landmarks, 12, 10) &&
    isFingerFullyOpen(landmarks, 16, 14) &&
    isFingerFullyOpen(landmarks, 20, 18)
  );
}

function getPinchInfo(landmarks) {
  const thumbTip = landmarks[4];
  const indexTip = landmarks[8];
  const pinch2D = distance2D(thumbTip, indexTip);
  const palmSize = getPalmSize(landmarks) || 1;
  const normalized2D = pinch2D / palmSize;

  return {
    normalized2D,
    distance3D: distance3D(thumbTip, indexTip)
  };
}

export class GestureClassifier {
  constructor(settings = {}) {
    this.settings = { ...DEFAULT_SETTINGS, ...settings };
    this.cursorFilter = new EMAFilter(0.35);
    this.palmFilter = new EMAFilter(0.35);
    this.isPinching = false;
    this.pinchStartTime = 0;
    this.pinchStartPoint = null;
    this.pinchAnchorPoint = null;
    this.pinchClicked = false;
    this.lensActive = false;
    this.lensHoldStart = 0;
    this.navAnchor = null;
    this.navStartTime = 0;
    this.navFired = false;
    this.navDirection = null;
    this.navStableFrames = 0;
    this.lastNavTime = 0;
    this.lastPalm = null;
    this.scrollAnchor = null;
    this.scrollHistory = [];
    this.scrollStartTime = 0;
    this.scrollLastY = 0;
    this.scrollSmoothedDelta = 0;
    this.scrollActive = false;
    this.twoFingerMode = null;
    this.twoFingerAnchor = null;
    this.twoFingerStartTime = 0;
    this.twoFingerHistory = [];
    this.twoFingerDirection = null;
    this.twoFingerStableFrames = 0;
    this.thumbNavStartTime = 0;
    this.thumbNavHistory = [];
    this.thumbNavDirection = null;
    this.thumbNavStableFrames = 0;
    this.thumbNavFired = false;
    this.shotStartTime = 0;
    this.shotHistory = [];
    this.shotFired = false;
    this.lastShotTime = 0;
    this.noHandCount = 0;
    this.lastStableEvent = { gesture: "NO_HAND" };
    this.lastClickTime = 0;
  }

  updateSettings(settings) {
    this.settings = {
      ...this.settings,
      ...settings
    };
  }

  update(landmarks) {
    if (!landmarks) {
      return this.handleNoHand();
    }

    this.noHandCount = 0;

    const indexRaw = {
      x: mirrorX(landmarks[8].x),
      y: landmarks[8].y
    };
    const mappedIndex = mapCameraToScreen(indexRaw.x, indexRaw.y);
    const indexPoint = this.cursorFilter.update(mappedIndex);

    const palmRaw = getPalmCenter(landmarks);
    const mappedPalm = mapCameraToScreen(mirrorX(palmRaw.x), palmRaw.y);
    const palmPoint = this.palmFilter.update(mappedPalm);

    const pinchInfo = getPinchInfo(landmarks);
    const isPinching = pinchInfo.normalized2D < this.settings.pinchThreshold;
    const twoFinger = isTwoFingerGesture(landmarks);
    const openPalm = isOpenPalmGesture(landmarks);
    const rockSign = isRockSign(landmarks);
    const okSign = isOkSign(landmarks);
    const thumbNav = isThumbNavGesture(landmarks);

    let event;

    // "OK 手势"截屏：拇指-食指圈起 + 中无小指伸出，保持 600ms → 截全屏
    if (okSign) {
      const now = performance.now();
      if (!this.shotStartTime) this.shotStartTime = now;
      if (!this.shotFired && now - this.shotStartTime >= 600 && now - this.lastShotTime > 2000) {
        this.shotFired = true;
        this.lastShotTime = now;
        this.lastPalm = null;
        this.scrollAnchor = null; this.scrollHistory = []; this.scrollStartTime = 0;
        this.lensHoldStart = 0;
        event = { gesture: "SCREENSHOT_FULL" };
        this.lastStableEvent = event;
        return event;
      }
      // 保持中：光标显示，不参与捏合点击
      this.lastPalm = null;
      this.scrollAnchor = null; this.scrollHistory = []; this.scrollStartTime = 0;
      this.lensHoldStart = 0;
      event = { gesture: "CURSOR_MOVE", x: indexPoint.x, y: indexPoint.y };
      this.lastStableEvent = event;
      return event;
    } else {
      this.shotStartTime = 0;
      this.shotFired = false;
    }

    // 摇滚手势不再负责历史导航，避免和双指左右滑冲突。
    if (rockSign) {
      this.resetNavigationState(false);
      this.resetTwoFingerState();
      event = { gesture: "CURSOR_MOVE", x: indexPoint.x, y: indexPoint.y };
      this.lastStableEvent = event;
      return event;
    } else if (!twoFinger) {
      this.resetNavigationState(false);
    }

    if (!thumbNav) {
      this.resetThumbNavigationState(false);
    }

    if (twoFinger && !this.isPinching) {
      this.lensHoldStart = 0;
      event = this.handleTwoFingerGesture(palmPoint, indexPoint);
    } else if (openPalm) {
      if (this.lensActive) {
        // 已经在放大镜模式，继续跟随
        event = this.handleLensGesture(indexPoint);
      } else {
        // 需要持续保持开掌 lensHoldTime 毫秒才正式开镜
        const now = performance.now();
        if (!this.lensHoldStart) this.lensHoldStart = now;
        if (now - this.lensHoldStart >= this.settings.lensHoldTime) {
          event = this.handleLensGesture(indexPoint); // 触发 LENS_START
        } else {
          // 等待中，仍然按光标处理，不开镜
          this.lastPalm = null;
          this.scrollAnchor = null; this.scrollHistory = []; this.scrollStartTime = 0;
          event = {
            gesture: "CURSOR_MOVE",
            x: indexPoint.x,
            y: indexPoint.y
          };
        }
      }
    } else if (this.lensActive) {
      this.lensHoldStart = 0;
      event = this.handleLensHide();
    } else if (this.twoFingerMode || this.scrollActive) {
      // 双指刚松开：计算释放速度，触发惯性
      this.scrollActive = false;
      const velocity = this.computeScrollVelocity();
      this.scrollHistory = [];
      this.scrollStartTime = 0;
      const factor = this.settings.scrollFactor || 1500;
      const pxVelocity = -velocity * factor; // palm 向上 → 页面向下
      this.resetTwoFingerState();
      this.resetScrollState();
      const minMomentumVelocity = this.settings.scrollMomentumMinVelocity ?? 0.18;
      if (this.settings.scrollMomentumEnabled && Math.abs(pxVelocity) > minMomentumVelocity) {
        event = { gesture: "SCROLL_END", velocity: pxVelocity };
        this.lastStableEvent = event;
        return event;
      }
      // 速度太小，按普通光标处理
      event = {
        gesture: "CURSOR_MOVE",
        x: indexPoint.x,
        y: indexPoint.y
      };
    } else if (isPinching) {
      this.lensHoldStart = 0;
      event = this.handlePinchHold(indexPoint, pinchInfo);
    } else if (this.isPinching) {
      this.lensHoldStart = 0;
      event = this.handlePinchRelease(indexPoint);
    } else {
      this.lensHoldStart = 0;
      this.lastPalm = null;
      this.scrollAnchor = null; this.scrollHistory = []; this.scrollStartTime = 0;
      event = {
        gesture: "CURSOR_MOVE",
        x: indexPoint.x,
        y: indexPoint.y
      };
    }

    this.lastStableEvent = event;
    return event;
  }

  handleNoHand() {
    this.noHandCount += 1;

    if (this.noHandCount < 6) {
      return this.lastStableEvent;
    }

    this.resetGestureState();
    return { gesture: "NO_HAND" };
  }

  handlePinchHold(point, pinchInfo) {
    if (!this.isPinching) {
      this.isPinching = true;
      this.pinchStartTime = performance.now();
      this.pinchStartPoint = point;
      this.pinchAnchorPoint = point;
      this.pinchClicked = false;
      this.lastPalm = null;
      this.scrollAnchor = null; this.scrollHistory = []; this.scrollStartTime = 0;

      return {
        gesture: "PINCH_CANDIDATE",
        x: point.x,
        y: point.y,
        liveX: point.x,
        liveY: point.y,
        pinchDistance: pinchInfo.normalized2D,
        pinchDistance3D: pinchInfo.distance3D
      };
    }

    const now = performance.now();
    const anchorPoint = this.pinchAnchorPoint || this.pinchStartPoint || point;
    const holdMoveDistance = distance2D(point, anchorPoint);

    if (holdMoveDistance > this.settings.clickHoldTolerance) {
      this.pinchStartTime = now;
      this.pinchAnchorPoint = point;
      this.pinchClicked = false;
    }

    if (
      !this.pinchClicked &&
      now - this.pinchStartTime >= this.settings.clickHoldTime &&
      now - this.lastClickTime > this.settings.clickCooldown
    ) {
      const clickPoint = this.pinchAnchorPoint || point;
      this.pinchClicked = true;
      this.lastClickTime = now;

      return {
        gesture: "CLICK",
        x: clickPoint.x,
        y: clickPoint.y,
        pinchDistance: pinchInfo.normalized2D
      };
    }

    return {
      gesture: "PINCH_CANDIDATE",
      x: anchorPoint.x,
      y: anchorPoint.y,
      liveX: point.x,
      liveY: point.y,
      pinchDistance: pinchInfo.normalized2D
    };
  }

  handlePinchRelease(point) {
    this.isPinching = false;
    this.pinchStartTime = 0;
    this.pinchStartPoint = null;
    this.pinchAnchorPoint = null;
    this.pinchClicked = false;

    return {
      gesture: "CURSOR_MOVE",
      x: point.x,
      y: point.y
    };
  }

  handleLensGesture(point) {
    this.lastPalm = null;
    this.isPinching = false;
    this.pinchStartTime = 0;
    this.pinchStartPoint = null;

    if (!this.lensActive) {
      this.lensActive = true;
      return {
        gesture: "LENS_START",
        x: point.x,
        y: point.y
      };
    }

    return {
      gesture: "LENS_MOVE",
      x: point.x,
      y: point.y
    };
  }

  handleLensHide() {
    this.lensActive = false;
    return { gesture: "LENS_HIDE" };
  }

  handleTwoFingerGesture(palmPoint, cursorPoint) {
    const now = performance.now();

    this.lensActive = false;
    this.lensHoldStart = 0;
    this.isPinching = false;
    this.pinchStartTime = 0;
    this.pinchStartPoint = null;
    this.pinchAnchorPoint = null;

    if (!this.twoFingerStartTime) {
      this.twoFingerStartTime = now;
      this.twoFingerAnchor = palmPoint;
      this.twoFingerHistory = [{ t: now, x: palmPoint.x, y: palmPoint.y }];
      this.twoFingerMode = null;
      this.twoFingerDirection = null;
      this.twoFingerStableFrames = 0;
      this.resetScrollState();
      return { gesture: "CURSOR_MOVE", x: cursorPoint.x, y: cursorPoint.y };
    }

    const startDelay = this.settings.twoFingerStartDelay ?? 120;
    if (now - this.twoFingerStartTime < startDelay) {
      this.twoFingerAnchor = palmPoint;
      this.addTwoFingerHistory(now, palmPoint);
      return { gesture: "CURSOR_MOVE", x: cursorPoint.x, y: cursorPoint.y };
    }

    this.addTwoFingerHistory(now, palmPoint);

    this.twoFingerMode = "scroll";
    return this.handleScrollDrag(palmPoint);
  }

  addTwoFingerHistory(now, palmPoint) {
    const historyMs = this.settings.twoFingerHistoryMs ?? 420;
    this.twoFingerHistory.push({ t: now, x: palmPoint.x, y: palmPoint.y });

    while (
      this.twoFingerHistory.length > 2 &&
      now - this.twoFingerHistory[0].t > historyMs
    ) {
      this.twoFingerHistory.shift();
    }
  }

  handleThumbNavigationGesture(landmarks, cursorPoint) {
    const now = performance.now();
    const thumbPoint = mapCameraToScreen(mirrorX(landmarks[4].x), landmarks[4].y);

    this.resetTwoFingerState();
    this.resetScrollState();
    this.lensHoldStart = 0;
    this.isPinching = false;
    this.pinchStartTime = 0;
    this.pinchStartPoint = null;
    this.pinchAnchorPoint = null;
    this.pinchClicked = false;

    if (!this.thumbNavStartTime) {
      this.thumbNavStartTime = now;
      this.thumbNavHistory = [{ t: now, x: thumbPoint.x, y: thumbPoint.y }];
      this.thumbNavDirection = null;
      this.thumbNavStableFrames = 0;
      this.thumbNavFired = false;
      return { gesture: "CURSOR_MOVE", x: cursorPoint.x, y: cursorPoint.y };
    }

    this.addThumbNavHistory(now, thumbPoint);

    if (
      this.thumbNavFired ||
      now - this.lastNavTime < (this.settings.navCooldown ?? 1200) ||
      now - this.thumbNavStartTime < (this.settings.navHoldTime ?? 200)
    ) {
      return { gesture: "CURSOR_MOVE", x: cursorPoint.x, y: cursorPoint.y };
    }

    const base = this.getThumbNavBase(now);
    if (!base) return { gesture: "CURSOR_MOVE", x: cursorPoint.x, y: cursorPoint.y };

    const dx = thumbPoint.x - base.x;
    const dy = thumbPoint.y - base.y;
    const dt = Math.max(1, now - base.t);
    const absX = Math.abs(dx);
    const absY = Math.abs(dy);
    const threshold = this.settings.navMoveThreshold ?? 0.1;
    const dominance = this.settings.thumbNavDominance ?? 1.5;
    const minVelocity = this.settings.thumbNavMinVelocity ?? 0.00028;
    const stableFrames = this.settings.navStableFrames ?? 3;

    const direction =
      absX >= threshold &&
      absX >= absY * dominance &&
      absX / dt >= minVelocity
        ? (dx < 0 ? "back" : "forward")
        : null;

    if (!direction) {
      this.thumbNavDirection = null;
      this.thumbNavStableFrames = 0;
      return { gesture: "CURSOR_MOVE", x: cursorPoint.x, y: cursorPoint.y };
    }

    if (this.thumbNavDirection === direction) {
      this.thumbNavStableFrames += 1;
    } else {
      this.thumbNavDirection = direction;
      this.thumbNavStableFrames = 1;
    }

    if (this.thumbNavStableFrames >= stableFrames) {
      this.thumbNavFired = true;
      this.lastNavTime = now;
      return { gesture: direction === "back" ? "NAV_BACK" : "NAV_FORWARD" };
    }

    return { gesture: "CURSOR_MOVE", x: cursorPoint.x, y: cursorPoint.y };
  }

  addThumbNavHistory(now, thumbPoint) {
    const historyMs = this.settings.thumbNavHistoryMs ?? 360;
    this.thumbNavHistory.push({ t: now, x: thumbPoint.x, y: thumbPoint.y });

    while (
      this.thumbNavHistory.length > 2 &&
      now - this.thumbNavHistory[0].t > historyMs
    ) {
      this.thumbNavHistory.shift();
    }
  }

  getThumbNavBase(now) {
    if (!this.thumbNavHistory || this.thumbNavHistory.length < 2) return null;

    const minAge = Math.max(80, (this.settings.navHoldTime ?? 200) * 0.55);
    let base = this.thumbNavHistory[0];

    for (const sample of this.thumbNavHistory) {
      if (now - sample.t >= minAge) {
        base = sample;
      } else {
        break;
      }
    }

    return base;
  }

  handleScrollDrag(palmPoint) {
    // 连续拖动模式：每帧根据手掌竖向位移直接驱动 scrollBy
    const now = performance.now();
    this.scrollActive = true;

    if (!this.scrollStartTime) {
      this.scrollStartTime = now;
      this.scrollAnchor = palmPoint;
      this.scrollLastY = palmPoint.y;
      this.scrollHistory = [{ t: now, y: palmPoint.y }];
      this.scrollSmoothedDelta = 0;
      return { gesture: "SCROLL_READY" };
    }

    // 双指入口已经有起手缓冲，这里只保留极短保护期。
    if (now - this.scrollStartTime < 20) {
      this.scrollLastY = palmPoint.y;
      this.scrollHistory.push({ t: now, y: palmPoint.y });
      while (this.scrollHistory.length && now - this.scrollHistory[0].t > 200) {
        this.scrollHistory.shift();
      }
      return { gesture: "SCROLL_READY" };
    }

    const dy = palmPoint.y - this.scrollLastY;
    this.scrollLastY = palmPoint.y;

    this.scrollHistory.push({ t: now, y: palmPoint.y });
    while (this.scrollHistory.length && now - this.scrollHistory[0].t > 200) {
      this.scrollHistory.shift();
    }

    const factor = this.settings.scrollFactor || 1500;
    // palm 向上 (dy<0) → 页面向下 (deltaY>0)
    const dead = this.settings.scrollDeadZone ?? 0.006;
    if (Math.abs(dy) <= dead) {
      this.scrollSmoothedDelta *= 0.55;
      return { gesture: "SCROLL_READY" };
    }

    const max = this.settings.scrollMaxPerFrame || 34;
    const smoothing = this.settings.scrollSmoothing ?? 0.28;
    const effectiveDy = dy - Math.sign(dy) * dead;
    const rawDelta = -effectiveDy * factor;
    const clampedDelta = Math.max(-max, Math.min(max, rawDelta));
    this.scrollSmoothedDelta =
      smoothing * clampedDelta + (1 - smoothing) * this.scrollSmoothedDelta;

    if (Math.abs(this.scrollSmoothedDelta) < 0.5) {
      return { gesture: "SCROLL_READY" };
    }
    return { gesture: "SCROLL", deltaY: this.scrollSmoothedDelta };
  }

  computeScrollVelocity() {
    // 用最近 ≤200 ms 的样本算速度（palm-y 每毫秒）
    if (!this.scrollHistory || this.scrollHistory.length < 2) return 0;
    const first = this.scrollHistory[0];
    const last = this.scrollHistory[this.scrollHistory.length - 1];
    const dt = last.t - first.t;
    if (dt <= 0) return 0;
    return (last.y - first.y) / dt;
  }

  handleScrollSwipe(palmPoint) {
    // "滚轮咔哒"模式：双指快速竖向甩动 → 翻一格固定像素
    const now = performance.now();
    if (!this.scrollStartTime) this.scrollStartTime = now;

    // 进入双指手势后先静默 100 ms，让手伸入位移不进入历史
    const settled = now - this.scrollStartTime >= 100;
    if (settled) {
      this.scrollHistory.push({ t: now, y: palmPoint.y });
      while (this.scrollHistory.length && now - this.scrollHistory[0].t > 500) {
        this.scrollHistory.shift();
      }
    }

    const cooldown = this.settings.scrollCooldown || 300;
    if (settled && now - this.lastScrollTime > cooldown) {
      const threshold = this.settings.scrollSwipeThreshold || 0.06;
      let direction = 0;
      let triggerDy = 0;
      for (const entry of this.scrollHistory) {
        const dt = now - entry.t;
        if (dt < 60 || dt > 400) continue;
        const dy = palmPoint.y - entry.y;
        // palm 向上甩 (dy 负) → 页面向下滚 (deltaY 正)
        if (dy < -threshold) { direction = 1; triggerDy = dy; break; }
        if (dy > threshold) { direction = -1; triggerDy = dy; break; }
      }
      if (direction !== 0) {
        console.log(`[scroll] fire dir=${direction} dy=${triggerDy.toFixed(3)} samples=${this.scrollHistory.length}`);
        this.lastScrollTime = now;
        this.scrollHistory = [];
        const step = this.settings.scrollFactor || 400;
        return { gesture: "SCROLL", deltaY: direction * step };
      }
    }

    // 调试：每 ~300ms 打印一次最大 dy 让你看到正在采样
    if (settled && this.scrollHistory.length >= 3 && Math.floor(now / 300) !== this._scrollDbgTick) {
      this._scrollDbgTick = Math.floor(now / 300);
      let maxDy = 0;
      for (const entry of this.scrollHistory) {
        const dt = now - entry.t;
        if (dt < 60 || dt > 400) continue;
        const dy = palmPoint.y - entry.y;
        if (Math.abs(dy) > Math.abs(maxDy)) maxDy = dy;
      }
      console.log(`[scroll] waiting palm.y=${palmPoint.y.toFixed(3)} maxDy=${maxDy.toFixed(3)} threshold=${(this.settings.scrollSwipeThreshold||0.06)}`);
    }

    return { gesture: "SCROLL_READY" };
  }

  handleScroll(palmPoint) {
    // 摇杆/油门模式：进入手势时记一个"中性锚点"，
    // 之后每帧根据手掌相对锚点的偏移持续输出滚动速度。
    if (!this.scrollAnchor) {
      this.scrollAnchor = { x: palmPoint.x, y: palmPoint.y };
      this.lastPalm = palmPoint;
      return { gesture: "SCROLL_READY" };
    }

    this.lastPalm = palmPoint;

    const offsetY = palmPoint.y - this.scrollAnchor.y;
    const dead = this.settings.scrollDeadZone;
    const mag = Math.abs(offsetY) - dead;

    if (mag <= 0) {
      return { gesture: "SCROLL_READY" };
    }

    // 线性映射：偏移越大滚得越快；用限速防止极端值
    const raw = Math.sign(offsetY) * mag * this.settings.scrollFactor;
    const max = this.settings.scrollMaxPerFrame || 80;
    const deltaY = Math.max(-max, Math.min(max, raw));

    return {
      gesture: "SCROLL",
      deltaY
    };
  }

  resetScrollState() {
    this.scrollAnchor = null;
    this.scrollHistory = [];
    this.scrollStartTime = 0;
    this.scrollLastY = 0;
    this.scrollSmoothedDelta = 0;
    this.scrollActive = false;
  }

  resetTwoFingerState() {
    this.twoFingerMode = null;
    this.twoFingerAnchor = null;
    this.twoFingerStartTime = 0;
    this.twoFingerHistory = [];
    this.twoFingerDirection = null;
    this.twoFingerStableFrames = 0;
  }

  resetThumbNavigationState(clearCooldown = true) {
    this.thumbNavStartTime = 0;
    this.thumbNavHistory = [];
    this.thumbNavDirection = null;
    this.thumbNavStableFrames = 0;
    this.thumbNavFired = false;
    if (clearCooldown) this.lastNavTime = 0;
  }

  resetNavigationState(clearCooldown = true) {
    this.navAnchor = null;
    this.navStartTime = 0;
    this.navFired = false;
    this.navDirection = null;
    this.navStableFrames = 0;
    if (clearCooldown) this.lastNavTime = 0;
  }

  resetGestureState() {
    this.cursorFilter.reset();
    this.palmFilter.reset();
    this.isPinching = false;
    this.pinchStartTime = 0;
    this.pinchStartPoint = null;
    this.pinchAnchorPoint = null;
    this.pinchClicked = false;
    this.lensActive = false;
    this.lensHoldStart = 0;
    this.resetNavigationState();
    this.resetThumbNavigationState();
    this.lastPalm = null;
    this.resetTwoFingerState();
    this.resetScrollState();
    this.shotStartTime = 0;
    this.shotHistory = [];
    this.shotFired = false;
    this.lastClickTime = 0;
  }
}
