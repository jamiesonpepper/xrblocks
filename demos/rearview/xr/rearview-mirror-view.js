/**
 * rearview-mirror-view.js
 * Spatial WebXR rearview video surface optimized for XREAL Aura (Sony
 * Micro-OLED additive see-through optics) and WebXR passthrough headsets:
 * - GPU fragment shader performing true screen-space horizontal mirror flip
 *   (default ON: left-shoulder = left-side) + 0/90/180/270 mount rotation
 * - Optional inward curved arc geometry + rounded-corner Jetpack Glimmer frame
 * - Daylight Contrast Boost for bright ambient environments
 * - Safety-critical >500ms frozen-frame desaturation & high-contrast warning
 *   overlay so a stalled VDO.Ninja WebRTC stream never masquerades as a clear
 *   blind spot
 */

import * as THREE from 'three';

import {
  StreamHealthState,
  computeMirrorTransform,
} from '../services/stream-health-monitor.js';

const SIZE_HEIGHT_METERS = Object.freeze({
  small: 0.165,
  medium: 0.225,
  large: 0.3,
});

const VERTEX_SHADER = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const FRAGMENT_SHADER = /* glsl */ `
  uniform sampler2D uMap;
  uniform float uHasVideo;
  uniform float uMirror;
  uniform int uRotationSteps;
  uniform float uDaylightBoost;
  uniform float uStale;
  uniform vec2 uPanelSize;

  varying vec2 vUv;

  float roundedBoxSdf(vec2 centerPos, vec2 halfSize, float radius) {
    vec2 q = abs(centerPos) - halfSize + radius;
    return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - radius;
  }

  vec2 transformUv(vec2 screenUv) {
    float u1 = mix(screenUv.x, 1.0 - screenUv.x, uMirror);
    float v1 = screenUv.y;
    if (uRotationSteps == 1) {
      return vec2(v1, 1.0 - u1);
    } else if (uRotationSteps == 2) {
      return vec2(1.0 - u1, 1.0 - v1);
    } else if (uRotationSteps == 3) {
      return vec2(1.0 - v1, u1);
    }
    return vec2(u1, v1);
  }

  void main() {
    // Rounded-rectangle clipping in metric panel space so corners stay uniform
    vec2 p = (vUv - 0.5) * uPanelSize;
    vec2 halfSize = uPanelSize * 0.5;
    float cornerRadius = min(halfSize.x, halfSize.y) * 0.11;
    float dist = roundedBoxSdf(p, halfSize, cornerRadius);
    if (dist > 0.0) {
      discard;
    }

    vec3 color = vec3(0.05, 0.06, 0.08);
    float alpha = 0.84;

    if (uHasVideo > 0.5) {
      vec2 sampleUv = clamp(transformUv(vUv), 0.001, 0.999);
      vec4 texel = texture2D(uMap, sampleUv);
      color = texel.rgb;
      alpha = 0.98;

      if (uDaylightBoost > 0.5) {
        // Lift midtones & sharpen contrast for bright outdoor see-through optics
        color = clamp((color - 0.42) * 1.28 + 0.50, 0.0, 1.0);
      }

      if (uStale > 0.5) {
        // Safety-critical frozen-frame treatment: desaturate & dim static frame
        float luma = dot(color, vec3(0.299, 0.587, 0.114));
        color = mix(color, vec3(luma * 0.42), 0.88);
      }
    }

    // Crisp Jetpack Glimmer inner & outer outline stroke inside the SDF edge
    float borderThickness = 0.0036;
    if (dist > -borderThickness) {
      vec3 borderColor = uStale > 0.5
        ? vec3(1.0, 0.72, 0.24)
        : vec3(1.0, 1.0, 1.0);
      color = mix(color, borderColor, 0.95);
      alpha = 1.0;
    }

    gl_FragColor = vec4(color, alpha);
  }
`;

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

