/**
 * main.js
 * Unified XR Blocks application controller for Rearview:
 * - Prompts for a VDO.Ninja View Link, Room Link, or bare Stream ID on the
 *   initial screen (or auto-connects via `?vdo=` URL parameters) and ingests
 *   remote WebRTC video tracks directly via `@vdoninja/sdk` (`VDONinjaSDK`
 *   with `salt: 'vdo.ninja'`, zero `<iframe>`)
 * - Automatically enters WebXR (`immersive-ar` primary for XREAL Aura /
 *   ChromeXR, `immersive-vr` fallback) synchronously inside the user gesture
 *   when accepting the stream setup, while surfacing explicit `Enter XR`
 *   controls in the top bar, prompt, and floating XR Blocks pill
 * - Syncs selectable Window Position, optical mirror preferences, and
 *   password-stripped `vdoNinjaLink` per Google UID in Cloud Firestore
 * - Runs a 500ms frozen-frame safety watchdog across XREAL Aura (ChromeXR),
 *   WebXR passthrough headsets, and desktop browsers
 */

import * as xb from 'xrblocks';

import {
  AuthPreferencesService,
  ROTATION_DEGREES,
  WINDOW_POSITIONS,
} from './services/auth-preferences.js?v=6';
import {
  StreamHealthMonitor,
  StreamHealthState,
} from './services/stream-health-monitor.js?v=6';
import {
  VdoNinjaStreamManager,
  extractVdoLaunchParams,
  parseVdoNinjaInput,
} from './services/vdo-ninja-manager.js?v=6';
import {
  XrSessionBridge,
  configureXrBlocksOptions,
} from './services/xr-session-bridge.js?v=6';
import {RearviewSpatialHud} from './xr/rearview-hud.js?v=6';

const els = {
  video: document.getElementById('rearview-video-source'),
  srUrgent: document.getElementById('sr-urgent'),
  srPolite: document.getElementById('sr-polite'),
  healthBadge: document.getElementById('health-badge'),
  enterXrBtn: document.getElementById('enter-xr-btn'),
  changeLinkBtn: document.getElementById('change-link-btn'),
  quickPositionSelect: document.getElementById('quick-position-select'),
  quickMirrorBtn: document.getElementById('quick-mirror-btn'),
  quickShutterBtn: document.getElementById('quick-shutter-btn'),
  openSettingsBtn: document.getElementById('open-settings-btn'),

  // Initial Screen VDO.Ninja Prompt
  initialPromptOverlay: document.getElementById('initial-prompt-overlay'),
  initialVdoForm: document.getElementById('initial-vdo-form'),
  initialVdoLink: document.getElementById('initial-vdo-link'),
  initialVdoError: document.getElementById('initial-vdo-error'),
  initialVdoErrorText: document.getElementById('initial-vdo-error-text'),
  initialVdoPassword: document.getElementById('initial-vdo-password'),
  toggleInitialPwdBtn: document.getElementById('toggle-initial-pwd-btn'),
  initialPositionSelect: document.getElementById('initial-position-select'),
  initialConnectBtn: document.getElementById('initial-connect-btn'),
  initialEnterXrBtn: document.getElementById('initial-enter-xr-btn'),
  initialDismissBtn: document.getElementById('initial-dismiss-btn'),
  initialGoogleSigninBtn: document.getElementById('initial-google-signin-btn'),
  initialUserChip: document.getElementById('initial-user-chip'),

  // Diagnostic Toast
  diagnosticBanner: document.getElementById('diagnostic-banner'),
  diagnosticText: document.getElementById('diagnostic-text'),
  retryStreamBtn: document.getElementById('retry-stream-btn'),

  // Settings & Cloud Sync Dialog
  settingsDialog: document.getElementById('settings-dialog'),
  dialogEnterXrBtn: document.getElementById('dialog-enter-xr-btn'),
  closeSettingsBtn: document.getElementById('close-settings-btn'),
  syncStatusChip: document.getElementById('sync-status-chip'),
  unauthPanel: document.getElementById('unauth-panel'),
  authPanel: document.getElementById('auth-panel'),
  googleSigninBtn: document.getElementById('google-signin-btn'),
  signoutBtn: document.getElementById('signout-btn'),
  userDisplayName: document.getElementById('user-display-name'),
  userEmail: document.getElementById('user-email'),
  authFeedback: document.getElementById('auth-feedback'),
  posButtons: Array.from(document.querySelectorAll('.pos-option')),

  // Dialog Section 3: VDO.Ninja Stream & Active Feeds
  dialogVdoForm: document.getElementById('dialog-vdo-form'),
  dialogVdoLink: document.getElementById('dialog-vdo-link'),
  dialogVdoError: document.getElementById('dialog-vdo-error'),
  dialogVdoErrorText: document.getElementById('dialog-vdo-error-text'),
  dialogVdoPassword: document.getElementById('dialog-vdo-password'),
  dialogConnectVdoBtn: document.getElementById('dialog-connect-vdo-btn'),
  streamSelect: document.getElementById('stream-select'),
  streamInspectorList: document.getElementById('stream-inspector-list'),

  // Dialog Section 4: Optics & Ergonomics
  rotationSelect: document.getElementById('rotation-select'),
  sizeSelect: document.getElementById('size-select'),
  optMirror: document.getElementById('opt-mirror'),
  optCurved: document.getElementById('opt-curved'),
  optDaylight: document.getElementById('opt-daylight'),
  optCalm: document.getElementById('opt-calm'),
};

