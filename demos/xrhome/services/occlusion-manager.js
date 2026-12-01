/**
 * services/occlusion-manager.js
 * Handles selective line-of-sight occlusion with security pass-through exemptions,
 * proximity-based distant icon conversion (> 3m) for cameras, doorbells, locks, and covers,
 * and fade-in PoV summon / 10s gaze-recession & post-stream auto-return.
 */

import * as THREE from 'three';
import * as xb from 'xrblocks';

const _raycaster = new THREE.Raycaster();
const _scratchCamPos = new THREE.Vector3();
const _scratchCamDir = new THREE.Vector3();
const _scratchCardPos = new THREE.Vector3();
const _scratchDir = new THREE.Vector3();
const _scratchPointerRaycaster = new THREE.Raycaster();
const _scratchPointerMatrix = new THREE.Matrix4();
const _scratchClosestPt = new THREE.Vector3();
const _scratchRayToCard = new THREE.Vector3();
const _scratchTargetScale = new THREE.Vector3();

/**
 * Toggleable runtime debug helper for gaze/icon/fade diagnostics in Chrome DevTools.
 * Set `window.XRHOME_DEBUG_GAZE = false` in DevTools to silence verbose periodic ticks.
 */
function isGazeDebugEnabled() {
    if (typeof window === 'undefined') return false;
    if (window.XRHOME_DEBUG_GAZE === undefined) window.XRHOME_DEBUG_GAZE = true;
    return !!window.XRHOME_DEBUG_GAZE;
}

function gazeDebugLog(tag, message, extra = undefined) {
    if (!isGazeDebugEnabled()) return;
    if (extra !== undefined) {
        console.log(`[GazeDiag:${tag}] ${message}`, extra);
    } else {
        console.log(`[GazeDiag:${tag}] ${message}`);
    }
}

/**
 * Resolves the full UIRenderer mount record for a semantic UI node.
 */
export function getUIMountRecord(target) {
    if (!target) return null;
    const uiRenderer = (typeof xb !== 'undefined' && xb.core) ? xb.core.uiRenderer : (typeof window !== 'undefined' ? window.xb?.core?.uiRenderer : null);
    if (!uiRenderer || !uiRenderer.mounts) return null;

    let record = uiRenderer.mounts.get(target);
    if (!record && target.panel) {
        record = uiRenderer.mounts.get(target.panel);
    }
    if (record) return record;

    for (const [root, rec] of uiRenderer.mounts.entries()) {
        if (root === target || root === target.panel || (target.panel && target.panel === root) || root.parent === target || (target.parent && root === target.parent)) {
            if (rec) return rec;
        }
    }
    return null;
}

/**
 * Applies opacity across an XRBlocks UICard semantic node, its UIKit root mount,
 * and any direct non-collider Three.js meshes so fade-in/fade-out transitions render smoothly.
 */
export function applyOpacityToUIRoot(card, alpha) {
    if (!card) return;
    const clamped = Math.max(0, Math.min(1, Number.isFinite(alpha) ? alpha : 1));
    card._targetOpacity = clamped;

    const panel = card.panel || card;
    if (panel) {
        if (typeof panel.setStyle === 'function') {
            try {
                panel.setStyle({ opacity: clamped });
            } catch (_) {}
        }
        if (typeof panel.setProperties === 'function') {
            try {
                panel.setProperties({ opacity: clamped });
            } catch (_) {}
        }
        if (panel.style && typeof panel.style === 'object') {
            panel.style.opacity = clamped;
        }
    }

    // Also update the underlying @pmndrs/uikit mount root if mounted
    const rec = getUIMountRecord(card);
    const mount = rec?.mount;
    const mountObj = mount?.object || null;
    let appliedViaUIKit = false;

    if (mount?.root && typeof mount.root.setProperties === 'function') {
        try {
            mount.root.setProperties({ opacity: clamped });
            appliedViaUIKit = true;
        } catch (_) {}
    }
    if (!appliedViaUIKit && mount?.component && typeof mount.component.setProperties === 'function') {
        try {
            mount.component.setProperties({ opacity: clamped });
            appliedViaUIKit = true;
        } catch (_) {}
    }
    if (!appliedViaUIKit && mountObj && typeof mountObj.setProperties === 'function') {
        try {
            mountObj.setProperties({ opacity: clamped });
            appliedViaUIKit = true;
        } catch (_) {}
    }
    if (!appliedViaUIKit && mountObj) {
        // Check top-level UIKit containers inside mountObj without double-multiplying nested children
        let foundChildContainer = false;
        for (const child of (mountObj.children || [])) {
            if (child && typeof child.setProperties === 'function') {
                try {
                    child.setProperties({ opacity: clamped });
                    foundChildContainer = true;
                } catch (_) {}
            }
        }
        if (!foundChildContainer) {
            mountObj.traverse((child) => {
                if (!child.isMesh || !child.material) return;
                if (child === card.grabHandle || child === card.distantHitCollider || child === card.iconHitMesh) return;
                const mats = Array.isArray(child.material) ? child.material : [child.material];
                for (const mat of mats) {
                    if (mat && mat.opacity !== undefined) {
                        mat.transparent = true;
                        mat.opacity = clamped;
                    }
                }
            });
        }
    }
}

/**
 * Resolves the physical Three.js mount object created by @pmndrs/uikit for a given semantic UI root.
 * In XRBlocks, UICard and UIElement nodes are virtual descriptors; the actual rendered meshes and
 * materials reside inside xb.core.uiRenderer.mounts or xb.core.uiRenderer.privateRoot ("XR Blocks private UI").
 */
export function getUIMountObject(target) {
    const rec = getUIMountRecord(target);
    return (rec && rec.mount && rec.mount.object) ? rec.mount.object : null;
}

/**
 * Traverses an Object3D subtree and ensures all meshes and materials have depth testing disabled
 * and high renderOrder, so they are never clipped by the WebXR hardware depthMesh or room geometry.
 */
export function applyDepthBypassToUIRoot(root, bypassDepth = true) {
    if (!root) return { meshCount: 0, materialCount: 0, mountFound: false };
    const targetRenderOrder = bypassDepth ? 9999 : 0;
    let meshCount = 0;
    let materialCount = 0;

    const applyToObj = (obj) => {
        if (!obj) return;
        if (obj.renderOrder !== targetRenderOrder) obj.renderOrder = targetRenderOrder;
        obj.traverse((child) => {
            if (child.renderOrder !== targetRenderOrder) {
                child.renderOrder = targetRenderOrder;
            }
            if (child.isMesh) {
                meshCount++;
                if (bypassDepth && !child.userData._depthBypassHooked) {
                    child.userData._depthBypassHooked = true;
                    const origOnBeforeRender = child.onBeforeRender;
                    child.onBeforeRender = function(renderer, scene, camera, geometry, material, group) {
                        if (origOnBeforeRender) origOnBeforeRender.call(this, renderer, scene, camera, geometry, material, group);
                        this.renderOrder = 9999;
                        if (this.material) {
                            const mats = Array.isArray(this.material) ? this.material : [this.material];
                            for (const m of mats) {
                                if (m && (m.depthTest !== false || m.depthWrite !== false)) {
                                    m.depthTest = false;
                                    m.depthWrite = false;
                                }
                            }
                        }
                    };
                }
            }
            if (child.material) {
                const materials = Array.isArray(child.material) ? child.material : [child.material];
                for (const mat of materials) {
                    if (!mat) continue;
                    materialCount++;
                    if (bypassDepth) {
                        if (mat.depthTest !== false || mat.depthWrite !== false) {
                            if (mat._origDepthWrite === undefined) mat._origDepthWrite = mat.depthWrite;
                            mat.depthTest = false;
                            mat.depthWrite = false;
                            mat.needsUpdate = true;
                        }
                    } else {
                        if (mat.depthTest !== true) {
                            mat.depthTest = true;
                            if (mat._origDepthWrite !== undefined) mat.depthWrite = mat._origDepthWrite;
                            mat.needsUpdate = true;
                        }
                    }
                }
            }
        });
    };

    // Apply to semantic root and its panel
    applyToObj(root);
    if (root.panel && root.panel !== root) {
        applyToObj(root.panel);
    }

    // Apply to the ACTUAL rendered Three.js mount object from @pmndrs/uikit
    const mountObj = getUIMountObject(root);
    if (mountObj) {
        applyToObj(mountObj);
    }

    return { meshCount, materialCount, mountFound: !!mountObj };
}

