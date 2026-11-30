/**
 * main.js
 * Unified XR Blocks application entrypoint for Aurallision.
 * Runs the same XR Blocks scene, Gemini Live Guardian pipeline, and peripheral HUD
 * across WebXR passthrough headsets/AR glasses, desktop browsers, and mobile browsers.
 */

import * as xb from 'xrblocks';
import { AuthVaultService } from './services/auth-vault.js';
import {
  createDefaultProfile,
  normalizeProfile,
} from './services/profile-config.js';
import { FeedbackEngine } from './services/feedback-engine.js';
import { GeminiLiveGuardian } from './services/gemini-live-guardian.js';
import { AurallisionSpatialHud } from './xr/aurallision-hud.js';

const DIRECTION_LABELS = {
  left: '◀ LEFT',
  right: 'RIGHT ▶',
  front: '▲ AHEAD',
  behind: '▼ BEHIND',
  around: '◈ CHECK AROUND',
  overhead: '▲ OVERHEAD',
  none: '',
};

const alertLog = [];
let alertHideTimer = null;
let xrInitialized = false;
let currentProfile = createDefaultProfile(['deaf_hoh']);

// Core Services
const authVault = new AuthVaultService();
const feedback = new FeedbackEngine();
const spatialHud = new AurallisionSpatialHud({
  onQuickDismiss: () => clearActiveAlertBanner(),
});

// DOM References
const els = {
  video: document.getElementById('camera-feed'),
  setupOverlay: document.getElementById('setup-overlay'),
  guardianHud: document.getElementById('guardian-hud'),
  unauthPanel: document.getElementById('unauth-panel'),
  authPanel: document.getElementById('auth-panel'),
  vaultSection: document.getElementById('vault-section'),
  profileSection: document.getElementById('profile-section'),
  googleSigninBtn: document.getElementById('google-signin-btn'),
  signoutBtn: document.getElementById('signout-btn'),
  userAvatar: document.getElementById('user-avatar'),
  userName: document.getElementById('user-name'),
  userEmail: document.getElementById('user-email'),
  savedKeyStatus: document.getElementById('saved-key-status'),
  geminiKeyInput: document.getElementById('gemini-key-input'),
  saveKeyBtn: document.getElementById('save-key-btn'),
  deleteKeyBtn: document.getElementById('delete-key-btn'),
  presetBtns: Array.from(document.querySelectorAll('.preset-card')),
  optMic: document.getElementById('opt-mic'),
  optCam: document.getElementById('opt-cam'),
  optHud: document.getElementById('opt-hud'),
  optCaptions: document.getElementById('opt-captions'),
  optAudio: document.getElementById('opt-audio'),
  optEarcons: document.getElementById('opt-earcons'),
  optHaptics: document.getElementById('opt-haptics'),
  optCalm: document.getElementById('opt-calm'),
  optQuiet: document.getElementById('opt-quiet'),
  optVerbosity: document.getElementById('opt-verbosity'),
  optVisualMode: document.getElementById('opt-visual-mode'),
  optRate: document.getElementById('opt-rate'),
  rateVal: document.getElementById('rate-val'),
  optTriggers: document.getElementById('opt-triggers'),
  setupFeedback: document.getElementById('setup-feedback'),
  saveProfileBtn: document.getElementById('save-profile-btn'),
  launchBtn: document.getElementById('launch-btn'),
  closeSetupBtn: document.getElementById('close-setup-btn'),
  voiceGuideBtn: document.getElementById('voice-guide-btn'),
  statusPill: document.getElementById('status-pill'),
  statusLabel: document.getElementById('status-label'),
  hudMeta: document.getElementById('hud-meta'),
  pauseBtn: document.getElementById('pause-btn'),
  quietBtn: document.getElementById('quiet-btn'),
  logBtn: document.getElementById('log-btn'),
  settingsBtn: document.getElementById('settings-btn'),
  alertBanner: document.getElementById('alert-banner'),
  alertMeta: document.getElementById('alert-meta'),
  alertHeadline: document.getElementById('alert-headline'),
  alertDetail: document.getElementById('alert-detail'),
  dismissAlertBtn: document.getElementById('dismiss-alert-btn'),
  alertLogDrawer: document.getElementById('alert-log-drawer'),
  captionStrip: document.getElementById('caption-strip'),
  captionEnvText: document.getElementById('caption-env-text'),
  captionGuardian: document.getElementById('caption-guardian'),
  captionGuardianText: document.getElementById('caption-guardian-text'),
  speakForm: document.getElementById('speak-form'),
  speakInput: document.getElementById('speak-input'),
  speakAloudBtn: document.getElementById('speak-aloud-btn'),
  srUrgent: document.getElementById('sr-urgent'),
  srPolite: document.getElementById('sr-polite'),
  glowLeft: document.getElementById('glow-left'),
  glowRight: document.getElementById('glow-right'),
  glowFront: document.getElementById('glow-front'),
  glowBehind: document.getElementById('glow-behind'),
};