const authPrefs = new AuthPreferencesService();
const healthMonitor = new StreamHealthMonitor({
  staleThresholdMs: 500,
  startupGraceMs: 1500,
});

const vdoManager = new VdoNinjaStreamManager({
  onStateChange: handleVdoManagerState,
});

const xrBridge = new XrSessionBridge({
  onStateChange: renderXrSessionState,
});

const spatialHud = new RearviewSpatialHud({
  onPreferencesChange: (patch) => {
    authPrefs.updatePreferences(patch);
  },
  onSwitchStream: () => {
    handleCycleStream();
  },
  onToggleShutter: () => {
    handleToggleShutter();
  },
  onPromptVdoLink: () => {
    openInitialPromptOverlay();
  },
  onOpenSettings: () => {
    openSettingsDialog();
  },
});

let xrInitPromise = null;
let lastAnnouncedHealthState = '';
let userEditedInitialLink = false;
let boundMediaStream = null;
let boundStreamId = '';
let latestVdoDiagnostic = '';

// ---------- Screen Reader, Toast & Validation Helpers ----------

function announce(message, urgent = false) {
  if (!message || els.settingsDialog?.open) return;
  const region = urgent ? els.srUrgent : els.srPolite;
  if (region) {
    region.textContent = message;
  }
}

function syncDiagnosticBanner() {
  if (!els.diagnosticBanner || !els.diagnosticText) return;
  const msg =
    (!vdoManager.isShutterEngaged && latestVdoDiagnostic) ||
    xrBridge.diagnosticMessage ||
    '';

  if (msg) {
    els.diagnosticBanner.hidden = false;
    els.diagnosticText.textContent = msg;
    if (els.retryStreamBtn) {
      els.retryStreamBtn.hidden = !latestVdoDiagnostic;
    }
  } else {
    els.diagnosticBanner.hidden = true;
  }
}

function setFieldValidationError(inputEl, errorWrapEl, errorTextEl, message) {
  if (!inputEl) return;
  const errorId = inputEl.dataset.error;
  const baseDescribedBy = (inputEl.getAttribute('aria-describedby') || '')
    .split(/\s+/)
    .filter((id) => id && id !== errorId);

  if (message) {
    inputEl.setAttribute('aria-invalid', 'true');
    if (errorId) baseDescribedBy.push(errorId);
    if (errorTextEl) errorTextEl.textContent = message;
    if (errorWrapEl) errorWrapEl.hidden = false;
  } else {
    inputEl.setAttribute('aria-invalid', 'false');
    if (errorWrapEl) errorWrapEl.hidden = true;
  }

  if (baseDescribedBy.length) {
    inputEl.setAttribute('aria-describedby', baseDescribedBy.join(' '));
  } else {
    inputEl.removeAttribute('aria-describedby');
  }
}

// ---------- WebXR Session UI & Entry Controls ----------

function renderXrSessionState(xrState) {
  document.body.dataset.xrPresenting = String(Boolean(xrState.isPresenting));
  const modeBadge = xrState.supportedMode === 'immersive-vr' ? 'VR' : 'XR';

  if (els.enterXrBtn) {
    els.enterXrBtn.dataset.xrAvailable = String(Boolean(xrState.isSupported));
    if (xrState.isPresenting) {
      els.enterXrBtn.textContent = `Exit ${modeBadge}`;
    } else if (xrState.isStarting) {
      els.enterXrBtn.textContent = `Entering ${modeBadge}...`;
    } else if (xrState.isSupported) {
      els.enterXrBtn.textContent = `Enter ${modeBadge}`;
    } else if (xrState.isChecked) {
      els.enterXrBtn.textContent = '3D Sim (No XR)';
    } else {
      els.enterXrBtn.textContent = 'Enter XR';
    }
  }

  if (els.initialConnectBtn) {
    els.initialConnectBtn.textContent = xrState.isSupported
      ? `Connect & Enter ${modeBadge}`
      : 'Connect VDO.Ninja Stream';
  }

  if (els.dialogConnectVdoBtn) {
    els.dialogConnectVdoBtn.textContent = xrState.isSupported
      ? `Connect & Enter ${modeBadge}`
      : 'Connect / Update';
  }

  if (els.initialEnterXrBtn) {
    els.initialEnterXrBtn.hidden = !xrState.isSupported;
    els.initialEnterXrBtn.textContent = `Enter ${modeBadge} Only`;
  }

  if (els.dialogEnterXrBtn) {
    els.dialogEnterXrBtn.hidden = !xrState.isSupported;
    els.dialogEnterXrBtn.textContent = xrState.isPresenting
      ? `Exit ${modeBadge}`
      : `Enter ${modeBadge}`;
  }

  if (els.initialDismissBtn) {
    els.initialDismissBtn.textContent = xrState.isSupported
      ? '2D Setup / Preview'
      : 'Explore 3D HUD First';
  }

  syncDiagnosticBanner();
}

