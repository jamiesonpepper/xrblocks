/**
 * main.js
 * Unified XR Blocks application entrypoint for Aurallision.
 * Renders Guardian controls, live reassurance chips, captions, alerts, and the
 * offset bottom-center status indicator in 3D inside the XR scene using the
 * Jetpack Glimmer aesthetic across WebXR headsets, desktop, and mobile browsers.
 */

import { GoogleGenAI } from '@google/genai';
import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import * as xb from 'xrblocks';
import { AuthVaultService } from './services/auth-vault.js?v=19';
import {
  createDefaultProfile,
  normalizeProfile,
  hasHardOfHearingOptions,
  parseTriggerPhrases,
} from './services/profile-config.js?v=19';
import { FeedbackEngine } from './services/feedback-engine.js?v=19';
import { GeminiLiveGuardian } from './services/gemini-live-guardian.js?v=19';
import { LocalReflexEngine } from './services/local-reflex-engine.js?v=19';
import {
  OPTICS_MODES,
  detectBrowserDeviceProfile,
  resolveSessionDeviceProfile,
  getEffectiveOpticsMode,
  loadSavedOpticsOverride,
  saveOpticsOverride,
} from './services/device-profile.js?v=19';
import {
  VDO_VIEWPORT_POSITIONS,
  parseVdoNinjaInput,
  getInitialVdoNinjaLink,
  saveVdoNinjaLink,
  clearSavedVdoNinjaLink,
  loadVdoViewportPrefs,
  saveVdoViewportPrefs,
} from './services/vdo-ninja-camera.js?v=19';
import {
  VoiceMenuNavigator,
  VOICE_COMMAND_CHEATSHEET,
} from './services/voice-menu-navigator.js?v=19';
import { AurallisionSpatialHud } from './xr/aurallision-hud.js?v=19';

// Self-heal if a browser initially loaded a pre-fix cached index.html from disk cache:
// strip any legacy rear-cam training elements immediately and refresh the cached HTML once.
if (typeof document !== 'undefined') {
  let foundStaleTrainingDom = false;
  for (const legacyId of ['opt-webai-vdo', 'face-source-select', 'face-file-row']) {
    const legacyEl = document.getElementById(legacyId);
    if (legacyEl) {
      foundStaleTrainingDom = true;
      (legacyEl.closest('label') || legacyEl).remove();
    }
  }
  document
    .querySelectorAll('#cue-modality-select option[value="vdo"], #face-source-select option[value="vdo"]')
    .forEach((opt) => {
      foundStaleTrainingDom = true;
      opt.remove();
    });
  if (foundStaleTrainingDom && typeof window !== 'undefined') {
    try {
      if (sessionStorage.getItem('aurallision_html_revalidated') !== 'v19') {
        sessionStorage.setItem('aurallision_html_revalidated', 'v19');
        fetch(window.location.pathname, { cache: 'reload' })
          .then(() => window.location.reload())
          .catch(() => {});
      }
    } catch {}
  }
}

let edgeGlowTimer = null;
let vdoInputDebounceTimer = null;
let vdoSetupPreviewTimer = null;
let voiceStatusPillTimer = null;
let activeDictationGeneration = 0;
let cancelActiveAudioDictation = null;
let armedSetupClearScope = null;
let armedSetupClearTimer = null;
let suppressBridgeBlur = false;
let xrInitialized = false;
let xrInitPromise = null;
let currentProfile = createDefaultProfile(['deaf_hoh']);
let vdoRuntimeState = { state: 'idle', detail: '', isStreaming: false };
let vdoViewportPrefs = loadVdoViewportPrefs();
let deviceProfile = {
  detectedOptics: OPTICS_MODES.DESKTOP_2D,
  deviceName: 'Detecting...',
  immersiveArSupported: false,
  immersiveVrSupported: false,
  xrSupported: false,
  preferredSessionMode: null,
  blendMode: null,
};
let opticsOverride = loadSavedOpticsOverride();

// Core Services
const authVault = new AuthVaultService();
const feedback = new FeedbackEngine();

