/**
 * aurallision-hud.js
 * Unified XR Blocks Script (`xb.Script`) that renders a head-locked peripheral
 * 3D Spatial HUD (top-margin alert banner, lower-margin live caption ribbon,
 * and directional peripheral edge-glow cues) while keeping the central 60%
 * field of view completely unobstructed across WebXR, desktop, and mobile.
 */

import * as THREE from 'three';
import * as xb from 'xrblocks';

const TIER_COLORS = {
  1: { bg: 'rgba(18, 28, 42, 0.86)', border: '#60a5fa', glow: 0x3b82f6, text: '#f8fafc' },
  2: { bg: 'rgba(48, 34, 8, 0.90)', border: '#f59e0b', glow: 0xf59e0b, text: '#fef3c7' },
  3: { bg: 'rgba(68, 12, 18, 0.94)', border: '#ef4444', glow: 0xef4444, text: '#ffffff' },
  offline: { bg: 'rgba(55, 22, 12, 0.92)', border: '#fb923c', glow: 0xf97316, text: '#ffedd5' },
};

const COLORBLIND_TIER_COLORS = {
  1: { bg: 'rgba(14, 26, 48, 0.90)', border: '#56b4e9', glow: 0x56b4e9, text: '#ffffff' },
  2: { bg: 'rgba(42, 34, 6, 0.92)', border: '#e69f00', glow: 0xe69f00, text: '#ffffff' },
  3: { bg: 'rgba(54, 14, 48, 0.95)', border: '#cc79a7', glow: 0xcc79a7, text: '#ffffff' },
  offline: { bg: 'rgba(46, 26, 12, 0.94)', border: '#d55e00', glow: 0xd55e00, text: '#ffffff' },
};

const DIRECTION_ARROW = {
  left: '◀ LEFT',
  right: 'RIGHT ▶',
  front: '▲ AHEAD',
  behind: '▼ BEHIND',
  around: '◈ CHECK AROUND',
  overhead: '▲ OVERHEAD',
  none: '',
};

export class AurallisionSpatialHud extends xb.Script {
  constructor({ onQuickDismiss } = {}) {
    super();
    this.onQuickDismiss = onQuickDismiss || (() => {});

    this.hudRoot = new THREE.Group();
    this.add(this.hudRoot);

    this.profile = null;
    this.currentAlert = null;
    this.alertExpiresAt = 0;
    this.currentCaption = '';
    this.statusState = 'idle';
    this.statusDetail = 'Ready';
    this.reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;

    // Head-lock smoothing vectors
    this._targetPos = new THREE.Vector3();
    this._targetQuat = new THREE.Quaternion();
    this._forward = new THREE.Vector3();

    this._buildTopBanner();
    this._buildCaptionRibbon();
    this._buildEdgeGlows();

    // Hide 3D HUD until Guardian Mode is active or XR session starts
    this.hudRoot.visible = false;
  }

  _palette(tierKey) {
    const useColorblind = this.profile?.visualMode === 'colorblind_safe';
    const map = useColorblind ? COLORBLIND_TIER_COLORS : TIER_COLORS;
    return map[tierKey] || map[1];
  }

  _buildTopBanner() {
    this.topCanvas = document.createElement('canvas');
    this.topCanvas.width = 1024;
    this.topCanvas.height = 180;
    this.topCtx = this.topCanvas.getContext('2d');
    this.topTexture = new THREE.CanvasTexture(this.topCanvas);
    this.topTexture.colorSpace = THREE.SRGBColorSpace;

    const geo = new THREE.PlaneGeometry(0.92, 0.16);
    const mat = new THREE.MeshBasicMaterial({
      map: this.topTexture,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });
    this.topMesh = new THREE.Mesh(geo, mat);
    // Upper peripheral safe zone — leaves center 60% clear
    this.topMesh.position.set(0, 0.34, -1.35);
    this.topMesh.renderOrder = 999;
    this.hudRoot.add(this.topMesh);
  }

