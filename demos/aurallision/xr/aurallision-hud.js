/**
 * aurallision-hud.js
 * Unified XR Blocks Script (`xb.Script`) implementing the Jetpack Glimmer aesthetic
 * (crisp white outlines, semi-opaque dark surfaces, all-white typography, focus border widening):
 * - Offset bottom-center Guardian status indicator (kept cleanly out of central vision)
 * - 3D interactive Glimmer buttons rendered directly in the XR scene (Pause, Quiet Shield,
 *   Recent Alerts, Setup, plus instant Live Reassurance chips & Alert Dismiss)
 * - Unified WebXR controller/hand pinch raycasting + desktop mouse / mobile touch raycasting
 * - Transient upper-peripheral Alert Banner, lower-peripheral Live Caption Ribbon,
 *   toggleable 3D Recent Alerts panel, and directional peripheral edge-glows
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

// Jetpack Glimmer visual tokens (semi-opaque surfaces, crisp white outlines, all-white fonts)
const GLIMMER = {
  surface: 'rgba(14, 16, 20, 0.62)',
  surfaceHover: 'rgba(34, 38, 46, 0.78)',
  surfaceActive: 'rgba(46, 52, 64, 0.84)',
  surfaceAlert: 'rgba(16, 18, 24, 0.78)',
  surfaceAlertCritical: 'rgba(26, 16, 20, 0.84)',
  borderDefault: 'rgba(255, 255, 255, 0.78)',
  borderFocus: '#ffffff',
  borderInner: 'rgba(255, 255, 255, 0.22)',
  text: '#ffffff',
  textSoft: 'rgba(255, 255, 255, 0.86)',
  glowTint: {
    1: 0xffffff,
    2: 0xffffff,
    3: 0xffffff,
    offline: 0xffffff,
  },
};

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
 * Helper representing a single interactive 3D Jetpack Glimmer button mesh.
 */
class GlimmerButton3D {
  constructor({
    id,
    label,
    width = 0.22,
    height = 0.062,
    x = 0,
    y = 0,
    z = 0,
    onClick,
  }) {
    this.id = id;
    this.label = label;
    this.width = width;
    this.height = height;
    this.onClick = onClick || (() => {});
    this.hovered = false;
    this.active = false;
    this.pressedUntil = 0;

    this.canvas = document.createElement('canvas');
    this.canvas.width = 512;
    this.canvas.height = 144;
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
    this.mesh.renderOrder = 1002;
    this.mesh.userData.glimmerButton = this;

    this.render();
  }

  setLabel(label) {
    if (this.label === label) return;
    this.label = label;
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
    this.mesh.scale.setScalar(next ? 1.045 : 1.0);
    this.render();
  }

  trigger() {
    this.pressedUntil = performance.now() + 140;
    this.mesh.scale.setScalar(0.96);
    this.render();
    setTimeout(() => {
      this.mesh.scale.setScalar(this.hovered ? 1.045 : 1.0);
      this.render();
    }, 140);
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

    // Semi-opaque Glimmer surface
    drawRoundRect(ctx, pad, pad, bw, bh, radius);
    ctx.fillStyle = this.active
      ? GLIMMER.surfaceActive
      : this.hovered
        ? GLIMMER.surfaceHover
        : GLIMMER.surface;
    ctx.fill();

    // Subtle inner optical border
    drawRoundRect(ctx, pad + 6, pad + 6, bw - 12, bh - 12, Math.max(8, radius - 6));
    ctx.lineWidth = 2;
    ctx.strokeStyle = GLIMMER.borderInner;
    ctx.stroke();

    // Glimmer crisp white outline (widens on hover/focus or active toggle)
    drawRoundRect(ctx, pad, pad, bw, bh, radius);
    ctx.lineWidth = this.hovered || this.active ? 7 : 4;
    ctx.strokeStyle = this.hovered || this.active ? GLIMMER.borderFocus : GLIMMER.borderDefault;
    ctx.stroke();

    // All-white typography
    ctx.fillStyle = GLIMMER.text;
    ctx.font = '700 42px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(this.label, w / 2, h / 2 + 2);

    this.texture.needsUpdate = true;
  }
}

