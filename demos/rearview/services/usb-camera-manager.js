/**
 * usb-camera-manager.js
 * Pure W3C MediaDevices (`getUserMedia`, post-grant `enumerateDevices`,
 * `devicechange`) USB UVC camera manager for ChromeXR / XREAL Aura and WebXR
 * browsers, with automatic external USB prioritization, OverconstrainedError
 * retry, hot-plug reconnection, and hardware-releasing Privacy Shutter.
 */

const EXTERNAL_USB_REGEX =
  /\b(usb|uvc|external|webcam|capture|cam\s*link|wearable|clip|logitech|elgato|anker|obsbot|insta360|hd\s*pro)\b/i;
const INTERNAL_CAMERA_REGEX =
  /\b(integrated|internal|built[-\s]?in|user\s*facing|front|facetime|world|ir\s*camera)\b/i;
const SIMULATOR_CAMERA_REGEX = /\bsimulator\b/i;

/**
 * Returns true if a device entry looks like an external USB / UVC camera.
 * @param {{label?: string, groupId?: string}} device
 */
export function isExternalUsbDevice(device) {
  const label = device?.label || '';
  if (!label || device?.groupId === 'simulator') return false;
  if (SIMULATOR_CAMERA_REGEX.test(label)) return false;
  return EXTERNAL_USB_REGEX.test(label) && !INTERNAL_CAMERA_REGEX.test(label);
}

/**
 * Ranks available `videoinput` devices so saved `preferredCameraLabel` wins
 * first, followed by external USB/UVC cameras, followed by internal cameras,
 * with synthetic simulator cameras ranked last.
 * @param {Array<{deviceId: string, label?: string, groupId?: string, kind?: string}>} devices
 * @param {string} [preferredCameraLabel]
 */
export function rankVideoInputDevices(devices = [], preferredCameraLabel = '') {
  const prefNorm = (preferredCameraLabel || '').trim().toLowerCase();
  const videoInputs = devices.filter(
    (d) => d && (!d.kind || d.kind === 'videoinput') && d.deviceId
  );

  return videoInputs
    .map((device, index) => {
      const label = (device.label || '').trim();
      const labelLower = label.toLowerCase();
      let score = 0;

      if (prefNorm && labelLower === prefNorm) {
        score += 1000;
      } else if (prefNorm && labelLower && labelLower.includes(prefNorm)) {
        score += 500;
      }

      if (
        device.groupId === 'simulator' ||
        SIMULATOR_CAMERA_REGEX.test(label)
      ) {
        score -= 500;
      } else if (isExternalUsbDevice(device)) {
        score += 200;
      } else if (INTERNAL_CAMERA_REGEX.test(label)) {
        score -= 40;
      }

      return {device, score, index};
    })
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((entry) => entry.device);
}

/**
 * Maps DOM MediaDevices errors into actionable ChromeXR / XREAL Aura messages.
 * @param {Error & {name?: string}} err
 */
export function formatCameraDiagnostic(err) {
  const name = err?.name || 'Error';
  switch (name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
      return 'Camera permission was blocked. Allow camera access in ChromeXR site permissions and tap Connect USB Camera.';
    case 'NotReadableError':
    case 'TrackStartError':
      return 'USB camera is busy or locked by another app/tab. Close other camera apps and tap Retry Camera.';
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return 'No UVC video input detected. Verify your USB-C camera is UVC-compliant and connected via a data-capable USB-C port.';
    case 'SecurityError':
      return 'Camera access requires HTTPS or localhost. Open Rearview from https://xrblocks-rearview.web.app or localhost.';
    default:
      return `Camera connection error (${name}): ${err?.message || 'Unable to start stream.'}`;
  }
}