// DOM References (Setup Dialog + Split VDO Capture/Display Videos + Screen Reader Live Regions)
const els = {
  video: document.getElementById('camera-feed'),
  vdoVideo: document.getElementById('vdo-camera-feed'),
  vdoDisplayVideo: document.getElementById('vdo-display-feed'),
  vdoPipCard: document.getElementById('vdo-pip-card'),
  vdoPipBadge: document.getElementById('vdo-pip-badge'),
  vdoPipPosBtn: document.getElementById('vdo-pip-pos-btn'),
  vdoPipSmallerBtn: document.getElementById('vdo-pip-smaller-btn'),
  vdoPipLargerBtn: document.getElementById('vdo-pip-larger-btn'),
  vdoPipHideBtn: document.getElementById('vdo-pip-hide-btn'),
  vdoRestoreBtn: document.getElementById('vdo-restore-btn'),
  vdoPipPlaceholder: document.getElementById('vdo-pip-placeholder'),
  setupOverlay: document.getElementById('setup-overlay'),
  detectedDeviceBadge: document.getElementById('detected-device-badge'),
  optOpticsMode: document.getElementById('opt-optics-mode'),
  setupXrBtn: document.getElementById('setup-xr-btn'),
  xrModeBtn: document.getElementById('xr-mode-btn'),
  voiceStatusPill: document.getElementById('voice-status-pill'),
  vdoNinjaInput: document.getElementById('vdo-ninja-input'),
  connectVdoBtn: document.getElementById('connect-vdo-btn'),
  clearVdoBtn: document.getElementById('clear-vdo-btn'),
  vdoSetupPreviewRow: document.getElementById('vdo-setup-preview-row'),
  vdoSetupPreviewCanvas: document.getElementById('vdo-setup-preview-canvas'),
  vdoSetupPreviewTitle: document.getElementById('vdo-setup-preview-title'),
  optVdoPos: document.getElementById('opt-vdo-pos'),
  optVdoScale: document.getElementById('opt-vdo-scale'),
  vdoScaleVal: document.getElementById('vdo-scale-val'),
  optVdoHidden: document.getElementById('opt-vdo-hidden'),
  optVoiceNav: document.getElementById('opt-voice-nav'),
  voiceCommandsBtn: document.getElementById('voice-commands-btn'),
  voiceNavBadge: document.getElementById('voice-nav-badge'),
  vdoStatusText: document.getElementById('vdo-status-text'),
  vaultDetails: document.getElementById('vault-details'),
  xrKeyboardForm: document.getElementById('xr-keyboard-form'),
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
  webaiSection: document.getElementById('webai-section'),
  webaiStatusBadge: document.getElementById('webai-status-badge'),
  optWebaiAudio: document.getElementById('opt-webai-audio'),
  optWebaiVideo: document.getElementById('opt-webai-video'),
  optWebaiFace: document.getElementById('opt-webai-face'),
  cueLabelInput: document.getElementById('cue-label-input'),
  cueModalitySelect: document.getElementById('cue-modality-select'),
  cueTierSelect: document.getElementById('cue-tier-select'),
  trainCueBtn: document.getElementById('train-cue-btn'),
  webaiTrainStatus: document.getElementById('webai-train-status'),
  cuesMgmtRow: document.getElementById('cues-mgmt-row'),
  cuesMgmtSummary: document.getElementById('cues-mgmt-summary'),
  clearCuesBtn: document.getElementById('clear-cues-btn'),
  trainedCuesList: document.getElementById('trained-cues-list'),
  faceNameInput: document.getElementById('face-name-input'),
  trainFaceBtn: document.getElementById('train-face-btn'),
  facePreviewRow: document.getElementById('face-preview-row'),
  faceCropCanvas: document.getElementById('face-crop-canvas'),
  faceTrainStatus: document.getElementById('face-train-status'),
  facesMgmtRow: document.getElementById('faces-mgmt-row'),
  facesMgmtSummary: document.getElementById('faces-mgmt-summary'),
  clearFacesBtn: document.getElementById('clear-faces-btn'),
  trainedFacesList: document.getElementById('trained-faces-list'),
  weightsVaultBar: document.getElementById('weights-vault-bar'),
  weightsVaultSummary: document.getElementById('weights-vault-summary'),
  clearAllWeightsBtn: document.getElementById('clear-all-weights-btn'),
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

/**
 * Lightweight WebXR Raw Camera Access (`camera-access`) frame sampler for Android XR
 * (Samsung Galaxy XR & XREAL Aura) when standard 2D `getUserMedia` is not exposed during XR.
 * Only samples ~2 FPS offscreen while Guardian needs a camera source and `getUserMedia` is absent.
 */
class XRRawCameraSampler extends xb.Script {
  constructor() {
    super();
    this.canvas = document.createElement('canvas');
    this.canvas.width = 640;
    this.canvas.height = 360;
    this.ctx = this.canvas.getContext('2d');
    this.hasValidFrame = false;
    this._lastCaptureMs = 0;
    this._busy = false;
    this._extTexture = null;
    this._renderTarget = null;
    this._quad = null;
    this._pixelBuf = null;
  }

  getLatestCanvas() {
    return this.hasValidFrame ? this.canvas : null;
  }

  update(_time, frame) {
    if (!frame || this._busy) return;
    const isTrainingLocal = Boolean(
      localReflex?.isTraining || localReflex?.hasPendingFaceQuery
    );
    if (!isTrainingLocal) {
      if (!guardian?.shouldRun || guardian.isPaused || guardian.hasCam) return;
      if (!currentProfile?.sensors?.camera) return;
    }

    const now = performance.now();
    const minIntervalMs = isTrainingLocal ? 140 : 450;
    if (now - this._lastCaptureMs < minIntervalMs) return;

    const renderer = xb.core?.renderer;
    if (!renderer?.xr?.isPresenting) return;

    const binding = renderer.xr.getBinding?.();
    const refSpace = renderer.xr.getReferenceSpace?.();
    if (!binding || typeof binding.getCameraImage !== 'function' || !refSpace) {
      return;
    }

    const pose = frame.getViewerPose?.(refSpace);
    if (!pose?.views?.length) return;

    let glTexture = null;
    for (const view of pose.views) {
      if (view.camera) {
        try {
          glTexture = binding.getCameraImage(view.camera);
        } catch {
          glTexture = null;
        }
        if (glTexture) break;
      }
    }
    if (!glTexture) return;

    this._lastCaptureMs = now;
    this._busy = true;

    try {
      const w = 640;
      const h = 360;
      if (!this._renderTarget) {
        this._renderTarget = new THREE.WebGLRenderTarget(w, h, {
          colorSpace: THREE.SRGBColorSpace,
        });
        this._quad = new FullScreenQuad(
          new THREE.MeshBasicMaterial({ transparent: false })
        );
        this._pixelBuf = new Uint8Array(w * h * 4);
      }

      if (!this._extTexture) {
        this._extTexture = new THREE.ExternalTexture(glTexture);
        this._extTexture.minFilter = THREE.LinearFilter;
        this._extTexture.magFilter = THREE.LinearFilter;
        this._extTexture.colorSpace = THREE.SRGBColorSpace;
        this._extTexture.generateMipmaps = false;
      } else {
        this._extTexture.sourceTexture = glTexture;
      }

      const texProps = renderer.properties.get(this._extTexture);
      texProps.__webglTexture = glTexture;
      texProps.__version = 1;

      const prevTarget = renderer.getRenderTarget();
      const wasPresenting = renderer.xr.isPresenting;
      renderer.xr.isPresenting = false;
      renderer.setRenderTarget(this._renderTarget);
      this._quad.material.map = this._extTexture;
      this._quad.render(renderer);
      renderer.setRenderTarget(prevTarget);
      renderer.xr.isPresenting = wasPresenting;

      const readPromise = renderer.readRenderTargetPixelsAsync
        ? renderer.readRenderTargetPixelsAsync(
            this._renderTarget,
            0,
            0,
            w,
            h,
            this._pixelBuf
          )
        : Promise.resolve(
            renderer.readRenderTargetPixels(
              this._renderTarget,
              0,
              0,
              w,
              h,
              this._pixelBuf
            )
          );

      Promise.resolve(readPromise)
        .then(() => {
          // Flip WebGL bottom-up rows to top-down 2D canvas coordinates
          const rowBytes = w * 4;
          const flipped = new Uint8ClampedArray(w * h * 4);
          for (let y = 0; y < h; y++) {
            const srcOffset = (h - 1 - y) * rowBytes;
            flipped.set(
              this._pixelBuf.subarray(srcOffset, srcOffset + rowBytes),
              y * rowBytes
            );
          }
          this.ctx.putImageData(new ImageData(flipped, w, h), 0, 0);
          const wasValid = this.hasValidFrame;
          this.hasValidFrame = true;
          if (!wasValid) {
            guardian.notifyXRCameraAvailability(true);
          }
        })
        .catch(() => {})
        .finally(() => {
          this._busy = false;
        });
    } catch {
      this._busy = false;
    }
  }
}

const xrRawCameraSampler = new XRRawCameraSampler();

const localReflex = new LocalReflexEngine({
  onReflexAlert: (payload) => {
    guardian.ingestLocalReflexAlert(payload);
  },
  onFacePresenceChanged: (summary) => {
    guardian.notifyFacePresenceChanged(summary);
  },
  onStatusChange: (st) => {
    renderWebAiStatus(st);
  },
  onWeightsChanged: (modelPayload) => {
    guardian.notifyLocalModelsUpdated();
    if (!authVault.currentUser) return;
    authVault
      .saveReflexWeights(modelPayload)
      .then((saved) => {
        if (els.webaiTrainStatus) {
          if (saved && saved.classCount > 0) {
            const kb = (
              ((saved.weightsBase64?.length || 0) * 0.75 +
                (saved.biasBase64?.length || 0) * 0.75) /
              1024
            ).toFixed(1);
            els.webaiTrainStatus.textContent = `Synced ${saved.classCount} trained custom cue(s) (${kb} KB f16 weights) to your Firestore vault.`;
          } else {
            els.webaiTrainStatus.textContent =
              'Cleared custom trained cues from your Firestore vault.';
          }
        }
      })
      .catch((err) => {
        console.warn('[Aurallision] Failed saving reflex weights to Firestore:', err);
        if (els.webaiTrainStatus) {
          els.webaiTrainStatus.textContent = `Trained locally (Firestore sync notice: ${err?.message || 'save failed'}).`;
        }
      });
  },
  onFaceWeightsChanged: (modelPayload) => {
    guardian.notifyLocalModelsUpdated();
    if (!authVault.currentUser) return;
    authVault
      .saveFaceWeights(modelPayload)
      .then((saved) => {
        if (els.facePreviewRow) els.facePreviewRow.hidden = false;
        if (els.faceTrainStatus) {
          if (saved && saved.classCount > 0) {
            const kb = (
              ((saved.weightsBase64?.length || 0) * 0.75 +
                (saved.biasBase64?.length || 0) * 0.75) /
              1024
            ).toFixed(1);
            els.faceTrainStatus.textContent = `Synced ${saved.classCount} enrolled FaceID profile(s) (${kb} KB f16 weights) to your Firestore vault.`;
          } else {
            els.faceTrainStatus.textContent =
              'Cleared enrolled FaceID profiles from your Firestore vault.';
          }
        }
      })
      .catch((err) => {
        console.warn('[Aurallision] Failed saving face weights to Firestore:', err);
        if (els.faceTrainStatus) {
          els.faceTrainStatus.textContent = `Enrolled locally (Firestore sync notice: ${err?.message || 'save failed'}).`;
        }
      });
  },
});

const guardian = new GeminiLiveGuardian({
  feedbackEngine: feedback,
  videoElement: els.video,
  rearVideoElement: els.vdoVideo,
  rearDisplayVideoElement: els.vdoDisplayVideo,
  getXRCameraFrameSource: () => xrRawCameraSampler.getLatestCanvas(),
  localReflexEngine: localReflex,
  onEvent: handleGuardianEvent,
});

const spatialHud = new AurallisionSpatialHud({
  vdoVideoElement: els.vdoDisplayVideo,
  getVdoVideoSource: () => guardian.vdoService.getDisplayDrawable(),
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
    // Exit immersive XR cleanly if opening the 2D Setup dialog from inside WebXR
    const activeSession = xb.core?.renderer?.xr?.getSession?.();
    if (activeSession) {
      activeSession.end().catch(() => {});
    }
    hydrateProfileForm(currentProfile);
    els.setupOverlay.hidden = false;
    applyDeviceOpticsState();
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
  onFocusTextInput: (target = 'ask', initialValue = undefined) => {
    els.xrKeyboardBridge.dataset.inputTarget = target;
    const val =
      typeof initialValue === 'string'
        ? initialValue
        : (target === 'train' ? spatialHud.trainDraftLabel : spatialHud.draftText) || '';
    els.xrKeyboardBridge.value = val;
    // Blur-then-focus synchronously inside the trusted click / WebXR 'select' event so the
    // browser always summons the native OS Virtual Keyboard (Meta Horizon OS, Android XR, iOS, Android, Desktop).
    suppressBridgeBlur = true;
    if (document.activeElement === els.xrKeyboardBridge) {
      els.xrKeyboardBridge.blur();
    }
    suppressBridgeBlur = false;
    els.xrKeyboardBridge.focus({ preventScroll: true });
    try {
      const len = val.length;
      els.xrKeyboardBridge.setSelectionRange(len, len);
    } catch {}
  },
  onBlurTextInput: () => {
    suppressBridgeBlur = true;
    els.xrKeyboardBridge.blur();
    suppressBridgeBlur = false;
  },
  onEnterXR: () => {
    requestImmersiveXRWithGesture();
  },
  onChangeVdoViewport: (nextPrefs) => {
    applyVdoViewportPrefs(nextPrefs);
  },
  onTrainLocalModel: ({ kind, label }) => {
    startLocalModelTraining({ kind, label, tier: 2, fromXr: true });
  },
  onCancelTraining: () => {
    localReflex.cancelActiveTraining();
    spatialHud.setTrainingHudState(null);
  },
  onDictateTrainName: () => {
    toggleXrTrainNameDictation();
  },
  onQueryWhoIsHere: () => {
    queryWhoIsHere();
  },
  onRemoveLastModel: () => {
    removeLastLocalModelFromHud();
  },
  onDeleteTrainedItem: ({ kind, id, label }) => {
    if (kind === 'face') {
      localReflex.removeFace(id);
    } else {
      localReflex.removeCue(id);
    }
    feedback.playEarcon('active');
    showVoiceToast(`Cleared ${label}`);
    announceMenuGuidance(
      `Cleared ${kind === 'face' ? 'face profile' : 'custom cue'} ${label}.`,
      { caption: `✓ Cleared ${kind === 'face' ? 'FaceID' : 'Cue'}: "${label}"` }
    );
  },
  onRenameTrainedItem: ({ kind, id, oldLabel, newLabel }) => {
    const clean = String(newLabel || '').trim();
    if (!clean) return;
    if (kind === 'face') {
      localReflex.renameFace(id, clean);
    } else {
      localReflex.renameCue(id, clean);
    }
    feedback.playEarcon('active');
    showVoiceToast(`Renamed: ${clean}`);
    announceMenuGuidance(`Renamed ${oldLabel} to ${clean}.`, {
      caption: `✓ Renamed "${oldLabel}" → "${clean}"`,
    });
  },
  onClearWeights: ({ scope }) => {
    clearTrainedWeightsByScope(scope);
  },
  onMenuAnnouncement: ({ spoken, caption, interrupt = true }) => {
    announceMenuGuidance(spoken, { caption, interrupt });
  },
});

/**
 * Returns true when interactive menu options, submenus, and trainer prompts should be read aloud:
 * enabled whenever Spoken Audio, Deaf / Hard of Hearing options, or Voice Menu Navigation are active.
 */
function shouldReadMenuAloud() {
  return Boolean(
    currentProfile?.outputs?.spokenAudio ||
      hasHardOfHearingOptions(currentProfile) ||
      voiceNav?.enabled
  );
}

function announceMenuGuidance(
  spokenText,
  { caption = null, interrupt = true } = {}
) {
  const spoken = String(spokenText || '').trim();
  if (!spoken) return Promise.resolve(false);

  const captionLine = String(caption ?? spoken).trim();
  if (
    captionLine &&
    (currentProfile?.outputs?.liveCaptions ||
      hasHardOfHearingOptions(currentProfile))
  ) {
    spatialHud.setCaption(captionLine);
  }
  if (els.srPolite) {
    els.srPolite.textContent = spoken;
  }
  if (shouldReadMenuAloud()) {
    return feedback.speakLocal(spoken, { force: true, interrupt });
  }
  return Promise.resolve(false);
}

function applyVdoViewportPrefs(nextPrefs) {
  vdoViewportPrefs = saveVdoViewportPrefs(nextPrefs);
  if (els.optVdoPos) els.optVdoPos.value = vdoViewportPrefs.position;
  if (els.optVdoScale) els.optVdoScale.value = String(vdoViewportPrefs.scale);
  if (els.vdoScaleVal) {
    els.vdoScaleVal.textContent = `${Math.round(vdoViewportPrefs.scale * 100)}%`;
  }
  if (els.optVdoHidden) els.optVdoHidden.checked = vdoViewportPrefs.hidden;

  spatialHud.setVdoViewportPrefs(vdoViewportPrefs);
  syncVdoVisualMonitorState();
}

// ---------- Device Optics, VDO HoH Monitor & Unified XR Blocks Initialization ----------

function isWebXRAvailable() {
  return Boolean(
    deviceProfile.xrSupported ||
      deviceProfile.immersiveArSupported ||
      deviceProfile.immersiveVrSupported ||
      xb.core?.webXRSessionManager?.isXRSupported?.()
  );
}

function syncVdoVisualMonitorState() {
  const activeLink = (els.vdoNinjaInput?.value || guardian?.vdoNinjaLink || '').trim();
  const parsedLink = parseVdoNinjaInput(activeLink);
  const setupOpen = Boolean(els.setupOverlay && !els.setupOverlay.hidden);
  const isPresenting = Boolean(xb.core?.renderer?.xr?.isPresenting);
  const liveDrawable = guardian?.vdoService?.getDisplayDrawable?.() || null;
  const isStreaming = Boolean(vdoRuntimeState.isStreaming || liveDrawable);

  // Display whenever a valid VDO.Ninja link is configured and user has not checked "Hide Viewport"
  const eligibleToDisplay = Boolean(parsedLink);
  const shouldDisplayVdo = Boolean(eligibleToDisplay && !vdoViewportPrefs.hidden);

  let statusText = 'Waiting for VDO.Ninja...';
  if (isStreaming) {
    statusText = 'Rear VDO Live';
  } else if (vdoRuntimeState.state === 'connecting') {
    statusText = 'Connecting VDO...';
  } else if (vdoRuntimeState.state === 'error') {
    statusText = 'VDO link error';
  } else if (vdoRuntimeState.state === 'disconnected') {
    statusText = 'VDO disconnected';
  }

  // Inline Setup Live VDO Preview row (lets user verify stream immediately before entering XR)
  if (els.vdoSetupPreviewRow) {
    els.vdoSetupPreviewRow.hidden = !activeLink;
    if (els.vdoSetupPreviewTitle) {
      els.vdoSetupPreviewTitle.textContent = isStreaming
        ? '● VDO.Ninja Rear Stream Live'
        : vdoRuntimeState.state === 'error'
          ? '⚠ VDO.Ninja Link Issue'
          : '◌ Connecting VDO.Ninja Stream...';
    }
  }
  syncVdoSetupPreviewLoop(Boolean(setupOpen && activeLink));

  // 1. 2D / Non-immersive PiP Monitor (customizable 8 positions, scalable, hideable)
  if (els.vdoPipCard) {
    const show2dPip = Boolean(shouldDisplayVdo && !isPresenting && !setupOpen);
    els.vdoPipCard.dataset.vdoPos = vdoViewportPrefs.position;
    els.vdoPipCard.style.setProperty('--vdo-scale', String(vdoViewportPrefs.scale));
    els.vdoPipCard.classList.toggle('vdo-pip-hidden', !show2dPip);
    if (!show2dPip) {
      els.vdoPipCard.classList.remove('zoomed');
    }
    if (els.vdoPipBadge) {
      els.vdoPipBadge.textContent = isStreaming ? '● REAR' : '◌ REAR';
    }
    if (els.vdoPipPlaceholder) {
      els.vdoPipPlaceholder.hidden = isStreaming;
      els.vdoPipPlaceholder.textContent = statusText;
    }
  }

  if (els.vdoRestoreBtn) {
    els.vdoRestoreBtn.hidden = Boolean(
      !eligibleToDisplay || !vdoViewportPrefs.hidden || isPresenting || setupOpen
    );
  }

  // 2. 3D Spatial HUD Monitor (8 positions, scalable, hideable inside WebXR)
  spatialHud.setVdoViewportPrefs(vdoViewportPrefs);
  spatialHud.setVdoMonitorState({
    enabled: eligibleToDisplay,
    streaming: isStreaming,
    statusText,
    xrPresenting: isPresenting,
  });
}

function syncVdoSetupPreviewLoop(shouldRunPreview) {
  if (!shouldRunPreview) {
    if (vdoSetupPreviewTimer) {
      clearInterval(vdoSetupPreviewTimer);
      vdoSetupPreviewTimer = null;
    }
    return;
  }
  if (vdoSetupPreviewTimer) return;

  vdoSetupPreviewTimer = setInterval(() => {
    const canvas = els.vdoSetupPreviewCanvas;
    if (!canvas || els.setupOverlay?.hidden) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const vid = guardian?.vdoService?.getDisplayDrawable?.();
    if (vid && vid.readyState >= 2 && vid.videoWidth > 0) {
      ctx.drawImage(vid, 0, 0, canvas.width, canvas.height);
      if (!vdoRuntimeState.isStreaming) {
        vdoRuntimeState.isStreaming = true;
        syncVdoVisualMonitorState();
      }
    } else {
      ctx.fillStyle = '#07090e';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = 'rgba(255,255,255,0.72)';
      ctx.font = '600 12px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(
        vdoRuntimeState.state === 'error' ? 'Invalid Link' : 'Waiting for video...',
        canvas.width / 2,
        canvas.height / 2
      );
    }
  }, 90);
}