export class RearviewMirrorView extends THREE.Group {
  constructor() {
    super();
    this.name = 'RearviewMirrorView';

    this.videoElement = null;
    this.videoTexture = null;
    this._placeholderTexture = new THREE.DataTexture(
      new Uint8Array([14, 16, 20, 255]),
      1,
      1
    );
    this._placeholderTexture.needsUpdate = true;

    this.mirrorHorizontal = true;
    this.rotationDeg = 0;
    this.windowSize = 'medium';
    this.curvedPanel = false;
    this.daylightBoost = false;
    this.healthState = StreamHealthState.IDLE;
    this.isStale = false;
    this.fps = 0;
    this.cameraLabel = '';
    this.videoWidth = 1280;
    this.videoHeight = 720;

    this.panelWidth = 0.4;
    this.panelHeight = SIZE_HEIGHT_METERS.medium;
    this._currentGeometrySignature = '';

    this.uniforms = {
      uMap: {value: this._placeholderTexture},
      uHasVideo: {value: 0.0},
      uMirror: {value: 1.0},
      uRotationSteps: {value: 0},
      uDaylightBoost: {value: 0.0},
      uStale: {value: 0.0},
      uPanelSize: {
        value: new THREE.Vector2(this.panelWidth, this.panelHeight),
      },
    };

    this.material = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: VERTEX_SHADER,
      fragmentShader: FRAGMENT_SHADER,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    this.videoMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      this.material
    );
    this.videoMesh.renderOrder = 1001;
    this.videoMesh.userData.isRearviewMirror = true;
    this.add(this.videoMesh);

