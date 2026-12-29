/**
 * main.js
 * Unified XR Blocks application controller for Rearview:
 * - Connects standard USB-C UVC cameras via W3C browser permission prompts
 * - Syncs selectable Window Position & optical mirror preferences per Google
 *   UID in Cloud Firestore (with instant unauthenticated guest fallback)
 * - Runs a 500ms frozen-frame safety watchdog across XREAL Aura (ChromeXR),
 *   WebXR passthrough headsets, and desktop browsers
 */

import * as xb from 'xrblocks';

import {
  AuthPreferencesService,
  ROTATION_DEGREES,
  WINDOW_POSITIONS,
} from './services/auth-preferences.js';
import {
  StreamHealthMonitor,
  StreamHealthState,
} from './services/stream-health-monitor.js';
import {
  UsbCameraManager,
  isExternalUsbDevice,
} from './services/usb-camera-manager.js?v=2';
import {RearviewSpatialHud} from './xr/rearview-hud.js?v=2';

const els = {
  video: document.getElementById('rearview-video-source'),
  srUrgent: document.getElementById('sr-urgent'),
  srPolite: document.getElementById('sr-polite'),
  healthBadge: document.getElementById('health-badge'),
  connectUsbBtn: document.getElementById('connect-usb-btn'),
  quickPositionSelect: document.getElementById('quick-position-select'),
  quickMirrorBtn: document.getElementById('quick-mirror-btn'),
  quickShutterBtn: document.getElementById('quick-shutter-btn'),
  openSettingsBtn: document.getElementById('open-settings-btn'),
  diagnosticBanner: document.getElementById('diagnostic-banner'),
  diagnosticText: document.getElementById('diagnostic-text'),
  retryCameraBtn: document.getElementById('retry-camera-btn'),
  settingsDialog: document.getElementById('settings-dialog'),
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
  cameraSelect: document.getElementById('camera-select'),
  scanUsbBtn: document.getElementById('scan-usb-btn'),
  deviceInspectorList: document.getElementById('device-inspector-list'),
  rotationSelect: document.getElementById('rotation-select'),
  sizeSelect: document.getElementById('size-select'),
  optMirror: document.getElementById('opt-mirror'),
  optCurved: document.getElementById('opt-curved'),
  optDaylight: document.getElementById('opt-daylight'),
  optGlance: document.getElementById('opt-glance'),
  optCalm: document.getElementById('opt-calm'),
};

const authPrefs = new AuthPreferencesService();
const healthMonitor = new StreamHealthMonitor({
  staleThresholdMs: 500,
  startupGraceMs: 1200,
});

const cameraManager = new UsbCameraManager({
  preferredCameraLabel: authPrefs.getPreferences().preferredCameraLabel,
  onStateChange: handleCameraManagerState,
});

const spatialHud = new RearviewSpatialHud({
  onPreferencesChange: (patch) => {
    authPrefs.updatePreferences(patch);
  },
  onSwitchCamera: () => {
    handleCycleCamera();
  },
  onToggleShutter: () => {
    handleToggleShutter();
  },
  onConnectCamera: () => {
    handleConnectUsbCamera();
  },
  onOpenSettings: () => {
    openSettingsDialog();
  },
});

let xrInitialized = false;
let lastAnnouncedHealthState = '';

// ---------- Screen Reader Announcements ----------

function announce(message, urgent = false) {
  if (!message || els.settingsDialog?.open) return;
  const region = urgent ? els.srUrgent : els.srPolite;
  if (region) {
    region.textContent = message;
  }
}

// ---------- Dialog Light-Dismiss Fallback ----------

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

function openSettingsDialog() {
  if (!els.settingsDialog || els.settingsDialog.open) return;
  hydrateDomFromPreferences(authPrefs.getPreferences());
  els.settingsDialog.showModal();
}

// ---------- Preferences <-> DOM & Spatial HUD Sync ----------

