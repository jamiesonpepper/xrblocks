/**
 * vdo-ninja-camera.js
 * Headless WebRTC rear-camera receiver powered by `@vdoninja/sdk`.
 * Connects to any VDO.Ninja view URL, room link, or raw Stream ID, keeps fast
 * 5-second WebRTC view retries active if the phone publisher connects after Aurallision,
 * and splits the incoming video into:
 *   1) `displayVideoEl` (`#vdo-display-feed`) for 2D PiP & 3D WebXR HUD rendering
 *   2) `captureVideoEl` (`#vdo-camera-feed`) for Gemini Live & Local WebAI analysis
 * with automatic cross-fallback so hardware-limited XR browsers never stall.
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
 * Normalizes user preferences for the Rear VDO camera viewport:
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
 * `?room=myroom`, `?push=abc123`, `rtc.ninja/?v=...`, or a bare stream ID `abc123`)
 * into normalized `@vdoninja/sdk` connection options.
 */
export function parseVdoNinjaInput(input) {
  let raw = String(input || '').trim();
  if (!raw) return null;

  // If user pasted surrounding text (e.g. "View link: https://vdo.ninja/?view=xyz"), extract the URL
  const embeddedUrlMatch = raw.match(/https?:\/\/[^\s"'<>]+/i);
  if (embeddedUrlMatch) {
    raw = embeddedUrlMatch[0];
  } else {
    raw = raw.replace(/^["']+|["']+$/g, '').trim();
  }
  if (!raw) return null;

  // Bare stream ID (e.g. "myRearCam01")
  if (!raw.includes('://') && !raw.includes('?') && !raw.includes('&') && !raw.includes('/')) {
    const streamID = raw.replace(/[\W]+/g, '_');
    if (!streamID) return null;
    return {
      streamID,
      room: undefined,
      password: null, // null/undefined -> VDO.Ninja default encryption key
      hasHashWithoutPassword: false,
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

  // Match all VDO.Ninja view/stream query parameter aliases (including accidental ?push= paste)
  const rawView =
    params.get('view') ||
    params.get('v') ||
    params.get('V') ||
    params.get('streamid') ||
    params.get('streamID') ||
    params.get('pull') ||
    params.get('permaid') ||
    params.get('push') ||
    '';
  const streamID = rawView
    .split(',')[0]
    .trim()
    .replace(/[\W]+/g, '_');

  const rawRoom = (params.get('room') || params.get('r') || '').trim();
  const room = rawRoom ? rawRoom.replace(/[\W]+/g, '_') : undefined;

  let password = null;
  const hasPassParam =
    params.has('password') ||
    params.has('pass') ||
    params.has('pw') ||
    params.has('p');
  if (hasPassParam) {
    const pRaw =
      params.get('password') ??
      params.get('pass') ??
      params.get('pw') ??
      params.get('p') ??
      '';
    let pVal = String(pRaw).trim();
    try {
      pVal = decodeURIComponent(pVal);
    } catch {}
    if (pVal === 'false' || pVal === '0' || pVal === 'off') {
      password = false;
    } else if (pVal.length > 0) {
      password = pVal;
    }
  }

  const hasHashParam = Boolean(
    (params.get('hash') || params.get('crc') || params.get('check') || '').trim()
  );
  const hasHashWithoutPassword = Boolean(hasHashParam && !hasPassParam);

  const hostname = (url.hostname || '').toLowerCase();
  let defaultHost = 'wss://wss.vdo.ninja';
  let defaultSalt = 'vdo.ninja';
  if (hostname.endsWith('rtc.ninja')) {
    defaultHost = 'wss://wss.rtc.ninja';
    defaultSalt = 'rtc.ninja';
  } else if (hostname.endsWith('obs.ninja')) {
    defaultSalt = 'obs.ninja';
  }

  let host = defaultHost;
  const wssParam = (params.get('wss') || params.get('host') || '').trim();
  if (wssParam) {
    host =
      wssParam.startsWith('wss://') || wssParam.startsWith('ws://')
        ? wssParam
        : `wss://${wssParam}`;
  }

  const saltParam = (params.get('salt') || '').trim();
  const salt = saltParam || defaultSalt;

  if (!streamID && !room) {
    return null;
  }

  return {
    streamID: streamID || undefined,
    room,
    password,
    hasHashWithoutPassword,
    host,
    salt,
  };
}

function isVideoDecoded(el) {
  return Boolean(
    el &&
      el.srcObject &&
      el.readyState >= 2 &&
      el.videoWidth > 0 &&
      el.videoHeight > 0
  );
}

export class VdoNinjaCameraService {
  constructor({
    videoElement = null,
    captureVideoElement = null,
    displayVideoElement = null,
    onStateChange,
  } = {}) {
    // Branch 1: Dedicated offscreen <video> for capturing frames sent to Gemini Live & Local WebAI
    this.captureVideoEl = captureVideoElement || videoElement || null;
    // Branch 2: Primary visual <video> for live 2D PiP & WebXR 3D HUD canvas rendering
    this.displayVideoEl = displayVideoElement || null;
    // Backwards-compatible alias
    this.videoEl = this.captureVideoEl;

    this.onStateChange = onStateChange || (() => {});
    this.vdo = null;
    this.autoStopHandle = null;
    this.captureStream = null;
    this.displayStream = null;
    this._readinessTimer = null;
    this._viewRetryLoop = null;
    this._activeLinkKey = '';
    this.state = 'idle'; // idle | connecting | streaming | disconnected | error
    this.activeConfig = null;
  }

  /**
   * Returns the best decoded `<video>` element for AI frame capture (`captureVideoEl` first,
   * seamlessly falling back to `displayVideoEl`).
   */
  getCaptureDrawable() {
    if (isVideoDecoded(this.captureVideoEl)) return this.captureVideoEl;
    if (isVideoDecoded(this.displayVideoEl)) return this.displayVideoEl;
    return null;
  }

  /**
   * Returns the best decoded `<video>` element for visual display (`displayVideoEl` first,
   * seamlessly falling back to `captureVideoEl`).
   */
  getDisplayDrawable() {
    if (isVideoDecoded(this.displayVideoEl)) return this.displayVideoEl;
    if (isVideoDecoded(this.captureVideoEl)) return this.captureVideoEl;
    return null;
  }

  get isStreaming() {
    return Boolean(this.state === 'streaming' && this.getDisplayDrawable());
  }

  /**
   * Ensures both `<video>` elements resume playback (useful inside user click/tap gestures).
   */
  resumePlayback() {
    for (const el of [this.displayVideoEl, this.captureVideoEl]) {
      if (el && el.srcObject && el.paused) {
        el.muted = true;
        el.playsInline = true;
        el.play().catch(() => {});
      }
    }
  }

  /**
   * Connects if `rawLink` changed or if the current connection is idle/disconnected/errored.
   */
  async ensureConnected(rawLink) {
    const trimmed = String(rawLink || '').trim();
    if (!trimmed) {
      if (this.state !== 'idle') {
        await this.disconnect();
      }
      return false;
    }
    if (
      trimmed === this._activeLinkKey &&
      this.vdo &&
      (this.state === 'streaming' || this.state === 'connecting')
    ) {
      this.resumePlayback();
      return true;
    }
    return this.connect(trimmed);
  }

  _setState(state, detail = '') {
    this.state = state;
    this.onStateChange({
      state,
      detail,
      isStreaming: this.state === 'streaming',
      streamID: this.activeConfig?.streamID || this.activeConfig?.room || '',
      hasHashWithoutPassword: Boolean(this.activeConfig?.hasHashWithoutPassword),
    });
  }

  async connect(rawLink) {
    await this.disconnect();

    const trimmed = String(rawLink || '').trim();
    const parsed = parseVdoNinjaInput(trimmed);
    if (!parsed) {
      if (trimmed) {
        this._setState(
          'error',
          'Invalid VDO.Ninja link. Paste https://vdo.ninja/?view=YOUR_STREAM_ID or a bare Stream ID.'
        );
      }
      return false;
    }

    this._activeLinkKey = trimmed;
    this.activeConfig = parsed;
    const targetName = parsed.streamID || parsed.room || 'stream';
    const pwHint = parsed.hasHashWithoutPassword
      ? ' (link has &hash= — add &password=YOUR_PW if publisher set a password)'
      : '';
    this._setState(
      'connecting',
      `Connecting to VDO.Ninja (${targetName})...${pwHint}`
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
      // Override SDK's default 15-minute (900,000 ms) retry delay to 4 seconds
      vdo._viewRetryInterval = 4000;
      this.vdo = vdo;

      const handleIncomingVideoTrack = (track, incomingStreams = []) => {
        if (!track || track.kind !== 'video' || this.vdo !== vdo) return;

        // Attach the primary remote track directly to `displayVideoEl` so the visual
        // viewport never suffers mobile/XR hardware decoder starvation from cloned tracks,
        // and split a cloned track to `captureVideoEl` for independent AI frame capture.
        const primaryEl = this.displayVideoEl || this.captureVideoEl;
        const secondaryEl =
          this.displayVideoEl &&
          this.captureVideoEl &&
          this.displayVideoEl !== this.captureVideoEl
            ? this.captureVideoEl
            : null;

        const remoteStream =
          Array.isArray(incomingStreams) && incomingStreams[0] instanceof MediaStream
            ? incomingStreams[0]
            : null;

        if (remoteStream && remoteStream.getVideoTracks().some((t) => t.id === track.id)) {
          this.displayStream = remoteStream;
        } else {
          if (this.displayStream) {
            this.displayStream.getVideoTracks().forEach((t) => {
              if (t.id !== track.id) this.displayStream.removeTrack(t);
            });
          } else {
            this.displayStream = new MediaStream();
          }
          if (!this.displayStream.getVideoTracks().some((t) => t.id === track.id)) {
            this.displayStream.addTrack(track);
          }
        }

        if (secondaryEl) {
          let clonedTrack = track;
          if (typeof track.clone === 'function') {
            try {
              clonedTrack = track.clone();
            } catch {
              clonedTrack = track;
            }
          }
          if (this.captureStream && this.captureStream !== this.displayStream) {
            this.captureStream.getVideoTracks().forEach((t) => {
              if (t.id !== clonedTrack.id) {
                this.captureStream.removeTrack(t);
                if (t !== track) {
                  try {
                    t.stop();
                  } catch {}
                }
              }
            });
          } else {
            this.captureStream = new MediaStream();
          }
          if (!this.captureStream.getVideoTracks().some((t) => t.id === clonedTrack.id)) {
            this.captureStream.addTrack(clonedTrack);
          }
        } else {
          this.captureStream = this.displayStream;
        }

        const streamLabel = parsed.streamID || parsed.room || 'VDO.Ninja';
        const markStreamingWhenDecoded = () => {
          if (this.vdo !== vdo) return;
          if (this.getDisplayDrawable() || this.getCaptureDrawable()) {
            if (this._readinessTimer) {
              clearInterval(this._readinessTimer);
              this._readinessTimer = null;
            }
            if (this.state !== 'streaming') {
              this._setState(
                'streaming',
                `Rear VDO.Ninja live (${streamLabel})`
              );
            }
          }
        };

        const bindVideoBranch = (el, stream) => {
          if (!el || !stream) return;
          el.muted = true;
          el.defaultMuted = true;
          el.playsInline = true;
          el.autoplay = true;
          el.setAttribute('playsinline', '');
          el.setAttribute('muted', '');
          if (el.srcObject !== stream) {
            el.srcObject = stream;
          }
          el.onloadedmetadata = () => {
            el.play().then(markStreamingWhenDecoded).catch(() => {});
          };
          el.onloadeddata = markStreamingWhenDecoded;
          el.onplaying = markStreamingWhenDecoded;
          el.oncanplay = markStreamingWhenDecoded;
          el.play()
            .then(markStreamingWhenDecoded)
            .catch(() => {});
        };

        bindVideoBranch(primaryEl, this.displayStream);
        if (secondaryEl) {
          bindVideoBranch(secondaryEl, this.captureStream);
        }

        // WebRTC `ontrack` often fires while `track.muted === true` before the first keyframe arrives;
        // re-trigger `.play()` immediately on `unmute` so mobile & WebXR decoders never stall.
        track.onunmute = () => {
          if (this.vdo !== vdo) return;
          this.resumePlayback();
          markStreamingWhenDecoded();
        };

        track.onended = () => {
          if (this.vdo === vdo) {
            this._setState(
              'connecting',
              `VDO.Ninja stream paused or ended — waiting for ${streamLabel}...`
            );
          }
        };

        if (this._readinessTimer) clearInterval(this._readinessTimer);
        let checks = 0;
        this._readinessTimer = setInterval(() => {
          checks++;
          this.resumePlayback();
          markStreamingWhenDecoded();
          if (this.state === 'streaming' || checks >= 80 || this.vdo !== vdo) {
            clearInterval(this._readinessTimer);
            this._readinessTimer = null;
          }
        }, 250);
      };

      vdo.addEventListener('track', (ev) => {
        const detail = ev?.detail || ev;
        handleIncomingVideoTrack(detail?.track, detail?.streams);
      });

      // Fallback listener if SDK emits `stream` / `remoteStream` event variants
      vdo.addEventListener('stream', (ev) => {
        const detail = ev?.detail || ev;
        const stream = detail?.stream;
        const vidTrack = stream?.getVideoTracks?.()?.[0];
        if (vidTrack) {
          handleIncomingVideoTrack(vidTrack, [stream]);
        }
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
        // Start persistent 5-second retry loop whenever publisher isn't streaming yet
        this._startFastViewRetryLoop(vdo, parsed);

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

  _startFastViewRetryLoop(vdo, parsed) {
    if (this._viewRetryLoop) {
      clearInterval(this._viewRetryLoop);
      this._viewRetryLoop = null;
    }
    this._viewRetryLoop = setInterval(() => {
      if (this.vdo !== vdo) {
        clearInterval(this._viewRetryLoop);
        this._viewRetryLoop = null;
        return;
      }
      if (this.getDisplayDrawable() || this.getCaptureDrawable()) {
        return;
      }
      if (!vdo.state?.connected) return;

      // Check if an active peer connection already has live receivers
      let hasLiveViewerConn = false;
      if (vdo.connections instanceof Map) {
        for (const [, conns] of vdo.connections) {
          const pc = conns?.viewer?.pc;
          if (
            pc &&
            (pc.connectionState === 'connected' || pc.connectionState === 'connecting')
          ) {
            hasLiveViewerConn = true;
            break;
          }
        }
      }
      if (!hasLiveViewerConn && parsed.streamID) {
        vdo
          .view(parsed.streamID, {
            video: true,
            audio: false,
            label: 'Aurallision_Rear_Guardian',
          })
          .catch(() => {});
      }
    }, 5500);
  }

  async disconnect() {
    this._activeLinkKey = '';
    if (this._viewRetryLoop) {
      clearInterval(this._viewRetryLoop);
      this._viewRetryLoop = null;
    }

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

    const seenStreams = new Set();
    for (const stream of [this.captureStream, this.displayStream]) {
      if (stream && !seenStreams.has(stream)) {
        seenStreams.add(stream);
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
        el.onloadedmetadata = null;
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
