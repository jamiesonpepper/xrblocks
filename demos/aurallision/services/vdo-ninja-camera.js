/**
 * vdo-ninja-camera.js
 * Headless WebRTC rear-camera receiver powered by `@vdoninja/sdk`.
 * Connects to any VDO.Ninja view URL, room link, or raw Stream ID and attaches
 * the remote video track to an offscreen `<video>` element so Gemini Live can
 * inspect rear-camera frames directly inside WebXR (Quest 3/3S, Galaxy XR, XREAL Aura)
 * with zero visible camera clutter and zero cross-origin iframe restrictions.
 */

import { VDONinjaSDK } from '@vdoninja/sdk';

const STORAGE_KEY_VDO_URL = 'aurallision_vdo_ninja_url';
const STORAGE_KEY_VDO_VIEWPORT = 'aurallision_vdo_viewport_prefs';

export const VDO_VIEWPORT_POSITIONS = [
  { id: 'top_left', label: 'Top Left' },
  { id: 'top_center', label: 'Top Center' },
  { id: 'top_right', label: 'Top Right' },
  { id: 'left_center', label: 'Left Center' },
  { id: 'right_center', label: 'Right Center' },
  { id: 'bottom_left', label: 'Bottom Left' },
  { id: 'bottom_center', label: 'Bottom Center' },
  { id: 'bottom_right', label: 'Bottom Right' },
];

const VALID_POSITION_IDS = new Set(VDO_VIEWPORT_POSITIONS.map((p) => p.id));

/**
 * Loads user preferences for the Rear VDO camera viewport:
 * - `hidden`: boolean (completely hides visual viewport while keeping offscreen AI capture active)
 * - `position`: one of the 8 anchor positions (defaults to `'top_right'`)
 * - `scale`: number in `[0.45, 1.50]` (defaults to `0.72` — compact non-impairing peripheral size)
 */
export function normalizeVdoViewportPrefs(raw = {}) {
  const position = VALID_POSITION_IDS.has(raw?.position)
    ? raw.position
    : 'top_right';
  const numScale = Number(raw?.scale);
  const scale = Number.isFinite(numScale)
    ? Math.min(1.5, Math.max(0.45, Math.round(numScale * 100) / 100))
    : 0.72;
  return {
    hidden: Boolean(raw?.hidden ?? false),
    position,
    scale,
  };
}

export function loadVdoViewportPrefs() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_VDO_VIEWPORT);
    if (raw) {
      return normalizeVdoViewportPrefs(JSON.parse(raw));
    }
  } catch {
    // Ignore storage restrictions
  }
  return normalizeVdoViewportPrefs();
}

export function saveVdoViewportPrefs(prefs) {
  const clean = normalizeVdoViewportPrefs(prefs);
  try {
    localStorage.setItem(STORAGE_KEY_VDO_VIEWPORT, JSON.stringify(clean));
  } catch {
    // Ignore storage restrictions
  }
  return clean;
}

export function getInitialVdoNinjaLink() {
  if (typeof window !== 'undefined') {
    const params = new URLSearchParams(window.location.search);
    const fromUrl = (params.get('vdo') || params.get('rearCam') || '').trim();
    if (fromUrl) return fromUrl;
  }
  try {
    return (localStorage.getItem(STORAGE_KEY_VDO_URL) || '').trim();
  } catch {
    return '';
  }
}

export function saveVdoNinjaLink(rawLink) {
  const cleaned = String(rawLink || '').trim();
  try {
    if (cleaned) {
      localStorage.setItem(STORAGE_KEY_VDO_URL, cleaned);
    } else {
      localStorage.removeItem(STORAGE_KEY_VDO_URL);
    }
  } catch {
    // Ignore storage restrictions
  }
  return cleaned;
}

export function clearSavedVdoNinjaLink() {
  saveVdoNinjaLink('');
}

/**
 * Parses a VDO.Ninja link (`https://vdo.ninja/?view=abc123&password=xyz`,
 * `?room=myroom`, `?push=abc123`, or a bare stream ID `abc123`) into SDK options.
 */