function applyDeviceOpticsState() {
  const effectiveOptics = getEffectiveOpticsMode(deviceProfile, opticsOverride);
  const isPresenting = Boolean(xb.core?.renderer?.xr?.isPresenting);
  const xrReady = isWebXRAvailable();
  const setupOpen = Boolean(els.setupOverlay && !els.setupOverlay.hidden);

  document.body.dataset.deviceOptics = effectiveOptics;
  document.body.dataset.xrActive = String(isPresenting);

  if (els.detectedDeviceBadge) {
    const modeTag =
      opticsOverride !== OPTICS_MODES.AUTO
        ? `${deviceProfile.deviceName} • Override: ${
            effectiveOptics === OPTICS_MODES.DISPLAY_GLASSES
              ? 'Display Glasses'
              : effectiveOptics === OPTICS_MODES.PASSTHROUGH_XR
                ? 'Passthrough XR'
                : '2D'
          }`
        : deviceProfile.deviceName;
    els.detectedDeviceBadge.textContent = modeTag;
  }

  if (els.setupXrBtn) {
    if (isPresenting) {
      els.setupXrBtn.disabled = false;
      els.setupXrBtn.textContent = 'XR Session Active';
    } else if (xrReady) {
      els.setupXrBtn.disabled = false;
      els.setupXrBtn.textContent = 'Enter XR Mode';
    } else {
      els.setupXrBtn.disabled = true;
      els.setupXrBtn.textContent = 'WebXR Unavailable (2D Mode)';
    }
  }

  if (els.launchBtn) {
    els.launchBtn.textContent = xrReady
      ? 'Activate & Enter XR'
      : 'Activate Aurallision Guardian';
  }

  if (els.xrModeBtn) {
    els.xrModeBtn.hidden = Boolean(!xrReady || isPresenting || setupOpen);
  }

  spatialHud.setOpticsMode(effectiveOptics);
  spatialHud.setEnterXRVisible(Boolean(xrReady && !isPresenting));
  syncVdoVisualMonitorState();

  try {
    xb.core?.renderer?.setClearColor?.(0x000000, 0);
  } catch {
    // Renderer may not be initialized yet
  }
}

async function initXRBlocks() {
  if (xrInitialized) return;
  if (xrInitPromise) return xrInitPromise;

  xrInitPromise = (async () => {
    try {
      const options = new xb.Options();
      // Suppress default full-page XR splash & virtual 3D Living Room Simulator;
      // we provide explicit Jetpack Glimmer "Enter XR Mode" buttons + direct-to-XR launch.
      if (options.xrButton) options.xrButton.enabled = false;
      options.enableSimulator = false;
      options.fallbackToVR = true;
      if (options.simulator) {
        options.simulator.scenePath = null;
        options.simulator.scenePlanesPath = null;
        if (options.simulator.modeIndicator) {
          options.simulator.modeIndicator.enabled = false;
        }
        if (options.simulator.instructions) {
          options.simulator.instructions.enabled = false;
        }
        if (options.simulator.handPosePanel) {
          options.simulator.handPosePanel.enabled = false;
        }
      }
      // Keep pointing rays and reticles enabled so XR hands/controllers can aim cleanly
      if (options.reticles) options.reticles.enabled = true;
      if (options.controllers) {
        options.controllers.enabled = true;
        options.controllers.visualizeRays = true;
      }
      if (options.hands) options.hands.enabled = true;

      xb.add(spatialHud);
      xb.add(xrRawCameraSampler);
      await xb.init(options);
      xrInitialized = true;

      // Request optional WebXR Raw Camera Access (`camera-access`) for Galaxy XR & XREAL Aura
      const sessionMgr = xb.core?.webXRSessionManager;
      const sessionOpts = sessionMgr?.getSessionOptions?.();
      if (sessionOpts) {
        const optFeatures = Array.isArray(sessionOpts.optionalFeatures)
          ? sessionOpts.optionalFeatures
          : [];
        if (!optFeatures.includes('camera-access')) {
          optFeatures.push('camera-access');
        }
        if (!optFeatures.includes('hand-tracking')) {
          optFeatures.push('hand-tracking');
        }
        sessionOpts.optionalFeatures = optFeatures;
      }

      if (sessionMgr) {
        if (sessionMgr.isXRSupported?.()) {
          deviceProfile.xrSupported = true;
        }
        sessionMgr.addEventListener?.('ready', () => {
          deviceProfile.xrSupported = true;
          applyDeviceOpticsState();
        });
        sessionMgr.addEventListener?.('unsupported', () => {
          applyDeviceOpticsState();
        });
        sessionMgr.addEventListener?.('sessionerror', (ev) => {
          const msg = ev?.error?.message || 'Could not start WebXR session.';
          console.warn('[Aurallision] WebXR sessionerror:', ev?.error || msg);
          setSetupFeedback(
            `WebXR notice: ${msg} Tap "Enter XR Mode" once permissions are granted.`,
            false
          );
          applyDeviceOpticsState();
        });
      }

      xb.core?.renderer?.setClearColor?.(0x000000, 0);
      spatialHud.attachPointerEvents();

      // Sync WebXR session lifecycle & inspect session.environmentBlendMode (`additive` vs `alpha-blend`)
      const xrManager = xb.core?.renderer?.xr;
      if (xrManager) {
        let activeSessionSelectHandler = null;
        let boundSession = null;
        xrManager.addEventListener('sessionstart', () => {
          const session = xrManager.getSession();
          boundSession = session;
          if (session && typeof session.addEventListener === 'function') {
            activeSessionSelectHandler = (xrEv) => {
              const refSpace = xrManager.getReferenceSpace?.() || null;
              spatialHud.onNativeXRSelect(xrEv, refSpace);
            };
            session.addEventListener('select', activeSessionSelectHandler);
            spatialHud.setNativeXRSelectAttached(true);
          }
          deviceProfile = resolveSessionDeviceProfile(deviceProfile, session);
          feedback.setXRSession(session);
          applyDeviceOpticsState();
          spatialHud.setActiveVisible(true);
        });
        xrManager.addEventListener('sessionend', () => {
          if (boundSession && activeSessionSelectHandler) {
            try {
              boundSession.removeEventListener('select', activeSessionSelectHandler);
            } catch {}
          }
          boundSession = null;
          activeSessionSelectHandler = null;
          spatialHud.setNativeXRSelectAttached(false);
          xrRawCameraSampler.hasValidFrame = false;
          guardian.notifyXRCameraAvailability(false);
          feedback.setXRSession(null);
          deviceProfile = resolveSessionDeviceProfile(deviceProfile, null);
          applyDeviceOpticsState();
        });
      }

      applyDeviceOpticsState();
    } catch (err) {
      console.warn('[Aurallision] XR Blocks init warning:', err);
    }
  })();

  return xrInitPromise;
}

/**
 * Requests an immersive WebXR session synchronously on tick 0 of the user's click/tap
 * gesture, and waits for `sessionstart` (or `sessionerror`) before resolving so subsequent
 * `getUserMedia` calls never collide with or cancel the browser's XR transition.
 */
function requestImmersiveXRWithGesture() {
  if (xb.core?.renderer?.xr?.isPresenting) return Promise.resolve(true);

  const sessionMgr = xb.core?.webXRSessionManager;
  if (sessionMgr?.isXRSupported?.()) {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (ok) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        sessionMgr.removeEventListener?.('sessionstart', onStart);
        sessionMgr.removeEventListener?.('sessionerror', onErr);
        applyDeviceOpticsState();
        resolve(ok);
      };
      const onStart = () => finish(true);
      const onErr = () => finish(false);
      const timer = setTimeout(
        () => finish(Boolean(xb.core?.renderer?.xr?.isPresenting)),
        6000
      );

      sessionMgr.addEventListener?.('sessionstart', onStart);
      sessionMgr.addEventListener?.('sessionerror', onErr);

      try {
        sessionMgr.startSession();
      } catch (err) {
        console.warn('[Aurallision] startSession warning:', err);
        finish(false);
      }
    });
  }

  if (navigator.xr?.requestSession && xb.core?.renderer?.xr) {
    const mode = deviceProfile.preferredSessionMode || 'immersive-ar';
    return navigator.xr
      .requestSession(mode, {
        optionalFeatures: ['local-floor', 'hand-tracking', 'camera-access'],
      })
      .then((session) => xb.core.renderer.xr.setSession(session))
      .then(() => {
        applyDeviceOpticsState();
        return true;
      })
      .catch((err) => {
        console.warn('[Aurallision] Direct WebXR requestSession warning:', err?.message || err);
        applyDeviceOpticsState();
        return false;
      });
  }

  return Promise.resolve(false);
}

// ---------- Profile UI Binding ----------

function applyProfileToVisuals(profile) {
  currentProfile = normalizeProfile(profile);
  document.body.dataset.visualMode = currentProfile.visualMode;
  document.body.dataset.calmVisuals = String(currentProfile.calmVisuals);

  feedback.setProfile(currentProfile);
  spatialHud.setProfile(currentProfile);
  guardian.updateProfile(currentProfile);
  syncVdoVisualMonitorState();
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

  const triggerWords = parseTriggerPhrases(els.optTriggers.value);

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

function disarmSetupClearScope() {
  armedSetupClearScope = null;
  if (armedSetupClearTimer) {
    clearTimeout(armedSetupClearTimer);
    armedSetupClearTimer = null;
  }
  if (els.clearCuesBtn) {
    els.clearCuesBtn.classList.remove('armed');
    els.clearCuesBtn.textContent = 'Clear All Cues';
  }
  if (els.clearFacesBtn) {
    els.clearFacesBtn.classList.remove('armed');
    els.clearFacesBtn.textContent = 'Clear All Faces';
  }
  if (els.clearAllWeightsBtn) {
    els.clearAllWeightsBtn.classList.remove('armed');
    els.clearAllWeightsBtn.textContent = 'Clear All Weights & Trainings';
  }
}

function clearTrainedWeightsByScope(scope = 'all') {
  disarmSetupClearScope();
  feedback.playEarcon('active');
  if (scope === 'faces') {
    const n = localReflex.clearAllFaces();
    const msg = n > 0 ? `Cleared all ${n} enrolled FaceID profile(s) and weights.` : 'No enrolled faces to clear.';
    if (els.faceTrainStatus) els.faceTrainStatus.textContent = msg;
    showVoiceToast('Cleared All Faces');
    announceMenuGuidance(msg, { caption: msg });
    return n;
  }
  if (scope === 'cues') {
    const n = localReflex.clearAllCues();
    const msg = n > 0 ? `Cleared all ${n} custom sound and video cue(s) and weights.` : 'No custom cues to clear.';
    if (els.webaiTrainStatus) els.webaiTrainStatus.textContent = msg;
    showVoiceToast('Cleared All Cues');
    announceMenuGuidance(msg, { caption: msg });
    return n;
  }
  const { clearedFaces, clearedCues, totalCleared } = localReflex.clearAllWeights();
  const msg =
    totalCleared > 0
      ? `Cleared all trained weights (${clearedFaces} face(s), ${clearedCues} cue(s)) from device and Firestore.`
      : 'No trained weights to clear.';
  if (els.webaiTrainStatus) els.webaiTrainStatus.textContent = msg;
  if (els.faceTrainStatus) els.faceTrainStatus.textContent = msg;
  showVoiceToast('Cleared All Weights');
  announceMenuGuidance(msg, { caption: msg });
  return totalCleared;
}

function handleSetupBulkClearClick(scope, btnEl, confirmLabel) {
  if (armedSetupClearScope === scope) {
    clearTrainedWeightsByScope(scope);
    return;
  }
  disarmSetupClearScope();
  armedSetupClearScope = scope;
  if (btnEl) {
    btnEl.classList.add('armed');
    btnEl.textContent = confirmLabel;
  }
  setSetupFeedback(`${confirmLabel} Click again within 5 seconds to delete from device and Firestore.`);
  armedSetupClearTimer = setTimeout(() => {
    disarmSetupClearScope();
  }, 5500);
}

function buildManagedChipElement({
  badgeText,
  label,
  kind,
  onRename,
  onRetrain,
  onDelete,
}) {
  const chip = document.createElement('span');
  chip.className = 'cue-chip';

  const labelSpan = document.createElement('span');
  labelSpan.textContent = `${badgeText} ${label}`;

  const actions = document.createElement('span');
  actions.className = 'cue-chip-actions';

  const renameBtn = document.createElement('button');
  renameBtn.type = 'button';
  renameBtn.textContent = '✎';
  renameBtn.title = `Rename ${label}`;
  renameBtn.setAttribute('aria-label', `Rename ${kind} ${label}`);
  renameBtn.addEventListener('click', () => {
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'cue-chip-rename-input';
    input.value = label;
    input.maxLength = 48;
    input.setAttribute('aria-label', `New name for ${label}`);

    const commitRename = () => {
      const next = input.value.trim();
      if (next && next !== label) {
        onRename(next);
      } else {
        labelSpan.hidden = false;
        actions.hidden = false;
        input.remove();
      }
    };
    input.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        commitRename();
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        labelSpan.hidden = false;
        actions.hidden = false;
        input.remove();
      }
    });
    input.addEventListener('blur', commitRename, { once: true });

    labelSpan.hidden = true;
    actions.hidden = true;
    chip.insertBefore(input, actions);
    input.focus();
    input.select();
  });

  const retrainBtn = document.createElement('button');
  retrainBtn.type = 'button';
  retrainBtn.textContent = '↻';
  retrainBtn.title = `Retrain / refine ${label}`;
  retrainBtn.setAttribute('aria-label', `Retrain ${kind} ${label}`);
  retrainBtn.addEventListener('click', () => {
    onRetrain();
  });

  const delBtn = document.createElement('button');
  delBtn.type = 'button';
  delBtn.textContent = '×';
  delBtn.title = `Delete ${label} weights`;
  delBtn.setAttribute('aria-label', `Delete ${kind} ${label}`);
  delBtn.addEventListener('click', () => {
    onDelete();
  });

  actions.appendChild(renameBtn);
  actions.appendChild(retrainBtn);
  actions.appendChild(delBtn);
  chip.appendChild(labelSpan);
  chip.appendChild(actions);
  return chip;
}