    // Top badge bar (MIRROR / RAW, Rotation, Camera & FPS) + Center safety overlay
    this._buildOverlayLayers();
    this._rebuildGeometry();
    this._renderBadge();
    this._renderStateBanner();
  }

  _buildOverlayLayers() {
    this.badgeCanvas = document.createElement('canvas');
    this.badgeCanvas.width = 768;
    this.badgeCanvas.height = 84;
    this.badgeCtx = this.badgeCanvas.getContext('2d');
    this.badgeTexture = new THREE.CanvasTexture(this.badgeCanvas);
    this.badgeTexture.colorSpace = THREE.SRGBColorSpace;

    this.badgeMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(0.32, 0.035),
      new THREE.MeshBasicMaterial({
        map: this.badgeTexture,
        transparent: true,
        depthTest: false,
        depthWrite: false,
      })
    );
    this.badgeMesh.renderOrder = 1002;
    this.add(this.badgeMesh);

    this.bannerCanvas = document.createElement('canvas');
    this.bannerCanvas.width = 768;
    this.bannerCanvas.height = 240;
    this.bannerCtx = this.bannerCanvas.getContext('2d');
    this.bannerTexture = new THREE.CanvasTexture(this.bannerCanvas);
    this.bannerTexture.colorSpace = THREE.SRGBColorSpace;

    this.bannerMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(0.34, 0.106),
      new THREE.MeshBasicMaterial({
        map: this.bannerTexture,
        transparent: true,
        depthTest: false,
        depthWrite: false,
      })
    );
    this.bannerMesh.position.set(0, 0, 0.004);
    this.bannerMesh.renderOrder = 1003;
    this.add(this.bannerMesh);
  }

  /**
   * Binds a live `<video>` element streaming the active VDO.Ninja WebRTC track.
   * @param {HTMLVideoElement|null} videoEl
   * @param {{label?: string}} [meta]
   */
  attachVideoElement(videoEl, meta = {}) {
    if (this.videoTexture) {
      this.videoTexture.dispose();
      this.videoTexture = null;
    }

    this.videoElement = videoEl;
    this.cameraLabel = meta.label || '';

    if (!videoEl) {
      this.uniforms.uMap.value = this._placeholderTexture;
      this.uniforms.uHasVideo.value = 0.0;
      this._renderBadge();
      this._renderStateBanner();
      return;
    }

    const updateDimensions = () => {
      if (videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
        this.videoWidth = videoEl.videoWidth;
        this.videoHeight = videoEl.videoHeight;
        this._rebuildGeometry();
      }
    };

    updateDimensions();
    videoEl.addEventListener('loadedmetadata', updateDimensions);
    videoEl.addEventListener('resize', updateDimensions);

    const tex = new THREE.VideoTexture(videoEl);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;

    this.videoTexture = tex;
    this.uniforms.uMap.value = tex;
    this.uniforms.uHasVideo.value = 1.0;

    this._rebuildGeometry();
    this._renderBadge();
    this._renderStateBanner();
  }

  clearVideo() {
    this.attachVideoElement(null, {label: ''});
  }

  /**
   * Applies user preferences (mirror flip, 90° rotation, size, curve, daylight).
   * @param {Record<string, unknown>} prefs
   */
  applyPreferences(prefs = {}) {
    const prevSignature = `${this.windowSize}|${this.rotationDeg}|${this.curvedPanel}|${this.mirrorHorizontal}|${this.daylightBoost}`;

    if (typeof prefs.mirrorHorizontal === 'boolean') {
      this.mirrorHorizontal = prefs.mirrorHorizontal;
    }
    if (typeof prefs.rotationDeg === 'number') {
      this.rotationDeg = prefs.rotationDeg;
    }
    if (
      typeof prefs.windowSize === 'string' &&
      SIZE_HEIGHT_METERS[prefs.windowSize]
    ) {
      this.windowSize = prefs.windowSize;
    }
    if (typeof prefs.curvedPanel === 'boolean') {
      this.curvedPanel = prefs.curvedPanel;
    }
    if (typeof prefs.daylightBoost === 'boolean') {
      this.daylightBoost = prefs.daylightBoost;
    }

    const xform = computeMirrorTransform({
      mirrorHorizontal: this.mirrorHorizontal,
      rotationDeg: this.rotationDeg,
      videoWidth: this.videoWidth,
      videoHeight: this.videoHeight,
    });

    this.uniforms.uMirror.value = xform.mirrorHorizontal ? 1.0 : 0.0;
    this.uniforms.uRotationSteps.value = xform.quarterTurns;
    this.uniforms.uDaylightBoost.value = this.daylightBoost ? 1.0 : 0.0;

    const nextSignature = `${this.windowSize}|${this.rotationDeg}|${this.curvedPanel}|${this.mirrorHorizontal}|${this.daylightBoost}`;
    if (prevSignature !== nextSignature) {
      this._rebuildGeometry();
      this._renderBadge();
    }
  }

  /**
   * Updates safety health status from `StreamHealthMonitor.evaluate()`.
   * @param {{state: string, isStale: boolean, fps?: number, errorMessage?: string}} health
   */
  setHealthStatus(health) {
    const prevKey = `${this.healthState}|${this.isStale}|${this.fps}`;
    this.healthState = health.state;
    this.isStale = Boolean(health.isStale);
    this.fps = health.fps ?? 0;

    this.uniforms.uStale.value = this.isStale ? 1.0 : 0.0;
    if (this.healthState === StreamHealthState.SHUTTER_PAUSED) {
      this.uniforms.uHasVideo.value = 0.0;
    } else if (this.videoTexture) {
      this.uniforms.uHasVideo.value = 1.0;
    }

    const nextKey = `${this.healthState}|${this.isStale}|${this.fps}`;
    if (prevKey !== nextKey) {
      this._renderBadge();
      this._renderStateBanner();
    }
  }

  _rebuildGeometry() {
    const xform = computeMirrorTransform({
      mirrorHorizontal: this.mirrorHorizontal,
      rotationDeg: this.rotationDeg,
      videoWidth: this.videoWidth,
      videoHeight: this.videoHeight,
    });

    const targetH =
      SIZE_HEIGHT_METERS[this.windowSize] || SIZE_HEIGHT_METERS.medium;
    const clampedAspect = Math.max(
      0.5,
      Math.min(2.4, xform.effectiveAspectRatio)
    );
    const targetW = targetH * clampedAspect;

    const sig = `${targetW.toFixed(4)}x${targetH.toFixed(4)}|curve=${this.curvedPanel}`;
    if (sig === this._currentGeometrySignature) return;
    this._currentGeometrySignature = sig;

    this.panelWidth = targetW;
    this.panelHeight = targetH;
    this.uniforms.uPanelSize.value.set(targetW, targetH);

    this.videoMesh.geometry.dispose();

    if (this.curvedPanel) {
      const thetaLength = 0.42; // Gentle ergonomic inward curve
      const radius = targetW / thetaLength;
      const cyl = new THREE.CylinderGeometry(
        radius,
        radius,
        targetH,
        40,
        1,
        true,
        -thetaLength / 2,
        thetaLength
      );
      cyl.translate(0, 0, -radius);
      // Flip X scale on cylinder UVs via rotation so inner concave face faces viewer
      cyl.rotateY(Math.PI);
      this.videoMesh.geometry = cyl;
    } else {
      this.videoMesh.geometry = new THREE.PlaneGeometry(targetW, targetH, 1, 1);
    }

    // Reposition top header badge right above top edge of mirror
    const badgeW = Math.min(targetW * 0.94, 0.36);
    const badgeH = badgeW * (84 / 768);
    this.badgeMesh.geometry.dispose();
    this.badgeMesh.geometry = new THREE.PlaneGeometry(badgeW, badgeH);
    this.badgeMesh.position.set(0, targetH * 0.5 + badgeH * 0.62, 0.003);

    const bannerW = Math.min(targetW * 0.9, 0.36);
    const bannerH = bannerW * (240 / 768);
    this.bannerMesh.geometry.dispose();
    this.bannerMesh.geometry = new THREE.PlaneGeometry(bannerW, bannerH);
  }

  _renderBadge() {
    const ctx = this.badgeCtx;
    const w = this.badgeCanvas.width;
    const h = this.badgeCanvas.height;
    ctx.clearRect(0, 0, w, h);

    drawRoundRect(ctx, 6, 6, w - 12, h - 12, (h - 12) / 2);
    ctx.fillStyle = 'rgba(12, 14, 18, 0.76)';
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = this.isStale
      ? 'rgba(255, 184, 61, 0.95)'
      : 'rgba(255, 255, 255, 0.82)';
    ctx.stroke();

    const modeTag = this.mirrorHorizontal ? 'MIRROR' : 'RAW';
    const rotTag = this.rotationDeg ? ` · ${this.rotationDeg}°` : '';
    const fpsTag =
      this.healthState === StreamHealthState.LIVE && this.fps > 0
        ? ` · ${this.fps} FPS`
        : '';
    const camShort = this.cameraLabel
      ? ` · ${this.cameraLabel.slice(0, 20)}`
      : '';

    ctx.fillStyle = '#ffffff';
    ctx.font = '700 25px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(
      `REARVIEW [${modeTag}${rotTag}]${fpsTag}${camShort}`,
      w / 2,
      h / 2 + 1
    );

    this.badgeTexture.needsUpdate = true;
  }

  _renderStateBanner() {
    const ctx = this.bannerCtx;
    const w = this.bannerCanvas.width;
    const h = this.bannerCanvas.height;
    ctx.clearRect(0, 0, w, h);

    let title = '';
    let subtitle = '';
    let borderStroke = 'rgba(255, 255, 255, 0.85)';

    if (this.healthState === StreamHealthState.SHUTTER_PAUSED) {
      title = '◼ PRIVACY SHUTTER ON';
      subtitle = 'VDO.Ninja WebRTC stream disconnected';
    } else if (this.healthState === StreamHealthState.DISCONNECTED) {
      title = '⚠ VDO.NINJA DISCONNECTED';
      subtitle = 'Remote publisher or WebRTC peer dropped';
      borderStroke = 'rgba(255, 184, 61, 0.96)';
    } else if (this.isStale) {
      title = '⚠ FEED STALE / FROZEN';
      subtitle = 'No new video frame (>500ms) — do not rely on view';
      borderStroke = 'rgba(255, 184, 61, 0.96)';
    } else if (
      this.healthState === StreamHealthState.WAITING ||
      this.healthState === StreamHealthState.PROMPTING
    ) {
      title = 'WAITING FOR VDO.NINJA...';
      subtitle = 'Keep your VDO.Ninja camera publisher active';
    } else if (
      this.healthState === StreamHealthState.IDLE &&
      !this.videoElement
    ) {
      title = 'ENTER VDO.NINJA LINK';
      subtitle = 'Paste your VDO.Ninja view link on screen';
    } else if (this.healthState === StreamHealthState.ERROR) {
      title = '⚠ STREAM UNAVAILABLE';
      subtitle = 'Check VDO.Ninja view link, ID, or password';
      borderStroke = 'rgba(255, 184, 61, 0.96)';
    }

    if (!title) {
      this.bannerMesh.visible = false;
      this.bannerTexture.needsUpdate = true;
      return;
    }

    this.bannerMesh.visible = true;
    drawRoundRect(ctx, 12, 16, w - 24, h - 32, 28);
    ctx.fillStyle = 'rgba(12, 14, 18, 0.88)';
    ctx.fill();
    ctx.lineWidth = 4.5;
    ctx.strokeStyle = borderStroke;
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.font = '800 33px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(title, w / 2, h / 2 - 22);

    ctx.fillStyle = 'rgba(255, 255, 255, 0.86)';
    ctx.font = '500 23px system-ui, -apple-system, sans-serif';
    ctx.fillText(subtitle, w / 2, h / 2 + 28);

    this.bannerTexture.needsUpdate = true;
  }

  dispose() {
    this.videoMesh.geometry.dispose();
    this.material.dispose();
    this.badgeMesh.geometry.dispose();
    this.badgeMesh.material.dispose();
    this.badgeTexture.dispose();
    this.bannerMesh.geometry.dispose();
    this.bannerMesh.material.dispose();
    this.bannerTexture.dispose();
    this._placeholderTexture.dispose();
    this.videoTexture?.dispose();
  }
}