export class UsbCameraManager {
  /**
   * @param {{
   *   mediaDevices?: MediaDevices,
   *   preferredCameraLabel?: string,
   *   onStateChange?: (snapshot: Record<string, unknown>) => void,
   * }} [options]
   */
  constructor(options = {}) {
    this._mediaDevices =
      options.mediaDevices ??
      (typeof navigator !== 'undefined' ? navigator.mediaDevices : null);
    this.preferredCameraLabel = options.preferredCameraLabel ?? '';
    this._onStateChange = options.onStateChange ?? null;

    this.status = 'idle'; // 'idle' | 'prompting' | 'streaming' | 'disconnected' | 'shutter_paused' | 'error'
    this.devices = [];
    this.activeDevice = null;
    this.activeStream = null;
    this.trackSettings = null;
    this.isShutterEngaged = false;
    this.diagnosticMessage = '';
    this.hasExternalUsbCamera = false;

    this._lastSelectedDeviceId = null;
    this._deviceChangeAttached = false;
    this._boundDeviceChange = () => this._handleDeviceChange();
    this._activeTrackCleanup = null;
    this._cyclePromise = null;
  }

  setPreferredCameraLabel(label) {
    this.preferredCameraLabel = (label || '').trim();
  }

  _emitState() {
    if (!this._onStateChange) return;
    this._onStateChange({
      status: this.status,
      devices: [...this.devices],
      activeDevice: this.activeDevice,
      activeStream: this.activeStream,
      trackSettings: this.trackSettings,
      isShutterEngaged: this.isShutterEngaged,
      diagnosticMessage: this.diagnosticMessage,
      hasExternalUsbCamera: this.hasExternalUsbCamera,
    });
  }

  _attachDeviceChangeListener() {
    if (this._deviceChangeAttached || !this._mediaDevices?.addEventListener) {
      return;
    }
    this._deviceChangeAttached = true;
    this._mediaDevices.addEventListener(
      'devicechange',
      this._boundDeviceChange
    );
  }

  async refreshDevices() {
    if (!this._mediaDevices?.enumerateDevices) {
      this.devices = [];
      this.hasExternalUsbCamera = false;
      return [];
    }
    const all = await this._mediaDevices.enumerateDevices();
    const videoInputs = all.filter(
      (d) => d && (!d.kind || d.kind === 'videoinput') && d.deviceId
    );
    // Preserve the browser/OS natural enumeration order for all physical & USB
    // cameras (only placing synthetic XR simulator cameras at the very end) so
    // Switch Cam cycles predictably through every camera in order.
    const realCameras = videoInputs.filter(
      (d) =>
        d.groupId !== 'simulator' && !SIMULATOR_CAMERA_REGEX.test(d.label || '')
    );
    const simCameras = videoInputs.filter(
      (d) =>
        d.groupId === 'simulator' || SIMULATOR_CAMERA_REGEX.test(d.label || '')
    );
    const naturalOrdered = [...realCameras, ...simCameras];
    this.devices = naturalOrdered;
    this.hasExternalUsbCamera = naturalOrdered.some((d) =>
      isExternalUsbDevice(d)
    );
    return naturalOrdered;
  }

  async _openStreamWithFallback(exactDeviceId = null) {
    const idealVideo = exactDeviceId
      ? {
          deviceId: {exact: exactDeviceId},
          width: {ideal: 1280},
          height: {ideal: 720},
          frameRate: {ideal: 30},
        }
      : {
          width: {ideal: 1280},
          height: {ideal: 720},
          frameRate: {ideal: 30},
        };

    try {
      return await this._mediaDevices.getUserMedia({
        video: idealVideo,
        audio: false,
      });
    } catch (firstErr) {
      if (
        firstErr?.name === 'OverconstrainedError' ||
        firstErr?.name === 'ConstraintNotSatisfiedError' ||
        firstErr?.name === 'AbortError'
      ) {
        const fallbackVideo = exactDeviceId
          ? {deviceId: {exact: exactDeviceId}}
          : true;
        return await this._mediaDevices.getUserMedia({
          video: fallbackVideo,
          audio: false,
        });
      }
      throw firstErr;
    }
  }

  _stopStream(stream) {
    if (!stream) return;
    try {
      for (const track of stream.getTracks?.() || []) {
        track.stop();
      }
    } catch {
      // Ignore cleanup errors
    }
  }