export class OcclusionManager {
    constructor() {
        this.enabled = true;
        this.evaluatedIndex = 0;
        this.batchSize = 4; // Evaluate 4 cards per frame round-robin for 90fps smoothness
        this.summonedCard = null;
        this.summonLookAwayTime = 0;
        this.onSummonStateChanged = null;
        this.blockAllCards = false; // When true, even security pass-through cards (locks, covers, cameras) will be hidden by physical obstacles
        this.isScanning = false; // When true, camera is actively scanning; occlusion is bypassed so all new cards on walls are 100% visible

        // Distant icon & PoV fade-summon configuration
        this.distantIconEnterDistance = 3.0; // > 3.0m converts security cards into a larger distant icon
        this.distantIconExitDistance = 2.75; // < 2.75m restores regular UICard (hysteresis prevents flickering at 3.0m)
        this.summonLookAwayDuration = 10.0;  // 10s gaze recession auto-dismissal
        this.summonMinDistance = 0.60;       // Minimum distance from camera to summon into PoV
        this.summonDistanceFromCam = 0.72;   // Comfortable ergonomic PoV distance
        this.summonFadeOutMs = 180;          // Fade-out of distant icon at anchor
        this.summonFadeInMs = 280;           // Fade-in of UICard in current PoV
        this.returnFadeOutMs = 260;          // Fade-out of UICard from PoV
        this.returnFadeInMs = 240;           // Fade-in of distant icon / anchor card at anchor
        this._lastUpdateTime = 0;
        this._activeCamera = null;
        this._activeFades = new Map();       // Frame-driven fades (WebXR-safe; never relies on window.requestAnimationFrame)
        this._lastGazeDiagLog = 0;
    }

    /**
     * Helper to configure depth testing, polygon offsets, and draw order on a card's meshes.
     * When bypassDepth is true, the card completely ignores the hardware Z-buffer (so ceilings and walls never clip it).
     */
    setCardDepthOcclusion(card, bypassDepth) {
        if (!card) return;
        if (typeof card.enforceDepth === 'function') {
            card.enforceDepth(bypassDepth);
            return;
        }
        applyDepthBypassToUIRoot(card, bypassDepth);
    }

    /**
     * Sets scanning mode. When scanning is active, pauses line-of-sight occlusion
     * and ensures all cards are fully visible for easy placement and setup.
     * When scanning stops, normal depth-mesh occlusion resumes.
     */
    setScanningMode(isScanning, cards = []) {
        this.isScanning = !!isScanning;
        if (cards && cards.length > 0) {
            for (const card of cards) {
                if (!card) continue;
                const isPaired = !!(card.realDevice || card.linkedNodeId || card.isLightingGroup);
                const isLocked = isPaired && (!card.isLightingGroup || card.isPositionLocked);
                const shouldBypass = this.isScanning || !isLocked || card.isSelectingDevice;

                if (shouldBypass) {
                    card.isOccluded = false;
                    card.isPassThroughOccluded = false;
                    card.visible = true;
                    if (card.panel) {
                        card.panel.visible = true;
                    }
                    if (!card._isTransitioningSummon && !card._isTransitioningReturn) {
                        applyOpacityToUIRoot(card, 1.0);
                    }
                    this.setCardDepthOcclusion(card, true);
                }
            }
        }
    }

    /**
     * Determines whether a device domain or category is exempt from line-of-sight occlusion
     * (critical perimeter and security fixtures: locks, covers/garage doors, doorbells, and cameras).
     */
    isSecurityPassThrough(device) {
        if (!device) return false;

        // ONLY operate after a camera, doorbell, lock, or cover is paired! Unpaired cards must remain in place for setup/pairing
        const isPaired = !!(device.realDevice || device.linkedNodeId);
        if (!isPaired) return false;

        const domain = (device.realDevice?.domain || device.category || device.geminiData?.category || '').toLowerCase();
        const id = (device.realDevice?.id || device.realDevice?.entity_id || device.linkedNodeId || '').toLowerCase();
        const cat = (device.category || device.geminiData?.category || '').toLowerCase();
        const label = (device.labelText || device.label || device.originalLabel || device.realDevice?.name || '').toLowerCase();
        const deviceClass = (device.realDevice?.attributes?.device_class || '').toLowerCase();

        // 1. Domain / Category exact checks
        if (domain === 'lock' || domain === 'cover' || domain === 'garage_door' || domain === 'camera' || domain === 'doorbell' ||
            cat === 'lock' || cat === 'cover' || cat === 'garage_door' || cat === 'camera' || cat === 'doorbell') {
            return true;
        }

        // 2. Entity ID prefix checks
        if (id.startsWith('lock.') || id.startsWith('cover.') || id.startsWith('camera.') || id.startsWith('doorbell.')) {
            return true;
        }

        // 3. Substring checks for domains, categories, labels, and device classes
        if (domain.includes('camera') || domain.includes('doorbell') || domain.includes('garage') || domain.includes('cover') || domain.includes('lock')) {
            return true;
        }
        if (cat.includes('camera') || cat.includes('doorbell') || cat.includes('garage') || cat.includes('cover') || cat.includes('lock')) {
            return true;
        }
        if (label.includes('camera') || label.includes('doorbell') || label.includes('cam') ||
            label.includes('garage') || label.includes('cover') || label.includes('lock')) {
            return true;
        }
        if (deviceClass.includes('garage') || deviceClass.includes('door') || deviceClass.includes('lock')) {
            return true;
        }

        // 4. Runtime feature indicators on VirtualLight3D
        if (device.isViewingCamera || device._cameraVideo || device._cameraCanvas) {
            return true;
        }

        return false;
    }

    /**
     * Tests whether a ray (controller pointer or desktop mouse) hits or passes through
     * the trigger area around a security card / distant icon.
     */
    isRayNearSecurityCard(ray, card) {
        if (!ray || !card || !card.visible) return null;

        card.getWorldPosition(_scratchCardPos);
        _scratchRayToCard.copy(_scratchCardPos).sub(ray.origin);
        const along = _scratchRayToCard.dot(ray.direction);
        if (along <= 0.10 || along > 30.0) return null;

        // 1. Direct raycast against enlarged distant hit collider, panel, or rendered UIKit mount
        _scratchPointerRaycaster.ray.copy(ray);
        _scratchPointerRaycaster.near = 0.05;
        _scratchPointerRaycaster.far = 30.0;

        if (card.distantHitCollider && card.distantHitCollider.visible) {
            card.distantHitCollider.updateMatrixWorld(true);
            const colliderHits = _scratchPointerRaycaster.intersectObject(card.distantHitCollider, false);
            if (colliderHits && colliderHits.length > 0) {
                return { hit: true, angleDeg: 0, perpDist: 0, dist: colliderHits[0].distance };
            }
        }

        if (card.panel) {
            const panelHits = _scratchPointerRaycaster.intersectObject(card.panel, true);
            if (panelHits && panelHits.length > 0) {
                return { hit: true, angleDeg: 0, perpDist: 0, dist: panelHits[0].distance };
            }
        }

        const uiMount = getUIMountObject(card);
        if (uiMount) {
            const mountHits = _scratchPointerRaycaster.intersectObject(uiMount, true);
            if (mountHits && mountHits.length > 0) {
                return { hit: true, angleDeg: 0, perpDist: 0, dist: mountHits[0].distance };
            }
        }

        // 2. Generous trigger halo around the icon / card ("the area around one of them")
        ray.closestPointToPoint(_scratchCardPos, _scratchClosestPt);
        const perpDist = _scratchClosestPt.distanceTo(_scratchCardPos);
        const scaleFactor = Math.max(1.0, card.scale ? card.scale.x : 1.0);
        const haloRadius = (card.isDistantIconMode ? 0.44 : 0.28) * scaleFactor;

        const dirNorm = _scratchDir.copy(_scratchRayToCard).normalize();
        const angleDeg = THREE.MathUtils.radToDeg(ray.direction.angleTo(dirNorm));
        const maxAngleDeg = card.isDistantIconMode ? 8.5 : 5.5;

        if (perpDist <= haloRadius || angleDeg <= maxAngleDeg) {
            return { hit: true, angleDeg, perpDist, dist: along };
        }

        return null;
    }