  _buildCaptionRibbon() {
    this.capCanvas = document.createElement('canvas');
    this.capCanvas.width = 1024;
    this.capCanvas.height = 150;
    this.capCtx = this.capCanvas.getContext('2d');
    this.capTexture = new THREE.CanvasTexture(this.capCanvas);
    this.capTexture.colorSpace = THREE.SRGBColorSpace;

    const geo = new THREE.PlaneGeometry(0.98, 0.145);
    const mat = new THREE.MeshBasicMaterial({
      map: this.capTexture,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });
    this.capMesh = new THREE.Mesh(geo, mat);
    // Lower peripheral safe zone
    this.capMesh.position.set(0, -0.34, -1.35);
    this.capMesh.renderOrder = 999;
    this.capMesh.visible = false;
    this.hudRoot.add(this.capMesh);
  }

  _buildEdgeGlows() {
    this.edgeMeshes = {};
    const makeGlow = (w, h, x, y) => {
      const geo = new THREE.PlaneGeometry(w, h);
      const mat = new THREE.MeshBasicMaterial({
        color: 0xef4444,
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

    this.edgeMeshes.left = makeGlow(0.045, 0.62, -0.58, 0);
    this.edgeMeshes.right = makeGlow(0.045, 0.62, 0.58, 0);
    this.edgeMeshes.front = makeGlow(0.96, 0.032, 0, 0.44);
    this.edgeMeshes.behind = makeGlow(0.96, 0.032, 0, -0.44);
  }

  setProfile(profile) {
    this.profile = profile;
    this._renderTopBanner();
    this._renderCaptionRibbon();
  }

  setActiveVisible(visible) {
    this.hudRoot.visible = Boolean(visible);
    if (visible) {
      this._renderTopBanner();
      this._renderCaptionRibbon();
    }
  }

  setStatus(status, detail = '') {
    this.statusState = status;
    this.statusDetail = detail;
    this._renderTopBanner();
  }

  showAlert(alert) {
    this.currentAlert = alert;
    const holdMs = alert.tier >= 3 ? 6500 : 5000;
    this.alertExpiresAt = performance.now() + holdMs;
    this._renderTopBanner();
  }

  dismissAlert() {
    this.currentAlert = null;
    this.alertExpiresAt = 0;
    this._clearEdgeGlows();
    this._renderTopBanner();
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

  onSelectStart() {
    if (this.currentAlert) {
      this.dismissAlert();
      this.onQuickDismiss();
    }
  }

  _clearEdgeGlows() {
    for (const mesh of Object.values(this.edgeMeshes)) {
      mesh.material.opacity = 0;
    }
  }

  _renderTopBanner() {
    const ctx = this.topCtx;
    const w = this.topCanvas.width;
    const h = this.topCanvas.height;
    ctx.clearRect(0, 0, w, h);

    if (this.profile && !this.profile.outputs?.visualHud && this.statusState !== 'offline') {
      this.topTexture.needsUpdate = true;
      return;
    }

    const isOffline = this.statusState === 'offline';
    const hasAlert = Boolean(this.currentAlert);
    const tierKey = isOffline ? 'offline' : hasAlert ? this.currentAlert.tier : 1;
    const pal = this._palette(tierKey);

    // Compact status pill when calm, expanded high-contrast banner during alert/offline
    const padX = hasAlert || isOffline ? 16 : 220;
    const boxY = hasAlert || isOffline ? 14 : 46;
    const boxH = hasAlert || isOffline ? h - 28 : 84;
    const boxW = w - padX * 2;

    this._roundRect(ctx, padX, boxY, boxW, boxH, 24);
    ctx.fillStyle = pal.bg;
    ctx.fill();
    ctx.lineWidth = hasAlert && this.currentAlert.tier >= 3 ? 7 : 4;
    ctx.strokeStyle = pal.border;
    ctx.stroke();

    ctx.fillStyle = pal.text;
    ctx.textBaseline = 'middle';

    if (isOffline) {
      ctx.font = '700 34px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('⚠ GUARDIAN OFFLINE — NOT MONITORING', w / 2, h / 2 - 14);
      ctx.font = '500 22px system-ui, sans-serif';
      ctx.fillStyle = '#fed7aa';
      ctx.fillText('Reconnecting automatically...', w / 2, h / 2 + 26);
    } else if (hasAlert) {
      const a = this.currentAlert;
      const dirLabel = DIRECTION_ARROW[a.direction] || '';
      const tierBadge = a.tier >= 3 ? 'CRITICAL' : a.tier === 2 ? 'HEADS-UP' : 'INFO';

      ctx.font = '800 24px system-ui, sans-serif';
      ctx.textAlign = 'left';
      ctx.fillStyle = pal.border;
      ctx.fillText(`${tierBadge}  ${dirLabel}`.trim(), padX + 34, boxY + 40);

      ctx.font = '800 40px system-ui, sans-serif';
      ctx.fillStyle = pal.text;
      ctx.fillText(a.headline.slice(0, 44), padX + 34, boxY + 92);

      if (a.detail) {
        ctx.font = '500 23px system-ui, sans-serif';
        ctx.fillStyle = '#e2e8f0';
        ctx.fillText(a.detail.slice(0, 72), padX + 34, boxY + 132);
      }
    } else {
      const label =
        this.statusState === 'paused'
          ? '● PRIVACY PAUSED'
          : this.statusState === 'active'
            ? '● AURALLISION GUARDIAN ACTIVE'
            : '● AURALLISION STANDBY';
      ctx.font = '700 28px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(label, w / 2, h / 2);
    }

    this.topTexture.needsUpdate = true;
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

    const highContrast =
      this.profile?.visualMode === 'high_contrast' ||
      this.profile?.visualMode === 'large_text';

    this._roundRect(ctx, 20, 14, w - 40, h - 28, 20);
    ctx.fillStyle = highContrast ? 'rgba(0, 0, 0, 0.94)' : 'rgba(12, 16, 26, 0.84)';
    ctx.fill();
    ctx.lineWidth = highContrast ? 4 : 2;
    ctx.strokeStyle = highContrast ? '#facc15' : 'rgba(148, 163, 184, 0.5)';
    ctx.stroke();

    ctx.fillStyle = highContrast ? '#ffffff' : '#f1f5f9';
    ctx.font = this.profile?.visualMode === 'large_text'
      ? '700 34px system-ui, sans-serif'
      : '600 29px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    // Show the latest ~110 characters wrapped across up to 2 clean lines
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

  _roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  update() {
    const cam = xb.core?.camera;
    if (!cam || !this.hudRoot.visible) return;

    // Head-lock gently to camera pose for comfortable reading in WebXR & desktop/mobile viewports
    cam.getWorldPosition(this._targetPos);
    cam.getWorldQuaternion(this._targetQuat);
    this.hudRoot.position.lerp(this._targetPos, 0.25);
    this.hudRoot.quaternion.slerp(this._targetQuat, 0.2);

    // Expire active alert automatically
    const now = performance.now();
    if (this.currentAlert && now > this.alertExpiresAt) {
      this.dismissAlert();
      return;
    }

    // Update peripheral directional edge glows (steady if calmVisuals/reducedMotion)
    this._clearEdgeGlows();
    if (this.currentAlert && this.currentAlert.tier >= 2) {
      const pal = this._palette(this.currentAlert.tier);
      const calm = Boolean(this.profile?.calmVisuals || this.reducedMotion);
      const baseOpacity = this.currentAlert.tier >= 3 ? 0.82 : 0.55;
      const opacity = calm
        ? baseOpacity
        : baseOpacity * (0.65 + 0.35 * Math.sin(now * 0.006));

      const dir = this.currentAlert.direction || 'front';
      const apply = (mesh) => {
        if (!mesh) return;
        mesh.material.color.setHex(pal.glow);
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