function renderWebAiStatus(st) {
  if (els.optWebaiAudio && st?.prefs) {
    els.optWebaiAudio.checked = st.prefs.enableAudioReflex;
  }
  if (els.optWebaiVideo && st?.prefs) {
    els.optWebaiVideo.checked = st.prefs.enableFrontVideo;
  }
  if (els.optWebaiFace && st?.prefs) {
    els.optWebaiFace.checked = st.prefs.enableFaceRecognition;
  }

  const classes = Array.isArray(st?.trainedClasses) ? st.trainedClasses : [];
  const faces = Array.isArray(st?.trainedFaces) ? st.trainedFaces : [];
  const cueCount = classes.length;
  const faceCount = faces.length;

  if (els.webaiStatusBadge && st) {
    const parts = [];
    if (st.audio?.state === 'ready') parts.push('YAMNet');
    else if (st.audio?.state === 'loading') parts.push('YAMNet...');
    if (st.video?.state === 'ready') parts.push('FrontVision');
    else if (st.video?.state === 'loading') parts.push('FrontVision...');
    if (st.face?.state === 'ready') parts.push('FaceID');
    else if (st.face?.state === 'loading') parts.push('FaceID...');

    if (cueCount > 0) parts.push(`${cueCount} Cue${cueCount > 1 ? 's' : ''}`);
    if (faceCount > 0) parts.push(`${faceCount} Face${faceCount > 1 ? 's' : ''}`);
    els.webaiStatusBadge.textContent = parts.length ? parts.join(' • ') : 'WebAI Ready on Activate';
  }

  spatialHud.setEnrolledModelsSummary({
    faces,
    cues: classes,
  });

  if (els.cuesMgmtRow) {
    els.cuesMgmtRow.hidden = cueCount === 0;
    if (els.cuesMgmtSummary && cueCount > 0) {
      const approxCueKb = ((cueCount * 544 * 2) / 1024).toFixed(1);
      els.cuesMgmtSummary.textContent = `Trained Sound & Front-Video Cues (${cueCount}/16 • ~${approxCueKb} KB f16)`;
    }
  }

  if (els.facesMgmtRow) {
    els.facesMgmtRow.hidden = faceCount === 0;
    if (els.facesMgmtSummary && faceCount > 0) {
      const approxFaceKb = ((faceCount * 1280 * 2) / 1024).toFixed(1);
      els.facesMgmtSummary.textContent = `Enrolled FaceID Profiles (${faceCount}/16 • ~${approxFaceKb} KB f16)`;
    }
  }

  if (els.weightsVaultBar) {
    const totalModels = cueCount + faceCount;
    els.weightsVaultBar.hidden = totalModels === 0;
    if (els.weightsVaultSummary && totalModels > 0) {
      const totalKb = (((cueCount * 544 + faceCount * 1280) * 2) / 1024).toFixed(1);
      els.weightsVaultSummary.textContent = `Stored Local Weights: ${faceCount} Face(s), ${cueCount} Cue(s) (~${totalKb} KB f16 synced to Firestore)`;
    }
  }

  if (cueCount + faceCount === 0) {
    disarmSetupClearScope();
  }

  if (els.trainedCuesList && st) {
    els.trainedCuesList.textContent = '';
    for (const cue of classes) {
      const modTag = cue.modality === 'video' ? 'Front Video' : 'Audio';
      const sampleTag = cue.sampleCount ? ` • ${cue.sampleCount}s` : '';
      const chip = buildManagedChipElement({
        badgeText: `[${modTag} • T${cue.tier || 2}${sampleTag}]`,
        label: cue.label,
        kind: 'custom cue',
        onRename: (nextLabel) => localReflex.renameCue(cue.id, nextLabel),
        onRetrain: () =>
          startLocalModelTraining({
            kind: cue.modality === 'video' ? 'video' : 'audio',
            label: cue.label,
            tier: cue.tier || 2,
            fromXr: false,
          }),
        onDelete: () => localReflex.removeCue(cue.id),
      });
      els.trainedCuesList.appendChild(chip);
    }
  }

  if (els.trainedFacesList && st) {
    els.trainedFacesList.textContent = '';
    for (const person of faces) {
      const chip = buildManagedChipElement({
        badgeText: `[FaceID • ${person.sampleCount || 0}f]`,
        label: person.label,
        kind: 'enrolled face',
        onRename: (nextLabel) => localReflex.renameFace(person.id, nextLabel),
        onRetrain: () =>
          startLocalModelTraining({
            kind: 'face',
            label: person.label,
            tier: person.tier || 2,
            fromXr: false,
          }),
        onDelete: () => localReflex.removeFace(person.id),
      });
      els.trainedFacesList.appendChild(chip);
    }
  }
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
      const parts = [];
      if (ev.hasMic) parts.push('Mic');
      if (ev.hasCam) parts.push('Cam');
      if (ev.hasVdoCam) parts.push('Rear VDO');
      const hasVision = Boolean(ev.hasCam || ev.hasVdoCam);
      const sensorSummary = parts.length
        ? `${parts.join(' + ')}${hasVision ? ` ${ev.fps || 1}fps` : ''}`
        : 'Sensors Off';

      spatialHud.setStatus(ev.status, ev.detail, sensorSummary);
      voiceNav.setCloudTranscriptActive(
        Boolean(ev.status === 'active' && ev.hasMic && !guardian.isPaused)
      );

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

    case 'vdo_status': {
      vdoRuntimeState = {
        state: ev.state || 'idle',
        detail: ev.detail || '',
        isStreaming: Boolean(ev.isStreaming || ev.state === 'streaming'),
      };
      syncVdoVisualMonitorState();

      if (els.vdoStatusText) {
        const showingHud = !vdoViewportPrefs.hidden;
        if (ev.state === 'streaming') {
          els.vdoStatusText.textContent = showingHud
            ? `Connected: ${ev.detail} (live in Rear-View HUD + informing Gemini Live).`
            : `Connected: ${ev.detail} (viewport hidden — informing Gemini Live).`;
        } else if (ev.state === 'connecting') {
          els.vdoStatusText.textContent = ev.detail;
        } else if (ev.state === 'error' || ev.state === 'disconnected') {
          els.vdoStatusText.textContent = ev.detail;
        } else {
          els.vdoStatusText.textContent =
            'Paste a VDO.Ninja view link or Stream ID above to connect your rear camera.';
        }
      }
      break;
    }

    case 'vdo_capture_active': {
      if (els.vdoStatusText) {
        const showingHud = !vdoViewportPrefs.hidden;
        els.vdoStatusText.textContent = showingHud
          ? 'Rear VDO.Ninja stream split active: live in Rear-View HUD + sending rear-camera frames to Gemini Live.'
          : 'Rear VDO.Ninja stream active: sending rear-camera frames offscreen to Gemini Live.';
      }
      break;
    }

    case 'voice_transcript': {
      const matchedCmd = voiceNav.processTranscript(ev.text, {
        isFinal: Boolean(ev.isFinal),
      });
      if (matchedCmd) {
        // Prevent Gemini Live from speaking an unrelated conversational reply to a local menu command or name dictation
        guardian.suppressCurrentTurnOutput();
      }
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
    const activeSession = xb.core?.renderer?.xr?.getSession?.();
    if (activeSession) {
      activeSession.end().catch(() => {});
    }
    await guardian.stop();
    spatialHud.setActiveVisible(false);
    spatialHud.setMenuExpanded(false);
    spatialHud.setTrainerPanelOpen(false);
    spatialHud.setManagerPanelOpen(false);
    spatialHud.closeNamePrompt({ silent: true });
    clearEdgeGlows();
    els.setupOverlay.hidden = false;
    els.unauthPanel.hidden = false;
    els.authPanel.hidden = true;
    els.vaultSection.hidden = true;
    els.profileSection.hidden = true;
    if (els.webaiSection) els.webaiSection.hidden = true;
    els.saveProfileBtn.hidden = true;
    els.closeSetupBtn.hidden = true;
    els.launchBtn.disabled = true;
    els.geminiKeyInput.value = '';
    localReflex.hydrateWeights(null);
    localReflex.hydrateFaceWeights(null);
    voiceNav.setCloudTranscriptActive(false);
    vdoRuntimeState = { state: 'idle', detail: '', isStreaming: false };
    syncVdoVisualMonitorState();
    applyDeviceOpticsState();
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
    if (els.webaiSection) els.webaiSection.hidden = false;
    els.saveProfileBtn.hidden = false;

    if (state.eventType === 'signed_in') {
      localReflex.hydrateWeights(state.reflexWeights || null);
      localReflex.hydrateFaceWeights(state.faceWeights || null);
    }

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
      if (els.vaultDetails) els.vaultDetails.open = false;
    } else {
      els.savedKeyStatus.textContent =
        'No API key saved yet. Paste your Gemini API key below to store it securely under your UID.';
      els.deleteKeyBtn.hidden = true;
      els.launchBtn.disabled = true;
      if (els.vaultDetails) els.vaultDetails.open = true;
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

for (const toggleEl of [els.optCaptions, els.optHud, els.optAudio]) {
  if (toggleEl) {
    toggleEl.addEventListener('change', () => {
      applyProfileToVisuals(readProfileFromForm());
    });
  }
}

if (els.setupXrBtn) {
  els.setupXrBtn.addEventListener('click', async () => {
    voiceNav.nudgeFromUserGesture();
    guardian.vdoService.resumePlayback();
    const xrPromise = xrInitialized ? requestImmersiveXRWithGesture() : null;
    const profile = readProfileFromForm();
    const vdoNinjaLink = saveVdoNinjaLink(els.vdoNinjaInput?.value || '');
    applyProfileToVisuals(profile);
    if (vdoNinjaLink) {
      guardian.setVdoNinjaLink(vdoNinjaLink).catch(() => {});
    }

    if (!xrInitialized) {
      await initXRBlocks();
      await requestImmersiveXRWithGesture();
    } else {
      await xrPromise;
    }

    if (xb.core?.renderer?.xr?.isPresenting) {
      els.setupOverlay.hidden = true;
      els.closeSetupBtn.hidden = false;
      spatialHud.setMenuExpanded(false);
      spatialHud.setActiveVisible(true);
      applyDeviceOpticsState();
      syncVdoVisualMonitorState();

      if (authVault.hasSavedKey && guardian.status === 'idle') {
        authVault.saveProfile(profile).catch(() => {});
        const effectiveOptics = getEffectiveOpticsMode(deviceProfile, opticsOverride);
        guardian
          .start({
            apiKey: authVault.getGeminiApiKey(),
            profile,
            vdoNinjaLink,
            runtimeContext: {
              opticsMode: effectiveOptics,
              deviceName: deviceProfile.deviceName,
              expectXrCam: Boolean(isWebXRAvailable() && profile.sensors.camera),
            },
          })
          .catch((err) => {
            console.warn('[Aurallision] Guardian auto-start from Enter XR warning:', err);
          });
      }
    }
  });
}

if (els.xrModeBtn) {
  els.xrModeBtn.addEventListener('click', () => {
    requestImmersiveXRWithGesture();
  });
}

if (els.vdoPipCard) {
  els.vdoPipCard.addEventListener('click', () => {
    els.vdoPipCard.classList.toggle('zoomed');
  });
}

if (els.vdoPipPosBtn) {
  els.vdoPipPosBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const ids = VDO_VIEWPORT_POSITIONS.map((p) => p.id);
    const idx = ids.indexOf(vdoViewportPrefs.position);
    const nextPos = ids[(idx + 1) % ids.length];
    applyVdoViewportPrefs({ ...vdoViewportPrefs, hidden: false, position: nextPos });
  });
}