    /**
     * Per-frame evaluation of occlusion, proximity-based distant icon conversion,
     * gaze/pointer area triggering, and 10s gaze-recession dismissal.
     */
    update(camera, cards = [], occludingMesh = null, delta = 0.016, controllers = []) {
        if (!this.enabled || !camera || !cards || cards.length === 0) return;

        // Compute true wall-clock dt so 10s look-away & dwell timers are exact across 60/72/90/120Hz displays
        const now = performance.now();
        let dt = delta;
        if (this._lastUpdateTime > 0) {
            dt = Math.min(0.1, Math.max(0.001, (now - this._lastUpdateTime) / 1000));
        }
        this._lastUpdateTime = now;
        this._activeCamera = camera;

        // 0. Advance all active WebXR-safe fade animations on the XRSession frame loop
        this._stepActiveFades(now);

        camera.getWorldPosition(_scratchCamPos);
        camera.getWorldDirection(_scratchCamDir);

        // Periodic DevConsole Diagnostic Heartbeat (every 5 seconds)
        this._lastDiagLog = (this._lastDiagLog || 0) + dt;
        if (this._lastDiagLog >= 5.0) {
            this._lastDiagLog = 0;
            const dm = (typeof xb !== 'undefined' && xb.core?.depth?.depthMesh) ? xb.core.depth.depthMesh : null;
            const dmActive = dm ? (dm.visible && dm.material?.depthWrite) : false;
            const mounts = (typeof xb !== 'undefined' && xb.core?.uiRenderer?.mounts) ? xb.core.uiRenderer.mounts.size : 0;
            const unpairedCards = cards.filter(c => !c.realDevice && !c.linkedNodeId && !c.isLightingGroup).length;
            const distantIcons = cards.filter(c => c && c.isDistantIconMode).length;
            console.log(`[OcclusionDiag:Heartbeat] DepthMesh: ${dmActive ? 'ACTIVE (Hardware Z-buffer occluding)' : 'BYPASSED'} | UI Mounts: ${mounts} | Cards: ${cards.length} (${unpairedCards} unpaired, ${distantIcons} distant icons, ${this._activeFades.size} active fades) | Helpers: window.dumpGazeState(), window.dumpScanState(), window.dumpOcclusionState()`);
        }

        // 1. Every frame: separate cards into Unpaired/Unlocked (bypass depth test every frame) and Paired
        const pairedCardsToTest = [];
        const pairedSecurityCards = [];

        for (const card of cards) {
            if (!card) continue;
            // Reset per-frame trigger hover flag before gaze/pointer checks
            card._isTriggerAreaActive = false;

            const isPaired = !!(card.realDevice || card.linkedNodeId || card.isLightingGroup);
            const isLocked = isPaired && (!card.isLightingGroup || card.isPositionLocked);
            const isBypassed = this.isScanning || !isLocked || card.isSelectingDevice || card.isSummonedToFoV || card.isDragging;

            if (isBypassed) {
                // UNPAIRED / UNLOCKED / SUMMONED: NEVER occluded by depth mesh, ceilings, or walls
                card.isOccluded = false;
                card.isPassThroughOccluded = false;
                card.visible = true;
                if (card.panel) card.panel.visible = true;
                this.setCardDepthOcclusion(card, true);
            } else {
                pairedCardsToTest.push(card);
            }

            // Always track paired, non-selecting, non-dragging security devices for distant-icon & gaze/pointer summon
            // (even if scanning happens to be left enabled)
            if (isLocked && !card.isSelectingDevice && !card.isDragging && this.isSecurityPassThrough(card)) {
                pairedSecurityCards.push(card);
            }
        }

        // 2. Check gaze trigger in the area around distant pass-through cards (Locks, Covers, Cameras, Doorbells)
        this._updateGazeSummon(camera, pairedSecurityCards, dt);

        // 3. Check controller/mouse pointer trigger in the area around distant pass-through cards
        this._updatePointerSummon(camera, pairedSecurityCards, controllers, dt);

        // 4. Update proximity-based distant icon conversion (> 3m -> larger icon, <= 2.75m -> normal card) & scaling
        this._updateDistantIconMode(camera, pairedSecurityCards, dt);

        // Periodic verbose gaze diagnostic tick (every 2 seconds when XRHOME_DEBUG_GAZE is enabled)
        this._lastGazeDiagLog = (this._lastGazeDiagLog || 0) + dt;
        if (this._lastGazeDiagLog >= 2.0 && isGazeDebugEnabled()) {
            this._lastGazeDiagLog = 0;
            const secSummary = pairedSecurityCards.map((c) => {
                c.getWorldPosition(_scratchCardPos);
                const d = _scratchCamPos.distanceTo(_scratchCardPos);
                _scratchDir.copy(_scratchCardPos).sub(_scratchCamPos).normalize();
                const ang = THREE.MathUtils.radToDeg(_scratchCamDir.angleTo(_scratchDir));
                const cdLeft = c._summonCooldownUntil ? Math.max(0, Math.round(c._summonCooldownUntil - now)) : 0;
                return `${c.labelText || c.realDevice?.id}: dist=${d.toFixed(2)}m ang=${ang.toFixed(1)}° icon=${!!c.isDistantIconMode} summoned=${!!c.isSummonedToFoV} dwell=${(c._gazeDwellTime || 0).toFixed(2)}s/${(c._pointerDwellTime || 0).toFixed(2)}s alpha=${(c._targetOpacity ?? 1).toFixed(2)} scale=${(c.scale?.x ?? 1).toFixed(2)} cd=${cdLeft}ms`;
            });
            const summonedInfo = this.summonedCard
                ? `summoned='${this.summonedCard.labelText}' lookAway=${this.summonLookAwayTime.toFixed(1)}s/${this.summonLookAwayDuration}s`
                : 'summoned=none';
            console.log(
                `[GazeDiag:Tick] xr=${!!(typeof xb !== 'undefined' && xb.renderer?.xr?.isPresenting)} scan=${this.isScanning} camPos=(${_scratchCamPos.x.toFixed(2)},${_scratchCamPos.y.toFixed(2)},${_scratchCamPos.z.toFixed(2)}) camDir=(${_scratchCamDir.x.toFixed(2)},${_scratchCamDir.y.toFixed(2)},${_scratchCamDir.z.toFixed(2)}) fades=${this._activeFades.size} ${summonedInfo} | securityCards(${pairedSecurityCards.length}/${cards.length}): ${secSummary.length ? secSummary.join(' || ') : 'NONE (pair a camera/doorbell/lock/cover first)'}`
            );
        }

        // 5. Check summoned card 10-second gaze recession auto-dismissal
        if (this.summonedCard) {
            const summoned = this.summonedCard;
            if (summoned._isTransitioningSummon || summoned._isTransitioningReturn) {
                this.summonLookAwayTime = 0;
            } else {
                summoned.getWorldPosition(_scratchCardPos);
                _scratchDir.copy(_scratchCardPos).sub(_scratchCamPos).normalize();
                const angleDeg = THREE.MathUtils.radToDeg(_scratchCamDir.angleTo(_scratchDir));

                // Pause recession while user is looking at card, pointing at it, or entering a PIN on the keypad
                let isEngaged = (angleDeg <= 35.0);

                if (!isEngaged && typeof window !== 'undefined' && window.keypad && window.keypad.visible) {
                    isEngaged = true;
                }

                if (!isEngaged && controllers && controllers.length > 0) {
                    for (const ctrl of controllers) {
                        if (!ctrl) continue;
                        _scratchPointerRaycaster.ray.origin.setFromMatrixPosition(ctrl.matrixWorld);
                        _scratchPointerMatrix.identity().extractRotation(ctrl.matrixWorld);
                        _scratchPointerRaycaster.ray.direction.set(0, 0, -1).applyMatrix4(_scratchPointerMatrix).normalize();
                        if (this.isRayNearSecurityCard(_scratchPointerRaycaster.ray, summoned)) {
                            isEngaged = true;
                            break;
                        }
                    }
                }

                if (!isEngaged && typeof xb !== 'undefined' && xb.user && typeof xb.user.isPointingAt === 'function') {
                    try {
                        if (xb.user.isPointingAt(summoned) || (summoned.panel && xb.user.isPointingAt(summoned.panel))) {
                            isEngaged = true;
                        }
                    } catch (_) {}
                }

                if (isEngaged) {
                    this.summonLookAwayTime = 0;
                } else {
                    this.summonLookAwayTime += dt;
                    if (this.summonLookAwayTime >= this.summonLookAwayDuration) {
                        this.summonLookAwayTime = 0;
                        this.returnSummonedCard(summoned, camera);
                    }
                }
            }
        }

        // 6. Staggered line-of-sight occlusion evaluation for PAIRED devices (bypassed during active scanning)
        if (!this.isScanning && pairedCardsToTest.length > 0) {
            const count = pairedCardsToTest.length;
            const meshes = [];
            if (occludingMesh) {
                if (Array.isArray(occludingMesh)) meshes.push(...occludingMesh);
                else meshes.push(occludingMesh);
            }
            for (const mesh of meshes) {
                if (mesh && mesh.geometry) {
                    mesh.geometry.computeBoundingSphere();
                }
            }

            const batch = Math.min(this.batchSize, count);
            for (let i = 0; i < batch; i++) {
                const idx = (this.evaluatedIndex + i) % count;
                const card = pairedCardsToTest[idx];
                if (!card || card.isSummonedToFoV) continue;

                this._evaluateCardOcclusion(camera, card, meshes);
            }

            this.evaluatedIndex = (this.evaluatedIndex + batch) % count;
        }
    }

