/**
 * xr-session-bridge.js
 * Coordinates WebXR session detection (`immersive-ar` primary for XREAL Aura /
 * ChromeXR optical see-through, `immersive-vr` fallback), XR Blocks `Options`
 * hardening (preventing `hand-tracking` from being forced into
 * `requiredFeatures`), and synchronous user-gesture `requestSession()` entry
 * when accepting the VDO.Ninja stream setup or tapping `Enter XR`.
 */

/**
 * Detects the best supported immersive WebXR mode in the current browser.
 * @param {{isSessionSupported?: (mode: string) => Promise<boolean>}|null|undefined} [xrSystem]
 * @returns {Promise<'immersive-ar'|'immersive-vr'|null>}
 */
export async function detectSupportedXrMode(
  xrSystem = typeof navigator !== 'undefined' ? navigator.xr : null
) {
  if (!xrSystem || typeof xrSystem.isSessionSupported !== 'function') {
    return null;
  }

  for (const mode of /** @type {const} */ (['immersive-ar', 'immersive-vr'])) {
    try {
      const supported = await xrSystem.isSessionSupported(mode);
      if (supported) return mode;
    } catch {
      // Try next mode
    }
  }
  return null;
}

/**
 * Configures an `xb.Options` instance for XREAL Aura (`ChromeXR`) and WebXR
 * headsets without forcing `'hand-tracking'` into `requiredFeatures`.
 * @param {Record<string, any>} options
 * @param {'immersive-ar'|'immersive-vr'|null} [supportedMode]
 */
export function configureXrBlocksOptions(options, supportedMode = null) {
  if (!options || typeof options !== 'object') return options;

  options.xrSessionMode = supportedMode || 'immersive-ar';
  if (Array.isArray(options.webxrRequiredFeatures)) {
    options.webxrRequiredFeatures.length = 0;
  }

  if (options.camera) {
    options.camera.near = 0.01;
  }
  if (options.reticles) {
    options.reticles.enabled = false;
  }
  if (options.controllers) {
    options.controllers.enabled = true;
  }
  // CRITICAL: Keep options.hands.enabled = false so XR Blocks Core.ts does NOT
  // push 'hand-tracking' into WebXR requiredFeatures (which rejects
  // requestSession on XREAL Aura and devices without joint hand-tracking).
  // Standard Android XR / WebXR pinch, puck, controller, and gaze inputs still
  // arrive through options.controllers.enabled = true.
  if (options.hands) {
    options.hands.enabled = false;
  }

  if (options.xrButton) {
    options.xrButton.enabled = true;
    options.xrButton.startText = 'Enter XR';
    options.xrButton.endText = 'Exit XR';
  }

  if (options.simulator?.modeIndicator) {
    options.simulator.modeIndicator.enabled = false;
  }
  if (options.simulator?.instructions) {
    options.simulator.instructions.enabled = false;
  }
  if (options.simulator?.handPosePanel) {
    options.simulator.handPosePanel.enabled = false;
  }

  return options;
}

export class XrSessionBridge {
  /**
   * @param {{
   *   xrSystem?: {
   *     isSessionSupported?: (mode: string) => Promise<boolean>,
   *     requestSession?: (mode: string, init?: Record<string, unknown>) => Promise<any>,
   *   } | null,
   *   onStateChange?: (snapshot: {
   *     isChecked: boolean,
   *     isSupported: boolean,
   *     supportedMode: 'immersive-ar'|'immersive-vr'|null,
   *     isPresenting: boolean,
   *     isStarting: boolean,
   *     diagnosticMessage: string,
   *   }) => void,
   * }} [options]
   */
  constructor(options = {}) {
    this._xrSystem =
      options.xrSystem !== undefined
        ? options.xrSystem
        : typeof navigator !== 'undefined'
          ? navigator.xr || null
          : null;
    this._onStateChange = options.onStateChange ?? null;

    this.isChecked = false;
    this.supportedMode = null;
    this.isPresenting = false;
    this.isStarting = false;
    this.diagnosticMessage = '';

    this._activeSession = null;
    this._xrRenderer = null;
    this._sessionManager = null;
    this._detectPromise = null;
  }

  get isSupported() {
    return Boolean(this.supportedMode);
  }

  _emit() {
    if (!this._onStateChange) return;
    this._onStateChange({
      isChecked: this.isChecked,
      isSupported: this.isSupported,
      supportedMode: this.supportedMode,
      isPresenting: this.isPresenting,
      isStarting: this.isStarting,
      diagnosticMessage: this.diagnosticMessage,
    });
  }

  async detectSupport() {
    if (this._detectPromise) return this._detectPromise;
    this._detectPromise = (async () => {
      this.supportedMode = await detectSupportedXrMode(this._xrSystem);
      this.isChecked = true;
      this._emit();
      return this.supportedMode;
    })();
    return this._detectPromise;
  }

