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

  const params = url.searchParams;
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
  constructor({ videoElement, onStateChange } = {}) {
    this.videoEl = videoElement || null;
    this.onStateChange = onStateChange || (() => {});
    this.vdo = null;
    this.autoStopHandle = null;
    this.mediaStream = null;
    this.state = 'idle'; // idle | connecting | streaming | disconnected | error
    this.activeConfig = null;
  }

  get isStreaming() {
    return Boolean(
      this.state === 'streaming' &&
        this.videoEl &&
        this.videoEl.srcObject &&
        this.videoEl.readyState >= 2
    );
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

        if (!this.mediaStream) {
          this.mediaStream = new MediaStream();
        }
        // Replace old video tracks if publisher renegotiates
        for (const existing of this.mediaStream.getVideoTracks()) {
          if (existing.id !== track.id) {
            this.mediaStream.removeTrack(existing);
          }
        }
        this.mediaStream.addTrack(track);

        track.onended = () => {
          if (this.vdo === vdo) {
            this._setState('disconnected', 'VDO.Ninja rear camera stream ended.');
          }
        };

        if (this.videoEl) {
          this.videoEl.srcObject = this.mediaStream;
          this.videoEl.onloadedmetadata = () => {
            this.videoEl.play().catch(() => {});
            this._setState(
              'streaming',
              `Rear VDO.Ninja camera active (${parsed.streamID || parsed.room})`
            );
          };
          this.videoEl.play().then(() => {
            if (this.videoEl.readyState >= 2) {
              this._setState(
                'streaming',
                `Rear VDO.Ninja camera active (${parsed.streamID || parsed.room})`
              );
            }
          }).catch(() => {});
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

    if (this.mediaStream) {
      this.mediaStream.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {}
      });
      this.mediaStream = null;
    }

    if (this.videoEl) {
      this.videoEl.srcObject = null;
    }

    this.activeConfig = null;
    if (this.state !== 'idle') {
      this._setState('idle', '');
    }
  }
}