    /**
     * Converts paired cameras, doorbells, locks, and covers into a larger, easier-to-identify icon
     * when the user is more than 3 metres away, and restores the normal UICard when closer.
     */
    _updateDistantIconMode(camera, cards, dt) {
        const scaleLerp = 1 - Math.exp(-10 * dt);

        for (const card of cards) {
            if (!card || card.isSummonedToFoV || card._isTransitioningSummon || card._isTransitioningReturn) continue;

            const isSecurity = this.isSecurityPassThrough(card);
            if (!isSecurity) {
                if (card.isDistantIconMode) {
                    card.isDistantIconMode = false;
                    card.scale.set(1, 1, 1);
                    if (card.rebuildPanel) card.rebuildPanel();
                }
                continue;
            }

            card.getWorldPosition(_scratchCardPos);
            const dist = _scratchCamPos.distanceTo(_scratchCardPos);

            if (!card.isDistantIconMode && dist > this.distantIconEnterDistance) {
                this._transitionDistantIconMode(card, true, dist);
            } else if (card.isDistantIconMode && dist < this.distantIconExitDistance) {
                this._transitionDistantIconMode(card, false, dist);
            } else {
                card._hasInitializedDistantState = true;
            }

            // Smooth distance-compensated scaling so distant icons stay large & easy to spot/trigger from across the home
            if (card.isDistantIconMode) {
                const distScale = THREE.MathUtils.clamp(dist / this.distantIconEnterDistance, 1.0, 2.0);
                const hoverBoost = card._isTriggerAreaActive ? 1.08 : 1.0;
                const targetS = distScale * hoverBoost;
                _scratchTargetScale.set(targetS, targetS, targetS);
                card.scale.lerp(_scratchTargetScale, scaleLerp);

                // Keep distant security icons clearly visible through walls/rooms unless blockAllCards is enabled
                if (!this.blockAllCards) {
                    this.setCardDepthOcclusion(card, true);
                }
            } else if (Math.abs(card.scale.x - 1.0) > 0.002) {
                _scratchTargetScale.set(1, 1, 1);
                card.scale.lerp(_scratchTargetScale, scaleLerp);
                if (Math.abs(card.scale.x - 1.0) <= 0.002) {
                    card.scale.set(1, 1, 1);
                }
            }
        }
    }

    /**
     * Smoothly fades between distant icon representation and standard anchor UICard when crossing 3m.
     */
    _transitionDistantIconMode(card, toDistantIcon, dist) {
        if (!card || card.isSummonedToFoV || card._isTransitioningSummon || card._isTransitioningReturn || card._isTransitioningDistantMode) return;
        if (card.isDistantIconMode === toDistantIcon) return;

        gazeDebugLog('DistantIcon', `${card.labelText || card.realDevice?.id} -> ${toDistantIcon ? 'DISTANT_ICON' : 'ANCHOR_CARD'} (dist=${dist.toFixed(2)}m, init=${!!card._hasInitializedDistantState})`);

        // If the card was never rendered yet or is far at startup, switch immediately and fade in
        if (!card._hasInitializedDistantState) {
            card._hasInitializedDistantState = true;
            card.isDistantIconMode = toDistantIcon;
            if (toDistantIcon) {
                const s = THREE.MathUtils.clamp(dist / this.distantIconEnterDistance, 1.0, 2.0);
                card.scale.set(s, s, s);
                card.isProximityExpanded = false;
                card.isCondensed = true;
            } else {
                card.scale.set(1, 1, 1);
            }
            card._targetOpacity = 1.0;
            if (card.rebuildPanel) card.rebuildPanel();
            return;
        }

        card._hasInitializedDistantState = true;
        card._isTransitioningDistantMode = true;

        this._fadeCard(card, card._targetOpacity ?? 1.0, 0.0, 140, {
            hideOnComplete: false,
            onComplete: () => {
                card._isTransitioningDistantMode = false;
                if (card.isSummonedToFoV || card._isTransitioningSummon || card._isTransitioningReturn) return;

                card.isDistantIconMode = toDistantIcon;
                if (toDistantIcon) {
                    const s = THREE.MathUtils.clamp(dist / this.distantIconEnterDistance, 1.0, 2.0);
                    card.scale.set(s, s, s);
                    card.isProximityExpanded = false;
                    card.isCondensed = true;
                } else {
                    card.scale.set(1, 1, 1);
                }

                card._targetOpacity = 0.0;
                if (card.rebuildPanel) card.rebuildPanel();
                this._fadeCard(card, 0.0, 1.0, 180);
            }
        });
    }

    /**
     * Evaluates line of sight between camera and a paired, locked card.
     */
    _evaluateCardOcclusion(camera, card, occludingMeshes) {
        const isSecurity = this.isSecurityPassThrough(card);
        card.isPassThrough = isSecurity;

        // If card has no panel, skip
        if (!card.panel) return;

        card.getWorldPosition(_scratchCardPos);
        const distToCard = _scratchCamPos.distanceTo(_scratchCardPos);

        // Distant security icons (> 3m) remain unoccluded beacons unless blockAllCards is active
        if (isSecurity && card.isDistantIconMode && !this.blockAllCards) {
            card.isOccluded = false;
            card.visible = true;
            if (card.panel) card.panel.visible = true;
            this.setCardDepthOcclusion(card, true);
            return;
        }

        // Skip LOS raycast if within arm's reach (< 0.80m) or no occluding meshes
        if (distToCard < 0.80 || occludingMeshes.length === 0) {
            card.isOccluded = false;
            card.isPassThroughOccluded = false;
            card.visible = true;
            if (card.panel) card.panel.visible = true;
            this.setCardDepthOcclusion(card, false);
            return;
        }

        _scratchDir.copy(_scratchCardPos).sub(_scratchCamPos).normalize();
        _raycaster.set(_scratchCamPos, _scratchDir);
        _raycaster.near = 0.1;
        _raycaster.far = distToCard;

        let hits = [];
        for (const mesh of occludingMeshes) {
            if (!mesh) continue;
            mesh.updateMatrixWorld(true);
            const wasVis = mesh.visible;
            mesh.visible = true; // Ensure raycaster tests geometry even when debug material is invisible
            if (mesh.material) {
                mesh.material.side = THREE.DoubleSide;
            }
            if (mesh.geometry) {
                mesh.geometry.computeBoundingSphere();
            }
            const mHits = _raycaster.intersectObject(mesh, true);
            mesh.visible = wasVis;
            if (mHits && mHits.length > 0) {
                hits.push(...mHits);
            }
        }
        if (hits.length > 1) {
            hits.sort((a, b) => a.distance - b.distance);
        }
        // Obstacle blockage test: must be blocked significantly before card (> 15cm) to avoid self-intersection with mounting surface
        const isBlocked = hits.length > 0 && hits[0].distance < (distToCard - 0.15);

        if (isSecurity && !this.blockAllCards) {
            // SECURITY PASS-THROUGH: Keep locks, covers, doorbells, and cameras visible as beacons through walls
            card.isOccluded = false;
            card.isPassThroughOccluded = isBlocked;
            card.visible = true;
            if (card.panel) card.panel.visible = true;
            this._applySecurityBeaconVisual(card, isBlocked);
        } else {
            // STANDARD DEVICE (or blockAllCards mode): Hardware Z-buffer handles physical occlusion
            card.isPassThroughOccluded = false;
            card.isOccluded = isBlocked;
            card.visible = true; // Kept in scene graph so WebGL Z-buffer physically clips pixels behind real objects
            if (card.panel) card.panel.visible = true;
            this.setCardDepthOcclusion(card, false);
        }
    }