  /**
   * Hooks into XR Blocks' `renderer.xr` and `webXRSessionManager` so session
   * transitions started via XR Blocks' native `.XRButton` or system hardware
   * gestures stay synchronized.
   * @param {any} xrRenderer
   * @param {any} [sessionManager]
   */
  attachRenderer(xrRenderer, sessionManager = null) {
    this._xrRenderer = xrRenderer || null;
    this._sessionManager = sessionManager || null;

    if (!xrRenderer || typeof xrRenderer.addEventListener !== 'function') {
      return;
    }

    xrRenderer.addEventListener('sessionstart', () => {
      const current =
        xrRenderer.getSession?.() ||
        this._sessionManager?.currentSession ||
        this._activeSession;
      if (current) this._activeSession = current;
      this.isPresenting = true;
      this.isStarting = false;
      this.diagnosticMessage = '';
      this._emit();
    });

    xrRenderer.addEventListener('sessionend', () => {
      this._activeSession = null;
      this.isPresenting = false;
      this.isStarting = false;
      this._emit();
    });
  }

  /**
   * Requests an immersive WebXR session. MUST be called directly inside a user
   * click/submit handler so `navigator.xr.requestSession()` runs synchronously
   * while transient user activation is active.
   * @param {{
   *   xrReadyPromise?: Promise<unknown>,
   *   getXrRenderer?: () => any,
   *   getSessionManager?: () => any,
   * }} [context]
   */
  async enterXr(context = {}) {
    if (this.isPresenting) {
      return {started: true, reason: 'already_presenting'};
    }
    if (this.isStarting) {
      return {started: false, reason: 'starting'};
    }

    const mode = this.supportedMode;
    if (!mode || !this._xrSystem?.requestSession) {
      this.diagnosticMessage =
        'No WebXR headset or glasses runtime detected in this browser — running 3D Simulator. Open on XREAL Aura (ChromeXR) or a WebXR headset to enter immersive XR.';
      this._emit();
      return {started: false, reason: 'unsupported'};
    }

    this.isStarting = true;
    this.diagnosticMessage = '';
    this._emit();

    let sessionPromise;
    try {
      // Invoke requestSession synchronously on the user-gesture call stack
      // before awaiting any async initialization or WebSocket network calls.
      sessionPromise = this._xrSystem.requestSession(mode, {
        optionalFeatures: ['local-floor', 'hand-tracking'],
      });
    } catch (err) {
      this.isStarting = false;
      this.diagnosticMessage =
        err?.message ||
        'Could not start WebXR session. Tap "Enter XR" directly to launch.';
      this._emit();
      return {started: false, reason: 'request_failed', error: err};
    }

    try {
      const [session] = await Promise.all([
        sessionPromise,
        context.xrReadyPromise || Promise.resolve(),
      ]);

      const xrRenderer = context.getXrRenderer?.() ?? this._xrRenderer;
      const sessionManager =
        context.getSessionManager?.() ?? this._sessionManager;

      const onEnded = () => {
        session.removeEventListener?.('end', onEnded);
        const wasActive = this._activeSession === session || this.isPresenting;
        this._activeSession = null;
        this.isPresenting = false;
        this.isStarting = false;
        if (sessionManager && sessionManager.currentSession === session) {
          sessionManager.currentSession = undefined;
          sessionManager.dispatchEvent?.({type: 'sessionend'});
        }
        if (wasActive) {
          this._emit();
        }
      };
      session.addEventListener?.('end', onEnded);

      if (xrRenderer && typeof xrRenderer.setSession === 'function') {
        try {
          await xrRenderer.setSession(session);
        } catch {
          // Fallback to 'local' reference space if 'local-floor' is unavailable on 3DoF/glasses runtimes
          xrRenderer.setReferenceSpaceType?.('local');
          await xrRenderer.setSession(session);
        }
      }

      this._activeSession = session;
      this.isPresenting = true;
      this.isStarting = false;

      if (sessionManager && sessionManager.currentSession !== session) {
        sessionManager.currentSession = session;
        sessionManager.dispatchEvent?.({type: 'sessionstart', session});
      }

      this._emit();
      return {started: true, reason: 'started', session};
    } catch (err) {
      this.isStarting = false;
      this.diagnosticMessage =
        err?.name === 'NotAllowedError' || err?.name === 'SecurityError'
          ? 'WebXR requires a direct tap — tap "Enter XR" to launch immersive view.'
          : err?.message || 'Unable to enter WebXR session.';
      this._emit();
      return {started: false, reason: 'request_failed', error: err};
    }
  }

  async exitXr() {
    const session =
      this._activeSession ||
      this._xrRenderer?.getSession?.() ||
      this._sessionManager?.currentSession ||
      null;
    if (!session) {
      this.isPresenting = false;
      this._emit();
      return;
    }
    try {
      await session.end();
    } catch {
      // Session already ended
    }
  }
}
