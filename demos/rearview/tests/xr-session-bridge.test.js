import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {
  XrSessionBridge,
  configureXrBlocksOptions,
  detectSupportedXrMode,
} from '../services/xr-session-bridge.js';

function createFakeSession() {
  const listeners = new Map();
  return {
    ended: false,
    addEventListener(type, cb) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(cb);
    },
    removeEventListener(type, cb) {
      listeners.get(type)?.delete(cb);
    },
    async end() {
      if (this.ended) return;
      this.ended = true;
      for (const cb of listeners.get('end') || []) {
        cb();
      }
    },
  };
}

describe('detectSupportedXrMode & configureXrBlocksOptions', () => {
  it('prefers immersive-ar for XREAL Aura / ChromeXR, falls back to immersive-vr, and returns null on non-XR browsers', async () => {
    const arMode = await detectSupportedXrMode({
      isSessionSupported: async (mode) => mode === 'immersive-ar',
    });
    assert.equal(arMode, 'immersive-ar');

    const vrFallback = await detectSupportedXrMode({
      isSessionSupported: async (mode) => mode === 'immersive-vr',
    });
    assert.equal(vrFallback, 'immersive-vr');

    const desktopNone = await detectSupportedXrMode({
      isSessionSupported: async () => false,
    });
    assert.equal(desktopNone, null);
    assert.equal(await detectSupportedXrMode(null), null);
  });

  it('keeps hands.enabled false so hand-tracking is never forced into WebXR requiredFeatures on XREAL Aura', () => {
    const fakeOptions = {
      xrSessionMode: 'immersive-ar',
      webxrRequiredFeatures: [],
      camera: {near: 0.1, far: 500},
      reticles: {enabled: true},
      controllers: {enabled: false},
      hands: {enabled: true},
      xrButton: {enabled: false, startText: '', endText: ''},
      simulator: {
        modeIndicator: {enabled: true},
        instructions: {enabled: true},
        handPosePanel: {enabled: true},
      },
    };

    configureXrBlocksOptions(fakeOptions, 'immersive-ar');
    assert.equal(fakeOptions.xrSessionMode, 'immersive-ar');
    assert.equal(fakeOptions.hands.enabled, false);
    assert.equal(fakeOptions.controllers.enabled, true);
    assert.equal(fakeOptions.xrButton.enabled, true);
    assert.deepEqual(fakeOptions.webxrRequiredFeatures, []);
  });
});

describe('XrSessionBridge', () => {
  it('requests immersive-ar synchronously in user gesture with zero requiredFeatures, binds renderer.xr, and exits cleanly', async () => {
    const fakeSession = createFakeSession();
    let requestedMode = '';
    let requestedInit = null;
    let rendererBoundSession = null;
    const dispatchedManagerEvents = [];

    const fakeXrSystem = {
      isSessionSupported: async (mode) => mode === 'immersive-ar',
      requestSession: (mode, init) => {
        requestedMode = mode;
        requestedInit = init;
        return Promise.resolve(fakeSession);
      },
    };

    const fakeXrRenderer = {
      setReferenceSpaceType() {},
      async setSession(session) {
        rendererBoundSession = session;
      },
      getSession() {
        return rendererBoundSession;
      },
      addEventListener() {},
    };

    const fakeSessionManager = {
      currentSession: undefined,
      dispatchEvent(ev) {
        dispatchedManagerEvents.push(ev.type);
      },
    };

    const states = [];
    const bridge = new XrSessionBridge({
      xrSystem: fakeXrSystem,
      onStateChange: (s) => states.push(s),
    });

    await bridge.detectSupport();
    assert.equal(bridge.isSupported, true);
    assert.equal(bridge.supportedMode, 'immersive-ar');

    const resultPromise = bridge.enterXr({
      xrReadyPromise: Promise.resolve(),
      getXrRenderer: () => fakeXrRenderer,
      getSessionManager: () => fakeSessionManager,
    });

    // Must invoke navigator.xr.requestSession synchronously before awaiting microtasks
    assert.equal(requestedMode, 'immersive-ar');
    assert.equal(Array.isArray(requestedInit.requiredFeatures), false);
    assert.ok(requestedInit.optionalFeatures.includes('local-floor'));

    const res = await resultPromise;
    assert.equal(res.started, true);
    assert.equal(bridge.isPresenting, true);
    assert.equal(rendererBoundSession, fakeSession);
    assert.equal(fakeSessionManager.currentSession, fakeSession);
    assert.ok(dispatchedManagerEvents.includes('sessionstart'));

    await bridge.exitXr();
    assert.equal(fakeSession.ended, true);
    assert.equal(bridge.isPresenting, false);
    assert.equal(fakeSessionManager.currentSession, undefined);
    assert.ok(dispatchedManagerEvents.includes('sessionend'));
    assert.ok(states.some((s) => s.isPresenting === true));
  });

  it('retries with local reference space if local-floor fails during renderer.xr.setSession and surfaces clear diagnostics when unsupported', async () => {
    const unsupportedBridge = new XrSessionBridge({xrSystem: null});
    await unsupportedBridge.detectSupport();
    const unsupportedRes = await unsupportedBridge.enterXr();
    assert.equal(unsupportedRes.started, false);
    assert.equal(unsupportedRes.reason, 'unsupported');
    assert.ok(unsupportedBridge.diagnosticMessage.includes('WebXR'));

    const fakeSession = createFakeSession();
    const refSpacesTried = [];
    let attempt = 0;

    const bridge = new XrSessionBridge({
      xrSystem: {
        isSessionSupported: async (m) => m === 'immersive-ar',
        requestSession: async () => fakeSession,
      },
    });
    await bridge.detectSupport();

    const res = await bridge.enterXr({
      getXrRenderer: () => ({
        setReferenceSpaceType(type) {
          refSpacesTried.push(type);
        },
        async setSession() {
          attempt++;
          if (attempt === 1) {
            throw new Error('local-floor reference space unsupported');
          }
        },
        addEventListener() {},
      }),
    });

    assert.equal(res.started, true);
    assert.deepEqual(refSpacesTried, ['local']);
  });
});