export class AurallisionSpatialHud extends xb.Script {
  constructor({
    onQuickDismiss,
    onTogglePause,
    onToggleQuiet,
    onOpenSetup,
    onQuickPrompt,
  } = {}) {
    super();
    this.onQuickDismiss = onQuickDismiss || (() => {});
    this.onTogglePause = onTogglePause || (() => {});
    this.onToggleQuiet = onToggleQuiet || (() => {});
    this.onOpenSetup = onOpenSetup || (() => {});
    this.onQuickPrompt = onQuickPrompt || (() => {});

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
    this.showHistoryPanel = false;
    this.reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;

    // Interactive 3D buttons registry
    this.buttons = [];
    this.buttonMap = new Map();
    this.hoveredButton = null;

    // Head-lock smoothing & raycasting helpers
    this._targetPos = new THREE.Vector3();
    this._targetQuat = new THREE.Quaternion();
    this._raycaster = new THREE.Raycaster();
    this._pointerNdc = new THREE.Vector2();
    this._tempMatrix = new THREE.Matrix4();
    this._rayOrigin = new THREE.Vector3();
    this._rayDir = new THREE.Vector3();
    this._pointerAttached = false;

    this._buildStatusIndicator();
    this._buildAlertBanner();
    this._buildCaptionRibbon();
    this._build3DButtonDock();
    this._buildHistoryPanel();
    this._buildEdgeGlows();

    this.hudRoot.visible = false;
  }

  /**
   * Bottom-center offset Guardian status indicator (kept out of central vision).
   */
  _buildStatusIndicator() {
    this.statusCanvas = document.createElement('canvas');
    this.statusCanvas.width = 960;
    this.statusCanvas.height = 120;
    this.statusCtx = this.statusCanvas.getContext('2d');
    this.statusTexture = new THREE.CanvasTexture(this.statusCanvas);
    this.statusTexture.colorSpace = THREE.SRGBColorSpace;

    const geo = new THREE.PlaneGeometry(0.62, 0.078);
    const mat = new THREE.MeshBasicMaterial({
      map: this.statusTexture,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });
    this.statusMesh = new THREE.Mesh(geo, mat);
    // Offset bottom-center: completely outside central eye-level vision
    this.statusMesh.position.set(0, -0.455, -1.4);
    this.statusMesh.rotation.x = -0.14;
    this.statusMesh.renderOrder = 1000;
    this.hudRoot.add(this.statusMesh);
  }

