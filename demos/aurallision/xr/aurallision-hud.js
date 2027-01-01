/**
 * aurallision-hud.js
 * Unified XR Blocks Script (`xb.Script`) implementing the Jetpack Glimmer aesthetic
 * (crisp white outlines, semi-opaque dark surfaces, all-white typography, focus border widening):
 * - Offset bottom-center Guardian status pill + compact 3D `Menu ▴` toggle (collapsed by default)
 * - Expandable 3D Jetpack Glimmer Menu panel collecting ALL controls in XR space:
 *     Row 1: Pause/Resume, Quiet Shield, Alerts, Setup
 *     Row 2: Safety Check, That Noise?, Stove / Items, Orient Me
 *     Row 3: 3D Ask / Speak Aloud text input surface + Ask + Speak + Quick Phrases
 * - Toggleable 3D Quick-Speak phrases panel (Deaf/HoH instant spoken replies)
 * - Toggleable 3D Recent Alerts panel offset to the lower-right
 * - Transient upper-peripheral Alert Banner with 3D Dismiss button
 * - Lower-peripheral Live Caption Ribbon + peripheral directional edge-glows
 */

import * as THREE from 'three';
import * as xb from 'xrblocks';

const DIRECTION_ARROW = {
  left: '◀ LEFT',
  right: 'RIGHT ▶',
  front: '▲ AHEAD',
  behind: '▼ BEHIND',
  around: '◈ CHECK AROUND',
  overhead: '▲ OVERHEAD',
  none: '',
};

const VDO_POSITION_LABELS = {
  top_left: 'Top Left',
  top_center: 'Top Center',
  top_right: 'Top Right',
  left_center: 'Left Center',
  right_center: 'Right Center',
  bottom_left: 'Bottom Left',
  bottom_center: 'Bottom Center',
  bottom_right: 'Bottom Right',
};

// 8 customizable 3D spatial anchors (all tucked safely inside XREAL Aura's ~61°x41° FOV)
const VDO_3D_ANCHORS = {
  top_left: { x: -0.35, y: 0.21, z: -1.36, rx: 0.04, ry: 0.13 },
  top_center: { x: 0.0, y: 0.225, z: -1.36, rx: 0.05, ry: 0.0 },
  top_right: { x: 0.35, y: 0.21, z: -1.36, rx: 0.04, ry: -0.13 },
  left_center: { x: -0.38, y: 0.0, z: -1.36, rx: 0.0, ry: 0.15 },
  right_center: { x: 0.38, y: 0.0, z: -1.36, rx: 0.0, ry: -0.15 },
  bottom_left: { x: -0.35, y: -0.22, z: -1.36, rx: -0.05, ry: 0.13 },
  bottom_center: { x: 0.0, y: -0.205, z: -1.36, rx: -0.05, ry: 0.0 },
  bottom_right: { x: 0.35, y: -0.22, z: -1.36, rx: -0.05, ry: -0.13 },
};

// Jetpack Glimmer visual tokens for alpha-blend passthrough (Meta Quest 3 / Galaxy XR) & 2D
const GLIMMER_PASSTHROUGH = {
  surface: 'rgba(14, 16, 20, 0.62)',
  surfacePanel: 'rgba(12, 14, 18, 0.68)',
  surfaceHover: 'rgba(34, 38, 46, 0.80)',
  surfaceActive: 'rgba(48, 54, 66, 0.86)',
  surfaceAlert: 'rgba(16, 18, 24, 0.78)',
  surfaceAlertCritical: 'rgba(26, 16, 20, 0.86)',
  borderDefault: 'rgba(255, 255, 255, 0.78)',
  borderFocus: '#ffffff',
  borderInner: 'rgba(255, 255, 255, 0.22)',
  text: '#ffffff',
  textSoft: 'rgba(255, 255, 255, 0.84)',
};

// Pure-black interior tokens for optical see-through display glasses (XREAL Aura / WebXR additive):
// rgb(0, 0, 0) emits zero light on waveguides so real-world vision stays crisp behind white outlines.
const GLIMMER_ADDITIVE = {
  surface: 'rgba(0, 0, 0, 0.96)',
  surfacePanel: 'rgba(0, 0, 0, 0.96)',
  surfaceHover: 'rgba(0, 0, 0, 0.98)',
  surfaceActive: 'rgba(12, 14, 18, 0.98)',
  surfaceAlert: 'rgba(0, 0, 0, 0.98)',
  surfaceAlertCritical: 'rgba(0, 0, 0, 0.98)',
  borderDefault: '#ffffff',
  borderFocus: '#ffffff',
  borderInner: 'rgba(255, 255, 255, 0.36)',
  text: '#ffffff',
  textSoft: 'rgba(255, 255, 255, 0.92)',
};

let GLIMMER = GLIMMER_PASSTHROUGH;

