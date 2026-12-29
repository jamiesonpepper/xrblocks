/**
 * vdo-ninja-manager.js
 * Parses VDO.Ninja view links, room links, and stream IDs, and manages direct
 * P2P WebRTC video reception via the official `@vdoninja/sdk` (`VDONinjaSDK`)
 * with `salt: 'vdo.ninja'` — binding incoming WebRTC `MediaStreamTrack`s
 * directly to a `<video>` element -> `THREE.VideoTexture` inside WebXR with
 * zero `<iframe>` cross-origin restrictions.
 */

const BARE_STREAM_ID_REGEX = /^[A-Za-z0-9_-]{1,64}$/;
const PASSWORD_PARAM_KEYS = ['password', 'pw', 'p'];
const LAUNCH_LINK_KEYS = [
  'vdo',
  'vdourl',
  'vdoninjalink',
  'stream',
  'link',
  'url',
];
const DIRECT_VDO_TRIGGER_KEYS = ['view', 'v', 'streamid', 'room', 'r', 'push'];
const PASSTHROUGH_VDO_KEYS = [
  'view',
  'v',
  'streamid',
  's',
  'push',
  'room',
  'r',
  'password',
  'pw',
  'p',
  'wss',
  'wss2',
  'host',
  'hash',
  'nopassword',
  'scene',
];

function hasParamCI(params, targetName) {
  const lower = targetName.toLowerCase();
  for (const key of params.keys()) {
    if (key.toLowerCase() === lower) return true;
  }
  return false;
}

function findEntryCI(params, candidateNames) {
  const lowerSet = new Set(candidateNames.map((n) => n.toLowerCase()));
  for (const [key, value] of params.entries()) {
    if (lowerSet.has(key.toLowerCase()) && value && value.trim()) {
      return {key, value};
    }
  }
  return null;
}

function deleteParamsCI(params, candidateNames) {
  const lowerSet = new Set(candidateNames.map((n) => n.toLowerCase()));
  let deleted = false;
  for (const key of [...params.keys()]) {
    if (lowerSet.has(key.toLowerCase())) {
      params.delete(key);
      deleted = true;
    }
  }
  return deleted;
}

/**
 * Extracts a VDO.Ninja stream URL, room link, or stream ID passed via the host
 * page's URL query string (`?vdo=`, `?url=`, `?link=`, `?stream=`, or direct
 * `?view=` / `?room=`), gracefully reassembling unencoded nested VDO.Ninja
 * `&` parameters and producing a password-scrubbed query string for
 * `history.replaceState`.
 * @param {string|unknown} searchString
 */