    /**
     * Checks if the user is gazing at the area around a distant security pass-through icon/card
     * (Camera, Doorbell, Lock, Cover). Picks the closest angular match and fades the UICard into PoV.
     */
    _updateGazeSummon(camera, cards, delta) {
        const now = performance.now();
        let bestCard = null;
        let bestAngle = Infinity;

        for (const card of cards) {
            if (!card || card.isSummonedToFoV || card._isTransitioningSummon || card._isTransitioningReturn || !card.visible) continue;
            if (!this.isSecurityPassThrough(card)) continue;

            // Block gaze dwell during post-return cooldown
            if (card._summonCooldownUntil && now < card._summonCooldownUntil) {
                card._gazeDwellTime = 0;
                continue;
            }

            // Clean up any old dwell indicator ring if present
            if (card._dwellIndicator) {
                card.remove(card._dwellIndicator);
                card._dwellIndicator.geometry?.dispose();
                card._dwellIndicator.material?.dispose();
                card._dwellIndicator = null;
            }

            card.getWorldPosition(_scratchCardPos);
            const dist = _scratchCamPos.distanceTo(_scratchCardPos);
            // If already at near touch distance (<= 0.60m), no need to summon closer
            if (dist <= this.summonMinDistance) {
                card._gazeDwellTime = 0;
                continue;
            }

            _scratchDir.copy(_scratchCardPos).sub(_scratchCamPos).normalize();
            const angleDeg = THREE.MathUtils.radToDeg(_scratchCamDir.angleTo(_scratchDir));

            // Generous trigger cone around distant icons (14°), tighter cone (10°) for closer cards
            const coneDeg = card.isDistantIconMode ? 14.0 : 10.0;
            if (angleDeg < coneDeg && angleDeg < bestAngle) {
                bestAngle = angleDeg;
                bestCard = card;
            }
        }

        for (const card of cards) {
            if (!card || card.isSummonedToFoV || !this.isSecurityPassThrough(card)) continue;

            if (card === bestCard) {
                card._isTriggerAreaActive = true;
                const prevDwell = card._gazeDwellTime || 0;
                card._gazeDwellTime = prevDwell + delta;
                if (prevDwell === 0) {
                    gazeDebugLog('GazeStart', `Gaze entered trigger area for '${card.labelText}' (angle=${bestAngle.toFixed(1)}°, icon=${!!card.isDistantIconMode})`);
                }

                // Fade UICard into current PoV after ~0.40s sustained gaze in the trigger area
                if (card._gazeDwellTime >= 0.40) {
                    gazeDebugLog('GazeTrigger', `Gaze dwell reached 0.40s -> summoning '${card.labelText}' (angle=${bestAngle.toFixed(1)}°)`);
                    card._gazeDwellTime = 0;
                    this.summonCardToFoV(card, camera);
                }
            } else if (card._gazeDwellTime > 0) {
                card._gazeDwellTime = Math.max(0, card._gazeDwellTime - delta * 2.5);
            }
        }
    }

    /**
     * Checks if a controller pointer or mouse ray is aimed at the area around a distant security icon/card.
     * When aimed in the trigger area for ~0.25s, fades the UICard into the user's current PoV.
     */
    _updatePointerSummon(camera, cards, controllers, delta) {
        const now = performance.now();
        let bestCard = null;
        let bestScore = Infinity;

        for (const card of cards) {
            if (!card || card.isSummonedToFoV || card._isTransitioningSummon || card._isTransitioningReturn || !card.visible || !card.panel) continue;
            if (!this.isSecurityPassThrough(card)) continue;

            // Block pointer dwell during post-return cooldown
            if (card._summonCooldownUntil && now < card._summonCooldownUntil) {
                card._pointerDwellTime = 0;
                continue;
            }

            card.getWorldPosition(_scratchCardPos);
            const dist = _scratchCamPos.distanceTo(_scratchCardPos);
            if (dist <= this.summonMinDistance) {
                card._pointerDwellTime = 0;
                continue;
            }

            let match = null;

            // 1. Check WebXR controllers (direct hit + generous area halo around icon)
            if (controllers && controllers.length > 0) {
                for (const ctrl of controllers) {
                    if (!ctrl) continue;
                    _scratchPointerRaycaster.ray.origin.setFromMatrixPosition(ctrl.matrixWorld);
                    _scratchPointerMatrix.identity().extractRotation(ctrl.matrixWorld);
                    _scratchPointerRaycaster.ray.direction.set(0, 0, -1).applyMatrix4(_scratchPointerMatrix).normalize();

                    const res = this.isRayNearSecurityCard(_scratchPointerRaycaster.ray, card);
                    if (res && (!match || res.angleDeg < match.angleDeg)) {
                        match = res;
                    }
                }
            }

            // 2. Check desktop / mouse user pointing
            if (!match && typeof xb !== 'undefined' && xb.user && typeof xb.user.isPointingAt === 'function') {
                try {
                    if (xb.user.isPointingAt(card) || xb.user.isPointingAt(card.panel)) {
                        match = { hit: true, angleDeg: 0, perpDist: 0, dist };
                    }
                } catch (_) {}
            }

            if (match && match.angleDeg < bestScore) {
                bestScore = match.angleDeg;
                bestCard = card;
            }
        }

        for (const card of cards) {
            if (!card || card.isSummonedToFoV || !this.isSecurityPassThrough(card)) continue;

            if (card === bestCard) {
                card._isTriggerAreaActive = true;
                const prevDwell = card._pointerDwellTime || 0;
                card._pointerDwellTime = prevDwell + delta;
                if (prevDwell === 0) {
                    gazeDebugLog('PointerStart', `Pointer entered trigger area for '${card.labelText}' (angle=${bestScore.toFixed(1)}°, icon=${!!card.isDistantIconMode})`);
                }
                if (card._pointerDwellTime >= 0.25) { // 250ms intentional pointer aim in trigger area
                    gazeDebugLog('PointerTrigger', `Pointer dwell reached 0.25s -> summoning '${card.labelText}'`);
                    card._pointerDwellTime = 0;
                    this.summonCardToFoV(card, camera);
                }
            } else if (card._pointerDwellTime > 0) {
                card._pointerDwellTime = Math.max(0, card._pointerDwellTime - delta * 2.5);
            }
        }
    }