export function parseVdoNinjaInput(input) {
  const raw = String(input || '').trim();
  if (!raw) return null;

  // Bare stream ID (e.g. "myRearCam01")
  if (!raw.includes('://') && !raw.includes('?') && !raw.includes('&') && !raw.includes('/')) {
    const streamID = raw.replace(/[^\w-]/g, '');
    if (!streamID) return null;
    return {
      streamID,
      room: undefined,
      password: null, // null/undefined -> VDO.Ninja default encryption key
      host: 'wss://wss.vdo.ninja',
      salt: 'vdo.ninja',
    };
  }

  let url;
  try {
    url = new URL(raw.includes('://') ? raw : `https://${raw}`);
  } catch {
    return null;
  }

  // Support both standard ?query params and #hash params (e.g. vdo.ninja/#view=...)
  const searchStr =
    url.search && url.search.length > 1
      ? url.search
      : url.hash && url.hash.length > 1
        ? `?${url.hash.replace(/^#\/?\??/, '')}`
        : '';
  const params = new URLSearchParams(searchStr);
  // Support ?view=, ?v=, or forgive accidental ?push= paste by viewing that stream ID
  const rawView =
    params.get('view') ||
    params.get('v') ||
    params.get('streamid') ||
    params.get('push') ||
    '';
  const streamID = rawView
    .split(',')[0]
    .trim()
    .replace(/[^\w-]/g, '');

  const rawRoom = (params.get('room') || params.get('r') || '').trim();
  const room = rawRoom ? rawRoom.replace(/[^\w-]/g, '') : undefined;

  let password = null;
  const hasPassParam = params.has('password') || params.has('p');
  if (hasPassParam) {
    const pVal = (params.get('password') ?? params.get('p') ?? '').trim();
    if (pVal === 'false' || pVal === '0' || pVal === 'off') {
      password = false;
    } else if (pVal.length > 0) {
      password = pVal;
    }
  }

  let host = 'wss://wss.vdo.ninja';
  const wssParam = (params.get('wss') || params.get('host') || '').trim();
  if (wssParam) {
    host = wssParam.startsWith('wss://') || wssParam.startsWith('ws://')
      ? wssParam
      : `wss://${wssParam}`;
  }

  const salt = url.hostname && !url.hostname.includes('localhost')
    ? 'vdo.ninja'
    : 'vdo.ninja';

  if (!streamID && !room) {
    return null;
  }

  return {
    streamID: streamID || undefined,
    room,
    password,
    host,
    salt,
  };
}

export class VdoNinjaCameraService {
  constructor({
    videoElement = null,
    captureVideoElement = null,
    displayVideoElement = null,
    onStateChange,
  } = {}) {
    // Branch 1: Dedicated offscreen <video> for capturing JPEG frames sent to Gemini Live
    this.captureVideoEl = captureVideoElement || videoElement || null;
    // Branch 2: Dedicated <video> for live visual display (2D PiP & WebXR 3D VideoTexture)
    this.displayVideoEl = displayVideoElement || null;
    // Backwards-compatible alias
    this.videoEl = this.captureVideoEl;

    this.onStateChange = onStateChange || (() => {});
    this.vdo = null;
    this.autoStopHandle = null;
    this.captureStream = null;
    this.displayStream = null;
    this._readinessTimer = null;
    this.state = 'idle'; // idle | connecting | streaming | disconnected | error
    this.activeConfig = null;
  }

  /**
   * Returns whichever active VDO `<video>` element currently has decoded video frames ready
   * (`readyState >= 2 && videoWidth > 0`), preferring the dedicated capture branch.
   */
  getCaptureDrawable() {
    if (
      this.captureVideoEl &&
      this.captureVideoEl.srcObject &&
      this.captureVideoEl.readyState >= 2 &&
      this.captureVideoEl.videoWidth > 0
    ) {
      return this.captureVideoEl;
    }
    if (
      this.displayVideoEl &&
      this.displayVideoEl.srcObject &&
      this.displayVideoEl.readyState >= 2 &&
      this.displayVideoEl.videoWidth > 0
    ) {
      return this.displayVideoEl;
    }
    return null;
  }

  get isStreaming() {
    return Boolean(this.state === 'streaming' && this.getCaptureDrawable());
  }

  _setState(state, detail = '') {
    this.state = state;
    this.onStateChange({
      state,
      detail,
      isStreaming: this.state === 'streaming',
      streamID: this.activeConfig?.streamID || this.activeConfig?.room || '',
    });
  }