if (els.vdoPipSmallerBtn) {
  els.vdoPipSmallerBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    els.vdoPipCard?.classList.remove('zoomed');
    const nextScale = Math.max(0.45, Math.round((vdoViewportPrefs.scale - 0.12) * 100) / 100);
    applyVdoViewportPrefs({ ...vdoViewportPrefs, hidden: false, scale: nextScale });
  });
}

if (els.vdoPipLargerBtn) {
  els.vdoPipLargerBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    els.vdoPipCard?.classList.remove('zoomed');
    const nextScale = Math.min(1.5, Math.round((vdoViewportPrefs.scale + 0.12) * 100) / 100);
    applyVdoViewportPrefs({ ...vdoViewportPrefs, hidden: false, scale: nextScale });
  });
}

if (els.vdoPipHideBtn) {
  els.vdoPipHideBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    applyVdoViewportPrefs({ ...vdoViewportPrefs, hidden: true });
  });
}

if (els.vdoRestoreBtn) {
  els.vdoRestoreBtn.addEventListener('click', () => {
    applyVdoViewportPrefs({ ...vdoViewportPrefs, hidden: false });
  });
}

// Hydrate & bind Setup controls for Rear Viewport Position, Scale, and Hide
applyVdoViewportPrefs(vdoViewportPrefs);

if (els.optVdoPos) {
  els.optVdoPos.addEventListener('change', () => {
    applyVdoViewportPrefs({ ...vdoViewportPrefs, position: els.optVdoPos.value });
  });
}
if (els.optVdoScale) {
  els.optVdoScale.addEventListener('input', () => {
    applyVdoViewportPrefs({ ...vdoViewportPrefs, scale: Number(els.optVdoScale.value) });
  });
}
if (els.optVdoHidden) {
  els.optVdoHidden.addEventListener('change', () => {
    applyVdoViewportPrefs({ ...vdoViewportPrefs, hidden: els.optVdoHidden.checked });
  });
}

if (els.optTriggers) {
  els.optTriggers.addEventListener('change', () => {
    applyProfileToVisuals(readProfileFromForm());
  });
}

if (els.optWebaiAudio || els.optWebaiVideo || els.optWebaiFace) {
  const initPrefs = localReflex.prefs;
  if (els.optWebaiAudio) els.optWebaiAudio.checked = initPrefs.enableAudioReflex;
  if (els.optWebaiVideo) els.optWebaiVideo.checked = initPrefs.enableFrontVideo;
  if (els.optWebaiFace) els.optWebaiFace.checked = initPrefs.enableFaceRecognition;

  const onToggleWebAi = () => {
    localReflex.setPreferences({
      enableAudioReflex: els.optWebaiAudio ? els.optWebaiAudio.checked : true,
      enableFrontVideo: els.optWebaiVideo ? els.optWebaiVideo.checked : true,
      enableFaceRecognition: els.optWebaiFace ? els.optWebaiFace.checked : true,
    });
  };
  els.optWebaiAudio?.addEventListener('change', onToggleWebAi);
  els.optWebaiVideo?.addEventListener('change', onToggleWebAi);
  els.optWebaiFace?.addEventListener('change', onToggleWebAi);
}

/**
 * Encodes 16 kHz mono 16-bit PCM samples into a base64-encoded standard RIFF WAV file.
 */
function encodePcm16kToWavBase64(pcmSamples) {
  const numSamples = pcmSamples.length;
  const byteRate = 16000 * 2;
  const dataBytes = numSamples * 2;
  const buf = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buf);
  const writeStr = (offset, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, 16000, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataBytes, true);
  let outOffset = 44;
  for (let i = 0; i < numSamples; i++) {
    view.setInt16(outOffset, pcmSamples[i], true);
    outOffset += 2;
  }
  const bytes = new Uint8Array(buf);
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

/**
 * Direct microphone PCM -> Gemini Flash audio recognizer for spoken name dictation.
 * Works inside immersive WebXR on Meta Quest 3, Galaxy XR, and XREAL Aura where
 * webkitSpeechRecognition is unavailable or hardware-locked, reusing Guardian's open
 * 16 kHz PCM stream with zero extra getUserMedia contention when Guardian is running.
 */