    /**
     * Smoothly fades out a security icon/card at its physical anchor and fades the full UICard
     * into view in the user's current PoV (no fly-in motion).
     */
    summonCardToFoV(card, camera) {
        if (!card || card.isSummonedToFoV || card._isTransitioningSummon || !this.isSecurityPassThrough(card)) {
            gazeDebugLog('SummonSkip', `Skipped summon for '${card?.labelText || 'unknown'}'`, {
                isSummoned: !!card?.isSummonedToFoV,
                isTransitioning: !!card?._isTransitioningSummon,
                isSecurity: this.isSecurityPassThrough(card)
            });
            return;
        }

        // Block summon if within cooldown period after Return to Anchor
        const now = performance.now();
        if (card._summonCooldownUntil && now < card._summonCooldownUntil) {
            gazeDebugLog('SummonCooldown', `Blocked summon for '${card.labelText}' (${Math.round(card._summonCooldownUntil - now)}ms remaining)`);
            return;
        }

        gazeDebugLog('SummonPhase1', `Starting anchor fade-out for '${card.labelText}' (fromIcon=${!!card.isDistantIconMode})`);

        // If another card was summoned, smoothly return it first
        if (this.summonedCard && this.summonedCard !== card) {
            this.returnSummonedCard(this.summonedCard, camera);
        }

        // Clean up any lingering ring or indicator
        if (card._dwellIndicator) {
            card.remove(card._dwellIndicator);
            card._dwellIndicator.geometry?.dispose();
            card._dwellIndicator.material?.dispose();
            card._dwellIndicator = null;
        }

        // Store original physical anchor pose if not already saved
        if (!card._originalAnchorPos) {
            card._originalAnchorPos = card.position.clone();
            card._originalAnchorQuat = card.quaternion.clone();
        }

        card._isTransitioningSummon = true;
        card._isTransitioningReturn = false;
        card._isTransitioningDistantMode = false;
        card._gazeDwellTime = 0;
        card._pointerDwellTime = 0;
        const activeCam = camera || this._activeCamera;

        const mountInCurrentPoV = () => {
            // Re-sample the user's CURRENT PoV right before fading in
            if (activeCam && activeCam.getWorldPosition) {
                activeCam.getWorldPosition(_scratchCamPos);
                activeCam.getWorldDirection(_scratchCamDir);
            }

            const targetPos = _scratchCamPos.clone().add(_scratchCamDir.clone().multiplyScalar(this.summonDistanceFromCam));
            // Keep centered comfortably in the user's current PoV within natural height bounds
            targetPos.y = THREE.MathUtils.clamp(targetPos.y - 0.04, 0.85, _scratchCamPos.y + 0.35);

            gazeDebugLog('SummonPhase2', `Mounting '${card.labelText}' in current PoV at (${targetPos.x.toFixed(2)}, ${targetPos.y.toFixed(2)}, ${targetPos.z.toFixed(2)}) and fading in`);

            card.position.copy(targetPos);
            card.scale.set(1, 1, 1);
            card.lookAt(_scratchCamPos);
            card.updateMatrixWorld(true);

            card.isSummonedToFoV = true;
            card.isDistantIconMode = false;
            card.isCondensed = false;
            card.isProximityExpanded = true;
            this.summonedCard = card;
            this.summonLookAwayTime = 0;

            // Spawn newly built UICard at opacity 0 so it fades smoothly into PoV with zero flash
            card._targetOpacity = 0.0;
            if (card.rebuildPanel) card.rebuildPanel();
            this.setCardDepthOcclusion(card, true);

            this._fadeCard(card, 0.0, 1.0, this.summonFadeInMs, {
                scaleFrom: 0.94,
                scaleTo: 1.0,
                onComplete: () => {
                    card._isTransitioningSummon = false;
                    gazeDebugLog('SummonComplete', `'${card.labelText}' fully faded into PoV (alpha=1.0)`);
                }
            });

            if (this.onSummonStateChanged) this.onSummonStateChanged(card, true);
        };

        // Phase 1: Fade out the distant icon / anchor card in place (no fly-in)
        this._fadeCard(card, card._targetOpacity ?? 1.0, 0.0, this.summonFadeOutMs, {
            scaleFrom: 1.0,
            scaleTo: 0.92,
            hideOnComplete: false,
            onComplete: mountInCurrentPoV
        });
    }

    /**
     * Smoothly fades out a summoned security UICard from PoV and returns it to its physical 3D anchor,
     * converting back to the larger distant icon when the user is more than 3 metres away.
     */
    returnSummonedCard(card, camera = null, options = {}) {
        if (!card || (!card.isSummonedToFoV && !card._isTransitioningSummon) || card._isTransitioningReturn) return;

        gazeDebugLog('ReturnPhase1', `Fading out summoned '${card.labelText}' from PoV (immediate=${!!options.immediate})`);

        // Enact a 2.5-second cooldown so gaze or pointer doesn't re-trigger summon immediately
        card._summonCooldownUntil = performance.now() + 2500;
        card._gazeDwellTime = 0;
        card._pointerDwellTime = 0;
        card._gazeFocusStartTime = null;
        card._lastGazeLostTime = null;
        card._isTransitioningSummon = false;
        card._isTransitioningReturn = true;
        card._isTransitioningDistantMode = false;

        // Stop any active camera stream cleanly without recursing back into returnSummonedCard
        if (card.isViewingCamera && typeof card.stopCameraStream === 'function') {
            card.stopCameraStream({ skipReturn: true });
        }

        const activeCam = camera || this._activeCamera;

        const restoreAtAnchor = () => {
            if (card._originalAnchorPos) {
                card.position.copy(card._originalAnchorPos);
                card.quaternion.copy(card._originalAnchorQuat);
                card.updateMatrixWorld(true);
            }

            card.isSummonedToFoV = false;
            card.isProximityExpanded = false;
            card.isCondensed = true;
            if (this.summonedCard === card) {
                this.summonedCard = null;
            }
            this.summonLookAwayTime = 0;

            // Check distance to physical anchor: convert back to large distant icon when > 3m away
            let distToAnchor = 0;
            if (activeCam && activeCam.getWorldPosition) {
                activeCam.getWorldPosition(_scratchCamPos);
                card.getWorldPosition(_scratchCardPos);
                distToAnchor = _scratchCamPos.distanceTo(_scratchCardPos);
            }

            const shouldBeDistantIcon = this.isSecurityPassThrough(card) && (distToAnchor > this.distantIconEnterDistance);
            card.isDistantIconMode = shouldBeDistantIcon;
            card._hasInitializedDistantState = true;

            if (shouldBeDistantIcon) {
                const iconScale = THREE.MathUtils.clamp(distToAnchor / this.distantIconEnterDistance, 1.0, 2.0);
                card.scale.set(iconScale, iconScale, iconScale);
            } else {
                card.scale.set(1, 1, 1);
            }

            gazeDebugLog('ReturnPhase2', `Restored '${card.labelText}' at anchor (dist=${distToAnchor.toFixed(2)}m -> ${shouldBeDistantIcon ? 'DISTANT_ICON' : 'ANCHOR_CARD'})`);

            // Build anchor icon / card at opacity 0 and smoothly fade it back in
            card._targetOpacity = 0.0;
            if (card.rebuildPanel) card.rebuildPanel();
            if (shouldBeDistantIcon && !this.blockAllCards) {
                this.setCardDepthOcclusion(card, true);
            }

            if (options.immediate) {
                applyOpacityToUIRoot(card, 1.0);
                if (card.panel) card.panel.scale.set(1, 1, 1);
                card._isTransitioningReturn = false;
            } else {
                this._fadeCard(card, 0.0, 1.0, this.returnFadeInMs, {
                    scaleFrom: 0.92,
                    scaleTo: 1.0,
                    onComplete: () => {
                        card._isTransitioningReturn = false;
                        gazeDebugLog('ReturnComplete', `'${card.labelText}' fade-in complete at anchor`);
                    }
                });
            }

            if (this.onSummonStateChanged) this.onSummonStateChanged(card, false);
        };

        if (options.immediate) {
            restoreAtAnchor();
            return;
        }

        // Phase 1: Smoothly fade out the UICard from current PoV
        this._fadeCard(card, card._targetOpacity ?? 1.0, 0.0, this.returnFadeOutMs, {
            scaleFrom: 1.0,
            scaleTo: 0.94,
            hideOnComplete: false,
            onComplete: restoreAtAnchor
        });
    }

    /**
     * Schedules a WebXR-safe fade animation driven by OcclusionManager.update() (the XRSession frame loop)
     * rather than window.requestAnimationFrame (which browsers pause during immersive WebXR sessions).
     */
    _fadeCard(card, fromAlpha, toAlpha, duration = 220, options = {}) {
        if (!card) return;
        const {
            scaleFrom = null,
            scaleTo = null,
            hideOnComplete = false,
            onComplete = null
        } = options;

        const token = (card._fadeToken || 0) + 1;
        card._fadeToken = token;

        card.visible = true;
        if (card.panel) {
            card.panel.visible = true;
            if (scaleFrom !== null) {
                card.panel.scale.set(scaleFrom, scaleFrom, scaleFrom);
            }
        }
        applyOpacityToUIRoot(card, fromAlpha);

        this._activeFades.set(card, {
            card,
            token,
            fromAlpha,
            toAlpha,
            startTime: performance.now(),
            duration: Math.max(1, duration),
            scaleFrom,
            scaleTo,
            hideOnComplete,
            onComplete
        });
    }