function triggerEnterXr() {
  return xrBridge.enterXr({
    xrReadyPromise: xrInitPromise || Promise.resolve(),
    getXrRenderer: () => xb.core?.renderer?.xr,
    getSessionManager: () => xb.core?.webXRSessionManager,
  });
}

async function handleToggleXr() {
  if (xrBridge.isPresenting) {
    await xrBridge.exitXr();
    return;
  }
  closeInitialPromptOverlay();
  if (els.settingsDialog?.open) {
    els.settingsDialog.close();
  }
  const result = await triggerEnterXr();
  if (!result.started && xrBridge.diagnosticMessage) {
    announce(xrBridge.diagnosticMessage, true);
  }
}

// ---------- Initial Prompt Overlay & Dialog Controls ----------

async function exitImmersiveSessionIfNeeded() {
  if (xrBridge.isPresenting) {
    await xrBridge.exitXr();
    return;
  }
  const activeSession = xb.core?.renderer?.xr?.getSession?.();
  if (activeSession) {
    try {
      await activeSession.end();
    } catch {
      // Ignore if session already ended
    }
  }
}

async function openInitialPromptOverlay() {
  await exitImmersiveSessionIfNeeded();
  if (els.settingsDialog?.open) {
    els.settingsDialog.close();
  }
  if (!els.initialPromptOverlay) return;
  const savedLink = authPrefs.getPreferences().vdoNinjaLink;
  if (els.initialVdoLink && !els.initialVdoLink.value && savedLink) {
    els.initialVdoLink.value = savedLink;
  }
  els.initialPromptOverlay.hidden = false;
  document.body.dataset.promptOpen = 'true';
  els.initialVdoLink?.focus();
}

function closeInitialPromptOverlay() {
  if (!els.initialPromptOverlay) return;
  els.initialPromptOverlay.hidden = true;
  document.body.dataset.promptOpen = 'false';
}