const guardian = new GeminiLiveGuardian({
  feedbackEngine: feedback,
  videoElement: els.video,
  onEvent: handleGuardianEvent,
});

// ---------- Unified XR Blocks Initialization ----------

function initXRBlocks() {
  if (xrInitialized) return;
  xrInitialized = true;

  try {
    const options = new xb.Options();
    options.reticles.enabled = false;
    options.controllers.enabled = true;
    options.hands.enabled = true;
    xb.add(spatialHud);
    xb.init(options);

    // Expose WebXR session to FeedbackEngine for controller haptics when entering AR
    if (xb.core?.renderer?.xr) {
      xb.core.renderer.xr.addEventListener('sessionstart', () => {
        feedback.setXRSession(xb.core.renderer.xr.getSession());
        spatialHud.setActiveVisible(true);
      });
      xb.core.renderer.xr.addEventListener('sessionend', () => {
        feedback.setXRSession(null);
      });
    }
  } catch (err) {
    console.warn('[Aurallision] XR Blocks init warning:', err);
  }
}

// ---------- Profile UI Binding ----------

function applyProfileToVisuals(profile) {
  currentProfile = normalizeProfile(profile);
  document.body.dataset.visualMode = currentProfile.visualMode;
  document.body.dataset.calmVisuals = String(currentProfile.calmVisuals);
  els.captionStrip.hidden = !currentProfile.outputs.liveCaptions;
  els.quietBtn.setAttribute('aria-pressed', String(currentProfile.quietShield));
  els.quietBtn.textContent = currentProfile.quietShield
    ? 'Quiet Shield: ON'
    : 'Quiet Shield';

  feedback.setProfile(currentProfile);
  spatialHud.setProfile(currentProfile);
  guardian.updateProfile(currentProfile);
}

function hydrateProfileForm(profile) {
  const p = normalizeProfile(profile);
  els.presetBtns.forEach((btn) => {
    const active = p.presets.includes(btn.dataset.preset);
    btn.setAttribute('aria-pressed', String(active));
  });
  els.optMic.checked = p.sensors.microphone;
  els.optCam.checked = p.sensors.camera;
  els.optHud.checked = p.outputs.visualHud;
  els.optCaptions.checked = p.outputs.liveCaptions;
  els.optAudio.checked = p.outputs.spokenAudio;
  els.optEarcons.checked = p.outputs.earcons;
  els.optHaptics.checked = p.outputs.haptics;
  els.optCalm.checked = p.calmVisuals;
  els.optQuiet.checked = p.quietShield;
  els.optVerbosity.value = p.verbosity;
  els.optVisualMode.value = p.visualMode;
  els.optRate.value = String(p.speechRate);
  els.rateVal.textContent = p.speechRate.toFixed(2).replace(/\.00$/, '.0');
  els.optTriggers.value = p.triggerWords.join(', ');
  applyProfileToVisuals(p);
}

function readProfileFromForm() {
  const presets = els.presetBtns
    .filter((btn) => btn.getAttribute('aria-pressed') === 'true')
    .map((btn) => btn.dataset.preset);

  const triggerWords = els.optTriggers.value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  return normalizeProfile({
    presets: presets.length ? presets : ['deaf_hoh'],
    sensors: {
      microphone: els.optMic.checked,
      camera: els.optCam.checked,
    },
    outputs: {
      visualHud: els.optHud.checked,
      liveCaptions: els.optCaptions.checked,
      spokenAudio: els.optAudio.checked,
      earcons: els.optEarcons.checked,
      haptics: els.optHaptics.checked,
    },
    verbosity: els.optVerbosity.value,
    speechRate: Number(els.optRate.value),
    voiceName: 'Aoede',
    visualMode: els.optVisualMode.value,
    calmVisuals: els.optCalm.checked,
    quietShield: els.optQuiet.checked,
    triggerWords,
  });
}

