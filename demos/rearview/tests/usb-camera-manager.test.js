import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {
  UsbCameraManager,
  rankVideoInputDevices,
} from '../services/usb-camera-manager.js';

function createFakeTrack(deviceId, label) {
  const listeners = new Map();
  return {
    kind: 'video',
    label,
    readyState: 'live',
    muted: false,
    stopped: false,
    getSettings: () => ({deviceId, width: 1280, height: 720, frameRate: 30}),
    stop() {
      this.stopped = true;
      this.readyState = 'ended';
    },
    addEventListener(type, cb) {
      listeners.set(type, cb);
    },
    removeEventListener(type) {
      listeners.delete(type);
    },
    emit(type) {
      if (type === 'ended') this.readyState = 'ended';
      listeners.get(type)?.();
    },
  };
}

function createFakeMediaDevices(deviceCatalog) {
  let permissionGranted = false;
  let deviceChangeHandler = null;
  const gUMCalls = [];
  const createdTracks = [];

  return {
    gUMCalls,
    createdTracks,
    setCatalog(next) {
      deviceCatalog = next;
    },
    triggerDeviceChange() {
      return deviceChangeHandler?.();
    },
    api: {
      async enumerateDevices() {
        return deviceCatalog.map((d) => ({
          kind: 'videoinput',
          deviceId: d.deviceId,
          groupId: d.groupId || 'usb-group',
          label: permissionGranted ? d.label : '',
        }));
      },
      async getUserMedia(constraints) {
        gUMCalls.push(constraints);
        if (
          constraints?.video &&
          typeof constraints.video === 'object' &&
          constraints.video.width?.ideal === 1280 &&
          deviceCatalog.some(
            (d) =>
              d.rejectHD &&
              (!constraints.video.deviceId ||
                constraints.video.deviceId.exact === d.deviceId)
          )
        ) {
          const err = new Error('Resolution unsupported');
          err.name = 'OverconstrainedError';
          throw err;
        }
        permissionGranted = true;
        const exactId =
          typeof constraints?.video === 'object'
            ? constraints.video.deviceId?.exact
            : null;
        const chosen =
          deviceCatalog.find((d) => d.deviceId === exactId) || deviceCatalog[0];
        if (!chosen) {
          const err = new Error('No device');
          err.name = 'NotFoundError';
          throw err;
        }
        const track = createFakeTrack(chosen.deviceId, chosen.label);
        createdTracks.push(track);
        return {
          getTracks: () => [track],
          getVideoTracks: () => [track],
        };
      },
      addEventListener(type, cb) {
        if (type === 'devicechange') deviceChangeHandler = cb;
      },
      removeEventListener(type) {
        if (type === 'devicechange') deviceChangeHandler = null;
      },
    },
  };
}

describe('rankVideoInputDevices', () => {
  it('prioritizes saved preferredCameraLabel first and external USB UVC devices over internal cameras', () => {
    const devices = [
      {deviceId: 'sim-1', groupId: 'simulator', label: 'XR Simulator Camera'},
      {deviceId: 'int-1', groupId: 'g1', label: 'HD User Facing Integrated'},
      {deviceId: 'usb-1', groupId: 'g2', label: 'USB 2.0 UVC Rear Camera'},
    ];

    const autoRanked = rankVideoInputDevices(devices, '');
    assert.equal(autoRanked[0].deviceId, 'usb-1');

    const prefRanked = rankVideoInputDevices(
      devices,
      'HD User Facing Integrated'
    );
    assert.equal(prefRanked[0].deviceId, 'int-1');
  });
});

describe('UsbCameraManager', () => {
  it('unlocks device labels after permission grant and auto-switches from internal camera to external USB UVC camera', async () => {
    const fakeMedia = createFakeMediaDevices([
      {deviceId: 'aura-front', label: 'Integrated Front World Camera'},
      {deviceId: 'usb-rear', label: 'USB 2.0 UVC Wearable Cam'},
    ]);

    const manager = new UsbCameraManager({mediaDevices: fakeMedia.api});
    const result = await manager.connectCamera();

    assert.equal(result.activeDevice.deviceId, 'usb-rear');
    assert.equal(result.devices.length, 2);
    // First temporary internal stream track must be stopped when switching to external USB
    assert.equal(fakeMedia.createdTracks[0].stopped, true);
    assert.equal(fakeMedia.createdTracks[1].stopped, false);
  });

  it('retries automatically without HD resolution constraints on OverconstrainedError', async () => {
    const fakeMedia = createFakeMediaDevices([
      {
        deviceId: 'compact-uvc',
        label: 'Compact UVC Clip Camera',
        rejectHD: true,
      },
    ]);

    const manager = new UsbCameraManager({mediaDevices: fakeMedia.api});
    const result = await manager.connectCamera();

    assert.equal(result.activeDevice.deviceId, 'compact-uvc');
    assert.ok(fakeMedia.gUMCalls.length >= 2);
  });

  it('stops hardware MediaStreamTracks on Privacy Shutter and restores stream on resume', async () => {
    const fakeMedia = createFakeMediaDevices([
      {deviceId: 'usb-rear', label: 'USB 2.0 UVC Wearable Cam'},
    ]);

    const manager = new UsbCameraManager({mediaDevices: fakeMedia.api});
    await manager.connectCamera();
    const firstTrack = fakeMedia.createdTracks[0];
    assert.equal(firstTrack.stopped, false);

    manager.engagePrivacyShutter();
    assert.equal(firstTrack.stopped, true);
    assert.equal(manager.isShutterEngaged, true);

    const resumed = await manager.resumeFromPrivacyShutter();
    assert.equal(manager.isShutterEngaged, false);
    assert.equal(resumed.activeDevice.deviceId, 'usb-rear');
  });

  it('auto-connects external USB camera on hot-plug devicechange when previously disconnected', async () => {
    const fakeMedia = createFakeMediaDevices([
      {deviceId: 'usb-rear', label: 'USB 2.0 UVC Wearable Cam'},
    ]);

    const states = [];
    const manager = new UsbCameraManager({
      mediaDevices: fakeMedia.api,
      onStateChange: (s) => states.push(s.status),
    });
    await manager.connectCamera();

    // Simulate unplugging the USB-C cable
    fakeMedia.setCatalog([]);
    fakeMedia.createdTracks[0].emit('ended');
    assert.equal(manager.status, 'disconnected');

    // Simulate hot-plugging the USB-C camera back in
    fakeMedia.setCatalog([
      {deviceId: 'usb-rear-2', label: 'USB 2.0 UVC Wearable Cam'},
    ]);
    await fakeMedia.triggerDeviceChange();

    assert.equal(manager.status, 'streaming');
    assert.equal(manager.activeDevice.deviceId, 'usb-rear-2');
    assert.ok(states.includes('disconnected'));
    assert.ok(states.includes('streaming'));
  });
});
