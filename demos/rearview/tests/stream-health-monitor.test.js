import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {
  StreamHealthMonitor,
  StreamHealthState,
  computeMirrorTransform,
  transformMirrorUv,
} from '../services/stream-health-monitor.js';

describe('StreamHealthMonitor', () => {
  it('flags STALE within 500ms when frames stop advancing and recovers to LIVE when frames resume', () => {
    const monitor = new StreamHealthMonitor({
      staleThresholdMs: 500,
      startupGraceMs: 1000,
    });

    monitor.notifyPrompting();
    assert.equal(monitor.evaluate(100).state, StreamHealthState.PROMPTING);

    monitor.notifyStreamStarted(200);
    monitor.notifyFrame(250);
    const liveStatus = monitor.evaluate(600);
    assert.equal(liveStatus.state, StreamHealthState.LIVE);
    assert.equal(liveStatus.isStale, false);

    // 550ms elapsed since last frame at t=250 -> must flag STALE
    const staleStatus = monitor.evaluate(800);
    assert.equal(staleStatus.state, StreamHealthState.STALE);
    assert.equal(staleStatus.isStale, true);

    // Fresh frame arrives at t=850 -> recovers immediately to LIVE
    monitor.notifyFrame(850);
    const recovered = monitor.evaluate(900);
    assert.equal(recovered.state, StreamHealthState.LIVE);
    assert.equal(recovered.isStale, false);
  });

  it('transitions immediately to DISCONNECTED on remote peer drop, WAITING while awaiting VDO.Ninja publisher, and SHUTTER_PAUSED on privacy shutter', () => {
    const monitor = new StreamHealthMonitor({staleThresholdMs: 500});
    monitor.notifyWaiting('Waiting for VDO.Ninja publisher...');
    const waiting = monitor.evaluate(2500);
    assert.equal(waiting.state, StreamHealthState.WAITING);
    assert.equal(waiting.isStale, false);

    monitor.notifyStreamStarted(3000);
    monitor.notifyFrame(3050);

    monitor.notifyTrackEnded();
    const unplugged = monitor.evaluate(3100);
    assert.equal(unplugged.state, StreamHealthState.DISCONNECTED);
    assert.equal(unplugged.isStale, true);

    monitor.notifyShutterPaused();
    const paused = monitor.evaluate(3150);
    assert.equal(paused.state, StreamHealthState.SHUTTER_PAUSED);
    assert.equal(paused.isStale, false);
  });
});

describe('computeMirrorTransform & transformMirrorUv', () => {
  it('swaps display aspect ratio for 90 and 270 degree physical camera mounts', () => {
    const landscape = computeMirrorTransform({
      mirrorHorizontal: true,
      rotationDeg: 0,
      videoWidth: 1280,
      videoHeight: 720,
    });
    assert.ok(Math.abs(landscape.effectiveAspectRatio - 16 / 9) < 1e-6);

    const portrait90 = computeMirrorTransform({
      mirrorHorizontal: true,
      rotationDeg: 90,
      videoWidth: 1280,
      videoHeight: 720,
    });
    assert.ok(Math.abs(portrait90.effectiveAspectRatio - 9 / 16) < 1e-6);
  });

  it('applies screen-space horizontal mirror AFTER mount rotation so left-behind stays on left', () => {
    // At 0 deg: raw u=0.2 -> mirrored screen u=0.8 interacts with u=0.2
    const raw0 = transformMirrorUv(0.2, 0.7, {
      mirrorHorizontal: false,
      rotationDeg: 0,
    });
    const mir0 = transformMirrorUv(0.8, 0.7, {
      mirrorHorizontal: true,
      rotationDeg: 0,
    });
    assert.ok(Math.abs(raw0.u - mir0.u) < 1e-6);
    assert.ok(Math.abs(raw0.v - mir0.v) < 1e-6);

    // At 180 deg upside-down mount: screen-left (0.1) in mirror mode samples the exact same sensor pixel as screen-right (0.9) in raw 180-deg mode
    const raw180 = transformMirrorUv(0.9, 0.3, {
      mirrorHorizontal: false,
      rotationDeg: 180,
    });
    const mir180 = transformMirrorUv(0.1, 0.3, {
      mirrorHorizontal: true,
      rotationDeg: 180,
    });
    assert.ok(Math.abs(raw180.u - mir180.u) < 1e-6);
    assert.ok(Math.abs(raw180.v - mir180.v) < 1e-6);
  });
});
