/**
 * rearview-hud.js
 * Unified XR Blocks Script (`xb.Script`) implementing the XREAL Aura (70° FOV,
 * Sony Micro-OLED additive see-through) & WebXR Jetpack Glimmer spatial HUD:
 * - Pure #000000 / alpha-0 surround (zero background light haze on optical prisms)
 * - 6 User-Selectable Window Positions (`top-center`, `top-left`, `top-right`,
 *   `bottom-left`, `bottom-right` keeping central 60% sightline clear, plus
 *   6DoF `world-pin` room-anchored spatial window)
 * - Glance-to-Expand proximity halo (<0.35m / hover + 600ms hysteresis debounce)
 * - Collapsible 3D Jetpack Glimmer Anchor Pill + hands-free `Menu ▴` controls
 */

import * as THREE from 'three';
import * as xb from 'xrblocks';

import {
  DEFAULT_PREFERENCES,
  ROTATION_DEGREES,
  WINDOW_SIZES,
} from '../services/auth-preferences.js';
import {StreamHealthState} from '../services/stream-health-monitor.js';

import {RearviewMirrorView} from './rearview-mirror-view.js';

const GLIMMER = Object.freeze({
  surface: 'rgba(14, 16, 20, 0.72)',
  surfacePanel: 'rgba(10, 12, 16, 0.80)',
  surfaceHover: 'rgba(36, 42, 52, 0.88)',
  surfaceActive: 'rgba(54, 62, 78, 0.92)',
  borderDefault: 'rgba(255, 255, 255, 0.80)',
  borderFocus: '#ffffff',
  borderWarn: 'rgba(255, 184, 61, 0.95)',
  borderInner: 'rgba(255, 255, 255, 0.22)',
  text: '#ffffff',
});

/**
 * Peripheral Visor Dock coordinates calibrated for XREAL Aura's 70° diagonal
 * FOV at 1.25 m virtual focal distance — keeping the central 60% forward
 * sightline completely clear while avoiding outer prism edge clipping.
 */
const VISOR_SLOTS = Object.freeze({
  'top-center': {x: 0.0, y: 0.275, z: -1.25, rotX: 0.14, rotY: 0.0},
  'top-left': {x: -0.34, y: 0.235, z: -1.25, rotX: 0.11, rotY: 0.21},
  'top-right': {x: 0.34, y: 0.235, z: -1.25, rotX: 0.11, rotY: -0.21},
  'bottom-left': {x: -0.34, y: -0.235, z: -1.25, rotX: -0.11, rotY: 0.21},
  'bottom-right': {x: 0.34, y: -0.235, z: -1.25, rotX: -0.11, rotY: -0.21},
});

const POSITION_LABELS = Object.freeze({
  'top-center': 'Top-Center',
  'top-left': 'Top-Left',
  'top-right': 'Top-Right',
  'bottom-left': 'Bottom-L',
  'bottom-right': 'Bottom-R',
  'world-pin': 'World Pin',
});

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

class GlimmerButton3D {
  constructor({
    id,
    label,
    width = 0.19,
    height = 0.052,
    x = 0,
    y = 0,
    z = 0,
    canvasW = 480,
    canvasH = 132,
    fontSize = 34,
    onClick,
  }) {
    this.id = id;
    this.label = label;
    this.fontSize = fontSize;
    this.onClick = onClick || (() => {});
    this.hovered = false;
    this.active = false;
    this.warning = false;
    this._lastTriggeredAtMs = -Infinity;

    this.canvas = document.createElement('canvas');
    this.canvas.width = canvasW;
    this.canvas.height = canvasH;
    this.ctx = this.canvas.getContext('2d');
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = 4;

    this.mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(width, height),
      new THREE.MeshBasicMaterial({
        map: this.texture,
        transparent: true,
        depthTest: false,
        depthWrite: false,
      })
    );
    this.mesh.position.set(x, y, z);
    this.mesh.renderOrder = 1005;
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

  setWarning(warning) {
    const next = Boolean(warning);
    if (this.warning === next) return;
    this.warning = next;
    this.render();
  }

  setHovered(hovered, reducedMotion = false) {
    const next = Boolean(hovered);
    if (this.hovered === next) return;
    this.hovered = next;
    this.mesh.scale.setScalar(next && !reducedMotion ? 1.04 : 1.0);
    this.render();
  }