function setSetupFeedback(message, isError = false) {
  els.setupFeedback.textContent = message;
  els.setupFeedback.classList.toggle('error', isError);
  if (message) {
    els.srPolite.textContent = message;
  }
}

// ---------- Peripheral Alerts & Edge Glows ----------

function clearEdgeGlows() {
  for (const el of [els.glowLeft, els.glowRight, els.glowFront, els.glowBehind]) {
    el.classList.remove('active');
  }
}

function triggerEdgeGlow(tier, direction) {
  clearEdgeGlows();
  if (!currentProfile.outputs.visualHud && tier !== 'offline') return;

  const colorVar =
    tier === 'offline'
      ? 'var(--offline)'
      : tier >= 3
        ? 'var(--tier3)'
        : 'var(--tier2)';

  const activate = (el) => {
    el.style.setProperty('--glow-color', colorVar);
    el.classList.add('active');
  };

  if (direction === 'left') activate(els.glowLeft);
  else if (direction === 'right') activate(els.glowRight);
  else if (direction === 'behind') activate(els.glowBehind);
  else if (direction === 'around') {
    activate(els.glowLeft);
    activate(els.glowRight);
    activate(els.glowBehind);
  } else {
    activate(els.glowFront);
  }
}

function showAlertBanner(alert) {
  if (alertHideTimer) clearTimeout(alertHideTimer);

  const isOffline = alert.tier === 'offline';
  els.alertBanner.dataset.tier = String(alert.tier);
  const badge = isOffline
    ? 'SAFETY FAIL-SAFE'
    : alert.tier >= 3
      ? 'CRITICAL HAZARD'
      : alert.tier === 2
        ? 'HEADS-UP'
        : 'INFO';
  const dirLabel = DIRECTION_LABELS[alert.direction] || '';
  const latencyLabel = alert.latencyMs ? ` • ${alert.latencyMs}ms` : '';

  els.alertMeta.textContent = `${badge} ${dirLabel}${latencyLabel}`.trim();
  els.alertHeadline.textContent = alert.headline;
  els.alertDetail.textContent = alert.detail || '';
  els.alertBanner.hidden = false;

  if (isOffline || alert.tier >= 3) {
    els.srUrgent.textContent = `${alert.headline}. ${alert.detail || ''}`;
  } else {
    els.srPolite.textContent = `${alert.headline}. ${alert.detail || ''}`;
  }

  if (isOffline || alert.tier >= 2) {
    triggerEdgeGlow(alert.tier, alert.direction || 'front');
  }

  if (!isOffline) {
    alertLog.unshift(alert);
    if (alertLog.length > 25) alertLog.pop();
    renderAlertLog();

    const holdMs = alert.tier >= 3 ? 6500 : 5000;
    alertHideTimer = setTimeout(() => clearActiveAlertBanner(), holdMs);
  }
}

function clearActiveAlertBanner() {
  if (alertHideTimer) {
    clearTimeout(alertHideTimer);
    alertHideTimer = null;
  }
  els.alertBanner.hidden = true;
  clearEdgeGlows();
  spatialHud.dismissAlert();
}