  _bindActiveStream(stream, matchedDevice) {
    if (this._activeTrackCleanup) {
      this._activeTrackCleanup();
      this._activeTrackCleanup = null;
    }

    if (this.activeStream && this.activeStream !== stream) {
      this._stopStream(this.activeStream);
    }

    this.activeStream = stream;
    const track = stream.getVideoTracks?.()?.[0] || null;
    this.trackSettings = track?.getSettings?.() || {};

    const actualId =
      this.trackSettings.deviceId || matchedDevice?.deviceId || '';
    this.activeDevice = this.devices.find((d) => d.deviceId === actualId) ||
      matchedDevice || {
        deviceId: actualId,
        label: track?.label || 'USB Camera',
        kind: 'videoinput',
      };
    this._lastSelectedDeviceId = this.activeDevice.deviceId || null;

    if (track?.addEventListener) {
      const onEnded = () => {
        if (this.isShutterEngaged) return;
        this.status = 'disconnected';
        this.diagnosticMessage =
          'USB camera disconnected. Reconnect the USB-C cable to resume automatically.';
        this._emitState();
      };
      track.addEventListener('ended', onEnded);
      this._activeTrackCleanup = () =>
        track.removeEventListener?.('ended', onEnded);
    }

    this.status = 'streaming';
    if (!this.hasExternalUsbCamera && this.devices.length > 0) {
      this.diagnosticMessage =
        'Streaming internal camera — no external UVC USB-C camera detected yet (check data-capable USB-C cable & OS External Camera HAL).';
    } else {
      this.diagnosticMessage = '';
    }
    this._emitState();
  }

  /**
   * Prompts for browser camera permission (if not already granted), unlocks
   * full USB device labels, and selects the best matching external USB camera.
   * @param {{deviceId?: string, preferredCameraLabel?: string}} [options]
   */
  async connectCamera(options = {}) {
    if (!this._mediaDevices?.getUserMedia) {
      this.status = 'error';
      this.diagnosticMessage =
        'navigator.mediaDevices.getUserMedia is unsupported in this browser or context (use HTTPS or localhost).';
      this._emitState();
      throw new Error(this.diagnosticMessage);
    }

    if (typeof options.preferredCameraLabel === 'string') {
      this.preferredCameraLabel = options.preferredCameraLabel.trim();
    }

    this._attachDeviceChangeListener();
    this.isShutterEngaged = false;
    this.status = 'prompting';
    this.diagnosticMessage = '';
    this._emitState();

    try {
      const explicitId = options.deviceId || null;
      let stream = await this._openStreamWithFallback(explicitId);

      // Re-enumerate immediately after permission grant so full USB labels unlock
      const stableDevices = await this.refreshDevices();
      const prioritized = rankVideoInputDevices(
        stableDevices,
        this.preferredCameraLabel
      );
      const openedTrack = stream.getVideoTracks?.()?.[0];
      const openedId = openedTrack?.getSettings?.()?.deviceId || explicitId;

      if (
        !explicitId &&
        prioritized.length > 0 &&
        prioritized[0].deviceId &&
        prioritized[0].deviceId !== openedId
      ) {
        // Switch from default internal camera to prioritized external USB or saved camera
        this._stopStream(stream);
        stream = await this._openStreamWithFallback(prioritized[0].deviceId);
        this._bindActiveStream(stream, prioritized[0]);
      } else {
        const current =
          stableDevices.find((d) => d.deviceId === openedId) ||
          prioritized[0] ||
          null;
        this._bindActiveStream(stream, current);
      }

      return {
        stream: this.activeStream,
        activeDevice: this.activeDevice,
        devices: [...this.devices],
      };
    } catch (err) {
      this.status = 'error';
      this.diagnosticMessage = formatCameraDiagnostic(err);
      this._emitState();
      throw err;
    }
  }

