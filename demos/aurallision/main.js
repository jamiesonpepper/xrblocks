/**
 * main.js
 * Unified XR Blocks application entrypoint for Aurallision.
 * Renders Guardian controls, live reassurance chips, captions, alerts, and the
 * offset bottom-center status indicator in 3D inside the XR scene using the
 * Jetpack Glimmer aesthetic across WebXR headsets, desktop, and mobile browsers.
 */

import * as xb from 'xrblocks';
import { AuthVaultService } from './services/auth-vault.js';
import {
  createDefaultProfile,
  normalizeProfile,
} from './services/profile-config.js';
import { FeedbackEngine } from './services/feedback-engine.js';
import { GeminiLiveGuardian } from './services/gemini-live-guardian.js?v=4';
import { AurallisionSpatialHud } from './xr/aurallision-hud.js?v=4';

let edgeGlowTimer = null;
let xrInitialized = false;
let currentProfile = createDefaultProfile(['deaf_hoh']);

// Core Services
const authVault = new AuthVaultService();
const feedback = new FeedbackEngine();

// DOM References (Setup Dialog + Offscreen Keyboard Bridge + Screen Reader Live Regions)
const els = {
  video: document.getElementById('camera-feed'),
  setupOverlay: document.getElementById('setup-overlay'),
  xrKeyboardBridge: document.getElementById('xr-keyboard-bridge'),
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

const spatialHud = new AurallisionSpatialHud({
  onQuickDismiss: () => {
    feedback.flushAudio();
    clearEdgeGlows();
  },
  onTogglePause: () => {
    guardian.setPaused(!guardian.isPaused);
  },
  onToggleQuiet: () => {
    toggleQuietShield();
  },
  onOpenSetup: () => {
    hydrateProfileForm(currentProfile);
    els.setupOverlay.hidden = false;
  },
  onQuickPrompt: (prompt) => {
    guardian.sendTextPrompt(prompt);
  },
  onAskText: (text) => {
    guardian.sendTextPrompt(text);
    els.xrKeyboardBridge.value = '';
    els.xrKeyboardBridge.blur();
  },
  onSpeakAloud: (text) => {
    feedback.speakLocal(text, { force: true, interrupt: true });
    els.xrKeyboardBridge.value = '';
    els.xrKeyboardBridge.blur();
  },
  onFocusTextInput: () => {
    els.xrKeyboardBridge.value = spatialHud.draftText || '';
    els.xrKeyboardBridge.focus({ preventScroll: true });
  },
});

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

    // Sync WebXR session state for controller haptics
    const xrManager = xb.core?.renderer?.xr;
    if (xrManager) {
      xrManager.addEventListener('sessionstart', () => {
        feedback.setXRSession(xrManager.getSession());
        spatialHud.setActiveVisible(true);
      });
      xrManager.addEventListener('sessionend', () => {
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

// ---------- Peripheral Edge Glows (Viewport Reinforcement) ----------

function clearEdgeGlows() {
  if (edgeGlowTimer) {
    clearTimeout(edgeGlowTimer);
    edgeGlowTimer = null;
  }
  for (const el of [els.glowLeft, els.glowRight, els.glowFront, els.glowBehind]) {
    el.classList.remove('active');
  }
}

function triggerEdgeGlow(tier, direction, autoClearMs = 5500) {
  clearEdgeGlows();
  if (!currentProfile.outputs.visualHud && tier !== 'offline') return;

  const activate = (el) => el.classList.add('active');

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

  if (autoClearMs > 0) {
    edgeGlowTimer = setTimeout(() => clearEdgeGlows(), autoClearMs);
  }
}

// ---------- Guardian Event Router ----------

function handleGuardianEvent(ev) {
  switch (ev.type) {
    case 'status': {
      const sensorSummary =
        ev.hasMic && ev.hasCam
          ? `Mic + Cam ${ev.fps || 1}fps`
          : ev.hasMic
            ? 'Audio-Only'
            : ev.hasCam
              ? 'Vision-Only'
              : 'Sensors Off';

      spatialHud.setStatus(ev.status, ev.detail, sensorSummary);

      if (ev.status === 'offline') {
        els.srUrgent.textContent = 'Guardian offline. Not monitoring. Reconnecting automatically.';
        triggerEdgeGlow('offline', 'around', 0);
      } else if (ev.status === 'active') {
        clearEdgeGlows();
        els.srPolite.textContent = 'Guardian active.';
      }
      break;
    }

    case 'alert': {
      const { alert } = ev;
      spatialHud.showAlert(alert);

      if (alert.tier >= 3) {
        els.srUrgent.textContent = `${alert.headline}. ${alert.detail || ''}`;
        triggerEdgeGlow(3, alert.direction || 'front', 6500);
      } else if (alert.tier === 2) {
        els.srPolite.textContent = `${alert.headline}. ${alert.detail || ''}`;
        triggerEdgeGlow(2, alert.direction || 'front', 5000);
      }
      break;
    }

    case 'caption': {
      if (ev.source === 'environment') {
        spatialHud.setCaption(ev.text);
      } else {
        spatialHud.setCaption(`Aurallision: ${ev.text}`);
      }
      break;
    }

    case 'sensor_warning':
    case 'error': {
      spatialHud.showAlert({
        id: `sys_${ev.timestamp}`,
        tier: 2,
        category: 'system',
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
    spatialHud.setMenuExpanded(false);
    clearEdgeGlows();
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

    await initXRBlocks();
    els.setupOverlay.hidden = true;
    els.closeSetupBtn.hidden = false;
    spatialHud.setMenuExpanded(false);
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
});

els.voiceGuideBtn.addEventListener('click', () => {
  feedback.speakLocal(
    'Welcome to Aurallision. Step one: Sign in with your Google account. Step two: Paste and save your Gemini API key into your private Firestore vault. Step three: Choose Deaf or Hard of Hearing, Blind or Low Vision, or Neurodivergent presets, then activate Aurallision Guardian.',
    { force: true, interrupt: true }
  );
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

// Offscreen keyboard bridge -> mirrors keystrokes live into the 3D XR Glimmer input surface
els.xrKeyboardBridge.addEventListener('input', () => {
  spatialHud.setDraftText(els.xrKeyboardBridge.value);
});

els.xrKeyboardBridge.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    const text = els.xrKeyboardBridge.value.trim();
    if (text) {
      guardian.sendTextPrompt(text);
      els.xrKeyboardBridge.value = '';
      spatialHud.setDraftText('');
      spatialHud.setMenuExpanded(false);
    }
    els.xrKeyboardBridge.blur();
  } else if (e.key === 'Escape') {
    e.preventDefault();
    spatialHud.setInputFocused(false);
    els.xrKeyboardBridge.blur();
  }
});

els.xrKeyboardBridge.addEventListener('blur', () => {
  spatialHud.setInputFocused(false);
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
    clearEdgeGlows();
    spatialHud.dismissAlert();
    if (e.key === 'Escape' && spatialHud.menuExpanded) {
      spatialHud.setMenuExpanded(false);
    }
  } else if (e.key.toLowerCase() === 'm' && els.setupOverlay.hidden) {
    spatialHud.toggleMenu();
  } else if (e.key.toLowerCase() === 'p' && els.setupOverlay.hidden) {
    guardian.setPaused(!guardian.isPaused);
  } else if (e.key.toLowerCase() === 'q' && els.setupOverlay.hidden) {
    toggleQuietShield();
  } else if (e.key === ',' && els.setupOverlay.hidden) {
    hydrateProfileForm(currentProfile);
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