function renderAlertLog() {
  if (!alertLog.length) {
    els.alertLogDrawer.innerHTML =
      '<div class="hint-text">No alerts recorded yet in this session.</div>';
    return;
  }
  els.alertLogDrawer.innerHTML = alertLog
    .map((a) => {
      const time = new Date(a.timestamp).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
      const dir = DIRECTION_LABELS[a.direction] || '';
      return `<div class="alert-log-item"><strong>[T${a.tier}] ${escapeHtml(
        a.headline
      )}</strong> ${escapeHtml(dir)} <span class="hint-text">${time}</span>${
        a.detail ? `<div>${escapeHtml(a.detail)}</div>` : ''
      }</div>`;
    })
    .join('');
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

// ---------- Guardian Event Router ----------

function handleGuardianEvent(ev) {
  switch (ev.type) {
    case 'status': {
      els.statusPill.dataset.state = ev.status;
      const labels = {
        idle: 'Guardian Standby',
        connecting: 'Connecting to Gemini Live...',
        active: 'Guardian Active',
        paused: 'Privacy Paused',
        offline: 'Guardian Offline — Not Monitoring',
        error: 'Guardian Attention Needed',
      };
      els.statusLabel.textContent = labels[ev.status] || ev.status;

      const sensorSummary =
        ev.hasMic && ev.hasCam
          ? `Mic + Camera (${ev.fps || 1} FPS)`
          : ev.hasMic
            ? 'Audio-Only (Camera off)'
            : ev.hasCam
              ? 'Vision-Only (Mic off)'
              : 'Sensors inactive';
      els.hudMeta.textContent = `${sensorSummary} • ${ev.model || 'Gemini Live'}`;

      els.pauseBtn.setAttribute('aria-pressed', String(ev.status === 'paused'));
      els.pauseBtn.textContent =
        ev.status === 'paused' ? 'Resume Guardian' : 'Pause Guardian';

      spatialHud.setStatus(ev.status, ev.detail);

      if (ev.status === 'offline') {
        showAlertBanner({
          tier: 'offline',
          direction: 'around',
          headline: 'GUARDIAN OFFLINE — NOT MONITORING',
          detail: ev.detail || 'Attempting to reconnect automatically...',
          timestamp: ev.timestamp,
        });
      } else if (ev.status === 'active' && els.alertBanner.dataset.tier === 'offline') {
        clearActiveAlertBanner();
        els.srPolite.textContent = 'Guardian restored and monitoring.';
      }
      break;
    }

    case 'alert': {
      const { alert } = ev;
      showAlertBanner(alert);
      spatialHud.showAlert(alert);
      break;
    }

    case 'caption': {
      if (ev.source === 'environment') {
        els.captionEnvText.textContent = ev.text;
        spatialHud.setCaption(ev.text);
      } else {
        els.captionGuardian.hidden = false;
        els.captionGuardianText.textContent = ev.text;
        spatialHud.setCaption(`Aurallision: ${ev.text}`);
      }
      break;
    }

    case 'sensor_warning':
    case 'error': {
      showAlertBanner({
        tier: 2,
        direction: 'front',
        headline: ev.type === 'error' ? 'Guardian Error' : 'Sensor Notice',
        detail: ev.message,
        timestamp: ev.timestamp,
      });
      setSetupFeedback(ev.message, ev.type === 'error');
      break;
    }

    case 'voice_command': {
      if (ev.command === 'toggle_quiet_shield') {
        toggleQuietShield();
      }
      break;
    }

    default:
      break;
  }
}

// ---------- Auth Vault State Handler ----------

authVault.onChange(async (state) => {
  if (state.eventType === 'signing_out' || state.eventType === 'signed_out') {
    await guardian.stop();
    spatialHud.setActiveVisible(false);
    els.guardianHud.hidden = true;
    els.setupOverlay.hidden = false;
    els.unauthPanel.hidden = false;
    els.authPanel.hidden = true;
    els.vaultSection.hidden = true;
    els.profileSection.hidden = true;
    els.saveProfileBtn.hidden = true;
    els.closeSetupBtn.hidden = true;
    els.launchBtn.disabled = true;
    els.geminiKeyInput.value = '';
    setSetupFeedback(
      state.eventType === 'signed_out'
        ? 'Signed out. All live sensors and in-memory keys have been cleared.'
        : ''
    );
    return;
  }

  if (state.user) {
    els.unauthPanel.hidden = true;
    els.authPanel.hidden = false;
    els.vaultSection.hidden = false;
    els.profileSection.hidden = false;
    els.saveProfileBtn.hidden = false;

    els.userName.textContent = state.user.displayName || 'Google Account';
    els.userEmail.textContent = state.user.email || state.user.uid;
    if (state.user.photoURL) {
      els.userAvatar.src = state.user.photoURL;
      els.userAvatar.hidden = false;
    } else {
      els.userAvatar.hidden = true;
    }

    if (state.hasSavedKey) {
      els.savedKeyStatus.textContent = `Saved in your isolated Firestore vault: ${authVault.getMaskedApiKey()}`;
      els.deleteKeyBtn.hidden = false;
      els.launchBtn.disabled = false;
    } else {
      els.savedKeyStatus.textContent =
        'No API key saved yet. Paste your Gemini API key below to store it securely under your UID.';
      els.deleteKeyBtn.hidden = true;
      els.launchBtn.disabled = true;
    }

    hydrateProfileForm(state.profile);

    if (state.eventType === 'signed_in') {
      setSetupFeedback(
        state.hasSavedKey
          ? 'Loaded your isolated API key and accessibility profile from Firestore.'
          : 'Signed in! Add your Gemini API key below to activate Aurallision.'
      );
    }
  }
});

// ---------- User Interactions ----------

els.googleSigninBtn.addEventListener('click', async () => {
  setSetupFeedback('Opening Google Sign-In...');
  try {
    await authVault.signInWithGoogle();
  } catch (err) {
    setSetupFeedback(err?.message || 'Google Sign-In failed.', true);
  }
});

els.signoutBtn.addEventListener('click', async () => {
  await authVault.signOutUser();
});

els.saveKeyBtn.addEventListener('click', async () => {
  const key = els.geminiKeyInput.value.trim();
  if (!key) {
    setSetupFeedback('Please paste your Gemini API key first.', true);
    return;
  }
  els.saveKeyBtn.disabled = true;
  setSetupFeedback('Validating and saving key to Firestore...');
  try {
    const res = await authVault.saveGeminiApiKey(key);
    els.geminiKeyInput.value = '';
    setSetupFeedback(
      res.warning || 'Gemini API key saved securely to your personal Firestore vault.'
    );
    // If Guardian is currently active, seamlessly reconnect with the rotated key
    if (guardian.status === 'active' || guardian.status === 'offline') {
      await guardian.start({
        apiKey: authVault.getGeminiApiKey(),
        profile: currentProfile,
      });
    }
  } catch (err) {
    setSetupFeedback(err?.message || 'Could not save Gemini API key.', true);
  } finally {
    els.saveKeyBtn.disabled = false;
  }
});

els.deleteKeyBtn.addEventListener('click', async () => {
  const confirmed = window.confirm(
    'Delete your saved Gemini API key from Firestore and stop any active Guardian session?'
  );
  if (!confirmed) return;
  try {
    await guardian.stop();
    await authVault.deleteGeminiApiKey();
    setSetupFeedback('Saved Gemini API key deleted from Firestore.');
  } catch (err) {
    setSetupFeedback(err?.message || 'Failed to delete key.', true);
  }
});

// Composable multi-select accessibility preset cards
els.presetBtns.forEach((btn) => {
  btn.addEventListener('click', () => {
    const next = btn.getAttribute('aria-pressed') !== 'true';
    btn.setAttribute('aria-pressed', String(next));
    const selected = els.presetBtns
      .filter((b) => b.getAttribute('aria-pressed') === 'true')
      .map((b) => b.dataset.preset);
    if (!selected.length) {
      btn.setAttribute('aria-pressed', 'true');
      return;
    }
    const merged = createDefaultProfile(selected);
    merged.triggerWords = readProfileFromForm().triggerWords;
    hydrateProfileForm(merged);
  });
});

els.optRate.addEventListener('input', () => {
  els.rateVal.textContent = Number(els.optRate.value).toFixed(2).replace(/\.00$/, '.0');
});

els.optVisualMode.addEventListener('change', () => {
  applyProfileToVisuals(readProfileFromForm());
});

els.optCalm.addEventListener('change', () => {
  applyProfileToVisuals(readProfileFromForm());
});

els.saveProfileBtn.addEventListener('click', async () => {
  try {
    const profile = readProfileFromForm();
    await authVault.saveProfile(profile);
    applyProfileToVisuals(profile);
    setSetupFeedback('Accessibility profile saved to Firestore.');
  } catch (err) {
    setSetupFeedback(err?.message || 'Could not save profile.', true);
  }
});

els.launchBtn.addEventListener('click', async () => {
  if (!authVault.hasSavedKey) {
    setSetupFeedback('Save a valid Gemini API key first.', true);
    return;
  }
  els.launchBtn.disabled = true;
  setSetupFeedback('Saving profile and activating Aurallision Guardian...');
  try {
    const profile = readProfileFromForm();
    await authVault.saveProfile(profile);
    applyProfileToVisuals(profile);

    initXRBlocks();
    els.setupOverlay.hidden = true;
    els.guardianHud.hidden = false;
    els.closeSetupBtn.hidden = false;
    spatialHud.setActiveVisible(true);

    await guardian.start({
      apiKey: authVault.getGeminiApiKey(),
      profile,
    });
  } catch (err) {
    els.setupOverlay.hidden = false;
    setSetupFeedback(err?.message || 'Failed to activate Guardian Mode.', true);
  } finally {
    els.launchBtn.disabled = !authVault.hasSavedKey;
  }
});

els.closeSetupBtn.addEventListener('click', () => {
  els.setupOverlay.hidden = true;
  els.guardianHud.hidden = false;
});

els.voiceGuideBtn.addEventListener('click', () => {
  feedback.speakLocal(
    'Welcome to Aurallision. Step one: Sign in with your Google account. Step two: Paste and save your Gemini API key into your private Firestore vault. Step three: Choose Deaf or Hard of Hearing, Blind or Low Vision, or Neurodivergent presets, then activate Aurallision Guardian.',
    { force: true, interrupt: true }
  );
});

els.pauseBtn.addEventListener('click', () => {
  guardian.setPaused(!guardian.isPaused);
});

async function toggleQuietShield() {
  const next = { ...currentProfile, quietShield: !currentProfile.quietShield };
  applyProfileToVisuals(next);
  if (authVault.currentUser) {
    authVault.saveProfile(next).catch(() => {});
  }
  feedback.speakLocal(
    next.quietShield
      ? 'Quiet Shield enabled. Only critical safety alerts and your direct questions will speak.'
      : 'Quiet Shield off.',
    { force: currentProfile.outputs.spokenAudio }
  );
}

els.quietBtn.addEventListener('click', () => {
  toggleQuietShield();
});

els.logBtn.addEventListener('click', () => {
  const open = els.alertLogDrawer.hidden;
  els.alertLogDrawer.hidden = !open;
  els.logBtn.setAttribute('aria-expanded', String(open));
});

els.settingsBtn.addEventListener('click', () => {
  hydrateProfileForm(currentProfile);
  els.setupOverlay.hidden = false;
});

els.dismissAlertBtn.addEventListener('click', () => {
  feedback.flushAudio();
  clearActiveAlertBanner();
});

document.querySelectorAll('.quick-chip').forEach((chip) => {
  chip.addEventListener('click', () => {
    const prompt = chip.dataset.prompt;
    if (prompt) {
      guardian.sendTextPrompt(prompt);
    }
  });
});

els.speakForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const text = els.speakInput.value.trim();
  if (!text) return;
  guardian.sendTextPrompt(text);
  els.speakInput.value = '';
});

els.speakAloudBtn.addEventListener('click', () => {
  const text = els.speakInput.value.trim();
  if (!text) return;
  feedback.speakLocal(text, { force: true, interrupt: true });
  els.speakInput.value = '';
});

// Keyboard shortcuts for desktop & assistive keyboards
window.addEventListener('keydown', (e) => {
  if (
    document.activeElement &&
    ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)
  ) {
    return;
  }
  if (e.key === 'Escape' || e.key === ' ') {
    feedback.flushAudio();
    clearActiveAlertBanner();
  } else if (e.key.toLowerCase() === 'p' && !els.guardianHud.hidden) {
    guardian.setPaused(!guardian.isPaused);
  } else if (e.key.toLowerCase() === 'q' && !els.guardianHud.hidden) {
    toggleQuietShield();
  } else if (e.key === ',' && !els.guardianHud.hidden) {
    els.setupOverlay.hidden = false;
  }
});

// Boot Firebase Auth & Firestore Vault on page load
document.addEventListener('DOMContentLoaded', async () => {
  try {
    await authVault.init();
  } catch (err) {
    console.error('[Aurallision] Firebase initialization error:', err);
    setSetupFeedback(
      err?.message || 'Failed to initialize Firebase runtime configuration.',
      true
    );
  }
});