  trigger(reducedMotion = false) {
    const now =
      typeof performance !== 'undefined' ? performance.now() : Date.now();
    // Guard against duplicate activation when XR Blocks desktop Simulator
    // dispatches both mouseController.callSelectStart() and DOM pointerdown
    // on the same physical mouse click.
    if (now - this._lastTriggeredAtMs < 220) {
      return;
    }
    this._lastTriggeredAtMs = now;

    if (!reducedMotion) {
      this.mesh.scale.setScalar(0.96);
      setTimeout(() => {
        this.mesh.scale.setScalar(this.hovered ? 1.04 : 1.0);
      }, 120);
    }
    this.onClick(this);
  }

  render() {
    const ctx = this.ctx;
    const w = this.canvas.width;
    const h = this.canvas.height;
    ctx.clearRect(0, 0, w, h);

    const pad = 8;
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

    drawRoundRect(
      ctx,
      pad + 6,
      pad + 6,
      bw - 12,
      bh - 12,
      Math.max(8, radius - 6)
    );
    ctx.lineWidth = 2;
    ctx.strokeStyle = GLIMMER.borderInner;
    ctx.stroke();

    drawRoundRect(ctx, pad, pad, bw, bh, radius);
    ctx.lineWidth = this.hovered || this.active ? 6.5 : 3.8;
    ctx.strokeStyle = this.warning
      ? GLIMMER.borderWarn
      : this.hovered || this.active
        ? GLIMMER.borderFocus
        : GLIMMER.borderDefault;
    ctx.stroke();

    ctx.fillStyle = GLIMMER.text;
    ctx.font = `700 ${this.fontSize}px system-ui, -apple-system, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(this.label, w / 2, h / 2 + 2);

    this.texture.needsUpdate = true;
  }
}

export class RearviewSpatialHud extends xb.Script {
  /**
   * @param {{
   *   onPreferencesChange?: (patch: Record<string, unknown>) => void,
   *   onSwitchCamera?: () => void,
   *   onToggleShutter?: () => void,
   *   onConnectCamera?: () => void,
   *   onOpenSettings?: () => void,
   * }} [callbacks]
   */
  constructor(callbacks = {}) {
    super();
    this.onPreferencesChange = callbacks.onPreferencesChange || (() => {});
    this.onSwitchCamera = callbacks.onSwitchCamera || (() => {});
    this.onToggleShutter = callbacks.onToggleShutter || (() => {});
    this.onConnectCamera = callbacks.onConnectCamera || (() => {});
    this.onOpenSettings = callbacks.onOpenSettings || (() => {});

    this.preferences = {...DEFAULT_PREFERENCES};
    this.mirrorHidden = false;
    this.menuExpanded = false;

    this.osReducedMotion =
      typeof window !== 'undefined' &&
      Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);

    // Head-locked peripheral rig + detached 6DoF world-anchored rig
    this.hudRoot = new THREE.Group();
    this.worldPinGroup = new THREE.Group();
    this.add(this.hudRoot);
    this.add(this.worldPinGroup);

    // Spatial Rearview Mirror surface
    this.mirrorSlotAnchor = new THREE.Group();
    this.hudRoot.add(this.mirrorSlotAnchor);

    this.mirrorView = new RearviewMirrorView();
    this.mirrorSlotAnchor.add(this.mirrorView);

    // Interactive 3D button registry
    this.buttons = [];
    this.buttonMap = new Map();
    this.hoveredButton = null;
    this._mirrorHovered = false;
    this._glanceHoldUntilMs = 0;
    this._currentGlanceScale = 1.0;
    this._worldAnchorInitialized = false;

    // Head-follow & raycasting scratch objects
    this._targetPos = new THREE.Vector3();
    this._targetQuat = new THREE.Quaternion();
    this._slotTargetPos = new THREE.Vector3();
    this._slotTargetEuler = new THREE.Euler();
    this._slotTargetQuat = new THREE.Quaternion();
    this._raycaster = new THREE.Raycaster();
    this._pointerNdc = new THREE.Vector2();
    this._tempMatrix = new THREE.Matrix4();
    this._rayOrigin = new THREE.Vector3();
    this._rayDir = new THREE.Vector3();
    this._pointerAttached = false;

    this._buildBottomAnchorBar();
    this._buildExpandableMenu();
    this.applyPreferences(this.preferences, {instant: true});
  }

  get isReducedMotion() {
    return Boolean(this.preferences.calmVisuals || this.osReducedMotion);
  }

  _registerButton(opts) {
    const btn = new GlimmerButton3D(opts);
    opts.parent.add(btn.mesh);
    this.buttons.push(btn);
    this.buttonMap.set(opts.id, btn);
    return btn;
  }

  _buildBottomAnchorBar() {
    this.anchorGroup = new THREE.Group();
    this.anchorGroup.position.set(0, -0.39, -1.28);
    this.anchorGroup.rotation.x = -0.14;
    this.hudRoot.add(this.anchorGroup);

    this.statusPill = this._registerButton({
      id: 'status_pill',
      label: '○ REARVIEW · CONNECT USB',
      width: 0.48,
      height: 0.054,
      x: -0.09,
      y: 0,
      z: 0,
      canvasW: 860,
      canvasH: 112,
      fontSize: 30,
      parent: this.anchorGroup,
      onClick: () => {
        if (this.mirrorView.healthState === StreamHealthState.IDLE) {
          this.onConnectCamera();
        } else {
          this.setMenuExpanded(!this.menuExpanded);
        }
      },
    });

    this.menuToggleButton = this._registerButton({
      id: 'menu_toggle',
      label: 'Menu ▴',
      width: 0.16,
      height: 0.054,
      x: 0.25,
      y: 0,
      z: 0,
      canvasW: 320,
      canvasH: 112,
      fontSize: 31,
      parent: this.anchorGroup,
      onClick: () => this.setMenuExpanded(!this.menuExpanded),
    });
  }

  _buildExpandableMenu() {
    this.menuGroup = new THREE.Group();
    this.menuGroup.position.set(0, -0.17, -1.24);
    this.menuGroup.rotation.x = -0.07;
    this.menuGroup.visible = false;
    this.hudRoot.add(this.menuGroup);

    // Backing plate
    const bgCanvas = document.createElement('canvas');
    bgCanvas.width = 1280;
    bgCanvas.height = 520;
    const ctx = bgCanvas.getContext('2d');
    drawRoundRect(ctx, 12, 12, 1256, 496, 36);
    ctx.fillStyle = GLIMMER.surfacePanel;
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = GLIMMER.borderDefault;
    ctx.stroke();

    ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
    ctx.font = '700 23px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('WINDOW POSITION (SAVED PER USER)', 52, 54);
    ctx.fillText('OPTICS & CAMERA CONTROLS', 52, 206);

    const bgTex = new THREE.CanvasTexture(bgCanvas);
    bgTex.colorSpace = THREE.SRGBColorSpace;
    const bgMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(0.92, 0.37),
      new THREE.MeshBasicMaterial({
        map: bgTex,
        transparent: true,
        depthTest: false,
        depthWrite: false,
      })
    );
    bgMesh.position.set(0, 0, -0.005);
    bgMesh.renderOrder = 1004;
    this.menuGroup.add(bgMesh);

    // Row 1: Direct 1-Pinch Window Position Selector (6 positions)
    const posKeys = [
      'top-left',
      'top-center',
      'top-right',
      'bottom-left',
      'bottom-right',
      'world-pin',
    ];
    const startX = -0.355;
    const stepX = 0.142;
    posKeys.forEach((posKey, idx) => {
      this._registerButton({
        id: `pos_${posKey}`,
        label: POSITION_LABELS[posKey],
        width: 0.134,
        height: 0.048,
        x: startX + idx * stepX,
        y: 0.095,
        z: 0,
        canvasW: 340,
        canvasH: 120,
        fontSize: 30,
        parent: this.menuGroup,
        onClick: () => this.selectWindowPosition(posKey),
      });
    });

    // Row 2: Mirror Flip, Rotate 90°, Size, Curved/Flat
    const row2Y = -0.015;
    this._registerButton({
      id: 'toggle_mirror',
      label: 'Mirror: ON',
      width: 0.2,
      height: 0.05,
      x: -0.315,
      y: row2Y,
      z: 0,
      parent: this.menuGroup,
      onClick: () =>
        this.onPreferencesChange({
          mirrorHorizontal: !this.preferences.mirrorHorizontal,
        }),
    });

    this._registerButton({
      id: 'rotate_90',
      label: 'Rotate: 0°',
      width: 0.2,
      height: 0.05,
      x: -0.105,
      y: row2Y,
      z: 0,
      parent: this.menuGroup,
      onClick: () => {
        const idx = ROTATION_DEGREES.indexOf(this.preferences.rotationDeg);
        const nextDeg = ROTATION_DEGREES[(idx + 1) % ROTATION_DEGREES.length];
        this.onPreferencesChange({rotationDeg: nextDeg});
      },
    });

    this._registerButton({
      id: 'cycle_size',
      label: 'Size: M',
      width: 0.2,
      height: 0.05,
      x: 0.105,
      y: row2Y,
      z: 0,
      parent: this.menuGroup,
      onClick: () => {
        const idx = WINDOW_SIZES.indexOf(this.preferences.windowSize);
        const nextSize = WINDOW_SIZES[(idx + 1) % WINDOW_SIZES.length];
        this.onPreferencesChange({windowSize: nextSize});
      },
    });

    this._registerButton({
      id: 'toggle_daylight',
      label: 'Daylight: OFF',
      width: 0.2,
      height: 0.05,
      x: 0.315,
      y: row2Y,
      z: 0,
      parent: this.menuGroup,
      onClick: () =>
        this.onPreferencesChange({
          daylightBoost: !this.preferences.daylightBoost,
        }),
    });

    // Row 3: Switch USB Camera, Glance Mode, Hide/Show Window, Privacy Shutter, Settings
    const row3Y = -0.095;
    this._registerButton({
      id: 'switch_cam',
      label: 'Switch Cam',
      width: 0.168,
      height: 0.05,
      x: -0.34,
      y: row3Y,
      z: 0,
      canvasW: 400,
      canvasH: 124,
      fontSize: 31,
      parent: this.menuGroup,
      onClick: () => this.onSwitchCamera(),
    });

    this._registerButton({
      id: 'toggle_glance',
      label: 'Glance: OFF',
      width: 0.168,
      height: 0.05,
      x: -0.17,
      y: row3Y,
      z: 0,
      canvasW: 400,
      canvasH: 124,
      fontSize: 31,
      parent: this.menuGroup,
      onClick: () =>
        this.onPreferencesChange({
          glanceMode: !this.preferences.glanceMode,
        }),
    });

    this._registerButton({
      id: 'toggle_hide',
      label: 'Hide Mirror',
      width: 0.168,
      height: 0.05,
      x: 0.0,
      y: row3Y,
      z: 0,
      canvasW: 400,
      canvasH: 124,
      fontSize: 31,
      parent: this.menuGroup,
      onClick: () => this.setMirrorHidden(!this.mirrorHidden),
    });

    this._registerButton({
      id: 'privacy_shutter',
      label: 'Shutter',
      width: 0.168,
      height: 0.05,
      x: 0.17,
      y: row3Y,
      z: 0,
      canvasW: 400,
      canvasH: 124,
      fontSize: 31,
      parent: this.menuGroup,
      onClick: () => this.onToggleShutter(),
    });

    this._registerButton({
      id: 'open_settings',
      label: 'Setup / Auth',
      width: 0.168,
      height: 0.05,
      x: 0.34,
      y: row3Y,
      z: 0,
      canvasW: 400,
      canvasH: 124,
      fontSize: 31,
      parent: this.menuGroup,
      onClick: () => this.onOpenSettings(),
    });
  }

  init() {
    this._ensureTransparentBackground();
    this.attachPointerEvents();
  }

  _ensureTransparentBackground() {
    try {
      const renderer = xb.core?.renderer;
      if (renderer) {
        // Critical for XREAL Aura Micro-OLED see-through optics: #000000 alpha 0 emits 0 light
        renderer.setClearColor(0x000000, 0);
      }
      if (xb.core?.scene) {
        xb.core.scene.background = null;
      }
    } catch {
      // Renderer not yet constructed
    }
  }

  setMenuExpanded(expanded) {
    this.menuExpanded = Boolean(expanded);
    this.menuGroup.visible = this.menuExpanded;
    this.menuToggleButton.setActive(this.menuExpanded);
    this.menuToggleButton.setLabel(this.menuExpanded ? 'Close ▾' : 'Menu ▴');
  }

  setMirrorHidden(hidden) {
    this.mirrorHidden = Boolean(hidden);
    this.mirrorView.visible = !this.mirrorHidden;
    this.buttonMap
      .get('toggle_hide')
      ?.setLabel(this.mirrorHidden ? 'Show Mirror' : 'Hide Mirror');
    this.buttonMap.get('toggle_hide')?.setActive(this.mirrorHidden);
  }

  selectWindowPosition(windowPosition) {
    if (windowPosition === 'world-pin') {
      const cam = xb.core?.camera;
      if (cam) {
        // Anchor in 6DoF room space slightly ahead-upper-right of current viewer pose
        const worldPos = new THREE.Vector3(0.28, 0.16, -1.15);
        cam.updateMatrixWorld();
        worldPos.applyMatrix4(cam.matrixWorld);
        this.worldPinGroup.position.copy(worldPos);
        this.worldPinGroup.quaternion.copy(cam.quaternion);
        this._worldAnchorInitialized = true;

        const camPos = new THREE.Vector3();
        cam.getWorldPosition(camPos);
        const rel = worldPos.clone().sub(camPos);
        this.onPreferencesChange({
          windowPosition: 'world-pin',
          worldAnchorOffset: {
            x: Number(rel.x.toFixed(3)),
            y: Number(rel.y.toFixed(3)),
            z: Number(rel.z.toFixed(3)),
          },
        });
        return;
      }
    }
    this.onPreferencesChange({windowPosition});
  }

  /**
   * Synchronizes 3D spatial placement, mirror shader uniforms, and button
   * states from `AuthPreferencesService`.
   * @param {Record<string, unknown>} prefs
   * @param {{instant?: boolean}} [options]
   */
  applyPreferences(prefs, options = {}) {
    this.preferences = {...this.preferences, ...(prefs || {})};
    this.mirrorView.applyPreferences(this.preferences);

    const pos = this.preferences.windowPosition;
    for (const key of Object.keys(POSITION_LABELS)) {
      this.buttonMap.get(`pos_${key}`)?.setActive(key === pos);
    }

    const mirrorBtn = this.buttonMap.get('toggle_mirror');
    mirrorBtn?.setLabel(
      this.preferences.mirrorHorizontal ? 'Mirror: ON' : 'View: RAW'
    );
    mirrorBtn?.setActive(this.preferences.mirrorHorizontal);

    this.buttonMap
      .get('rotate_90')
      ?.setLabel(`Rotate: ${this.preferences.rotationDeg}°`);

    const sizeShort =
      this.preferences.windowSize === 'small'
        ? 'S'
        : this.preferences.windowSize === 'large'
          ? 'L'
          : 'M';
    this.buttonMap.get('cycle_size')?.setLabel(`Size: ${sizeShort}`);

    const dayBtn = this.buttonMap.get('toggle_daylight');
    dayBtn?.setLabel(
      this.preferences.daylightBoost ? 'Daylight: ON' : 'Daylight: OFF'
    );
    dayBtn?.setActive(this.preferences.daylightBoost);

    const glanceBtn = this.buttonMap.get('toggle_glance');
    glanceBtn?.setLabel(
      this.preferences.glanceMode ? 'Glance: ON' : 'Glance: OFF'
    );
    glanceBtn?.setActive(this.preferences.glanceMode);

    // Reparent between head-locked peripheral visor slot vs 6DoF world-pinned group
    if (pos === 'world-pin') {
      if (this.mirrorView.parent !== this.worldPinGroup) {
        this.worldPinGroup.add(this.mirrorView);
        this.mirrorView.position.set(0, 0, 0);
        this.mirrorView.rotation.set(0, 0, 0);
      }
      if (!this._worldAnchorInitialized) {
        const off = this.preferences.worldAnchorOffset || {
          x: 0,
          y: 0.1,
          z: -1.1,
        };
        const cam = xb.core?.camera;
        const baseY = cam ? cam.position.y : 1.55;
        this.worldPinGroup.position.set(off.x, baseY + off.y, off.z);
        this._worldAnchorInitialized = true;
      }
    } else {
      if (this.mirrorView.parent !== this.mirrorSlotAnchor) {
        this.mirrorSlotAnchor.add(this.mirrorView);
        this.mirrorView.position.set(0, 0, 0);
        this.mirrorView.rotation.set(0, 0, 0);
      }
      const slot = VISOR_SLOTS[pos] || VISOR_SLOTS['top-center'];
      this._slotTargetPos.set(slot.x, slot.y, slot.z);
      this._slotTargetEuler.set(slot.rotX, slot.rotY, 0);
      this._slotTargetQuat.setFromEuler(this._slotTargetEuler);

      if (options.instant || this.isReducedMotion) {
        this.mirrorSlotAnchor.position.copy(this._slotTargetPos);
        this.mirrorSlotAnchor.quaternion.copy(this._slotTargetQuat);
      }
    }
  }

  attachVideoElement(videoEl, meta = {}) {
    this.mirrorView.attachVideoElement(videoEl, meta);
  }

  setCameraRoster(devices = [], activeDevice = null) {
    const total = Array.isArray(devices) ? devices.length : 0;
    const idx =
      total > 0
        ? devices.findIndex((d) => d.deviceId === activeDevice?.deviceId)
        : -1;
    const label =
      total > 1 && idx !== -1 ? `Cam (${idx + 1}/${total}) ↻` : 'Switch Cam';
    this.buttonMap.get('switch_cam')?.setLabel(label);
  }

  clearVideo() {
    this.mirrorView.clearVideo();
  }

  updateHealth(health) {
    this.mirrorView.setHealthStatus(health);

    const shutterOn = health.state === StreamHealthState.SHUTTER_PAUSED;
    const shutterBtn = this.buttonMap.get('privacy_shutter');
    shutterBtn?.setActive(shutterOn);
    shutterBtn?.setLabel(shutterOn ? 'Resume Cam' : 'Shutter');

    const posShort =
      POSITION_LABELS[this.preferences.windowPosition] || 'Top-Center';
    const orientShort = this.preferences.mirrorHorizontal ? 'MIRROR' : 'RAW';

    if (shutterOn) {
      this.statusPill.setWarning(false);
      this.statusPill.setLabel('◼ SHUTTER ON · USB CAM OFF');
    } else if (health.state === StreamHealthState.DISCONNECTED) {
      this.statusPill.setWarning(true);
      this.statusPill.setLabel('⚠ USB CAMERA DISCONNECTED');
    } else if (health.isStale) {
      this.statusPill.setWarning(true);
      this.statusPill.setLabel('⚠ FEED STALE / FROZEN');
    } else if (health.state === StreamHealthState.LIVE) {
      this.statusPill.setWarning(false);
      this.statusPill.setLabel(
        `● LIVE · ${posShort.toUpperCase()} · ${orientShort}`
      );
    } else if (health.state === StreamHealthState.PROMPTING) {
      this.statusPill.setWarning(false);
      this.statusPill.setLabel('◌ ALLOW BROWSER USB CAMERA...');
    } else {
      this.statusPill.setWarning(false);
      this.statusPill.setLabel('○ REARVIEW · TAP TO CONNECT USB');
    }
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
      const {button, hitsMirror} = this._raycastFromPointer(ev, domEl);
      this._setHoveredButton(button);
      this._updateMirrorProximity(hitsMirror);
      domEl.style.cursor = button ? 'pointer' : '';
    });

    domEl.addEventListener('pointerdown', (ev) => {
      const {button} = this._raycastFromPointer(ev, domEl);
      if (button) {
        ev.stopPropagation();
        button.trigger(this.isReducedMotion);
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
    if (!cam) return {button: null, hitsMirror: false};
    const rect = domEl.getBoundingClientRect();
    this._pointerNdc.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
    this._pointerNdc.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
    this._raycaster.setFromCamera(this._pointerNdc, cam);

    const btnHits = this._raycaster.intersectObjects(
      this._getVisibleButtonMeshes(),
      false
    );
    const mirrorHits = this.mirrorView.visible
      ? this._raycaster.intersectObject(this.mirrorView.videoMesh, false)
      : [];

    return {
      button: btnHits.length ? btnHits[0].object.userData.glimmerButton : null,
      hitsMirror: mirrorHits.length > 0,
    };
  }

  _raycastFromController(controller) {
    if (!controller) return {button: null, hitsMirror: false};
    controller.updateMatrixWorld();
    this._tempMatrix.identity().extractRotation(controller.matrixWorld);
    this._rayOrigin.setFromMatrixPosition(controller.matrixWorld);
    this._rayDir.set(0, 0, -1).applyMatrix4(this._tempMatrix).normalize();
    this._raycaster.set(this._rayOrigin, this._rayDir);

    const btnHits = this._raycaster.intersectObjects(
      this._getVisibleButtonMeshes(),
      false
    );
    const mirrorHits = this.mirrorView.visible
      ? this._raycaster.intersectObject(this.mirrorView.videoMesh, false)
      : [];

    // Also check 3D hand/controller proximity halo (< 0.35m) to mirror
    const mirrorWorldPos = new THREE.Vector3();
    this.mirrorView.getWorldPosition(mirrorWorldPos);
    const withinProximityHalo =
      this._rayOrigin.distanceTo(mirrorWorldPos) < 0.35;

    return {
      button: btnHits.length ? btnHits[0].object.userData.glimmerButton : null,
      hitsMirror: mirrorHits.length > 0 || withinProximityHalo,
    };
  }

  _setHoveredButton(btn) {
    if (this.hoveredButton === btn) return;
    if (this.hoveredButton) {
      this.hoveredButton.setHovered(false, this.isReducedMotion);
    }
    this.hoveredButton = btn;
    if (btn) btn.setHovered(true, this.isReducedMotion);
  }

  _updateMirrorProximity(isNear) {
    const now = performance.now();
    if (isNear) {
      this._mirrorHovered = true;
      this._glanceHoldUntilMs = now + 600; // 600ms hysteresis grace period
    } else if (this._mirrorHovered && now > this._glanceHoldUntilMs) {
      this._mirrorHovered = false;
    }
  }

  onSelectStart(event) {
    const {button} = this._raycastFromController(event?.target);
    if (button) {
      button.trigger(this.isReducedMotion);
    }
  }

  update() {
    const cam = xb.core?.camera;
    if (!cam) return;

    this._ensureTransparentBackground();

    // Lazy-follow head-lock damping (absorbs walking micro-jitter on XREAL Aura)
    cam.getWorldPosition(this._targetPos);
    cam.getWorldQuaternion(this._targetQuat);
    if (this.isReducedMotion) {
      this.hudRoot.position.copy(this._targetPos);
      this.hudRoot.quaternion.copy(this._targetQuat);
    } else {
      this.hudRoot.position.lerp(this._targetPos, 0.24);
      this.hudRoot.quaternion.slerp(this._targetQuat, 0.2);
    }

    // Smooth slot transition inside Visor Dock mode
    if (this.preferences.windowPosition !== 'world-pin') {
      const slot =
        VISOR_SLOTS[this.preferences.windowPosition] ||
        VISOR_SLOTS['top-center'];
      this._slotTargetPos.set(slot.x, slot.y, slot.z);
      this._slotTargetEuler.set(slot.rotX, slot.rotY, 0);
      this._slotTargetQuat.setFromEuler(this._slotTargetEuler);

      if (this.isReducedMotion) {
        this.mirrorSlotAnchor.position.copy(this._slotTargetPos);
        this.mirrorSlotAnchor.quaternion.copy(this._slotTargetQuat);
      } else {
        this.mirrorSlotAnchor.position.lerp(this._slotTargetPos, 0.2);
        this.mirrorSlotAnchor.quaternion.slerp(this._slotTargetQuat, 0.2);
      }
    }

    // WebXR controller hover + proximity halo check
    const controllers = xb.core?.input?.controllers;
    if (Array.isArray(controllers) && controllers.length) {
      let hitBtn = null;
      let nearMirror = false;
      for (const ctrl of controllers) {
        const res = this._raycastFromController(ctrl);
        if (res.button && !hitBtn) hitBtn = res.button;
        if (res.hitsMirror) nearMirror = true;
      }
      if (hitBtn) this._setHoveredButton(hitBtn);
      this._updateMirrorProximity(nearMirror);
    } else if (
      this._mirrorHovered &&
      performance.now() > this._glanceHoldUntilMs
    ) {
      this._mirrorHovered = false;
    }

    // Glance-to-Expand scale interpolation (200ms smooth transition)
    const targetScale = this.preferences.glanceMode
      ? this._mirrorHovered
        ? 1.06
        : 0.68
      : 1.0;

    if (this.isReducedMotion) {
      this._currentGlanceScale = targetScale;
    } else {
      this._currentGlanceScale +=
        (targetScale - this._currentGlanceScale) * 0.22;
    }
    this.mirrorView.scale.setScalar(this._currentGlanceScale);
  }
}