function setupDialogControls() {
  const dialog = els.settingsDialog;
  if (!dialog) return;

  if (!('closedBy' in HTMLDialogElement.prototype)) {
    dialog.addEventListener('click', (event) => {
      if (event.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      const inside =
        rect.top <= event.clientY &&
        event.clientY <= rect.top + rect.height &&
        rect.left <= event.clientX &&
        event.clientX <= rect.left + rect.width;
      if (!inside) {
        dialog.close();
      }
    });
  }

  els.openSettingsBtn?.addEventListener('click', () => openSettingsDialog());
  els.closeSettingsBtn?.addEventListener('click', () => dialog.close());
}

async function openSettingsDialog() {
  await exitImmersiveSessionIfNeeded();
  if (!els.settingsDialog || els.settingsDialog.open) return;
  hydrateDomFromPreferences(authPrefs.getPreferences(), {
    forceDialogLink: true,
  });
  els.settingsDialog.showModal();
}

// ---------- Preferences <-> DOM & Spatial HUD Sync ----------

function hydrateDomFromPreferences(prefs, options = {}) {
  document.body.dataset.calmVisuals = String(Boolean(prefs.calmVisuals));

  if (els.quickPositionSelect) {
    els.quickPositionSelect.value = prefs.windowPosition;
  }
  if (els.initialPositionSelect) {
    els.initialPositionSelect.value = prefs.windowPosition;
  }
  if (els.quickMirrorBtn) {
    els.quickMirrorBtn.setAttribute(
      'aria-pressed',
      String(prefs.mirrorHorizontal)
    );
    els.quickMirrorBtn.textContent = prefs.mirrorHorizontal
      ? 'Mirror: ON'
      : 'View: RAW';
  }

  for (const btn of els.posButtons) {
    const active = btn.dataset.windowPos === prefs.windowPosition;
    btn.setAttribute('aria-pressed', String(active));
  }

  if (
    els.initialVdoLink &&
    !userEditedInitialLink &&
    prefs.vdoNinjaLink &&
    document.activeElement !== els.initialVdoLink
  ) {
    els.initialVdoLink.value = prefs.vdoNinjaLink;
  }

  if (
    els.dialogVdoLink &&
    (options.forceDialogLink ||
      (prefs.vdoNinjaLink && document.activeElement !== els.dialogVdoLink))
  ) {
    els.dialogVdoLink.value =
      prefs.vdoNinjaLink || vdoManager.currentLink || '';
  }

  if (els.rotationSelect) els.rotationSelect.value = String(prefs.rotationDeg);
  if (els.sizeSelect) els.sizeSelect.value = prefs.windowSize;
  if (els.optMirror) els.optMirror.checked = prefs.mirrorHorizontal;
  if (els.optCurved) els.optCurved.checked = prefs.curvedPanel;
  if (els.optDaylight) els.optDaylight.checked = prefs.daylightBoost;
  if (els.optCalm) els.optCalm.checked = prefs.calmVisuals;

  spatialHud.applyPreferences(prefs);
}

function renderAuthStatus(snapshot) {
  const {user, firebaseAvailable, syncStatus, preferences, error} = snapshot;
  hydrateDomFromPreferences(preferences);

  if (els.syncStatusChip) {
    if (!firebaseAvailable) {
      els.syncStatusChip.textContent = 'Guest (Local Only)';
    } else if (user) {
      els.syncStatusChip.textContent =
        syncStatus === 'syncing'
          ? 'Syncing Firestore...'
          : syncStatus === 'error'
            ? 'Firestore Sync Error'
            : 'Synced to Firestore';
    } else {
      els.syncStatusChip.textContent = 'Guest (Local)';
    }
  }

  if (user) {
    if (els.unauthPanel) els.unauthPanel.hidden = true;
    if (els.authPanel) els.authPanel.hidden = false;
    if (els.userDisplayName) {
      els.userDisplayName.textContent = user.displayName || 'Google User';
    }
    if (els.userEmail) {
      els.userEmail.textContent = user.email || user.uid;
    }
    if (els.initialGoogleSigninBtn) {
      els.initialGoogleSigninBtn.hidden = true;
    }
    if (els.initialUserChip) {
      els.initialUserChip.hidden = false;
      els.initialUserChip.textContent = `Synced: ${user.displayName || user.email || 'Google'}`;
    }
  } else {
    if (els.unauthPanel) els.unauthPanel.hidden = false;
    if (els.authPanel) els.authPanel.hidden = true;
    if (els.initialGoogleSigninBtn) {
      els.initialGoogleSigninBtn.hidden = !firebaseAvailable;
    }
    if (els.initialUserChip) {
      els.initialUserChip.hidden = true;
      els.initialUserChip.textContent = '';
    }
  }

  if (els.authFeedback) {
    if (error) {
      els.authFeedback.hidden = false;
      els.authFeedback.textContent =
        error.message || 'Authentication or sync error.';
    } else {
      els.authFeedback.hidden = true;
      els.authFeedback.textContent = '';
    }
  }
}

// ---------- VDO.Ninja WebRTC Stream Connection & Inspector ----------

function renderStreamInspector(streams, activeStreamId, status) {
  if (els.streamSelect) {
    els.streamSelect.innerHTML = '';
    if (!streams.length) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent =
        status === 'waiting_for_publisher' || status === 'connecting'
          ? 'Waiting for remote VDO.Ninja video track...'
          : 'No remote VDO.Ninja tracks active yet';
      els.streamSelect.appendChild(opt);
    } else {
      for (const item of streams) {
        const opt = document.createElement('option');
        opt.value = item.streamId;
        opt.textContent = `VDO.Ninja Stream: ${item.streamId}`;
        opt.selected = item.streamId === activeStreamId;
        els.streamSelect.appendChild(opt);
      }
    }
  }

  if (els.streamInspectorList) {
    els.streamInspectorList.innerHTML = '';
    if (!streams.length) {
      const li = document.createElement('li');
      li.textContent =
        status === 'waiting_for_publisher' || status === 'connecting'
          ? 'Signaling connected — waiting for remote VDO.Ninja publisher to transmit video.'
          : 'Idle — enter a VDO.Ninja view link or stream ID to subscribe via WebRTC.';
      els.streamInspectorList.appendChild(li);
      return;
    }
    for (const item of streams) {
      const li = document.createElement('li');
      const activeTag = item.streamId === activeStreamId ? ' ← ACTIVE' : '';
      li.textContent = `[WEBRTC P2P] Stream "${item.streamId}"${activeTag}`;
      els.streamInspectorList.appendChild(li);
    }
  }
}

async function bindStreamToScene(mediaStream, streamId) {
  if (!els.video || !mediaStream) return;
  if (boundMediaStream === mediaStream && boundStreamId === streamId) {
    return;
  }
  boundMediaStream = mediaStream;
  boundStreamId = streamId;

  els.video.srcObject = mediaStream;
  try {
    await els.video.play();
  } catch (err) {
    console.warn('[Rearview] Video autoplay note:', err?.message || err);
  }

  healthMonitor.attachMedia({
    videoElement: els.video,
    mediaStream,
  });
  spatialHud.attachVideoElement(els.video, {
    label: streamId ? `VDO:${streamId}` : 'VDO.Ninja',
  });
}