function drawRoundRect(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

/**
 * Interactive 3D Jetpack Glimmer Button / Input Surface mesh.
 */
class GlimmerButton3D {
  constructor({
    id,
    label,
    width = 0.21,
    height = 0.056,
    x = 0,
    y = 0,
    z = 0,
    canvasW = 512,
    canvasH = 144,
    fontSize = 40,
    align = 'center',
    placeholder = '',
    onClick,
  }) {
    this.id = id;
    this.label = label;
    this.placeholder = placeholder;
    this.align = align;
    this.fontSize = fontSize;
    this.width = width;
    this.height = height;
    this.onClick = onClick || (() => {});
    this.hovered = false;
    this.active = false;
    this.voiceFocused = false;

    this.canvas = document.createElement('canvas');
    this.canvas.width = canvasW;
    this.canvas.height = canvasH;
    this.ctx = this.canvas.getContext('2d');
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = 4;

    const geo = new THREE.PlaneGeometry(width, height);
    const mat = new THREE.MeshBasicMaterial({
      map: this.texture,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });

    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.position.set(x, y, z);
    this.mesh.renderOrder = 1003;
    this.mesh.userData.glimmerButton = this;

    this.render();
  }

  setLabel(label) {
    const next = String(label ?? '');
    if (this.label === next) return;
    this.label = next;
    this.render();
  }

  setActive(active) {
    const next = Boolean(active);
    if (this.active === next) return;
    this.active = next;
    this.render();
  }

  setHovered(hovered) {
    const next = Boolean(hovered);
    if (this.hovered === next) return;
    this.hovered = next;
    this.mesh.scale.setScalar(next || this.voiceFocused ? 1.04 : 1.0);
    this.render();
  }

  setVoiceFocused(focused) {
    const next = Boolean(focused);
    if (this.voiceFocused === next) return;
    this.voiceFocused = next;
    this.mesh.scale.setScalar(next || this.hovered ? 1.04 : 1.0);
    this.render();
  }

  trigger() {
    this.mesh.scale.setScalar(0.96);
    this.render();
    setTimeout(() => {
      this.mesh.scale.setScalar(this.hovered || this.voiceFocused ? 1.04 : 1.0);
      this.render();
    }, 130);
    this.onClick(this);
  }

  render() {
    const ctx = this.ctx;
    const w = this.canvas.width;
    const h = this.canvas.height;
    ctx.clearRect(0, 0, w, h);

    const pad = 10;
    const bw = w - pad * 2;
    const bh = h - pad * 2;
    const radius = bh / 2;
    const highlighted = this.hovered || this.active || this.voiceFocused;

    drawRoundRect(ctx, pad, pad, bw, bh, radius);
    ctx.fillStyle = this.active
      ? GLIMMER.surfaceActive
      : this.hovered || this.voiceFocused
        ? GLIMMER.surfaceHover
        : GLIMMER.surface;
    ctx.fill();

    drawRoundRect(ctx, pad + 6, pad + 6, bw - 12, bh - 12, Math.max(8, radius - 6));
    ctx.lineWidth = this.voiceFocused ? 3 : 2;
    ctx.strokeStyle = this.voiceFocused ? GLIMMER.borderFocus : GLIMMER.borderInner;
    if (this.voiceFocused && typeof ctx.setLineDash === 'function') {
      ctx.setLineDash([10, 6]);
    }
    ctx.stroke();
    if (typeof ctx.setLineDash === 'function') {
      ctx.setLineDash([]);
    }

    drawRoundRect(ctx, pad, pad, bw, bh, radius);
    ctx.lineWidth = highlighted ? 7 : 4;
    ctx.strokeStyle = highlighted ? GLIMMER.borderFocus : GLIMMER.borderDefault;
    ctx.stroke();

    const showingPlaceholder = !this.label && this.placeholder;
    const rawText = showingPlaceholder ? this.placeholder : this.label;
    const textToDraw =
      this.voiceFocused && !showingPlaceholder && this.align !== 'left'
        ? `▸ ${rawText}`
        : rawText;

    ctx.fillStyle = showingPlaceholder ? GLIMMER.textSoft : GLIMMER.text;
    ctx.font = `${showingPlaceholder ? 500 : 700} ${this.fontSize}px system-ui, -apple-system, sans-serif`;
    ctx.textBaseline = 'middle';

    if (this.align === 'left') {
      ctx.textAlign = 'left';
      const clipped = textToDraw.length > 34 ? `…${textToDraw.slice(-33)}` : textToDraw;
      ctx.fillText(clipped, pad + 34, h / 2 + 2);
    } else {
      ctx.textAlign = 'center';
      ctx.fillText(textToDraw, w / 2, h / 2 + 2);
    }

    this.texture.needsUpdate = true;
  }
}

export class AurallisionSpatialHud extends xb.Script {
  constructor({
    vdoVideoElement = null,
    getVdoVideoSource = null,
    onQuickDismiss,
    onTogglePause,
    onToggleQuiet,
    onOpenSetup,
    onQuickPrompt,
    onAskText,
    onSpeakAloud,
    onFocusTextInput,
    onEnterXR,
    onChangeVdoViewport,
    onTrainLocalModel,
    onCancelTraining,
    onDictateTrainName,
    onQueryWhoIsHere,
    onRemoveLastModel,
    onDeleteTrainedItem,
    onRenameTrainedItem,
    onClearWeights,
    onMenuAnnouncement,
  } = {}) {
    super();
    this.vdoVideoEl = vdoVideoElement;
    this.getVdoVideoSource = getVdoVideoSource || null;
    this.onQuickDismiss = onQuickDismiss || (() => {});
    this.onTogglePause = onTogglePause || (() => {});
    this.onToggleQuiet = onToggleQuiet || (() => {});
    this.onOpenSetup = onOpenSetup || (() => {});
    this.onQuickPrompt = onQuickPrompt || (() => {});
    this.onAskText = onAskText || (() => {});
    this.onSpeakAloud = onSpeakAloud || (() => {});
    this.onFocusTextInput = onFocusTextInput || (() => {});
    this.onEnterXR = onEnterXR || (() => {});
    this.onChangeVdoViewport = onChangeVdoViewport || (() => {});
    this.onTrainLocalModel = onTrainLocalModel || (() => {});
    this.onCancelTraining = onCancelTraining || (() => {});
    this.onDictateTrainName = onDictateTrainName || (() => {});
    this.onQueryWhoIsHere = onQueryWhoIsHere || (() => {});
    this.onRemoveLastModel = onRemoveLastModel || (() => {});
    this.onDeleteTrainedItem = onDeleteTrainedItem || (() => {});
    this.onRenameTrainedItem = onRenameTrainedItem || (() => {});
    this.onClearWeights = onClearWeights || (() => {});
    this.onMenuAnnouncement = onMenuAnnouncement || (() => {});
    this.opticsMode = 'desktop_2d';

    this.hudRoot = new THREE.Group();
    this.add(this.hudRoot);

    this.profile = null;
    this.currentAlert = null;
    this.alertExpiresAt = 0;
    this.trainingHudState = null;
    this.currentCaption = '';
    this.statusState = 'idle';
    this.statusDetail = 'Standby';
    this.sensorSummary = 'Mic + Cam';
    this.alertHistory = [];

    // Expandable 3D menu & drawer states (all collapsed by default!)
    this.menuExpanded = false;
    this.activeMenuTab = 'ask'; // 'ask' | 'prompts' | 'rear' | 'train'
    this.showTrainerPanel = false;
    this.managerOpen = false;
    this.managerPage = 0;
    this._armedClearScope = null; // 'faces' | 'cues' | 'all' | null
    this._armedClearTimer = null;
    this.keyboardOpen = false;
    this.pendingTrainKind = null; // 'face' | 'audio' | 'video' | null
    this.pendingRenameTarget = null; // { kind, id, oldLabel } | null
    this.dictatingTrainName = false;
    this.enrolledModelsSummary = { faces: [], cues: [] };
    this.showHistoryPanel = false;
    this.showPhrasesPanel = false;
    this.draftText = '';
    this.trainDraftLabel = '';
    this.inputFocused = false;
    this.focusedInputTarget = null; // 'ask' | 'train' | null
    this._hoverAnnounceTimer = null;
    this._suppressNextTabAnnounce = false;

    this.reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;

    // Interactive 3D buttons registry & voice-only cursor focus
    this.buttons = [];
    this.buttonMap = new Map();
    this.hoveredButton = null;
    this.voiceNavEnabled = false;
    this.voiceFocusedButton = null;
    this._voiceFeedbackText = '';
    this._voiceFeedbackUntil = 0;
    this._lastXrTriggerAt = 0;

    // VDO.Ninja 3D Rear-View Monitor state & customizable viewport prefs
    this.vdoMonitorEnabled = false;
    this.vdoStreaming = false;
    this.vdoStatusText = 'CONNECTING VDO.NINJA...';
    this.vdoZoomed = false;
    this.vdoHovered = false;
    this._lastVdoCanvasDrawAt = 0;
    this.vdoViewportPrefs = {
      hidden: false,
      position: 'top_right',
      scale: 0.72,
    };

    // Head-lock smoothing & raycasting helpers
    this._targetPos = new THREE.Vector3();
    this._targetQuat = new THREE.Quaternion();
    this._raycaster = new THREE.Raycaster();
    this._pointerNdc = new THREE.Vector2();
    this._tempMatrix = new THREE.Matrix4();
    this._rayOrigin = new THREE.Vector3();
    this._rayDir = new THREE.Vector3();
    this._pointerAttached = false;

    this._buildBottomAnchorBar();
    this._buildExpandableMenu();
    this._buildTrainerPanel();
    this._buildModelManagerPanel();
    this._buildKeyboardPromptPanel();
    this._buildPhrasesPanel();
    this._buildHistoryPanel();
    this._buildVdoMonitorPanel();
    this._buildAlertBanner();
    this._buildCaptionRibbon();
    this._buildEdgeGlows();

    this.hudRoot.visible = false;
  }

  /**
   * Always-visible bottom-center XR HUD bar (`y = -0.31m, z = -1.4m` inside XREAL Aura's ~40° FOV):
   * - Status + `Menu ▴` toggle pill
   * - Always-visible `+ Train` pill to open the 3D Spatial Local WebAI Trainer directly in XR
   * - Optional `Enter XR` pill (2D only when WebXR is available)
   */
  _buildBottomAnchorBar() {
    this.anchorGroup = new THREE.Group();
    this.anchorGroup.position.set(0, -0.31, -1.4);
    this.anchorGroup.rotation.x = -0.09;
    this.hudRoot.add(this.anchorGroup);

    // Unified compact status + menu chevron pill (tapping toggles the compact 3D menu)
    this.statusButton = this._registerButton({
      id: 'status_pill',
      label: '○ STANDBY • Menu ▴',
      width: 0.336,
      height: 0.042,
      x: -0.07,
      y: 0,
      z: 0,
      canvasW: 720,
      canvasH: 96,
      fontSize: 27,
      parent: this.anchorGroup,
      onClick: () => this.toggleMenu(),
    });

    // Always-visible 3D XR HUD `+ Train` pill (toggles dedicated 3D Spatial Local WebAI Trainer card)
    this.hudTrainButton = this._registerButton({
      id: 'hud_train_pill',
      label: '+ Train',
      width: 0.122,
      height: 0.042,
      x: 0.168,
      y: 0,
      z: 0.002,
      canvasW: 280,
      canvasH: 96,
      fontSize: 28,
      parent: this.anchorGroup,
      onClick: () => this.toggleTrainerPanel(),
    });

    // Optional compact `Enter XR` pill right beside `+ Train` (hidden while inside WebXR)
    this.enterXrButton = this._registerButton({
      id: 'enter_xr',
      label: 'Enter XR',
      width: 0.136,
      height: 0.042,
      x: 0.306,
      y: 0,
      z: 0.002,
      canvasW: 320,
      canvasH: 96,
      fontSize: 27,
      parent: this.anchorGroup,
      onClick: () => this.onEnterXR(),
    });
    this.enterXrButton.mesh.visible = false;
  }

  /**
   * Ultra-compact 2-row tabbed 3D Jetpack Glimmer Menu (`0.64m x 0.122m`).
   * Row 1: Pause, Quiet, Prompts, Rear Cam, Train, Setup
   * Row 2: In-place context bar (Ask/Speak, Quick Prompts, Rear Cam layout, or Local WebAI Trainer)
   */
  _buildExpandableMenu() {
    this.menuGroup = new THREE.Group();
    this.menuGroup.position.set(0, -0.21, -1.38);
    this.menuGroup.rotation.x = -0.05;
    this.menuGroup.visible = false;
    this.hudRoot.add(this.menuGroup);

    this.menuBgCanvas = document.createElement('canvas');
    this.menuBgCanvas.width = 960;
    this.menuBgCanvas.height = 200;
    this.menuBgTexture = new THREE.CanvasTexture(this.menuBgCanvas);
    this.menuBgTexture.colorSpace = THREE.SRGBColorSpace;
    this._renderMenuBackdrop();

    const bgMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(0.64, 0.122),
      new THREE.MeshBasicMaterial({
        map: this.menuBgTexture,
        transparent: true,
        depthTest: false,
        depthWrite: false,
      })
    );
    bgMesh.position.set(0, 0, -0.006);
    bgMesh.renderOrder = 1001;
    this.menuGroup.add(bgMesh);

    const topBtnW = 0.095;
    const topGap = 0.0075;
    const topStartX = -((6 - 1) * (topBtnW + topGap)) / 2;

    const primaryRow = [
      { id: 'pause', label: 'Pause', onClick: () => this.onTogglePause() },
      { id: 'quiet', label: 'Quiet', onClick: () => this.onToggleQuiet() },
      {
        id: 'tab_prompts',
        label: 'Prompts',
        onClick: () =>
          this.setMenuTab(this.activeMenuTab === 'prompts' ? 'ask' : 'prompts'),
      },
      {
        id: 'tab_rear',
        label: 'Rear Cam',
        onClick: () =>
          this.setMenuTab(this.activeMenuTab === 'rear' ? 'ask' : 'rear'),
      },
      {
        id: 'tab_train',
        label: 'Train',
        onClick: () => {
          const opening = this.activeMenuTab !== 'train' || !this.showTrainerPanel;
          this._suppressNextTabAnnounce = opening;
          this.setMenuTab(opening ? 'train' : 'ask');
          this._suppressNextTabAnnounce = false;
          this.setTrainerPanelOpen(opening);
        },
      },
      {
        id: 'setup',
        label: 'Setup',
        onClick: () => {
          this.setMenuExpanded(false);
          this.onOpenSetup();
        },
      },
    ];
    primaryRow.forEach((cfg, idx) => {
      this._registerButton({
        id: cfg.id,
        label: cfg.label,
        width: topBtnW,
        height: 0.038,
        x: topStartX + idx * (topBtnW + topGap),
        y: 0.026,
        z: 0.004,
        canvasW: 250,
        canvasH: 96,
        fontSize: 27,
        parent: this.menuGroup,
        onClick: cfg.onClick,
      });
    });

    // --- Row 2A: Compact Ask / Speak / Alerts Bar (default) ---
    this.rowAskGroup = new THREE.Group();
    this.menuGroup.add(this.rowAskGroup);

    this.textInputButton = this._registerButton({
      id: 'ask_input',
      label: '',
      placeholder: 'Ask or Speak...',
      width: 0.285,
      height: 0.038,
      x: -0.158,
      y: -0.026,
      z: 0.004,
      canvasW: 680,
      canvasH: 96,
      fontSize: 28,
      align: 'left',
      parent: this.rowAskGroup,
      onClick: () => {
        this.setInputFocused(true, 'ask');
        this.onFocusTextInput('ask', this.draftText);
      },
    });

    this._registerButton({
      id: 'ask_send',
      label: 'Ask',
      width: 0.090,
      height: 0.038,
      x: 0.038,
      y: -0.026,
      z: 0.004,
      canvasW: 220,
      canvasH: 96,
      fontSize: 29,
      parent: this.rowAskGroup,
      onClick: () => {
        if (this.draftText.trim()) {
          this.onAskText(this.draftText.trim());
          this.setDraftText('');
          this.setMenuExpanded(false);
        } else {
          this.setInputFocused(true, 'ask');
          this.onFocusTextInput('ask', this.draftText);
        }
      },
    });

    this._registerButton({
      id: 'speak_aloud',
      label: 'Speak',
      width: 0.098,
      height: 0.038,
      x: 0.141,
      y: -0.026,
      z: 0.004,
      canvasW: 240,
      canvasH: 96,
      fontSize: 29,
      parent: this.rowAskGroup,
      onClick: () => {
        if (this.draftText.trim()) {
          this.onSpeakAloud(this.draftText.trim());
          this.setDraftText('');
        } else {
          this.togglePhrasesPanel();
        }
      },
    });

    this._registerButton({
      id: 'alerts',
      label: 'Alerts',
      width: 0.098,
      height: 0.038,
      x: 0.248,
      y: -0.026,
      z: 0.004,
      canvasW: 240,
      canvasH: 96,
      fontSize: 28,
      parent: this.rowAskGroup,
      onClick: () => this.toggleHistoryPanel(),
    });

    // --- Row 2B: Quick Reassurance & Phrases Chips (toggled via `Prompts`) ---
    this.rowPromptsGroup = new THREE.Group();
    this.rowPromptsGroup.visible = false;
    this.menuGroup.add(this.rowPromptsGroup);

    const quickRow = [
      {
        id: 'quick_safety',
        label: 'Safety',
        prompt:
          'Give me a quick, calm safety check of what is immediately around me right now.',
      },
      {
        id: 'quick_noise',
        label: 'Noise?',
        prompt:
          'What was that sound I just heard? Is it anything dangerous or normal?',
      },
      {
        id: 'quick_stove',
        label: 'Stove',
        prompt:
          'Check the stove, appliances, or items in front of me and reassure me calmly.',
      },
      {
        id: 'quick_orient',
        label: 'Orient',
        prompt:
          'I feel overwhelmed. Calmly summarize only the 2 or 3 most important facts around me.',
      },
    ];
    const promptBtnW = 0.112;
    const promptGap = 0.009;
    const promptStartX = -((5 - 1) * (promptBtnW + promptGap)) / 2;

    quickRow.forEach((cfg, idx) => {
      this._registerButton({
        id: cfg.id,
        label: cfg.label,
        width: promptBtnW,
        height: 0.038,
        x: promptStartX + idx * (promptBtnW + promptGap),
        y: -0.026,
        z: 0.004,
        canvasW: 260,
        canvasH: 96,
        fontSize: 28,
        parent: this.rowPromptsGroup,
        onClick: () => {
          this.onQuickPrompt(cfg.prompt);
          this.setMenuExpanded(false);
        },
      });
    });

    this._registerButton({
      id: 'phrases_toggle',
      label: 'Phrases',
      width: promptBtnW,
      height: 0.038,
      x: promptStartX + 4 * (promptBtnW + promptGap),
      y: -0.026,
      z: 0.004,
      canvasW: 260,
      canvasH: 96,
      fontSize: 28,
      parent: this.rowPromptsGroup,
      onClick: () => this.togglePhrasesPanel(),
    });

    // --- Row 2C: Live Rear Camera Viewport Controls (Show/Hide, 8 Positions, Size -/+) ---
    this.rowRearGroup = new THREE.Group();
    this.rowRearGroup.visible = false;
    this.menuGroup.add(this.rowRearGroup);

    this._registerButton({
      id: 'vdo_vis_toggle',
      label: 'Rear: ON',
      width: 0.132,
      height: 0.038,
      x: -0.206,
      y: -0.026,
      z: 0.004,
      canvasW: 320,
      canvasH: 96,
      fontSize: 27,
      parent: this.rowRearGroup,
      onClick: () => {
        this.onChangeVdoViewport({
          ...this.vdoViewportPrefs,
          hidden: !this.vdoViewportPrefs.hidden,
        });
      },
    });

    this._registerButton({
      id: 'vdo_pos_cycle',
      label: 'Top Right ⟳',
      width: 0.195,
      height: 0.038,
      x: -0.034,
      y: -0.026,
      z: 0.004,
      canvasW: 460,
      canvasH: 96,
      fontSize: 26,
      parent: this.rowRearGroup,
      onClick: () => {
        const order = Object.keys(VDO_3D_ANCHORS);
        const curIdx = order.indexOf(this.vdoViewportPrefs.position);
        const nextPos = order[(curIdx + 1) % order.length];
        this.onChangeVdoViewport({
          ...this.vdoViewportPrefs,
          hidden: false,
          position: nextPos,
        });
      },
    });

    this._registerButton({
      id: 'vdo_size_down',
      label: 'Size −',
      width: 0.096,
      height: 0.038,
      x: 0.120,
      y: -0.026,
      z: 0.004,
      canvasW: 240,
      canvasH: 96,
      fontSize: 28,
      parent: this.rowRearGroup,
      onClick: () => {
        const nextScale = Math.max(
          0.45,
          Math.round((this.vdoViewportPrefs.scale - 0.12) * 100) / 100
        );
        this.onChangeVdoViewport({
          ...this.vdoViewportPrefs,
          hidden: false,
          scale: nextScale,
        });
      },
    });

    this._registerButton({
      id: 'vdo_size_up',
      label: 'Size +',
      width: 0.096,
      height: 0.038,
      x: 0.224,
      y: -0.026,
      z: 0.004,
      canvasW: 240,
      canvasH: 96,
      fontSize: 28,
      parent: this.rowRearGroup,
      onClick: () => {
        const nextScale = Math.min(
          1.5,
          Math.round((this.vdoViewportPrefs.scale + 0.12) * 100) / 100
        );
        this.onChangeVdoViewport({
          ...this.vdoViewportPrefs,
          hidden: false,
          scale: nextScale,
        });
      },
    });

    // --- Row 2D: In-Headset Local Model Trainer (Front Camera FaceID, Sound, Front Video, Manage) ---
    this.rowTrainGroup = new THREE.Group();
    this.rowTrainGroup.visible = false;
    this.menuGroup.add(this.rowTrainGroup);

    this.trainNameButton = this._registerButton({
      id: 'train_name_input',
      label: '',
      placeholder: 'Name / Cue...',
      width: 0.168,
      height: 0.038,
      x: -0.218,
      y: -0.026,
      z: 0.004,
      canvasW: 440,
      canvasH: 96,
      fontSize: 26,
      align: 'left',
      parent: this.rowTrainGroup,
      onClick: () => {
        this.openNamePrompt({ pendingKind: null });
      },
    });

    this._registerButton({
      id: 'train_face_btn',
      label: '+ Face (5s)',
      width: 0.112,
      height: 0.038,
      x: -0.071,
      y: -0.026,
      z: 0.004,
      canvasW: 290,
      canvasH: 96,
      fontSize: 25,
      parent: this.rowTrainGroup,
      onClick: () => {
        this._triggerOrPromptTraining('face');
      },
    });

    this._registerButton({
      id: 'train_audio_btn',
      label: '+ Sound',
      width: 0.102,
      height: 0.038,
      x: 0.043,
      y: -0.026,
      z: 0.004,
      canvasW: 260,
      canvasH: 96,
      fontSize: 26,
      parent: this.rowTrainGroup,
      onClick: () => {
        this._triggerOrPromptTraining('audio');
      },
    });

    this._registerButton({
      id: 'train_video_btn',
      label: '+ Front Vid',
      width: 0.112,
      height: 0.038,
      x: 0.157,
      y: -0.026,
      z: 0.004,
      canvasW: 290,
      canvasH: 96,
      fontSize: 25,
      parent: this.rowTrainGroup,
      onClick: () => {
        this._triggerOrPromptTraining('video');
      },
    });

    this.submenuManageButton = this._registerButton({
      id: 'train_manage_btn',
      label: 'Manage',
      width: 0.088,
      height: 0.038,
      x: 0.264,
      y: -0.026,
      z: 0.004,
      canvasW: 230,
      canvasH: 96,
      fontSize: 25,
      parent: this.rowTrainGroup,
      onClick: () => {
        this.setManagerPanelOpen(true);
      },
    });
  }

  /**
   * Dedicated 3D Spatial XR Local WebAI Trainer Card (`0.58m x 0.245m`).
   * Toggled directly from the always-visible `+ Train` pill on the XR HUD bottom bar,
   * from `Train` in the 3D menu, or by voice ("Open trainer").
   * Uses strictly Front-Facing Camera (FaceID 5s & Front Video 3.5s) and Microphone (Sound 3.5s).
   */
  _buildTrainerPanel() {
    this.trainerGroup = new THREE.Group();
    this.trainerGroup.position.set(0, -0.015, -1.35);
    this.trainerGroup.rotation.x = -0.02;
    this.trainerGroup.visible = false;
    this.hudRoot.add(this.trainerGroup);

    this.trainerBgCanvas = document.createElement('canvas');
    this.trainerBgCanvas.width = 928;
    this.trainerBgCanvas.height = 392;
    this.trainerBgTexture = new THREE.CanvasTexture(this.trainerBgCanvas);
    this.trainerBgTexture.colorSpace = THREE.SRGBColorSpace;
    this._renderTrainerBackdrop();

    const bgMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(0.58, 0.245),
      new THREE.MeshBasicMaterial({
        map: this.trainerBgTexture,
        transparent: true,
        depthTest: false,
        depthWrite: false,
      })
    );
    bgMesh.position.set(0, 0, -0.005);
    bgMesh.renderOrder = 1001;
    this.trainerGroup.add(bgMesh);

    // Header Close button
    this._registerButton({
      id: 'trainer_close',
      label: 'Close ×',
      width: 0.112,
      height: 0.034,
      x: 0.214,
      y: 0.092,
      z: 0.005,
      canvasW: 260,
      canvasH: 88,
      fontSize: 26,
      parent: this.trainerGroup,
      onClick: () => this.setTrainerPanelOpen(false),
    });

    // Row 1: Name / Cue Input + Hands-Free Voice Name Dictation (for headsets without keyboards)
    this.trainerCardNameButton = this._registerButton({
      id: 'trainer_card_name',
      label: '',
      placeholder: 'Person or Cue Name...',
      width: 0.345,
      height: 0.04,
      x: -0.092,
      y: 0.04,
      z: 0.005,
      canvasW: 720,
      canvasH: 96,
      fontSize: 28,
      align: 'left',
      parent: this.trainerGroup,
      onClick: () => {
        this.openNamePrompt({ pendingKind: null });
      },
    });

    this.trainerDictateButton = this._registerButton({
      id: 'trainer_dictate_name',
      label: '🎙 Speak Name',
      width: 0.175,
      height: 0.04,
      x: 0.18,
      y: 0.04,
      z: 0.005,
      canvasW: 380,
      canvasH: 96,
      fontSize: 26,
      parent: this.trainerGroup,
      onClick: () => this.onDictateTrainName(),
    });

    // Row 2: 1-Tap Local Training Actions (Strictly Front-Facing Camera & Microphone)
    this._registerButton({
      id: 'trainer_card_face',
      label: '+ Face (5s)',
      width: 0.174,
      height: 0.042,
      x: -0.182,
      y: -0.012,
      z: 0.005,
      canvasW: 380,
      canvasH: 96,
      fontSize: 27,
      parent: this.trainerGroup,
      onClick: () => {
        this._triggerOrPromptTraining('face');
      },
    });

    this._registerButton({
      id: 'trainer_card_audio',
      label: '+ Sound (3.5s)',
      width: 0.174,
      height: 0.042,
      x: 0,
      y: -0.012,
      z: 0.005,
      canvasW: 380,
      canvasH: 96,
      fontSize: 26,
      parent: this.trainerGroup,
      onClick: () => {
        this._triggerOrPromptTraining('audio');
      },
    });

    this._registerButton({
      id: 'trainer_card_video',
      label: '+ Front Vid',
      width: 0.174,
      height: 0.042,
      x: 0.182,
      y: -0.012,
      z: 0.005,
      canvasW: 380,
      canvasH: 96,
      fontSize: 27,
      parent: this.trainerGroup,
      onClick: () => {
        this._triggerOrPromptTraining('video');
      },
    });

    // Row 3: Live FaceID Query ("Who's Here?") & Trained Models / Weights Manager
    this._registerButton({
      id: 'trainer_whos_here',
      label: "Who's Here?",
      width: 0.255,
      height: 0.036,
      x: -0.136,
      y: -0.088,
      z: 0.005,
      canvasW: 520,
      canvasH: 92,
      fontSize: 27,
      parent: this.trainerGroup,
      onClick: () => this.onQueryWhoIsHere(),
    });

    this.trainerManageButton = this._registerButton({
      id: 'trainer_manage_models',
      label: 'Manage Models',
      width: 0.255,
      height: 0.036,
      x: 0.136,
      y: -0.088,
      z: 0.005,
      canvasW: 520,
      canvasH: 92,
      fontSize: 27,
      parent: this.trainerGroup,
      onClick: () => this.setManagerPanelOpen(true),
    });
  }

  /**
   * 3D Spatial Trained Models & Weights Manager (`0.64m x 0.34m`).
   * Lets users inspect, rename, refine/retrain, or delete individual enrolled Faces and Custom Cues,
   * or clear all Faces, all Cues, or all Weights with safe 2-tap armed confirmation.
   */
  _buildModelManagerPanel() {
    this.managerGroup = new THREE.Group();
    this.managerGroup.position.set(0, -0.005, -1.33);
    this.managerGroup.rotation.x = -0.02;
    this.managerGroup.visible = false;
    this.hudRoot.add(this.managerGroup);

    this.managerBgCanvas = document.createElement('canvas');
    this.managerBgCanvas.width = 1024;
    this.managerBgCanvas.height = 544;
    this.managerBgTexture = new THREE.CanvasTexture(this.managerBgCanvas);
    this.managerBgTexture.colorSpace = THREE.SRGBColorSpace;

    const bgMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(0.64, 0.34),
      new THREE.MeshBasicMaterial({
        map: this.managerBgTexture,
        transparent: true,
        depthTest: false,
        depthWrite: false,
      })
    );
    bgMesh.position.set(0, 0, -0.005);
    bgMesh.renderOrder = 1002;
    this.managerGroup.add(bgMesh);

    // Header Row: Back to Trainer & Close
    this._registerButton({
      id: 'mgr_back',
      label: '← Trainer',
      width: 0.132,
      height: 0.034,
      x: -0.228,
      y: 0.128,
      z: 0.006,
      canvasW: 280,
      canvasH: 88,
      fontSize: 25,
      parent: this.managerGroup,
      onClick: () => {
        this.setManagerPanelOpen(false);
        this.setTrainerPanelOpen(true);
      },
    });

    this._registerButton({
      id: 'mgr_close',
      label: 'Close ×',
      width: 0.112,
      height: 0.034,
      x: 0.238,
      y: 0.128,
      z: 0.006,
      canvasW: 250,
      canvasH: 88,
      fontSize: 25,
      parent: this.managerGroup,
      onClick: () => this.setManagerPanelOpen(false),
    });

    // 4 Paginated Item Slots (Rename / Retrain / Delete Individual)
    this.managerRowSlots = [];
    const slotYs = [0.068, 0.026, -0.016, -0.058];
    slotYs.forEach((rowY, slotIdx) => {
      const editBtn = this._registerButton({
        id: `mgr_item_edit_${slotIdx}`,
        label: '',
        width: 0.342,
        height: 0.035,
        x: -0.122,
        y: rowY,
        z: 0.006,
        canvasW: 700,
        canvasH: 88,
        fontSize: 25,
        align: 'left',
        parent: this.managerGroup,
        onClick: () => {
          const item = this.managerRowSlots[slotIdx]?.item;
          if (!item) return;
          this.openNamePrompt({
            renameTarget: {
              kind: item.kind,
              id: item.id,
              oldLabel: item.label,
            },
          });
        },
      });

      const retrainBtn = this._registerButton({
        id: `mgr_item_retrain_${slotIdx}`,
        label: '↻ Retrain',
        width: 0.112,
        height: 0.035,
        x: 0.114,
        y: rowY,
        z: 0.006,
        canvasW: 240,
        canvasH: 88,
        fontSize: 24,
        parent: this.managerGroup,
        onClick: () => {
          const item = this.managerRowSlots[slotIdx]?.item;
          if (!item) return;
          this.setManagerPanelOpen(false);
          this.onTrainLocalModel({
            kind: item.trainKind,
            label: item.label,
          });
        },
      });

      const clearBtn = this._registerButton({
        id: `mgr_item_clear_${slotIdx}`,
        label: '× Clear',
        width: 0.106,
        height: 0.035,
        x: 0.232,
        y: rowY,
        z: 0.006,
        canvasW: 230,
        canvasH: 88,
        fontSize: 24,
        parent: this.managerGroup,
        onClick: () => {
          const item = this.managerRowSlots[slotIdx]?.item;
          if (!item) return;
          this._disarmClearScope();
          this.onDeleteTrainedItem(item);
        },
      });

      this.managerRowSlots.push({
        item: null,
        editBtn,
        retrainBtn,
        clearBtn,
      });
    });

    // Optional Pagination Controls (shown when > 4 trained models exist)
    this.mgrPrevPageBtn = this._registerButton({
      id: 'mgr_prev_page',
      label: '◀ Prev',
      width: 0.112,
      height: 0.028,
      x: -0.075,
      y: -0.092,
      z: 0.006,
      canvasW: 240,
      canvasH: 76,
      fontSize: 23,
      parent: this.managerGroup,
      onClick: () => {
        if (this.managerPage > 0) {
          this.managerPage--;
          this._syncModelManagerRows();
        }
      },
    });

    this.mgrNextPageBtn = this._registerButton({
      id: 'mgr_next_page',
      label: 'Next ▶',
      width: 0.112,
      height: 0.028,
      x: 0.075,
      y: -0.092,
      z: 0.006,
      canvasW: 240,
      canvasH: 76,
      fontSize: 23,
      parent: this.managerGroup,
      onClick: () => {
        const total = this._getManagedItemsList().length;
        const maxPage = Math.max(0, Math.ceil(total / 4) - 1);
        if (this.managerPage < maxPage) {
          this.managerPage++;
          this._syncModelManagerRows();
        }
      },
    });

    // Bottom Bulk Clear Weights Bar (Safe 2-Tap Armed Confirmation)
    this.mgrClearFacesBtn = this._registerButton({
      id: 'mgr_clear_faces',
      label: 'Clear Faces (0)',
      width: 0.188,
      height: 0.036,
      x: -0.198,
      y: -0.128,
      z: 0.006,
      canvasW: 400,
      canvasH: 88,
      fontSize: 24,
      parent: this.managerGroup,
      onClick: () => this._handleBulkClearClick('faces'),
    });

    this.mgrClearCuesBtn = this._registerButton({
      id: 'mgr_clear_cues',
      label: 'Clear Cues (0)',
      width: 0.188,
      height: 0.036,
      x: 0,
      y: -0.128,
      z: 0.006,
      canvasW: 400,
      canvasH: 88,
      fontSize: 24,
      parent: this.managerGroup,
      onClick: () => this._handleBulkClearClick('cues'),
    });

    this.mgrClearAllBtn = this._registerButton({
      id: 'mgr_clear_all',
      label: 'Clear All Weights',
      width: 0.194,
      height: 0.036,
      x: 0.198,
      y: -0.128,
      z: 0.006,
      canvasW: 420,
      canvasH: 88,
      fontSize: 24,
      parent: this.managerGroup,
      onClick: () => this._handleBulkClearClick('all'),
    });

    this._syncModelManagerRows();
  }

  _getManagedItemsList() {
    const faces = (this.enrolledModelsSummary?.faces || []).map((f) => ({
      kind: 'face',
      id: f.id,
      label: f.label,
      tag: `[Face] ${f.label} (${f.sampleCount || 0}f) ✎`,
      trainKind: 'face',
    }));
    const cues = (this.enrolledModelsSummary?.cues || []).map((c) => ({
      kind: 'cue',
      id: c.id,
      label: c.label,
      tag: `[${c.modality === 'video' ? 'Vid' : 'Sound'}•T${c.tier || 2}] ${c.label} ✎`,
      trainKind: c.modality === 'video' ? 'video' : 'audio',
    }));
    return [...faces, ...cues];
  }

  _disarmClearScope() {
    this._armedClearScope = null;
    if (this._armedClearTimer) {
      clearTimeout(this._armedClearTimer);
      this._armedClearTimer = null;
    }
    this._syncBulkClearButtonLabels();
  }

  _syncBulkClearButtonLabels() {
    const faceCount = this.enrolledModelsSummary?.faces?.length || 0;
    const cueCount = this.enrolledModelsSummary?.cues?.length || 0;

    if (this.mgrClearFacesBtn) {
      const armed = this._armedClearScope === 'faces';
      this.mgrClearFacesBtn.setActive(armed);
      this.mgrClearFacesBtn.setLabel(
        armed ? 'Confirm Faces?' : `Clear Faces (${faceCount})`
      );
    }
    if (this.mgrClearCuesBtn) {
      const armed = this._armedClearScope === 'cues';
      this.mgrClearCuesBtn.setActive(armed);
      this.mgrClearCuesBtn.setLabel(
        armed ? 'Confirm Cues?' : `Clear Cues (${cueCount})`
      );
    }
    if (this.mgrClearAllBtn) {
      const armed = this._armedClearScope === 'all';
      this.mgrClearAllBtn.setActive(armed);
      this.mgrClearAllBtn.setLabel(
        armed ? 'Confirm Clear All?' : 'Clear All Weights'
      );
    }
  }

  _handleBulkClearClick(scope) {
    const faceCount = this.enrolledModelsSummary?.faces?.length || 0;
    const cueCount = this.enrolledModelsSummary?.cues?.length || 0;
    const relevantCount =
      scope === 'faces'
        ? faceCount
        : scope === 'cues'
          ? cueCount
          : faceCount + cueCount;

    if (relevantCount === 0) {
      const emptyMsg =
        scope === 'faces'
          ? 'No enrolled faces to clear.'
          : scope === 'cues'
            ? 'No custom cues to clear.'
            : 'No trained weights to clear.';
      this._announceMenu(emptyMsg, emptyMsg);
      return;
    }

    if (this._armedClearScope === scope) {
      this._disarmClearScope();
      this.onClearWeights({ scope });
      return;
    }

    this._disarmClearScope();
    this._armedClearScope = scope;
    this._syncBulkClearButtonLabels();
    const targetName =
      scope === 'faces'
        ? `all ${faceCount} enrolled face profiles`
        : scope === 'cues'
          ? `all ${cueCount} custom cues`
          : `all ${relevantCount} trained face and cue weights`;
    this._announceMenu(
      `Confirm required. Select Confirm again within 5 seconds to delete ${targetName}.`,
      `⚠ Select Confirm again to clear ${targetName}`
    );
    this._armedClearTimer = setTimeout(() => {
      this._disarmClearScope();
    }, 5500);
  }

  _syncModelManagerRows() {
    if (!this.managerRowSlots) return;
    const items = this._getManagedItemsList();
    const maxPage = Math.max(0, Math.ceil(items.length / 4) - 1);
    if (this.managerPage > maxPage) {
      this.managerPage = maxPage;
    }
    const offset = this.managerPage * 4;

    this.managerRowSlots.forEach((slot, idx) => {
      const item = items[offset + idx] || null;
      slot.item = item;
      const vis = Boolean(item);
      slot.editBtn.mesh.visible = vis;
      slot.retrainBtn.mesh.visible = vis;
      slot.clearBtn.mesh.visible = vis;
      if (item) {
        slot.editBtn.setLabel(item.tag);
      }
    });

    const hasPages = items.length > 4;
    if (this.mgrPrevPageBtn) {
      this.mgrPrevPageBtn.mesh.visible = Boolean(hasPages && this.managerPage > 0);
    }
    if (this.mgrNextPageBtn) {
      this.mgrNextPageBtn.mesh.visible = Boolean(
        hasPages && this.managerPage < maxPage
      );
    }

    this._syncBulkClearButtonLabels();
    this._renderManagerBackdrop();
  }

  setManagerPanelOpen(open) {
    const next = Boolean(open);
    const wasOpen = this.managerOpen;
    this.managerOpen = next;
    this._disarmClearScope();
    if (next) {
      this.managerPage = 0;
      if (this.keyboardOpen) {
        this.closeNamePrompt({ silent: true });
      }
    }
    if (this.managerGroup) {
      this.managerGroup.visible = Boolean(this.managerOpen && !this.keyboardOpen);
    }
    if (this.trainerGroup) {
      this.trainerGroup.visible = Boolean(
        this.showTrainerPanel && !this.managerOpen && !this.keyboardOpen
      );
    }
    this._syncModelManagerRows();
    this._syncVoiceFocusAfterLayoutChange();

    if (this.managerOpen && !wasOpen && this.hudRoot.visible) {
      const faceCount = this.enrolledModelsSummary?.faces?.length || 0;
      const cueCount = this.enrolledModelsSummary?.cues?.length || 0;
      this._announceMenu(
        `Trained Models Manager. ${faceCount} face${faceCount === 1 ? '' : 's'} and ${cueCount} custom cue${cueCount === 1 ? '' : 's'}. Select any item to rename, Retrain to refine, Clear to delete individually, or Clear All at the bottom.`,
        `Manage Weights: ${faceCount} Face(s) • ${cueCount} Cue(s)`
      );
    }
  }

  /**
   * Built-in 3D Jetpack Glimmer Spatial Keyboard & Name Prompt (`0.66m x 0.34m`).
   * Opens automatically whenever Face, Sound, or Front Video training is triggered from
   * the 3D menu/HUD without a name entered yet (or when tapping the Name field directly),
   * so WebXR headsets (Quest 3, Galaxy XR, XREAL Aura) always present an interactive
   * in-scene keyboard + quick presets + voice dictation without dropping out of XR.
   */
  _buildKeyboardPromptPanel() {
    this.keyboardGroup = new THREE.Group();
    this.keyboardGroup.position.set(0, -0.005, -1.32);
    this.keyboardGroup.rotation.x = -0.02;
    this.keyboardGroup.visible = false;
    this.hudRoot.add(this.keyboardGroup);

    this.keyboardBgCanvas = document.createElement('canvas');
    this.keyboardBgCanvas.width = 1056;
    this.keyboardBgCanvas.height = 544;
    this.keyboardBgTexture = new THREE.CanvasTexture(this.keyboardBgCanvas);
    this.keyboardBgTexture.colorSpace = THREE.SRGBColorSpace;
    this._renderKeyboardBackdrop();

    const bgMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(0.66, 0.34),
      new THREE.MeshBasicMaterial({
        map: this.keyboardBgTexture,
        transparent: true,
        depthTest: false,
        depthWrite: false,
      })
    );
    bgMesh.position.set(0, 0, -0.005);
    bgMesh.renderOrder = 1002;
    this.keyboardGroup.add(bgMesh);

    // Top Input Bar: Live Name Preview + Speak Name + Cancel
    this.kbDisplayButton = this._registerButton({
      id: 'kb_display',
      label: '',
      placeholder: 'Type or tap Speak...',
      width: 0.355,
      height: 0.038,
      x: -0.128,
      y: 0.088,
      z: 0.006,
      canvasW: 720,
      canvasH: 96,
      fontSize: 28,
      align: 'left',
      parent: this.keyboardGroup,
      onClick: () => {
        this.setInputFocused(true, 'train');
        this.onFocusTextInput('train', this.trainDraftLabel);
      },
    });

    this.kbSpeakButton = this._registerButton({
      id: 'kb_speak',
      label: '🎙 Speak',
      width: 0.132,
      height: 0.038,
      x: 0.128,
      y: 0.088,
      z: 0.006,
      canvasW: 300,
      canvasH: 96,
      fontSize: 26,
      parent: this.keyboardGroup,
      onClick: () => this.onDictateTrainName(),
    });

    this._registerButton({
      id: 'kb_cancel',
      label: 'Cancel',
      width: 0.104,
      height: 0.038,
      x: 0.256,
      y: 0.088,
      z: 0.006,
      canvasW: 240,
      canvasH: 96,
      fontSize: 26,
      parent: this.keyboardGroup,
      onClick: () => this.closeNamePrompt(),
    });

    // Quick Preset Name Suggestion Chips (updated dynamically for Face vs Sound vs Video)
    this.kbPresetButtons = [];
    const chipW = 0.114;
    const chipGap = 0.009;
    const chipStartX = -((5 - 1) * (chipW + chipGap)) / 2;
    const defaultChips = ['Mom', 'Dad', 'Alex', 'Partner', 'Friend'];
    for (let i = 0; i < 5; i++) {
      const chipBtn = this._registerButton({
        id: `kb_chip_${i}`,
        label: defaultChips[i],
        width: chipW,
        height: 0.032,
        x: chipStartX + i * (chipW + chipGap),
        y: 0.044,
        z: 0.006,
        canvasW: 260,
        canvasH: 84,
        fontSize: 25,
        parent: this.keyboardGroup,
        onClick: (btn) => {
          this.setTrainDraftLabel(btn.label);
          this.onFocusTextInput('train', btn.label);
          this._announceMenu(`Name set to ${btn.label}.`, `Name: ${btn.label}`);
        },
      });
      this.kbPresetButtons.push(chipBtn);
    }

    // 3D QWERTY Letter Rows
    const keyW = 0.054;
    const keyH = 0.034;
    const keyGap = 0.006;

    const row1 = ['Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P'];
    const r1Start = -((row1.length - 1) * (keyW + keyGap)) / 2;
    row1.forEach((ch, idx) => {
      const kb = this._registerButton({
        id: `kb_key_${ch}`,
        label: ch,
        width: keyW,
        height: keyH,
        x: r1Start + idx * (keyW + keyGap),
        y: 0.003,
        z: 0.006,
        canvasW: 128,
        canvasH: 88,
        fontSize: 30,
        parent: this.keyboardGroup,
        onClick: () => this._appendKeyboardChar(ch),
      });
      kb.isKeyboardCharKey = true;
    });

    const row2 = ['A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L'];
    const r2TotalW = row2.length * keyW + (row2.length - 1) * keyGap + keyGap + 0.068;
    const r2Left = -r2TotalW / 2;
    row2.forEach((ch, idx) => {
      const kb = this._registerButton({
        id: `kb_key_${ch}`,
        label: ch,
        width: keyW,
        height: keyH,
        x: r2Left + keyW / 2 + idx * (keyW + keyGap),
        y: -0.037,
        z: 0.006,
        canvasW: 128,
        canvasH: 88,
        fontSize: 30,
        parent: this.keyboardGroup,
        onClick: () => this._appendKeyboardChar(ch),
      });
      kb.isKeyboardCharKey = true;
    });
    this._registerButton({
      id: 'kb_backspace',
      label: '⌫',
      width: 0.068,
      height: keyH,
      x: r2Left + r2TotalW - 0.068 / 2,
      y: -0.037,
      z: 0.006,
      canvasW: 160,
      canvasH: 88,
      fontSize: 30,
      parent: this.keyboardGroup,
      onClick: () => {
        if (!this.trainDraftLabel.length) return;
        const next = this.trainDraftLabel.slice(0, -1);
        this.setTrainDraftLabel(next);
        this.onFocusTextInput('train', next);
      },
    });

    const row3 = ['Z', 'X', 'C', 'V', 'B', 'N', 'M'];
    const spaceW = 0.102;
    const clearW = 0.082;
    const r3TotalW =
      row3.length * keyW +
      (row3.length - 1) * keyGap +
      keyGap +
      spaceW +
      keyGap +
      clearW;
    const r3Left = -r3TotalW / 2;
    row3.forEach((ch, idx) => {
      const kb = this._registerButton({
        id: `kb_key_${ch}`,
        label: ch,
        width: keyW,
        height: keyH,
        x: r3Left + keyW / 2 + idx * (keyW + keyGap),
        y: -0.077,
        z: 0.006,
        canvasW: 128,
        canvasH: 88,
        fontSize: 30,
        parent: this.keyboardGroup,
        onClick: () => this._appendKeyboardChar(ch),
      });
      kb.isKeyboardCharKey = true;
    });
    const afterLettersX = r3Left + row3.length * keyW + (row3.length - 1) * keyGap + keyGap;
    this._registerButton({
      id: 'kb_space',
      label: 'Space',
      width: spaceW,
      height: keyH,
      x: afterLettersX + spaceW / 2,
      y: -0.077,
      z: 0.006,
      canvasW: 220,
      canvasH: 88,
      fontSize: 26,
      parent: this.keyboardGroup,
      onClick: () => {
        if (!this.trainDraftLabel || this.trainDraftLabel.endsWith(' ')) return;
        const next = `${this.trainDraftLabel} `.slice(0, 48);
        this.setTrainDraftLabel(next);
        this.onFocusTextInput('train', next);
      },
    });
    this._registerButton({
      id: 'kb_clear',
      label: 'Clear',
      width: clearW,
      height: keyH,
      x: afterLettersX + spaceW + keyGap + clearW / 2,
      y: -0.077,
      z: 0.006,
      canvasW: 190,
      canvasH: 88,
      fontSize: 26,
      parent: this.keyboardGroup,
      onClick: () => {
        this.setTrainDraftLabel('');
        this.onFocusTextInput('train', '');
        this._announceMenu('Cleared name.', 'Name Cleared');
      },
    });

    // Bottom Confirm / Start Training CTA
    this.kbConfirmButton = this._registerButton({
      id: 'kb_confirm',
      label: '✓ Save Name',
      width: 0.36,
      height: 0.042,
      x: 0,
      y: -0.126,
      z: 0.006,
      canvasW: 720,
      canvasH: 96,
      fontSize: 28,
      parent: this.keyboardGroup,
      onClick: () => this.confirmNamePrompt(),
    });
  }

  _appendKeyboardChar(rawChar) {
    const ch = String(rawChar || '').slice(0, 1);
    if (!ch || this.trainDraftLabel.length >= 48) return;
    const capitalize =
      this.trainDraftLabel.length === 0 || this.trainDraftLabel.endsWith(' ');
    const formatted = capitalize ? ch.toUpperCase() : ch.toLowerCase();
    const next = `${this.trainDraftLabel}${formatted}`;
    this.setTrainDraftLabel(next);
    this.onFocusTextInput('train', next);
  }

  _triggerOrPromptTraining(kind) {
    const clean = this.trainDraftLabel.trim();
    if (!clean) {
      this.openNamePrompt({ pendingKind: kind });
      return;
    }
    this.onTrainLocalModel({ kind, label: clean });
  }

  openNamePrompt({ pendingKind = null, renameTarget = null } = {}) {
    this.pendingTrainKind = renameTarget ? null : pendingKind;
    this.pendingRenameTarget = renameTarget || null;
    this.keyboardOpen = true;
    if (this.keyboardGroup) {
      this.keyboardGroup.visible = true;
    }
    if (this.trainerGroup) {
      this.trainerGroup.visible = false;
    }
    if (this.managerGroup) {
      this.managerGroup.visible = false;
    }
    if (renameTarget?.oldLabel) {
      this.setTrainDraftLabel(renameTarget.oldLabel);
    }

    const presets =
      (renameTarget?.kind === 'cue' || pendingKind === 'audio')
        ? ['Doorbell', 'Timer', 'Knock', 'Kettle', 'Alarm']
        : pendingKind === 'video'
          ? ['Crosswalk', 'Wave', 'Door', 'Package', 'Stove']
          : ['Mom', 'Dad', 'Alex', 'Partner', 'Friend'];
    this.kbPresetButtons?.forEach((btn, idx) => {
      if (presets[idx]) btn.setLabel(presets[idx]);
    });

    const confirmLabel = renameTarget
      ? '✓ Save New Name'
      : pendingKind === 'face'
        ? '✓ Start Face Training (5s)'
        : pendingKind === 'audio'
          ? '✓ Start Sound Training (3.5s)'
          : pendingKind === 'video'
            ? '✓ Start Video Training (3.5s)'
            : '✓ Save Name';
    this.kbConfirmButton?.setLabel(confirmLabel);

    this.setInputFocused(true, 'train');
    this.onFocusTextInput('train', this.trainDraftLabel);
    this._renderKeyboardBackdrop();
    this._syncVoiceFocusAfterLayoutChange();

    if (renameTarget) {
      this._announceMenu(
        `Rename ${renameTarget.oldLabel}. Edit on the keyboard or select Speak, then press Save New Name.`,
        `Rename: "${renameTarget.oldLabel}"`
      );
      return;
    }

    const targetDesc =
      pendingKind === 'face'
        ? 'Face Training'
        : pendingKind === 'audio'
          ? 'Sound Cue Training'
          : pendingKind === 'video'
            ? 'Front Video Training'
            : 'Local Model';
    this._announceMenu(
      `Enter a name for ${targetDesc}. Type on the keyboard, pick a quick name, or select Speak, then press Start.`,
      `Prompt: Enter name for ${targetDesc}`
    );
  }

  closeNamePrompt({ silent = false } = {}) {
    if (!this.keyboardOpen) return;
    this.keyboardOpen = false;
    this.pendingTrainKind = null;
    this.pendingRenameTarget = null;
    if (this.keyboardGroup) {
      this.keyboardGroup.visible = false;
    }
    if (this.managerGroup) {
      this.managerGroup.visible = Boolean(this.managerOpen);
    }
    if (this.trainerGroup) {
      this.trainerGroup.visible = Boolean(
        this.showTrainerPanel && !this.managerOpen
      );
    }
    this.setInputFocused(false);
    this._syncVoiceFocusAfterLayoutChange();
    if (!silent) {
      this._announceMenu('Closed name keyboard.', 'Name Prompt Closed');
    }
  }

  confirmNamePrompt() {
    const clean = this.trainDraftLabel.trim();
    if (!clean) {
      this._announceMenu(
        'Please enter a name first using the letter keys, a quick preset, or Speak.',
        'Enter or speak a name first'
      );
      return false;
    }
    const renameTarget = this.pendingRenameTarget;
    const kindToRun = this.pendingTrainKind;
    this.closeNamePrompt({ silent: true });

    if (renameTarget) {
      this.setTrainDraftLabel('');
      this.onRenameTrainedItem({
        ...renameTarget,
        newLabel: clean,
      });
      return true;
    }

    if (kindToRun) {
      this.onTrainLocalModel({ kind: kindToRun, label: clean });
    } else {
      this._announceMenu(
        `Saved name ${clean}. Select Train Face, Train Sound, or Train Front Video to record.`,
        `Saved Name: ${clean}`
      );
    }
    return true;
  }

  /**
   * Compact 3D Quick-Speak Phrases Drawer (`0.25m x 0.22m`).
   */
  _buildPhrasesPanel() {
    this.phrasesGroup = new THREE.Group();
    this.phrasesGroup.position.set(-0.43, -0.14, -1.35);
    this.phrasesGroup.rotation.y = 0.18;
    this.phrasesGroup.visible = false;
    this.hudRoot.add(this.phrasesGroup);

    this.phrasesBgCanvas = document.createElement('canvas');
    this.phrasesBgCanvas.width = 512;
    this.phrasesBgCanvas.height = 512;
    this.phrasesBgTexture = new THREE.CanvasTexture(this.phrasesBgCanvas);
    this.phrasesBgTexture.colorSpace = THREE.SRGBColorSpace;
    this._renderPhrasesBackdrop();

    const bgMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(0.25, 0.23),
      new THREE.MeshBasicMaterial({
        map: this.phrasesBgTexture,
        transparent: true,
        depthTest: false,
        depthWrite: false,
      })
    );
    bgMesh.position.set(0, 0, -0.005);
    bgMesh.renderOrder = 1001;
    this.phrasesGroup.add(bgMesh);

    const phrases = [
      { id: 'phr_excuse', label: 'Excuse me', spoken: 'Excuse me.' },
      { id: 'phr_repeat', label: 'Please repeat', spoken: 'Could you please repeat that?' },
      { id: 'phr_deaf', label: 'I am Deaf / HoH', spoken: 'Hi, I am Deaf or hard of hearing.' },
      { id: 'phr_moment', label: 'One moment', spoken: 'Please give me just one moment.' },
    ];

    phrases.forEach((p, idx) => {
      this._registerButton({
        id: p.id,
        label: p.label,
        width: 0.21,
        height: 0.036,
        x: 0,
        y: 0.058 - idx * 0.044,
        z: 0.005,
        canvasW: 480,
        canvasH: 96,
        fontSize: 30,
        parent: this.phrasesGroup,
        onClick: () => {
          this.onSpeakAloud(p.spoken);
          this.togglePhrasesPanel(false);
        },
      });
    });
  }

  /**
   * Compact toggleable 3D Recent Alerts panel (`0.36m x 0.23m`).
   */
  _buildHistoryPanel() {
    this.historyCanvas = document.createElement('canvas');
    this.historyCanvas.width = 768;
    this.historyCanvas.height = 512;
    this.historyCtx = this.historyCanvas.getContext('2d');
    this.historyTexture = new THREE.CanvasTexture(this.historyCanvas);
    this.historyTexture.colorSpace = THREE.SRGBColorSpace;

    const geo = new THREE.PlaneGeometry(0.36, 0.23);
    const mat = new THREE.MeshBasicMaterial({
      map: this.historyTexture,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });
    this.historyMesh = new THREE.Mesh(geo, mat);
    this.historyMesh.position.set(0.47, -0.14, -1.35);
    this.historyMesh.rotation.y = -0.18;
    this.historyMesh.renderOrder = 1001;
    this.historyMesh.visible = false;
    this.hudRoot.add(this.historyMesh);
  }

  /**
   * 3D Jetpack Glimmer Rear-View VDO.Ninja Video Monitor.
   * Shown automatically in the upper-right peripheral FOV whenever a VDO.Ninja link
   * is provided AND any Deaf / Hard of Hearing options are active (works inside WebXR
   * stereo on Quest 3, Galaxy XR, and XREAL Aura as well as 2D browsers).
   * Tapping/pinching the panel toggles between compact Rear-View Mirror and zoomed view.
   */
  _buildVdoMonitorPanel() {
    this.vdoPanelGroup = new THREE.Group();
    this.vdoPanelGroup.position.set(0.30, 0.165, -1.36);
    this.vdoPanelGroup.rotation.set(0.04, -0.13, 0);
    this.vdoPanelGroup.visible = false;
    this.hudRoot.add(this.vdoPanelGroup);

    this.vdoFrameCanvas = document.createElement('canvas');
    this.vdoFrameCanvas.width = 640;
    this.vdoFrameCanvas.height = 400;
    this.vdoFrameCtx = this.vdoFrameCanvas.getContext('2d');
    this.vdoFrameTexture = new THREE.CanvasTexture(this.vdoFrameCanvas);
    this.vdoFrameTexture.colorSpace = THREE.SRGBColorSpace;

    const frameGeo = new THREE.PlaneGeometry(0.34, 0.204);
    const frameMat = new THREE.MeshBasicMaterial({
      map: this.vdoFrameTexture,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });
    this.vdoFrameMesh = new THREE.Mesh(frameGeo, frameMat);
    this.vdoFrameMesh.renderOrder = 1001;

    // Make the VDO panel interactive for hover highlight, voice focus & click/pinch-to-zoom
    this.vdoVoiceFocused = false;
    const vdoInteractiveTarget = {
      id: 'vdo_monitor',
      label: 'Rear Camera Zoom',
      mesh: this.vdoFrameMesh,
      setHovered: (hovered) => {
        const next = Boolean(hovered);
        if (this.vdoHovered === next) return;
        this.vdoHovered = next;
        this._renderVdoFrame();
      },
      setVoiceFocused: (focused) => {
        const next = Boolean(focused);
        if (this.vdoVoiceFocused === next) return;
        this.vdoVoiceFocused = next;
        this._renderVdoFrame();
      },
      trigger: () => {
        this.toggleVdoZoom();
      },
      render: () => this._renderVdoFrame(),
    };
    this.vdoFrameMesh.userData.glimmerButton = vdoInteractiveTarget;
    this.buttons.push(vdoInteractiveTarget);
    this.buttonMap.set('vdo_monitor', vdoInteractiveTarget);
    this.vdoPanelGroup.add(this.vdoFrameMesh);

    this._renderVdoFrame();
  }

  _resolveVdoDrawable() {
    if (typeof this.getVdoVideoSource === 'function') {
      const dynamicSrc = this.getVdoVideoSource();
      if (dynamicSrc && dynamicSrc.readyState >= 2 && dynamicSrc.videoWidth > 0) {
        return dynamicSrc;
      }
    }
    if (
      this.vdoVideoEl &&
      this.vdoVideoEl.readyState >= 2 &&
      this.vdoVideoEl.videoWidth > 0
    ) {
      return this.vdoVideoEl;
    }
    return null;
  }

  _renderVdoFrame() {
    if (!this.vdoFrameCtx || !this.vdoFrameTexture) return;
    const ctx = this.vdoFrameCtx;
    const w = this.vdoFrameCanvas.width;
    const h = this.vdoFrameCanvas.height;
    ctx.clearRect(0, 0, w, h);

    const pad = 10;
    const bw = w - pad * 2;
    const bh = h - pad * 2;
    const highlighted = Boolean(this.vdoHovered || this.vdoVoiceFocused);

    drawRoundRect(ctx, pad, pad, bw, bh, 26);
    ctx.fillStyle = GLIMMER.surfaceAlert;
    ctx.fill();

    // Draw live WebRTC VDO.Ninja video directly onto the single CanvasTexture mesh
    // (eliminates Three.js opaque-vs-transparent pass occlusion & WebXR VideoTexture stalls)
    const vidSrc = this._resolveVdoDrawable();
    const hasLiveFrames = Boolean(vidSrc);
    const vx = pad + 12;
    const vy = pad + 48;
    const vw = bw - 24;
    const vh = bh - 60;

    if (hasLiveFrames && typeof ctx.drawImage === 'function') {
      const srcW = vidSrc.videoWidth || vw;
      const srcH = vidSrc.videoHeight || vh;
      const srcAspect = srcW / Math.max(1, srcH);
      const dstAspect = vw / Math.max(1, vh);
      let sx = 0;
      let sy = 0;
      let sw = srcW;
      let sh = srcH;
      if (srcAspect > dstAspect) {
        sw = srcH * dstAspect;
        sx = (srcW - sw) / 2;
      } else {
        sh = srcW / dstAspect;
        sy = (srcH - sh) / 2;
      }

      if (typeof ctx.save === 'function') ctx.save();
      drawRoundRect(ctx, vx, vy, vw, vh, 16);
      if (typeof ctx.clip === 'function') ctx.clip();
      try {
        ctx.drawImage(vidSrc, sx, sy, sw, sh, vx, vy, vw, vh);
      } catch {
        // Ignore transient decode frame races
      }
      if (typeof ctx.restore === 'function') ctx.restore();

      drawRoundRect(ctx, vx, vy, vw, vh, 16);
      ctx.lineWidth = 2;
      ctx.strokeStyle = GLIMMER.borderInner;
      ctx.stroke();
    } else {
      drawRoundRect(ctx, pad + 6, pad + 6, bw - 12, bh - 12, 20);
      ctx.lineWidth = 2;
      ctx.strokeStyle = GLIMMER.borderInner;
      ctx.stroke();
    }

    drawRoundRect(ctx, pad, pad, bw, bh, 26);
    ctx.lineWidth = highlighted ? 7 : 4;
    ctx.strokeStyle = highlighted ? GLIMMER.borderFocus : GLIMMER.borderDefault;
    ctx.stroke();

    // Header label bar
    ctx.fillStyle = GLIMMER.text;
    ctx.font = '800 22px system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const liveFlag = Boolean(this.vdoStreaming || hasLiveFrames);
    const badge = liveFlag ? '● REAR VDO LIVE' : '◌ REAR VDO';
    ctx.fillText(badge, pad + 22, pad + 28);

    ctx.fillStyle = GLIMMER.textSoft;
    ctx.font = '600 18px system-ui, sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(this.vdoZoomed ? 'TAP TO SHRINK' : 'TAP TO ZOOM', w - pad - 22, pad + 28);

    if (!hasLiveFrames) {
      ctx.fillStyle = GLIMMER.textSoft;
      ctx.font = '600 23px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(
        (this.vdoStatusText || 'Waiting for VDO.Ninja video...').slice(0, 42),
        w / 2,
        h / 2 + 16
      );
    }

    this.vdoFrameTexture.needsUpdate = true;
  }

  toggleVdoZoom(force = null) {
    this.vdoZoomed = force !== null ? Boolean(force) : !this.vdoZoomed;
    this._syncVdoPanelPlacement();
    this._renderVdoFrame();
  }

  _syncVdoPanelPlacement() {
    if (!this.vdoPanelGroup) return;
    const baseScale = Math.min(1.5, Math.max(0.45, Number(this.vdoViewportPrefs?.scale || 0.72)));

    if (this.vdoZoomed) {
      this.vdoPanelGroup.position.set(0, 0.07, -1.32);
      this.vdoPanelGroup.rotation.set(0, 0, 0);
      this.vdoPanelGroup.scale.setScalar(Math.min(1.75, baseScale * 1.55));
      return;
    }

    const posKey = VDO_3D_ANCHORS[this.vdoViewportPrefs?.position]
      ? this.vdoViewportPrefs.position
      : 'top_right';
    const anchor = VDO_3D_ANCHORS[posKey];
    const halfH = 0.102 * baseScale;

    let yPos = anchor.y;
    // Prevent overlap with transient upper Alert Banner, bottom status pill, or expanded 3D menu across all scales
    if (this.alertGroup?.visible && posKey.startsWith('top_')) {
      yPos = Math.min(yPos, 0.178 - halfH);
    } else if (posKey === 'bottom_center') {
      if (this.menuExpanded) {
        yPos = Math.max(yPos, -0.138 + halfH);
      } else if (this.capMesh?.visible) {
        yPos = Math.max(yPos, -0.185 + halfH);
      } else {
        yPos = Math.max(yPos, -0.282 + halfH);
      }
    }

    this.vdoPanelGroup.position.set(anchor.x, yPos, anchor.z);
    this.vdoPanelGroup.rotation.set(anchor.rx, anchor.ry, 0);
    this.vdoPanelGroup.scale.setScalar(baseScale);
  }

  setVdoViewportPrefs(prefs = {}) {
    const pos = VDO_3D_ANCHORS[prefs.position] ? prefs.position : 'top_right';
    const numScale = Number(prefs.scale);
    const scale = Number.isFinite(numScale)
      ? Math.min(1.5, Math.max(0.45, numScale))
      : 0.72;
    const hidden = Boolean(prefs.hidden);

    this.vdoViewportPrefs = { hidden, position: pos, scale };

    const visBtn = this.buttonMap.get('vdo_vis_toggle');
    if (visBtn) {
      visBtn.setActive(!hidden);
      visBtn.setLabel(hidden ? 'Rear: OFF' : 'Rear: ON');
    }
    const posBtn = this.buttonMap.get('vdo_pos_cycle');
    if (posBtn) {
      posBtn.setLabel(`${VDO_POSITION_LABELS[pos] || 'Top Right'} ⟳`);
    }

    if (this.vdoPanelGroup) {
      const showNow = Boolean(this.vdoMonitorEnabled && !hidden);
      this.vdoPanelGroup.visible = showNow;
    }
    this._syncVdoPanelPlacement();
    this._renderVdoFrame();
  }

  setVdoMonitorState({
    enabled,
    streaming,
    statusText = '',
    xrPresenting = true,
  } = {}) {
    // Render the 3D VDO Rear-View Monitor inside immersive WebXR; in 2D mode `#vdo-pip-card`
    // renders the live `<video>` natively so there is zero double-PiP overlap.
    const nextEnabled = Boolean(enabled && xrPresenting);
    const nextStreaming = Boolean(streaming || this._resolveVdoDrawable());
    const nextText = String(statusText || '');

    const changed =
      this.vdoMonitorEnabled !== nextEnabled ||
      this.vdoStreaming !== nextStreaming ||
      this.vdoStatusText !== nextText;

    this.vdoMonitorEnabled = nextEnabled;
    this.vdoStreaming = nextStreaming;
    if (nextText) this.vdoStatusText = nextText;

    const showNow = Boolean(nextEnabled && !this.vdoViewportPrefs.hidden);
    if (!showNow) {
      this.vdoZoomed = false;
    }

    if (this.vdoPanelGroup) {
      this.vdoPanelGroup.visible = showNow;
    }

    this._syncVdoPanelPlacement();
    if (changed || showNow) {
      this._renderVdoFrame();
    }
  }

  /**
   * Upper-peripheral transient Alert Banner (hidden while calm so center & top stay open,
   * and tucked inside ~40° vertical FOV limits for optical display glasses).
   */
  _buildAlertBanner() {
    this.alertGroup = new THREE.Group();
    this.alertGroup.position.set(0, 0.255, -1.36);
    this.alertGroup.rotation.x = 0.05;
    this.alertGroup.visible = false;
    this.hudRoot.add(this.alertGroup);

    this.alertCanvas = document.createElement('canvas');
    this.alertCanvas.width = 1024;
    this.alertCanvas.height = 190;
    this.alertCtx = this.alertCanvas.getContext('2d');
    this.alertTexture = new THREE.CanvasTexture(this.alertCanvas);
    this.alertTexture.colorSpace = THREE.SRGBColorSpace;

    const geo = new THREE.PlaneGeometry(0.68, 0.125);
    const mat = new THREE.MeshBasicMaterial({
      map: this.alertTexture,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });
    this.alertMesh = new THREE.Mesh(geo, mat);
    this.alertMesh.renderOrder = 1001;
    this.alertGroup.add(this.alertMesh);

    this.dismissButton = this._registerButton({
      id: 'dismiss',
      label: 'Dismiss',
      width: 0.135,
      height: 0.044,
      x: 0.25,
      y: 0.0,
      z: 0.012,
      canvasW: 280,
      canvasH: 100,
      fontSize: 30,
      parent: this.alertGroup,
      onClick: () => {
        if (this.trainingHudState?.active) {
          this.onCancelTraining();
          this.setTrainingHudState(null);
          return;
        }
        this.setTrainingHudState(null);
        this.dismissAlert();
        this.onQuickDismiss();
      },
    });
  }

  /**
   * Compact lower-peripheral Live Caption Ribbon (`0.64m x 0.078m`).
   */
  _buildCaptionRibbon() {
    this.capCanvas = document.createElement('canvas');
    this.capCanvas.width = 1024;
    this.capCanvas.height = 136;
    this.capCtx = this.capCanvas.getContext('2d');
    this.capTexture = new THREE.CanvasTexture(this.capCanvas);
    this.capTexture.colorSpace = THREE.SRGBColorSpace;

    const geo = new THREE.PlaneGeometry(0.64, 0.078);
    const mat = new THREE.MeshBasicMaterial({
      map: this.capTexture,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });
    this.capMesh = new THREE.Mesh(geo, mat);
    this.capMesh.position.set(0, -0.235, -1.4);
    this.capMesh.rotation.x = -0.07;
    this.capMesh.renderOrder = 1000;
    this.capMesh.visible = false;
    this.hudRoot.add(this.capMesh);
  }

  _buildEdgeGlows() {
    this.edgeMeshes = {};
    const makeGlow = (w, h, x, y) => {
      const geo = new THREE.PlaneGeometry(w, h);
      const mat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0,
        depthTest: false,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(x, y, -1.32);
      mesh.renderOrder = 998;
      this.hudRoot.add(mesh);
      return mesh;
    };

    this.edgeMeshes.left = makeGlow(0.034, 0.56, -0.58, 0);
    this.edgeMeshes.right = makeGlow(0.034, 0.56, 0.58, 0);
    this.edgeMeshes.front = makeGlow(0.96, 0.026, 0, 0.37);
    this.edgeMeshes.behind = makeGlow(0.96, 0.026, 0, -0.38);
  }

  _registerButton(opts) {
    const btn = new GlimmerButton3D(opts);
    opts.parent.add(btn.mesh);
    this.buttons.push(btn);
    this.buttonMap.set(opts.id, btn);
    return btn;
  }

  // Called by XR Blocks immediately after xb.init() creates core.renderer and core.camera
  init() {
    this.attachPointerEvents();
  }

  // ---------- Unified Pointer & WebXR Raycasting ----------

  attachPointerEvents() {
    if (this._pointerAttached) return;
    let domEl = null;
    try {
      domEl = xb.core?.renderer?.domElement || null;
    } catch {
      return;
    }
    if (!domEl) return;
    this._pointerAttached = true;

    domEl.addEventListener('pointermove', (ev) => {
      if (!this.hudRoot.visible) return;
      const hitBtn = this._raycastFromPointer(ev, domEl);
      this._setHoveredButton(hitBtn);
      domEl.style.cursor = hitBtn ? 'pointer' : '';
    });

    domEl.addEventListener('pointerdown', (ev) => {
      if (!this.hudRoot.visible) return;
      const hitBtn = this._raycastFromPointer(ev, domEl);
      if (hitBtn) {
        ev.stopPropagation();
        hitBtn.trigger();
      } else if (this.inputFocused && !this.keyboardOpen) {
        this.setInputFocused(false);
      }
    });
  }

  _isButtonVisible(b) {
    if (!b?.mesh || b.mesh.visible === false) return false;
    let p = b.mesh.parent;
    while (p) {
      if (p.visible === false) return false;
      p = p.parent;
    }
    return true;
  }

  _getVisibleButtonMeshes() {
    return this.buttons.filter((b) => this._isButtonVisible(b)).map((b) => b.mesh);
  }

  _raycastFromPointer(ev, domEl) {
    const cam = xb.core?.camera;
    if (!cam) return null;
    const rect = domEl.getBoundingClientRect();
    this._pointerNdc.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
    this._pointerNdc.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
    this._raycaster.setFromCamera(this._pointerNdc, cam);
    const hits = this._raycaster.intersectObjects(this._getVisibleButtonMeshes(), false);
    return hits.length ? hits[0].object.userData.glimmerButton : null;
  }

  _raycastFromController(controller) {
    if (!controller) return null;
    controller.updateMatrixWorld();
    this._tempMatrix.identity().extractRotation(controller.matrixWorld);
    this._rayOrigin.setFromMatrixPosition(controller.matrixWorld);
    this._rayDir.set(0, 0, -1).applyMatrix4(this._tempMatrix).normalize();
    this._raycaster.set(this._rayOrigin, this._rayDir);
    const hits = this._raycaster.intersectObjects(this._getVisibleButtonMeshes(), false);
    return hits.length ? hits[0].object.userData.glimmerButton : null;
  }

  _announceMenu(spoken, caption = spoken, interrupt = true) {
    if (!spoken) return;
    this.onMenuAnnouncement({ spoken, caption, interrupt });
  }

  _describeButtonForSpeech(btn) {
    if (!btn) return '';
    const map = {
      status_pill: this.menuExpanded ? 'Close Menu' : 'Open Menu',
      hud_train_pill: this.showTrainerPanel
        ? 'Close Local Model Trainer'
        : 'Open Local Model Trainer',
      enter_xr: 'Enter Immersive XR Mode',
      pause: this.statusState === 'paused' ? 'Resume Guardian' : 'Pause Guardian',
      quiet: this.profile?.quietShield
        ? 'Quiet Shield On. Select to turn off'
        : 'Quiet Shield Off. Select to turn on',
      tab_prompts: 'Prompts submenu',
      tab_rear: 'Rear Camera submenu',
      tab_train: 'Local Model Trainer',
      setup: 'Open Setup dialog',
      ask_input: this.draftText
        ? `Question input: ${this.draftText}`
        : 'Type a question or phrase to speak',
      ask_send: 'Ask Aurallision',
      speak_aloud: 'Speak Aloud or open Quick Phrases',
      alerts: 'Recent Alerts history',
      quick_safety: 'Quick Safety Check',
      quick_noise: 'What was that noise?',
      quick_stove: 'Check Stove and appliances',
      quick_orient: 'Orient Me calmly',
      phrases_toggle: 'Speak Aloud Quick Phrases',
      vdo_vis_toggle: this.vdoViewportPrefs?.hidden
        ? 'Rear Camera Hidden. Select to show'
        : 'Rear Camera Visible. Select to hide',
      vdo_pos_cycle: `Cycle Rear Camera Position, currently ${
        VDO_POSITION_LABELS[this.vdoViewportPrefs?.position] || 'Top Right'
      }`,
      vdo_size_down: 'Shrink Rear Camera',
      vdo_size_up: 'Enlarge Rear Camera',
      train_name_input: this.trainDraftLabel
        ? `Name: ${this.trainDraftLabel}. Select to edit`
        : 'Open keyboard to enter person or cue name',
      trainer_card_name: this.trainDraftLabel
        ? `Name: ${this.trainDraftLabel}. Select to edit`
        : 'Open keyboard to enter person or cue name',
      trainer_dictate_name: this.dictatingTrainName
        ? 'Listening for name. Select to cancel'
        : 'Speak Name by voice',
      train_face_btn: 'Train Face, 5 seconds Front Camera',
      trainer_card_face: 'Train Face, 5 seconds Front Camera',
      train_audio_btn: 'Train Sound, 3.5 seconds Microphone',
      trainer_card_audio: 'Train Sound, 3.5 seconds Microphone',
      train_video_btn: 'Train Front Camera Video, 3.5 seconds',
      trainer_card_video: 'Train Front Camera Video, 3.5 seconds',
      train_manage_btn: 'Manage trained faces, cues, and weights',
      trainer_manage_models: 'Manage trained faces, cues, and weights',
      trainer_whos_here: "Who's Here? Scan Front Camera faces",
      trainer_remove_last: 'Remove last trained model',
      trainer_close: 'Close Local Trainer',
      mgr_back: 'Back to Local Trainer',
      mgr_close: 'Close Models Manager',
      mgr_prev_page: 'Previous page of trained models',
      mgr_next_page: 'Next page of trained models',
      mgr_clear_faces:
        this._armedClearScope === 'faces'
          ? 'Confirm clearing all enrolled faces'
          : 'Clear all enrolled face weights',
      mgr_clear_cues:
        this._armedClearScope === 'cues'
          ? 'Confirm clearing all custom cues'
          : 'Clear all custom sound and video cue weights',
      mgr_clear_all:
        this._armedClearScope === 'all'
          ? 'Confirm clearing all trained weights'
          : 'Clear all trained face and cue weights',
      kb_display: this.trainDraftLabel
        ? `Typed name: ${this.trainDraftLabel}`
        : 'Name field empty',
      kb_speak: 'Speak Name by voice',
      kb_cancel: 'Cancel Name Prompt',
      kb_backspace: 'Backspace',
      kb_space: 'Space',
      kb_clear: 'Clear Name',
      kb_confirm: btn.label ? btn.label.replace(/^✓\s*/, '') : 'Confirm Name',
      dismiss: this.trainingHudState?.active ? 'Cancel Training' : 'Dismiss Alert',
    };
    if (map[btn.id]) return map[btn.id];
    if (btn.id?.startsWith('mgr_item_edit_')) {
      const idx = Number(btn.id.replace('mgr_item_edit_', ''));
      const item = this.managerRowSlots?.[idx]?.item;
      return item
        ? `${item.kind === 'face' ? 'Face' : 'Cue'} ${item.label}. Select to rename`
        : 'Trained item';
    }
    if (btn.id?.startsWith('mgr_item_retrain_')) {
      const idx = Number(btn.id.replace('mgr_item_retrain_', ''));
      const item = this.managerRowSlots?.[idx]?.item;
      return item ? `Retrain ${item.label}` : 'Retrain model';
    }
    if (btn.id?.startsWith('mgr_item_clear_')) {
      const idx = Number(btn.id.replace('mgr_item_clear_', ''));
      const item = this.managerRowSlots?.[idx]?.item;
      return item ? `Delete ${item.label} weights` : 'Delete model';
    }
    if (btn.id?.startsWith('kb_chip_')) return `Preset name: ${btn.label}`;
    if (btn.isKeyboardCharKey) return `Letter ${btn.label}`;
    return String(btn.label || btn.placeholder || btn.id).replace(/[▴▾⟳✓🎙●◐⚠◌○]/g, '').trim();
  }

  _setHoveredButton(btn) {
    if (this.hoveredButton === btn) return;
    if (this.hoveredButton) this.hoveredButton.setHovered(false);
    this.hoveredButton = btn;
    if (this._hoverAnnounceTimer) {
      clearTimeout(this._hoverAnnounceTimer);
      this._hoverAnnounceTimer = null;
    }
    if (btn) {
      btn.setHovered(true);
      // Read hovered menu/trainer controls aloud after brief dwell (skip individual A-Z keys on hover)
      if (!btn.isKeyboardCharKey && this.hudRoot.visible) {
        this._hoverAnnounceTimer = setTimeout(() => {
          if (this.hoveredButton === btn && this.hudRoot.visible) {
            const desc = this._describeButtonForSpeech(btn);
            if (desc) {
              this._announceMenu(desc, `Option: ${desc}`, true);
            }
          }
        }, 250);
      }
    }
  }

  onSelectStart(event) {
    if (!this.hudRoot.visible) return;
    // 2D mouse/touch is already handled directly via attachPointerEvents()
    if (event?.source?.type === 'mouse') return;

    const now = performance.now();
    if (now - this._lastXrTriggerAt < 140) return;

    const controller = event?.source?.controller || event?.target;
    const directHit = event?.hitObject?.userData?.glimmerButton;
    const hitBtn =
      (this._isButtonVisible(directHit) ? directHit : null) ||
      this._raycastFromController(controller);

    if (hitBtn) {
      this._lastXrTriggerAt = now;
      hitBtn.trigger();
      return;
    }
    if (this.currentAlert) {
      this._lastXrTriggerAt = now;
      this.dismissAlert();
      this.onQuickDismiss();
    }
  }

  // ---------- Expandable Menu & State Controls ----------

  setMenuTab(tab = 'ask') {
    const prevTab = this.activeMenuTab;
    this.activeMenuTab = tab;
    if (this.rowAskGroup) this.rowAskGroup.visible = tab === 'ask';
    if (this.rowPromptsGroup) this.rowPromptsGroup.visible = tab === 'prompts';
    if (this.rowRearGroup) this.rowRearGroup.visible = tab === 'rear';
    if (this.rowTrainGroup) this.rowTrainGroup.visible = tab === 'train';

    const promptsBtn = this.buttonMap.get('tab_prompts');
    if (promptsBtn) promptsBtn.setActive(tab === 'prompts');
    const rearBtn = this.buttonMap.get('tab_rear');
    if (rearBtn) rearBtn.setActive(tab === 'rear');
    const trainBtn = this.buttonMap.get('tab_train');
    if (trainBtn) trainBtn.setActive(tab === 'train');

    if (tab !== 'prompts') {
      this.togglePhrasesPanel(false);
    }
    if (
      (tab !== 'ask' && this.focusedInputTarget === 'ask') ||
      (tab !== 'train' &&
        !this.showTrainerPanel &&
        !this.keyboardOpen &&
        this.focusedInputTarget === 'train')
    ) {
      this.setInputFocused(false);
    }
    this._syncVoiceFocusAfterLayoutChange();

    if (this.menuExpanded && prevTab !== tab && !this._suppressNextTabAnnounce && this.hudRoot.visible) {
      if (tab === 'prompts') {
        this._announceMenu(
          'Prompts submenu. Options: Safety, Noise, Stove, Orient, Phrases.',
          'Prompts: Safety • Noise? • Stove • Orient • Phrases'
        );
      } else if (tab === 'rear') {
        this._announceMenu(
          'Rear Camera submenu. Options: Rear On or Off, Position, Size Down, Size Up.',
          'Rear Cam: On/Off • Position • Size − • Size +'
        );
      } else if (tab === 'train') {
        this._announceMenu(
          'Local Trainer submenu. Options: Enter Name, Train Face 5 seconds, Train Sound, Train Front Video.',
          'Train: Name • +Face (5s) • +Sound • +Front Vid'
        );
      } else if (tab === 'ask') {
        this._announceMenu(
          'Ask and Speak bar. Options: Ask input, Ask, Speak, Recent Alerts.',
          'Ask / Speak Bar'
        );
      }
    }
  }

  setTrainerPanelOpen(open) {
    const next = Boolean(open);
    const wasOpen = this.showTrainerPanel;
    this.showTrainerPanel = next;
    if (!next) {
      if (this.keyboardOpen) this.closeNamePrompt({ silent: true });
      if (this.managerOpen) this.setManagerPanelOpen(false);
    }
    if (this.trainerGroup) {
      this.trainerGroup.visible = Boolean(
        this.showTrainerPanel && !this.keyboardOpen && !this.managerOpen
      );
    }
    if (this.hudTrainButton) {
      this.hudTrainButton.setActive(this.showTrainerPanel);
      this.hudTrainButton.setLabel(this.showTrainerPanel ? '✓ Train' : '+ Train');
    }
    if (!this.showTrainerPanel) {
      this.setDictatingTrainName(false);
      if (!this.menuExpanded || this.activeMenuTab !== 'train') {
        if (this.focusedInputTarget === 'train' && !this.keyboardOpen) {
          this.setInputFocused(false);
        }
      }
    }
    this._renderTrainerBackdrop();
    this._syncVoiceFocusAfterLayoutChange();

    if (this.showTrainerPanel && !wasOpen && this.hudRoot.visible) {
      this._announceMenu(
        'Local Trainer open. Options: Enter Name, Speak Name, Train Face 5 seconds, Train Sound, Train Front Video, Who is Here, Remove Last.',
        'Trainer: Name • Speak Name • +Face • +Sound • +Front Vid • Who\'s Here?'
      );
    }
  }

  toggleTrainerPanel(forceState = null) {
    const next =
      forceState !== null ? Boolean(forceState) : !this.showTrainerPanel;
    this.setTrainerPanelOpen(next);
  }

  setDictatingTrainName(active) {
    this.dictatingTrainName = Boolean(active);
    if (this.trainerDictateButton) {
      this.trainerDictateButton.setActive(this.dictatingTrainName);
      this.trainerDictateButton.setLabel(
        this.dictatingTrainName ? '🎙 Say Name...' : '🎙 Speak Name'
      );
    }
    if (this.kbSpeakButton) {
      this.kbSpeakButton.setActive(this.dictatingTrainName);
      this.kbSpeakButton.setLabel(
        this.dictatingTrainName ? '🎙 Say Name...' : '🎙 Speak'
      );
    }
  }

  setEnrolledModelsSummary({ faces = [], cues = [] } = {}) {
    this.enrolledModelsSummary = {
      faces: Array.isArray(faces) ? faces : [],
      cues: Array.isArray(cues) ? cues : [],
    };
    const total =
      this.enrolledModelsSummary.faces.length +
      this.enrolledModelsSummary.cues.length;
    if (this.trainerManageButton) {
      this.trainerManageButton.setLabel(
        total > 0 ? `Manage (${total})` : 'Manage Models'
      );
    }
    if (this.submenuManageButton) {
      this.submenuManageButton.setLabel(
        total > 0 ? `Manage (${total})` : 'Manage'
      );
    }
    this._renderTrainerBackdrop();
    this._syncModelManagerRows();
  }

  setMenuExpanded(expanded) {
    const next = Boolean(expanded);
    const wasExpanded = this.menuExpanded;
    this.menuExpanded = next;
    this.menuGroup.visible = this.menuExpanded;

    if (!this.menuExpanded) {
      if (!this.keyboardOpen) {
        this.setInputFocused(false);
      }
      this.togglePhrasesPanel(false);
      this.showHistoryPanel = false;
      this.historyMesh.visible = false;
      const alertsBtn = this.buttonMap.get('alerts');
      if (alertsBtn) alertsBtn.setActive(false);
      this._suppressNextTabAnnounce = true;
      this.setMenuTab('ask');
      this._suppressNextTabAnnounce = false;
      if (!this.showTrainerPanel && !this.keyboardOpen) {
        this._setVoiceFocusedButton(null);
      }
    } else {
      if (this.voiceNavEnabled) {
        this._syncVoiceFocusAfterLayoutChange();
      }
      if (!wasExpanded && this.hudRoot.visible) {
        this._announceMenu(
          'Menu open. Options: Pause, Quiet, Prompts, Rear Cam, Train, Setup, or Ask and Speak.',
          'Menu: Pause • Quiet • Prompts • Rear Cam • Train • Setup'
        );
      }
    }

    this._updateStatusPillLabel();
    this._syncVdoPanelPlacement();
    // Shift live captions cleanly above the compact menu when expanded, or right above the status pill when collapsed
    this.capMesh.position.y = this.menuExpanded ? -0.10 : -0.235;
  }

  toggleMenu() {
    this.setMenuExpanded(!this.menuExpanded);
  }

  toggleHistoryPanel(forceState = null) {
    this.showHistoryPanel =
      forceState !== null ? Boolean(forceState) : !this.showHistoryPanel;
    if (this.showHistoryPanel) this.togglePhrasesPanel(false);
    this.historyMesh.visible = this.showHistoryPanel;
    const alertsBtn = this.buttonMap.get('alerts');
    if (alertsBtn) alertsBtn.setActive(this.showHistoryPanel);
    if (this.showHistoryPanel) this._renderHistoryPanel();
  }

  togglePhrasesPanel(forceState = null) {
    const wasOpen = this.showPhrasesPanel;
    this.showPhrasesPanel =
      forceState !== null ? Boolean(forceState) : !this.showPhrasesPanel;
    if (this.showPhrasesPanel) this.toggleHistoryPanel(false);
    this.phrasesGroup.visible = this.showPhrasesPanel;
    const btn = this.buttonMap.get('phrases_toggle');
    if (btn) btn.setActive(this.showPhrasesPanel);
    if (this.showPhrasesPanel && !wasOpen && this.hudRoot.visible) {
      this._announceMenu(
        'Speak Aloud Phrases. Options: Excuse me, Please repeat, I am Deaf or hard of hearing, One moment.',
        'Phrases: Excuse me • Please repeat • I am Deaf/HoH • One moment'
      );
    }
  }

  setDraftText(text) {
    this.draftText = String(text || '');
    const focusedAsk = this.inputFocused && this.focusedInputTarget === 'ask';
    const display = focusedAsk ? `${this.draftText}|` : this.draftText;
    this.textInputButton.setLabel(display);
  }

  setTrainDraftLabel(text) {
    this.trainDraftLabel = String(text || '');
    const focusedTrain =
      (this.inputFocused && this.focusedInputTarget === 'train') ||
      this.keyboardOpen;
    const display = focusedTrain ? `${this.trainDraftLabel}|` : this.trainDraftLabel;
    if (this.trainNameButton) {
      this.trainNameButton.setLabel(display);
    }
    if (this.trainerCardNameButton) {
      this.trainerCardNameButton.setLabel(display);
    }
    if (this.kbDisplayButton) {
      this.kbDisplayButton.setLabel(display);
    }
  }

  setInputFocused(focused, target = 'ask') {
    this.inputFocused = Boolean(focused);
    this.focusedInputTarget = this.inputFocused ? target : null;

    const focusedAsk = this.inputFocused && this.focusedInputTarget === 'ask';
    this.textInputButton.setActive(focusedAsk);
    this.textInputButton.setLabel(focusedAsk ? `${this.draftText}|` : this.draftText);

    const focusedTrain =
      (this.inputFocused && this.focusedInputTarget === 'train') ||
      this.keyboardOpen;
    const trainDisplay = focusedTrain ? `${this.trainDraftLabel}|` : this.trainDraftLabel;
    if (this.trainNameButton) {
      this.trainNameButton.setActive(focusedTrain);
      this.trainNameButton.setLabel(trainDisplay);
    }
    if (this.trainerCardNameButton) {
      this.trainerCardNameButton.setActive(focusedTrain);
      this.trainerCardNameButton.setLabel(trainDisplay);
    }
    if (this.kbDisplayButton) {
      this.kbDisplayButton.setActive(focusedTrain);
      this.kbDisplayButton.setLabel(trainDisplay);
    }
  }

  _renderMenuBackdrop() {
    if (!this.menuBgCanvas || !this.menuBgTexture) return;
    const ctx = this.menuBgCanvas.getContext('2d');
    const w = this.menuBgCanvas.width;
    const h = this.menuBgCanvas.height;
    ctx.clearRect(0, 0, w, h);
    const pad = 12;
    drawRoundRect(ctx, pad, pad, w - pad * 2, h - pad * 2, 34);
    ctx.fillStyle = GLIMMER.surfacePanel;
    ctx.fill();
    drawRoundRect(ctx, pad + 7, pad + 7, w - (pad + 7) * 2, h - (pad + 7) * 2, 28);
    ctx.lineWidth = 2;
    ctx.strokeStyle = GLIMMER.borderInner;
    ctx.stroke();
    drawRoundRect(ctx, pad, pad, w - pad * 2, h - pad * 2, 34);
    ctx.lineWidth = 4;
    ctx.strokeStyle = GLIMMER.borderDefault;
    ctx.stroke();
    this.menuBgTexture.needsUpdate = true;
  }

  _renderTrainerBackdrop() {
    if (!this.trainerBgCanvas || !this.trainerBgTexture) return;
    const ctx = this.trainerBgCanvas.getContext('2d');
    const w = this.trainerBgCanvas.width;
    const h = this.trainerBgCanvas.height;
    ctx.clearRect(0, 0, w, h);

    const pad = 12;
    drawRoundRect(ctx, pad, pad, w - pad * 2, h - pad * 2, 32);
    ctx.fillStyle = GLIMMER.surfacePanel;
    ctx.fill();

    drawRoundRect(ctx, pad + 7, pad + 7, w - (pad + 7) * 2, h - (pad + 7) * 2, 26);
    ctx.lineWidth = 2;
    ctx.strokeStyle = GLIMMER.borderInner;
    ctx.stroke();

    drawRoundRect(ctx, pad, pad, w - pad * 2, h - pad * 2, 32);
    ctx.lineWidth = 4;
    ctx.strokeStyle = GLIMMER.borderDefault;
    ctx.stroke();

    // Header title
    ctx.fillStyle = GLIMMER.text;
    ctx.font = '800 24px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText('LOCAL WEBAI TRAINER  •  FRONT CAM & MIC', pad + 26, 48);

    // Enrolled models readout strip above bottom actions
    const faces = (this.enrolledModelsSummary?.faces || []).map((f) => f.label);
    const cues = (this.enrolledModelsSummary?.cues || []).map((c) => c.label);
    let summaryLine = 'Enrolled: None yet — type or tap "Speak Name", then tap + Face / + Sound / + Front Vid';
    if (faces.length || cues.length) {
      const segs = [];
      if (faces.length) segs.push(`Faces (${faces.length}): ${faces.join(', ')}`);
      if (cues.length) segs.push(`Cues (${cues.length}): ${cues.join(', ')}`);
      summaryLine = segs.join('  •  ');
    }
    if (summaryLine.length > 76) {
      summaryLine = `${summaryLine.slice(0, 75)}…`;
    }

    ctx.fillStyle = GLIMMER.textSoft;
    ctx.font = '600 20px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(summaryLine, w / 2, 280);

    this.trainerBgTexture.needsUpdate = true;
  }

  _renderManagerBackdrop() {
    if (!this.managerBgCanvas || !this.managerBgTexture) return;
    const ctx = this.managerBgCanvas.getContext('2d');
    const w = this.managerBgCanvas.width;
    const h = this.managerBgCanvas.height;
    ctx.clearRect(0, 0, w, h);

    const pad = 12;
    drawRoundRect(ctx, pad, pad, w - pad * 2, h - pad * 2, 32);
    ctx.fillStyle = GLIMMER.surfacePanel;
    ctx.fill();

    drawRoundRect(ctx, pad + 7, pad + 7, w - (pad + 7) * 2, h - (pad + 7) * 2, 26);
    ctx.lineWidth = 2;
    ctx.strokeStyle = GLIMMER.borderInner;
    ctx.stroke();

    drawRoundRect(ctx, pad, pad, w - pad * 2, h - pad * 2, 32);
    ctx.lineWidth = 4;
    ctx.strokeStyle = GLIMMER.borderDefault;
    ctx.stroke();

    const faceCount = this.enrolledModelsSummary?.faces?.length || 0;
    const cueCount = this.enrolledModelsSummary?.cues?.length || 0;
    const total = faceCount + cueCount;

    ctx.fillStyle = GLIMMER.text;
    ctx.font = '800 24px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('TRAINED FACES & CUES  •  WEIGHTS', w / 2 + 6, 56);

    if (total === 0) {
      ctx.fillStyle = GLIMMER.textSoft;
      ctx.font = '600 23px system-ui, -apple-system, sans-serif';
      ctx.fillText(
        'No trained FaceID profiles or custom cues stored yet.',
        w / 2,
        h / 2 - 20
      );
      ctx.font = '500 20px system-ui, -apple-system, sans-serif';
      ctx.fillText(
        'Tap "← Trainer" to enroll a Front-Camera face or sound/video cue.',
        w / 2,
        h / 2 + 18
      );
    } else if (total > 4) {
      const totalPages = Math.ceil(total / 4);
      ctx.fillStyle = GLIMMER.textSoft;
      ctx.font = '600 18px system-ui, -apple-system, sans-serif';
      ctx.fillText(`Page ${this.managerPage + 1} of ${totalPages}`, w / 2, 408);
    }

    this.managerBgTexture.needsUpdate = true;
  }

  _renderKeyboardBackdrop() {
    if (!this.keyboardBgCanvas || !this.keyboardBgTexture) return;
    const ctx = this.keyboardBgCanvas.getContext('2d');
    const w = this.keyboardBgCanvas.width;
    const h = this.keyboardBgCanvas.height;
    ctx.clearRect(0, 0, w, h);

    const pad = 12;
    drawRoundRect(ctx, pad, pad, w - pad * 2, h - pad * 2, 32);
    ctx.fillStyle = GLIMMER.surfacePanel;
    ctx.fill();

    drawRoundRect(ctx, pad + 7, pad + 7, w - (pad + 7) * 2, h - (pad + 7) * 2, 26);
    ctx.lineWidth = 2;
    ctx.strokeStyle = GLIMMER.borderInner;
    ctx.stroke();

    drawRoundRect(ctx, pad, pad, w - pad * 2, h - pad * 2, 32);
    ctx.lineWidth = 4;
    ctx.strokeStyle = GLIMMER.borderFocus;
    ctx.stroke();

    const title = this.pendingRenameTarget
      ? `RENAME "${this.pendingRenameTarget.oldLabel.toUpperCase().slice(0, 22)}"`
      : this.pendingTrainKind === 'face'
        ? 'ENTER NAME FOR FACE TRAINING  •  FRONT CAM (5S)'
        : this.pendingTrainKind === 'audio'
          ? 'ENTER NAME FOR SOUND CUE  •  MICROPHONE (3.5S)'
          : this.pendingTrainKind === 'video'
            ? 'ENTER NAME FOR VIDEO CUE  •  FRONT CAM (3.5S)'
            : 'ENTER PERSON OR CUE NAME  •  KEYBOARD OR VOICE';

    ctx.fillStyle = GLIMMER.text;
    ctx.font = '800 24px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(title, w / 2, 50);

    this.keyboardBgTexture.needsUpdate = true;
  }

  _renderPhrasesBackdrop() {
    if (!this.phrasesBgCanvas || !this.phrasesBgTexture) return;
    const ctx = this.phrasesBgCanvas.getContext('2d');
    ctx.clearRect(0, 0, 512, 512);
    const pad = 12;
    drawRoundRect(ctx, pad, pad, 512 - pad * 2, 512 - pad * 2, 32);
    ctx.fillStyle = GLIMMER.surfacePanel;
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = GLIMMER.borderDefault;
    ctx.stroke();
    ctx.fillStyle = GLIMMER.text;
    ctx.font = '800 30px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText('SPEAK ALOUD', 256, 30);
    this.phrasesBgTexture.needsUpdate = true;
  }

  /**
   * Switches HUD rendering tokens between passthrough (`alpha-blend`) and
   * optical see-through display glasses (`additive` / XREAL Aura pure-black `#000000`).
   */
  setOpticsMode(opticsMode) {
    const next = opticsMode || 'desktop_2d';
    const nextTheme =
      next === 'display_glasses' ? GLIMMER_ADDITIVE : GLIMMER_PASSTHROUGH;
    if (this.opticsMode === next && GLIMMER === nextTheme) return;

    this.opticsMode = next;
    GLIMMER = nextTheme;
    this._renderMenuBackdrop();
    this._renderTrainerBackdrop();
    this._renderManagerBackdrop();
    this._renderKeyboardBackdrop();
    this._renderPhrasesBackdrop();
    for (const btn of this.buttons) {
      btn.render();
    }
    this._renderAlertBanner();
    this._renderCaptionRibbon();
    if (this.showHistoryPanel) {
      this._renderHistoryPanel();
    }
  }

  setEnterXRVisible(visible) {
    if (this.enterXrButton) {
      this.enterXrButton.mesh.visible = Boolean(visible);
    }
  }

  setProfile(profile) {
    this.profile = profile;
    const quietBtn = this.buttonMap.get('quiet');
    if (quietBtn) {
      const on = Boolean(profile?.quietShield);
      quietBtn.setActive(on);
      quietBtn.setLabel(on ? 'Quiet:ON' : 'Quiet');
    }
    this._updateStatusPillLabel();
    this._renderAlertBanner();
    this._renderCaptionRibbon();
  }

  setActiveVisible(visible) {
    this.hudRoot.visible = Boolean(visible);
    if (visible) {
      this.attachPointerEvents();
      this._updateStatusPillLabel();
      this._renderAlertBanner();
      this._renderCaptionRibbon();
    }
  }

  setStatus(status, detail = '', sensorSummary = '') {
    this.statusState = status;
    this.statusDetail = detail;
    if (sensorSummary) this.sensorSummary = sensorSummary;

    const pauseBtn = this.buttonMap.get('pause');
    if (pauseBtn) {
      const paused = status === 'paused';
      pauseBtn.setActive(paused);
      pauseBtn.setLabel(paused ? 'Resume' : 'Pause');
    }

    if (status === 'offline') {
      this.alertGroup.visible = true;
      this._renderAlertBanner();
    } else if (!this.currentAlert && !this.trainingHudState) {
      this.alertGroup.visible = false;
    }

    this._syncVdoPanelPlacement();
    this._updateStatusPillLabel();
  }

  // ---------- Hands-Free Voice Menu Cursor & Feedback ----------

  setVoiceNavEnabled(enabled) {
    const next = Boolean(enabled);
    if (this.voiceNavEnabled === next) return;
    this.voiceNavEnabled = next;
    if (!next) {
      this._setVoiceFocusedButton(null);
    } else if (this.menuExpanded) {
      this._syncVoiceFocusAfterLayoutChange();
    }
    this._updateStatusPillLabel();
  }

  showVoiceFeedback(commandLabel, holdMs = 2400) {
    this._voiceFeedbackText = String(commandLabel || '').trim();
    this._voiceFeedbackUntil = this._voiceFeedbackText
      ? performance.now() + holdMs
      : 0;
    this._updateStatusPillLabel();
  }

  _setVoiceFocusedButton(btn) {
    if (this.voiceFocusedButton === btn) return;
    if (this.voiceFocusedButton?.setVoiceFocused) {
      this.voiceFocusedButton.setVoiceFocused(false);
    }
    this.voiceFocusedButton = btn || null;
    if (this.voiceFocusedButton?.setVoiceFocused) {
      this.voiceFocusedButton.setVoiceFocused(true);
    }
  }

  _getVoiceNavigableButtons() {
    // Ordered logical traversal when navigating the 3D HUD using "Next" / "Previous" / "Select"
    const orderedIds = [];
    if (this.alertGroup?.visible) orderedIds.push('dismiss');
    if (this.keyboardOpen) {
      orderedIds.push(
        'kb_speak',
        'kb_confirm',
        'kb_chip_0',
        'kb_chip_1',
        'kb_chip_2',
        'kb_chip_3',
        'kb_chip_4',
        'kb_backspace',
        'kb_clear',
        'kb_cancel'
      );
      return orderedIds
        .map((id) => this.buttonMap.get(id))
        .filter((b) => b && this._isButtonVisible(b));
    }
    if (this.managerOpen) {
      orderedIds.push('mgr_back');
      for (let s = 0; s < 4; s++) {
        orderedIds.push(
          `mgr_item_edit_${s}`,
          `mgr_item_retrain_${s}`,
          `mgr_item_clear_${s}`
        );
      }
      orderedIds.push(
        'mgr_prev_page',
        'mgr_next_page',
        'mgr_clear_faces',
        'mgr_clear_cues',
        'mgr_clear_all',
        'mgr_close'
      );
      return orderedIds
        .map((id) => this.buttonMap.get(id))
        .filter((b) => b && this._isButtonVisible(b));
    }
    if (this.showTrainerPanel) {
      orderedIds.push(
        'trainer_card_name',
        'trainer_dictate_name',
        'trainer_card_face',
        'trainer_card_audio',
        'trainer_card_video',
        'trainer_whos_here',
        'trainer_manage_models',
        'trainer_close'
      );
    }
    if (this.showPhrasesPanel) {
      orderedIds.push('phr_excuse', 'phr_repeat', 'phr_deaf', 'phr_moment');
    }
    if (this.menuExpanded) {
      orderedIds.push('pause', 'quiet', 'tab_prompts', 'tab_rear', 'tab_train', 'setup');
      if (this.activeMenuTab === 'ask') {
        orderedIds.push('ask_input', 'ask_send', 'speak_aloud', 'alerts');
      } else if (this.activeMenuTab === 'prompts') {
        orderedIds.push(
          'quick_safety',
          'quick_noise',
          'quick_stove',
          'quick_orient',
          'phrases_toggle'
        );
      } else if (this.activeMenuTab === 'rear') {
        orderedIds.push(
          'vdo_vis_toggle',
          'vdo_pos_cycle',
          'vdo_size_down',
          'vdo_size_up'
        );
      } else if (this.activeMenuTab === 'train') {
        orderedIds.push(
          'train_name_input',
          'train_face_btn',
          'train_audio_btn',
          'train_video_btn',
          'train_manage_btn'
        );
      }
    } else {
      orderedIds.push('status_pill', 'hud_train_pill');
      if (this.enterXrButton?.mesh?.visible) orderedIds.push('enter_xr');
    }
    if (this.vdoPanelGroup?.visible) {
      orderedIds.push('vdo_monitor');
    }

    return orderedIds
      .map((id) => this.buttonMap.get(id))
      .filter((b) => b && this._isButtonVisible(b));
  }

  _syncVoiceFocusAfterLayoutChange() {
    if (!this.voiceNavEnabled) return;
    const navBtns = this._getVoiceNavigableButtons();
    if (!navBtns.length) {
      this._setVoiceFocusedButton(null);
      return;
    }
    if (!this.voiceFocusedButton || !navBtns.includes(this.voiceFocusedButton)) {
      this._setVoiceFocusedButton(navBtns[0]);
    }
  }

  moveVoiceFocus(delta = 1) {
    if (
      !this.keyboardOpen &&
      !this.managerOpen &&
      !this.menuExpanded &&
      !this.showTrainerPanel &&
      !this.showPhrasesPanel &&
      !this.alertGroup?.visible
    ) {
      this.setMenuExpanded(true);
    }
    const navBtns = this._getVoiceNavigableButtons();
    if (!navBtns.length) return null;

    const curIdx = navBtns.indexOf(this.voiceFocusedButton);
    let nextIdx = 0;
    if (curIdx >= 0) {
      nextIdx = (curIdx + delta + navBtns.length) % navBtns.length;
    } else {
      nextIdx = delta >= 0 ? 0 : navBtns.length - 1;
    }
    const target = navBtns[nextIdx];
    this._setVoiceFocusedButton(target);
    const label = target.label || target.placeholder || target.id;
    const spokenDesc = this._describeButtonForSpeech(target);
    this.showVoiceFeedback(`Focus: ${label}`);
    if (spokenDesc) {
      this._announceMenu(`Focused: ${spokenDesc}`, `Focus: ${spokenDesc}`, true);
    }
    return label;
  }

  activateVoiceFocusedButton() {
    if (this.voiceFocusedButton && this._isButtonVisible(this.voiceFocusedButton)) {
      const target = this.voiceFocusedButton;
      const label = target.label || target.placeholder || target.id;
      target.trigger();
      this.showVoiceFeedback(`Selected: ${label}`);
      return label;
    }
    if (!this.menuExpanded) {
      this.setMenuExpanded(true);
      this.showVoiceFeedback('Menu Opened');
      return 'Menu Opened';
    }
    const navBtns = this._getVoiceNavigableButtons();
    if (navBtns.length) {
      this._setVoiceFocusedButton(navBtns[0]);
      const label = navBtns[0].label || navBtns[0].id;
      navBtns[0].trigger();
      this.showVoiceFeedback(`Selected: ${label}`);
      return label;
    }
    return null;
  }

  triggerButtonById(id) {
    const btn = this.buttonMap.get(id);
    if (!btn) return false;
    btn.trigger();
    return true;
  }

  _updateStatusPillLabel() {
    if (this._voiceFeedbackText && performance.now() < this._voiceFeedbackUntil) {
      const chevron = this.menuExpanded ? '▾' : '▴';
      this.statusButton.setLabel(`🎙 ${this._voiceFeedbackText.slice(0, 26)}  ${chevron}`);
      this.statusButton.setActive(true);
      return;
    }

    const stateLabel =
      this.statusState === 'active'
        ? '● ACTIVE'
        : this.statusState === 'paused'
          ? '◐ PAUSED'
          : this.statusState === 'offline'
            ? '⚠ OFFLINE'
            : this.statusState === 'connecting'
              ? '◌ CONNECTING'
              : '○ STANDBY';

    const compactSensors = String(this.sensorSummary || '')
      .replace(/\s*\+\s*/g, '+')
      .replace(/\s+\d+fps/i, '')
      .replace('Rear VDO', 'VDO')
      .trim();

    const voiceIcon = this.voiceNavEnabled ? '🎙 ' : '';
    const chevron = this.menuExpanded ? '▾' : '▴';
    const label = compactSensors
      ? `${voiceIcon}${stateLabel} • ${compactSensors} • Menu ${chevron}`
      : `${voiceIcon}${stateLabel} • Menu ${chevron}`;
    this.statusButton.setLabel(label);
    this.statusButton.setActive(this.statusState === 'offline' || this.menuExpanded);
  }

  showAlert(alert) {
    this.currentAlert = alert;
    const holdMs = alert.tier >= 3 ? 6500 : 5000;
    this.alertExpiresAt = performance.now() + holdMs;
    this.alertGroup.visible = true;
    this._syncVdoPanelPlacement();

    this.alertHistory.unshift(alert);
    if (this.alertHistory.length > 12) this.alertHistory.pop();
    if (this.showHistoryPanel) this._renderHistoryPanel();

    this._renderAlertBanner();
  }

  /**
   * Renders live 3D XR HUD training progress (with live aligned front-camera face thumbnail &
   * white Jetpack Glimmer progress bar) inside the transient upper HUD banner.
   */
  setTrainingHudState(state) {
    this.trainingHudState = state
      ? {
          ...state,
          expiresAt: state.active
            ? 0
            : performance.now() + Number(state.holdMs || 4200),
        }
      : null;

    if (this.dismissButton) {
      this.dismissButton.setLabel(this.trainingHudState?.active ? 'Cancel' : 'Dismiss');
    }

    const shouldShow = Boolean(
      this.trainingHudState || this.currentAlert || this.statusState === 'offline'
    );
    if (this.alertGroup) {
      this.alertGroup.visible = shouldShow;
    }
    this._syncVdoPanelPlacement();
    this._renderAlertBanner();
  }

  dismissAlert() {
    this.currentAlert = null;
    this.alertExpiresAt = 0;
    this.alertGroup.visible = Boolean(
      this.trainingHudState || this.statusState === 'offline'
    );
    this._syncVdoPanelPlacement();
    this._clearEdgeGlows();
    this._renderAlertBanner();
  }

  setCaption(text) {
    this.currentCaption = String(text || '').trim();
    this.capMesh.visible = Boolean(
      this.currentCaption && this.profile?.outputs?.liveCaptions
    );
    if (this.capMesh.visible) {
      this._renderCaptionRibbon();
    }
    this._syncVdoPanelPlacement();
  }

  _clearEdgeGlows() {
    for (const mesh of Object.values(this.edgeMeshes)) {
      mesh.material.opacity = 0;
    }
  }

  // ---------- Jetpack Glimmer Renderers ----------

  _renderAlertBanner() {
    const ctx = this.alertCtx;
    const w = this.alertCanvas.width;
    const h = this.alertCanvas.height;
    ctx.clearRect(0, 0, w, h);

    const isOffline = this.statusState === 'offline';
    const hasTraining = Boolean(this.trainingHudState);
    const hasAlert = Boolean(this.currentAlert);
    if (!isOffline && !hasTraining && !hasAlert) {
      this.alertTexture.needsUpdate = true;
      return;
    }

    const isCritical = isOffline || (!hasTraining && hasAlert && this.currentAlert.tier >= 3);
    const pad = 12;
    const bw = w - pad * 2;
    const bh = h - pad * 2;

    drawRoundRect(ctx, pad, pad, bw, bh, 28);
    ctx.fillStyle = isCritical ? GLIMMER.surfaceAlertCritical : GLIMMER.surfaceAlert;
    ctx.fill();

    if (isCritical || this.trainingHudState?.active) {
      drawRoundRect(ctx, pad + 10, pad + 10, bw - 20, bh - 20, 20);
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
      ctx.stroke();
    }

    drawRoundRect(ctx, pad, pad, bw, bh, 28);
    ctx.lineWidth = isCritical || this.trainingHudState?.active ? 7 : 4;
    ctx.strokeStyle = GLIMMER.borderFocus;
    ctx.stroke();

    ctx.fillStyle = GLIMMER.text;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';

    if (hasTraining) {
      const tr = this.trainingHudState;
      let textX = pad + 34;

      // Draw live aligned Front-Camera Face lock-on thumbnail directly inside the 3D XR HUD banner
      if (tr.previewSource && typeof ctx.drawImage === 'function') {
        const thumbSize = 114;
        const tx = pad + 26;
        const ty = Math.round((h - thumbSize) / 2);
        if (typeof ctx.save === 'function') ctx.save();
        drawRoundRect(ctx, tx, ty, thumbSize, thumbSize, 18);
        if (typeof ctx.clip === 'function') ctx.clip();
        try {
          ctx.drawImage(tr.previewSource, tx, ty, thumbSize, thumbSize);
        } catch {}
        if (typeof ctx.restore === 'function') ctx.restore();
        drawRoundRect(ctx, tx, ty, thumbSize, thumbSize, 18);
        ctx.lineWidth = 3;
        ctx.strokeStyle = GLIMMER.borderFocus;
        ctx.stroke();
        textX = tx + thumbSize + 22;
      }

      const badge = tr.active
        ? tr.kind === 'face'
          ? '● LOCAL FACE TRAINING (FRONT CAM • 5S)'
          : tr.kind === 'video'
            ? '● LOCAL VIDEO TRAINING (FRONT CAM • 3.5S)'
            : '● LOCAL SOUND TRAINING (MIC • 3.5S)'
        : tr.isError
          ? '⚠ LOCAL TRAINING NOTICE'
          : '✓ LOCAL WEBAI MODEL SAVED TO FIRESTORE';

      ctx.font = '800 22px system-ui, sans-serif';
      ctx.fillStyle = GLIMMER.textSoft;
      ctx.fillText(badge, textX, pad + 40);

      ctx.font = '800 34px system-ui, sans-serif';
      ctx.fillStyle = GLIMMER.text;
      ctx.fillText(String(tr.headline || '').slice(0, 34), textX, pad + 88);

      if (tr.detail) {
        ctx.font = '500 22px system-ui, sans-serif';
        ctx.fillStyle = GLIMMER.textSoft;
        ctx.fillText(String(tr.detail).slice(0, 52), textX, pad + 128);
      }

      if (tr.active) {
        const barX = textX;
        const barY = h - pad - 20;
        const barW = Math.max(160, w - pad - 220 - barX);
        const ratio = Math.min(1, Math.max(0.04, Number(tr.progressRatio || 0.06)));
        drawRoundRect(ctx, barX, barY, barW, 8, 4);
        ctx.fillStyle = 'rgba(255, 255, 255, 0.24)';
        ctx.fill();
        drawRoundRect(ctx, barX, barY, Math.round(barW * ratio), 8, 4);
        ctx.fillStyle = '#ffffff';
        ctx.fill();
      }
    } else if (isOffline) {
      ctx.font = '800 24px system-ui, sans-serif';
      ctx.fillStyle = GLIMMER.textSoft;
      ctx.fillText('SAFETY FAIL-SAFE', pad + 34, pad + 42);

      ctx.font = '800 38px system-ui, sans-serif';
      ctx.fillStyle = GLIMMER.text;
      ctx.fillText('GUARDIAN OFFLINE — NOT MONITORING', pad + 34, pad + 96);

      ctx.font = '500 23px system-ui, sans-serif';
      ctx.fillStyle = GLIMMER.textSoft;
      ctx.fillText('Reconnecting automatically...', pad + 34, pad + 138);
    } else {
      const a = this.currentAlert;
      const dirLabel = DIRECTION_ARROW[a.direction] || '';
      const tierBadge = a.tier >= 3 ? 'CRITICAL' : a.tier === 2 ? 'HEADS-UP' : 'INFO';
      const latency = a.latencyMs ? `  •  ${a.latencyMs}ms` : '';

      ctx.font = '800 24px system-ui, sans-serif';
      ctx.fillStyle = GLIMMER.textSoft;
      ctx.fillText(`${tierBadge}  ${dirLabel}${latency}`.trim(), pad + 34, pad + 42);

      ctx.font = '800 38px system-ui, sans-serif';
      ctx.fillStyle = GLIMMER.text;
      ctx.fillText(a.headline.slice(0, 36), pad + 34, pad + 94);

      if (a.detail) {
        ctx.font = '500 23px system-ui, sans-serif';
        ctx.fillStyle = GLIMMER.textSoft;
        ctx.fillText(a.detail.slice(0, 58), pad + 34, pad + 138);
      }
    }

    this.alertTexture.needsUpdate = true;
  }

  _renderCaptionRibbon() {
    const ctx = this.capCtx;
    const w = this.capCanvas.width;
    const h = this.capCanvas.height;
    ctx.clearRect(0, 0, w, h);

    if (!this.currentCaption) {
      this.capTexture.needsUpdate = true;
      return;
    }

    const pad = 12;
    drawRoundRect(ctx, pad, pad, w - pad * 2, h - pad * 2, 24);
    ctx.fillStyle = GLIMMER.surface;
    ctx.fill();
    ctx.lineWidth = 3.5;
    ctx.strokeStyle = GLIMMER.borderDefault;
    ctx.stroke();

    ctx.fillStyle = GLIMMER.text;
    ctx.font =
      this.profile?.visualMode === 'large_text'
        ? '700 34px system-ui, sans-serif'
        : '600 29px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const text = this.currentCaption.slice(-115);
    const midpoint = text.length > 58 ? text.lastIndexOf(' ', 58) : -1;
    if (midpoint > 0) {
      ctx.fillText(text.slice(0, midpoint), w / 2, h / 2 - 20);
      ctx.fillText(text.slice(midpoint + 1), w / 2, h / 2 + 22);
    } else {
      ctx.fillText(text, w / 2, h / 2);
    }

    this.capTexture.needsUpdate = true;
  }

  _renderHistoryPanel() {
    const ctx = this.historyCtx;
    const w = this.historyCanvas.width;
    const h = this.historyCanvas.height;
    ctx.clearRect(0, 0, w, h);

    const pad = 14;
    drawRoundRect(ctx, pad, pad, w - pad * 2, h - pad * 2, 28);
    ctx.fillStyle = GLIMMER.surfaceAlert;
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = GLIMMER.borderDefault;
    ctx.stroke();

    ctx.fillStyle = GLIMMER.text;
    ctx.font = '800 30px system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText('RECENT ALERTS', pad + 32, pad + 26);

    ctx.strokeStyle = GLIMMER.borderInner;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(pad + 28, pad + 72);
    ctx.lineTo(w - pad - 28, pad + 72);
    ctx.stroke();

    if (!this.alertHistory.length) {
      ctx.fillStyle = GLIMMER.textSoft;
      ctx.font = '500 26px system-ui, sans-serif';
      ctx.fillText('No alerts recorded yet this session.', pad + 32, pad + 104);
    } else {
      let y = pad + 92;
      for (const item of this.alertHistory.slice(0, 5)) {
        const time = new Date(item.timestamp).toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
        });
        ctx.fillStyle = GLIMMER.text;
        ctx.font = '700 26px system-ui, sans-serif';
        ctx.fillText(`[T${item.tier}] ${item.headline.slice(0, 32)}`, pad + 32, y);
        ctx.fillStyle = GLIMMER.textSoft;
        ctx.font = '500 20px system-ui, sans-serif';
        ctx.fillText(
          `${time}${item.detail ? ` — ${item.detail.slice(0, 44)}` : ''}`,
          pad + 32,
          y + 32
        );
        y += 74;
      }
    }

    this.historyTexture.needsUpdate = true;
  }

  update() {
    const cam = xb.core?.camera;
    if (!cam || !this.hudRoot.visible) return;

    cam.getWorldPosition(this._targetPos);
    cam.getWorldQuaternion(this._targetQuat);
    this.hudRoot.position.lerp(this._targetPos, 0.22);
    this.hudRoot.quaternion.slerp(this._targetQuat, 0.18);

    // WebXR controller hover highlight
    const controllers = xb.core?.input?.controllers;
    if (Array.isArray(controllers) && controllers.length) {
      let hit = null;
      for (const ctrl of controllers) {
        hit = this._raycastFromController(ctrl);
        if (hit) break;
      }
      if (hit || xb.core?.renderer?.xr?.isPresenting) {
        this._setHoveredButton(hit);
      }
    }

    const now = performance.now();
    if (this._voiceFeedbackText && now >= this._voiceFeedbackUntil) {
      this._voiceFeedbackText = '';
      this._voiceFeedbackUntil = 0;
      this._updateStatusPillLabel();
    }

    // Paint live WebRTC VDO.Ninja frames directly onto the 3D Rear-View CanvasTexture (~24 FPS)
    if (this.vdoPanelGroup?.visible && now - this._lastVdoCanvasDrawAt >= 40) {
      const vidSrc = this._resolveVdoDrawable();
      if (vidSrc) {
        if (!this.vdoStreaming) this.vdoStreaming = true;
        this._lastVdoCanvasDrawAt = now;
        this._renderVdoFrame();
      }
    }

    if (
      this.trainingHudState &&
      !this.trainingHudState.active &&
      this.trainingHudState.expiresAt &&
      now > this.trainingHudState.expiresAt
    ) {
      this.setTrainingHudState(null);
    }

    if (this.currentAlert && now > this.alertExpiresAt) {
      this.dismissAlert();
      return;
    }

    this._clearEdgeGlows();
    if (this.currentAlert && this.currentAlert.tier >= 2) {
      const calm = Boolean(this.profile?.calmVisuals || this.reducedMotion);
      const baseOpacity = this.currentAlert.tier >= 3 ? 0.88 : 0.55;
      const opacity = calm
        ? baseOpacity
        : baseOpacity * (0.68 + 0.32 * Math.sin(now * 0.006));

      const dir = this.currentAlert.direction || 'front';
      const apply = (mesh) => {
        if (!mesh) return;
        mesh.material.color.setHex(0xffffff);
        mesh.material.opacity = opacity;
      };

      if (dir === 'left' || dir === 'right' || dir === 'front' || dir === 'behind') {
        apply(this.edgeMeshes[dir]);
      } else if (dir === 'around') {
        apply(this.edgeMeshes.left);
        apply(this.edgeMeshes.right);
        apply(this.edgeMeshes.behind);
      } else {
        apply(this.edgeMeshes.front);
      }
    }
  }
}