  async connect(rawLink) {
    await this.disconnect();

    const parsed = parseVdoNinjaInput(rawLink);
    if (!parsed) {
      if (String(rawLink || '').trim()) {
        this._setState(
          'error',
          'Invalid VDO.Ninja link. Use https://vdo.ninja/?view=YOUR_STREAM_ID or a stream ID.'
        );
      }
      return false;
    }

    this.activeConfig = parsed;
    this._setState(
      'connecting',
      `Connecting to VDO.Ninja rear camera (${parsed.streamID || parsed.room})...`
    );

    try {
      const sdkOptions = {
        host: parsed.host,
        salt: parsed.salt,
        label: 'Aurallision_Rear_Guardian',
      };
      if (parsed.room) sdkOptions.room = parsed.room;
      if (parsed.password === false) {
        sdkOptions.password = false;
      } else if (typeof parsed.password === 'string' && parsed.password.length > 0) {
        sdkOptions.password = parsed.password;
      }

      const vdo = new VDONinjaSDK(sdkOptions);
      this.vdo = vdo;

      vdo.addEventListener('track', (ev) => {
        const detail = ev?.detail || ev;
        const track = detail?.track;
        if (!track || track.kind !== 'video') return;

        // Split (tee) the incoming WebRTC video track into two independent MediaStreams:
        // 1) captureStream -> offscreen <video> dedicated to Gemini Live rear-camera analysis
        // 2) displayStream -> visible <video> / WebXR VideoTexture when HoH options are active
        const captureTrack = track;
        const displayTrack =
          this.displayVideoEl &&
          this.displayVideoEl !== this.captureVideoEl &&
          typeof track.clone === 'function'
            ? track.clone()
            : track;

        if (this.captureStream) {
          this.captureStream.getVideoTracks().forEach((t) => {
            if (t.id !== captureTrack.id) this.captureStream.removeTrack(t);
          });
        } else {
          this.captureStream = new MediaStream();
        }
        if (!this.captureStream.getVideoTracks().some((t) => t.id === captureTrack.id)) {
          this.captureStream.addTrack(captureTrack);
        }

        if (this.displayVideoEl && this.displayVideoEl !== this.captureVideoEl) {
          if (this.displayStream) {
            this.displayStream.getVideoTracks().forEach((t) => {
              if (t.id !== displayTrack.id) {
                this.displayStream.removeTrack(t);
                try {
                  t.stop();
                } catch {}
              }
            });
          } else {
            this.displayStream = new MediaStream();
          }
          if (!this.displayStream.getVideoTracks().some((t) => t.id === displayTrack.id)) {
            this.displayStream.addTrack(displayTrack);
          }
        } else {
          this.displayStream = this.captureStream;
        }

        const streamLabel = parsed.streamID || parsed.room || 'VDO.Ninja';
        const markStreamingWhenDecoded = () => {
          if (this.vdo !== vdo) return;
          const drawable = this.getCaptureDrawable();
          if (drawable) {
            if (this._readinessTimer) {
              clearInterval(this._readinessTimer);
              this._readinessTimer = null;
            }
            if (this.state !== 'streaming') {
              this._setState(
                'streaming',
                `Rear VDO.Ninja camera active (${streamLabel})`
              );
            }
          }
        };

        captureTrack.onended = () => {
          if (this.vdo === vdo) {
            this._setState('disconnected', 'VDO.Ninja rear camera stream ended.');
          }
        };

        const bindVideoBranch = (el, stream) => {
          if (!el || !stream) return;
          el.muted = true;
          el.playsInline = true;
          el.autoplay = true;
          el.srcObject = stream;
          el.onloadeddata = markStreamingWhenDecoded;
          el.onplaying = markStreamingWhenDecoded;
          el.oncanplay = markStreamingWhenDecoded;
          el.play()
            .then(markStreamingWhenDecoded)
            .catch(() => {});
        };

        bindVideoBranch(this.captureVideoEl, this.captureStream);
        if (this.displayVideoEl && this.displayVideoEl !== this.captureVideoEl) {
          bindVideoBranch(this.displayVideoEl, this.displayStream);
        }

        // Poll briefly until the first WebRTC keyframe finishes decoding (readyState >= 2)
        if (this._readinessTimer) clearInterval(this._readinessTimer);
        let checks = 0;
        this._readinessTimer = setInterval(() => {
          checks++;
          markStreamingWhenDecoded();
          if (this.state === 'streaming' || checks >= 60 || this.vdo !== vdo) {
            clearInterval(this._readinessTimer);
            this._readinessTimer = null;
          }
        }, 250);
      });

      vdo.addEventListener('disconnected', (ev) => {
        const detail = ev?.detail || {};
        if (!detail.intentional && this.vdo === vdo) {
          this._setState(
            detail.willReconnect ? 'connecting' : 'disconnected',
            detail.willReconnect
              ? 'VDO.Ninja signaling reconnecting...'
              : 'VDO.Ninja rear camera disconnected.'
          );
        }
      });

      if (parsed.streamID) {
        await vdo.quickView({
          streamID: parsed.streamID,
          room: parsed.room,
          password: parsed.password === null ? undefined : parsed.password,
          video: true,
          audio: false,
          label: 'Aurallision_Rear_Guardian',
        });
      } else if (parsed.room) {
        this.autoStopHandle = await vdo.autoConnect({
          room: parsed.room,
          password: parsed.password === null ? undefined : parsed.password,
          mode: 'full',
          view: { video: true, audio: false },
          label: 'Aurallision_Rear_Guardian',
        });
      }

      return true;
    } catch (err) {
      console.warn('[VdoNinjaCamera] Connection failed:', err);
      this._setState(
        'error',
        `Could not connect VDO.Ninja rear camera: ${err?.message || 'Signaling failed'}`
      );
      return false;
    }
  }

  async disconnect() {
    if (this.autoStopHandle?.stop) {
      try {
        this.autoStopHandle.stop();
      } catch {}
      this.autoStopHandle = null;
    }

    const prev = this.vdo;
    this.vdo = null;
    if (prev) {
      try {
        await prev.disconnect();
      } catch {}
    }

    if (this._readinessTimer) {
      clearInterval(this._readinessTimer);
      this._readinessTimer = null;
    }

    for (const stream of [this.captureStream, this.displayStream]) {
      if (stream) {
        stream.getTracks().forEach((t) => {
          try {
            t.stop();
          } catch {}
        });
      }
    }
    this.captureStream = null;
    this.displayStream = null;

    for (const el of [this.captureVideoEl, this.displayVideoEl]) {
      if (el) {
        el.onloadeddata = null;
        el.onplaying = null;
        el.oncanplay = null;
        el.srcObject = null;
      }
    }

    this.activeConfig = null;
    if (this.state !== 'idle') {
      this._setState('idle', '');
    }
  }
}