function clearBoundVideo() {
  boundMediaStream = null;
  boundStreamId = '';
  if (els.video) {
    els.video.srcObject = null;
  }
  spatialHud.clearVideo();
}

function handleVdoManagerState(vdoState) {
  renderStreamInspector(
    vdoState.streams,
    vdoState.activeStreamId,
    vdoState.status
  );
  spatialHud.setStreamRoster(vdoState.streams, vdoState.activeStreamId);

  if (
    vdoState.status === 'connecting' ||
    vdoState.status === 'waiting_for_publisher'
  ) {
    clearBoundVideo();
    healthMonitor.notifyWaiting(vdoState.diagnosticMessage);
  } else if (vdoState.status === 'streaming' && vdoState.activeStream) {
    bindStreamToScene(vdoState.activeStream, vdoState.activeStreamId);
  } else if (vdoState.status === 'shutter_paused') {
    clearBoundVideo();
    healthMonitor.notifyShutterPaused();
  } else if (vdoState.status === 'disconnected') {
    clearBoundVideo();
    healthMonitor.notifyTrackEnded();
  } else if (vdoState.status === 'error') {
    clearBoundVideo();
    healthMonitor.notifyError(vdoState.diagnosticMessage);
  }

  if (els.quickShutterBtn) {
    els.quickShutterBtn.setAttribute(
      'aria-pressed',
      String(vdoState.isShutterEngaged)
    );
    els.quickShutterBtn.textContent = vdoState.isShutterEngaged
      ? 'Resume Feed'
      : 'Shutter';
  }

  if (els.changeLinkBtn) {
    if (vdoState.status === 'streaming' && vdoState.activeStreamId) {
      els.changeLinkBtn.textContent = `VDO Live (${vdoState.activeStreamId.slice(0, 14)})`;
    } else if (
      vdoState.status === 'connecting' ||
      vdoState.status === 'waiting_for_publisher'
    ) {
      els.changeLinkBtn.textContent = 'VDO Waiting...';
    } else {
      els.changeLinkBtn.textContent = 'VDO.Ninja Link';
    }
  }

  latestVdoDiagnostic = vdoState.diagnosticMessage || '';
  syncDiagnosticBanner();
}