    /**
     * Advances all active fade transitions on every WebXR / desktop animation frame.
     */
    _stepActiveFades(now) {
        if (!this._activeFades || this._activeFades.size === 0) return;

        // Snapshot entries so onComplete callbacks can safely schedule a Phase 2 fade for the same card
        const entries = Array.from(this._activeFades.entries());
        for (const [card, fade] of entries) {
            if (!card || card._fadeToken !== fade.token) {
                if (this._activeFades.get(card) === fade) {
                    this._activeFades.delete(card);
                }
                continue;
            }

            const elapsed = now - fade.startTime;
            const rawT = Math.min(1.0, Math.max(0.0, elapsed / fade.duration));
            // Smooth cubic ease-out
            const eased = 1 - Math.pow(1 - rawT, 3);
            const alpha = fade.fromAlpha + (fade.toAlpha - fade.fromAlpha) * eased;

            applyOpacityToUIRoot(card, alpha);

            if (card.panel && fade.scaleFrom !== null && fade.scaleTo !== null) {
                const s = fade.scaleFrom + (fade.scaleTo - fade.scaleFrom) * eased;
                card.panel.scale.set(s, s, s);
            }

            if (rawT >= 1.0) {
                if (this._activeFades.get(card) === fade) {
                    this._activeFades.delete(card);
                }
                applyOpacityToUIRoot(card, fade.toAlpha);
                if (card.panel && fade.scaleTo !== null) {
                    card.panel.scale.set(fade.scaleTo, fade.scaleTo, fade.scaleTo);
                }
                if (fade.hideOnComplete && fade.toAlpha <= 0.001) {
                    card.visible = false;
                    if (card.panel) card.panel.visible = false;
                }
                if (fade.onComplete) {
                    try {
                        fade.onComplete();
                    } catch (err) {
                        console.error('[GazeDiag:FadeCallbackError]', err);
                    }
                }
            }
        }
    }

    /**
     * Updates security beacon outline glow on occluded pass-through cards.
     */
    _applySecurityBeaconVisual(card, isPassThroughOccluded) {
        if (!card.panel) return;
        if (isPassThroughOccluded || card.isDistantIconMode) {
            // Illuminated white glow for see-through pass-through & distant icon states
            if (card.panel.setStyle) {
                card.panel.setStyle({
                    borderColor: '#FFFFFF',
                    borderWidth: 2.5
                });
            }
            // Allow security beacons to shine through physical walls in the Z-buffer
            this.setCardDepthOcclusion(card, true);
        } else {
            // Standard clean white border when in direct sight
            if (card.panel.setStyle && !card.isSummonedToFoV) {
                card.panel.setStyle({
                    borderColor: '#FFFFFF',
                    borderWidth: 1.5
                });
            }
            // Normal depth testing when in direct line of sight
            this.setCardDepthOcclusion(card, false);
        }
    }
}