export function extractVdoLaunchParams(searchString) {
  if (typeof searchString !== 'string') return null;
  const trimmed = searchString.trim();
  const rawQuery = trimmed.startsWith('?') ? trimmed.slice(1) : trimmed;
  if (!rawQuery) return null;

  const outerParams = new URLSearchParams(rawQuery);
  const launchEntry = findEntryCI(outerParams, LAUNCH_LINK_KEYS);

  if (launchEntry) {
    const primaryKey = launchEntry.key;
    const primaryVal = launchEntry.value.trim();
    const urlCandidate = /^https?:\/\//i.test(primaryVal)
      ? primaryVal
      : /^[a-z0-9.-]+\.[a-z]{2,}\//i.test(primaryVal)
        ? `https://${primaryVal}`
        : null;

    if (urlCandidate) {
      try {
        const innerUrl = new URL(urlCandidate);
        for (const [k, v] of outerParams.entries()) {
          if (k.toLowerCase() === primaryKey.toLowerCase()) continue;
          if (
            PASSTHROUGH_VDO_KEYS.includes(k.toLowerCase()) &&
            !hasParamCI(innerUrl.searchParams, k)
          ) {
            innerUrl.searchParams.set(k, v);
          }
        }

        const rawInput = innerUrl.toString();
        const hadInnerPwd = PASSWORD_PARAM_KEYS.some((p) =>
          hasParamCI(innerUrl.searchParams, p)
        );
        const cleanOuter = new URLSearchParams(outerParams);
        const hadOuterPwd = deleteParamsCI(cleanOuter, PASSWORD_PARAM_KEYS);
        for (const key of [...cleanOuter.keys()]) {
          if (
            key.toLowerCase() !== primaryKey.toLowerCase() &&
            PASSTHROUGH_VDO_KEYS.includes(key.toLowerCase())
          ) {
            cleanOuter.delete(key);
          }
        }

        const sanitizedInner = sanitizeVdoLinkForStorage(rawInput);
        if (sanitizedInner) {
          cleanOuter.set(primaryKey, sanitizedInner);
        }
        const qs = cleanOuter.toString();

        return {
          rawInput,
          explicitPassword: '',
          hadPasswordInUrl: hadInnerPwd || hadOuterPwd,
          sanitizedSearch: qs ? `?${qs}` : '',
        };
      } catch {
        // Fall through to non-URL handling so parseVdoNinjaInput surfaces a clean error
      }
    }

    const extraVdoKeys = [
      'room',
      'r',
      'wss',
      'wss2',
      'host',
      'hash',
      'nopassword',
    ];
    if (
      BARE_STREAM_ID_REGEX.test(primaryVal) &&
      findEntryCI(outerParams, extraVdoKeys)
    ) {
      const synthUrl = new URL('https://vdo.ninja/');
      synthUrl.searchParams.set('view', primaryVal);
      for (const [k, v] of outerParams.entries()) {
        if (PASSTHROUGH_VDO_KEYS.includes(k.toLowerCase())) {
          synthUrl.searchParams.set(k, v);
        }
      }
      const cleanOuter = new URLSearchParams(outerParams);
      const hadOuterPwd = deleteParamsCI(cleanOuter, PASSWORD_PARAM_KEYS);
      const qs = cleanOuter.toString();
      return {
        rawInput: synthUrl.toString(),
        explicitPassword: '',
        hadPasswordInUrl: hadOuterPwd,
        sanitizedSearch: qs ? `?${qs}` : '',
      };
    }

    const pwdEntry = findEntryCI(outerParams, PASSWORD_PARAM_KEYS);
    const cleanOuter = new URLSearchParams(outerParams);
    const hadOuterPwd = deleteParamsCI(cleanOuter, PASSWORD_PARAM_KEYS);
    const qs = cleanOuter.toString();

    return {
      rawInput: primaryVal,
      explicitPassword: pwdEntry ? pwdEntry.value.trim() : '',
      hadPasswordInUrl: hadOuterPwd,
      sanitizedSearch: qs ? `?${qs}` : '',
    };
  }

  if (findEntryCI(outerParams, DIRECT_VDO_TRIGGER_KEYS)) {
    const synthUrl = new URL('https://vdo.ninja/');
    for (const [k, v] of outerParams.entries()) {
      if (PASSTHROUGH_VDO_KEYS.includes(k.toLowerCase())) {
        synthUrl.searchParams.set(k, v);
      }
    }
    const cleanOuter = new URLSearchParams(outerParams);
    const hadOuterPwd = deleteParamsCI(cleanOuter, PASSWORD_PARAM_KEYS);
    const qs = cleanOuter.toString();

    return {
      rawInput: synthUrl.toString(),
      explicitPassword: '',
      hadPasswordInUrl: hadOuterPwd,
      sanitizedSearch: qs ? `?${qs}` : '',
    };
  }

  return null;
}

/**
 * Strips any sensitive password parameters from a VDO.Ninja link before
 * persisting to `localStorage` or Cloud Firestore (`0..256` chars).
 * @param {string|unknown} rawInput
 * @returns {string}
 */
export function sanitizeVdoLinkForStorage(rawInput) {
  if (typeof rawInput !== 'string') return '';
  const trimmed = rawInput.trim();
  if (!trimmed) return '';

  if (BARE_STREAM_ID_REGEX.test(trimmed)) {
    return `https://vdo.ninja/?view=${trimmed}`.slice(0, 256);
  }

  try {
    const candidate = /^https?:\/\//i.test(trimmed)
      ? trimmed
      : /^[a-z0-9.-]+\.[a-z]{2,}\//i.test(trimmed)
        ? `https://${trimmed}`
        : '';
    if (!candidate) return '';

    const url = new URL(candidate);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      return '';
    }
    for (const key of [...url.searchParams.keys()]) {
      if (PASSWORD_PARAM_KEYS.includes(key.toLowerCase())) {
        url.searchParams.delete(key);
      }
    }
    return url.toString().slice(0, 256);
  } catch {
    return '';
  }
}