async function captureSpokenNameDirectAudio({ isCancelled }) {
  const apiKey = authVault.getGeminiApiKey();
  if (!apiKey || apiKey.length < 10) return '';

  const pcmSamples = await new Promise((resolve) => {
    const preRoll = new Int16Array(5600); // ~350ms pre-roll so initial consonant is never clipped
    let preRollFilled = 0;
    const speechChunks = [];
    let speechSampleCount = 0;
    let voiceStarted = false;
    let lastVoiceAt = 0;
    const startedWaitAt = Date.now();
    let settled = false;
    let removeTap = null;
    let tempCleanup = null;

    const finishCapture = (samples) => {
      if (settled) return;
      settled = true;
      clearTimeout(maxWaitTimer);
      if (removeTap) removeTap();
      if (tempCleanup) tempCleanup();
      cancelActiveAudioDictation = null;
      resolve(samples);
    };

    cancelActiveAudioDictation = () => finishCapture(null);

    const onPcmChunk = (int16) => {
      if (settled || isCancelled()) {
        finishCapture(null);
        return;
      }
      if (!int16?.length) return;

      let sumSq = 0;
      for (let i = 0; i < int16.length; i++) {
        const v = int16[i] / 32768.0;
        sumSq += v * v;
      }
      const rms = Math.sqrt(sumSq / int16.length);
      const now = Date.now();

      if (!voiceStarted) {
        if (rms >= 0.011) {
          voiceStarted = true;
          lastVoiceAt = now;
          if (preRollFilled > 0) {
            speechChunks.push(preRoll.slice(preRoll.length - preRollFilled));
            speechSampleCount += preRollFilled;
          }
          speechChunks.push(new Int16Array(int16));
          speechSampleCount += int16.length;
        } else {
          // Maintain sliding 350ms pre-roll buffer
          if (int16.length >= preRoll.length) {
            preRoll.set(int16.subarray(int16.length - preRoll.length));
            preRollFilled = preRoll.length;
          } else {
            preRoll.copyWithin(0, int16.length);
            preRoll.set(int16, preRoll.length - int16.length);
            preRollFilled = Math.min(preRoll.length, preRollFilled + int16.length);
          }
          if (now - startedWaitAt > 6500) {
            finishCapture(null);
          }
        }
        return;
      }

      speechChunks.push(new Int16Array(int16));
      speechSampleCount += int16.length;
      if (rms >= 0.009) {
        lastVoiceAt = now;
      }

      // Complete once 850ms of silence follows >=250ms of speech, or after 3.4s of speech
      if (
        (speechSampleCount >= 4000 && now - lastVoiceAt >= 850) ||
        speechSampleCount >= 54400
      ) {
        const merged = new Int16Array(speechSampleCount);
        let offset = 0;
        for (const c of speechChunks) {
          merged.set(c, offset);
          offset += c.length;
        }
        finishCapture(merged);
      }
    };

    const maxWaitTimer = setTimeout(() => {
      if (voiceStarted && speechSampleCount >= 3200) {
        const merged = new Int16Array(speechSampleCount);
        let offset = 0;
        for (const c of speechChunks) {
          merged.set(c, offset);
          offset += c.length;
        }
        finishCapture(merged);
      } else {
        finishCapture(null);
      }
    }, 7800);

    if (guardian.shouldRun && guardian.hasMic && guardian.captureAudioCtx) {
      removeTap = guardian.addPcmTap(onPcmChunk);
    } else if (navigator.mediaDevices?.getUserMedia) {
      navigator.mediaDevices
        .getUserMedia({
          audio: {
            sampleRate: 16000,
            channelCount: 1,
            echoCancellation: true,
            noiseSuppression: true,
          },
        })
        .then(async (stream) => {
          if (settled || isCancelled()) {
            stream.getTracks().forEach((t) => t.stop());
            return;
          }
          const AudioCtx = window.AudioContext || window.webkitAudioContext;
          const ctx = new AudioCtx({ sampleRate: 16000 });
          if (ctx.state === 'suspended') await ctx.resume().catch(() => {});
          const src = ctx.createMediaStreamSource(stream);
          const proc = ctx.createScriptProcessor(2048, 1, 1);
          proc.onaudioprocess = (ev) => {
            const ch = ev.inputBuffer.getChannelData(0);
            const pcm = new Int16Array(ch.length);
            for (let i = 0; i < ch.length; i++) {
              const s = Math.max(-1, Math.min(1, ch[i]));
              pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
            }
            onPcmChunk(pcm);
          };
          src.connect(proc);
          proc.connect(ctx.destination);
          tempCleanup = () => {
            try {
              proc.disconnect();
              src.disconnect();
            } catch {}
            ctx.close().catch(() => {});
            stream.getTracks().forEach((t) => t.stop());
          };
        })
        .catch(() => finishCapture(null));
    } else {
      finishCapture(null);
    }
  });

  if (!pcmSamples || !pcmSamples.length || isCancelled()) return '';

  const wavBase64 = encodePcm16kToWavBase64(pcmSamples);
  const ai = new GoogleGenAI({ apiKey });
  for (const modelName of ['gemini-2.5-flash', 'gemini-2.0-flash']) {
    if (isCancelled()) return '';
    try {
      const resp = await ai.models.generateContent({
        model: modelName,
        contents: [
          {
            role: 'user',
            parts: [
              { inlineData: { mimeType: 'audio/wav', data: wavBase64 } },
              {
                text: 'Transcribe ONLY the short spoken person name or sound/visual cue name in this audio (1 to 4 words max, Title Case, no quotes or punctuation). Strip prefixes like "name is" or "call it". If only silence, coughs, or background noise are present, reply with the single word NONE.',
              },
            ],
          },
        ],
      });
      const raw = String(resp?.text || '')
        .replace(/^(?:the\s+name\s+is|name\s+is|call\s+them|call\s+it|named)\s+/i, '')
        .replace(/[^\p{L}\p{N}\s'-]/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 48);
      if (!raw || /^none$/i.test(raw)) return '';
      return raw;
    } catch (err) {
      console.warn(`[Aurallision] Spoken name transcription (${modelName}) warning:`, err?.message || err);
    }
  }
  return '';
}

/**
 * Hands-free voice dictation for Person / Cue Name inside the 3D Spatial XR Trainer Card & 3D Keyboard Prompt.
 * Combines live SpeechRecognition / Gemini Live transcript capture WITH direct 16 kHz PCM audio -> Gemini Flash
 * transcription so spoken names are reliably picked up on Quest 3, Galaxy XR, XREAL Aura, and 2D browsers.
 */
async function toggleXrTrainNameDictation() {
  if (spatialHud.dictatingTrainName) {
    activeDictationGeneration++;
    voiceNav.cancelNameDictation(false);
    cancelActiveAudioDictation?.();
    spatialHud.setDictatingTrainName(false);
    showVoiceToast('Name Dictation Cancelled');
    announceMenuGuidance('Name dictation cancelled.', {
      caption: 'Name Dictation Cancelled',
    });
    return;
  }

  const gen = ++activeDictationGeneration;
  voiceNav.nudgeFromUserGesture();
  guardian.suppressCurrentTurnOutput(11000);
  guardian.resetCurrentInputTurn();
  spatialHud.setDictatingTrainName(true);
  showVoiceToast('Speak Name Now...');

  // Finish speaking the short prompt BEFORE opening mic capture so headset speakers never self-transcribe
  await Promise.race([
    announceMenuGuidance('Say the name now.', {
      caption: '🎙 Listening — say the person or cue name now...',
      interrupt: true,
    }),
    new Promise((r) => setTimeout(r, 1250)),
  ]);
  if (gen !== activeDictationGeneration) return;

  feedback.playEarcon('active');
  feedback.triggerHaptics('paused');
  guardian.resetCurrentInputTurn();

  let resolved = false;
  const finishWithName = (rawCaptured) => {
    if (resolved || gen !== activeDictationGeneration) return;
    resolved = true;
    activeDictationGeneration++;
    voiceNav.cancelNameDictation(false);
    cancelActiveAudioDictation?.();
    spatialHud.setDictatingTrainName(false);

    const cleanName = String(rawCaptured || '').trim();
    if (cleanName) {
      spatialHud.setTrainDraftLabel(cleanName);
      if (els.faceNameInput) els.faceNameInput.value = cleanName;
      if (els.cueLabelInput) els.cueLabelInput.value = cleanName;
      if (
        els.xrKeyboardBridge &&
        els.xrKeyboardBridge.dataset.inputTarget === 'train'
      ) {
        els.xrKeyboardBridge.value = cleanName;
      }
      feedback.playEarcon('active');
      feedback.triggerHaptics('tier2');
      showVoiceToast(`Name: "${cleanName}"`);
      const nextHint =
        spatialHud.namePromptOpen && spatialHud.pendingTrainKind
          ? `Name set to ${cleanName}. Select Start to begin training.`
          : `Name set to ${cleanName}.`;
      announceMenuGuidance(nextHint, {
        caption: `✓ Name: "${cleanName}"${
          spatialHud.namePromptOpen && spatialHud.pendingTrainKind
            ? ' — Tap Start to record'
            : ''
        }`,
      });
    } else {
      showVoiceToast('No Name Heard');
      announceMenuGuidance(
        'No name heard. Select Speak Name to try again or type on the keyboard.',
        { caption: 'No name heard — tap Speak Name again or use keyboard' }
      );
    }
  };

  // Path 1: Instant browser SpeechRecognition / Gemini Live inputAudioTranscription
  let path1FinishedEmpty = false;
  let path2FinishedEmpty = false;
  const hasDirectAudioFallback = Boolean(
    authVault.getGeminiApiKey()?.length >= 10
  );

  voiceNav.startNameDictation(
    (capturedName) => {
      if (capturedName) {
        finishWithName(capturedName);
      } else {
        path1FinishedEmpty = true;
        if (!hasDirectAudioFallback || path2FinishedEmpty) {
          finishWithName('');
        }
      }
    },
    { timeoutMs: 8500, currentTurnText: guardian.currentInputText }
  );

  // Path 2: Direct 16 kHz PCM audio -> Gemini Flash recognizer (guarantees capture on Quest 3 / WebXR)
  if (hasDirectAudioFallback) {
    captureSpokenNameDirectAudio({
      isCancelled: () => resolved || gen !== activeDictationGeneration,
    })
      .then((audioName) => {
        if (resolved || gen !== activeDictationGeneration) return;
        if (audioName) {
          finishWithName(audioName);
        } else {
          path2FinishedEmpty = true;
          if (path1FinishedEmpty || !voiceNav.isDictatingName) {
            finishWithName('');
          }
        }
      })
      .catch(() => {
        path2FinishedEmpty = true;
        if (path1FinishedEmpty) finishWithName('');
      });
  }
}

/**
 * Runs an immediate Front-Camera FaceID scan and reports who is currently in front of the user
 * (both locally on the 3D HUD in <60ms and via Gemini Live when connected).
 */
async function queryWhoIsHere() {
  feedback.playEarcon('active');
  const summary = await localReflex.queryFacePresenceNow(() =>
    guardian.getFrontCaptureDrawable()
  );
  const present = summary.currentlyPresentFaces || [];
  const enrolled = summary.enrolledFaces || [];

  let headline = 'NO RECOGNIZED FACES IN VIEW';
  let detail = '';
  if (present.length > 0) {
    const names = present.map((p) => p.name).join(', ');
    headline = `IN VIEW: ${names.toUpperCase()}`;
    detail = present
      .map((p) => `${p.name} ${p.positionDescription} (${p.confidencePercent}% FaceID)`)
      .join(' • ');
  } else if (summary.unrecognizedFacesInView > 0) {
    headline = `${summary.unrecognizedFacesInView} UNENROLLED PERSON IN VIEW`;
    detail = enrolled.length
      ? `Enrolled FaceID: ${enrolled.map((f) => f.name).join(', ')}`
      : 'Tap "+ Face (5s)" on the XR Trainer to enroll their face.';
  } else if (!summary.cameraAvailable) {
    headline = 'FRONT CAMERA STANDBY';
    detail = enrolled.length
      ? `Enrolled FaceID: ${enrolled.map((f) => f.name).join(', ')}. Activate Guardian to scan.`
      : 'No FaceID models enrolled yet.';
  } else {
    detail = enrolled.length
      ? `Enrolled FaceID: ${enrolled.map((f) => f.name).join(', ')}`
      : 'No FaceID models enrolled yet — tap "+ Face (5s)" to enroll.';
  }

  spatialHud.showAlert({
    id: `face_query_${Date.now()}`,
    tier: present.length > 0 ? 2 : 1,
    category: 'reassurance',
    direction: present[0]?.direction || 'front',
    headline,
    detail,
    latencyMs: summary.inferMs || 28,
    timestamp: Date.now(),
  });

  if (guardian.session && !guardian.isPaused) {
    guardian.sendTextPrompt(
      `Tell me briefly who is in front of me right now. (Authoritative on-device FaceID scan just found: ${
        present.length
          ? present
              .map((p) => `${p.name} ${p.positionDescription} (${p.confidencePercent}%)`)
              .join(', ')
          : summary.unrecognizedFacesInView > 0
            ? `${summary.unrecognizedFacesInView} unenrolled person(s) in view`
            : 'no faces currently in front view'
      }; enrolled FaceID profiles: ${
        enrolled.length ? enrolled.map((f) => f.name).join(', ') : 'none'
      }.)`
    );
  } else if (currentProfile.outputs?.spokenAudio) {
    feedback.speakLocal(`${headline}. ${detail}`, { force: true, interrupt: true });
  }
  return summary;
}

function removeLastLocalModelFromHud() {
  const removed = localReflex.removeLastTrainedModel();
  if (!removed) {
    showVoiceToast('No Trained Models to Remove');
    return;
  }
  feedback.playEarcon('active');
  showVoiceToast(`Removed ${removed.label}`);
}

/**
 * Unified Local WebAI Trainer (drives BOTH 2D Setup and 3D XR HUD & Menu + Voice training).
 * Uses strictly Microphone (`audio`) and Front-Facing Camera (`face` / `video`).
 */
async function startLocalModelTraining({
  kind = 'face', // 'face' | 'audio' | 'video'
  label = '',
  tier = 2,
  fromXr = false,
} = {}) {
  let resolvedLabel = String(label || '').trim();
  if (!resolvedLabel) {
    if (!fromXr) {
      if (kind === 'face') {
        if (els.facePreviewRow) els.facePreviewRow.hidden = false;
        if (els.faceTrainStatus) {
          els.faceTrainStatus.textContent =
            'Enter the person\'s name first (e.g., "Alex" or "Mom").';
        }
        els.faceNameInput?.focus();
      } else {
        if (els.webaiTrainStatus) {
          els.webaiTrainStatus.textContent =
            'Enter a name for your custom cue first (e.g., "My Doorbell" or "Crosswalk").';
        }
        els.cueLabelInput?.focus();
      }
      return false;
    }
    // In 3D XR HUD / Submenu, bring up the interactive 3D Spatial Keyboard & Voice Name Prompt!
    spatialHud.openNamePrompt({ pendingKind: kind });
    return false;
  }

  if (els.trainFaceBtn) els.trainFaceBtn.disabled = true;
  if (els.trainCueBtn) els.trainCueBtn.disabled = true;
  feedback.playEarcon('active');

  try {
    if (kind === 'face') {
      if (els.facePreviewRow) els.facePreviewRow.hidden = false;
      const startMsg = `Look at person — recording 5s Front Camera video for "${resolvedLabel}"...`;
      if (els.faceTrainStatus) els.faceTrainStatus.textContent = startMsg;
      spatialHud.setTrainingHudState({
        active: true,
        kind: 'face',
        headline: `ENROLLING "${resolvedLabel.toUpperCase()}"`,
        detail: 'Keep face in front view (gently turn left / center / right)...',
        progressRatio: 0.06,
        previewSource: null,
      });

      const { person } = await localReflex.trainFaceFromVideo({
        label: resolvedLabel,
        tier,
        durationMs: 5000,
        getFrontDrawable: () => guardian.getFrontCaptureDrawable(),
        onProgress: ({ collected, faceDetected, previewBitmap, progressRatio }) => {
          if (previewBitmap && els.faceCropCanvas) {
            const ctx = els.faceCropCanvas.getContext('2d');
            if (ctx) {
              ctx.clearRect(0, 0, els.faceCropCanvas.width, els.faceCropCanvas.height);
              ctx.drawImage(
                previewBitmap,
                0,
                0,
                els.faceCropCanvas.width,
                els.faceCropCanvas.height
              );
            }
            try {
              previewBitmap.close?.();
            } catch {}
          }
          const msg = faceDetected
            ? `Face locked (${collected} pose frames captured)...`
            : `Center face in front view (${collected} captured)...`;
          if (els.faceTrainStatus) els.faceTrainStatus.textContent = msg;
          spatialHud.setTrainingHudState({
            active: true,
            kind: 'face',
            headline: `ENROLLING "${resolvedLabel.toUpperCase()}"`,
            detail: msg,
            progressRatio: progressRatio || Math.min(0.95, collected / 24),
            previewSource: els.faceCropCanvas || null,
          });
        },
      });

      if (els.faceNameInput) els.faceNameInput.value = '';
      spatialHud.setTrainDraftLabel('');
      const doneMsg = `Enrolled "${person.label}" (${person.sampleCount} front-cam frames) • Synced to Firestore.`;
      if (els.faceTrainStatus) els.faceTrainStatus.textContent = doneMsg;
      spatialHud.setTrainingHudState({
        active: false,
        kind: 'face',
        headline: `ENROLLED "${person.label.toUpperCase()}"`,
        detail: `${person.sampleCount} front-camera frames • Saved f16 weights to Firestore`,
        previewSource: els.faceCropCanvas || null,
        holdMs: 4200,
      });
      feedback.playEarcon('active');
      announceMenuGuidance(`Enrolled face model for ${person.label}.`, {
        caption: `✓ Enrolled FaceID: "${person.label}"`,
        interrupt: false,
      });
      return true;
    }

    // Audio (Mic) or Front-Camera Video cue
    const modality = kind === 'video' ? 'video' : 'audio';
    const startDetail =
      modality === 'video'
        ? 'Point front camera at target for 3.5 seconds...'
        : 'Play the sound near your microphone for 3.5 seconds...';
    if (els.webaiTrainStatus) {
      els.webaiTrainStatus.textContent = `${startDetail} ("${resolvedLabel}")`;
    }
    spatialHud.setTrainingHudState({
      active: true,
      kind: modality,
      headline: `TRAINING "${resolvedLabel.toUpperCase()}"`,
      detail: startDetail,
      progressRatio: 0.08,
    });

    const { cue } = await localReflex.trainCustomCue({
      label: resolvedLabel,
      modality,
      tier,
      durationMs: 3500,
      isGuardianMicActive: Boolean(
        guardian.shouldRun && guardian.hasMic && !guardian.isPaused
      ),
      getFrontDrawable: () => guardian.getFrontCaptureDrawable(),
      onProgress: (count, progressRatio) => {
        const msg = `Recording "${resolvedLabel}" (${count} embeddings captured)...`;
        if (els.webaiTrainStatus) els.webaiTrainStatus.textContent = msg;
        spatialHud.setTrainingHudState({
          active: true,
          kind: modality,
          headline: `TRAINING "${resolvedLabel.toUpperCase()}"`,
          detail: msg,
          progressRatio: progressRatio || Math.min(0.95, count / 16),
        });
      },
    });

    if (els.cueLabelInput) els.cueLabelInput.value = '';
    spatialHud.setTrainDraftLabel('');
    const doneDetail = `${cue.sampleCount} ${
      modality === 'video' ? 'front-cam' : 'audio'
    } samples • Saved f16 weights to Firestore`;
    if (els.webaiTrainStatus) {
      els.webaiTrainStatus.textContent = `Trained "${cue.label}" (${doneDetail}).`;
    }
    spatialHud.setTrainingHudState({
      active: false,
      kind: modality,
      headline: `TRAINED "${cue.label.toUpperCase()}"`,
      detail: doneDetail,
      holdMs: 4200,
    });
    feedback.playEarcon('active');
    announceMenuGuidance(`Trained ${cue.label}.`, {
      caption: `✓ Trained Cue: "${cue.label}"`,
      interrupt: false,
    });
    return true;
  } catch (err) {
    const errMsg = err?.message || 'Could not train local model.';
    if (kind === 'face' && els.faceTrainStatus) {
      els.faceTrainStatus.textContent = errMsg;
    } else if (els.webaiTrainStatus) {
      els.webaiTrainStatus.textContent = errMsg;
    }
    spatialHud.setTrainingHudState({
      active: false,
      isError: true,
      kind,
      headline: 'TRAINING STOPPED',
      detail: errMsg,
      holdMs: 4200,
    });
    return false;
  } finally {
    if (els.trainFaceBtn) els.trainFaceBtn.disabled = false;
    if (els.trainCueBtn) els.trainCueBtn.disabled = false;
  }
}

if (els.trainFaceBtn) {
  els.trainFaceBtn.addEventListener('click', () => {
    startLocalModelTraining({
      kind: 'face',
      label: els.faceNameInput?.value || '',
      tier: 2,
      fromXr: false,
    });
  });
}

if (els.trainCueBtn) {
  els.trainCueBtn.addEventListener('click', () => {
    const modality = els.cueModalitySelect?.value === 'video' ? 'video' : 'audio';
    const tier = Number(els.cueTierSelect?.value) === 3 ? 3 : 2;
    startLocalModelTraining({
      kind: modality,
      label: els.cueLabelInput?.value || '',
      tier,
      fromXr: false,
    });
  });
}

if (els.clearCuesBtn) {
  els.clearCuesBtn.addEventListener('click', () => {
    handleSetupBulkClearClick('cues', els.clearCuesBtn, 'Confirm Clear Cues?');
  });
}

if (els.clearFacesBtn) {
  els.clearFacesBtn.addEventListener('click', () => {
    handleSetupBulkClearClick('faces', els.clearFacesBtn, 'Confirm Clear Faces?');
  });
}

if (els.clearAllWeightsBtn) {
  els.clearAllWeightsBtn.addEventListener('click', () => {
    handleSetupBulkClearClick(
      'all',
      els.clearAllWeightsBtn,
      'Confirm Clear All Weights?'
    );
  });
}

if (els.optOpticsMode) {
  els.optOpticsMode.value = opticsOverride;
  els.optOpticsMode.addEventListener('change', () => {
    opticsOverride = saveOpticsOverride(els.optOpticsMode.value);
    applyDeviceOpticsState();
  });
}

function syncVdoInputControls() {
  if (!els.vdoNinjaInput) return;
  const val = els.vdoNinjaInput.value.trim();
  if (els.clearVdoBtn) {
    els.clearVdoBtn.hidden = !val;
  }
  if (els.connectVdoBtn) {
    els.connectVdoBtn.disabled = !val;
  }
}

function connectCurrentVdoLinkImmediate() {
  const link = saveVdoNinjaLink(els.vdoNinjaInput?.value || '');
  syncVdoInputControls();
  syncVdoVisualMonitorState();
  if (!link) return;
  guardian.vdoService.resumePlayback();
  guardian.setVdoNinjaLink(link).catch((err) => {
    console.warn('[Aurallision] VDO.Ninja connect warning:', err);
  });
}

if (els.vdoNinjaInput) {
  els.vdoNinjaInput.value = getInitialVdoNinjaLink();
  syncVdoInputControls();
  if (els.vdoNinjaInput.value.trim()) {
    // Auto-connect saved VDO.Ninja stream immediately so live preview is ready
    guardian.setVdoNinjaLink(els.vdoNinjaInput.value.trim()).catch(() => {});
  }
  els.vdoNinjaInput.addEventListener('input', () => {
    const saved = saveVdoNinjaLink(els.vdoNinjaInput.value);
    syncVdoInputControls();
    syncVdoVisualMonitorState();
    if (vdoInputDebounceTimer) clearTimeout(vdoInputDebounceTimer);
    if (saved && parseVdoNinjaInput(saved)) {
      vdoInputDebounceTimer = setTimeout(() => {
        guardian.setVdoNinjaLink(saved).catch(() => {});
      }, 550);
    } else if (!saved) {
      guardian.setVdoNinjaLink('').catch(() => {});
    }
  });
}

if (els.connectVdoBtn) {
  els.connectVdoBtn.addEventListener('click', () => {
    connectCurrentVdoLinkImmediate();
  });
}

if (els.clearVdoBtn) {
  els.clearVdoBtn.addEventListener('click', () => {
    if (vdoInputDebounceTimer) clearTimeout(vdoInputDebounceTimer);
    if (els.vdoNinjaInput) els.vdoNinjaInput.value = '';
    clearSavedVdoNinjaLink();
    guardian.setVdoNinjaLink('').catch(() => {});
    vdoRuntimeState = { state: 'idle', detail: '', isStreaming: false };
    syncVdoInputControls();
    syncVdoVisualMonitorState();
    if (els.vdoStatusText) {
      els.vdoStatusText.textContent =
        'Rear VDO.Ninja link cleared. Local camera stays hidden offscreen and only informs Gemini Live.';
    }
  });
}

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

  voiceNav.nudgeFromUserGesture();
  guardian.vdoService.resumePlayback();

  // Kick off WebXR requestSession synchronously on tick 0 of the click gesture,
  // and wait for XR transition to settle before starting getUserMedia in Guardian.
  let xrLaunchPromise = null;
  if (xrInitialized && isWebXRAvailable()) {
    xrLaunchPromise = requestImmersiveXRWithGesture();
  }

  els.launchBtn.disabled = true;
  setSetupFeedback('Activating Aurallision Guardian...');
  try {
    const profile = readProfileFromForm();
    const vdoNinjaLink = saveVdoNinjaLink(els.vdoNinjaInput?.value || '');
    applyProfileToVisuals(profile);

    // Persist profile asynchronously without blocking WebXR or Gemini Live startup
    authVault.saveProfile(profile).catch((err) => {
      console.warn('[Aurallision] Background profile save warning:', err);
    });

    if (!xrInitialized) {
      await initXRBlocks();
      if (isWebXRAvailable()) {
        xrLaunchPromise = requestImmersiveXRWithGesture();
      }
    }

    if (xrLaunchPromise) {
      await xrLaunchPromise;
    }

    els.setupOverlay.hidden = true;
    els.closeSetupBtn.hidden = false;
    spatialHud.setMenuExpanded(false);
    spatialHud.setActiveVisible(true);
    applyDeviceOpticsState();
    syncVdoVisualMonitorState();

    const effectiveOptics = getEffectiveOpticsMode(deviceProfile, opticsOverride);
    await guardian.start({
      apiKey: authVault.getGeminiApiKey(),
      profile,
      vdoNinjaLink,
      runtimeContext: {
        opticsMode: effectiveOptics,
        deviceName: deviceProfile.deviceName,
        expectXrCam: Boolean(isWebXRAvailable() && profile.sensors.camera),
      },
    });
    applyDeviceOpticsState();
  } catch (err) {
    els.setupOverlay.hidden = false;
    applyDeviceOpticsState();
    setSetupFeedback(err?.message || 'Failed to activate Guardian Mode.', true);
  } finally {
    els.launchBtn.disabled = !authVault.hasSavedKey;
  }
});