  /**
   * Upper-peripheral transient Alert Banner (hidden while calm so center & top stay open).
   */
  _buildAlertBanner() {
    this.alertGroup = new THREE.Group();
    this.alertGroup.position.set(0, 0.35, -1.36);
    this.alertGroup.rotation.x = 0.08;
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

    // 3D Dismiss button docked to right side of active Alert Banner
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
   * Lower-peripheral Live Caption Ribbon (visible only while captions are active).
   */
  _buildCaptionRibbon() {
    this.capCanvas = document.createElement('canvas');
    this.capCanvas.width = 1024;
    this.capCanvas.height = 136;
    this.capCtx = this.capCanvas.getContext('2d');
    this.capTexture = new THREE.CanvasTexture(this.capCanvas);
    this.capTexture.colorSpace = THREE.SRGBColorSpace;

    const geo = new THREE.PlaneGeometry(0.88, 0.118);
    const mat = new THREE.MeshBasicMaterial({
      map: this.capTexture,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });
    this.capMesh = new THREE.Mesh(geo, mat);
    this.capMesh.position.set(0, -0.215, -1.39);
    this.capMesh.rotation.x = -0.06;
    this.capMesh.renderOrder = 1000;
    this.capMesh.visible = false;
    this.hudRoot.add(this.capMesh);
  }

  /**
   * 3D Interactive Jetpack Glimmer Button Dock positioned cleanly in the lower field of view.
   */
  _build3DButtonDock() {
    this.dockGroup = new THREE.Group();
    this.dockGroup.position.set(0, -0.34, -1.38);
    this.dockGroup.rotation.x = -0.11;
    this.hudRoot.add(this.dockGroup);

    // Row 1: Core Guardian Controls (Pause, Quiet Shield, Alerts, Setup)
    const primaryRow = [
      {
        id: 'pause',
        label: 'Pause',
        onClick: () => this.onTogglePause(),
      },
      {
        id: 'quiet',
        label: 'Quiet Shield',
        onClick: () => this.onToggleQuiet(),
      },
      {
        id: 'alerts',
        label: 'Alerts',
        onClick: () => this.toggleHistoryPanel(),
      },
      {
        id: 'setup',
        label: 'Setup',
        onClick: () => this.onOpenSetup(),
      },
    ];

    const btnW = 0.21;
    const gap = 0.018;
    const startX = -((primaryRow.length - 1) * (btnW + gap)) / 2;
    primaryRow.forEach((cfg, idx) => {
      this._registerButton({
        id: cfg.id,
        label: cfg.label,
        width: btnW,
        height: 0.056,
        x: startX + idx * (btnW + gap),
        y: 0.034,
        z: 0,
        parent: this.dockGroup,
        onClick: cfg.onClick,
      });
    });

    // Row 2: Instant Live Reassurance Chips (3D Glimmer Buttons)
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
        height: 0.05,
        x: startX + idx * (btnW + gap),
        y: -0.032,
        z: 0,
        parent: this.dockGroup,
        onClick: () => this.onQuickPrompt(cfg.prompt),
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
    this.historyMesh.position.set(0.48, -0.02, -1.34);
    this.historyMesh.rotation.y = -0.22;
    this.historyMesh.renderOrder = 1001;
    this.historyMesh.visible = false;
    this.hudRoot.add(this.historyMesh);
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

    this.edgeMeshes.left = makeGlow(0.034, 0.64, -0.60, 0);
    this.edgeMeshes.right = makeGlow(0.034, 0.64, 0.60, 0);
    this.edgeMeshes.front = makeGlow(0.98, 0.026, 0, 0.45);
    this.edgeMeshes.behind = makeGlow(0.98, 0.026, 0, -0.52);
  }

  _registerButton({ id, label, width, height, x, y, z, parent, onClick }) {
    const btn = new GlimmerButton3D({ id, label, width, height, x, y, z, onClick });
    parent.add(btn.mesh);
    this.buttons.push(btn);
    this.buttonMap.set(id, btn);
    return btn;
  }

  /**
   * Attaches desktop/mobile pointer raycasting to the XR Blocks WebGL canvas so
   * 3D Glimmer buttons work identically via click, touch, and WebXR pinch/trigger.
   */
  attachPointerEvents() {
    if (this._pointerAttached) return;
    const domEl = xb.core?.renderer?.domElement;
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

  // WebXR controller / hand pinch interaction
  onSelectStart(event) {
    if (!this.hudRoot.visible) return;
    const hitBtn = this._raycastFromController(event?.target);
    if (hitBtn) {
      hitBtn.trigger();
      return;
    }
    if (this.currentAlert) {
      this.dismissAlert();
      this.onQuickDismiss();
    }
  }

  // ---------- State Updates ----------

  setProfile(profile) {
    this.profile = profile;
    const quietBtn = this.buttonMap.get('quiet');
    if (quietBtn) {
      const on = Boolean(profile?.quietShield);
      quietBtn.setActive(on);
      quietBtn.setLabel(on ? 'Quiet: ON' : 'Quiet Shield');
    }
    this._renderStatusIndicator();
    this._renderAlertBanner();
    this._renderCaptionRibbon();
  }

  setActiveVisible(visible) {
    this.hudRoot.visible = Boolean(visible);
    if (visible) {
      this.attachPointerEvents();
      this._renderStatusIndicator();
      this._renderAlertBanner();
      this._renderCaptionRibbon();
      if (this.showHistoryPanel) this._renderHistoryPanel();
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

    this._renderStatusIndicator();
  }

  showAlert(alert) {
    this.currentAlert = alert;
    const holdMs = alert.tier >= 3 ? 6500 : 5000;
    this.alertExpiresAt = performance.now() + holdMs;
    this.alertGroup.visible = true;

    this.alertHistory.unshift(alert);
    if (this.alertHistory.length > 12) this.alertHistory.pop();
    if (this.showHistoryPanel) this._renderHistoryPanel();

    this._renderAlertBanner();
  }

  dismissAlert() {
    this.currentAlert = null;
    this.alertExpiresAt = 0;
    this.alertGroup.visible = this.statusState === 'offline';
    this._clearEdgeGlows();
    this._renderAlertBanner();
  }

  toggleHistoryPanel() {
    this.showHistoryPanel = !this.showHistoryPanel;
    this.historyMesh.visible = this.showHistoryPanel;
    const alertsBtn = this.buttonMap.get('alerts');
    if (alertsBtn) alertsBtn.setActive(this.showHistoryPanel);
    if (this.showHistoryPanel) this._renderHistoryPanel();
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

  // ---------- Jetpack Glimmer Canvas Renderers ----------

  _renderStatusIndicator() {
    const ctx = this.statusCtx;
    const w = this.statusCanvas.width;
    const h = this.statusCanvas.height;
    ctx.clearRect(0, 0, w, h);

    const pad = 10;
    const bw = w - pad * 2;
    const bh = h - pad * 2;
    const radius = bh / 2;

    drawRoundRect(ctx, pad, pad, bw, bh, radius);
    ctx.fillStyle = GLIMMER.surface;
    ctx.fill();

    drawRoundRect(ctx, pad + 5, pad + 5, bw - 10, bh - 10, Math.max(8, radius - 5));
    ctx.lineWidth = 2;
    ctx.strokeStyle = GLIMMER.borderInner;
    ctx.stroke();

    drawRoundRect(ctx, pad, pad, bw, bh, radius);
    ctx.lineWidth = this.statusState === 'offline' ? 6 : 4;
    ctx.strokeStyle =
      this.statusState === 'offline' ? GLIMMER.borderFocus : GLIMMER.borderDefault;
    ctx.stroke();

    const stateLabel =
      this.statusState === 'active'
        ? '● GUARDIAN ACTIVE'
        : this.statusState === 'paused'
          ? '◐ PRIVACY PAUSED'
          : this.statusState === 'offline'
            ? '⚠ OFFLINE — RECONNECTING'
            : this.statusState === 'connecting'
              ? '◌ CONNECTING'
              : '○ STANDBY';

    const fullText = this.sensorSummary
      ? `${stateLabel}   |   ${this.sensorSummary}`
      : stateLabel;

    ctx.fillStyle = GLIMMER.text;
    ctx.font = '700 32px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(fullText, w / 2, h / 2 + 2);

    this.statusTexture.needsUpdate = true;
  }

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

    // Double optical border for Tier 3 critical alerts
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

    // Gentle head-locked follow so bottom-center indicator & 3D Glimmer dock stay comfortably anchored
    cam.getWorldPosition(this._targetPos);
    cam.getWorldQuaternion(this._targetQuat);
    this.hudRoot.position.lerp(this._targetPos, 0.22);
    this.hudRoot.quaternion.slerp(this._targetQuat, 0.18);

    // WebXR controller hover highlight (Glimmer focus border widening)
    const controllers = xb.core?.input?.controllers;
    if (Array.isArray(controllers) && controllers.length) {
      let hit = null;
      for (const ctrl of controllers) {
        hit = this._raycastFromController(ctrl);
        if (hit) break;
      }
      if (hit) this._setHoveredButton(hit);
    }

    // Expire active alert automatically
    const now = performance.now();
    if (this.currentAlert && now > this.alertExpiresAt) {
      this.dismissAlert();
      return;
    }

    // Peripheral directional edge glows (pure white Glimmer light framing; steady when calmVisuals/reducedMotion)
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
        mesh.material.color.setHex(GLIMMER.glowTint[this.currentAlert.tier] || 0xffffff);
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