  /**
   * Cycles sequentially through all enumerated `videoinput` cameras without
   * skipping physical or USB devices, deduplicating concurrent triggers.
   * @param {number} [offset=1]
   */
  async cycleCamera(offset = 1) {
    if (this._cyclePromise) {
      return this._cyclePromise;
    }

    this._cyclePromise = (async () => {
      // If not yet streaming, prompt & unlock full device labels first
      if (this.status !== 'streaming' || !this.activeDevice) {
        const res = await this.connectCamera();
        return res.activeDevice;
      }

      const list = await this.refreshDevices();
      if (list.length === 0) return null;
      if (list.length === 1) {
        return this.activeDevice;
      }

      const curIdx = list.findIndex(
        (d) => d.deviceId === this.activeDevice?.deviceId
      );
      const stepDir = offset >= 0 ? 1 : -1;

      // Try the next camera in stable sequence; only step further if a stub/busy
      // virtual camera driver fails to open.
      let lastErr = null;
      for (let attempt = 1; attempt <= list.length; attempt++) {
        const nextIdx =
          curIdx === -1
            ? (attempt - 1) % list.length
            : (((curIdx + stepDir * attempt) % list.length) + list.length) %
              list.length;
        const target = list[nextIdx];
        if (!target?.deviceId) continue;
        if (
          target.deviceId === this.activeDevice?.deviceId &&
          attempt < list.length
        ) {
          continue;
        }

        try {
          // Release previous stream tracks first if switching physical devices
          // to prevent USB hub / Windows driver lock contention.
          if (this._activeTrackCleanup) {
            this._activeTrackCleanup();
            this._activeTrackCleanup = null;
          }
          if (this.activeStream) {
            this._stopStream(this.activeStream);
            this.activeStream = null;
          }

          await this.connectCamera({deviceId: target.deviceId});
          this.preferredCameraLabel = this.activeDevice?.label || '';
          return this.activeDevice;
        } catch (err) {
          lastErr = err;
        }
      }

      if (lastErr) throw lastErr;
      return this.activeDevice;
    })();

    try {
      return await this._cyclePromise;
    } finally {
      this._cyclePromise = null;
    }
  }

  /**
   * Powers down the active USB camera hardware sensor & activity LED by
   * calling `track.stop()` on all active `MediaStreamTrack`s.
   */
  engagePrivacyShutter() {
    this.isShutterEngaged = true;
    if (this._activeTrackCleanup) {
      this._activeTrackCleanup();
      this._activeTrackCleanup = null;
    }
    this._stopStream(this.activeStream);
    this.activeStream = null;
    this.status = 'shutter_paused';
    this.diagnosticMessage =
      'Privacy Shutter engaged — USB camera hardware off.';
    this._emitState();
  }

  /**
   * Re-acquires the previously selected USB camera after Privacy Shutter.
   */
  async resumeFromPrivacyShutter() {
    this.isShutterEngaged = false;
    const list = await this.refreshDevices();
    const stillPresent = list.find(
      (d) => d.deviceId === this._lastSelectedDeviceId
    );
    return this.connectCamera({
      deviceId: stillPresent ? stillPresent.deviceId : undefined,
    });
  }

  async _handleDeviceChange() {
    const ranked = await this.refreshDevices();
    if (this.isShutterEngaged) {
      this._emitState();
      return;
    }

    if (
      (this.status === 'disconnected' || this.status === 'error') &&
      ranked.length > 0
    ) {
      try {
        await this.connectCamera({deviceId: ranked[0].deviceId});
      } catch {
        this._emitState();
      }
      return;
    }

    // If streaming an internal camera and a new external USB camera was just hot-plugged, switch to it!
    if (
      this.status === 'streaming' &&
      this.activeDevice &&
      !isExternalUsbDevice(this.activeDevice) &&
      ranked[0] &&
      isExternalUsbDevice(ranked[0]) &&
      !this.preferredCameraLabel
    ) {
      try {
        await this.connectCamera({deviceId: ranked[0].deviceId});
        return;
      } catch {
        // Keep existing stream on failure
      }
    }

    this._emitState();
  }

  dispose() {
    if (this._deviceChangeAttached && this._mediaDevices?.removeEventListener) {
      this._mediaDevices.removeEventListener(
        'devicechange',
        this._boundDeviceChange
      );
      this._deviceChangeAttached = false;
    }
    if (this._activeTrackCleanup) {
      this._activeTrackCleanup();
      this._activeTrackCleanup = null;
    }
    this._stopStream(this.activeStream);
    this.activeStream = null;
  }
}