async function connectVdoFromForm({
  rawLink,
  password = '',
  windowPosition = '',
  inputEl,
  errorWrapEl,
  errorTextEl,
  submitBtn,
  closeOverlayOnStart = false,
  closeDialogOnStart = false,
  autoEnterXr = false,
}) {
  let parsed;
  try {
    parsed = parseVdoNinjaInput(rawLink, password);
  } catch (err) {
    setFieldValidationError(
      inputEl,
      errorWrapEl,
      errorTextEl,
      err?.message || 'Enter a valid VDO.Ninja view link or stream ID.'
    );
    inputEl?.focus();
    return false;
  }

  setFieldValidationError(inputEl, errorWrapEl, errorTextEl, '');

  const prefPatch = {vdoNinjaLink: parsed.sanitizedLink};
  if (windowPosition && WINDOW_POSITIONS.includes(windowPosition)) {
    prefPatch.windowPosition = windowPosition;
  }
  authPrefs.updatePreferences(prefPatch);

  if (els.initialVdoLink) els.initialVdoLink.value = parsed.sanitizedLink;
  if (els.dialogVdoLink) els.dialogVdoLink.value = parsed.sanitizedLink;

  if (closeOverlayOnStart) closeInitialPromptOverlay();
  if (closeDialogOnStart && els.settingsDialog?.open) {
    els.settingsDialog.close();
  }

  // Trigger WebXR session request synchronously inside the user submit/click
  // gesture BEFORE awaiting WebSocket signaling so transient user activation
  // in ChromeXR / WebXR browsers never expires.
  const xrLaunchPromise =
    autoEnterXr && xrBridge.isSupported && !xrBridge.isPresenting
      ? triggerEnterXr()
      : Promise.resolve(null);

  if (submitBtn) submitBtn.disabled = true;
  try {
    await Promise.all([
      vdoManager.connectFromInput(rawLink, password),
      xrLaunchPromise,
    ]);
    const targetDesc = parsed.streamIds.length
      ? parsed.streamIds.join(', ')
      : `room ${parsed.room}`;
    announce(`Connecting to VDO.Ninja stream ${targetDesc}`);
    return true;
  } catch (err) {
    console.warn('[Rearview] VDO.Ninja connection error:', err?.message || err);
    announce(vdoManager.diagnosticMessage, true);
    return false;
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
}

async function handleCycleStream() {
  if (vdoManager.streams.length === 0) {
    await openInitialPromptOverlay();
    return;
  }
  try {
    const next = await vdoManager.cycleStream(1);
    if (next?.mediaStream) {
      await bindStreamToScene(next.mediaStream, next.streamId);
      announce(`Switched VDO.Ninja stream to ${next.streamId}`);
    }
  } catch (err) {
    console.warn('[Rearview] Failed cycling VDO.Ninja stream:', err);
  }
}

async function handleSelectSpecificStream(targetStreamId) {
  if (!targetStreamId) return;
  const streams = vdoManager.streams;
  for (let i = 0; i < streams.length; i++) {
    if (vdoManager.activeStreamId === targetStreamId) break;
    await vdoManager.cycleStream(1);
  }
  if (vdoManager.activeStream) {
    await bindStreamToScene(vdoManager.activeStream, vdoManager.activeStreamId);
  }
}

async function handleToggleShutter() {
  if (vdoManager.isShutterEngaged) {
    try {
      const resumed = await vdoManager.resumeFromPrivacyShutter();
      if (!resumed) {
        await openInitialPromptOverlay();
        return;
      }
      announce('Privacy shutter off — reconnecting VDO.Ninja stream');
    } catch (err) {
      console.warn('[Rearview] Failed resuming VDO.Ninja stream:', err);
    }
  } else {
    await vdoManager.engagePrivacyShutter();
    announce('Privacy shutter engaged — VDO.Ninja WebRTC stream disconnected');
  }
}

async function handleRetryStream() {
  const candidate =
    vdoManager.currentLink ||
    els.initialVdoLink?.value ||
    authPrefs.getPreferences().vdoNinjaLink;
  if (!candidate) {
    await openInitialPromptOverlay();
    return;
  }
  const pwd =
    els.initialVdoPassword?.value || els.dialogVdoPassword?.value || '';
  try {
    await vdoManager.connectFromInput(candidate, pwd);
  } catch (err) {
    console.warn('[Rearview] Retry failed:', err?.message || err);
  }
}

// ---------- Health Watchdog Tick (500ms Freeze Guardrail) ----------

function startHealthWatchdogLoop() {
  const tick = () => {
    const health = healthMonitor.evaluate(performance.now());
    spatialHud.updateHealth(health);

    if (els.healthBadge) {
      els.healthBadge.dataset.state = health.state;
      if (health.state === StreamHealthState.SHUTTER_PAUSED) {
        els.healthBadge.textContent = 'Shutter ON (Paused)';
      } else if (health.state === StreamHealthState.DISCONNECTED) {
        els.healthBadge.textContent = 'VDO.Ninja Disconnected';
      } else if (health.isStale) {
        els.healthBadge.textContent = 'Feed Stale (>500ms)';
      } else if (health.state === StreamHealthState.LIVE) {
        els.healthBadge.textContent =
          health.fps > 0 ? `Live · ${health.fps} FPS` : 'Live';
      } else if (
        health.state === StreamHealthState.WAITING ||
        health.state === StreamHealthState.PROMPTING
      ) {
        els.healthBadge.textContent = 'Waiting for Publisher...';
      } else if (health.state === StreamHealthState.ERROR) {
        els.healthBadge.textContent = 'Stream Error';
      } else {
        els.healthBadge.textContent = 'Idle · Enter VDO.Ninja Link';
      }
    }

    const announceKey = `${health.state}|${health.isStale}`;
    if (announceKey !== lastAnnouncedHealthState) {
      lastAnnouncedHealthState = announceKey;
      if (health.state === StreamHealthState.DISCONNECTED) {
        announce('Warning: VDO.Ninja rearview stream disconnected.', true);
      } else if (health.isStale) {
        announce('Warning: Rearview video feed frozen.', true);
      }
    }

    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

// ---------- Unified XR Blocks Initialization ----------

function initXRBlocks() {
  if (xrInitPromise) return xrInitPromise;

  xrInitPromise = (async () => {
    try {
      const supportedMode = await xrBridge.detectSupport();
      const options = configureXrBlocksOptions(new xb.Options(), supportedMode);

      xb.add(spatialHud);
      await xb.init(options);

      spatialHud.attachPointerEvents();
      xrBridge.attachRenderer(
        xb.core?.renderer?.xr,
        xb.core?.webXRSessionManager
      );
    } catch (err) {
      console.warn('[Rearview] XR Blocks init warning:', err);
    }
  })();

  return xrInitPromise;
}

// ---------- UI & Keyboard Event Bindings ----------

function bindFieldValidationEvents(inputEl, errorWrapEl, errorTextEl) {
  if (!inputEl) return;

  inputEl.addEventListener('input', () => {
    if (inputEl === els.initialVdoLink) {
      userEditedInitialLink = Boolean(inputEl.value.trim());
    }
    if (inputEl.getAttribute('aria-invalid') === 'true') {
      try {
        parseVdoNinjaInput(inputEl.value);
        setFieldValidationError(inputEl, errorWrapEl, errorTextEl, '');
      } catch {
        // Keep current message until input becomes valid
      }
    }
  });

  inputEl.addEventListener('blur', () => {
    const val = inputEl.value.trim();
    if (!val) return;
    try {
      parseVdoNinjaInput(val);
      setFieldValidationError(inputEl, errorWrapEl, errorTextEl, '');
    } catch (err) {
      setFieldValidationError(
        inputEl,
        errorWrapEl,
        errorTextEl,
        err?.message || 'Invalid VDO.Ninja link.'
      );
    }
  });
}

function bindUiEvents() {
  bindFieldValidationEvents(
    els.initialVdoLink,
    els.initialVdoError,
    els.initialVdoErrorText
  );
  bindFieldValidationEvents(
    els.dialogVdoLink,
    els.dialogVdoError,
    els.dialogVdoErrorText
  );

  els.enterXrBtn?.addEventListener('click', () => handleToggleXr());
  els.initialEnterXrBtn?.addEventListener('click', () => handleToggleXr());
  els.dialogEnterXrBtn?.addEventListener('click', () => handleToggleXr());

  els.initialVdoForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    await connectVdoFromForm({
      rawLink: els.initialVdoLink?.value || '',
      password: els.initialVdoPassword?.value || '',
      windowPosition: els.initialPositionSelect?.value || '',
      inputEl: els.initialVdoLink,
      errorWrapEl: els.initialVdoError,
      errorTextEl: els.initialVdoErrorText,
      submitBtn: els.initialConnectBtn,
      closeOverlayOnStart: true,
      autoEnterXr: true,
    });
  });

  els.dialogVdoForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    await connectVdoFromForm({
      rawLink: els.dialogVdoLink?.value || '',
      password: els.dialogVdoPassword?.value || '',
      inputEl: els.dialogVdoLink,
      errorWrapEl: els.dialogVdoError,
      errorTextEl: els.dialogVdoErrorText,
      submitBtn: els.dialogConnectVdoBtn,
      closeOverlayOnStart: true,
      closeDialogOnStart: true,
      autoEnterXr: true,
    });
  });

  els.toggleInitialPwdBtn?.addEventListener('click', () => {
    if (!els.initialVdoPassword || !els.toggleInitialPwdBtn) return;
    const reveal = els.initialVdoPassword.type === 'password';
    els.initialVdoPassword.type = reveal ? 'text' : 'password';
    els.toggleInitialPwdBtn.setAttribute('aria-pressed', String(reveal));
    els.toggleInitialPwdBtn.setAttribute(
      'aria-label',
      reveal ? 'Hide stream password' : 'Show stream password'
    );
    els.toggleInitialPwdBtn.textContent = reveal ? 'Hide' : 'Show';
  });

  els.initialDismissBtn?.addEventListener('click', () => {
    closeInitialPromptOverlay();
  });

  els.changeLinkBtn?.addEventListener('click', () => {
    openInitialPromptOverlay();
  });

  els.retryStreamBtn?.addEventListener('click', () => handleRetryStream());
  els.quickShutterBtn?.addEventListener('click', () => handleToggleShutter());

  els.initialPositionSelect?.addEventListener('change', (e) => {
    spatialHud.selectWindowPosition(e.target.value);
  });

  els.quickPositionSelect?.addEventListener('change', (e) => {
    spatialHud.selectWindowPosition(e.target.value);
  });

  els.quickMirrorBtn?.addEventListener('click', () => {
    const cur = authPrefs.getPreferences().mirrorHorizontal;
    authPrefs.updatePreferences({mirrorHorizontal: !cur});
  });

  for (const btn of els.posButtons) {
    btn.addEventListener('click', () => {
      const pos = btn.dataset.windowPos;
      if (pos) spatialHud.selectWindowPosition(pos);
    });
  }

  els.streamSelect?.addEventListener('change', (e) => {
    if (e.target.value) {
      handleSelectSpecificStream(e.target.value);
    }
  });

  els.rotationSelect?.addEventListener('change', (e) => {
    authPrefs.updatePreferences({rotationDeg: Number(e.target.value)});
  });

  els.sizeSelect?.addEventListener('change', (e) => {
    authPrefs.updatePreferences({windowSize: e.target.value});
  });

  els.optMirror?.addEventListener('change', (e) => {
    authPrefs.updatePreferences({mirrorHorizontal: e.target.checked});
  });

  els.optCurved?.addEventListener('change', (e) => {
    authPrefs.updatePreferences({curvedPanel: e.target.checked});
  });

  els.optDaylight?.addEventListener('change', (e) => {
    authPrefs.updatePreferences({daylightBoost: e.target.checked});
  });

  els.optCalm?.addEventListener('change', (e) => {
    authPrefs.updatePreferences({calmVisuals: e.target.checked});
  });

  const handleGoogleSignIn = async () => {
    try {
      await authPrefs.signInWithGoogle();
    } catch (err) {
      if (els.authFeedback) {
        els.authFeedback.hidden = false;
        els.authFeedback.textContent =
          err?.message || 'Google Sign-In could not complete.';
      }
    }
  };

  els.googleSigninBtn?.addEventListener('click', handleGoogleSignIn);
  els.initialGoogleSigninBtn?.addEventListener('click', handleGoogleSignIn);

  els.signoutBtn?.addEventListener('click', async () => {
    await authPrefs.signOutUser();
  });

  window.addEventListener('keydown', (e) => {
    if (e.isComposing) return;

    if (
      e.key === 'Escape' &&
      els.initialPromptOverlay &&
      !els.initialPromptOverlay.hidden
    ) {
      closeInitialPromptOverlay();
      return;
    }

    if (
      els.settingsDialog?.open ||
      !els.initialPromptOverlay?.hidden ||
      e.target instanceof HTMLInputElement ||
      e.target instanceof HTMLSelectElement ||
      e.target instanceof HTMLTextAreaElement
    ) {
      return;
    }

    const key = e.key.toLowerCase();
    if (key === 'x') {
      handleToggleXr();
    } else if (key === 'm') {
      spatialHud.setMenuExpanded(!spatialHud.menuExpanded);
    } else if (key === 'f') {
      const cur = authPrefs.getPreferences().mirrorHorizontal;
      authPrefs.updatePreferences({mirrorHorizontal: !cur});
    } else if (key === 'r') {
      const cur = authPrefs.getPreferences().rotationDeg;
      const idx = ROTATION_DEGREES.indexOf(cur);
      authPrefs.updatePreferences({
        rotationDeg: ROTATION_DEGREES[(idx + 1) % ROTATION_DEGREES.length],
      });
    } else if (key === 'p') {
      const cur = authPrefs.getPreferences().windowPosition;
      const idx = WINDOW_POSITIONS.indexOf(cur);
      spatialHud.selectWindowPosition(
        WINDOW_POSITIONS[(idx + 1) % WINDOW_POSITIONS.length]
      );
    } else if (key === 's') {
      handleToggleShutter();
    } else if (key === 'c' || key === 'l') {
      if (key === 'c' && vdoManager.streams.length > 1) {
        handleCycleStream();
      } else {
        openInitialPromptOverlay();
      }
    } else if (e.key === ',') {
      openSettingsDialog();
    }
  });
}

