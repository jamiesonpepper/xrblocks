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
    this.mesh.scale.setScalar(next ? 1.04 : 1.0);
    this.render();
  }

  trigger() {
    this.mesh.scale.setScalar(0.96);
    this.render();
    setTimeout(() => {
      this.mesh.scale.setScalar(this.hovered ? 1.04 : 1.0);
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

    drawRoundRect(ctx, pad, pad, bw, bh, radius);
    ctx.fillStyle = this.active
      ? GLIMMER.surfaceActive
      : this.hovered
        ? GLIMMER.surfaceHover
        : GLIMMER.surface;
    ctx.fill();

    drawRoundRect(ctx, pad + 6, pad + 6, bw - 12, bh - 12, Math.max(8, radius - 6));
    ctx.lineWidth = 2;
    ctx.strokeStyle = GLIMMER.borderInner;
    ctx.stroke();

    drawRoundRect(ctx, pad, pad, bw, bh, radius);
    ctx.lineWidth = this.hovered || this.active ? 7 : 4;
    ctx.strokeStyle =
      this.hovered || this.active ? GLIMMER.borderFocus : GLIMMER.borderDefault;
    ctx.stroke();

    const showingPlaceholder = !this.label && this.placeholder;
    const textToDraw = showingPlaceholder ? this.placeholder : this.label;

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
    onQuickDismiss,
    onTogglePause,
    onToggleQuiet,
    onOpenSetup,
    onQuickPrompt,
    onAskText,
    onSpeakAloud,
    onFocusTextInput,
    onEnterXR,
  } = {}) {
    super();
    this.vdoVideoEl = vdoVideoElement;
    this.onQuickDismiss = onQuickDismiss || (() => {});
    this.onTogglePause = onTogglePause || (() => {});
    this.onToggleQuiet = onToggleQuiet || (() => {});
    this.onOpenSetup = onOpenSetup || (() => {});
    this.onQuickPrompt = onQuickPrompt || (() => {});
    this.onAskText = onAskText || (() => {});
    this.onSpeakAloud = onSpeakAloud || (() => {});
    this.onFocusTextInput = onFocusTextInput || (() => {});
    this.onEnterXR = onEnterXR || (() => {});
    this.opticsMode = 'desktop_2d';

    this.hudRoot = new THREE.Group();
    this.add(this.hudRoot);

    this.profile = null;
    this.currentAlert = null;
    this.alertExpiresAt = 0;
    this.currentCaption = '';
    this.statusState = 'idle';
    this.statusDetail = 'Standby';
    this.sensorSummary = 'Mic + Cam';
    this.alertHistory = [];

    // Expandable 3D menu & drawer states (all collapsed by default!)
    this.menuExpanded = false;
    this.showHistoryPanel = false;
    this.showPhrasesPanel = false;
    this.draftText = '';
    this.inputFocused = false;

    this.reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;

    // Interactive 3D buttons registry
    this.buttons = [];
    this.buttonMap = new Map();
    this.hoveredButton = null;
    this._lastXrTriggerAt = 0;

    // VDO.Ninja 3D Rear-View Monitor state (visible when HoH options + VDO link are active)
    this.vdoMonitorEnabled = false;
    this.vdoStreaming = false;
    this.vdoStatusText = 'CONNECTING VDO.NINJA...';
    this.vdoZoomed = false;
    this.vdoHovered = false;
    this.vdoVideoTexture = null;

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
    this._buildPhrasesPanel();
    this._buildHistoryPanel();
    this._buildVdoMonitorPanel();
    this._buildAlertBanner();
    this._buildCaptionRibbon();
    this._buildEdgeGlows();

    this.hudRoot.visible = false;
  }

  /**
   * Offset bottom-center status pill + single compact `Menu ▴` button.
   * Positioned at y = -0.31m, z = -1.4m (~12.5° below center) so it sits comfortably
   * inside optical display glasses' ~40° vertical FOV (e.g. XREAL Aura) while keeping
   * eye-level central vision completely clear.
   */
  _buildBottomAnchorBar() {
    this.anchorGroup = new THREE.Group();
    this.anchorGroup.position.set(0, -0.31, -1.4);
    this.anchorGroup.rotation.x = -0.09;
    this.hudRoot.add(this.anchorGroup);

    // Offset bottom-center status indicator (clicking it also toggles the menu!)
    this.statusButton = this._registerButton({
      id: 'status_pill',
      label: '○ STANDBY',
      width: 0.56,
      height: 0.064,
      x: -0.095,
      y: 0,
      z: 0,
      canvasW: 920,
      canvasH: 120,
      fontSize: 32,
      parent: this.anchorGroup,
      onClick: () => this.toggleMenu(),
    });

    // Compact `Menu ▴` / `Close ▾` expandable toggle button right beside status pill
    this.menuToggleButton = this._registerButton({
      id: 'menu_toggle',
      label: 'Menu ▴',
      width: 0.175,
      height: 0.064,
      x: 0.29,
      y: 0,
      z: 0,
      canvasW: 360,
      canvasH: 120,
      fontSize: 36,
      parent: this.anchorGroup,
      onClick: () => this.toggleMenu(),
    });

    // Optional `Enter XR` quick-reentry pill centered just below status bar when outside XR
    this.enterXrButton = this._registerButton({
      id: 'enter_xr',
      label: 'Enter XR Mode',
      width: 0.28,
      height: 0.056,
      x: 0.06,
      y: 0.072,
      z: 0.004,
      canvasW: 480,
      canvasH: 120,
      fontSize: 34,
      parent: this.anchorGroup,
      onClick: () => this.onEnterXR(),
    });
    this.enterXrButton.mesh.visible = false;
  }

  /**
   * Expandable 3D Jetpack Glimmer Menu panel holding ALL controls + 3D Ask / Speak Aloud bar.
   * Hidden by default until the user expands `Menu ▴`.
   */
  _buildExpandableMenu() {
    this.menuGroup = new THREE.Group();
    this.menuGroup.position.set(0, -0.13, -1.38);
    this.menuGroup.rotation.x = -0.05;
    this.menuGroup.visible = false;
    this.hudRoot.add(this.menuGroup);

    // Semi-opaque Glimmer backdrop card with crisp white outline
    this.menuBgCanvas = document.createElement('canvas');
    this.menuBgCanvas.width = 1024;
    this.menuBgCanvas.height = 380;
    this.menuBgTexture = new THREE.CanvasTexture(this.menuBgCanvas);
    this.menuBgTexture.colorSpace = THREE.SRGBColorSpace;
    this._renderMenuBackdrop();

    const bgMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(0.95, 0.255),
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

    const btnW = 0.21;
    const gap = 0.016;
    const startX = -((4 - 1) * (btnW + gap)) / 2;

    // Row 1: Core Guardian Controls
    const primaryRow = [
      { id: 'pause', label: 'Pause', onClick: () => this.onTogglePause() },
      { id: 'quiet', label: 'Quiet Shield', onClick: () => this.onToggleQuiet() },
      { id: 'alerts', label: 'Alerts', onClick: () => this.toggleHistoryPanel() },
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
        width: btnW,
        height: 0.056,
        x: startX + idx * (btnW + gap),
        y: 0.072,
        z: 0.004,
        parent: this.menuGroup,
        onClick: cfg.onClick,
      });
    });

    // Row 2: Live Reassurance Triggers
    const quickRow = [
      {
        id: 'quick_safety',
        label: 'Safety Check',
        prompt:
          'Give me a quick, calm safety check of what is immediately around me right now.',
      },
      {
        id: 'quick_noise',
        label: 'That Noise?',
        prompt:
          'What was that sound I just heard? Is it anything dangerous or normal?',
      },
      {
        id: 'quick_stove',
        label: 'Stove / Items',
        prompt:
          'Check the stove, appliances, or items in front of me and reassure me calmly.',
      },
      {
        id: 'quick_orient',
        label: 'Orient Me',
        prompt:
          'I feel overwhelmed. Calmly summarize only the 2 or 3 most important facts around me.',
      },
    ];
    quickRow.forEach((cfg, idx) => {
      this._registerButton({
        id: cfg.id,
        label: cfg.label,
        width: btnW,
        height: 0.052,
        x: startX + idx * (btnW + gap),
        y: 0.004,
        z: 0.004,
        parent: this.menuGroup,
        onClick: () => {
          this.onQuickPrompt(cfg.prompt);
          this.setMenuExpanded(false);
        },
      });
    });

    // Row 3: 3D Ask / Speak Aloud Bar (moved completely out of 2D bottom-right DOM into XR!)
    this.textInputButton = this._registerButton({
      id: 'ask_input',
      label: '',
      placeholder: 'Type to Ask or Speak Aloud...',
      width: 0.48,
      height: 0.054,
      x: -0.205,
      y: -0.068,
      z: 0.004,
      canvasW: 920,
      canvasH: 120,
      fontSize: 34,
      align: 'left',
      parent: this.menuGroup,
      onClick: () => {
        this.setInputFocused(true);
        this.onFocusTextInput();
      },
    });

    this._registerButton({
      id: 'ask_send',
      label: 'Ask',
      width: 0.125,
      height: 0.054,
      x: 0.112,
      y: -0.068,
      z: 0.004,
      canvasW: 280,
      canvasH: 120,
      fontSize: 36,
      parent: this.menuGroup,
      onClick: () => {
        if (this.draftText.trim()) {
          this.onAskText(this.draftText.trim());
          this.setDraftText('');
          this.setMenuExpanded(false);
        } else {
          this.setInputFocused(true);
          this.onFocusTextInput();
        }
      },
    });

    this._registerButton({
      id: 'speak_aloud',
      label: 'Speak',
      width: 0.135,
      height: 0.054,
      x: 0.252,
      y: -0.068,
      z: 0.004,
      canvasW: 300,
      canvasH: 120,
      fontSize: 36,
      parent: this.menuGroup,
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
      id: 'phrases_toggle',
      label: 'Phrases',
      width: 0.145,
      height: 0.054,
      x: 0.402,
      y: -0.068,
      z: 0.004,
      canvasW: 320,
      canvasH: 120,
      fontSize: 34,
      parent: this.menuGroup,
      onClick: () => this.togglePhrasesPanel(),
    });
  }

  /**
   * 3D Quick-Speak Phrases Panel (for instant Deaf/HoH spoken replies without typing).
   */
  _buildPhrasesPanel() {
    this.phrasesGroup = new THREE.Group();
    this.phrasesGroup.position.set(-0.52, -0.04, -1.35);
    this.phrasesGroup.rotation.y = 0.22;
    this.phrasesGroup.visible = false;
    this.hudRoot.add(this.phrasesGroup);

    this.phrasesBgCanvas = document.createElement('canvas');
    this.phrasesBgCanvas.width = 512;
    this.phrasesBgCanvas.height = 512;
    this.phrasesBgTexture = new THREE.CanvasTexture(this.phrasesBgCanvas);
    this.phrasesBgTexture.colorSpace = THREE.SRGBColorSpace;
    this._renderPhrasesBackdrop();

    const bgMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(0.34, 0.34),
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
        width: 0.28,
        height: 0.052,
        x: 0,
        y: 0.088 - idx * 0.066,
        z: 0.005,
        canvasW: 520,
        canvasH: 120,
        fontSize: 34,
        parent: this.phrasesGroup,
        onClick: () => {
          this.onSpeakAloud(p.spoken);
          this.togglePhrasesPanel(false);
        },
      });
    });
  }

  /**
   * Toggleable 3D Recent Alerts panel offset to the lower-right (keeps center vision clear).
   */
  _buildHistoryPanel() {
    this.historyCanvas = document.createElement('canvas');
    this.historyCanvas.width = 768;
    this.historyCanvas.height = 512;
    this.historyCtx = this.historyCanvas.getContext('2d');
    this.historyTexture = new THREE.CanvasTexture(this.historyCanvas);
    this.historyTexture.colorSpace = THREE.SRGBColorSpace;

    const geo = new THREE.PlaneGeometry(0.46, 0.31);
    const mat = new THREE.MeshBasicMaterial({
      map: this.historyTexture,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });
    this.historyMesh = new THREE.Mesh(geo, mat);
    this.historyMesh.position.set(0.52, -0.04, -1.35);
    this.historyMesh.rotation.y = -0.22;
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

    const frameGeo = new THREE.PlaneGeometry(0.42, 0.262);
    const frameMat = new THREE.MeshBasicMaterial({
      map: this.vdoFrameTexture,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });
    this.vdoFrameMesh = new THREE.Mesh(frameGeo, frameMat);
    this.vdoFrameMesh.renderOrder = 1001;

    // Make the VDO panel interactive for hover highlight & click/pinch-to-zoom
    const vdoInteractiveTarget = {
      id: 'vdo_monitor',
      mesh: this.vdoFrameMesh,
      setHovered: (hovered) => {
        const next = Boolean(hovered);
        if (this.vdoHovered === next) return;
        this.vdoHovered = next;
        this._renderVdoFrame();
      },
      trigger: () => {
        this.toggleVdoZoom();
      },
      render: () => this._renderVdoFrame(),
    };
    this.vdoFrameMesh.userData.glimmerButton = vdoInteractiveTarget;
    this.buttons.push(vdoInteractiveTarget);
    this.vdoPanelGroup.add(this.vdoFrameMesh);

    if (this.vdoVideoEl) {
      this.vdoVideoTexture = new THREE.VideoTexture(this.vdoVideoEl);
      this.vdoVideoTexture.colorSpace = THREE.SRGBColorSpace;
      this.vdoVideoTexture.minFilter = THREE.LinearFilter;
      this.vdoVideoTexture.magFilter = THREE.LinearFilter;
      this.vdoVideoTexture.generateMipmaps = false;
      // Override Three.js's pre-srcObject requestVideoFrameCallback no-op so dynamic
      // WebRTC MediaStream attachments upload every decoded frame reliably in WebXR.
      const vid = this.vdoVideoEl;
      const tex = this.vdoVideoTexture;
      tex.update = function () {
        if (vid.readyState >= 2) {
          tex.needsUpdate = true;
        }
      };
    }

    const videoGeo = new THREE.PlaneGeometry(0.388, 0.204);
    const videoMat = new THREE.MeshBasicMaterial({
      map: this.vdoVideoTexture || null,
      color: 0xffffff,
      transparent: false,
      depthTest: false,
      depthWrite: false,
    });
    this.vdoVideoMesh = new THREE.Mesh(videoGeo, videoMat);
    this.vdoVideoMesh.position.set(0, -0.016, 0.003);
    this.vdoVideoMesh.renderOrder = 1002;
    this.vdoVideoMesh.visible = false;
    this.vdoVideoMesh.userData.glimmerButton = vdoInteractiveTarget;
    this.vdoPanelGroup.add(this.vdoVideoMesh);

    this._renderVdoFrame();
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

    drawRoundRect(ctx, pad, pad, bw, bh, 26);
    ctx.fillStyle = GLIMMER.surfaceAlert;
    ctx.fill();

    drawRoundRect(ctx, pad + 6, pad + 6, bw - 12, bh - 12, 20);
    ctx.lineWidth = 2;
    ctx.strokeStyle = GLIMMER.borderInner;
    ctx.stroke();

    drawRoundRect(ctx, pad, pad, bw, bh, 26);
    ctx.lineWidth = this.vdoHovered ? 7 : 4;
    ctx.strokeStyle = this.vdoHovered ? GLIMMER.borderFocus : GLIMMER.borderDefault;
    ctx.stroke();

    // Header label bar
    ctx.fillStyle = GLIMMER.text;
    ctx.font = '800 22px system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const badge = this.vdoStreaming ? '● REAR VDO LIVE' : '◌ REAR VDO';
    ctx.fillText(badge, pad + 22, pad + 26);

    ctx.fillStyle = GLIMMER.textSoft;
    ctx.font = '600 18px system-ui, sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(this.vdoZoomed ? 'TAP TO SHRINK' : 'TAP TO ZOOM', w - pad - 22, pad + 26);

    if (!this.vdoStreaming) {
      ctx.fillStyle = GLIMMER.textSoft;
      ctx.font = '600 23px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(
        (this.vdoStatusText || 'Waiting for VDO.Ninja video...').slice(0, 38),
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
    if (this.vdoZoomed) {
      this.vdoPanelGroup.position.set(0, 0.08, -1.32);
      this.vdoPanelGroup.rotation.set(0, 0, 0);
      this.vdoPanelGroup.scale.setScalar(1.62);
    } else {
      // Shift down slightly while an upper Alert Banner is visible so nothing overlaps
      const yPos = this.alertGroup?.visible ? 0.015 : 0.165;
      this.vdoPanelGroup.position.set(0.30, yPos, -1.36);
      this.vdoPanelGroup.rotation.set(0.04, -0.13, 0);
      this.vdoPanelGroup.scale.setScalar(1.0);
    }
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
    const nextStreaming = Boolean(streaming);
    const nextText = String(statusText || '');

    const changed =
      this.vdoMonitorEnabled !== nextEnabled ||
      this.vdoStreaming !== nextStreaming ||
      this.vdoStatusText !== nextText;

    this.vdoMonitorEnabled = nextEnabled;
    this.vdoStreaming = nextStreaming;
    if (nextText) this.vdoStatusText = nextText;

    if (!nextEnabled) {
      this.vdoZoomed = false;
    }

    if (this.vdoPanelGroup) {
      this.vdoPanelGroup.visible = nextEnabled;
    }
    if (this.vdoVideoMesh) {
      this.vdoVideoMesh.visible = Boolean(nextEnabled && nextStreaming && this.vdoVideoTexture);
    }

    this._syncVdoPanelPlacement();
    if (changed) {
      this._renderVdoFrame();
    }
  }

  /**
   * Upper-peripheral transient Alert Banner (hidden while calm so center & top stay open,
   * and tucked inside ~40° vertical FOV limits for optical display glasses).
   */
  _buildAlertBanner() {
    this.alertGroup = new THREE.Group();
    this.alertGroup.position.set(0, 0.27, -1.36);
    this.alertGroup.rotation.x = 0.06;
    this.alertGroup.visible = false;
    this.hudRoot.add(this.alertGroup);

    this.alertCanvas = document.createElement('canvas');
    this.alertCanvas.width = 1024;
    this.alertCanvas.height = 190;
    this.alertCtx = this.alertCanvas.getContext('2d');
    this.alertTexture = new THREE.CanvasTexture(this.alertCanvas);
    this.alertTexture.colorSpace = THREE.SRGBColorSpace;

    const geo = new THREE.PlaneGeometry(0.88, 0.165);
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
      width: 0.17,
      height: 0.056,
      x: 0.33,
      y: 0.0,
      z: 0.012,
      parent: this.alertGroup,
      onClick: () => {
        this.dismissAlert();
        this.onQuickDismiss();
      },
    });
  }

  /**
   * Lower-peripheral Live Caption Ribbon (sits comfortably above the bottom status pill
   * and shifts slightly up when the 3D menu is expanded so nothing ever overlaps!).
   */
  _buildCaptionRibbon() {
    this.capCanvas = document.createElement('canvas');
    this.capCanvas.width = 1024;
    this.capCanvas.height = 136;
    this.capCtx = this.capCanvas.getContext('2d');
    this.capTexture = new THREE.CanvasTexture(this.capCanvas);
    this.capTexture.colorSpace = THREE.SRGBColorSpace;

    const geo = new THREE.PlaneGeometry(0.86, 0.112);
    const mat = new THREE.MeshBasicMaterial({
      map: this.capTexture,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });
    this.capMesh = new THREE.Mesh(geo, mat);
    this.capMesh.position.set(0, -0.205, -1.4);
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
      } else if (this.inputFocused) {
        this.setInputFocused(false);
      }
    });
  }

  _getVisibleButtonMeshes() {
    return this.buttons
      .filter((b) => {
        if (!b.mesh.visible) return false;
        let p = b.mesh.parent;
        while (p) {
          if (!p.visible) return false;
          p = p.parent;
        }
        return true;
      })
      .map((b) => b.mesh);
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

  _setHoveredButton(btn) {
    if (this.hoveredButton === btn) return;
    if (this.hoveredButton) this.hoveredButton.setHovered(false);
    this.hoveredButton = btn;
    if (btn) btn.setHovered(true);
  }

  onSelectStart(event) {
    if (!this.hudRoot.visible) return;
    // 2D mouse/touch is already handled directly via attachPointerEvents()
    if (event?.source?.type === 'mouse') return;

    const now = performance.now();
    if (now - this._lastXrTriggerAt < 140) return;

    const controller = event?.source?.controller || event?.target;
    const hitBtn =
      event?.hitObject?.userData?.glimmerButton ||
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

  setMenuExpanded(expanded) {
    this.menuExpanded = Boolean(expanded);
    this.menuGroup.visible = this.menuExpanded;
    this.menuToggleButton.setActive(this.menuExpanded);
    this.menuToggleButton.setLabel(this.menuExpanded ? 'Close ▾' : 'Menu ▴');

    if (!this.menuExpanded) {
      this.setInputFocused(false);
      this.togglePhrasesPanel(false);
      this.showHistoryPanel = false;
      this.historyMesh.visible = false;
      const alertsBtn = this.buttonMap.get('alerts');
      if (alertsBtn) alertsBtn.setActive(false);
    }

    // Shift live captions cleanly above the menu when expanded, or right above the status bar when collapsed
    this.capMesh.position.y = this.menuExpanded ? 0.07 : -0.205;
  }

  toggleMenu() {
    this.setMenuExpanded(!this.menuExpanded);
  }

  toggleHistoryPanel(forceState = null) {
    this.showHistoryPanel =
      forceState !== null ? Boolean(forceState) : !this.showHistoryPanel;
    this.historyMesh.visible = this.showHistoryPanel;
    const alertsBtn = this.buttonMap.get('alerts');
    if (alertsBtn) alertsBtn.setActive(this.showHistoryPanel);
    if (this.showHistoryPanel) this._renderHistoryPanel();
  }

  togglePhrasesPanel(forceState = null) {
    this.showPhrasesPanel =
      forceState !== null ? Boolean(forceState) : !this.showPhrasesPanel;
    this.phrasesGroup.visible = this.showPhrasesPanel;
    const btn = this.buttonMap.get('phrases_toggle');
    if (btn) btn.setActive(this.showPhrasesPanel);
  }

  setDraftText(text) {
    this.draftText = String(text || '');
    const display = this.inputFocused ? `${this.draftText}|` : this.draftText;
    this.textInputButton.setLabel(display);
  }

  setInputFocused(focused) {
    this.inputFocused = Boolean(focused);
    this.textInputButton.setActive(this.inputFocused);
    const display = this.inputFocused ? `${this.draftText}|` : this.draftText;
    this.textInputButton.setLabel(display);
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
      quietBtn.setLabel(on ? 'Quiet: ON' : 'Quiet Shield');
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
    } else if (!this.currentAlert) {
      this.alertGroup.visible = false;
    }

    this._syncVdoPanelPlacement();
    this._updateStatusPillLabel();
  }

  _updateStatusPillLabel() {
    const stateLabel =
      this.statusState === 'active'
        ? '● GUARDIAN ACTIVE'
        : this.statusState === 'paused'
          ? '◐ PRIVACY PAUSED'
          : this.statusState === 'offline'
            ? '⚠ OFFLINE'
            : this.statusState === 'connecting'
              ? '◌ CONNECTING'
              : '○ STANDBY';

    const label = this.sensorSummary
      ? `${stateLabel}  |  ${this.sensorSummary}`
      : stateLabel;
    this.statusButton.setLabel(label);
    this.statusButton.setActive(this.statusState === 'offline');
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

  dismissAlert() {
    this.currentAlert = null;
    this.alertExpiresAt = 0;
    this.alertGroup.visible = this.statusState === 'offline';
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
    const hasAlert = Boolean(this.currentAlert);
    if (!isOffline && !hasAlert) {
      this.alertTexture.needsUpdate = true;
      return;
    }

    const isCritical = isOffline || (hasAlert && this.currentAlert.tier >= 3);
    const pad = 12;
    const bw = w - pad * 2;
    const bh = h - pad * 2;

    drawRoundRect(ctx, pad, pad, bw, bh, 28);
    ctx.fillStyle = isCritical ? GLIMMER.surfaceAlertCritical : GLIMMER.surfaceAlert;
    ctx.fill();

    if (isCritical) {
      drawRoundRect(ctx, pad + 10, pad + 10, bw - 20, bh - 20, 20);
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
      ctx.stroke();
    }

    drawRoundRect(ctx, pad, pad, bw, bh, 28);
    ctx.lineWidth = isCritical ? 7 : 4;
    ctx.strokeStyle = GLIMMER.borderFocus;
    ctx.stroke();

    ctx.fillStyle = GLIMMER.text;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';

    if (isOffline) {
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
      if (hit) this._setHoveredButton(hit);
    }

    // Keep live WebRTC VDO.Ninja VideoTexture uploading smoothly every frame
    if (
      this.vdoPanelGroup?.visible &&
      this.vdoStreaming &&
      this.vdoVideoTexture &&
      this.vdoVideoEl &&
      this.vdoVideoEl.readyState >= 2
    ) {
      this.vdoVideoTexture.needsUpdate = true;
    }

    const now = performance.now();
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