els.closeSetupBtn.addEventListener('click', async () => {
  voiceNav.nudgeFromUserGesture();
  guardian.vdoService.resumePlayback();
  const updatedLink = saveVdoNinjaLink(els.vdoNinjaInput?.value || '');
  if (updatedLink !== guardian.vdoNinjaLink) {
    guardian.setVdoNinjaLink(updatedLink).catch(() => {});
  }
  const xrPromise =
    xrInitialized && isWebXRAvailable() ? requestImmersiveXRWithGesture() : null;
  els.setupOverlay.hidden = true;
  applyDeviceOpticsState();
  if (xrPromise) {
    await xrPromise;
  }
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

// Native OS Virtual Keyboard bridge -> mirrors OS keyboard input live into the active 3D HUD field ('ask' or 'train')
function submitOsKeyboardBridgeInput() {
  const text = els.xrKeyboardBridge.value.trim();
  const target = els.xrKeyboardBridge.dataset.inputTarget || 'ask';
  if (target === 'train') {
    spatialHud.setTrainDraftLabel(text);
    if (spatialHud.namePromptOpen) {
      spatialHud.confirmNamePrompt();
    } else {
      spatialHud.setInputFocused(false);
    }
  } else if (text) {
    guardian.sendTextPrompt(text);
    els.xrKeyboardBridge.value = '';
    spatialHud.setDraftText('');
    spatialHud.setMenuExpanded(false);
  }
  suppressBridgeBlur = true;
  els.xrKeyboardBridge.blur();
  suppressBridgeBlur = false;
}

els.xrKeyboardForm?.addEventListener('submit', (e) => {
  e.preventDefault();
  submitOsKeyboardBridgeInput();
});

els.xrKeyboardBridge.addEventListener('input', () => {
  if (els.xrKeyboardBridge.dataset.inputTarget === 'train') {
    spatialHud.setTrainDraftLabel(els.xrKeyboardBridge.value);
  } else {
    spatialHud.setDraftText(els.xrKeyboardBridge.value);
  }
});

els.xrKeyboardBridge.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    submitOsKeyboardBridgeInput();
  } else if (e.key === 'Escape') {
    e.preventDefault();
    if (spatialHud.namePromptOpen) {
      spatialHud.closeNamePrompt();
    } else {
      spatialHud.setInputFocused(false);
    }
    suppressBridgeBlur = true;
    els.xrKeyboardBridge.blur();
    suppressBridgeBlur = false;
  }
});

els.xrKeyboardBridge.addEventListener('blur', () => {
  if (suppressBridgeBlur) return;
  if (!spatialHud.namePromptOpen) {
    spatialHud.setInputFocused(false);
  }
});

// Keyboard shortcuts for desktop & assistive keyboards (ignored whenever an OS text input is focused)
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
    if (e.key === 'Escape') {
      if (spatialHud.namePromptOpen) {
        spatialHud.closeNamePrompt();
      }
      if (spatialHud.managerOpen) {
        spatialHud.setManagerPanelOpen(false);
      }
      if (spatialHud.showTrainerPanel) {
        spatialHud.setTrainerPanelOpen(false);
      }
      if (spatialHud.menuExpanded) {
        spatialHud.setMenuExpanded(false);
      }
    }
  } else if (e.key.toLowerCase() === 't' && els.setupOverlay.hidden) {
    spatialHud.toggleTrainerPanel();
  } else if (e.key.toLowerCase() === 'm' && els.setupOverlay.hidden) {
    spatialHud.toggleMenu();
  } else if (e.key.toLowerCase() === 'p' && els.setupOverlay.hidden) {
    guardian.setPaused(!guardian.isPaused);
  } else if (e.key.toLowerCase() === 'q' && els.setupOverlay.hidden) {
    toggleQuietShield();
  } else if (e.key === ',' && els.setupOverlay.hidden) {
    hydrateProfileForm(currentProfile);
    els.setupOverlay.hidden = false;
    applyDeviceOpticsState();
  }
});

// ---------- Hands-Free Voice-Only Menu Navigation ----------

function showVoiceToast(label) {
  spatialHud.showVoiceFeedback(label);
  if (els.voiceStatusPill) {
    els.voiceStatusPill.textContent = `🎙 Voice: ${label}`;
    els.voiceStatusPill.hidden = false;
    if (voiceStatusPillTimer) clearTimeout(voiceStatusPillTimer);
    voiceStatusPillTimer = setTimeout(() => {
      if (els.voiceStatusPill) els.voiceStatusPill.hidden = true;
    }, 2400);
  }
  if (els.srPolite) {
    els.srPolite.textContent = `Voice command: ${label}`;
  }
}