// ---------- Bootstrap ----------

function processLaunchUrlParams() {
  const launch = extractVdoLaunchParams(window.location.search);
  if (!launch) return null;

  if (
    launch.hadPasswordInUrl &&
    typeof window.history?.replaceState === 'function'
  ) {
    const cleanUrl = `${window.location.pathname}${launch.sanitizedSearch}${window.location.hash}`;
    window.history.replaceState(null, '', cleanUrl);
  }

  userEditedInitialLink = true;

  let parsed;
  try {
    parsed = parseVdoNinjaInput(launch.rawInput, launch.explicitPassword);
  } catch (err) {
    if (els.initialVdoLink) {
      els.initialVdoLink.value = launch.rawInput;
    }
    setFieldValidationError(
      els.initialVdoLink,
      els.initialVdoError,
      els.initialVdoErrorText,
      err?.message || 'Invalid VDO.Ninja URL parameter.'
    );
    els.initialVdoLink?.focus();
    return null;
  }

  if (els.initialVdoLink) els.initialVdoLink.value = parsed.sanitizedLink;
  if (els.dialogVdoLink) els.dialogVdoLink.value = parsed.sanitizedLink;
  closeInitialPromptOverlay();

  return {
    rawInput: launch.rawInput,
    explicitPassword: launch.explicitPassword,
    sanitizedLink: parsed.sanitizedLink,
    parsed,
  };
}

document.addEventListener('DOMContentLoaded', async () => {
  setupDialogControls();
  bindUiEvents();
  hydrateDomFromPreferences(authPrefs.getPreferences());

  // Kick off WebXR capability detection immediately
  xrBridge.detectSupport();

  const autoLaunch = processLaunchUrlParams();
  if (!autoLaunch && !els.initialPromptOverlay?.hidden) {
    els.initialVdoLink?.focus();
  }

  authPrefs.onChange((snapshot) => renderAuthStatus(snapshot));
  startHealthWatchdogLoop();

  const startupTasks = [initXRBlocks(), authPrefs.init()];
  if (autoLaunch) {
    startupTasks.push(
      vdoManager
        .connectFromInput(autoLaunch.rawInput, autoLaunch.explicitPassword)
        .catch((err) => {
          console.warn(
            '[Rearview] URL parameter VDO.Ninja connection error:',
            err?.message || err
          );
          announce(vdoManager.diagnosticMessage, true);
        })
    );
  }

  await Promise.all(startupTasks);

  if (autoLaunch) {
    authPrefs.updatePreferences({vdoNinjaLink: autoLaunch.sanitizedLink});
  }
});