function hydrateDomFromPreferences(prefs) {
  document.body.dataset.calmVisuals = String(Boolean(prefs.calmVisuals));

  if (els.quickPositionSelect) {
    els.quickPositionSelect.value = prefs.windowPosition;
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

  if (els.rotationSelect) els.rotationSelect.value = String(prefs.rotationDeg);
  if (els.sizeSelect) els.sizeSelect.value = prefs.windowSize;
  if (els.optMirror) els.optMirror.checked = prefs.mirrorHorizontal;
  if (els.optCurved) els.optCurved.checked = prefs.curvedPanel;
  if (els.optDaylight) els.optDaylight.checked = prefs.daylightBoost;
  if (els.optGlance) els.optGlance.checked = prefs.glanceMode;
  if (els.optCalm) els.optCalm.checked = prefs.calmVisuals;

  cameraManager.setPreferredCameraLabel(prefs.preferredCameraLabel);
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
  } else {
    if (els.unauthPanel) els.unauthPanel.hidden = false;
    if (els.authPanel) els.authPanel.hidden = true;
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

// ---------- USB UVC Camera Connection & Inspector ----------

function renderDeviceInspector(devices, activeDevice) {
  if (els.cameraSelect) {
    els.cameraSelect.innerHTML = '';
    if (!devices.length) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = 'No UVC cameras enumerated yet';
      els.cameraSelect.appendChild(opt);
    } else {
      for (const dev of devices) {
        const opt = document.createElement('option');
        opt.value = dev.deviceId;
        const tag = isExternalUsbDevice(dev) ? '[USB UVC] ' : '';
        opt.textContent = `${tag}${dev.label || `Camera (${dev.deviceId.slice(0, 8)})`}`;
        opt.selected = dev.deviceId === activeDevice?.deviceId;
        els.cameraSelect.appendChild(opt);
      }
    }
  }

  if (els.deviceInspectorList) {
    els.deviceInspectorList.innerHTML = '';
    if (!devices.length) {
      const li = document.createElement('li');
      li.textContent =
        '0 videoinput devices unlocked — tap Connect USB Camera to trigger browser prompt.';
      els.deviceInspectorList.appendChild(li);
      return;
    }
    for (const dev of devices) {
      const li = document.createElement('li');
      const kindBadge = isExternalUsbDevice(dev)
        ? '[EXTERNAL USB UVC]'
        : '[INTERNAL / HOST]';
      const activeBadge =
        dev.deviceId === activeDevice?.deviceId ? ' ← ACTIVE' : '';
      li.textContent = `${kindBadge} ${dev.label || 'Unnamed Camera'}${activeBadge}`;
      els.deviceInspectorList.appendChild(li);
    }
  }
}

function handleCameraManagerState(camState) {
  renderDeviceInspector(camState.devices, camState.activeDevice);
  spatialHud.setCameraRoster(camState.devices, camState.activeDevice);

  if (camState.status === 'prompting') {
    healthMonitor.notifyPrompting();
  } else if (camState.status === 'shutter_paused') {
    if (els.video) els.video.srcObject = null;
    spatialHud.clearVideo();
    healthMonitor.notifyShutterPaused();
  } else if (camState.status === 'disconnected') {
    healthMonitor.notifyTrackEnded();
  } else if (camState.status === 'error') {
    healthMonitor.notifyError(camState.diagnosticMessage);
  }

  if (els.quickShutterBtn) {
    els.quickShutterBtn.setAttribute(
      'aria-pressed',
      String(camState.isShutterEngaged)
    );
    els.quickShutterBtn.textContent = camState.isShutterEngaged
      ? 'Resume Cam'
      : 'Shutter';
  }

  if (els.connectUsbBtn) {
    els.connectUsbBtn.textContent =
      camState.status === 'streaming'
        ? `USB Live (${(camState.activeDevice?.label || 'Camera').slice(0, 18)})`
        : 'Connect USB Camera';
  }

  if (els.diagnosticBanner && els.diagnosticText) {
    if (camState.diagnosticMessage && !camState.isShutterEngaged) {
      els.diagnosticBanner.hidden = false;
      els.diagnosticText.textContent = camState.diagnosticMessage;
    } else {
      els.diagnosticBanner.hidden = true;
    }
  }
}

async function bindStreamToScene(stream, activeDevice) {
  if (!els.video || !stream) return;
  els.video.srcObject = stream;
  try {
    await els.video.play();
  } catch (err) {
    console.warn('[Rearview] Video autoplay note:', err?.message || err);
  }

  healthMonitor.attachMedia({
    videoElement: els.video,
    mediaStream: stream,
  });
  spatialHud.attachVideoElement(els.video, {
    label: activeDevice?.label || 'USB Camera',
  });
}

async function handleConnectUsbCamera(explicitDeviceId = undefined) {
  try {
    const preferred = authPrefs.getPreferences().preferredCameraLabel;
    const {stream, activeDevice} = await cameraManager.connectCamera({
      deviceId: explicitDeviceId,
      preferredCameraLabel: preferred,
    });
    await bindStreamToScene(stream, activeDevice);

    if (activeDevice?.label && explicitDeviceId) {
      authPrefs.updatePreferences({preferredCameraLabel: activeDevice.label});
    }
    announce(`Connected to ${activeDevice?.label || 'USB camera'}`);
  } catch (err) {
    console.warn('[Rearview] Camera connection failed:', err?.name || err);
    announce(cameraManager.diagnosticMessage, true);
  }
}

async function handleCycleCamera() {
  try {
    const nextDevice = await cameraManager.cycleCamera(1);
    if (cameraManager.activeStream && nextDevice) {
      await bindStreamToScene(cameraManager.activeStream, nextDevice);
      if (nextDevice.label) {
        authPrefs.updatePreferences({preferredCameraLabel: nextDevice.label});
      }
      announce(`Switched camera to ${nextDevice.label || 'next input'}`);
    }
  } catch (err) {
    console.warn('[Rearview] Failed to switch camera:', err);
  }
}

async function handleToggleShutter() {
  if (cameraManager.isShutterEngaged) {
    try {
      const {stream, activeDevice} =
        await cameraManager.resumeFromPrivacyShutter();
      await bindStreamToScene(stream, activeDevice);
      announce('Privacy shutter off — USB camera resumed');
    } catch (err) {
      console.warn('[Rearview] Failed to resume from shutter:', err);
    }
  } else {
    cameraManager.engagePrivacyShutter();
    announce('Privacy shutter engaged — USB camera hardware powered off');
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
        els.healthBadge.textContent = 'Shutter ON (Cam Off)';
      } else if (health.state === StreamHealthState.DISCONNECTED) {
        els.healthBadge.textContent = 'USB Disconnected';
      } else if (health.isStale) {
        els.healthBadge.textContent = 'Feed Stale (>500ms)';
      } else if (health.state === StreamHealthState.LIVE) {
        els.healthBadge.textContent =
          health.fps > 0 ? `Live · ${health.fps} FPS` : 'Live';
      } else if (health.state === StreamHealthState.PROMPTING) {
        els.healthBadge.textContent = 'Allow Camera Prompt...';
      } else if (health.state === StreamHealthState.ERROR) {
        els.healthBadge.textContent = 'Camera Unavailable';
      } else {
        els.healthBadge.textContent = 'Idle · Connect USB';
      }
    }

    const announceKey = `${health.state}|${health.isStale}`;
    if (announceKey !== lastAnnouncedHealthState) {
      lastAnnouncedHealthState = announceKey;
      if (health.state === StreamHealthState.DISCONNECTED) {
        announce('Warning: USB rearview camera disconnected.', true);
      } else if (health.isStale) {
        announce('Warning: Rearview camera feed frozen.', true);
      }
    }

    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

// ---------- Unified XR Blocks Initialization ----------

async function initXRBlocks() {
  if (xrInitialized) return;
  try {
    const options = new xb.Options();
    if (options.reticles) options.reticles.enabled = false;
    if (options.controllers) options.controllers.enabled = true;
    if (options.hands) options.hands.enabled = true;
    if (options.simulator?.modeIndicator) {
      options.simulator.modeIndicator.enabled = false;
    }
    if (options.simulator?.instructions) {
      options.simulator.instructions.enabled = false;
    }
    if (options.simulator?.handPosePanel) {
      options.simulator.handPosePanel.enabled = false;
    }

    xb.add(spatialHud);
    await xb.init(options);
    xrInitialized = true;

    spatialHud.attachPointerEvents();

    const xrManager = xb.core?.renderer?.xr;
    if (xrManager) {
      xrManager.addEventListener('sessionstart', () => {
        document.body.dataset.xrPresenting = 'true';
      });
      xrManager.addEventListener('sessionend', () => {
        document.body.dataset.xrPresenting = 'false';
      });
    }
  } catch (err) {
    console.warn('[Rearview] XR Blocks init warning:', err);
  }
}

// ---------- UI & Keyboard Event Bindings ----------

function bindUiEvents() {
  els.connectUsbBtn?.addEventListener('click', () => handleConnectUsbCamera());
  els.scanUsbBtn?.addEventListener('click', () => handleConnectUsbCamera());
  els.retryCameraBtn?.addEventListener('click', () => handleConnectUsbCamera());
  els.quickShutterBtn?.addEventListener('click', () => handleToggleShutter());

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

  els.cameraSelect?.addEventListener('change', (e) => {
    if (e.target.value) {
      handleConnectUsbCamera(e.target.value);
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

  els.optGlance?.addEventListener('change', (e) => {
    authPrefs.updatePreferences({glanceMode: e.target.checked});
  });

  els.optCalm?.addEventListener('change', (e) => {
    authPrefs.updatePreferences({calmVisuals: e.target.checked});
  });

  els.googleSigninBtn?.addEventListener('click', async () => {
    try {
      await authPrefs.signInWithGoogle();
    } catch (err) {
      if (els.authFeedback) {
        els.authFeedback.hidden = false;
        els.authFeedback.textContent =
          err?.message || 'Google Sign-In could not complete.';
      }
    }
  });

  els.signoutBtn?.addEventListener('click', async () => {
    await authPrefs.signOutUser();
  });

  window.addEventListener('keydown', (e) => {
    if (
      els.settingsDialog?.open ||
      e.target instanceof HTMLInputElement ||
      e.target instanceof HTMLSelectElement ||
      e.target instanceof HTMLTextAreaElement
    ) {
      return;
    }

    const key = e.key.toLowerCase();
    if (key === 'm') {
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
    } else if (key === 'c') {
      if (cameraManager.status === 'streaming') {
        handleCycleCamera();
      } else {
        handleConnectUsbCamera();
      }
    } else if (e.key === ',') {
      openSettingsDialog();
    }
  });
}

// ---------- Bootstrap ----------

document.addEventListener('DOMContentLoaded', async () => {
  setupDialogControls();
  bindUiEvents();
  hydrateDomFromPreferences(authPrefs.getPreferences());

  authPrefs.onChange((snapshot) => renderAuthStatus(snapshot));
  startHealthWatchdogLoop();

  await Promise.all([initXRBlocks(), authPrefs.init()]);
});