function executeVoiceMenuCommand(cmd) {
  if (!cmd) return;
  feedback.playEarcon('active');

  switch (cmd.id) {
    case 'open_menu':
      spatialHud.setMenuExpanded(true);
      showVoiceToast('Menu Opened');
      break;
    case 'close_menu':
      spatialHud.setMenuExpanded(false);
      showVoiceToast('Menu Closed');
      break;
    case 'toggle_menu':
      spatialHud.toggleMenu();
      showVoiceToast(spatialHud.menuExpanded ? 'Menu Opened' : 'Menu Closed');
      break;
    case 'tab_prompts':
      spatialHud.setMenuExpanded(true);
      spatialHud.setMenuTab('prompts');
      showVoiceToast('Prompts Tab');
      break;
    case 'tab_rear':
      spatialHud.setMenuExpanded(true);
      spatialHud.setMenuTab('rear');
      showVoiceToast('Rear Cam Controls');
      break;
    case 'tab_train':
    case 'open_trainer':
      spatialHud.setTrainerPanelOpen(true);
      showVoiceToast('Opened XR Local Trainer');
      break;
    case 'close_trainer':
      spatialHud.setTrainerPanelOpen(false);
      showVoiceToast('Closed XR Local Trainer');
      break;
    case 'open_model_manager':
      spatialHud.setManagerPanelOpen(true);
      showVoiceToast('Manage Trained Models');
      break;
    case 'close_model_manager':
      spatialHud.setManagerPanelOpen(false);
      showVoiceToast('Closed Models Manager');
      break;
    case 'delete_named_face': {
      const removed = localReflex.removeFaceByName(cmd.targetLabel);
      if (removed) {
        showVoiceToast(`Cleared Face: ${removed.label}`);
        announceMenuGuidance(`Cleared face profile ${removed.label}.`, {
          caption: `✓ Cleared FaceID: "${removed.label}"`,
        });
      } else {
        announceMenuGuidance(
          `No enrolled face matching ${cmd.targetLabel} was found.`,
          { caption: `No face matching "${cmd.targetLabel}"` }
        );
      }
      break;
    }
    case 'delete_named_cue': {
      const removed = localReflex.removeCueByName(cmd.targetLabel);
      if (removed) {
        showVoiceToast(`Cleared Cue: ${removed.label}`);
        announceMenuGuidance(`Cleared custom cue ${removed.label}.`, {
          caption: `✓ Cleared Cue: "${removed.label}"`,
        });
      } else {
        announceMenuGuidance(
          `No custom cue matching ${cmd.targetLabel} was found.`,
          { caption: `No cue matching "${cmd.targetLabel}"` }
        );
      }
      break;
    }
    case 'clear_all_faces':
      clearTrainedWeightsByScope('faces');
      break;
    case 'clear_all_cues':
      clearTrainedWeightsByScope('cues');
      break;
    case 'clear_all_weights':
      clearTrainedWeightsByScope('all');
      break;
    case 'dictate_train_name':
      if (!spatialHud.showTrainerPanel && !spatialHud.namePromptOpen) {
        spatialHud.setTrainerPanelOpen(true);
      }
      toggleXrTrainNameDictation();
      break;
    case 'prompt_confirm':
      spatialHud.confirmNamePrompt();
      break;
    case 'prompt_cancel':
      spatialHud.closeNamePrompt();
      break;
    case 'prompt_clear':
      spatialHud.setTrainDraftLabel('');
      if (els.xrKeyboardBridge) els.xrKeyboardBridge.value = '';
      showVoiceToast('Name Cleared');
      break;
    case 'train_face':
      if (cmd.targetLabel) spatialHud.setTrainDraftLabel(cmd.targetLabel);
      startLocalModelTraining({
        kind: 'face',
        label: cmd.targetLabel || spatialHud.trainDraftLabel || '',
        tier: 2,
        fromXr: true,
      });
      showVoiceToast(cmd.label);
      break;
    case 'train_audio':
      if (cmd.targetLabel) spatialHud.setTrainDraftLabel(cmd.targetLabel);
      startLocalModelTraining({
        kind: 'audio',
        label: cmd.targetLabel || spatialHud.trainDraftLabel || '',
        tier: 2,
        fromXr: true,
      });
      showVoiceToast(cmd.label);
      break;
    case 'train_video':
      if (cmd.targetLabel) spatialHud.setTrainDraftLabel(cmd.targetLabel);
      startLocalModelTraining({
        kind: 'video',
        label: cmd.targetLabel || spatialHud.trainDraftLabel || '',
        tier: 2,
        fromXr: true,
      });
      showVoiceToast(cmd.label);
      break;
    case 'cancel_training':
      localReflex.cancelActiveTraining();
      spatialHud.setTrainingHudState(null);
      showVoiceToast('Training Cancelled');
      break;
    case 'tab_ask':
      spatialHud.setMenuExpanded(true);
      spatialHud.setMenuTab('ask');
      showVoiceToast('Ask / Speak Tab');
      break;
    case 'cursor_next': {
      const focused = spatialHud.moveVoiceFocus(1);
      if (focused) showVoiceToast(`Focus: ${focused}`);
      break;
    }
    case 'cursor_prev': {
      const focused = spatialHud.moveVoiceFocus(-1);
      if (focused) showVoiceToast(`Focus: ${focused}`);
      break;
    }
    case 'cursor_select': {
      const activated = spatialHud.activateVoiceFocusedButton();
      if (activated) showVoiceToast(`Selected: ${activated}`);
      break;
    }
    case 'vdo_position':
      applyVdoViewportPrefs({
        ...vdoViewportPrefs,
        hidden: false,
        position: cmd.position,
      });
      showVoiceToast(cmd.label);
      break;
    case 'vdo_hide':
      applyVdoViewportPrefs({ ...vdoViewportPrefs, hidden: true });
      showVoiceToast('Rear Cam Hidden');
      break;
    case 'vdo_show':
      applyVdoViewportPrefs({ ...vdoViewportPrefs, hidden: false });
      showVoiceToast('Rear Cam Shown');
      break;
    case 'vdo_smaller': {
      els.vdoPipCard?.classList.remove('zoomed');
      const nextScale = Math.max(
        0.45,
        Math.round((vdoViewportPrefs.scale - 0.12) * 100) / 100
      );
      applyVdoViewportPrefs({ ...vdoViewportPrefs, hidden: false, scale: nextScale });
      showVoiceToast(`Rear Cam ${Math.round(nextScale * 100)}%`);
      break;
    }
    case 'vdo_larger': {
      els.vdoPipCard?.classList.remove('zoomed');
      const nextScale = Math.min(
        1.5,
        Math.round((vdoViewportPrefs.scale + 0.12) * 100) / 100
      );
      applyVdoViewportPrefs({ ...vdoViewportPrefs, hidden: false, scale: nextScale });
      showVoiceToast(`Rear Cam ${Math.round(nextScale * 100)}%`);
      break;
    }
    case 'vdo_zoom':
      spatialHud.toggleVdoZoom(true);
      els.vdoPipCard?.classList.add('zoomed');
      showVoiceToast('Rear Cam Zoomed');
      break;
    case 'vdo_unzoom':
      spatialHud.toggleVdoZoom(false);
      els.vdoPipCard?.classList.remove('zoomed');
      showVoiceToast('Rear Cam Unzoomed');
      break;
    case 'vdo_cycle_pos': {
      const ids = VDO_VIEWPORT_POSITIONS.map((p) => p.id);
      const idx = ids.indexOf(vdoViewportPrefs.position);
      const nextPos = ids[(idx + 1) % ids.length];
      applyVdoViewportPrefs({ ...vdoViewportPrefs, hidden: false, position: nextPos });
      showVoiceToast(`Rear Cam → ${nextPos.replace('_', ' ')}`);
      break;
    }
    case 'show_alerts':
      spatialHud.setMenuExpanded(true);
      spatialHud.toggleHistoryPanel(true);
      showVoiceToast('Recent Alerts');
      break;
    case 'hide_alerts':
      spatialHud.toggleHistoryPanel(false);
      showVoiceToast('Alerts Closed');
      break;
    case 'dismiss_alert':
      feedback.flushAudio();
      clearEdgeGlows();
      spatialHud.dismissAlert();
      showVoiceToast('Alert Dismissed');
      break;
    case 'show_phrases':
      spatialHud.setMenuExpanded(true);
      spatialHud.setMenuTab('prompts');
      spatialHud.togglePhrasesPanel(true);
      showVoiceToast('Quick Phrases');
      break;
    case 'hide_phrases':
      spatialHud.togglePhrasesPanel(false);
      showVoiceToast('Phrases Closed');
      break;
    case 'phrase_excuse':
    case 'phrase_repeat':
    case 'phrase_deaf':
    case 'phrase_moment':
    case 'speak_custom':
      if (cmd.text) {
        feedback.speakLocal(cmd.text, { force: true, interrupt: true });
        spatialHud.togglePhrasesPanel(false);
        showVoiceToast(cmd.label);
      }
      break;
    case 'quick_safety':
    case 'quick_noise':
    case 'quick_stove':
    case 'quick_orient':
      spatialHud.triggerButtonById(cmd.id);
      showVoiceToast(cmd.label);
      break;
    case 'pause_guardian':
      guardian.setPaused(true);
      voiceNav.setCloudTranscriptActive(false);
      showVoiceToast('Guardian Paused');
      break;
    case 'resume_guardian':
      guardian.setPaused(false);
      voiceNav.setCloudTranscriptActive(
        Boolean(guardian.shouldRun && guardian.status === 'active' && guardian.hasMic)
      );
      showVoiceToast('Guardian Resumed');
      break;
    case 'quiet_on':
      if (!currentProfile.quietShield) toggleQuietShield();
      showVoiceToast('Quiet Shield ON');
      break;
    case 'quiet_off':
      if (currentProfile.quietShield) toggleQuietShield();
      showVoiceToast('Quiet Shield OFF');
      break;
    case 'quiet_toggle':
      toggleQuietShield();
      showVoiceToast('Toggled Quiet Shield');
      break;
    case 'open_setup': {
      const activeSession = xb.core?.renderer?.xr?.getSession?.();
      if (activeSession) activeSession.end().catch(() => {});
      hydrateProfileForm(currentProfile);
      els.setupOverlay.hidden = false;
      applyDeviceOpticsState();
      showVoiceToast('Opened Setup');
      break;
    }
    case 'close_setup':
      if (!els.setupOverlay.hidden && !els.closeSetupBtn.hidden) {
        els.closeSetupBtn.click();
        showVoiceToast('Returned to Guardian');
      }
      break;
    case 'activate_guardian':
      if (!els.launchBtn.disabled) {
        els.launchBtn.click();
        showVoiceToast('Activating Guardian');
      }
      break;
    case 'enter_xr':
      requestImmersiveXRWithGesture();
      showVoiceToast('Entering XR');
      break;
    case 'voice_help':
      announceMenuGuidance(VOICE_COMMAND_CHEATSHEET, {
        caption: VOICE_COMMAND_CHEATSHEET,
        interrupt: true,
      });
      setSetupFeedback(VOICE_COMMAND_CHEATSHEET, false);
      showVoiceToast('Showing Voice Commands');
      break;
    case 'voice_nav_off':
      voiceNav.setEnabled(false);
      if (els.optVoiceNav) els.optVoiceNav.checked = false;
      spatialHud.setVoiceNavEnabled(false);
      showVoiceToast('Voice Navigation Off');
      break;
    default:
      break;
  }
}

const voiceNav = new VoiceMenuNavigator({
  getContext: () => ({
    hudActive: Boolean(spatialHud.hudRoot?.visible),
    namePromptOpen: Boolean(spatialHud.namePromptOpen),
    managerOpen: Boolean(spatialHud.managerOpen),
    menuExpanded: Boolean(spatialHud.menuExpanded),
    trainerOpen: Boolean(spatialHud.showTrainerPanel),
    phrasesOpen: Boolean(spatialHud.showPhrasesPanel),
    alertVisible: Boolean(spatialHud.currentAlert),
    setupOpen: Boolean(els.setupOverlay && !els.setupOverlay.hidden),
  }),
  onCommand: (cmd) => executeVoiceMenuCommand(cmd),
  onListeningChange: (st) => {
    spatialHud.setVoiceNavEnabled(st.enabled);
    if (els.voiceNavBadge) {
      if (!st.enabled) {
        els.voiceNavBadge.textContent = 'Voice menu navigation disabled.';
      } else if (st.mode === 'gemini_live') {
        els.voiceNavBadge.textContent =
          '🎙 Voice Menu Active (via Guardian Mic) — say "Open menu", "Next", "Select"';
      } else if (st.mode === 'web_speech') {
        els.voiceNavBadge.textContent =
          '🎙 Voice Menu Listening — say "Open menu", "Next", "Select", "Activate guardian"';
      } else {
        els.voiceNavBadge.textContent =
          '🎙 Voice Menu Enabled — say "Open menu", "Next", "Select", "Rear cam top left"';
      }
    }
  },
});

if (els.optVoiceNav) {
  els.optVoiceNav.checked = voiceNav.enabled;
  spatialHud.setVoiceNavEnabled(voiceNav.enabled);
  els.optVoiceNav.addEventListener('change', () => {
    const on = voiceNav.setEnabled(els.optVoiceNav.checked);
    spatialHud.setVoiceNavEnabled(on);
    if (on) voiceNav.nudgeFromUserGesture();
  });
}

if (els.voiceCommandsBtn) {
  els.voiceCommandsBtn.addEventListener('click', () => {
    voiceNav.nudgeFromUserGesture();
    setSetupFeedback(VOICE_COMMAND_CHEATSHEET, false);
    announceMenuGuidance(VOICE_COMMAND_CHEATSHEET, {
      caption: VOICE_COMMAND_CHEATSHEET,
      interrupt: true,
    });
  });
}

// Boot device/optics detection, XR Blocks pre-check, Voice Nav, and Firebase Auth Vault on page load
document.addEventListener('DOMContentLoaded', async () => {
  voiceNav.setEnabled(voiceNav.enabled);
  detectBrowserDeviceProfile()
    .then((detected) => {
      deviceProfile = detected;
      applyDeviceOpticsState();
    })
    .catch(() => {});

  // Pre-initialize XR Blocks quietly (with XR splash button & simulator disabled)
  // so clicking Activate can jump straight into WebXR within the user gesture.
  initXRBlocks();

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