function resolveSignalingHost(params) {
  const rawWss =
    params.get('wss') || params.get('wss2') || params.get('host') || '';
  const trimmed = rawWss.trim();
  if (!trimmed) return 'wss://wss.vdo.ninja';
  if (/^wss?:\/\//i.test(trimmed)) return trimmed;
  return `wss://${trimmed.replace(/^\/+/, '')}`;
}

function splitStreamIds(rawValue) {
  if (!rawValue) return [];
  return rawValue
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Parses a user-entered VDO.Ninja URL or stream ID into normalized options for
 * `VDONinjaSDK`.
 * @param {string} rawInput
 * @param {string} [explicitPassword='']
 */
export function parseVdoNinjaInput(rawInput, explicitPassword = '') {
  if (typeof rawInput !== 'string' || !rawInput.trim()) {
    throw new Error(
      'Enter a VDO.Ninja view link (e.g., https://vdo.ninja/?view=YOUR_ID) or stream ID.'
    );
  }

  const trimmed = rawInput.trim();
  const typedPwd =
    typeof explicitPassword === 'string' ? explicitPassword.trim() : '';

  // Shorthand bare stream ID (e.g., "rear_cam_01")
  if (BARE_STREAM_ID_REGEX.test(trimmed)) {
    return {
      streamIds: [trimmed],
      room: null,
      password: typedPwd || undefined,
      host: 'wss://wss.vdo.ninja',
      salt: 'vdo.ninja',
      wasPushLink: false,
      requiresPlaintextPasswordWarning: false,
      sanitizedLink: `https://vdo.ninja/?view=${trimmed}`,
    };
  }

  let url;
  try {
    const withProto = /^https?:\/\//i.test(trimmed)
      ? trimmed
      : /^[a-z0-9.-]+\.[a-z]{2,}\//i.test(trimmed)
        ? `https://${trimmed}`
        : null;
    if (!withProto) {
      throw new Error('Unrecognized link');
    }
    url = new URL(withProto);
  } catch {
    throw new Error(
      'Invalid VDO.Ninja link. Paste a full https://vdo.ninja/?view=... URL or alphanumeric stream ID.'
    );
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('VDO.Ninja link must use https:// or http://.');
  }

  const params = new URLSearchParams(url.search);
  const getCI = (...names) => {
    const lowerSet = new Set(names.map((n) => n.toLowerCase()));
    for (const [k, v] of params.entries()) {
      if (lowerSet.has(k.toLowerCase())) return v;
    }
    return null;
  };
  const hasCI = (...names) => getCI(...names) !== null;

  const viewVal = getCI('view', 'v', 'streamid', 's');
  const pushVal = getCI('push');
  const roomVal = getCI('room', 'r');

  let streamIds = splitStreamIds(viewVal);
  let wasPushLink = false;

  if (streamIds.length === 0 && pushVal) {
    streamIds = splitStreamIds(pushVal);
    wasPushLink = true;
  }

  const room = roomVal && roomVal.trim() ? roomVal.trim() : null;

  if (streamIds.length === 0 && !room) {
    throw new Error(
      'VDO.Ninja link is missing a ?view=STREAM_ID or ?room=ROOM_NAME parameter.'
    );
  }

  const urlPwdRaw = getCI('password', 'pw', 'p');
  let password;
  if (typedPwd) {
    password = typedPwd;
  } else if (
    hasCI('nopassword') ||
    (urlPwdRaw !== null && urlPwdRaw.trim().toLowerCase() === 'false')
  ) {
    password = false;
  } else if (urlPwdRaw && urlPwdRaw.trim()) {
    try {
      // VDO.Ninja sometimes double-encodes password query parameters
      password = decodeURIComponent(urlPwdRaw.trim());
    } catch {
      password = urlPwdRaw.trim();
    }
  } else {
    password = undefined;
  }

  const hasHashParam = Boolean(getCI('hash')?.trim());
  const requiresPlaintextPasswordWarning =
    hasHashParam && password === undefined;

  return {
    streamIds,
    room,
    password,
    host: resolveSignalingHost(params),
    salt: 'vdo.ninja',
    wasPushLink,
    requiresPlaintextPasswordWarning,
    sanitizedLink: sanitizeVdoLinkForStorage(url.toString()),
  };
}

function defaultSdkFactory(options) {
  const Ctor =
    typeof globalThis !== 'undefined'
      ? globalThis.VDONinjaSDK || globalThis.VDONinja
      : null;
  if (typeof Ctor !== 'function') {
    throw new Error(
      'VDO.Ninja WebRTC SDK is not loaded yet. Check your internet connection and reload.'
    );
  }
  return new Ctor(options);
}

function defaultMediaStreamFactory(tracks = []) {
  return new MediaStream(tracks);
}

export class VdoNinjaStreamManager {
  /**
   * @param {{
   *   sdkFactory?: (options: Record<string, unknown>) => EventTarget,
   *   mediaStreamFactory?: (tracks?: MediaStreamTrack[]) => MediaStream,
   *   onStateChange?: (snapshot: Record<string, unknown>) => void,
   * }} [options]
   */
  constructor(options = {}) {
    this._sdkFactory = options.sdkFactory ?? defaultSdkFactory;
    this._mediaStreamFactory =
      options.mediaStreamFactory ?? defaultMediaStreamFactory;
    this._onStateChange = options.onStateChange ?? null;

    this.status = 'idle'; // 'idle' | 'connecting' | 'waiting_for_publisher' | 'streaming' | 'disconnected' | 'shutter_paused' | 'error'
    this.activeStreamId = '';
    this.activeStream = null;
    this.isShutterEngaged = false;
    this.diagnosticMessage = '';
    this.currentLink = '';

    this._sdk = null;
    this._lastRawInput = '';
    this._lastPassword = '';
    this._parsedConfig = null;
    this._remoteStreams = new Map(); // streamId -> { streamId, tracks: [], mediaStream }
    this._requestedStreamIds = new Set();
    this._cyclePromise = null;
    this._connectGeneration = 0;
  }

  get streams() {
    return [...this._remoteStreams.values()].map((entry) => ({
      streamId: entry.streamId,
      mediaStream: entry.mediaStream,
    }));
  }

  _emitState() {
    if (!this._onStateChange) return;
    this._onStateChange({
      status: this.status,
      streams: this.streams,
      activeStreamId: this.activeStreamId,
      activeStream: this.activeStream,
      isShutterEngaged: this.isShutterEngaged,
      diagnosticMessage: this.diagnosticMessage,
      currentLink: this.currentLink,
    });
  }

  async _teardownSdk() {
    const prev = this._sdk;
    this._sdk = null;

    for (const entry of this._remoteStreams.values()) {
      for (const track of entry.tracks) {
        try {
          track.stop?.();
        } catch {
          // Ignore track cleanup errors
        }
      }
    }
    this._remoteStreams.clear();
    this._requestedStreamIds.clear();
    this.activeStream = null;
    this.activeStreamId = '';

    if (prev && typeof prev.disconnect === 'function') {
      try {
        await prev.disconnect();
      } catch {
        // Ignore teardown errors
      }
    }
  }

  /**
   * Connects to a VDO.Ninja view link, room link, or bare stream ID.
   * @param {string} rawInput
   * @param {string} [explicitPassword='']
   */
  async connectFromInput(rawInput, explicitPassword = '') {
    const parsed = parseVdoNinjaInput(rawInput, explicitPassword);
    const generation = ++this._connectGeneration;

    await this._teardownSdk();
    if (generation !== this._connectGeneration) return null;

    this._lastRawInput = rawInput.trim();
    this._lastPassword = explicitPassword;
    this._parsedConfig = parsed;
    this.currentLink = parsed.sanitizedLink;
    this.isShutterEngaged = false;
    this.status = 'connecting';

    const notices = [];
    if (parsed.wasPushLink) {
      notices.push(
        `Detected a ?push= publisher link — viewing stream "${parsed.streamIds[0]}" (keep the camera publisher open on your source device).`
      );
    }
    if (parsed.requiresPlaintextPasswordWarning) {
      notices.push(
        'This link contains &hash= without a password. If video stays blank, enter the stream password in Setup.'
      );
    }
    this.diagnosticMessage = notices.join(' ');
    this._emitState();

    try {
      const sdk = this._sdkFactory({
        host: parsed.host,
        room: parsed.room || undefined,
        password: parsed.password,
        salt: parsed.salt,
        autoRecover: true,
        autoRelay: true,
      });
      this._sdk = sdk;
      this._attachSdkListeners(sdk, parsed, generation);

      await sdk.connect();
      if (generation !== this._connectGeneration) return null;

      if (parsed.room) {
        await sdk.joinRoom({
          room: parsed.room,
          password: parsed.password,
        });
      }

      for (const sid of parsed.streamIds) {
        this._requestedStreamIds.add(sid);
        await sdk.view(sid, {video: true, audio: false, label: 'RearviewXR'});
      }

      if (this.status === 'connecting') {
        this.status = 'waiting_for_publisher';
        if (!this.diagnosticMessage) {
          const targetDesc = parsed.streamIds.length
            ? parsed.streamIds.join(', ')
            : `room "${parsed.room}"`;
          this.diagnosticMessage = `Waiting for VDO.Ninja publisher (${targetDesc})...`;
        }
        this._emitState();
      }

      return {
        sanitizedLink: parsed.sanitizedLink,
        parsed,
      };
    } catch (err) {
      if (generation !== this._connectGeneration) return null;
      this.status = 'error';
      this.diagnosticMessage =
        err?.message || 'Unable to connect to VDO.Ninja signaling server.';
      this._emitState();
      throw err;
    }
  }

  _attachSdkListeners(sdk, parsed, generation) {
    const isCurrent = () =>
      this._sdk === sdk && this._connectGeneration === generation;

    const requestDiscoveredStream = (streamId) => {
      if (!isCurrent() || !streamId) return;
      // Only auto-subscribe to room discoveries when no explicit ?view= filter was given
      if (parsed.streamIds.length > 0) return;
      if (this._requestedStreamIds.has(streamId)) return;
      this._requestedStreamIds.add(streamId);
      Promise.resolve(
        sdk.view(streamId, {video: true, audio: false, label: 'RearviewXR'})
      ).catch((err) => {
        console.warn('[VdoNinja] Failed viewing room stream:', streamId, err);
      });
    };

    sdk.addEventListener('listing', (ev) => {
      const detail = ev?.detail || {};
      if (detail.streamID) {
        requestDiscoveredStream(detail.streamID);
      }
      if (Array.isArray(detail.list)) {
        for (const item of detail.list) {
          const sid = typeof item === 'string' ? item : item?.streamID;
          if (sid) requestDiscoveredStream(sid);
        }
      }
    });

    sdk.addEventListener('streamAdded', (ev) => {
      requestDiscoveredStream(ev?.detail?.streamID);
    });

    sdk.addEventListener('videoaddedtoroom', (ev) => {
      requestDiscoveredStream(ev?.detail?.streamID);
    });

    sdk.addEventListener('track', (ev) => {
      if (!isCurrent()) return;
      const detail = ev?.detail || {};
      const track = detail.track;
      if (!track || track.kind !== 'video') return;

      const streamKey =
        detail.streamID || detail.uuid || parsed.streamIds[0] || 'vdo_stream';
      let entry = this._remoteStreams.get(streamKey);
      if (!entry) {
        const tracks = [track];
        const mediaStream =
          detail.streams?.[0] || this._mediaStreamFactory(tracks);
        entry = {
          streamId: streamKey,
          tracks,
          mediaStream,
        };
        this._remoteStreams.set(streamKey, entry);
      } else if (!entry.tracks.includes(track)) {
        entry.tracks.push(track);
        entry.mediaStream.addTrack?.(track);
      }

      if (
        !this.activeStreamId ||
        !this._remoteStreams.has(this.activeStreamId)
      ) {
        this.activeStreamId = streamKey;
        this.activeStream = entry.mediaStream;
      } else if (this.activeStreamId === streamKey) {
        this.activeStream = entry.mediaStream;
      }

      this.status = 'streaming';
      if (!parsed.wasPushLink && !parsed.requiresPlaintextPasswordWarning) {
        this.diagnosticMessage = '';
      }
      this._emitState();
    });

    sdk.addEventListener('peerDisconnected', (ev) => {
      if (!isCurrent() || this.isShutterEngaged) return;
      const droppedId = ev?.detail?.streamID;
      if (droppedId && this._remoteStreams.has(droppedId)) {
        this._remoteStreams.delete(droppedId);
        this._requestedStreamIds.delete(droppedId);
      }

      const remaining = [...this._remoteStreams.values()];
      if (remaining.length > 0) {
        this.activeStreamId = remaining[0].streamId;
        this.activeStream = remaining[0].mediaStream;
        this.status = 'streaming';
      } else {
        this.activeStreamId = '';
        this.activeStream = null;
        this.status = 'waiting_for_publisher';
        this.diagnosticMessage =
          'Remote VDO.Ninja publisher disconnected — waiting for stream to return...';
        // Re-queue explicit stream views so reconnect picks back up
        for (const sid of parsed.streamIds) {
          this._requestedStreamIds.add(sid);
          Promise.resolve(
            sdk.view(sid, {video: true, audio: false, label: 'RearviewXR'})
          ).catch(() => {});
        }
      }
      this._emitState();
    });

    sdk.addEventListener('connectionFailed', (ev) => {
      if (!isCurrent() || this.isShutterEngaged) return;
      const reason = ev?.detail?.reason || 'ICE negotiation failed';
      this.diagnosticMessage = `VDO.Ninja WebRTC connection issue (${reason}) — retrying...`;
      if (!this.activeStream) {
        this.status = 'disconnected';
      }
      this._emitState();
    });

    sdk.addEventListener('reconnectFailed', () => {
      if (!isCurrent() || this.isShutterEngaged) return;
      this.status = 'disconnected';
      this.diagnosticMessage =
        'Disconnected from VDO.Ninja signaling. Tap Retry Stream to reconnect.';
      this._emitState();
    });
  }

  /**
   * Cycles sequentially across active remote VDO.Ninja streams (e.g. in a room
   * or multi-stream `?view=cam1,cam2` session) with concurrent-trigger guard.
   * @param {number} [offset=1]
   */
  async cycleStream(offset = 1) {
    if (this._cyclePromise) return this._cyclePromise;

    this._cyclePromise = (async () => {
      const list = [...this._remoteStreams.values()];
      if (list.length === 0) return null;
      if (list.length === 1) {
        return {
          streamId: list[0].streamId,
          mediaStream: list[0].mediaStream,
        };
      }

      const curIdx = list.findIndex((s) => s.streamId === this.activeStreamId);
      const step = offset >= 0 ? 1 : -1;
      const nextIdx =
        curIdx === -1
          ? 0
          : (((curIdx + step) % list.length) + list.length) % list.length;

      const chosen = list[nextIdx];
      this.activeStreamId = chosen.streamId;
      this.activeStream = chosen.mediaStream;
      this.status = 'streaming';
      this._emitState();

      return {
        streamId: chosen.streamId,
        mediaStream: chosen.mediaStream,
      };
    })();

    try {
      return await this._cyclePromise;
    } finally {
      this._cyclePromise = null;
    }
  }

  /**
   * Tears down the active VDO.Ninja WebRTC connection and stops incoming tracks.
   */
  async engagePrivacyShutter() {
    this.isShutterEngaged = true;
    this._connectGeneration++;
    await this._teardownSdk();
    this.status = 'shutter_paused';
    this.diagnosticMessage =
      'Privacy Shutter engaged — VDO.Ninja WebRTC stream disconnected.';
    this._emitState();
  }

  /**
   * Reconnects to the last configured VDO.Ninja stream after Privacy Shutter.
   */
  async resumeFromPrivacyShutter() {
    if (!this._lastRawInput) {
      this.isShutterEngaged = false;
      this.status = 'idle';
      this._emitState();
      return null;
    }
    this.isShutterEngaged = false;
    return this.connectFromInput(this._lastRawInput, this._lastPassword);
  }

  async dispose() {
    this._connectGeneration++;
    await this._teardownSdk();
  }
}
