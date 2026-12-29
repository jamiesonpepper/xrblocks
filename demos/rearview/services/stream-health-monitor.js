/**
 * stream-health-monitor.js
 * Safety-critical frozen-frame watchdog (> 500ms stale detection so a hung
 * WebRTC connection or stalled VDO.Ninja frame never masquerades as an empty
 * space behind the user) + GPU-matching optical mirror & 90-degree mount
 * rotation UV math.
 */

export const StreamHealthState = Object.freeze({
  IDLE: 'idle',
  PROMPTING: 'prompting',
  WAITING: 'waiting',
  LIVE: 'live',
  STALE: 'stale',
  DISCONNECTED: 'disconnected',
  SHUTTER_PAUSED: 'shutter_paused',
  ERROR: 'error',
});

/**
 * Normalizes physical camera rotation angle to 0, 90, 180, or 270 degrees.
 * @param {number} deg
 * @returns {0|90|180|270}
 */
export function normalizeRotationDeg(deg) {
  const n = (((Number(deg) || 0) % 360) + 360) % 360;
  if (n === 90 || n === 180 || n === 270) return n;
  return 0;
}

/**
 * Computes effective display aspect ratio and shader uniform values for a
 * rear-facing camera given horizontal mirror state and 90-degree mount rotation.
 * @param {{
 *   mirrorHorizontal?: boolean,
 *   rotationDeg?: number,
 *   videoWidth?: number,
 *   videoHeight?: number,
 * }} [params]
 */
export function computeMirrorTransform(params = {}) {
  const mirrorHorizontal = params.mirrorHorizontal !== false;
  const rotationDeg = normalizeRotationDeg(params.rotationDeg ?? 0);
  const w = Number(params.videoWidth) > 0 ? Number(params.videoWidth) : 1280;
  const h = Number(params.videoHeight) > 0 ? Number(params.videoHeight) : 720;

  const quarterTurns = rotationDeg / 90;
  const isPortraitSwap = quarterTurns === 1 || quarterTurns === 3;
  const effectiveAspectRatio = isPortraitSwap ? h / w : w / h;

  return {
    mirrorHorizontal,
    rotationDeg,
    quarterTurns,
    isPortraitSwap,
    effectiveAspectRatio,
  };
}

/**
 * Maps screen UV coordinates `(screenU, screenV)` in `[0, 1]` to camera sensor
 * UV coordinates `(u, v)`. Applies screen-space horizontal mirror FIRST so
 * left-behind-user ALWAYS renders on the left side of the rearview window
 * regardless of physical 0/90/180/270 camera clip orientation.
 * @param {number} screenU
 * @param {number} screenV
 * @param {{mirrorHorizontal?: boolean, rotationDeg?: number}} [options]
 */
export function transformMirrorUv(screenU, screenV, options = {}) {
  const mirrorHorizontal = options.mirrorHorizontal !== false;
  const rotationDeg = normalizeRotationDeg(options.rotationDeg ?? 0);

  const u1 = mirrorHorizontal ? 1.0 - screenU : screenU;
  const v1 = screenV;

  switch (rotationDeg) {
    case 90:
      return {u: v1, v: 1.0 - u1};
    case 180:
      return {u: 1.0 - u1, v: 1.0 - v1};
    case 270:
      return {u: 1.0 - v1, v: u1};
    case 0:
    default:
      return {u: u1, v: v1};
  }
}

export class StreamHealthMonitor {
  /**
   * @param {{
   *   staleThresholdMs?: number,
   *   startupGraceMs?: number,
   * }} [options]
   */
  constructor(options = {}) {
    this.staleThresholdMs = options.staleThresholdMs ?? 500;
    this.startupGraceMs = options.startupGraceMs ?? 1200;

    this.state = StreamHealthState.IDLE;
    this.streamStartedAtMs = null;
    this.lastFrameAtMs = null;
    this.fps = 0;
    this.isTrackMuted = false;
    this.errorMessage = '';

    this._videoEl = null;
    this._track = null;
    this._lastVideoCurrentTime = -1;
    this._rvfcHandle = null;
    this._boundEnded = () => this.notifyTrackEnded();
    this._boundMute = () => {
      this.isTrackMuted = true;
    };
    this._boundUnmute = () => {
      this.isTrackMuted = false;
      this.notifyFrame(
        typeof performance !== 'undefined' ? performance.now() : Date.now()
      );
    };
  }

  notifyPrompting() {
    this.state = StreamHealthState.PROMPTING;
    this.errorMessage = '';
  }

  notifyWaiting(message = '') {
    this._detachDomListeners();
    this.state = StreamHealthState.WAITING;
    this.errorMessage = message;
    this.fps = 0;
    this.lastFrameAtMs = null;
  }

  notifyStreamStarted(
    nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now()
  ) {
    this.state = StreamHealthState.LIVE;
    this.streamStartedAtMs = nowMs;
    this.lastFrameAtMs = null;
    this.isTrackMuted = false;
    this.errorMessage = '';
  }

  notifyFrame(
    nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now()
  ) {
    if (
      this.state === StreamHealthState.SHUTTER_PAUSED ||
      this.state === StreamHealthState.DISCONNECTED
    ) {
      return;
    }
    if (this.lastFrameAtMs !== null && nowMs > this.lastFrameAtMs) {
      const instantFps = 1000 / (nowMs - this.lastFrameAtMs);
      if (instantFps > 0 && instantFps <= 240) {
        this.fps =
          this.fps > 0 ? this.fps * 0.8 + instantFps * 0.2 : instantFps;
      }
    }
    this.lastFrameAtMs = nowMs;
    if (!this.isTrackMuted) {
      this.state = StreamHealthState.LIVE;
    }
  }