// --- DevConsole Occlusion Diagnostic & Debug Tools ---
if (typeof window !== 'undefined') {
    window.dumpOcclusionState = function() {
        const report = {
            timestamp: new Date().toISOString(),
            xrPresenting: !!(typeof xb !== 'undefined' && xb.renderer?.xr?.isPresenting),
            depthMesh: null,
            uiRenderer: {
                mountsCount: 0,
                mounts: []
            },
            hud: null,
            virtualLights: []
        };

        if (typeof xb !== 'undefined' && xb.core?.depth?.depthMesh) {
            const dm = xb.core.depth.depthMesh;
            report.depthMesh = {
                exists: true,
                visible: dm.visible,
                depthWrite: dm.material?.depthWrite,
                depthTest: dm.material?.depthTest,
                renderOrder: dm.renderOrder,
                polygonOffset: dm.material?.polygonOffset,
                polygonOffsetFactor: dm.material?.polygonOffsetFactor
            };
        } else {
            report.depthMesh = { exists: false };
        }

        const uiRenderer = (typeof xb !== 'undefined' && xb.core) ? xb.core.uiRenderer : null;
        if (uiRenderer && uiRenderer.mounts) {
            report.uiRenderer.mountsCount = uiRenderer.mounts.size;
            for (const [root, rec] of uiRenderer.mounts.entries()) {
                const meshes = [];
                rec.mount?.object?.traverse(c => {
                    if (c.isMesh && c.material) {
                        const mats = Array.isArray(c.material) ? c.material : [c.material];
                        meshes.push({
                            name: c.name || c.constructor.name,
                            renderOrder: c.renderOrder,
                            materials: mats.map(m => ({
                                type: m.type,
                                depthTest: m.depthTest,
                                depthWrite: m.depthWrite,
                                opacity: m.opacity
                            }))
                        });
                    }
                });
                report.uiRenderer.mounts.push({
                    rootName: root.name || root.labelText || 'unnamed',
                    rootClass: root.constructor.name,
                    connected: rec.connected,
                    visible: rec.visible,
                    mountOrder: rec.order,
                    meshCount: meshes.length,
                    meshes
                });
            }
        }

        const hudInstance = (typeof window !== 'undefined' && window.hud) ? window.hud : (typeof hud !== 'undefined' ? hud : null);
        if (hudInstance) {
            const mount = getUIMountObject(hudInstance.panel);
            let hudMeshes = 0;
            let hudDepthTest = null;
            if (mount) {
                mount.traverse(c => {
                    if (c.isMesh && c.material) {
                        hudMeshes++;
                        const mats = Array.isArray(c.material) ? c.material : [c.material];
                        if (hudDepthTest === null) hudDepthTest = mats[0]?.depthTest;
                    }
                });
            }
            report.hud = {
                hasPanel: !!hudInstance.panel,
                position: hudInstance.panel?.position ? { x: +hudInstance.panel.position.x.toFixed(2), y: +hudInstance.panel.position.y.toFixed(2), z: +hudInstance.panel.position.z.toFixed(2) } : null,
                visible: hudInstance.panel?.visible,
                mountFound: !!mount,
                renderedMeshCount: hudMeshes,
                depthTest: hudDepthTest
            };
        }

        const vLights = (typeof window !== 'undefined' && window.virtualLights) ? window.virtualLights : (typeof virtualLights !== 'undefined' ? virtualLights : []);
        const occMgr = (typeof window !== 'undefined' && window.occlusionManager) ? window.occlusionManager : (typeof occlusionManager !== 'undefined' ? occlusionManager : null);
        if (vLights && vLights.length >= 0) {
            report.virtualLights = vLights.map(vl => {
                const mount = getUIMountObject(vl.panel || vl);
                let meshCount = 0;
                let cardDepthTest = null;
                if (mount) {
                    mount.traverse(c => {
                        if (c.isMesh && c.material) {
                            meshCount++;
                            const mats = Array.isArray(c.material) ? c.material : [c.material];
                            if (cardDepthTest === null) cardDepthTest = mats[0]?.depthTest;
                        }
                    });
                }
                const isPaired = !!(vl.realDevice || vl.linkedNodeId || vl.isLightingGroup);
                const isLocked = isPaired && (!vl.isLightingGroup || vl.isPositionLocked);
                const isBypassed = (occMgr && occMgr.isScanning) || !isLocked || vl.isSelectingDevice || vl.isSummonedToFoV || vl.isDragging;
                return {
                    label: vl.labelText || vl.originalLabel,
                    isPaired,
                    isLocked,
                    isBypassed,
                    isDistantIconMode: !!vl.isDistantIconMode,
                    isSummonedToFoV: !!vl.isSummonedToFoV,
                    position: { x: +vl.position.x.toFixed(2), y: +vl.position.y.toFixed(2), z: +vl.position.z.toFixed(2) },
                    visible: vl.visible,
                    panelVisible: vl.panel?.visible,
                    mountFound: !!mount,
                    renderedMeshCount: meshCount,
                    depthTest: cardDepthTest
                };
            });
        }

        console.group('%c=== [XRHome Occlusion Diagnostic Report] ===', 'color: #00ffff; font-weight: bold;');
        console.log('%cXR Presenting:', 'color: #fff;', report.xrPresenting);
        console.log('%cDepthMesh Occluder:', 'color: #fff;', report.depthMesh);
        console.log('%cHUD Status:', 'color: #fff;', report.hud);
        console.log(`%cUI Mounts (${report.uiRenderer.mountsCount}):`, 'color: #fff;', report.uiRenderer.mounts);
        console.log(`%cVirtual Lights (${report.virtualLights.length}):`, 'color: #fff;', report.virtualLights);
        console.groupEnd();

        return report;
    };

    window.toggleDepthMesh = function(enabled) {
        if (typeof xb !== 'undefined' && xb.core?.depth?.depthMesh) {
            const dm = xb.core.depth.depthMesh;
            const state = (enabled !== undefined) ? !!enabled : !dm.visible;
            dm.visible = state;
            if (dm.material) {
                dm.material.depthWrite = state;
            }
            console.log(`%c[Diagnostic] WebXR DepthMesh toggled -> ${state ? 'ENABLED' : 'DISABLED'} (visible=${dm.visible}, depthWrite=${dm.material?.depthWrite})`, 'color: #ffff00;');
            return state;
        } else {
            console.warn('[Diagnostic] WebXR DepthMesh not available.');
            return false;
        }
    };

    window.forceBypassDepthAll = function() {
        console.log('%c[Diagnostic] Force-bypassing depth testing across all UI roots and mounts...', 'color: #ff00ff;');
        let totalMeshes = 0;
        const hudInstance = (typeof window !== 'undefined' && window.hud) ? window.hud : (typeof hud !== 'undefined' ? hud : null);
        if (hudInstance?.panel) {
            const r = applyDepthBypassToUIRoot(hudInstance.panel, true);
            totalMeshes += r.meshCount;
        }
        const vLights = (typeof window !== 'undefined' && window.virtualLights) ? window.virtualLights : (typeof virtualLights !== 'undefined' ? virtualLights : []);
        if (vLights) {
            for (const vl of vLights) {
                const r = applyDepthBypassToUIRoot(vl, true);
                totalMeshes += r.meshCount;
            }
        }
        const uiRenderer = (typeof xb !== 'undefined' && xb.core) ? xb.core.uiRenderer : null;
        if (uiRenderer?.privateRoot) {
            uiRenderer.privateRoot.traverse(c => {
                if (c.renderOrder !== undefined) c.renderOrder = 9999;
                if (c.material) {
                    const mats = Array.isArray(c.material) ? c.material : [c.material];
                    for (const m of mats) {
                        if (m) {
                            m.depthTest = false;
                            m.depthWrite = false;
                            m.needsUpdate = true;
                        }
                    }
                }
            });
        }
        console.log(`%c[Diagnostic] Force bypass complete! Updated ${totalMeshes} meshes across UI mounts.`, 'color: #00ff00;');
    };

    window.dumpGazeState = function() {
        const occMgr = window.occlusionManager || null;
        const vLights = window.virtualLights || [];
        const cam = occMgr?._activeCamera || (typeof xb !== 'undefined' && xb.renderer?.xr?.isPresenting ? xb.renderer.xr.getCamera() : xb?.camera) || null;
        const camPos = new THREE.Vector3();
        const camDir = new THREE.Vector3();
        if (cam && cam.getWorldPosition) {
            cam.getWorldPosition(camPos);
            cam.getWorldDirection(camDir);
        }
        const now = performance.now();

        const cardsReport = vLights.map((vl, index) => {
            const pos = new THREE.Vector3();
            vl.getWorldPosition(pos);
            const dist = cam ? camPos.distanceTo(pos) : null;
            const toCard = pos.clone().sub(camPos).normalize();
            const angleDeg = cam ? THREE.MathUtils.radToDeg(camDir.angleTo(toCard)) : null;
            const rec = getUIMountRecord(vl);
            const mountKeys = rec?.mount ? Object.keys(rec.mount) : [];
            return {
                index,
                label: vl.labelText || vl.originalLabel,
                category: vl.category,
                domain: vl.realDevice?.domain || null,
                entityId: vl.realDevice?.id || vl.linkedNodeId || null,
                isPaired: !!(vl.realDevice || vl.linkedNodeId),
                isSecurity: occMgr ? occMgr.isSecurityPassThrough(vl) : false,
                distMeters: dist !== null ? +dist.toFixed(2) : null,
                gazeAngleDeg: angleDeg !== null ? +angleDeg.toFixed(1) : null,
                isDistantIconMode: !!vl.isDistantIconMode,
                isSummonedToFoV: !!vl.isSummonedToFoV,
                isTransitioning: !!(vl._isTransitioningSummon || vl._isTransitioningReturn || vl._isTransitioningDistantMode),
                gazeDwellSec: +(vl._gazeDwellTime || 0).toFixed(2),
                pointerDwellSec: +(vl._pointerDwellTime || 0).toFixed(2),
                cooldownMs: vl._summonCooldownUntil ? Math.max(0, Math.round(vl._summonCooldownUntil - now)) : 0,
                targetOpacity: vl._targetOpacity ?? 1,
                panelStyleOpacity: vl.panel?.style?.opacity,
                hasSetStyle: typeof vl.panel?.setStyle === 'function',
                hasSetProperties: typeof vl.panel?.setProperties === 'function',
                mountKeys,
                scale: vl.scale ? +vl.scale.x.toFixed(2) : 1,
                panelScale: vl.panel?.scale ? +vl.panel.scale.x.toFixed(2) : 1,
                pos: { x: +pos.x.toFixed(2), y: +pos.y.toFixed(2), z: +pos.z.toFixed(2) }
            };
        });

        const summary = {
            xrPresenting: !!(typeof xb !== 'undefined' && xb.renderer?.xr?.isPresenting),
            cameraType: cam?.constructor?.name || 'none',
            camPos: { x: +camPos.x.toFixed(2), y: +camPos.y.toFixed(2), z: +camPos.z.toFixed(2) },
            camDir: { x: +camDir.x.toFixed(2), y: +camDir.y.toFixed(2), z: +camDir.z.toFixed(2) },
            isScanning: !!occMgr?.isScanning,
            activeFades: occMgr?._activeFades?.size || 0,
            summonedCard: occMgr?.summonedCard?.labelText || null,
            summonLookAwayTime: +(occMgr?.summonLookAwayTime || 0).toFixed(2),
            summonLookAwayDuration: occMgr?.summonLookAwayDuration || 10,
            keypadVisible: !!window.keypad?.visible,
            cards: cardsReport
        };

        console.group('%c=== [XRHome Gaze & Distant Icon Diagnostics] ===', 'color: #00ffaa; font-weight: bold;');
        console.log('Camera & Session:', {
            xrPresenting: summary.xrPresenting,
            cameraType: summary.cameraType,
            camPos: summary.camPos,
            camDir: summary.camDir,
            isScanning: summary.isScanning,
            activeFades: summary.activeFades,
            summonedCard: summary.summonedCard,
            lookAway: `${summary.summonLookAwayTime}s / ${summary.summonLookAwayDuration}s`,
            keypadVisible: summary.keypadVisible
        });
        console.table(cardsReport.map(c => ({
            '#': c.index,
            label: c.label,
            domain: c.domain || c.category,
            paired: c.isPaired,
            security: c.isSecurity,
            distM: c.distMeters,
            gazeDeg: c.gazeAngleDeg,
            icon: c.isDistantIconMode,
            summoned: c.isSummonedToFoV,
            alpha: c.targetOpacity,
            scale: c.scale,
            cdMs: c.cooldownMs
        })));
        console.groupEnd();
        return summary;
    };

    window.testSummonCard = function(indexOrName = 0) {
        const occMgr = window.occlusionManager;
        const vLights = window.virtualLights || [];
        if (!occMgr) return console.warn('occlusionManager not available');
        const card = typeof indexOrName === 'number'
            ? vLights[indexOrName]
            : vLights.find(c => (c.labelText || '').toLowerCase().includes(String(indexOrName).toLowerCase()));
        if (!card) return console.warn('Card not found:', indexOrName);
        card._summonCooldownUntil = 0;
        const cam = occMgr._activeCamera || xb?.camera;
        console.log('[GazeDiag:ManualTest] Calling summonCardToFoV on:', card.labelText);
        occMgr.summonCardToFoV(card, cam);
        return card;
    };

    window.testReturnCard = function() {
        const occMgr = window.occlusionManager;
        if (!occMgr || !occMgr.summonedCard) return console.warn('No summoned card to return');
        console.log('[GazeDiag:ManualTest] Calling returnSummonedCard on:', occMgr.summonedCard.labelText);
        occMgr.returnSummonedCard(occMgr.summonedCard, occMgr._activeCamera || xb?.camera);
    };

    window.testDistantIcon = function(indexOrName = 0, enable = true) {
        const vLights = window.virtualLights || [];
        const card = typeof indexOrName === 'number'
            ? vLights[indexOrName]
            : vLights.find(c => (c.labelText || '').toLowerCase().includes(String(indexOrName).toLowerCase()));
        if (!card) return console.warn('Card not found:', indexOrName);
        card.isDistantIconMode = !!enable;
        card._hasInitializedDistantState = true;
        card.scale.setScalar(enable ? 1.3 : 1.0);
        if (card.rebuildPanel) card.rebuildPanel();
        console.log(`[GazeDiag:ManualTest] Forced isDistantIconMode=${!!enable} on '${card.labelText}'`);
        return card;
    };
}