  notifyTrackEnded() {
    this.state = StreamHealthState.DISCONNECTED;
    this.fps = 0;
  }

  notifyShutterPaused() {
    this._detachDomListeners();
    this.state = StreamHealthState.SHUTTER_PAUSED;
    this.fps = 0;
    this.lastFrameAtMs = null;
  }

  notifyError(message = 'Camera unavailable') {
    this._detachDomListeners();
    this.state = StreamHealthState.ERROR;
    this.errorMessage = message;
    this.fps = 0;
  }

  /**
   * Attaches live frame and track listeners to a browser `<video>` element and
   * `MediaStream`.
   * @param {{videoElement?: HTMLVideoElement|null, mediaStream?: MediaStream|null}} params
   */
  attachMedia({videoElement = null, mediaStream = null} = {}) {
    this._detachDomListeners();
    const now =
      typeof performance !== 'undefined' ? performance.now() : Date.now();
    this.notifyStreamStarted(now);

    this._videoEl = videoElement;
    this._lastVideoCurrentTime = -1;

    const track = mediaStream?.getVideoTracks?.()?.[0] || null;
    if (track) {
      this._track = track;
      this.isTrackMuted = Boolean(track.muted);
      track.addEventListener?.('ended', this._boundEnded);
      track.addEventListener?.('mute', this._boundMute);
      track.addEventListener?.('unmute', this._boundUnmute);
    }

    if (
      this._videoEl &&
      typeof this._videoEl.requestVideoFrameCallback === 'function'
    ) {
      const onFrame = () => {
        if (!this._videoEl) return;
        this.notifyFrame(
          typeof performance !== 'undefined' ? performance.now() : Date.now()
        );
        this._rvfcHandle = this._videoEl.requestVideoFrameCallback(onFrame);
      };
      this._rvfcHandle = this._videoEl.requestVideoFrameCallback(onFrame);
    }
  }

  _detachDomListeners() {
    if (
      this._videoEl &&
      this._rvfcHandle !== null &&
      typeof this._videoEl.cancelVideoFrameCallback === 'function'
    ) {
      this._videoEl.cancelVideoFrameCallback(this._rvfcHandle);
    }
    this._rvfcHandle = null;

    if (this._track) {
      this._track.removeEventListener?.('ended', this._boundEnded);
      this._track.removeEventListener?.('mute', this._boundMute);
      this._track.removeEventListener?.('unmute', this._boundUnmute);
    }
    this._track = null;
    this._videoEl = null;
  }

  /**
   * Evaluates stream freshness at `nowMs` (called every XR render frame).
   * @param {number} [nowMs]
   */
  evaluate(
    nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now()
  ) {
    if (this._track && this._track.readyState === 'ended') {
      this.state = StreamHealthState.DISCONNECTED;
    }

    if (
      this._videoEl &&
      this._videoEl.readyState >= 2 &&
      typeof this._videoEl.currentTime === 'number' &&
      this._videoEl.currentTime !== this._lastVideoCurrentTime
    ) {
      this._lastVideoCurrentTime = this._videoEl.currentTime;
      this.notifyFrame(nowMs);
    }

    if (this.state === StreamHealthState.SHUTTER_PAUSED) {
      return {
        state: StreamHealthState.SHUTTER_PAUSED,
        isStale: false,
        fps: 0,
        ageMs: 0,
      };
    }

    if (this.state === StreamHealthState.DISCONNECTED) {
      return {
        state: StreamHealthState.DISCONNECTED,
        isStale: true,
        fps: 0,
        ageMs:
          this.lastFrameAtMs !== null
            ? Math.max(0, nowMs - this.lastFrameAtMs)
            : 0,
      };
    }

    if (
      this.state === StreamHealthState.IDLE ||
      this.state === StreamHealthState.PROMPTING ||
      this.state === StreamHealthState.WAITING ||
      this.state === StreamHealthState.ERROR
    ) {
      return {
        state: this.state,
        isStale: false,
        fps: 0,
        ageMs: 0,
        errorMessage: this.errorMessage,
      };
    }

    if (this.isTrackMuted) {
      this.state = StreamHealthState.STALE;
      return {
        state: StreamHealthState.STALE,
        isStale: true,
        fps: 0,
        ageMs:
          this.lastFrameAtMs !== null
            ? Math.max(0, nowMs - this.lastFrameAtMs)
            : 0,
      };
    }

    if (this.lastFrameAtMs !== null) {
      const ageMs = Math.max(0, nowMs - this.lastFrameAtMs);
      const isStale = ageMs > this.staleThresholdMs;
      this.state = isStale ? StreamHealthState.STALE : StreamHealthState.LIVE;
      return {
        state: this.state,
        isStale,
        fps: isStale ? 0 : Math.round(this.fps),
        ageMs,
      };
    }

    const startupAge =
      this.streamStartedAtMs !== null
        ? Math.max(0, nowMs - this.streamStartedAtMs)
        : 0;
    const startupStale = startupAge > this.startupGraceMs;
    this.state = startupStale
      ? StreamHealthState.STALE
      : StreamHealthState.LIVE;
    return {
      state: this.state,
      isStale: startupStale,
      fps: 0,
      ageMs: startupAge,
    };
  }

  dispose() {
    this._detachDomListeners();
  }
}
