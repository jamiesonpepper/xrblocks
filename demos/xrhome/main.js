/**
 * main.js
 * Entry point for XRHome.
 */

// XR Interaction Logic
const raycaster = new THREE.Raycaster();
const tempMatrix = new THREE.Matrix4();
const _dummyLookObj = new THREE.Object3D();

// Reusable scratch vectors to eliminate per-frame GC allocations
const _scratchCardPos = new THREE.Vector3();
const _scratchTargetPos = new THREE.Vector3();
const _scratchCamPos = new THREE.Vector3();
const _scratchCamDir = new THREE.Vector3();
const _scratchCamToCard = new THREE.Vector3();
const _scratchPointerRaycaster = new THREE.Raycaster();
const _scratchPointerMatrix = new THREE.Matrix4();
const _scratchDragPos = new THREE.Vector3();
const _scratchDragQuat = new THREE.Quaternion();
const _scratchDragOffset = new THREE.Vector3();

// Drag State
let dragController = null;
let activeDraggedObject = null;
let dragOffset = new THREE.Vector3();
let dragQuaternion = new THREE.Quaternion();
let dragStartPos = new THREE.Vector3();
let dragStartCardPos = new THREE.Vector3();
let dragStartControllerPos = new THREE.Vector3();
let isActivelyDragging = false;

// Helper: strictly identify if an XR controller / input source is Gaze
function isGazeSource(ctrl) {
    if (!ctrl) return false;
    try {
        if (typeof xb !== 'undefined') {
            if (xb.core?.input?.gazeController && ctrl === xb.core.input.gazeController) return true;
            if (xb.GazeController && ctrl instanceof xb.GazeController) return true;
        }
        if (ctrl.isGazeController || ctrl.type === 'GazeController') return true;
        if (ctrl.name && typeof ctrl.name === 'string' && ctrl.name.toLowerCase().includes('gaze')) return true;
        if (ctrl.inputSource && ctrl.inputSource.targetRayMode === 'gaze') return true;
        if (ctrl.userData && (ctrl.userData.isGaze || ctrl.userData.source === 'gaze')) return true;
    } catch (_) {}
    return false;
}

// Vision Buffers (Global for access by toggleScan)
let latestFrameBlob = null;
let latestCameraMatrix = null;
let lastScannedCameraMatrix = null;
let lastScanTimestamp = 0;

// Protect against Three.js ShapePath.toShapes crashing on SVGs with degenerate/empty subpaths (e.g. add_circle, info, help)
if (typeof THREE !== 'undefined' && THREE.ShapePath && THREE.ShapePath.prototype) {
    const origToShapes = THREE.ShapePath.prototype.toShapes;
    THREE.ShapePath.prototype.toShapes = function(isCCW) {
        if (this.subPaths && Array.isArray(this.subPaths)) {
            this.subPaths = this.subPaths.filter(sp => {
                const pts = sp.getPoints ? sp.getPoints() : [];
                return pts && pts.length > 0;
            });
        }
        try {
            return origToShapes.call(this, isCCW);
        } catch (err) {
            console.warn('[SVG Safeguard] toShapes recovered from error:', err);
            const fallbackShapes = [];
            for (const sp of (this.subPaths || [])) {
                const s = new THREE.Shape();
                s.curves = sp.curves || [];
                fallbackShapes.push(s);
            }
            return fallbackShapes;
        }
    };
}

// Protect against upstream XRBlocks ScriptMixin calling non-existent super.dispose() on UIKit nodes
if (typeof xb !== 'undefined' && xb.Script && xb.Script.prototype) {
    const origDispose = xb.Script.prototype.dispose;
    xb.Script.prototype.dispose = function() {
        try {
            if (origDispose) origDispose.call(this);
        } catch (_) {}
    };
}

class HUDInteraction extends xb.Script {
    update(time, frame) {
        let activeCam = null;
        try {
            if (xb.renderer && xb.renderer.xr && xb.renderer.xr.isPresenting) {
                activeCam = xb.renderer.xr.getCamera();
            } else if (xb.camera && typeof xb.camera.getWorldPosition === 'function') {
                activeCam = xb.camera;
            } else if (xb.core && xb.core.camera && typeof xb.core.camera.getWorldPosition === 'function') {
                activeCam = xb.core.camera;
            } else if (typeof camera !== 'undefined' && camera && typeof camera.getWorldPosition === 'function') {
                activeCam = camera;
            }
        } catch (e) {}

        // 1. Gaze Immunity Watchdog: strip HUD and Keypad from Gaze raycast intersections so Gaze CANNOT focus, dwell, click, or hover them
        try {
            if (typeof xb !== 'undefined' && xb.core && xb.core.input) {
                const gazeCtrl = xb.core.input.gazeController;
                if (gazeCtrl && xb.core.input.intersectionsForController && xb.core.input.intersectionsForController.has(gazeCtrl)) {
                    const gazeIsects = xb.core.input.intersectionsForController.get(gazeCtrl);
                    if (gazeIsects && gazeIsects.length > 0) {
                        for (let i = gazeIsects.length - 1; i >= 0; i--) {
                            let cur = gazeIsects[i].object;
                            while (cur) {
                                if ((hud && (cur === hud.panel || cur === hud.grabHandle)) || (keypad && (cur === keypad.panel || cur === keypad.grabHandle))) {
                                    gazeIsects.splice(i, 1);
                                    break;
                                }
                                cur = cur.parent;
                            }
                        }
                    }
                }
            }
        } catch (_) {}

        // Watchdog for active drag: abort only if gaze or controller disconnected
        if (dragController) {
            let abortDrag = false;
            // Strict guard: Gaze controller must NEVER move or drag anything
            if (isGazeSource(dragController)) {
                abortDrag = true;
            }
            // Controller disconnected or tracking lost
            if (dragController.userData && dragController.userData.connected === false) {
                abortDrag = true;
            }
            if (!activeDraggedObject) {
                abortDrag = true;
            }

            if (abortDrag) {
                if (activeDraggedObject) {
                    activeDraggedObject.isDragging = false;
                    if (activeDraggedObject.grabBar && activeDraggedObject.grabBar.setStyle) {
                        activeDraggedObject.grabBar.setStyle({ backgroundColor: 'rgba(255, 255, 255, 0.45)' });
                    } else if (hud && activeDraggedObject === hud.panel && hud.grabBar && hud.grabBar.setStyle) {
                        hud.grabBar.setStyle({ backgroundColor: 'rgba(255, 255, 255, 0.40)' });
                    }
                }
                dragController = null;
                activeDraggedObject = null;
                isActivelyDragging = false;
            }
        }

        if (dragController && activeDraggedObject) {
            const objectToMove = activeDraggedObject;
            
            // Get controller world pos/rot using scratch objects
            dragController.getWorldPosition(_scratchDragPos);
            dragController.getWorldQuaternion(_scratchDragQuat);
            
            const isVL = (typeof VirtualLight3D !== 'undefined' && objectToMove instanceof VirtualLight3D);
            const isHUD = (hud && objectToMove === hud.panel);
            
            if (isHUD) {
                // Ray / Laser-guided dragging: Controller orientation steers HUD along ray arc at grab distance
                _scratchDragOffset.copy(dragOffset).applyQuaternion(_scratchDragQuat);
                objectToMove.position.copy(_scratchDragPos).add(_scratchDragOffset);
                if (hud) {
                    hud.menuPos.copy(objectToMove.position);
                }
                
                // Keep the panel upright and smoothly facing the user horizontally (no pitching into the floor, no roll)
                if (activeCam) {
                    activeCam.getWorldPosition(_scratchCamPos);
                    _scratchTargetPos.set(_scratchCamPos.x, objectToMove.position.y, _scratchCamPos.z);
                    if (objectToMove.position.distanceToSquared(_scratchTargetPos) > 0.005) {
                        _dummyLookObj.position.copy(objectToMove.position);
                        _dummyLookObj.lookAt(_scratchTargetPos);
                        objectToMove.quaternion.copy(_dummyLookObj.quaternion);
                        if (hud) {
                            hud.menuRot.copy(objectToMove.rotation);
                        }
                    }
                }
                
                if (objectToMove.updateMatrixWorld) objectToMove.updateMatrixWorld(true);
                if (hud && typeof hud.syncGrabHandle === 'function') {
                    hud.syncGrabHandle();
                }
            } else if (isVL) {
                // Ray / Laser-guided arc dragging: Controller orientation steers Virtual Light along ray arc at grab distance
                _scratchDragOffset.copy(dragOffset).applyQuaternion(_scratchDragQuat);
                objectToMove.position.copy(_scratchDragPos).add(_scratchDragOffset);
                objectToMove.hasBeenMoved = true;
                
                // Keep the panel upright and smoothly facing the user horizontally (no pitching into the floor, no roll)
                if (activeCam) {
                    activeCam.getWorldPosition(_scratchCamPos);
                    _scratchTargetPos.set(_scratchCamPos.x, objectToMove.position.y, _scratchCamPos.z);
                    if (objectToMove.position.distanceToSquared(_scratchTargetPos) > 0.005) {
                        _dummyLookObj.position.copy(objectToMove.position);
                        _dummyLookObj.lookAt(_scratchTargetPos);
                        objectToMove.quaternion.copy(_dummyLookObj.quaternion);
                    }
                }
                
                if (objectToMove.updateMatrixWorld) objectToMove.updateMatrixWorld(true);
                if (typeof objectToMove.syncGrabHandle === 'function') {
                    objectToMove.syncGrabHandle();
                }
            } else {
                // Standard logic for Keypad panels
                _scratchDragOffset.copy(dragOffset).applyQuaternion(_scratchDragQuat);
                objectToMove.position.copy(_scratchDragPos).add(_scratchDragOffset);
                objectToMove.quaternion.copy(_scratchDragQuat).multiply(dragQuaternion);
                if (objectToMove.updateMatrixWorld) objectToMove.updateMatrixWorld(true);
                if (keypad && objectToMove === keypad.panel && typeof keypad.syncGrabHandle === 'function') {
                    keypad.syncGrabHandle();
                }
            }
        }

        // --- Live Camera Texture Pump: drive camera video to canvas only when new frame ready ---
        if (virtualLights && virtualLights.length > 0) {
            for (const vl of virtualLights) {
                if (vl.isViewingCamera && vl.updateCameraStream) {
                    const vid = vl.cameraVideoElement;
                    if (!vid || (vid.readyState >= 2 && vid.currentTime !== vl._lastCameraFrameTime)) {
                        if (vid) vl._lastCameraFrameTime = vid.currentTime;
                        vl.updateCameraStream();
                    }
                }
            }
        }

        // --- Card Pivoting: UICards smoothly pivot to always face the camera/user ---

        if (activeCam && virtualLights && virtualLights.length > 0) {
            activeCam.getWorldPosition(_scratchCamPos);
            activeCam.getWorldDirection(_scratchCamDir);

            // 1. Evaluate Selective Occlusion & Glance-to-Summon
            if (typeof occlusionManager !== 'undefined' && occlusionManager) {
                const occluders = [];
                // Dynamic WebXR Depth Sensing Mesh (Option 1: Hardware Z-Buffer Occlusion)
                if (typeof xb !== 'undefined' && xb.core && xb.core.depth && xb.core.depth.depthMesh) {
                    const dm = xb.core.depth.depthMesh;
                    if (!dm.userData._isOccluderConfigured) {
                        dm.material = new THREE.MeshBasicMaterial({
                            colorWrite: false, // Invisible to eyes / passthrough camera
                            depthWrite: true,  // Writes real-world physical depth into WebGL Z-buffer
                            side: THREE.DoubleSide
                        });
                        dm.material.polygonOffset = true;
                        dm.material.polygonOffsetFactor = 1.0;
                        dm.material.polygonOffsetUnits = 1.0;
                        dm.renderOrder = -1;  // Render BEFORE all virtual objects
                        dm.userData._isOccluderConfigured = true;
                    }
                    dm.visible = !isScanning;
                    if (dm.material) {
                        dm.material.depthWrite = !isScanning;
                    }
                    occluders.push(dm);
                }
                const controllers = [];
                if (xb.renderer && xb.renderer.xr && xb.renderer.xr.isPresenting) {
                    for (let i = 0; i < 2; i++) {
                        const ctrl = xb.renderer.xr.getController(i);
                        if (ctrl) controllers.push(ctrl);
                    }
                }
                occlusionManager.update(activeCam, virtualLights, occluders, 0.016, controllers);
                if (hud && typeof hud.enforceDepth === 'function') {
                    hud.enforceDepth();
                }
                if (roomMenu && typeof roomMenu.enforceDepth === 'function') {
                    roomMenu.enforceDepth();
                }
                for (const vl of virtualLights) {
                    const isPaired = !!(vl.realDevice || vl.linkedNodeId || vl.isLightingGroup);
                    const isLocked = isPaired && (!vl.isLightingGroup || vl.isPositionLocked);
                    const isBypassed = isScanning || !isLocked || vl.isSelectingDevice || vl.isSummonedToFoV || vl.isDragging;
                    if (isBypassed && typeof vl.enforceDepth === 'function') {
                        vl.enforceDepth(true);
                    }
                }
            }

            // 2. Card Pivoting & Adaptive Proximity Detection
            for (const vl of virtualLights) {
                // If summoned to active FoV, keep pinned facing camera directly
                if (vl.isSummonedToFoV) {
                    continue;
                }

                // If actively dragging this card, skip pivoting so the drag feels natural
                if (dragController && (activeDraggedObject === vl || (vl.panel && activeDraggedObject === vl.panel) || (dragController.userData && (dragController.userData.selected === vl || dragController.userData.selected === vl.panel)))) {
                    continue;
                }

                // Freeze orientation while selecting device in the tree menu
                if (vl.isSelectingDevice) {
                    continue;
                }

                // ONLY pivot after a device is paired or grouped! Initial UICards must remain stationary
                const isPaired = !!(vl.realDevice || vl.linkedNodeId || vl.isLightingGroup);
                if (!isPaired) {
                    continue;
                }

                // Pivot to face camera horizontally using scratch vectors
                vl.getWorldPosition(_scratchCardPos);

                // --- Smooth scale entrance animation on panel mount ---
                if (vl.panel && vl._scaleAnimStartTime) {
                    const elapsed = performance.now() - vl._scaleAnimStartTime;
                    const t = Math.min(1, elapsed / (vl._scaleAnimDuration || 150));
                    const s = 0.9 + 0.1 * (1 - (1 - t) * (1 - t));
                    vl.panel.scale.set(s, s, s);
                    if (t >= 1) {
                        vl._scaleAnimStartTime = null;
                        vl.panel.scale.set(1, 1, 1);
                    }
                }

                // --- Pointer Reticle Hover, 2-Second Gaze Dwell, and Direct Reach Detection ---
                // Note: Group UICards, unpaired cards, and distant security icons (> 3m) do not expand in place
                if (vl.isDistantIconMode || vl._isTransitioningSummon || vl._isTransitioningReturn || vl._isTransitioningDistantMode) {
                    vl._gazeFocusStartTime = null;
                    vl._lastGazeLostTime = null;
                } else if (vl._summonCooldownUntil && performance.now() < vl._summonCooldownUntil) {
                    vl._gazeFocusStartTime = null;
                    vl._lastGazeLostTime = null;
                    vl._gazeDwellTime = 0;
                    vl._pointerDwellTime = 0;
                } else if (isPaired && !vl.isLightingGroup && vl.isCondensed && !vl.isSelectingDevice) {
                    let isPointerHovering = false;

                    // A. Check xrblocks built-in user pointing detection
                    try {
                        if (xb.user && typeof xb.user.isPointingAt === 'function') {
                            if (xb.user.isPointingAt(vl) || (vl.panel && xb.user.isPointingAt(vl.panel))) {
                                isPointerHovering = true;
                            }
                        }
                    } catch (e) {}

                    // B. Direct controller pointer raycast against compact card
                    if (!isPointerHovering && xb.renderer && xb.renderer.xr && xb.renderer.xr.isPresenting) {
                        for (let i = 0; i < 2; i++) {
                            const ctrl = xb.renderer.xr.getController(i);
                            if (ctrl) {
                                _scratchPointerRaycaster.ray.origin.setFromMatrixPosition(ctrl.matrixWorld);
                                _scratchPointerMatrix.identity().extractRotation(ctrl.matrixWorld);
                                _scratchPointerRaycaster.ray.direction.set(0, 0, -1).applyMatrix4(_scratchPointerMatrix);
                                _scratchPointerRaycaster.near = 0.05;
                                _scratchPointerRaycaster.far = 10.0;
                                const targetObj = vl.panel || vl;
                                const hits = _scratchPointerRaycaster.intersectObject(targetObj, true);
                                if (hits && hits.length > 0) {
                                    isPointerHovering = true;
                                    break;
                                }
                            }
                        }
                    }

                    // C. Sustained 2.0-second gaze in focus detection
                    const cardCenter = _scratchCardPos.clone();
                    cardCenter.y -= (vl.isProximityExpanded ? 0.20 : 0.06); // Center of expanded card vs compact capsule
                    _scratchCamToCard.copy(cardCenter).sub(_scratchCamPos);
                    const distToCam = _scratchCamToCard.length();
                    _scratchCamToCard.normalize();

                    const angleDeg = THREE.MathUtils.radToDeg(_scratchCamDir.angleTo(_scratchCamToCard));
                    // 15-degree central visual cone is comfortable gaze focus in VR within 4.5m
                    let isGazeInFocus = (angleDeg <= 15.0 && distToCam <= 4.5);
                    if (!isGazeInFocus && distToCam <= 4.5) {
                        _scratchPointerRaycaster.set(_scratchCamPos, _scratchCamDir);
                        _scratchPointerRaycaster.near = 0.1;
                        _scratchPointerRaycaster.far = distToCam + 0.5;
                        const targetObj = vl.panel || vl;
                        const gazeHits = _scratchPointerRaycaster.intersectObject(targetObj, true);
                        if (gazeHits && gazeHits.length > 0) {
                            isGazeInFocus = true;
                        }
                    }

                    // Precise timestamp-based 2.0s gaze dwell
                    const now = performance.now();
                    if (isGazeInFocus) {
                        if (!vl._gazeFocusStartTime) {
                            vl._gazeFocusStartTime = now;
                        }
                        vl._lastGazeLostTime = null;
                    } else {
                        if (!vl._lastGazeLostTime) {
                            vl._lastGazeLostTime = now;
                        }
                        // 300ms grace period for blinks and micro-saccades before losing dwell progress
                        if (now - vl._lastGazeLostTime > 300) {
                            vl._gazeFocusStartTime = null;
                        }
                    }

                    const gazeDwellMs = vl._gazeFocusStartTime ? (now - vl._gazeFocusStartTime) : 0;
                    const isGazeTriggered = (gazeDwellMs >= 2000);

                    // D. Direct physical reach fallback (controller within 35cm of card)
                    let isDirectReach = false;
                    if (xb.renderer && xb.renderer.xr && xb.renderer.xr.isPresenting) {
                        for (let i = 0; i < 2; i++) {
                            const ctrl = xb.renderer.xr.getController(i);
                            if (ctrl) {
                                ctrl.getWorldPosition(_scratchDragPos);
                                if (cardCenter.distanceTo(_scratchDragPos) < 0.35) {
                                    isDirectReach = true;
                                    break;
                                }
                            }
                        }
                    }

                    const shouldExpand = isPointerHovering || isGazeTriggered || isDirectReach;

                    if (shouldExpand) {
                        vl.lastProximityTime = now;
                        // For Lock, Cover, and Camera cards: gaze or pointer raycast redraws them closer in physical space!
                        if (typeof occlusionManager !== 'undefined' && occlusionManager && occlusionManager.isSecurityPassThrough(vl)) {
                            if (vl._summonCooldownUntil && performance.now() < vl._summonCooldownUntil) {
                                continue;
                            }
                            if (!vl.isSummonedToFoV) {
                                vl.getWorldPosition(_scratchCardPos);
                                if (activeCam && activeCam.getWorldPosition) {
                                    activeCam.getWorldPosition(_scratchCamPos);
                                    if (_scratchCamPos.distanceTo(_scratchCardPos) > 0.60) {
                                        occlusionManager.summonCardToFoV(vl, activeCam);
                                        continue;
                                    }
                                }
                            }
                        }

                        if (!vl.isProximityExpanded) {
                            if (isGazeTriggered) {
                                hud.log(`Gaze activated ${vl.labelText}`, '#FFFFFF');
                                hud.speak(describeDeviceState(vl, { includeArea: true, includeControlsHint: true }));
                            }
                            if (typeof vl.setExpanded === 'function') {
                                vl.setExpanded(true);
                            } else {
                                vl.isProximityExpanded = true;
                                if (vl.rebuildPanel) vl.rebuildPanel();
                            }
                        }
                    } else if (vl.isProximityExpanded) {
                        // Keep card active while user is still gazing at it, hovering pointer, directly reaching, watching camera, or using controls
                        const isStillFocused = isGazeInFocus || isPointerHovering || isDirectReach || vl.isDraggingSlider || vl.isSelectingDevice || vl.isViewingCamera;
                        if (isStillFocused) {
                            vl.lastProximityTime = now;
                        } else {
                            // 2.5-second (2500ms) timeout after gaze, pointer, and direct reach all exit before collapsing
                            if (now - (vl.lastProximityTime || 0) > 2500) {
                                vl._gazeFocusStartTime = null;
                                vl._lastGazeLostTime = null;
                                if (typeof vl.setExpanded === 'function') {
                                    vl.setExpanded(false);
                                } else {
                                    vl.isProximityExpanded = false;
                                    if (vl.rebuildPanel) vl.rebuildPanel();
                                }
                            }
                        }
                    }
                }

                // Distant icons (> 3m) face the user directly so floor-to-floor icons remain easy to read;
                // standard cards pivot upright horizontally
                if (vl.isDistantIconMode) {
                    _scratchTargetPos.copy(_scratchCamPos);
                } else {
                    _scratchTargetPos.set(_scratchCamPos.x, _scratchCardPos.y, _scratchCamPos.z);
                }
                if (_scratchCardPos.distanceToSquared(_scratchTargetPos) > 0.005) {
                    _dummyLookObj.position.copy(_scratchCardPos);
                    _dummyLookObj.lookAt(_scratchTargetPos);
                    // Angular hysteresis: only slerp if angle delta > 1 degree (0.018 rad) to avoid dirtying scene matrixWorld
                    if (vl.quaternion.angleTo(_dummyLookObj.quaternion) > 0.018) {
                        vl.quaternion.slerp(_dummyLookObj.quaternion, 0.1);
                    }
                }
            }
        }

        // --- Animated Depth Mesh Scanning Web --- (Disabled per user request)
        /*
        if (typeof scanningWeb !== 'undefined' && scanningWeb && scanningWeb.mesh && scanningWeb.mesh.visible && activeCam) {
            scanningWeb.update(activeCam);
        }
        */
    }

    onUpdate() {
        this.update();
    }
}

function onXRSelectStart(event) {
    const controller = event.target;
    if (dragController === controller && isActivelyDragging) return;
    
    function isDescendant(obj, root) {
        let curr = obj;
        while (curr) {
            if (curr === root) return true;
            curr = curr.parent;
        }
        return false;
    }

    // Helper to see if user clicked a button or interactive slider
    function isInteractive(obj, root) {
        // Direct checks for HUD and Keypad interactive controls
        if (hud) {
            if (hud.scanButton && (obj === hud.scanButton || isDescendant(obj, hud.scanButton))) return true;
            if (hud.audioToggleButton && (obj === hud.audioToggleButton || isDescendant(obj, hud.audioToggleButton))) return true;
            if (hud.clearPairingsButton && (obj === hud.clearPairingsButton || isDescendant(obj, hud.clearPairingsButton))) return true;
            if (hud.toggleBtn && (obj === hud.toggleBtn || isDescendant(obj, hud.toggleBtn))) return true;
            if (hud.roomMenuBtn && (obj === hud.roomMenuBtn || isDescendant(obj, hud.roomMenuBtn))) return true;
        }
        if (keypad && keypad.buttons) {
            for (const b of keypad.buttons) {
                if (b && (obj === b || isDescendant(obj, b))) return true;
            }
        }

        // 1. Check logical mapping via UIBlocks interaction registry if available
        try {
            if (typeof xb !== 'undefined' && xb.core && xb.core.interaction && xb.core.interaction.registry) {
                const resolved = xb.core.interaction.registry.resolve(obj);
                let cur = resolved?.logical;
                while (cur && cur !== root) {
                    if (
                        cur.onClick || cur.onInput || cur.onChange ||
                        cur.name === 'UIButton' || cur.name === 'UISlider' || cur.isButton ||
                        (typeof xb !== 'undefined' && ((xb.UIButton && cur instanceof xb.UIButton) || (xb.UISlider && cur instanceof xb.UISlider))) ||
                        (cur.userData && cur.userData.interactive)
                    ) {
                        return true;
                    }
                    cur = cur.parent;
                }
            }
        } catch (e) {}

        // 2. Walk up Three.js parent hierarchy
        let curr = obj;
        while (curr && curr !== root) {
            if (curr.onClick || curr.onInput || curr.onChange || curr.name === 'UIButton' || curr.name === 'UISlider' || curr.isButton || (curr.userData && curr.userData.interactive)) {
                return true;
            }
            curr = curr.parent;
        }
        return false;
    }

    // Define draggables: HUD, Keypad, and any unlinked Virtual Light panels or Lighting Groups
    // Strict Guard: Gaze should NEVER drag HUD, Keypad, or Virtual Lights
    const draggables = [];
    if (!isGazeSource(controller)) {
        if (hud && hud.panel) {
            draggables.push(hud.panel);
            if (hud.grabHandle) draggables.push(hud.grabHandle);
        }
        if (keypad && keypad.panel) {
            draggables.push(keypad.panel);
            if (keypad.grabHandle) draggables.push(keypad.grabHandle);
        }
        if (virtualLights && virtualLights.length > 0) {
            for (const vl of virtualLights) {
                const isPaired = !!(vl.realDevice || vl.linkedNodeId || vl.isLightingGroup);
                const canDrag = (!isPaired || (vl.isLightingGroup && !vl.isPositionLocked)) && !vl.isSelectingDevice;
                if (canDrag && vl.panel) {
                    if (typeof vl.syncGrabHandle === 'function') vl.syncGrabHandle();
                    draggables.push(vl.panel);
                    if (vl.grabHandle) draggables.push(vl.grabHandle);
                }
            }
        }
    }

    if (hud && typeof hud.syncGrabHandle === 'function') hud.syncGrabHandle();
    if (keypad && typeof keypad.syncGrabHandle === 'function') keypad.syncGrabHandle();

    controller.updateMatrixWorld(true);
    tempMatrix.identity().extractRotation(controller.matrixWorld);
    raycaster.ray.origin.setFromMatrixPosition(controller.matrixWorld);
    raycaster.ray.direction.set(0, 0, -1).applyMatrix4(tempMatrix).normalize();

    // Distant security pass-through card summon (Lock, Cover, Camera) on pointer activation
    if (typeof occlusionManager !== 'undefined' && occlusionManager && virtualLights && virtualLights.length > 0) {
        let activeCam = null;
        try {
            if (xb.renderer && xb.renderer.xr && xb.renderer.xr.isPresenting) {
                activeCam = xb.renderer.xr.getCamera();
            } else if (xb.camera && xb.camera.isCamera) {
                activeCam = xb.camera;
            } else if (typeof xb !== 'undefined' && xb.core && xb.core.camera) {
                activeCam = xb.core.camera;
            }
        } catch (_) {}

        if (activeCam && typeof activeCam.getWorldPosition === 'function') {
            const ctrlPos = new THREE.Vector3();
            controller.getWorldPosition(ctrlPos);

            let bestSummonCard = null;
            let bestSummonAngle = Infinity;
            for (const vl of virtualLights) {
                if (!vl || vl.isSummonedToFoV || vl._isTransitioningSummon || vl._isTransitioningReturn) continue;
                if (vl._summonCooldownUntil && performance.now() < vl._summonCooldownUntil) continue;
                if (occlusionManager.isSecurityPassThrough(vl)) {
                    const cardPos = new THREE.Vector3();
                    vl.getWorldPosition(cardPos);
                    if (ctrlPos.distanceTo(cardPos) > 0.50) {
                        const match = typeof occlusionManager.isRayNearSecurityCard === 'function'
                            ? occlusionManager.isRayNearSecurityCard(raycaster.ray, vl)
                            : null;
                        if (match && match.angleDeg < bestSummonAngle) {
                            bestSummonAngle = match.angleDeg;
                            bestSummonCard = vl;
                        }
                    }
                }
            }
            if (bestSummonCard) {
                occlusionManager.summonCardToFoV(bestSummonCard, activeCam);
                return;
            }
        }
    }

    const intersects = raycaster.intersectObjects(draggables, true);
    let hit = intersects.length > 0 ? intersects[0] : null;

    // Secondary check: examine intersections recorded by XRBlocks input engine this frame
    if (!hit && !isGazeSource(controller) && typeof xb !== 'undefined' && xb.core?.input?.intersectionsForController) {
        const inputIsects = xb.core.input.intersectionsForController.get(controller);
        if (inputIsects && inputIsects.length > 0) {
            for (const isect of inputIsects) {
                if (hud && hud.panel && (isect.object === hud.panel || isect.object === hud.grabHandle || isDescendant(isect.object, hud.panel))) {
                    hit = isect;
                    break;
                }
                if (keypad && keypad.panel && (isect.object === keypad.panel || isect.object === keypad.grabHandle || isDescendant(isect.object, keypad.panel))) {
                    hit = isect;
                    break;
                }
                if (virtualLights && virtualLights.length > 0) {
                    let matchedVL = false;
                    for (const vl of virtualLights) {
                        if (!vl || !vl.panel) continue;
                        const isPaired = !!(vl.realDevice || vl.linkedNodeId || vl.isLightingGroup);
                        const canDrag = (!isPaired || (vl.isLightingGroup && !vl.isPositionLocked)) && !vl.isSelectingDevice;
                        if (!canDrag) continue;
                        const uiMount = getUIMountObject(vl.panel);
                        if (
                            isect.object === vl.panel ||
                            isect.object === vl.grabHandle ||
                            isDescendant(isect.object, vl) ||
                            (uiMount && isDescendant(isect.object, uiMount))
                        ) {
                            hit = isect;
                            matchedVL = true;
                            break;
                        }
                    }
                    if (matchedVL) break;
                }
            }
        }
    }

    // Tertiary check: Ergonomic proximity touch/pinch grab for direct hand interaction (< 0.55m)
    // Strictly AFTER both primary and secondary checks (including virtualLights) so it never hijacks unpaired card grabs
    if (!hit && hud && hud.panel && !isGazeSource(controller)) {
        const cPos = new THREE.Vector3();
        controller.getWorldPosition(cPos);
        const hudWorldPos = new THREE.Vector3();
        hud.panel.getWorldPosition(hudWorldPos);
        const distToHUD = cPos.distanceTo(hudWorldPos);
        if (distToHUD < 0.55) {
            const forward = new THREE.Vector3(0, 0, -1).applyMatrix4(tempMatrix);
            const toHUD = new THREE.Vector3().subVectors(hudWorldPos, cPos).normalize();
            if (forward.dot(toHUD) > 0.65) {
                hit = { object: hud.grabHandle || hud.panel, point: hudWorldPos };
            }
        }
    }

    if (hit) {
        // 1. HUD Panel (Grab anywhere on card, unless clicking scan or toggle button)
        if (hud && hud.panel && (hit.object === hud.panel || hit.object === hud.grabHandle || isDescendant(hit.object, hud.panel))) {
            if (isGazeSource(controller)) {
                return; // Gaze must NEVER drag or interact with HUD
            }

            let isInteractiveClick = isInteractive(hit.object, hud.panel);
            if (!isInteractiveClick && hit.point) {
                const localHit = hud.panel.worldToLocal(hit.point.clone());
                const isOverToggleBtn = hud.isMenuExpanded
                    ? (localHit.x > 0.16 && localHit.y > 0.08)
                    : (localHit.x > 0.16 && localHit.y > 0.05);
                const isOverActionButtons = hud.isMenuExpanded 
                    ? (localHit.y < -0.01 && localHit.y > -0.28 && Math.abs(localHit.x) < 0.24)
                    : (localHit.y < -0.01 && localHit.y > -0.16 && Math.abs(localHit.x) < 0.24);
                if (isOverToggleBtn || isOverActionButtons) {
                    isInteractiveClick = true;
                }
            }

            if (!isInteractiveClick) {
                dragController = controller;
                activeDraggedObject = hud.panel;
                isActivelyDragging = true;
                
                controller.updateMatrixWorld(true);
                const cPos = new THREE.Vector3();
                const cQuat = new THREE.Quaternion();
                controller.getWorldPosition(cPos);
                controller.getWorldQuaternion(cQuat);
                
                dragStartControllerPos.copy(cPos);
                dragStartCardPos.copy(hud.panel.position);
                dragStartPos.copy(cPos);
                
                dragOffset.copy(hud.panel.position).sub(cPos).applyQuaternion(cQuat.clone().invert());
                dragQuaternion.copy(cQuat.clone().invert()).multiply(hud.panel.quaternion);

                if (hud.grabBar && hud.grabBar.setStyle) {
                    hud.grabBar.setStyle({ backgroundColor: 'rgba(255, 255, 255, 0.85)' });
                }
                return;
            }
        }

        // 2. Keypad Panel
        if (keypad && keypad.panel && (hit.object === keypad.panel || hit.object === keypad.grabHandle || isDescendant(hit.object, keypad.panel))) {
            if (isGazeSource(controller)) {
                return; // Gaze must NEVER drag or interact with Keypad
            }
            let isKeypadBtn = isInteractive(hit.object, keypad.panel);
            if (!isKeypadBtn && hit.point) {
                const localHit = keypad.panel.worldToLocal(hit.point.clone());
                if (localHit.y < 0.02) {
                    isKeypadBtn = true;
                }
            }
            if (!isKeypadBtn) {
                dragController = controller;
                activeDraggedObject = keypad.panel;
                isActivelyDragging = true;
                
                controller.updateMatrixWorld(true);
                const cPos = new THREE.Vector3();
                const cQuat = new THREE.Quaternion();
                controller.getWorldPosition(cPos);
                controller.getWorldQuaternion(cQuat);
                
                dragStartControllerPos.copy(cPos);
                dragStartCardPos.copy(keypad.panel.position);
                dragStartPos.copy(cPos);
                
                dragOffset.copy(keypad.panel.position).sub(cPos).applyQuaternion(cQuat.clone().invert());
                dragQuaternion.copy(cQuat.clone().invert()).multiply(keypad.panel.quaternion);
                return;
            }
        }

        // 3. Virtual Light: Move the entire VirtualLight3D group directly so position is preserved!
        // Allow dragging initial unpaired cards and unlocked Lighting Group cards
        if (!isGazeSource(controller) && virtualLights && virtualLights.length > 0) {
            for (const vl of virtualLights) {
                const isPaired = !!(vl.realDevice || vl.linkedNodeId || vl.isLightingGroup);
                const canDrag = (!isPaired || (vl.isLightingGroup && !vl.isPositionLocked)) && !vl.isSelectingDevice;
                if (!canDrag || !vl.panel) continue;

                const uiMount = getUIMountObject(vl.panel);
                const isVLHit = (
                    hit.object === vl.panel ||
                    hit.object === vl.grabHandle ||
                    isDescendant(hit.object, vl) ||
                    (uiMount && isDescendant(hit.object, uiMount))
                );
                if (isVLHit) {
                    let isInteractiveClick = isInteractive(hit.object, vl.panel) ||
                        (vl.pairButton && (hit.object === vl.pairButton || isDescendant(hit.object, vl.pairButton)));

                    // Also raycast rendered @pmndrs/uikit mount meshes so hitting an actual UIButton/UISlider is always detected
                    if (!isInteractiveClick && uiMount) {
                        try {
                            uiMount.updateMatrixWorld(true);
                            const uiHits = raycaster.intersectObject(uiMount, true);
                            if (uiHits && uiHits.length > 0) {
                                for (const uikitHit of uiHits) {
                                    if (isInteractive(uikitHit.object, uiMount)) {
                                        isInteractiveClick = true;
                                        break;
                                    }
                                    if (typeof xb !== 'undefined' && xb.core?.interaction?.registry?.resolve) {
                                        const resolved = xb.core.interaction.registry.resolve(uikitHit.object);
                                        let cur = resolved?.logical;
                                        while (cur && cur !== vl.panel) {
                                            if (
                                                cur === vl.pairButton ||
                                                cur.onClick || cur.onInput || cur.onChange ||
                                                cur.name === 'UIButton' || cur.name === 'UISlider' || cur.isButton ||
                                                (typeof xb !== 'undefined' && ((xb.UIButton && cur instanceof xb.UIButton) || (xb.UISlider && cur instanceof xb.UISlider))) ||
                                                (cur.userData && cur.userData.interactive)
                                            ) {
                                                isInteractiveClick = true;
                                                break;
                                            }
                                            cur = cur.parent;
                                        }
                                        if (isInteractiveClick) break;
                                    }
                                }
                            }
                        } catch (_) {}
                    }

                    // Fallback local Y check when hitting grabHandle/panel on an unpaired card:
                    // bottom button band clicks Pair Device; top grab bar, header, and outer margins drag
                    if (!isInteractiveClick && hit.point && !isPaired && (hit.object === vl.grabHandle || hit.object === vl.panel)) {
                        const localHit = vl.worldToLocal(hit.point.clone());
                        if (localHit.y < -0.002 && localHit.y > -0.062 && Math.abs(localHit.x) < 0.16) {
                            isInteractiveClick = true;
                        }
                    }

                    if (!isInteractiveClick) {
                        if (vl.syncTransformFromPanel) vl.syncTransformFromPanel();
                        dragController = controller;
                        activeDraggedObject = vl; // Move group in world space
                        isActivelyDragging = true;
                        vl.isDragging = true;
                        
                        controller.updateMatrixWorld(true);
                        const cPos = new THREE.Vector3();
                        const cQuat = new THREE.Quaternion();
                        controller.getWorldPosition(cPos);
                        controller.getWorldQuaternion(cQuat);
                        
                        dragStartControllerPos.copy(cPos);
                        dragStartCardPos.copy(vl.position);
                        dragStartPos.copy(cPos);
                        vl.hasBeenMoved = true;
                        
                        dragOffset.copy(vl.position).sub(cPos).applyQuaternion(cQuat.clone().invert());
                        dragQuaternion.copy(cQuat.clone().invert()).multiply(vl.quaternion);

                        if (vl.grabBar && vl.grabBar.setStyle) {
                            vl.grabBar.setStyle({ backgroundColor: 'rgba(255, 255, 255, 0.90)' });
                        }
                        return;
                    }
                }
            }
        }
    }
}

function onXRSelectEnd(event) {
    const controller = event ? event.target : null;

    if (dragController && (!controller || dragController === controller)) {
        const selected = activeDraggedObject;
        const wasDragging = isActivelyDragging;
        
        dragController = null;
        activeDraggedObject = null;
        isActivelyDragging = false;

        if (selected) {
            selected.isDragging = false;
            if (selected.grabBar && selected.grabBar.setStyle) {
                selected.grabBar.setStyle({ backgroundColor: 'rgba(255, 255, 255, 0.45)' });
            }
        }

        if (selected && wasDragging) {
            if (hud && selected === hud.panel) {
                hud.menuPos.copy(selected.position);
                hud.menuRot.copy(selected.rotation);
                if (hud.grabBar && hud.grabBar.setStyle) {
                    hud.grabBar.setStyle({ backgroundColor: 'rgba(255, 255, 255, 0.40)' });
                }
                if (typeof hud.syncGrabHandle === 'function') {
                    hud.syncGrabHandle();
                }
                if (typeof hud.enforceDepth === 'function') {
                    hud.enforceDepth();
                }
            }

            let targetVL = null;
            if (typeof VirtualLight3D !== 'undefined' && selected instanceof VirtualLight3D) {
                targetVL = selected;
            } else if (virtualLights) {
                targetVL = virtualLights.find(vl => vl.panel === selected || vl === selected);
            }

            if (targetVL) {
                targetVL.isDragging = false;
                if (targetVL.grabBar && targetVL.grabBar.setStyle) {
                    targetVL.grabBar.setStyle({ backgroundColor: 'rgba(255, 255, 255, 0.45)' });
                }
                if (targetVL.syncTransformFromPanel) targetVL.syncTransformFromPanel();
                if (typeof targetVL.syncGrabHandle === 'function') targetVL.syncGrabHandle();
                if (targetVL.isLightingGroup && targetVL.groupId) {
                    const grp = (typeof groupManager !== 'undefined' && groupManager) ? groupManager.getGroup(targetVL.groupId) : null;
                    if (grp) {
                        grp.position = { x: targetVL.position.x, y: targetVL.position.y, z: targetVL.position.z };
                        grp.quaternion = { x: targetVL.quaternion.x, y: targetVL.quaternion.y, z: targetVL.quaternion.z, w: targetVL.quaternion.w };
                        groupManager.saveGroups(smartHome);
                        console.log(`[Persistence] Updated group position after drag for ${grp.id}:`, grp.position);
                        hud.log(`Saved position for ${grp.name}`, '#FFFFFF');
                        hud.speak(`Saved new position for ${grp.name}.`);
                    }
                } else if (targetVL.realDevice && smartHome && smartHome.saveDeviceAnchor) {
                    const dev = targetVL.realDevice;
                    smartHome.saveDeviceAnchor({
                        id: dev.id,
                        entity_id: dev.id,
                        name: dev.name || dev.id,
                        area: dev.area || 'Other',
                        position: { x: targetVL.position.x, y: targetVL.position.y, z: targetVL.position.z },
                        quaternion: { x: targetVL.quaternion.x, y: targetVL.quaternion.y, z: targetVL.quaternion.z, w: targetVL.quaternion.w },
                        label: targetVL.label
                    }).then(() => {
                        console.log(`[Persistence] Updated anchor after drag for ${dev.id}`);
                        hud.speak(`Saved new position for ${dev.name || targetVL.labelText || 'device'}.`);
                    }).catch(e => console.warn("Save anchor after drag error:", e));
                } else if (targetVL.hasBeenMoved && !targetVL.realDevice && !targetVL.isLightingGroup) {
                    if (hud && typeof hud.speak === 'function') {
                        hud.speak('Moved ' + (targetVL.labelText || 'device') + '.');
                    }
                }
            }
        }
    }
}

function onXRSelect(event) {
    // This triggers on Controller "Select" (Click) - i.e. Button Press
    const controller = event.target;
    
    // If we were dragging, ignore the click
    if (dragController === controller) return;

    // Strict Guard: Gaze should NEVER fire against HUD or Keypad
    if (isGazeSource(controller)) {
        if ((hud && hud.panel) || (keypad && keypad.panel)) {
            tempMatrix.identity().extractRotation(controller.matrixWorld);
            raycaster.ray.origin.setFromMatrixPosition(controller.matrixWorld);
            raycaster.ray.direction.set(0, 0, -1).applyMatrix4(tempMatrix);
            const targets = [];
            if (hud && hud.panel) targets.push(hud.panel);
            if (keypad && keypad.panel) targets.push(keypad.panel);
            const hits = raycaster.intersectObjects(targets, true);
            if (hits && hits.length > 0) {
                return; // Gaze clicks on HUD/Keypad strictly blocked
            }
        }
    }

    // Distant security pass-through card summon (Lock, Cover, Camera) on pointer activation
    if (typeof occlusionManager !== 'undefined' && occlusionManager && virtualLights && virtualLights.length > 0) {
        let activeCam = null;
        try {
            if (xb.renderer && xb.renderer.xr && xb.renderer.xr.isPresenting) {
                activeCam = xb.renderer.xr.getCamera();
            } else if (xb.camera && xb.camera.isCamera) {
                activeCam = xb.camera;
            } else if (typeof xb !== 'undefined' && xb.core && xb.core.camera) {
                activeCam = xb.core.camera;
            }
        } catch (_) {}

        if (activeCam && typeof activeCam.getWorldPosition === 'function') {
            tempMatrix.identity().extractRotation(controller.matrixWorld);
            raycaster.ray.origin.setFromMatrixPosition(controller.matrixWorld);
            raycaster.ray.direction.set(0, 0, -1).applyMatrix4(tempMatrix);

            const ctrlPos = new THREE.Vector3();
            controller.getWorldPosition(ctrlPos);

            let bestSummonCard = null;
            let bestSummonAngle = Infinity;
            for (const vl of virtualLights) {
                if (!vl || vl.isSummonedToFoV || vl._isTransitioningSummon || vl._isTransitioningReturn) continue;
                if (vl._summonCooldownUntil && performance.now() < vl._summonCooldownUntil) continue;
                if (occlusionManager.isSecurityPassThrough(vl)) {
                    const cardPos = new THREE.Vector3();
                    vl.getWorldPosition(cardPos);
                    if (ctrlPos.distanceTo(cardPos) > 0.50) {
                        const match = typeof occlusionManager.isRayNearSecurityCard === 'function'
                            ? occlusionManager.isRayNearSecurityCard(raycaster.ray, vl)
                            : null;
                        if (match && match.angleDeg < bestSummonAngle) {
                            bestSummonAngle = match.angleDeg;
                            bestSummonCard = vl;
                        }
                    }
                }
            }
            if (bestSummonCard) {
                occlusionManager.summonCardToFoV(bestSummonCard, activeCam);
                return;
            }
        }
    }
}

import * as xb from 'xrblocks';

// Configure UI theme to use crisp white primary color for sliders & accents instead of default light blue
if (xb.ui && xb.ui.setTheme) {
    xb.ui.setTheme({
        colors: {
            primary: '#FFFFFF',
            outline: 'rgba(255, 255, 255, 0.30)',
        }
    });
}
import { AuthManager } from './auth.js';
import { CameraManager } from './webrtc.js';
import { VisionManager } from './vision.js?v=29';
import { FirebaseHAIntegration } from './services/firebase-ha-integration.js?v=61';
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.10.0/firebase-app.js';
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-simd-compat';
import { HUDManager } from './hud.js?v=36';
import { VirtualKeypad } from './keypad.js?v=33';
import { GroupManager } from './services/group-manager.js';
import { OcclusionManager, applyDepthBypassToUIRoot, applyOpacityToUIRoot, getUIMountObject } from './services/occlusion-manager.js?v=22';
import { AuxiliaryRoomMenu } from './components/auxiliary-room-menu.js?v=37';
import {
    describeDeviceState,
    describeSpatialLocation,
    describeHueName,
    describeColorTempName,
    describeHomeSummary,
    describeDetectedDevices,
    formatSpokenTemperature,
    describeHvacMode,
    expandLitterRobotStatus
} from './services/audio-guidance.js?v=1';

// Globals
const auth = new AuthManager();
const camera = new CameraManager('webrtc-video');
const vision = new VisionManager();
let smartHome = null;
const groupManager = new GroupManager();
const occlusionManager = new OcclusionManager();
let roomMenu = null;

// XR State
let realDevices = []; 
let virtualLights = []; 
let lastScanTime = 0;
const SCAN_INTERVAL = 30000; 
const hud = new HUDManager();

// Expose diagnostic instances to window for DevConsole access
if (typeof window !== 'undefined') {
    window.xb = xb;
    window.hud = hud;
    window.occlusionManager = occlusionManager;
    Object.defineProperty(window, 'virtualLights', {
        get: () => virtualLights,
        configurable: true
    });
}

function getActiveXRCamera() {
    try {
        if (xb.renderer && xb.renderer.xr && xb.renderer.xr.isPresenting) {
            return xb.renderer.xr.getCamera();
        }
        if (xb.camera && xb.camera.isCamera) return xb.camera;
        if (xb.core && xb.core.camera) return xb.core.camera;
    } catch (_) {}
    return null;
}

// Wire up HUD Scan Event
hud.onScanToggle = () => toggleScan();
hud.onOpenRoomMenu = () => {
    const activeCam = getActiveXRCamera() || camera;
    if (!roomMenu) {
        roomMenu = new AuxiliaryRoomMenu({
            scene: (xb.scene || (typeof scene !== 'undefined' ? scene : null)),
            smartHome,
            virtualLights,
            onSpeak: (text, opts) => hud.speak(text, opts),
            onLocate: (dev, targetVL, menuCam) => {
                const cam = getActiveXRCamera() || menuCam;
                const stateSummary = describeDeviceState(targetVL || dev, { includeArea: true });
                if (targetVL) {
                    const targetPos = new THREE.Vector3();
                    targetVL.getWorldPosition(targetPos);
                    const spatialDir = describeSpatialLocation(targetPos, cam, {
                        isOccluded: targetVL.isOccluded,
                        isPassThroughOccluded: targetVL.isPassThroughOccluded
                    });
                    const locationSentence = spatialDir ? ` It is ${spatialDir}.` : '';
                    hud.speak(`Locating ${stateSummary}${locationSentence}`);
                    hud.log(`Locating ${dev.name || dev.id}${spatialDir ? ` (${spatialDir})` : ''}`, '#FFFFFF');
                } else {
                    hud.speak(`${stateSummary} This device does not have a saved 3D location in this room yet.`);
                    hud.log(`${dev.name || dev.id} is not anchored in 3D space`, '#FFFFFF');
                }
            }
        });
    } else {
        roomMenu.virtualLights = virtualLights;
    }
    roomMenu.toggle(activeCam);
};

occlusionManager.onSummonStateChanged = (card, isSummoned) => {
    const devName = card.labelText || 'device';
    if (isSummoned) {
        const stateSummary = describeDeviceState(card, { includeArea: true });
        hud.speak(`${stateSummary} Brought directly in front of you. You can interact now or select Return to Anchor.`);
        hud.log(`Summoned ${devName}`, '#FFFFFF');
    } else {
        const area = card.realDevice?.area;
        const areaText = (area && area !== 'Other') ? ` in ${area}` : '';
        hud.speak(`Returned ${devName} to its saved location${areaText}.`);
        hud.log(`Returned ${devName} to anchor`, '#FFFFFF');
    }
};
hud.onResetPairings = async () => {
    const pairedCount = virtualLights.filter(vl => vl.realDevice || vl.linkedNodeId).length;
    hud.speak(pairedCount > 0 ? `Clearing ${pairedCount} saved device ${pairedCount === 1 ? 'pairing' : 'pairings'}.` : 'Clearing all saved device pairings.');
    hud.log("Clearing pairings...", '#FFFFFF');
    try {
        if (smartHome && smartHome.resetAllAnchors) {
            await smartHome.resetAllAnchors();
        }
        
        // Remove paired virtual lights from scene
        const remaining = [];
        for (const vl of virtualLights) {
            if (vl.realDevice || vl.linkedNodeId) {
                if (vl.parent) {
                    vl.parent.remove(vl);
                } else if (xb.scene) {
                    xb.scene.remove(vl);
                } else if (xb.remove) {
                    xb.remove(vl);
                }
            } else {
                remaining.push(vl);
            }
        }
        virtualLights = remaining;
        hud.speak(pairedCount > 0
            ? `All ${pairedCount} saved device ${pairedCount === 1 ? 'pairing' : 'pairings'} cleared. Select Start Scan to detect devices again.`
            : 'All saved pairings cleared.');
        hud.log("All pairings cleared.", '#FFFFFF');
    } catch (err) {
        console.error("Reset pairings error:", err);
        hud.speak('Error clearing device pairings. Please try again.');
        hud.log("Error clearing pairings", '#FF5555');
    }
};

const keypad = new VirtualKeypad();
if (typeof window !== 'undefined') window.keypad = keypad;
let videoPlane = null;
let selectedLight = null; 
let isScanning = false;
let isConfiguring = false; 
let configIndex = 0;

// Setup Configuration UI
async function setupUI() {
    const overlay = document.getElementById('config-overlay');
    const startBtn = document.getElementById('start-btn');
    const saveBtn = document.getElementById('save-btn');
    const geminiInput = document.getElementById('gemini-key');
    const haTokenInput = document.getElementById('ha-token');
    const haUrlInput = document.getElementById('ha-url');
    const googleLoginBtn = document.getElementById('google-login-btn');
    const signoutBtn = document.getElementById('signout-btn');
    const unauthView = document.getElementById('unauth-view');
    const authView = document.getElementById('auth-view');
    const userPhoto = document.getElementById('user-photo');
    const userDisplayName = document.getElementById('user-display-name');
    const userEmail = document.getElementById('user-email');
    const statusMsg = document.getElementById('config-status');

    // 1. Fetch Cloud Function backend config first
    let backendConfig = null;
    try {
        const configRes = await fetch('https://us-central1-xrhome-009ef8.cloudfunctions.net/getConfig');
        if (configRes.ok) {
            backendConfig = await configRes.json();
        }
    } catch (e) {
        console.warn("Could not pre-fetch remote config in setupUI:", e);
    }

    if (!backendConfig) backendConfig = { projectId: 'xrhome-009ef8' };

    // 2. Initialize Firebase Auth
    if (backendConfig.firebaseApiKey) {
        auth.initFirebase({
            apiKey: backendConfig.firebaseApiKey,
            authDomain: `${backendConfig.projectId}.firebaseapp.com`,
            projectId: backendConfig.projectId,
            databaseURL: `https://${backendConfig.projectId}-default-rtdb.firebaseio.com/`
        });
    }

    // Helper to update UI based on authentication status and user-isolated config
    function updateAuthUI(user, userConfig) {
        if (user) {
            if (unauthView) unauthView.style.display = 'none';
            if (authView) authView.style.display = 'flex';
            if (userDisplayName) userDisplayName.innerText = user.displayName || 'Google User';
            if (userEmail) userEmail.innerText = user.email || user.uid;
            if (userPhoto) {
                if (user.photoURL) {
                    userPhoto.src = user.photoURL;
                    userPhoto.style.display = 'block';
                } else {
                    userPhoto.style.display = 'none';
                }
            }
            if (geminiInput) geminiInput.value = userConfig?.geminiKey || '';
            if (haTokenInput) haTokenInput.value = userConfig?.haToken || '';
            if (haUrlInput) haUrlInput.value = userConfig?.haUrl || '';
            if (statusMsg) {
                statusMsg.style.color = '#4caf50';
                statusMsg.innerText = `Connected as ${user.email}. Keys stored exclusively under your user profile.`;
            }
        } else {
            if (unauthView) unauthView.style.display = 'block';
            if (authView) authView.style.display = 'none';
            if (geminiInput) geminiInput.value = auth.config.geminiKey || '';
            if (haTokenInput) haTokenInput.value = auth.config.haToken || '';
            if (haUrlInput) haUrlInput.value = auth.config.haUrl || '';
            if (statusMsg) {
                statusMsg.style.color = '#aaa';
                statusMsg.innerText = 'Sign in with Google to protect and isolate your smart home pairings.';
            }
        }
    }

    // Wire up auth state listener
    auth.onUserChanged = (user, config) => {
        updateAuthUI(user, config);
        if (config?.geminiKey) {
            vision.init(config.geminiKey);
        }
    };

    // Initialize display with current local state
    updateAuthUI(auth.getUser(), auth.config);

    // Google Sign-in button
    if (googleLoginBtn) {
        googleLoginBtn.addEventListener('click', async () => {
            try {
                if (statusMsg) {
                    statusMsg.style.color = '#4285f4';
                    statusMsg.innerText = 'Signing in with Google...';
                }
                const user = await auth.signInWithGoogle();
                if (statusMsg) {
                    statusMsg.style.color = '#4caf50';
                    statusMsg.innerText = `Welcome, ${user.displayName || user.email}!`;
                }
            } catch (err) {
                console.error("Google Sign-In Error:", err);
                if (statusMsg) {
                    statusMsg.style.color = '#f44336';
                    statusMsg.innerText = `Sign-in error: ${err.message || 'Cancelled'}`;
                }
            }
        });
    }

    // Sign out button
    if (signoutBtn) {
        signoutBtn.addEventListener('click', async () => {
            await auth.signOut();
            if (statusMsg) {
                statusMsg.style.color = '#aaa';
                statusMsg.innerText = 'Signed out. Personal pairings disconnected.';
            }
        });
    }

    // Save Keys button
    if (saveBtn) {
        saveBtn.addEventListener('click', async () => {
            const newConfig = {
                geminiKey: geminiInput ? geminiInput.value.trim() : '',
                haToken: haTokenInput ? haTokenInput.value.trim() : '',
                haUrl: haUrlInput ? haUrlInput.value.trim() : ''
            };
            if (statusMsg) {
                statusMsg.style.color = '#4285f4';
                statusMsg.innerText = 'Saving configuration...';
            }
            try {
                await auth.saveUserConfig(newConfig);
                if (newConfig.geminiKey) {
                    vision.init(newConfig.geminiKey);
                }
                if (statusMsg) {
                    statusMsg.style.color = '#4caf50';
                    statusMsg.innerText = auth.currentUser 
                        ? 'Credentials saved securely under your Google profile!' 
                        : 'Credentials saved locally.';
                }
            } catch (e) {
                if (statusMsg) {
                    statusMsg.style.color = '#f44336';
                    statusMsg.innerText = `Save failed: ${e.message}`;
                }
            }
        });
    }

    // Launch Demo button
    startBtn.addEventListener('click', async () => {
        const newConfig = {
            geminiKey: geminiInput ? geminiInput.value.trim() : '',
            haToken: haTokenInput ? haTokenInput.value.trim() : '',
            haUrl: haUrlInput ? haUrlInput.value.trim() : ''
        };

        if (!newConfig.geminiKey && !backendConfig?.geminiKey) {
            if (statusMsg) {
                statusMsg.style.color = '#f44336';
                statusMsg.innerText = 'Please enter a Gemini API Key to proceed.';
            }
            return;
        }

        try {
            await auth.saveUserConfig(newConfig);
            if (newConfig.geminiKey) {
                vision.init(newConfig.geminiKey);
            }
        } catch (e) {
            console.warn("Could not save user config before launch:", e);
        }

        overlay.style.display = 'none';
        initApp(backendConfig);
    });
}

function toTitleCase(str) {
    if (!str || typeof str !== 'string') return '';
    return str.replace(/\b\w/g, c => c.toUpperCase());
}

function hslToRgb(h, s = 1.0, l = 0.5) {
    h = ((h % 360) + 360) % 360;
    const c = (1 - Math.abs(2 * l - 1)) * s;
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    const m = l - c / 2;
    let r1 = 0, g1 = 0, b1 = 0;
    if (h < 60) { r1 = c; g1 = x; b1 = 0; }
    else if (h < 120) { r1 = x; g1 = c; b1 = 0; }
    else if (h < 180) { r1 = 0; g1 = c; b1 = x; }
    else if (h < 240) { r1 = 0; g1 = x; b1 = c; }
    else if (h < 300) { r1 = x; g1 = 0; b1 = c; }
    else { r1 = c; g1 = 0; b1 = x; }
    return [Math.round((r1 + m) * 255), Math.round((g1 + m) * 255), Math.round((b1 + m) * 255)];
}

function kelvinToHex(k) {
    const temp = k / 100;
    let r, g, b;
    if (temp <= 66) {
        r = 255;
        g = Math.max(0, Math.min(255, 99.4708025861 * Math.log(temp) - 161.1195681661));
        b = temp <= 19 ? 0 : Math.max(0, Math.min(255, 138.5177312231 * Math.log(temp - 10) - 305.0447927307));
    } else {
        r = Math.max(0, Math.min(255, 329.698727446 * Math.pow(temp - 60, -0.1332047592)));
        g = Math.max(0, Math.min(255, 288.1221695283 * Math.pow(temp - 60, -0.0755148492)));
        b = 255;
    }
    const toHex = (n) => Math.round(n).toString(16).padStart(2, '0');
    return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

function hexToHue(hex) {
    if (!hex || typeof hex !== 'string') return 0;
    hex = hex.replace('#', '');
    if (hex.length === 3) hex = hex.split('').map(c => c + c).join('');
    if (hex.length !== 6) return 0;
    const r = parseInt(hex.slice(0, 2), 16) / 255;
    const g = parseInt(hex.slice(2, 4), 16) / 255;
    const b = parseInt(hex.slice(4, 6), 16) / 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    const d = max - min;
    if (d === 0) return 0;
    let h;
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h = Math.round(h * 60);
    if (h < 0) h += 360;
    return h;
}

function toFahrenheit(val, unit) {
    if (val === undefined || val === null || val === 'unknown' || val === 'unavailable') return null;
    const num = Number(val);
    if (isNaN(num)) return null;
    const u = String(unit || '').toUpperCase();
    if (u.includes('F')) {
        return Math.round(num);
    }
    // Convert Celsius to Fahrenheit
    return Math.round((num * 9 / 5) + 32);
}

function formatCompletionTimestamp(isoString) {
    if (!isoString || isoString === 'unknown' || isoString === 'unavailable') return null;
    const d = new Date(isoString);
    if (isNaN(d.getTime())) return null;
    
    let timeZone = undefined;
    try {
        timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
    } catch (_) {}

    const now = new Date();
    const isToday = d.toDateString() === now.toDateString();
    
    const timePart = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', timeZone });
    if (isToday) {
        return `Today at ${timePart}`;
    } else {
        const datePart = d.toLocaleDateString([], { month: 'short', day: 'numeric', timeZone });
        return `${datePart}, ${timePart}`;
    }
}

function formatDishwasherRemainingTime(val, unit) {
    if (!val || val === 'unknown' || val === 'unavailable') return null;
    
    let totalSeconds = null;
    if (typeof val === 'string' && (val.includes('T') || val.includes('-'))) {
        const d = new Date(val);
        if (!isNaN(d.getTime())) {
            totalSeconds = Math.max(0, Math.floor((d.getTime() - Date.now()) / 1000));
        }
    }
    
    if (totalSeconds === null) {
        const num = Number(val);
        if (isNaN(num)) return String(val);
        
        if (unit === 's' || unit === 'seconds' || unit === 'sec') {
            totalSeconds = num;
        } else if (unit === 'min' || unit === 'minutes' || unit === 'm') {
            totalSeconds = num * 60;
        } else if (unit === 'h' || unit === 'hours') {
            totalSeconds = num * 3600;
        } else {
            totalSeconds = num > 300 ? num : num * 60;
        }
    }
    
    if (totalSeconds < 60) {
        return 'Less than a minute';
    }
    
    const totalMinutes = Math.floor(totalSeconds / 60);
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    
    if (hours > 0) {
        return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
    } else {
        return `${minutes}m`;
    }
}

function formatLitterRobotStatus(rawStatus) {
    if (!rawStatus || rawStatus === 'unknown' || rawStatus === 'unavailable') return 'Ready';
    const s = String(rawStatus).trim().toLowerCase();
    
    // Comprehensive Home Assistant status_code mapping for Litter-Robot
    const map = {
        'rdy': 'Ready',
        'ccc': 'Clean Cycle Complete',
        'ccp': 'Clean Cycle In Progress',
        'cd': 'Cat Detected',
        'csf': 'Cat Sensor Fault',
        'csi': 'Cat Sensor Interrupted',
        'cst': 'Cat Sensor Timing',
        'df1': 'Drawer Almost Full (2 Cycles Left)',
        'df2': 'Drawer Almost Full (1 Cycle Left)',
        'dfs': 'Drawer Full',
        'dhf': 'Dump + Home Position Fault',
        'dpf': 'Dump Position Fault',
        'ec': 'Empty Cycle',
        'hpf': 'Home Position Fault',
        'off': 'Off',
        'offline': 'Offline',
        'otf': 'Overtorque Fault',
        'p': 'Paused',
        'pd': 'Pinch Detect',
        'pwrd': 'Powering Down',
        'pwru': 'Powering Up',
        'scf': 'Cat Sensor Fault (Startup)',
        'sdf': 'Drawer Full (Startup)',
        'spf': 'Pinch Detect (Startup)',
        'docked': 'Ready',
        'cleaning': 'Cleaning'
    };

    if (map[s]) return map[s];

    // Fallback: humanize snake_case or abbreviations
    return String(rawStatus).replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase());
}

function formatHvacMode(rawMode) {
    if (!rawMode) return 'Heat';
    const m = String(rawMode).toLowerCase().trim();
    if (m === 'heat') return 'Heat';
    if (m === 'cool') return 'Cool';
    if (m === 'heat_cool') return 'Heat / Cool';
    if (m === 'auto') return 'Auto';
    if (m === 'fan_only') return 'Fan Only';
    if (m === 'dry') return 'Dry';
    if (m === 'off') return 'Off';
    return m.replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase());
}

function getHvacModeIcon(rawMode) {
    const m = String(rawMode || '').toLowerCase().trim();
    if (m === 'heat') return 'whatshot';
    if (m === 'cool') return 'ac_unit';
    if (m === 'heat_cool' || m === 'auto') return 'autorenew';
    if (m === 'fan_only') return 'mode_fan';
    if (m === 'dry') return 'water_drop';
    if (m === 'off') return 'power_settings_new';
    return 'thermostat';
}


// --- Animated Depth Mesh Scanning Web ---
class ScanningWebEffect {
    constructor() {
        // Wide-angle hemispherical dome covering the user's active camera space
        const geom = new THREE.SphereGeometry(3.5, 48, 36, 0, Math.PI * 2, 0, Math.PI * 0.7);
        
        const vertexShader = `
            varying vec3 vWorldPos;
            varying float vDist;
            void main() {
                vec4 wp = modelMatrix * vec4(position, 1.0);
                vWorldPos = wp.xyz;
                vDist = length(position);
                gl_Position = projectionMatrix * viewMatrix * wp;
            }
        `;

        const fragmentShader = `
            uniform float uTime;
            uniform float uOpacity;
            varying vec3 vWorldPos;
            varying float vDist;

            // Google Turbo Colormap polynomial (authentic multi-color rainbow)
            vec3 TurboColormap(in float x) {
                const vec4 kRedVec4 = vec4(0.55305649, 3.00913185, -5.46192616, -11.11819092);
                const vec4 kGreenVec4 = vec4(0.16207513, 0.17712472, 15.24091500, -36.50657960);
                const vec4 kBlueVec4 = vec4(-0.05195877, 5.18000081, -30.94853351, 81.96403246);
                const vec2 kRedVec2 = vec2(27.81927491, -14.87899417);
                const vec2 kGreenVec2 = vec2(25.95549545, -5.02738237);
                const vec2 kBlueVec2 = vec2(-86.53476570, 30.23299484);

                vec4 v4 = vec4(1.0, x, x * x, x * x * x);
                vec2 v2 = v4.zw * v4.z;
                return clamp(vec3(
                    dot(v4, kRedVec4)   + dot(v2, kRedVec2),
                    dot(v4, kGreenVec4) + dot(v2, kGreenVec2),
                    dot(v4, kBlueVec4)  + dot(v2, kBlueVec2)
                ), 0.0, 1.0);
            }

            void main() {
                // Outward traveling phasing wave across the scanning web
                float wavePhase = fract(vDist * 0.35 - uTime * 0.8);
                float wavePulse = smoothstep(0.0, 0.3, wavePhase) * smoothstep(1.0, 0.5, wavePhase);
                
                // Color shifts dynamically through Turbo Colormap spectrum
                float colorCoord = fract(wavePhase + uTime * 0.25 + vWorldPos.y * 0.15);
                vec3 col = TurboColormap(colorCoord);
                
                // Fine cybernetic grid ripple
                float ripple = 0.6 + 0.4 * sin(vDist * 14.0 - uTime * 6.0);
                vec3 finalColor = col * (1.3 * ripple + 0.5);

                gl_FragColor = vec4(finalColor, uOpacity * (0.4 + 0.6 * wavePulse));
            }
        `;

        this.uniforms = {
            uTime: { value: 0 },
            uOpacity: { value: 0.85 }
        };

        const mat = new THREE.ShaderMaterial({
            uniforms: this.uniforms,
            vertexShader,
            fragmentShader,
            wireframe: true,
            transparent: true,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
            side: THREE.DoubleSide
        });

        this.mesh = new THREE.Mesh(geom, mat);
        this.mesh.visible = false;
        this.mesh.renderOrder = 999;
    }

    update(activeCam) {
        // Disabled per user request
        return;
    }

    show() {
        // Disabled per user request
        this.mesh.visible = false;
    }

    hide() {
        this.mesh.visible = false;
    }
}
const scanningWeb = new ScanningWebEffect();

// Category icon helper for smart appliances and devices
function getCategoryIcon(cat, domain, labelOrId = '') {
    const key = (domain || cat || '').toLowerCase();
    const extra = (labelOrId || '').toLowerCase();
    if (key.includes('doorbell') || extra.includes('doorbell')) return 'doorbell';
    if (key.includes('garage') || key.includes('cover') || key.includes('overhead') || extra.includes('garage')) return 'garage';
    if (key.includes('lock')) return 'lock';
    if (key.includes('vacuum') || key.includes('roborock') || key.includes('roomba')) return 'cleaning_services';
    if (key.includes('litter') || key.includes('pet')) return 'pets';
    if (key.includes('dish')) return 'kitchen';
    if (key.includes('oven') || key.includes('stove') || key.includes('range')) return 'microwave';
    if (key.includes('washer') || key.includes('dryer') || key.includes('laundry')) return 'local_laundry_service';
    if (key.includes('climate') || key.includes('thermostat')) return 'thermostat';
    if (key.includes('camera') || key.includes('cam') || extra.includes('camera')) return 'videocam';
    if (key.includes('media') || key.includes('tv')) return 'tv';
    if (key.includes('switch') || key.includes('plug')) return 'toggle_on';
    return 'lightbulb';
}

// --- 3D Virtual Device / Light (AR/XR) ---
class VirtualLight3D extends THREE.Group {
  constructor(geminiData, labelText, width = 0.36, height = 0.5) {
      super();
      this.geminiData = geminiData; // Keep for xmin/xmax/ymin/ymax
      this.category = (geminiData && geminiData.category) || 'light';
      this.originalLabel = toTitleCase(labelText) || (this.category ? `Smart ${toTitleCase(this.category)}` : "Device");
      this.labelText = this.originalLabel;
      this.label = this.labelText; // Alias for pairing logic
      this.isOn = false;
      this.brightness = 100;
      this.colorTemp = 2700;
      this.currentHue = 0;
      this.realDevice = null;
      this.linkedNodeId = null; 
      this.isSelectingDevice = false;
      this.devicePage = 0;
      this.expandedAreas = new Set();
      this.hasCollapsedRecommended = false;
      this.hasBeenMoved = false;

      // Adaptive UI & Grouping properties
      this.isLightingGroup = (geminiData && (geminiData.type === 'lighting_group' || geminiData.isLightingGroup)) || false;
      this.groupId = (geminiData && geminiData.groupId) || null;
      this.memberIds = (geminiData && geminiData.memberIds) || [];
      const isPaired = !!(this.realDevice || this.linkedNodeId || this.isLightingGroup);
      // Group UICards and unpaired cards are NEVER condensed. Only paired individual devices condense.
      this.isCondensed = isPaired && !this.isLightingGroup;
      this.isProximityExpanded = !isPaired || this.isLightingGroup;
      this.isDraggingSlider = false;
      this.lastProximityTime = 0;
      this.isPassThrough = false;
      this.isPassThroughOccluded = false;
      this.isSummonedToFoV = false;
      this.isDistantIconMode = false;
      this.distantHitCollider = null;
      this._targetOpacity = 1.0;
      this._isTransitioningSummon = false;
      this._isTransitioningReturn = false;
      this._isTransitioningDistantMode = false;
      this._hasInitializedDistantState = false;

      const cat = (this.category || '').toLowerCase();
      const isLightOrSwitch = !cat || cat.includes('light') || cat.includes('lamp') || cat.includes('switch') || cat === 'device';
      this.deviceFilterMode = isLightOrSwitch ? 'room' : 'recommended';

      // 3. Label + Interface (UICard)
      this.panelWidth = width;
      this.panelHeight = height;
      this.panel = null;
      this.grabHandle = null;
      this.grabBar = null;
      this.pairButton = null;
      this.isDragging = false;
      this._canDrag = false;
      this._scaleAnimStartTime = null;

      this.rebuildPanel();
      
      this.xmin = geminiData.xmin;
      this.xmax = geminiData.xmax;
      this.ymin = geminiData.ymin;
      this.ymax = geminiData.ymax;
  }

  getCondensedTelemetryText() {
      const domain = (this.realDevice && this.realDevice.domain) ? this.realDevice.domain : (this.realDevice && this.realDevice.id ? this.realDevice.id.split('.')[0] : (this.category || 'light'));
      const cat = (this.category || domain || 'light').toLowerCase();
      
      if (this.isLightingGroup) {
          const count = this.memberIds ? this.memberIds.length : '';
          return this.isOn ? `💡 ON (${this.brightness}%) • Group (${count})` : '⚫ OFF';
      }
      if (domain === 'light' || cat.includes('light') || cat.includes('lamp')) {
          return this.isOn ? `💡 ON (${this.brightness}%) • ${this.colorTemp || 2700}K` : '⚫ OFF';
      }
      if (domain === 'switch' || cat.includes('switch') || cat.includes('plug')) {
          return this.isOn ? '🔌 ON' : '⚫ OFF';
      }
      if (domain === 'lock' || cat.includes('lock')) {
          const lState = (this.realDevice?.state || (this.isOn ? 'locked' : 'unlocked')).toUpperCase();
          return lState === 'LOCKED' ? '🔒 LOCKED' : '🔓 UNLOCKED';
      }
      if (domain === 'cover' || domain === 'garage_door' || cat.includes('garage') || cat.includes('cover')) {
          const cState = (this.realDevice?.state || 'closed').toUpperCase();
          return `🚪 ${cState}`;
      }
      if (domain === 'climate' || cat.includes('climate') || cat.includes('thermostat')) {
          const curTemp = this.realDevice?.attributes?.current_temperature || 72;
          const targetTemp = this.realDevice?.attributes?.temperature || 70;
          return `🌡️ ${curTemp}°F (Set: ${targetTemp}°F)`;
      }
      if (domain === 'vacuum') {
          const vState = (this.realDevice?.state || 'docked').toUpperCase();
          const batt = this.realDevice?.attributes?.battery_level ? ` • ${this.realDevice.attributes.battery_level}%` : '';
          return `🧹 ${vState}${batt}`;
      }
      if (domain === 'dishwasher' || cat.includes('dishwasher')) {
          const dState = (this.realDevice?.state || 'idle').toUpperCase();
          return `🍽️ ${dState}`;
      }
      if (domain === 'oven' || cat.includes('oven')) {
          const oState = (this.realDevice?.state || 'off').toUpperCase();
          return `🍳 ${oState}`;
      }
      if (domain === 'litter_robot') {
          const rState = (this.realDevice?.state || 'ready').toUpperCase();
          return `🐱 ${rState}`;
      }
      return this.isOn ? 'ON' : 'OFF';
  }

  syncTransformFromPanel() {
      if (this.panel && (this.panel.position.lengthSq() > 0.0001 || Math.abs(this.panel.quaternion.x) > 0.0001 || Math.abs(this.panel.quaternion.y) > 0.0001 || Math.abs(this.panel.quaternion.z) > 0.0001 || Math.abs(this.panel.quaternion.w - 1) > 0.0001)) {
          const worldPos = new THREE.Vector3();
          const worldQuat = new THREE.Quaternion();
          this.panel.getWorldPosition(worldPos);
          this.panel.getWorldQuaternion(worldQuat);
          if (this.parent) {
              this.parent.worldToLocal(worldPos);
              const parentWorldQuat = new THREE.Quaternion();
              this.parent.getWorldQuaternion(parentWorldQuat);
              worldQuat.premultiply(parentWorldQuat.invert());
          }
          this.position.copy(worldPos);
          this.quaternion.copy(worldQuat);
          this.panel.position.set(0, 0, 0);
          this.panel.quaternion.identity();
          this.hasBeenMoved = true;
      }
  }
  
  syncGrabHandle() {
      if (this.grabHandle) {
          this.grabHandle.visible = (this.visible !== false && this.panel && this.panel.visible !== false && !!this._canDrag);
          this.updateMatrixWorld(true);
          this.grabHandle.updateMatrixWorld(true);
      }
  }

  rebuildPanel() {
      this.syncTransformFromPanel();

      if (this.isLightingGroup && this.groupId && typeof groupManager !== 'undefined' && groupManager) {
          const grp = groupManager.getGroup(this.groupId);
          if (grp) {
              if (this.isPositionLocked && grp.position) {
                  this.position.set(grp.position.x, grp.position.y, grp.position.z);
                  if (grp.quaternion) {
                      this.quaternion.set(grp.quaternion.x, grp.quaternion.y, grp.quaternion.z, grp.quaternion.w);
                  }
              } else if (this.hasBeenMoved) {
                  grp.position = { x: this.position.x, y: this.position.y, z: this.position.z };
                  grp.quaternion = { x: this.quaternion.x, y: this.quaternion.y, z: this.quaternion.z, w: this.quaternion.w };
              }
          }
      }

      const isPaired = !!(this.realDevice || this.linkedNodeId || this.isLightingGroup);
      const canDrag = (!isPaired || (this.isLightingGroup && !this.isPositionLocked)) && !this.isSelectingDevice;
      this._canDrag = canDrag;
      
      // Synchronously remove any existing panel, grab collider, distant icon collider, and extra UI card children without disposing shared resources
      if (this.grabHandle) {
          this.remove(this.grabHandle);
          this.grabHandle.geometry?.dispose();
          this.grabHandle.material?.dispose();
          this.grabHandle = null;
      }
      if (this.distantHitCollider) {
          this.remove(this.distantHitCollider);
          this.distantHitCollider.geometry?.dispose();
          this.distantHitCollider.material?.dispose();
          this.distantHitCollider = null;
      }
      this.grabBar = null;
      this.pairButton = null;

      if (this.panel) {
          const oldPanel = this.panel;
          this.remove(oldPanel);
          this.panel = null;
      }
      const toRemove = [];
      this.children.forEach(c => {
          if (c !== this.mesh && c !== this.iconHitMesh) {
              toRemove.push(c);
          }
      });
      toRemove.forEach(c => {
          this.remove(c);
      });

      if (this.isSelectingDevice) {
          this._buildDeviceListUI();
          return;
      }

      const isOn = this.isOn;
      const stateColor = this.stateColor !== undefined ? this.stateColor : '#FFFFFF';
      
      const domain = (this.realDevice && this.realDevice.domain) ? this.realDevice.domain : (this.realDevice && this.realDevice.id ? this.realDevice.id.split('.')[0] : (this.category || 'light'));
      const cat = (this.category || domain || 'light').toLowerCase();
      const labelOrId = `${this.labelText || ''} ${this.realDevice?.id || ''}`;
      const catIcon = getCategoryIcon(cat, domain, labelOrId);

      // --- DISTANT SECURITY ICON MODE (> 3m away for Cameras, Doorbells, Locks, Covers) ---
      if (isPaired && !this.isLightingGroup && this.isDistantIconMode && !this.isSummonedToFoV) {
          this._buildDistantIconPanel(domain, cat, catIcon);
          return;
      }

      // --- OPTION C: SINGLE PERSISTENT CARD WITH DYNAMIC HEIGHT EXPANSION ---
      // Unpaired cards and lighting groups are ALWAYS in full display mode
      const isExpanded = !isPaired || this.isLightingGroup || !this.isCondensed || this.isProximityExpanded || this.isSummonedToFoV;

      // Card Header: Category Icon + Device Label (always clean white)
      const labelText = new xb.UIText({
          text: this.labelText,
          style: {
              fontSize: 16,
              fontWeight: 'bold',
              color: '#FFFFFF',
              textAlign: 'center',
          }
      });

      this._headerRow = new xb.UIPanel({
          style: {
              width: '100%',
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 8,
          },
          children: [
              new xb.UIIcon({
                  icon: catIcon,
                  style: { width: 20, height: 20, color: '#FFFFFF' }
              }),
              labelText
          ]
      });

      // Compact Telemetry / Status Row (visible ONLY for paired individual devices in compact resting state)
      this._telemetryRow = null;
      this._telemetryText = null;
      if (isPaired && !this.isLightingGroup) {
          const telemetry = this.getCondensedTelemetryText();
          this._telemetryText = new xb.UIText({
              text: telemetry,
              style: {
                  fontSize: 13,
                  fontWeight: 'bold',
                  color: this.isOn ? '#FFFFFF' : 'rgba(255, 255, 255, 0.75)',
                  textAlign: 'center',
              }
          });

          this._telemetryRow = new xb.UIPanel({
              style: {
                  width: '100%',
                  alignItems: 'center',
                  justifyContent: 'center',
                  paddingTop: 2,
                  display: isExpanded ? 'none' : 'flex',
              },
              children: [this._telemetryText]
          });
      }

      let returnBtn = null;
      if (this.isSummonedToFoV) {
          returnBtn = new xb.UIButton({
              label: 'Return to Anchor',
              icon: 'undo',
              style: {
                  width: '100%',
                  height: 32,
                  borderRadius: 8,
                  backgroundColor: 'rgba(255, 255, 255, 0.16)',
                  borderWidth: 1,
                  borderColor: '#FFFFFF',
                  color: '#FFFFFF',
                  fontSize: 12
              },
              onClick: () => {
                  this._summonCooldownUntil = performance.now() + 2000;
                  this._gazeFocusStartTime = null;
                  this._lastGazeLostTime = null;
                  this._gazeDwellTime = 0;
                  this._pointerDwellTime = 0;
                  if (typeof occlusionManager !== 'undefined') {
                      occlusionManager.returnSummonedCard(this);
                  }
              }
          });
      }

      // Reusable Unpair Button
      const makeUnpairBtn = () => new xb.UIButton({
          label: 'Unpair',
          icon: 'link_off',
          ariaLabel: 'Unpair device',
          userData: { interactive: true },
          style: {
              width: '100%',
              height: 36,
              borderRadius: 8,
              backgroundColor: 'rgba(255, 255, 255, 0.16)',
              borderWidth: 1,
              borderColor: '#FFFFFF',
              color: '#FFFFFF',
              ':hover': {
                  backgroundColor: 'rgba(255, 255, 255, 0.75)',
                  color: '#000000',
                  borderColor: '#FFFFFF',
              },
          },
          onClick: () => this.handleConfigClick()
      });

      const cardChildren = [];

      if (!isPaired) {
          // --- UNPAIRED UI ---
          const btn = new xb.UIButton({
              label: 'Pair Device',
              icon: 'add',
              ariaLabel: 'Pair Device',
              userData: { interactive: true },
              style: {
                  width: '100%',
                  height: 40,
                  borderRadius: 10,
                  backgroundColor: 'rgba(255, 255, 255, 0.18)',
                  borderWidth: 1,
                  borderColor: '#FFFFFF',
                  fontSize: 14,
                  fontWeight: 'bold',
                  color: '#FFFFFF',
                  ':hover': {
                      backgroundColor: 'rgba(255, 255, 255, 0.75)',
                      color: '#000000',
                      borderColor: '#FFFFFF',
                  },
              },
              onClick: () => this.handleConfigClick()
          });
          this.pairButton = btn;
          cardChildren.push(btn);
      } else if (domain === 'cover' || domain === 'garage_door' || cat === 'garage_door' || cat.includes('garage') || (this.realDevice && this.realDevice.id && this.realDevice.id.startsWith('cover.'))) {
          // --- GARAGE DOOR OPENER UI ---
          const rawState = (this.realDevice?.state || '').toLowerCase();
          const isOpen = rawState === 'open';
          const isClosed = rawState === 'closed';
          const isOpening = rawState === 'opening';
          const isClosing = rawState === 'closing';
          const isStopped = rawState === 'stopped';

          let statusText = '⚪ CLOSED';
          let statusBorderColor = 'rgba(255, 255, 255, 0.4)';
          let statusTextColor = '#FFFFFF';

          if (isOpening) {
              statusText = '⬆️ OPENING...';
              statusBorderColor = '#00DDFF';
              statusTextColor = '#00DDFF';
          } else if (isClosing) {
              statusText = '⬇️ CLOSING...';
              statusBorderColor = '#00DDFF';
              statusTextColor = '#00DDFF';
          } else if (isOpen) {
              statusText = '🟢 OPEN';
              statusBorderColor = '#00FF88';
              statusTextColor = '#00FF88';
          } else if (isStopped) {
              statusText = '⏸️ STOPPED';
              statusBorderColor = '#FFCC00';
              statusTextColor = '#FFCC00';
          }

          const statusRowChildren = [
              new xb.UIPanel({
                  style: {
                      padding: 8,
                      borderRadius: 8,
                      backgroundColor: 'rgba(255, 255, 255, 0.12)',
                      borderWidth: 1.5,
                      borderColor: statusBorderColor,
                      flexGrow: 1,
                      alignItems: 'center',
                      justifyContent: 'center',
                  },
                  children: [
                      new xb.UIText({ text: statusText, style: { fontSize: 13, fontWeight: 'bold', color: statusTextColor } })
                  ]
              })
          ];

          if (this.realDevice?.current_position !== null && this.realDevice?.current_position !== undefined) {
              statusRowChildren.push(new xb.UIPanel({
                  style: {
                      padding: 6,
                      borderRadius: 8,
                      backgroundColor: 'rgba(255, 255, 255, 0.12)',
                      borderWidth: 1,
                      borderColor: 'rgba(255, 255, 255, 0.4)',
                  },
                  children: [
                      new xb.UIText({ text: `📐 ${this.realDevice.current_position}%`, style: { fontSize: 12, color: '#FFFFFF' } })
                  ]
              }));
          }

          if (this.realDevice?.battery !== null && this.realDevice?.battery !== undefined) {
              statusRowChildren.push(new xb.UIPanel({
                  style: {
                      padding: 6,
                      borderRadius: 8,
                      backgroundColor: 'rgba(255, 255, 255, 0.12)',
                      borderWidth: 1,
                      borderColor: 'rgba(255, 255, 255, 0.4)',
                  },
                  children: [
                      new xb.UIText({ text: `🔋 ${this.realDevice.battery}%`, style: { fontSize: 12, color: '#FFFFFF' } })
                  ]
              }));
          }

          cardChildren.push(new xb.UIPanel({
              style: { width: '100%', flexDirection: 'row', gap: 6, alignItems: 'center' },
              children: statusRowChildren
          }));

          if (this.realDevice?.obstruction) {
              cardChildren.push(new xb.UIPanel({
                  style: {
                      width: '100%',
                      padding: 6,
                      borderRadius: 8,
                      backgroundColor: 'rgba(255, 85, 85, 0.25)',
                      borderWidth: 1,
                      borderColor: '#FF5555',
                      alignItems: 'center',
                      justifyContent: 'center',
                  },
                  children: [
                      new xb.UIText({ text: '⚠️ Obstruction Detected', style: { fontSize: 12, fontWeight: 'bold', color: '#FF8888' } })
                  ]
              }));
          }

          const shouldClose = isOpen || isOpening;
          const actionBtn = new xb.UIButton({
              label: shouldClose ? 'Close Door' : 'Open Door',
              icon: shouldClose ? 'arrow_downward' : 'arrow_upward',
              ariaLabel: shouldClose ? 'Close Garage Door' : 'Open Garage Door',
              userData: { interactive: true },
              style: {
                  flexGrow: 2,
                  height: 42,
                  borderRadius: 10,
                  backgroundColor: shouldClose ? 'rgba(255, 255, 255, 0.16)' : 'rgba(255, 255, 255, 0.32)',
                  borderWidth: 1.5,
                  borderColor: '#FFFFFF',
                  fontSize: 14,
                  fontWeight: 'bold',
                  color: '#FFFFFF',
                  ':hover': {
                      backgroundColor: 'rgba(255, 255, 255, 0.75)',
                      color: '#000000',
                      borderColor: '#FFFFFF',
                  },
              },
              onClick: () => {
                  if (shouldClose) {
                      this.closeGarageDoor();
                  } else {
                      this.openGarageDoor();
                  }
              }
          });

          const stopBtn = new xb.UIButton({
              label: 'Stop',
              icon: 'stop',
              ariaLabel: 'Stop Garage Door',
              userData: { interactive: true },
              style: {
                  flexGrow: 1,
                  height: 42,
                  borderRadius: 10,
                  backgroundColor: 'rgba(255, 255, 255, 0.14)',
                  borderWidth: 1,
                  borderColor: '#FFFFFF',
                  fontSize: 13,
                  fontWeight: 'bold',
                  color: '#FFFFFF',
                  ':hover': {
                      backgroundColor: 'rgba(255, 255, 255, 0.75)',
                      color: '#000000',
                      borderColor: '#FFFFFF',
                  },
              },
              onClick: () => this.stopGarageDoor()
          });

          cardChildren.push(new xb.UIPanel({
              style: { width: '100%', flexDirection: 'row', gap: 6 },
              children: [actionBtn, stopBtn]
          }));

          cardChildren.push(makeUnpairBtn());

      } else if ((domain === 'lock' || cat === 'lock' || cat.includes('lock') || cat.includes('door')) && !cat.includes('garage')) {
          // --- DOOR LOCK UI ---
          const rawState = (this.realDevice?.state || '').toLowerCase();
          const isJammed = rawState === 'jammed';
          const isLocked = rawState === 'locked' || (rawState === '' && this.isOn);
          const statusText = isJammed ? '⚠️ JAMMED' : (isLocked ? '🔒 LOCKED' : '🔓 UNLOCKED');
          console.log(`[HA-DEBUG:rebuildPanel:LOCK] id=${this.realDevice?.id}, label=${this.labelText}, rawState='${rawState}', this.isOn=${this.isOn}, isLocked=${isLocked}, statusText='${statusText}'`);

          const statusRowChildren = [
              new xb.UIPanel({
                  style: {
                      padding: 8,
                      borderRadius: 8,
                      backgroundColor: 'rgba(255, 255, 255, 0.12)',
                      borderWidth: 1,
                      borderColor: 'rgba(255, 255, 255, 0.4)',
                      flexGrow: 1,
                      alignItems: 'center',
                      justifyContent: 'center',
                  },
                  children: [
                      new xb.UIText({ text: statusText, style: { fontSize: 13, fontWeight: 'bold', color: '#FFFFFF' } })
                  ]
              })
          ];

          if (this.realDevice?.battery !== null && this.realDevice?.battery !== undefined) {
              statusRowChildren.push(new xb.UIPanel({
                  style: {
                      padding: 6,
                      borderRadius: 8,
                      backgroundColor: 'rgba(255, 255, 255, 0.12)',
                      borderWidth: 1,
                      borderColor: 'rgba(255, 255, 255, 0.4)',
                  },
                  children: [
                      new xb.UIText({ text: `🔋 ${this.realDevice?.battery}%`, style: { fontSize: 13, color: '#FFFFFF' } })
                  ]
              }));
          }

          cardChildren.push(new xb.UIPanel({
              style: { width: '100%', flexDirection: 'row', gap: 6, alignItems: 'center' },
              children: statusRowChildren
          }));

          const lockActionBtn = new xb.UIButton({
              label: isLocked ? 'Unlock Door' : 'Lock Door',
              icon: isLocked ? 'lock_open' : 'lock',
              ariaLabel: isLocked ? 'Unlock Door' : 'Lock Door',
              userData: { interactive: true },
              style: {
                  width: '100%',
                  height: 42,
                  borderRadius: 10,
                  backgroundColor: isLocked ? 'rgba(255, 255, 255, 0.32)' : 'rgba(255, 255, 255, 0.16)',
                  borderWidth: 1.5,
                  borderColor: '#FFFFFF',
                  fontSize: 15,
                  fontWeight: 'bold',
                  color: '#FFFFFF',
                  ':hover': {
                      backgroundColor: 'rgba(255, 255, 255, 0.75)',
                      color: '#000000',
                      borderColor: '#FFFFFF',
                  },
              },
              onClick: () => this.toggleLock()
          });

          cardChildren.push(lockActionBtn);
          cardChildren.push(makeUnpairBtn());

      } else if (domain === 'vacuum' || cat === 'vacuum') {
          // --- ROBOT VACUUM & DOCK UI ---
          const vacState = (this.realDevice?.state || 'docked').toUpperCase();
          const isCleaning = (this.realDevice?.state === 'cleaning');
          const isDocked = (this.realDevice?.state === 'docked');

          const statusRow = new xb.UIPanel({
              style: { width: '100%', flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 6 },
              children: [
                  new xb.UIPanel({
                      style: {
                          padding: 6,
                          borderRadius: 8,
                          backgroundColor: 'rgba(255, 255, 255, 0.12)',
                          borderWidth: 1,
                          borderColor: 'rgba(255, 255, 255, 0.4)',
                      },
                      children: [
                          new xb.UIText({ text: `🌀 ${vacState}`, style: { fontSize: 12, fontWeight: 'bold', color: '#FFFFFF' } })
                      ]
                  }),
                  new xb.UIPanel({
                      style: {
                          padding: 6,
                          borderRadius: 8,
                          backgroundColor: 'rgba(255, 255, 255, 0.12)',
                          borderWidth: 1,
                          borderColor: 'rgba(255, 255, 255, 0.4)',
                      },
                      children: [
                          new xb.UIText({ text: `🔋 ${this.realDevice?.battery ?? 100}%`, style: { fontSize: 12, color: '#FFFFFF' } })
                      ]
                  })
              ]
          });
          cardChildren.push(statusRow);

          // Primary Controls: Start/Pause, Dock, Spot
          const startBtn = new xb.UIButton({
              ariaLabel: isCleaning ? 'Pause Vacuum' : 'Start Vacuum',
              userData: { interactive: true },
              style: {
                  flexGrow: 2,
                  height: 36,
                  borderRadius: 8,
                  backgroundColor: isCleaning ? 'rgba(255, 255, 255, 0.32)' : 'rgba(255, 255, 255, 0.14)',
                  borderWidth: 1,
                  borderColor: '#FFFFFF',
                  color: '#FFFFFF',
                  ':hover': {
                      backgroundColor: 'rgba(255, 255, 255, 0.75)',
                      color: '#000000',
                      borderColor: '#FFFFFF',
                  },
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 6
              },
              children: [
                  new xb.UIIcon({ icon: isCleaning ? 'pause' : 'play_arrow', style: { width: 18, height: 18, color: '#FFFFFF' } }),
                  new xb.UIText({ text: isCleaning ? 'Pause' : 'Clean', style: { fontSize: 13, fontWeight: 'bold', color: '#FFFFFF' } })
              ],
              onClick: () => this.toggleVacuum()
          });

          const dockBtn = new xb.UIButton({
              ariaLabel: 'Dock Vacuum',
              userData: { interactive: true },
              style: {
                  flexGrow: 1,
                  height: 36,
                  borderRadius: 8,
                  backgroundColor: 'rgba(255, 255, 255, 0.14)',
                  borderWidth: 1,
                  borderColor: '#FFFFFF',
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 4
              },
              children: [
                  new xb.UIIcon({ icon: 'home', style: { width: 18, height: 18, color: '#FFFFFF' } }),
                  new xb.UIText({ text: 'Dock', style: { fontSize: 13, fontWeight: 'bold', color: '#FFFFFF' } })
              ],
              onClick: () => this.dockVacuum()
          });

          const spotBtn = new xb.UIButton({
              ariaLabel: 'Spot Clean Vacuum',
              userData: { interactive: true },
              style: {
                  flexGrow: 1,
                  height: 36,
                  borderRadius: 8,
                  backgroundColor: 'rgba(255, 255, 255, 0.14)',
                  borderWidth: 1,
                  borderColor: '#FFFFFF',
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 4
              },
              children: [
                  new xb.UIIcon({ icon: 'center_focus_strong', style: { width: 16, height: 16, color: '#FFFFFF' } }),
                  new xb.UIText({ text: 'Spot', style: { fontSize: 13, fontWeight: 'bold', color: '#FFFFFF' } })
              ],
              onClick: () => this.spotCleanVacuum()
          });

          cardChildren.push(new xb.UIPanel({
              style: { width: '100%', flexDirection: 'row', gap: 6 },
              children: [startBtn, dockBtn, spotBtn]
          }));

          // Dock Station Empty Dustbin Action - ONLY render if obtained from HA
          if (this.realDevice?.attributes && this.realDevice.attributes.dock_empty_entity) {
              const emptyDustbinBtn = new xb.UIButton({
                  ariaLabel: 'Empty Dustbin (Dock)',
                  userData: { interactive: true },
                  style: {
                      width: '100%',
                      height: 34,
                      borderRadius: 8,
                      backgroundColor: 'rgba(255, 255, 255, 0.15)',
                      borderWidth: 1,
                      borderColor: 'rgba(255, 255, 255, 0.6)',
                      flexDirection: 'row',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 6
                  },
                  children: [
                      new xb.UIIcon({ icon: 'delete_sweep', style: { width: 18, height: 18, color: '#FFFFFF' } }),
                      new xb.UIText({ text: 'Empty Dustbin (Dock)', style: { fontSize: 13, fontWeight: 'bold', color: '#FFFFFF' } })
                  ],
                  onClick: () => this.emptyVacuumDock()
              });
              cardChildren.push(emptyDustbinBtn);
          }

          // Optional Dock Telemetry Alert Badges (only if reported by HA)
          const vacAlerts = [];
          if (this.realDevice?.attributes && this.realDevice.attributes.water_shortage) {
              vacAlerts.push(new xb.UIText({ text: '⚠️ Refill Water Tank', style: { fontSize: 12, color: '#FFFFFF', fontWeight: 'bold' } }));
          }
          if (this.realDevice?.attributes && this.realDevice.attributes.mop_attached) {
              vacAlerts.push(new xb.UIText({ text: '🧹 Mop Module Attached', style: { fontSize: 12, color: 'rgba(255, 255, 255, 0.8)' } }));
          }
          if (vacAlerts.length > 0) {
              cardChildren.push(new xb.UIPanel({
                  style: { width: '100%', padding: 6, backgroundColor: 'rgba(255, 255, 255, 0.08)', borderRadius: 6, gap: 2 },
                  children: vacAlerts
              }));
          }

          // Fan Speed Selection Row - ONLY render if fan_speed_list is obtained from HA
          const speeds = this.realDevice?.attributes?.fan_speed_list || ['quiet', 'balanced', 'turbo', 'max'];
          if (Array.isArray(speeds) && speeds.length > 0) {
              const currentSpeed = (this.realDevice?.fanSpeed || 'balanced').toLowerCase();
              const displaySpeeds = speeds.slice(0, 4); // Take up to 4 for clean fit
              const speedBtns = displaySpeeds.map(s => {
                  const sLabel = s.charAt(0).toUpperCase() + s.slice(1);
                  const isSelected = currentSpeed === s.toLowerCase();
                  return new xb.UIButton({
                      ariaLabel: `Fan speed ${sLabel}`,
                      userData: { interactive: true },
                      style: {
                          flexGrow: 1,
                          height: 26,
                          borderRadius: 6,
                          backgroundColor: isSelected ? 'rgba(255, 255, 255, 0.35)' : 'rgba(255, 255, 255, 0.1)',
                          borderWidth: isSelected ? 1.5 : 1,
                          borderColor: '#FFFFFF',
                          alignItems: 'center',
                          justifyContent: 'center'
                      },
                      children: [
                          new xb.UIText({ text: sLabel, style: { fontSize: 11, fontWeight: 'bold', color: '#FFFFFF' } })
                      ],
                      onClick: () => this.setVacuumFanSpeed(s)
                  });
              });

              cardChildren.push(new xb.UIPanel({
                  style: { width: '100%', flexDirection: 'row', gap: 4, alignItems: 'center' },
                  children: speedBtns
              }));
          }

          cardChildren.push(makeUnpairBtn());

      } else if (domain === 'dishwasher' || cat === 'dishwasher') {
          // --- UNIFIED DISHWASHER UI ---
          const attrs = this.realDevice?.attributes || {};
          const rawState = String(attrs.status || this.realDevice?.state || 'Ready').replace(/_/g, ' ').toUpperCase();
          const isRunning = rawState.includes('RUN') || rawState.includes('WASH') || rawState.includes('ON') || rawState.includes('ACTIVE');
          const statusColor = isRunning ? '#00FF88' : '#00DDFF';

          const statusBadge = new xb.UIPanel({
              style: {
                  width: '100%',
                  padding: 8,
                  borderRadius: 8,
                  backgroundColor: 'rgba(255, 255, 255, 0.12)',
                  borderWidth: 1,
                  borderColor: statusColor,
                  flexDirection: 'row',
                  justifyContent: 'space-between',
                  alignItems: 'center'
              },
              children: [
                  new xb.UIText({ text: `🍽️ Status: ${rawState}`, style: { fontSize: 13, fontWeight: 'bold', color: statusColor } })
              ]
          });
          cardChildren.push(statusBadge);

          const dishTelemetry = [];

          // 1. Current Cycle - always render!
          const rawCycle = attrs.cycle || attrs.current_cycle || 
                           (this.realDevice?.related && this.realDevice.related.find(r => r.entity_id.includes('cycle'))?.state);
          const cycleDisplay = (rawCycle && rawCycle !== 'unknown' && rawCycle !== 'unavailable')
              ? String(rawCycle).replace(/_/g, ' ').toUpperCase()
              : 'NORMAL';
          dishTelemetry.push(new xb.UIText({ text: `🔄 Current Cycle: ${cycleDisplay}`, style: { fontSize: 13, color: '#FFFFFF', fontWeight: 'bold' } }));

          // 2. Remaining Time / Duration
          const timeVal = (attrs.remaining_time && attrs.remaining_time !== 'unknown' && attrs.remaining_time !== 'unavailable')
              ? attrs.remaining_time
              : (attrs.total_time && attrs.total_time !== 'unknown' && attrs.total_time !== 'unavailable' ? attrs.total_time : null);
          const timeUnit = (attrs.remaining_time && attrs.remaining_time !== 'unknown' && attrs.remaining_time !== 'unavailable')
              ? attrs.remaining_time_unit
              : attrs.total_time_unit;

          if (this._cycleChangedTimePending) {
              if (timeVal) {
                  const remText = formatDishwasherRemainingTime(timeVal, timeUnit);
                  dishTelemetry.push(new xb.UIText({ 
                      text: `⏱️ ${remText || timeVal} (refreshing...)`, 
                      style: { fontSize: 13, color: 'rgba(255, 255, 255, 0.8)', fontWeight: 'bold' } 
                  }));
              } else {
                  dishTelemetry.push(new xb.UIText({ 
                      text: `⏱️ Fetching cycle time...`, 
                      style: { fontSize: 13, color: 'rgba(255, 255, 255, 0.7)' } 
                  }));
              }
          } else if (timeVal) {
              const remText = formatDishwasherRemainingTime(timeVal, timeUnit);
              if (remText) {
                  const isUnderMin = (remText === 'Less than a minute');
                  const isTotal = (!attrs.remaining_time || attrs.remaining_time === 'unknown' || attrs.remaining_time === 'unavailable');
                  const remLabel = isUnderMin ? `⏱️ Less than a minute` : (isTotal ? `⏱️ ~${remText} (estimated)` : `⏱️ ${remText} remaining`);
                  dishTelemetry.push(new xb.UIText({ text: remLabel, style: { fontSize: 13, color: '#00FF88', fontWeight: 'bold' } }));
              }
          }

          if (attrs.completion_time && attrs.completion_time !== 'unknown' && attrs.completion_time !== 'unavailable') {
              const compText = formatCompletionTimestamp(attrs.completion_time);
              if (compText) {
                  dishTelemetry.push(new xb.UIText({ text: `⏱️ Completed: ${compText}`, style: { fontSize: 13, color: '#FFFFFF' } }));
              }
          }

          if (attrs.door_open !== undefined) {
              const doorStr = attrs.door_open ? '⚠️ Door: Open' : '🚪 Door: Closed';
              const doorCol = attrs.door_open ? '#FFCC00' : '#FFFFFF';
              dishTelemetry.push(new xb.UIText({ text: doorStr, style: { fontSize: 13, color: doorCol } }));
          }

          if (attrs.rinse_refill_needed !== undefined) {
              const refillStr = attrs.rinse_refill_needed ? 'Yes' : 'No';
              const refillCol = attrs.rinse_refill_needed ? '#FFCC00' : '#FFFFFF';
              dishTelemetry.push(new xb.UIText({ text: `💧 Rinse Refill Needed: ${refillStr}`, style: { fontSize: 13, color: refillCol } }));
          }

          if (dishTelemetry.length > 0) {
              cardChildren.push(new xb.UIPanel({
                  style: { width: '100%', flexDirection: 'column', gap: 4, padding: 8, backgroundColor: 'rgba(255, 255, 255, 0.08)', borderRadius: 8 },
                  children: dishTelemetry
              }));
          }

          cardChildren.push(makeUnpairBtn());

      } else if (domain === 'oven' || cat === 'oven') {
          // --- UNIFIED OVEN UI ---
          const attrs = this.realDevice?.attributes || {};
          const rawState = String(attrs.operating_state || attrs.job_state || this.realDevice?.state || 'Ready').replace(/_/g, ' ').toUpperCase();
          const isHeating = rawState.includes('HEAT') || rawState.includes('RUN') || rawState.includes('BAKE') || rawState.includes('ON');

          const statusBadge = new xb.UIPanel({
              style: {
                  width: '100%',
                  padding: 8,
                  borderRadius: 8,
                  backgroundColor: 'rgba(255, 255, 255, 0.12)',
                  borderWidth: 1,
                  borderColor: 'rgba(255, 255, 255, 0.4)',
                  flexDirection: 'row',
                  justifyContent: 'space-between',
                  alignItems: 'center'
              },
              children: [
                  new xb.UIText({ text: `🍳 Status: ${rawState}`, style: { fontSize: 13, fontWeight: 'bold', color: '#FFFFFF' } })
              ]
          });
          cardChildren.push(statusBadge);

          // Dynamic Telemetry List - ONLY render fields obtained from HA
          const ovenTelemetry = [];

          if (attrs.setpoint !== undefined && attrs.setpoint !== null) {
              const setpointF = toFahrenheit(attrs.setpoint, attrs.setpoint_unit);
              if (setpointF !== null) {
                  ovenTelemetry.push(new xb.UIText({ text: `🎯 Set Point: ${setpointF}°F`, style: { fontSize: 13, fontWeight: 'bold', color: '#FFFFFF' } }));
              }
          }

          if (attrs.second_cavity_setpoint !== undefined && attrs.second_cavity_setpoint !== null) {
              const setpointF = toFahrenheit(attrs.second_cavity_setpoint, attrs.setpoint_unit);
              if (setpointF !== null) {
                  ovenTelemetry.push(new xb.UIText({ text: `🍳 Cavity 2 Set Point: ${setpointF}°F`, style: { fontSize: 13, color: '#FFFFFF' } }));
              }
          }

          if (attrs.mode && attrs.mode !== 'unknown' && attrs.mode !== 'others') {
              const modeStr = String(attrs.mode).replace(/_/g, ' ').toUpperCase();
              ovenTelemetry.push(new xb.UIText({ text: `♨️ Mode: ${modeStr}`, style: { fontSize: 13, color: '#FFFFFF' } }));
          }

          if (attrs.completion_time && attrs.completion_time !== 'unknown' && attrs.completion_time !== 'unavailable') {
              const compDate = new Date(attrs.completion_time);
              if (!isNaN(compDate.getTime())) {
                  const now = Date.now();
                  if (compDate.getTime() <= now || !isHeating) {
                      const compText = formatCompletionTimestamp(attrs.completion_time);
                      if (compText) {
                          ovenTelemetry.push(new xb.UIText({ text: `⏱️ Last Action Completed: ${compText}`, style: { fontSize: 13, color: '#FFFFFF' } }));
                      }
                  } else {
                      const remMs = compDate.getTime() - now;
                      const remMin = Math.floor(remMs / 60000);
                      const hours = Math.floor(remMin / 60);
                      const mins = remMin % 60;
                      let timeStr = '';
                      if (hours > 0) {
                          timeStr = mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
                      } else if (remMin >= 1) {
                          timeStr = `${remMin}m`;
                      } else {
                          timeStr = 'Less than a minute';
                      }
                      ovenTelemetry.push(new xb.UIText({ text: `⏱️ Completes: In ${timeStr}`, style: { fontSize: 13, color: '#FFFFFF', fontWeight: 'bold' } }));
                  }
              }
          }

          if (attrs.door_open !== undefined) {
              const doorStr = attrs.door_open ? '⚠️ Door: Open' : '🚪 Door: Closed';
              ovenTelemetry.push(new xb.UIText({ text: doorStr, style: { fontSize: 13, color: '#FFFFFF' } }));
          }

          if (attrs.child_lock !== undefined) {
              const lockStr = attrs.child_lock ? '🔒 Child Lock: ON' : '🔓 Child Lock: OFF';
              ovenTelemetry.push(new xb.UIText({ text: lockStr, style: { fontSize: 13, color: '#FFFFFF' } }));
          }

          if (ovenTelemetry.length > 0) {
              cardChildren.push(new xb.UIPanel({
                  style: { width: '100%', flexDirection: 'column', gap: 4, padding: 8, backgroundColor: 'rgba(255, 255, 255, 0.08)', borderRadius: 8 },
                  children: ovenTelemetry
              }));
          }

          // Action Buttons: Stop Button and Lamp Toggle (ONLY render if available in HA)
          const ovenControls = [];

          if (attrs.stop_entity) {
              const stopBtn = new xb.UIButton({
                  ariaLabel: 'Stop',
                  userData: { interactive: true },
                  style: {
                      flexGrow: 1,
                      height: 36,
                      borderRadius: 8,
                      backgroundColor: 'rgba(255, 255, 255, 0.16)',
                      borderWidth: 1,
                      borderColor: '#FFFFFF',
                      color: '#FFFFFF',
                      ':hover': {
                          backgroundColor: 'rgba(255, 255, 255, 0.75)',
                          color: '#000000',
                          borderColor: '#FFFFFF',
                      },
                      flexDirection: 'row',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 6
                  },
                  children: [
                      new xb.UIIcon({ icon: 'stop', style: { width: 18, height: 18, color: '#FFFFFF' } }),
                      new xb.UIText({ text: 'Stop', style: { fontSize: 13, fontWeight: 'bold', color: '#FFFFFF' } })
                  ],
                  onClick: () => this.stopOven()
              });
              ovenControls.push(stopBtn);
          }

          if (attrs.lamp_entity) {
              const lampStateStr = String(attrs.lamp_state || '').toLowerCase().trim();
              const lampOn = lampStateStr && !['off', 'false', '0', 'unavailable', 'unknown'].includes(lampStateStr);
              const isLampControllable = (attrs.lamp_controllable !== false) &&
                                         !attrs.lamp_entity.startsWith('binary_sensor.') &&
                                         !attrs.lamp_entity.startsWith('sensor.') &&
                                         !this.lampControlFailed;

              if (isLampControllable) {
                  const lampBtn = new xb.UIButton({
                      ariaLabel: 'Oven Lamp',
                      userData: { interactive: true },
                      style: {
                          flexGrow: 1,
                          height: 36,
                          borderRadius: 8,
                          backgroundColor: lampOn ? 'rgba(255, 255, 255, 0.32)' : 'rgba(255, 255, 255, 0.14)',
                          borderWidth: 1,
                          borderColor: lampOn ? '#FFFFFF' : 'rgba(255, 255, 255, 0.5)',
                          color: '#FFFFFF',
                          ':hover': {
                              backgroundColor: 'rgba(255, 255, 255, 0.75)',
                              color: '#000000',
                              borderColor: '#FFFFFF',
                          },
                          flexDirection: 'row',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: 6
                      },
                      children: [
                          new xb.UIIcon({ icon: 'lightbulb', style: { width: 18, height: 18, color: '#FFFFFF' } }),
                          new xb.UIText({ text: lampOn ? 'Lamp ON' : 'Lamp OFF', style: { fontSize: 13, fontWeight: 'bold', color: '#FFFFFF' } })
                      ],
                      onClick: () => this.toggleOvenLamp()
                  });
                  ovenControls.push(lampBtn);
              } else {
                  // Non-interactive status badge
                  const lampBadge = new xb.UIPanel({
                      style: {
                          flexGrow: 1,
                          height: 36,
                          borderRadius: 8,
                          backgroundColor: lampOn ? 'rgba(255, 255, 255, 0.2)' : 'rgba(255, 255, 255, 0.08)',
                          borderWidth: 1,
                          borderColor: lampOn ? 'rgba(255, 255, 255, 0.5)' : 'rgba(255, 255, 255, 0.2)',
                          flexDirection: 'row',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: 6
                      },
                      children: [
                          new xb.UIIcon({ icon: 'lightbulb', style: { width: 18, height: 18, color: lampOn ? '#FFFFFF' : 'rgba(255, 255, 255, 0.6)' } }),
                          new xb.UIText({ text: lampOn ? 'Lamp: ON' : 'Lamp: OFF', style: { fontSize: 13, fontWeight: 'bold', color: lampOn ? '#FFFFFF' : 'rgba(255, 255, 255, 0.6)' } })
                      ]
                  });
                  ovenControls.push(lampBadge);
              }
          }

          if (ovenControls.length > 0) {
              cardChildren.push(new xb.UIPanel({
                  style: { width: '100%', flexDirection: 'row', gap: 6 },
                  children: ovenControls
              }));
          }

          cardChildren.push(makeUnpairBtn());

      } else if (domain === 'litter_robot' || cat === 'litter_robot') {
          // --- UNIFIED LITTER-ROBOT UI ---
          const attrs = this.realDevice?.attributes || {};
          const displayStatus = formatLitterRobotStatus(attrs.status || this.realDevice?.state || 'Ready');

          const statusBadge = new xb.UIPanel({
              style: {
                  width: '100%',
                  padding: 8,
                  borderRadius: 8,
                  backgroundColor: 'rgba(255, 255, 255, 0.12)',
                  borderWidth: 1,
                  borderColor: 'rgba(255, 255, 255, 0.4)',
                  flexDirection: 'row',
                  justifyContent: 'space-between',
                  alignItems: 'center'
              },
              children: [
                  new xb.UIText({ text: `🐱 Status: ${displayStatus}`, style: { fontSize: 13, fontWeight: 'bold', color: '#FFFFFF' } })
              ]
          });
          cardChildren.push(statusBadge);

          // Telemetry Gauges: Litter Level & Waste Drawer
          const litterTelemetry = [];

          const litterLevel = (attrs.litter_level !== undefined && attrs.litter_level !== null) ? attrs.litter_level : null;
          const wasteDrawer = (attrs.waste_drawer !== undefined && attrs.waste_drawer !== null) ? attrs.waste_drawer : null;

          if (litterLevel !== null) {
              const isLow = litterLevel < 20;
              const lowWarning = isLow ? ' (Low!)' : '';
              litterTelemetry.push(new xb.UIText({
                  text: `✨ Litter Level: ${litterLevel}%${lowWarning}`,
                  style: { fontSize: 13, fontWeight: 'bold', color: '#FFFFFF' }
              }));
          }

          if (wasteDrawer !== null) {
              const isFull = wasteDrawer >= 80;
              const fullWarning = isFull ? ' (Full!)' : '';
              litterTelemetry.push(new xb.UIText({
                  text: `🗑️ Waste Drawer: ${wasteDrawer}%${fullWarning}`,
                  style: { fontSize: 13, fontWeight: 'bold', color: '#FFFFFF' }
              }));
          }

          if (attrs.cycle_count !== undefined && attrs.cycle_count !== null) {
              litterTelemetry.push(new xb.UIText({
                  text: `🔄 Clean Cycles: ${attrs.cycle_count}`,
                  style: { fontSize: 13, color: '#FFFFFF' }
              }));
          }

          if (litterTelemetry.length > 0) {
              cardChildren.push(new xb.UIPanel({
                  style: { width: '100%', flexDirection: 'column', gap: 4, padding: 8, backgroundColor: 'rgba(255, 255, 255, 0.08)', borderRadius: 8 },
                  children: litterTelemetry
              }));
          }

          // Action Controls: Reset Button
          const resetBtn = new xb.UIButton({
              label: 'Reset',
              icon: 'restart_alt',
              ariaLabel: 'Reset',
              userData: { interactive: true },
              style: {
                  width: '100%',
                  height: 36,
                  borderRadius: 8,
                  backgroundColor: 'rgba(255, 255, 255, 0.16)',
                  borderWidth: 1,
                  borderColor: '#FFFFFF',
                  color: '#FFFFFF',
                  ':hover': {
                      backgroundColor: 'rgba(255, 255, 255, 0.75)',
                      color: '#000000',
                      borderColor: '#FFFFFF',
                  },
              },
              onClick: () => this.resetLitterRobot()
          });

          cardChildren.push(resetBtn);
          cardChildren.push(makeUnpairBtn());

      } else if (domain === 'climate' || cat === 'climate' || cat.includes('thermostat')) {
          // --- THERMOSTAT / CLIMATE UI (Based on Smart Bulb UICard architecture) ---
          const attrs = this.realDevice?.attributes || {};
          const currentMode = this.realDevice?.state || 'heat';
          const hvacAction = attrs.hvac_action || '';
          const hvacModes = attrs.hvac_modes || this.realDevice?.hvac_modes || ['off', 'heat', 'cool', 'heat_cool'];
          const normMode = (currentMode || 'heat').toLowerCase().trim();
          const isHeat = (normMode === 'heat');
          const isCool = (normMode === 'cool');
          const isHeatCool = (normMode === 'heat_cool' || normMode === 'auto');
          const isOff = (normMode === 'off');

          // Check all potential setpoint attributes from Home Assistant (avoid arbitrary preset defaults)
          let resolvedTarget = null;
          if (attrs.temperature !== undefined && attrs.temperature !== null) {
              resolvedTarget = Number(attrs.temperature);
          } else if (attrs.target_temperature !== undefined && attrs.target_temperature !== null) {
              resolvedTarget = Number(attrs.target_temperature);
          } else if (attrs.setpoint !== undefined && attrs.setpoint !== null) {
              resolvedTarget = Number(attrs.setpoint);
          } else if (attrs.target_temp !== undefined && attrs.target_temp !== null) {
              resolvedTarget = Number(attrs.target_temp);
          }

          // If in Heat or Cool mode and no single setpoint, check mode-specific targets
          if (resolvedTarget === null || isNaN(resolvedTarget)) {
              if (isHeat && attrs.target_temp_low !== undefined && attrs.target_temp_low !== null) {
                  resolvedTarget = Number(attrs.target_temp_low);
              } else if (isCool && attrs.target_temp_high !== undefined && attrs.target_temp_high !== null) {
                  resolvedTarget = Number(attrs.target_temp_high);
              }
          }

          // Check this.realDevice properties
          if (resolvedTarget === null || isNaN(resolvedTarget)) {
              const devTemp = this.realDevice?.temperature ?? this.realDevice?.target_temperature ?? this.realDevice?.setpoint ?? null;
              if (devTemp !== null && devTemp !== undefined) {
                  resolvedTarget = Number(devTemp);
              }
          }

          // Check related sub-entities swallowed by climate
          if ((resolvedTarget === null || isNaN(resolvedTarget)) && Array.isArray(this.realDevice?.related)) {
              const relSetpoint = this.realDevice.related.find(r => 
                  (r.entity_id.includes('setpoint') || r.entity_id.includes('target_temp') || r.entity_id.includes('target_temperature')) &&
                  !isNaN(parseFloat(r.state))
              );
              if (relSetpoint) {
                  resolvedTarget = parseFloat(relSetpoint.state);
              }
          }

          // Determine temperature unit from Home Assistant entity
          const tempUnit = attrs.temperature_unit || attrs.unit_of_measurement || 
                           (this.realDevice?.related?.find(r => r.attributes?.unit_of_measurement)?.attributes?.unit_of_measurement) || 
                           (attrs.min_temp > 40 || (resolvedTarget && resolvedTarget > 40) ? '°F' : '°C');
          const isFahrenheit = tempUnit.includes('F');
          const defaultMin = isFahrenheit ? 45 : 7;
          const defaultMax = isFahrenheit ? 95 : 35;
          const minTemp = attrs.min_temp ?? this.realDevice?.min_temp ?? defaultMin;
          const maxTemp = attrs.max_temp ?? this.realDevice?.max_temp ?? defaultMax;
          const tempStep = attrs.target_temp_step ?? (isFahrenheit ? 1.0 : 0.5);

          // Resolve current ambient temperature from Home Assistant
          let currentTemp = attrs.current_temperature ?? this.realDevice?.current_temperature ?? null;
          if (currentTemp === null && Array.isArray(this.realDevice?.related)) {
              const relCurrent = this.realDevice.related.find(r => 
                  (r.entity_id.includes('current_temperature') || (r.entity_id.includes('temperature') && !r.entity_id.includes('target') && !r.entity_id.includes('setpoint'))) &&
                  !isNaN(parseFloat(r.state))
              );
              if (relCurrent) currentTemp = parseFloat(relCurrent.state);
          }

          // Target temperature strictly from HA data; if missing, fallback to current ambient temperature
          const targetTemp = (resolvedTarget !== null && !isNaN(resolvedTarget)) 
              ? resolvedTarget 
              : (currentTemp !== null && !isNaN(currentTemp) ? Number(currentTemp) : minTemp);

          // 1. Current Temperature Banner (Full Width)
          const currentTempBadge = new xb.UIPanel({
              style: {
                  width: '100%',
                  height: 36,
                  borderRadius: 8,
                  backgroundColor: 'rgba(255, 255, 255, 0.12)',
                  borderWidth: 1,
                  borderColor: '#FFFFFF',
                  alignItems: 'center',
                  justifyContent: 'center'
              },
              children: [
                  new xb.UIText({
                      text: currentTemp !== null 
                          ? `🌡️ Current: ${parseFloat(currentTemp).toFixed(isFahrenheit ? 0 : 1)} ${tempUnit}`
                          : `🌡️ Current: -- ${tempUnit}`,
                      style: { fontSize: 13, fontWeight: 'bold', color: '#FFFFFF' }
                  })
              ]
          });
          cardChildren.push(currentTempBadge);

          // Helper: Build an adaptable slider row with - / + buttons and fire/snowflake icon
          const makeTempSliderRow = ({ icon, title, initialVal, onTempChange, onTempCommit }) => {
              let currentVal = parseFloat(initialVal);
              const formatVal = (v) => `${icon} ${title}: ${v.toFixed(isFahrenheit ? 0 : 1)} ${tempUnit}`;

              const labelText = new xb.UIText({
                  text: formatVal(currentVal),
                  style: { fontSize: 13, fontWeight: 'bold', color: '#FFFFFF', width: '100%' }
              });

              const minusBtn = new xb.UIButton({
                  label: '-',
                  ariaLabel: `Decrease ${title}`,
                  userData: { interactive: true },
                  style: {
                      width: 36,
                      height: 28,
                      borderRadius: 6,
                      backgroundColor: 'rgba(255, 255, 255, 0.16)',
                      borderWidth: 1,
                      borderColor: '#FFFFFF',
                      color: '#FFFFFF',
                      ':hover': {
                          backgroundColor: 'rgba(255, 255, 255, 0.75)',
                          color: '#000000',
                          borderColor: '#FFFFFF',
                      }
                  },
                  onClick: () => {
                      const next = Math.max(minTemp, Math.min(maxTemp, Math.round((currentVal - tempStep) / tempStep) * tempStep));
                      currentVal = next;
                      labelText.text = formatVal(next);
                      onTempCommit(next);
                  }
              });

              const plusBtn = new xb.UIButton({
                  label: '+',
                  ariaLabel: `Increase ${title}`,
                  userData: { interactive: true },
                  style: {
                      width: 36,
                      height: 28,
                      borderRadius: 6,
                      backgroundColor: 'rgba(255, 255, 255, 0.16)',
                      borderWidth: 1,
                      borderColor: '#FFFFFF',
                      color: '#FFFFFF',
                      ':hover': {
                          backgroundColor: 'rgba(255, 255, 255, 0.75)',
                          color: '#000000',
                          borderColor: '#FFFFFF',
                      }
                  },
                  onClick: () => {
                      const next = Math.max(minTemp, Math.min(maxTemp, Math.round((currentVal + tempStep) / tempStep) * tempStep));
                      currentVal = next;
                      labelText.text = formatVal(next);
                      onTempCommit(next);
                  }
              });

              const tempSlider = new xb.UISlider({
                  ariaLabel: `${this.labelText} ${title}`,
                  min: minTemp,
                  max: maxTemp,
                  step: tempStep,
                  value: currentVal,
                  style: { flexGrow: 1, height: 26, color: '#FFFFFF' },
                  onInput: (val) => {
                      const rounded = Math.round(Number(val) / tempStep) * tempStep;
                      currentVal = rounded;
                      labelText.text = formatVal(rounded);
                      if (onTempChange) onTempChange(rounded);
                  },
                  onChange: (val) => {
                      const rounded = Math.round(Number(val) / tempStep) * tempStep;
                      currentVal = rounded;
                      labelText.text = formatVal(rounded);
                      onTempCommit(rounded);
                  }
              });

              const sliderRow = new xb.UIPanel({
                  style: {
                      width: '100%',
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 6
                  },
                  children: [minusBtn, tempSlider, plusBtn]
              });

              return [labelText, sliderRow];
          };

          // 2. Target Temperature Sliders (Dynamic based on Mode)
          if (isHeat) {
              cardChildren.push(...makeTempSliderRow({
                  icon: '🔥',
                  title: 'Target',
                  initialVal: targetTemp,
                  onTempChange: (val) => this.setThermostatTemp(val, false),
                  onTempCommit: (val) => this.setThermostatTemp(val, true)
              }));
          } else if (isCool) {
              cardChildren.push(...makeTempSliderRow({
                  icon: '❄️',
                  title: 'Target',
                  initialVal: targetTemp,
                  onTempChange: (val) => this.setThermostatTemp(val, false),
                  onTempCommit: (val) => this.setThermostatTemp(val, true)
              }));
          } else if (isHeatCool) {
              // Dual Sliders: One for Heat (🔥) and One for Cool (❄️)
              const lowTemp = (attrs.target_temp_low !== undefined && attrs.target_temp_low !== null)
                  ? Number(attrs.target_temp_low)
                  : ((attrs.target_temperature_low !== undefined && attrs.target_temperature_low !== null)
                      ? Number(attrs.target_temperature_low)
                      : (this.realDevice?.target_temp_low ?? Math.max(minTemp, targetTemp - (isFahrenheit ? 2 : 1))));
              const highTemp = (attrs.target_temp_high !== undefined && attrs.target_temp_high !== null)
                  ? Number(attrs.target_temp_high)
                  : ((attrs.target_temperature_high !== undefined && attrs.target_temperature_high !== null)
                      ? Number(attrs.target_temperature_high)
                      : (this.realDevice?.target_temp_high ?? Math.min(maxTemp, targetTemp + (isFahrenheit ? 2 : 1))));

              cardChildren.push(...makeTempSliderRow({
                  icon: '🔥',
                  title: 'Heat Target',
                  initialVal: lowTemp,
                  onTempChange: (val) => this.setThermostatDualTemp({ low: val }, false),
                  onTempCommit: (val) => this.setThermostatDualTemp({ low: val }, true)
              }));

              cardChildren.push(...makeTempSliderRow({
                  icon: '❄️',
                  title: 'Cool Target',
                  initialVal: highTemp,
                  onTempChange: (val) => this.setThermostatDualTemp({ high: val }, false),
                  onTempCommit: (val) => this.setThermostatDualTemp({ high: val }, true)
              }));
          }
          // Note: If isOff is true, no sliders are displayed

          // 3. Mode Control Selector
          const modeHeader = new xb.UIText({
              text: `Mode: ${formatHvacMode(currentMode)}`,
              style: { fontSize: 13, fontWeight: 'bold', color: '#FFFFFF', width: '100%' }
          });
          cardChildren.push(modeHeader);

          const modeButtons = hvacModes.map(m => {
              const isCurrent = (m.toLowerCase() === currentMode.toLowerCase());
              return new xb.UIButton({
                  label: formatHvacMode(m),
                  ariaLabel: `Set mode to ${formatHvacMode(m)}`,
                  userData: { interactive: true },
                  style: {
                      flexGrow: 1,
                      height: 30,
                      borderRadius: 6,
                      backgroundColor: isCurrent ? 'rgba(255, 255, 255, 0.35)' : 'rgba(255, 255, 255, 0.12)',
                      borderWidth: isCurrent ? 1.5 : 1,
                      borderColor: '#FFFFFF',
                      color: '#FFFFFF',
                      fontSize: 12,
                      fontWeight: isCurrent ? 'bold' : 'normal',
                      ':hover': {
                          backgroundColor: 'rgba(255, 255, 255, 0.75)',
                          color: '#000000',
                          borderColor: '#FFFFFF',
                      }
                  },
                  onClick: () => this.setThermostatMode(m)
              });
          });

          cardChildren.push(new xb.UIPanel({
              style: { width: '100%', flexDirection: 'row', gap: 4 },
              children: modeButtons
          }));

          // 4. Status / Action Badge (if heating, cooling, or drying)
          if (hvacAction && hvacAction !== 'off' && hvacAction !== 'idle') {
              const actionLabel = String(hvacAction).charAt(0).toUpperCase() + String(hvacAction).slice(1);
              cardChildren.push(new xb.UIPanel({
                  style: {
                      width: '100%',
                      padding: 6,
                      borderRadius: 6,
                      backgroundColor: 'rgba(255, 255, 255, 0.08)',
                      alignItems: 'center',
                      justifyContent: 'center'
                  },
                  children: [
                      new xb.UIText({
                          text: `Status: ${actionLabel}`,
                          style: { fontSize: 12, color: 'rgba(255, 255, 255, 0.8)' }
                      })
                  ]
              }));
          }

          // 5. Unpair Button (Identical to all other cards with standard link_off icon and font)
          cardChildren.push(makeUnpairBtn());

      } else if (cat === 'appliance') {
          // --- GENERIC APPLIANCE FALLBACK ---
          const appState = String(this.realDevice?.state || 'Ready').toUpperCase();
          const isRunning = appState.includes('RUN') || appState.includes('ON');
          const statusColor = isRunning ? '#00FF88' : '#00DDFF';

          cardChildren.push(new xb.UIPanel({
              style: {
                  width: '100%',
                  padding: 8,
                  borderRadius: 8,
                  backgroundColor: 'rgba(255, 255, 255, 0.12)',
                  borderWidth: 1,
                  borderColor: statusColor,
                  alignItems: 'center',
                  justifyContent: 'center'
              },
              children: [
                  new xb.UIText({ text: `⚙️ Status: ${appState}`, style: { fontSize: 13, fontWeight: 'bold', color: statusColor } })
              ]
          }));

          cardChildren.push(makeUnpairBtn());

      } else if (domain === 'sensor') {
          // --- STANDALONE SENSOR / TELEMETRY CARD (e.g. Dishwasher run time left) ---
          const stateVal = String(this.realDevice?.state || 'Unknown');
          const unit = this.realDevice?.attributes?.unit_of_measurement || '';
          let displayVal = unit ? `${stateVal} ${unit}` : stateVal;
          
          // Nicely format duration/time if numeric
          const num = Number(stateVal);
          if (!isNaN(num) && (unit.includes('min') || unit.includes('s') || this.labelText.toLowerCase().includes('time') || this.labelText.toLowerCase().includes('remaining'))) {
              if (num > 60 && !unit.includes('h')) {
                  displayVal = `${Math.floor(num / 60)}h ${Math.round(num % 60)}m`;
              } else {
                  displayVal = `${Math.round(num)} ${unit || 'min'}`;
              }
          }

          cardChildren.push(new xb.UIPanel({
              style: {
                  width: '100%',
                  padding: 10,
                  borderRadius: 8,
                  backgroundColor: 'rgba(255, 255, 255, 0.12)',
                  borderWidth: 1,
                  borderColor: '#00DDFF',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 4
              },
              children: [
                  new xb.UIText({ text: `⏱️ ${this.labelText}`, style: { fontSize: 12, color: 'rgba(255, 255, 255, 0.8)' } }),
                  new xb.UIText({ text: displayVal, style: { fontSize: 18, fontWeight: 'bold', color: '#00FF88' } })
              ]
          }));

          cardChildren.push(makeUnpairBtn());

      } else if (domain === 'camera' || cat === 'camera' || cat.includes('camera') || cat.includes('doorbell')) {
          // --- SMART CAMERA UI ---
          const isStreaming = !!this.isViewingCamera;
          let statusText = '📹 Status: Ready';
          let statusBorderColor = 'rgba(255, 255, 255, 0.4)';
          if (isStreaming) {
              if (this.cameraStreamError) {
                  statusText = '⚠️ Status: WebRTC Unavailable';
                  statusBorderColor = '#FF4444';
              } else if (this.isWebRtcConnected) {
                  statusText = '🟢 Status: Live WebRTC';
                  statusBorderColor = '#00FF88';
              } else {
                  statusText = '🔄 Status: Connecting WebRTC...';
                  statusBorderColor = '#00DDFF';
              }
          }

          const statusBadge = new xb.UIPanel({
              style: {
                  width: '100%',
                  padding: 8,
                  borderRadius: 8,
                  backgroundColor: 'rgba(255, 255, 255, 0.12)',
                  borderWidth: 1,
                  borderColor: statusBorderColor,
                  alignItems: 'center',
                  justifyContent: 'center'
              },
              children: [
                  new xb.UIText({ text: statusText, style: { fontSize: 13, fontWeight: 'bold', color: '#FFFFFF' } })
              ]
          });
          cardChildren.push(statusBadge);

          // Live Camera Stream Viewer rendered directly within the existing UICard above the buttons
          if (isStreaming && this._cameraTexture) {
              const videoView = new xb.UIImage({
                  src: this._cameraTexture,
                  style: {
                      width: '100%',
                      height: 180,
                      borderRadius: 8,
                      borderWidth: 1,
                      borderColor: 'rgba(255, 255, 255, 0.4)'
                  }
              });
              cardChildren.push(videoView);
          }

          // Two side-by-side action buttons: [View / Stop / Retry] and [Unpair]
          const isRetry = isStreaming && !!this.cameraStreamError;
          const viewBtn = new xb.UIButton({
              label: isRetry ? 'Retry' : (isStreaming ? 'Stop' : 'View'),
              icon: isRetry ? 'refresh' : (isStreaming ? 'videocam_off' : 'videocam'),
              ariaLabel: isRetry ? 'Retry Camera Stream' : (isStreaming ? 'Stop Camera Stream' : 'View Camera Stream'),
              userData: { interactive: true },
              style: {
                  flexGrow: 1,
                  height: 36,
                  borderRadius: 8,
                  backgroundColor: isStreaming ? 'rgba(255, 255, 255, 0.32)' : 'rgba(255, 255, 255, 0.12)',
                  borderWidth: 1,
                  borderColor: isStreaming ? '#FFFFFF' : 'rgba(255, 255, 255, 0.5)',
                  color: '#FFFFFF',
                  ':hover': {
                      backgroundColor: 'rgba(255, 255, 255, 0.75)',
                      color: '#000000',
                      borderColor: '#FFFFFF',
                  },
              },
              onClick: () => this.toggleCameraStream()
          });

          const unpairBtn = new xb.UIButton({
              label: 'Unpair',
              icon: 'link_off',
              ariaLabel: 'Unpair camera',
              userData: { interactive: true },
              style: {
                  flexGrow: 1,
                  height: 36,
                  borderRadius: 8,
                  backgroundColor: 'rgba(255, 255, 255, 0.16)',
                  borderWidth: 1,
                  borderColor: '#FFFFFF',
                  color: '#FFFFFF',
                  ':hover': {
                      backgroundColor: 'rgba(255, 255, 255, 0.75)',
                      color: '#000000',
                      borderColor: '#FFFFFF',
                  },
              },
              onClick: () => this.handleConfigClick()
          });

          cardChildren.push(new xb.UIPanel({
              style: { width: '100%', flexDirection: 'row', gap: 6 },
              children: [viewBtn, unpairBtn]
          }));

      } else {
          // --- LIGHT OR GENERIC SWITCH UI ---
          // 1. Power Toggle & Unpair (Equal size buttons with clean icons and text)
          const toggleBtn = new xb.UIButton({
              label: isOn ? 'ON' : 'OFF',
              icon: 'power_settings_new',
              ariaLabel: isOn ? 'Turn Off' : 'Turn On',
              userData: { interactive: true },
              style: {
                  flexGrow: 1,
                  height: 36,
                  borderRadius: 8,
                  backgroundColor: isOn ? 'rgba(255, 255, 255, 0.32)' : 'rgba(255, 255, 255, 0.12)',
                  borderWidth: 1,
                  borderColor: isOn ? '#FFFFFF' : 'rgba(255, 255, 255, 0.5)',
                  color: '#FFFFFF',
                  ':hover': {
                      backgroundColor: 'rgba(255, 255, 255, 0.75)',
                      color: '#000000',
                      borderColor: '#FFFFFF',
                  },
              },
              onClick: () => this.toggle()
          });

          const unpairBtn = new xb.UIButton({
              label: 'Unpair',
              icon: 'link_off',
              ariaLabel: 'Unpair device',
              userData: { interactive: true },
              style: {
                  flexGrow: 1,
                  height: 36,
                  borderRadius: 8,
                  backgroundColor: 'rgba(255, 255, 255, 0.16)',
                  borderWidth: 1,
                  borderColor: '#FFFFFF',
                  color: '#FFFFFF',
                  ':hover': {
                      backgroundColor: 'rgba(255, 255, 255, 0.75)',
                      color: '#000000',
                      borderColor: '#FFFFFF',
                  },
              },
              onClick: () => this.handleConfigClick()
          });
          
          const targetEntityId = this.realDevice?.id || this.linkedNodeId;
          const isGroupMember = !!(typeof groupManager !== 'undefined' && groupManager && targetEntityId && groupManager.isEntityInGroup(targetEntityId));

          let groupActionBtn = null;
          if (this.isLightingGroup) {
              const isLocked = !!this.isPositionLocked;
              const lockIconName = isLocked ? 'lock' : 'lock_open';
              const lockBtn = new xb.UIButton({
                  ariaLabel: isLocked ? 'Unlock Group Position' : 'Lock Group Position',
                  userData: { interactive: true },
                  style: {
                      width: 48,
                      height: 36,
                      borderRadius: 8,
                      backgroundColor: isLocked ? "rgba(255, 255, 255, 0.32)" : "rgba(255, 255, 255, 0.16)",
                      borderWidth: 1.5,
                      borderColor: "#FFFFFF",
                      color: "#FFFFFF",
                      alignItems: "center",
                      justifyContent: "center",
                      padding: 0,
                      paddingLeft: 0,
                      paddingRight: 0,
                      paddingTop: 0,
                      paddingBottom: 0,
                      ":hover": {
                          backgroundColor: "rgba(255, 255, 255, 0.75)",
                          color: "#000000",
                          borderColor: "#FFFFFF",
                      },
                  },
                  children: [
                      new xb.UIIcon({
                          icon: lockIconName,
                          variant: "rounded",
                          weight: 700,
                          filled: isLocked,
                          width: 22,
                          height: 22,
                          style: {
                              width: 22,
                              height: 22,
                              color: "#FFFFFF"
                          }
                      })
                  ],
                  onClick: () => {
                      this.syncTransformFromPanel();
                      this.hasBeenMoved = true;
                      if (!this.isPositionLocked) {
                          this.isPositionLocked = true;
                          const grp = (typeof groupManager !== 'undefined' && groupManager) ? groupManager.getGroup(this.groupId) : null;
                          if (grp) {
                              grp.isPositionLocked = true;
                              grp.position = { x: this.position.x, y: this.position.y, z: this.position.z };
                              grp.quaternion = { x: this.quaternion.x, y: this.quaternion.y, z: this.quaternion.z, w: this.quaternion.w };
                              groupManager.saveGroups(smartHome);
                          }
                      } else {
                          this.isPositionLocked = false;
                          const grp = (typeof groupManager !== 'undefined' && groupManager) ? groupManager.getGroup(this.groupId) : null;
                          if (grp) {
                              grp.isPositionLocked = false;
                              grp.position = { x: this.position.x, y: this.position.y, z: this.position.z };
                              grp.quaternion = { x: this.quaternion.x, y: this.quaternion.y, z: this.quaternion.z, w: this.quaternion.w };
                              groupManager.saveGroups(smartHome);
                          }
                      }
                      hud.speak(this.isPositionLocked
                          ? `${this.labelText || 'Lighting group'} position locked in place.`
                          : `${this.labelText || 'Lighting group'} position unlocked. You can now grab and move it.`);
                      hud.log(this.isPositionLocked ? 'Group position locked' : 'Group position unlocked', '#FFFFFF');
                      this.rebuildPanel();
                  }
              });

               groupActionBtn = new xb.UIButton({
                   ariaLabel: "Disband Lighting Group",
                   userData: { interactive: true },
                   style: {
                       width: 48,
                       height: 36,
                       borderRadius: 8,
                       backgroundColor: "rgba(255, 255, 255, 0.16)",
                       borderWidth: 1.5,
                       borderColor: "#FFFFFF",
                       color: "#FFFFFF",
                       alignItems: "center",
                       justifyContent: "center",
                       padding: 0,
                       paddingLeft: 0,
                       paddingRight: 0,
                       paddingTop: 0,
                       paddingBottom: 0,
                       ":hover": {
                           backgroundColor: "rgba(255, 255, 255, 0.75)",
                           color: "#000000",
                           borderColor: "#FFFFFF",
                       },
                   },
                   children: [
                       new xb.UIIcon({
                           icon: "delete",
                           variant: "rounded",
                           weight: 700,
                           filled: true,
                           width: 22,
                           height: 22,
                           style: {
                               width: 22,
                               height: 22,
                               color: "#FFFFFF"
                           }
                       })
                   ],
                   onClick: () => this.handleDeleteGroup()
               });

              cardChildren.push(new xb.UIPanel({
                  style: { width: '100%', flexDirection: 'row', gap: 6 },
                  children: [toggleBtn, lockBtn, groupActionBtn]
              }));
          } else if (domain === 'light' || domain === 'switch') {
              const groupIconName = isGroupMember ? 'person' : 'group';
              groupActionBtn = new xb.UIButton({
                  ariaLabel: isGroupMember ? 'Remove from Lighting Group (Make Individual)' : 'Add to Lighting Group',
                  userData: { interactive: true },
                  style: {
                      width: 48,
                      height: 36,
                      borderRadius: 8,
                      backgroundColor: isGroupMember ? "rgba(255, 255, 255, 0.28)" : "rgba(255, 255, 255, 0.16)",
                      borderWidth: 1.5,
                      borderColor: "#FFFFFF",
                      color: "#FFFFFF",
                      alignItems: "center",
                      justifyContent: "center",
                      padding: 0,
                      paddingLeft: 0,
                      paddingRight: 0,
                      paddingTop: 0,
                      paddingBottom: 0,
                      ":hover": {
                          backgroundColor: "rgba(255, 255, 255, 0.75)",
                          color: "#000000",
                          borderColor: "#FFFFFF",
                      },
                  },
                  children: [
                      new xb.UIIcon({
                          icon: groupIconName,
                          variant: "rounded",
                          weight: 700,
                          filled: true,
                          width: 22,
                          height: 22,
                          style: {
                              width: 22,
                              height: 22,
                              color: "#FFFFFF"
                          }
                      })
                  ],
                  onClick: () => this.handleGroupClick()
              });

              cardChildren.push(new xb.UIPanel({
                  style: { width: '100%', flexDirection: 'row', gap: 6 },
                  children: [toggleBtn, unpairBtn, groupActionBtn]
              }));
          } else {
              cardChildren.push(new xb.UIPanel({
                  style: { width: '100%', flexDirection: 'row', gap: 6 },
                  children: [toggleBtn, unpairBtn]
              }));
          }
          
          // If light or lighting group, include brightness, color, and temperature controls
          if (domain === 'light' || this.isLightingGroup || (this.realDevice && this.realDevice.attributes && this.realDevice.attributes.brightness !== undefined)) {
              // 2. Brightness Slider
              const brightnessText = new xb.UIText({
                  text: `☀️ ${this.brightness}%`,
                  style: { fontSize: 13, fontWeight: 'bold', color: '#FFFFFF', width: '100%' }
              });
              const brightnessSlider = new xb.UISlider({
                  ariaLabel: `${this.labelText} brightness`,
                  userData: { interactive: true },
                  min: 1,
                  max: 100,
                  step: 1,
                  value: this.brightness,
                  style: { width: '100%', height: 26, color: '#FFFFFF' },
                  onInput: (val) => {
                      this.isDraggingSlider = true;
                      brightnessText.text = `☀️ ${Math.round(val)}%`;
                  },
                  onChange: (val) => {
                      this.setBrightness(val);
                      setTimeout(() => { this.isDraggingSlider = false; }, 350);
                  }
              });
              cardChildren.push(brightnessText);
              cardChildren.push(brightnessSlider);
              
              // 3. Rainbow Color Slider with Gradient Rainbow Bar & Dynamic Swatch
              const colorIndicator = new xb.UIPanel({
                  width: 20,
                  height: 20,
                  cornerRadius: 10,
                  fillColor: this.stateColor || '#FFFFFF',
                  strokeWidth: 1.5,
                  strokeColor: '#FFFFFF',
                  style: {
                      width: 20,
                      height: 20,
                      borderRadius: 10,
                      backgroundColor: this.stateColor || '#FFFFFF',
                      borderWidth: 1.5,
                      borderColor: '#FFFFFF',
                  }
              });

              const updateColorIndicator = (hex) => {
                  if (!hex) return;
                  if (colorIndicator.setFillColor) colorIndicator.setFillColor(hex);
                  if (colorIndicator.setProperties) colorIndicator.setProperties({ fillColor: hex, backgroundColor: hex });
                  if (colorIndicator.style) colorIndicator.style.backgroundColor = hex;
                  if (colorIndicator.markUIDirty) colorIndicator.markUIDirty();
              };

              const rainbowLabel = new xb.UIText({
                  text: '🌈 Color',
                  style: { fontSize: 13, fontWeight: 'bold', color: '#FFFFFF' }
              });
              const rainbowHeader = new xb.UIPanel({
                  style: {
                      width: '100%',
                      flexDirection: 'row',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                  },
                  children: [rainbowLabel, colorIndicator]
              });

              const rainbowSlider = new xb.UISlider({
                  ariaLabel: `${this.labelText} rainbow color`,
                  userData: { interactive: true },
                  min: 0,
                  max: 360,
                  step: 1,
                  value: this.currentHue !== undefined ? this.currentHue : 0,
                  style: { width: '100%', height: 26, color: '#FFFFFF' },
                  onInput: (val) => {
                      this.currentHue = Math.round(val);
                      const [r, g, b] = hslToRgb(this.currentHue);
                      const toHex = (n) => n.toString(16).padStart(2, '0');
                      this.stateColor = `#${toHex(r)}${toHex(g)}${toHex(b)}`;
                      updateColorIndicator(this.stateColor);
                  },
                  onChange: (val) => {
                      this.currentHue = Math.round(val);
                      const [r, g, b] = hslToRgb(this.currentHue);
                      this.setColor(r, g, b);
                  }
              });

              // Gradient rainbow track bar directly under the color slider
              const rainbowStops = [
                  '#FF0000', '#FF3B00', '#FF7700', '#FFB300', '#FFEE00',
                  '#A2FF00', '#26FF00', '#00FF66', '#00FFD0', '#00C8FF',
                  '#0055FF', '#3700FF', '#9E00FF', '#FF00C4', '#FF0037'
              ];
              const rainbowSegments = rainbowStops.map((c, i) => new xb.UIPanel({
                  style: {
                      flexGrow: 1,
                      height: 6,
                      backgroundColor: c,
                      borderRadius: i === 0 ? 3 : (i === rainbowStops.length - 1 ? 3 : 0),
                  }
              }));
              const rainbowBar = new xb.UIPanel({
                  style: {
                      width: '100%',
                      flexDirection: 'row',
                      height: 6,
                      borderRadius: 3,
                      marginTop: -2,
                      marginBottom: 2,
                  },
                  children: rainbowSegments
              });

              cardChildren.push(rainbowHeader);
              cardChildren.push(rainbowSlider);
              cardChildren.push(rainbowBar);

              // 4. 6 Common Temperatures
              const tempText = new xb.UIText({
                  text: `🌡️ ${this.colorTemp || 2700}K`,
                  style: { fontSize: 13, fontWeight: 'bold', color: '#FFFFFF', width: '100%' }
              });

              const tempPresets = [
                  { kelvin: 2000, hex: '#FFA23A' }, // Candlelight warm amber
                  { kelvin: 2700, hex: '#FFBF75' }, // Soft white incandescent
                  { kelvin: 3500, hex: '#FFDDAA' }, // Neutral warm white
                  { kelvin: 4500, hex: '#FFF2E5' }, // Pure neutral white
                  { kelvin: 5500, hex: '#E8F0FE' }, // Daylight
                  { kelvin: 6500, hex: '#A8CDFF' }, // Cool daylight sky blue
              ];

              const tempButtons = tempPresets.map(preset => new xb.UIButton({
                  label: '',
                  ariaLabel: `${preset.kelvin}K`,
                  userData: { interactive: true },
                  style: {
                      flexGrow: 1,
                      height: 26,
                      borderRadius: 6,
                      backgroundColor: preset.hex,
                      borderWidth: this.colorTemp === preset.kelvin ? 2 : 1,
                      borderColor: '#FFFFFF',
                  },
                  onClick: () => {
                      this.setColorTemp(preset.kelvin, preset.hex);
                      tempText.text = `🌡️ ${preset.kelvin}K`;
                      updateColorIndicator(preset.hex);
                  }
              }));

              cardChildren.push(tempText);
              cardChildren.push(new xb.UIPanel({
                  style: { width: '100%', flexDirection: 'row', gap: 4 },
                  children: tempButtons
              }));
          }
      }

      this._controlsContainer = new xb.UIPanel({
          style: {
              width: '100%',
              flexDirection: 'column',
              gap: 8,
              display: isExpanded ? 'flex' : 'none',
          },
          children: cardChildren
      });

      const panelChildren = [];
      if (canDrag) {
          this.grabBar = new xb.UIPanel({
              style: {
                  width: 56,
                  height: 5,
                  borderRadius: 3,
                  backgroundColor: 'rgba(255, 255, 255, 0.45)',
                  alignSelf: 'center',
                  marginBottom: 2
              }
          });
          panelChildren.push(this.grabBar);
      }
      panelChildren.push(this._headerRow);
      if (returnBtn) {
          panelChildren.push(returnBtn);
      }
      if (this._telemetryRow) {
          panelChildren.push(this._telemetryRow);
      }
      panelChildren.push(this._controlsContainer);

      const isSecurity = (typeof occlusionManager !== 'undefined' && occlusionManager && occlusionManager.isSecurityPassThrough(this));
      const isSecurityBeacon = this.isPassThroughOccluded;

      this._mainContainer = new xb.UIPanel({
          style: {
              width: '100%',
              flexDirection: 'column',
              gap: 8,
              padding: 0,
              backgroundColor: 'transparent',
              borderWidth: 0,
          },
          children: panelChildren
      });

      const isLocked = isPaired && (!this.isLightingGroup || this.isPositionLocked);
      const isBypassed = (typeof isScanning !== 'undefined' && isScanning) || !isLocked || this.isSelectingDevice || this.isSummonedToFoV || this.isDragging;
      const initialOpacity = this._targetOpacity !== undefined ? this._targetOpacity : 1.0;

      this.panel = new xb.UICard({
          size: { width: this.panelWidth, height: 'auto' },
          sizeX: this.panelWidth,
          anchorX: 'center',
          anchorY: (!isPaired || this.isLightingGroup || this.isSummonedToFoV) ? 'center' : 'top',
          manipulation: false,
          style: {
              flexDirection: 'column',
              gap: 12,
              padding: 16,
              backgroundColor: 'rgba(0, 0, 0, 0.20)',
              borderWidth: 1.5,
              borderColor: '#FFFFFF',
              borderRadius: 20,
              opacity: initialOpacity
          },
          children: [this._mainContainer]
      });

      this.panel.position.set(0, 0, 0);
      if (!isPaired || this.isLightingGroup || this.isSummonedToFoV || this._isTransitioningSummon || this._isTransitioningReturn || this._isTransitioningDistantMode) {
          this.panel.scale.set(1, 1, 1);
          this._scaleAnimStartTime = null;
      } else {
          this.panel.scale.set(0.9, 0.9, 0.9);
          this._scaleAnimStartTime = performance.now();
          this._scaleAnimDuration = 150;
      }

      this.add(this.panel);

      // Physical invisible grab collider for WebXR raycasting & dragging (matches HUD / Keypad pattern)
      if (canDrag) {
          const grabGeom = new THREE.PlaneGeometry(this.panelWidth + 0.04, isPaired ? 0.46 : 0.16);
          const grabMat = new THREE.MeshBasicMaterial({
              transparent: true,
              opacity: 0.0,
              depthWrite: false,
              side: THREE.DoubleSide
          });
          const grabMesh = new THREE.Mesh(grabGeom, grabMat);
          grabMesh.name = 'CardGrabHandle';
          grabMesh.position.set(0, 0, -0.005);
          this.add(grabMesh);
          this.grabHandle = grabMesh;

          this.panel.raycast = (raycaster, intersects) => {
              if (this.grabHandle) {
                  this.syncGrabHandle();
                  if (!this.grabHandle.visible) return;
                  const prevLen = intersects.length;
                  this.grabHandle.raycast(raycaster, intersects);
                  for (let i = prevLen; i < intersects.length; i++) {
                      intersects[i].object = this.panel;
                  }
              }
          };
      }

      this.visible = true;
      if (this.panel) {
          this.panel.visible = true;
      }
      this.syncGrabHandle();
      if (isBypassed) {
          this.enforceDepth(true);
      }
  }

  /**
   * Renders a larger, unmistakable icon badge for distant (> 3m) cameras, doorbells, locks, and covers
   * so they are easy to spot from across the house and trigger via gaze or pointer.
   */
  _buildDistantIconPanel(domain, cat, catIcon) {
      const combined = `${domain || ''} ${cat || ''} ${this.labelText || ''} ${this.realDevice?.id || ''}`.toLowerCase();
      const rawState = (this.realDevice?.state || '').toLowerCase();

      let iconName = catIcon;
      let statusLabel = '';
      let statusColor = 'rgba(255, 255, 255, 0.85)';

      if (domain === 'lock' || cat.includes('lock') || combined.startsWith('lock.')) {
          const isJammed = rawState === 'jammed';
          const isLocked = rawState === 'locked' || (rawState === '' && this.isOn);
          iconName = isLocked ? 'lock' : 'lock_open';
          statusLabel = isJammed ? 'JAMMED' : (isLocked ? 'LOCKED' : 'UNLOCKED');
          statusColor = isJammed ? '#FF5555' : (isLocked ? 'rgba(255, 255, 255, 0.85)' : '#FFCC00');
      } else if (domain === 'cover' || domain === 'garage_door' || cat.includes('garage') || cat.includes('cover') || combined.includes('garage')) {
          iconName = 'garage';
          const cState = (rawState || 'closed').toUpperCase();
          statusLabel = cState;
          if (cState === 'OPEN') statusColor = '#00FF88';
          else if (cState === 'OPENING' || cState === 'CLOSING') statusColor = '#00DDFF';
          else if (cState === 'STOPPED') statusColor = '#FFCC00';
      } else if (combined.includes('doorbell')) {
          iconName = 'doorbell';
          statusLabel = this.isViewingCamera ? 'LIVE' : 'DOORBELL';
          if (this.isViewingCamera) statusColor = '#00FF88';
      } else if (domain === 'camera' || cat.includes('camera') || combined.includes('camera') || combined.includes('cam')) {
          iconName = 'videocam';
          statusLabel = this.isViewingCamera ? 'LIVE' : 'CAMERA';
          if (this.isViewingCamera) statusColor = '#00FF88';
      }

      const initialOpacity = this._targetOpacity !== undefined ? this._targetOpacity : 1.0;

      const iconNode = new xb.UIIcon({
          icon: iconName,
          variant: 'rounded',
          weight: 700,
          filled: true,
          width: 88,
          height: 88,
          style: {
              width: 88,
              height: 88,
              color: '#FFFFFF'
          }
      });

      const titleNode = new xb.UIText({
          text: this.labelText || 'Security Device',
          style: {
              fontSize: 14,
              fontWeight: 'bold',
              color: '#FFFFFF',
              textAlign: 'center'
          }
      });

      const badgeChildren = [iconNode, titleNode];
      if (statusLabel) {
          badgeChildren.push(new xb.UIText({
              text: statusLabel,
              style: {
                  fontSize: 11,
                  fontWeight: 'bold',
                  color: statusColor,
                  textAlign: 'center'
              }
          }));
      }

      this._mainContainer = new xb.UIPanel({
          style: {
              width: '100%',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 6,
              padding: 0,
              backgroundColor: 'transparent',
              borderWidth: 0
          },
          children: badgeChildren
      });
      this._headerRow = null;
      this._telemetryRow = null;
      this._telemetryText = null;
      this._controlsContainer = null;

      this.panel = new xb.UICard({
          size: { width: 0.30, height: 'auto' },
          sizeX: 0.30,
          anchorX: 'center',
          anchorY: 'center',
          manipulation: false,
          style: {
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 6,
              padding: 16,
              backgroundColor: 'rgba(10, 14, 22, 0.42)',
              borderWidth: 2.5,
              borderColor: '#FFFFFF',
              borderRadius: 42,
              opacity: initialOpacity
          },
          children: [this._mainContainer]
      });

      this.panel.position.set(0, 0, 0);
      this.panel.scale.set(1, 1, 1);
      this._scaleAnimStartTime = null;
      this.add(this.panel);

      // Generous invisible spherical trigger zone around the distant icon for easy gaze/pointer targeting
      const hitGeom = new THREE.SphereGeometry(0.36, 12, 12);
      const hitMat = new THREE.MeshBasicMaterial({
          transparent: true,
          opacity: 0.0,
          depthWrite: false,
          colorWrite: false,
          side: THREE.DoubleSide
      });
      const hitMesh = new THREE.Mesh(hitGeom, hitMat);
      hitMesh.name = 'DistantIconHitCollider';
      hitMesh.position.set(0, 0, 0);
      this.add(hitMesh);
      this.distantHitCollider = hitMesh;

      this.panel.raycast = (raycaster, intersects) => {
          if (this.distantHitCollider && this.distantHitCollider.visible) {
              this.distantHitCollider.updateMatrixWorld(true);
              const prevLen = intersects.length;
              this.distantHitCollider.raycast(raycaster, intersects);
              for (let i = prevLen; i < intersects.length; i++) {
                  intersects[i].object = this.panel;
              }
          }
      };

      this.visible = true;
      this.panel.visible = true;
      if (typeof occlusionManager === 'undefined' || !occlusionManager || !occlusionManager.blockAllCards) {
          this.enforceDepth(true);
      }
  }

  setExpanded(expanded) {
      const isPaired = !!(this.realDevice || this.linkedNodeId || this.isLightingGroup);
      if (!isPaired || this.isLightingGroup) {
          this.isProximityExpanded = true;
          return;
      }
      if (this.isProximityExpanded === expanded) return;
      this.isProximityExpanded = expanded;
      this.updateExpandedState();
  }

  updateExpandedState() {
      const isPaired = !!(this.realDevice || this.linkedNodeId || this.isLightingGroup);
      const isExpanded = !isPaired || this.isLightingGroup || !this.isCondensed || this.isProximityExpanded || this.isSummonedToFoV;
      
      if (this._telemetryRow) {
          if (this._telemetryRow.style) {
              this._telemetryRow.style.display = (!isPaired || isExpanded) ? 'none' : 'flex';
          }
          if (typeof this._telemetryRow.setProperties === 'function') {
              this._telemetryRow.setProperties({
                  display: (!isPaired || isExpanded) ? 'none' : 'flex'
              });
          }
      }
      if (this._telemetryText && isPaired) {
          const telemetry = this.getCondensedTelemetryText();
          this._telemetryText.text = telemetry;
          if (this._telemetryText.style) {
              this._telemetryText.style.color = this.isOn ? '#FFFFFF' : 'rgba(255, 255, 255, 0.75)';
          }
          if (typeof this._telemetryText.setProperties === 'function') {
              this._telemetryText.setProperties({
                  text: telemetry,
                  color: this.isOn ? '#FFFFFF' : 'rgba(255, 255, 255, 0.75)'
              });
          }
      }
      if (this._controlsContainer) {
          if (this._controlsContainer.style) {
              this._controlsContainer.style.display = isExpanded ? 'flex' : 'none';
          }
          if (typeof this._controlsContainer.setProperties === 'function') {
              this._controlsContainer.setProperties({
                  display: isExpanded ? 'flex' : 'none'
              });
          }
      }
      if (this._mainContainer) {
          if (this._mainContainer.style) {
              this._mainContainer.style.padding = 0;
          }
          if (typeof this._mainContainer.setProperties === 'function') {
              this._mainContainer.setProperties({
                  padding: 0
              });
          }
      }
  }

  handleConfigClick() {
      const vl = this;
      console.log("3D Config Clicked:", vl.label, vl);
      
      if (vl.realDevice) {
            // UNPAIR
            if (vl.isViewingCamera && vl.stopCameraStream) {
                vl.stopCameraStream({ skipReturn: true });
            }
            // Cancel any active fade / summon state cleanly
            vl._fadeToken = (vl._fadeToken || 0) + 1;
            vl._isTransitioningSummon = false;
            vl._isTransitioningReturn = false;
            vl._isTransitioningDistantMode = false;
            if (vl.isSummonedToFoV && typeof occlusionManager !== 'undefined' && occlusionManager && occlusionManager.summonedCard === vl) {
                occlusionManager.summonedCard = null;
                occlusionManager.summonLookAwayTime = 0;
            }
            vl.isSummonedToFoV = false;
            vl.isDistantIconMode = false;
            vl.scale.set(1, 1, 1);
            const devName = vl.realDevice.name || vl.labelText || 'device';
            hud.speak(`Unpairing ${devName}.`);
            const devId = vl.realDevice.id;
            hud.log(`Unpairing ${devId}...`, '#FFFFFF');
            
            smartHome.unpairDevice(devId).then(success => {
                if (success) {
                    hud.speak(`${devName} unpaired and removed from its saved location.`);
                    hud.log("Unpaired & Removed.", '#FFFFFF');
                    
                    if (smartHome && smartHome.deleteDeviceAnchor) {
                        smartHome.deleteDeviceAnchor(devId).catch(e => console.warn("Cloud anchor remove error:", e));
                    }
                    
                    if (auth.db && auth.user) {
                        try {
                            const ref = auth.db.ref(`users/${auth.user.uid}/anchors/${devId.replace(/\./g, '_')}`);
                            ref.remove();
                        } catch (e) {
                            console.warn("Anchor remove error:", e);
                        }
                    }
                    
                    vl.unpaired = true;
                    vl.realDevice = null;
                    vl.linkedNodeId = null; 
                    vl.isOn = false;
                    vl.labelText = vl.originalLabel || "Light";
                    vl.label = vl.labelText;
                    
                    vl.updateVisuals();
                    setTimeout(refreshRealDevices, 500);
                } else {
                    hud.speak(`Failed to unpair ${devName}. Please try again.`);
                }
            });
      } else {
            // ENTER SELECTION MODE
            // Tree menu takes its exact positional and rotational reference from the UICard when Pair Device is clicked
            this.syncTransformFromPanel();
            this.isSelectingDevice = true;
            this.devicePage = 0;
            const cat = (this.category || '').toLowerCase();
            const isLightOrSwitch = !cat || cat.includes('light') || cat.includes('lamp') || cat.includes('switch') || cat === 'device';
            this.deviceFilterMode = isLightOrSwitch ? 'room' : 'recommended';
            this.rebuildPanel();
            hud.speak(`Opening device list to pair ${this.labelText}. Showing ${this.deviceFilterMode === 'recommended' ? 'recommended matches' : 'devices by room'}. Select a room or device to link.`);
      }
  }

  _buildDeviceListUI() {
      const allDevices = Array.from(smartHome.devices.values());
      // Filter out helper buttons, selects, and binary sensors from the main pairing list
      // Also filter out any child components of compound appliances (e.g. oven/dishwasher/litter-robot individual sensors/buttons)
      const devices = allDevices.filter(d => {
          if (d.id.startsWith('button.') || d.id.startsWith('select.') || d.id.startsWith('binary_sensor.')) return false;
          const idLower = d.id.toLowerCase();
          if (idLower.includes('oven') && d.id !== 'appliance.oven') return false;
          if (idLower.includes('dishwasher') && d.id !== 'appliance.dishwasher') return false;
          if ((idLower.includes('litter_robot') || idLower.includes('litter-robot') || idLower.includes('litterbox') || idLower.includes('whisker')) && d.id !== 'appliance.litter_robot') return false;
          if ((idLower.includes('thermostat') || idLower.includes('nest')) && !d.id.startsWith('climate.')) return false;
          return true;
      });
      
      const targetCat = (this.category || '').toLowerCase();
      const recommended = [];
      const areaGroups = {};

      devices.forEach(d => {
          const domain = d.domain || d.id.split('.')[0];
          const name = (d.name || d.id).toLowerCase();
          const isGarageTarget = (targetCat === 'garage_door' || targetCat === 'garage' || targetCat === 'cover');
          const isMatch = isGarageTarget
              ? (d.id.startsWith('cover.') || domain === 'cover')
              : (targetCat && (
                  domain.includes(targetCat) ||
                  name.includes(targetCat) ||
                  (targetCat === 'lock' && (domain === 'lock' || name.includes('lock') || name.includes('deadbolt'))) ||
                  (targetCat === 'vacuum' && (domain === 'vacuum' || name.includes('vacuum') || name.includes('roborock') || name.includes('roomba') || name.includes('q8'))) ||
                  (targetCat === 'dishwasher' && (domain === 'dishwasher' || name.includes('dishwasher') || name.includes('dish'))) ||
                  (targetCat === 'oven' && (domain === 'oven' || name.includes('oven') || name.includes('stove') || name.includes('range') || name.includes('microwave'))) ||
                  ((targetCat === 'litter_robot' || targetCat === 'pet') && (domain === 'litter_robot' || name.includes('litter') || name.includes('whisker'))) ||
                  (targetCat === 'appliance' && (domain === 'appliance' || domain === 'dishwasher' || domain === 'oven' || domain === 'litter_robot' || name.includes('washer') || name.includes('dryer') || name.includes('fridge') || name.includes('refrigerator') || name.includes('litter'))) ||
                  (targetCat === 'light' && (domain === 'light' || name.includes('lamp') || name.includes('light'))) ||
                  (targetCat === 'switch' && (domain === 'switch' || name.includes('plug') || name.includes('switch'))) ||
                  (targetCat === 'climate' && (domain === 'climate' || name.includes('thermostat'))) ||
                  (targetCat === 'camera' && (domain === 'camera' || name.includes('camera') || name.includes('doorbell') || name.includes('cam')))
              ));
          if (isMatch) {
              recommended.push(d);
          }
          const isAppliance = (domain === 'oven' || domain === 'dishwasher' || domain === 'litter_robot' || domain === 'vacuum' || domain === 'appliance' || domain === 'climate' || domain === 'camera' || domain === 'cover' || d.id.startsWith('appliance.') || d.id.startsWith('vacuum.') || d.id.startsWith('climate.') || d.id.startsWith('camera.') || d.id.startsWith('cover.'));
          const isApplianceTarget = (targetCat === 'oven' || targetCat === 'dishwasher' || targetCat === 'litter_robot' || targetCat === 'pet' || targetCat === 'vacuum' || targetCat === 'appliance' || targetCat === 'climate' || targetCat === 'camera' || targetCat === 'garage_door' || targetCat === 'garage' || targetCat === 'cover');
          
          // In Room browsing mode, filter out appliances unless the target anchor is specifically an appliance
          if (!isAppliance || isApplianceTarget) {
              const area = d.area || 'Other';
              if (!areaGroups[area]) areaGroups[area] = [];
              areaGroups[area].push(d);
          }
      });

      // 2. Sort Areas Alphabetically Ascending (A -> Z)
      const sortedAreas = Object.keys(areaGroups).sort((a, b) => a.localeCompare(b));

      // 3. Sort Devices within each area Alphabetically Ascending (A -> Z)
      sortedAreas.forEach(area => {
          areaGroups[area].sort((a, b) => (a.name || a.id).localeCompare(b.name || b.id));
      });
      recommended.sort((a, b) => (a.name || a.id).localeCompare(b.name || b.id));

      if (!this.expandedAreas) this.expandedAreas = new Set();
      if (!this.deviceFilterMode) {
          const cat = (this.category || '').toLowerCase();
          const isLightOrSwitch = !cat || cat.includes('light') || cat.includes('lamp') || cat.includes('switch') || cat === 'device';
          this.deviceFilterMode = isLightOrSwitch ? 'room' : 'recommended';
      }
      const isRecMode = (this.deviceFilterMode === 'recommended');

      // 4. Build flattened list of visible tree nodes
      const visibleItems = [];

      // Add Recommended section at top only if filter mode is 'recommended' and matches found
      if (isRecMode && recommended.length > 0) {
          const recAreaName = `Recommended (${targetCat.toUpperCase()})`;
          const isRecExpanded = !this.hasCollapsedRecommended;
          visibleItems.push({
              type: 'area',
              area: recAreaName,
              count: recommended.length,
              isExpanded: isRecExpanded,
              isRecommended: true
          });
          if (isRecExpanded) {
              recommended.forEach(dev => {
                  visibleItems.push({
                      type: 'device',
                      device: dev,
                      area: recAreaName
                  });
              });
          }
      }

      sortedAreas.forEach(area => {
          const isExpanded = this.expandedAreas.has(area);
          const count = areaGroups[area].length;
          visibleItems.push({
              type: 'area',
              area,
              count,
              isExpanded
          });
          if (isExpanded) {
              areaGroups[area].forEach(dev => {
                  visibleItems.push({
                      type: 'device',
                      device: dev,
                      area
                  });
              });
          }
      });

      const ITEMS_PER_PAGE = 8;
      const totalPages = Math.ceil(visibleItems.length / ITEMS_PER_PAGE) || 1;
      if (this.devicePage >= totalPages) this.devicePage = Math.max(0, totalPages - 1);
      
      const startIdx = this.devicePage * ITEMS_PER_PAGE;
      const pageItems = visibleItems.slice(startIdx, startIdx + ITEMS_PER_PAGE);
      
      const headerRow = new xb.UIPanel({
          style: {
              width: '100%',
              flexDirection: 'row',
              justifyContent: 'space-between',
              alignItems: 'center',
          },
          children: [
              new xb.UIText({ text: 'Select Device', style: { fontSize: 15, fontWeight: 'bold', color: '#FFFFFF' } }),
              new xb.UIPanel({
                  style: {
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 6
                  },
                  children: [
                      new xb.UIButton({
                          label: isRecMode ? 'Recommended' : 'By Room',
                          ariaLabel: `Filter mode: ${isRecMode ? 'Recommended' : 'Room'}. Click to toggle.`,
                          userData: { interactive: true },
                          style: {
                              height: 28,
                              borderRadius: 6,
                              borderWidth: 1,
                              borderColor: '#FFFFFF',
                              backgroundColor: isRecMode ? '#FFFFFF' : 'rgba(255, 255, 255, 0.14)',
                              fontSize: 11,
                              fontWeight: 'bold',
                              color: isRecMode ? '#000000' : '#FFFFFF',
                              ':hover': {
                                  backgroundColor: 'rgba(255, 255, 255, 0.75)',
                                  color: '#000000',
                                  borderColor: '#FFFFFF',
                              },
                          },
                          onClick: () => {
                              this.deviceFilterMode = isRecMode ? 'room' : 'recommended';
                              this.devicePage = 0;
                              this.rebuildPanel();
                              hud.speak(this.deviceFilterMode === 'recommended'
                                  ? `Switched to Recommended filter. ${recommended.length} ${recommended.length === 1 ? 'match' : 'matches'} found.`
                                  : `Switched to By Room view. ${sortedAreas.length} ${sortedAreas.length === 1 ? 'room' : 'rooms'} available.`);
                          }
                      }),
                      new xb.UIButton({
                          label: '✕',
                          ariaLabel: 'Cancel selection',
                          style: {
                              width: 28,
                              height: 28,
                              borderRadius: 6,
                              borderWidth: 1,
                              borderColor: '#FFFFFF',
                              backgroundColor: 'rgba(255, 255, 255, 0.12)',
                              color: '#FFFFFF',
                              ':hover': {
                                  backgroundColor: 'rgba(255, 255, 255, 0.75)',
                                  color: '#000000',
                                  borderColor: '#FFFFFF',
                              },
                          },
                          onClick: () => {
                              this.isSelectingDevice = false;
                              this.rebuildPanel();
                              hud.speak(`Cancelled pairing for ${this.labelText}.`);
                          }
                      })
                  ]
              })
          ]
      });

      const bodyChildren = [headerRow];
      
      if (devices.length === 0) {
          bodyChildren.push(new xb.UIText({ text: 'No Devices Found', style: { fontSize: 14, color: 'rgba(255, 255, 255, 0.7)', textAlign: 'center' } }));
          bodyChildren.push(new xb.UIText({ text: 'Ensure devices are linked in Home Assistant', style: { fontSize: 12, color: 'rgba(255, 255, 255, 0.5)', textAlign: 'center' } }));
      } else {
          pageItems.forEach(item => {
              if (item.type === 'area') {
                  bodyChildren.push(new xb.UIButton({
                      label: `${item.isExpanded ? '▼' : '▶'} ${item.area} (${item.count})`,
                      userData: { interactive: true },
                      style: {
                          width: '100%',
                          height: 34,
                          borderRadius: 8,
                          backgroundColor: item.isRecommended ? '#FFFFFF' : 'rgba(255, 255, 255, 0.18)',
                          borderWidth: 1,
                          borderColor: item.isRecommended ? '#FFFFFF' : 'rgba(255, 255, 255, 0.7)',
                          fontSize: 14,
                          fontWeight: 'bold',
                          color: item.isRecommended ? '#000000' : '#FFFFFF',
                          ':hover': {
                              backgroundColor: 'rgba(255, 255, 255, 0.75)',
                              color: '#000000',
                              borderColor: '#FFFFFF',
                          },
                      },
                      onClick: () => {
                          if (item.isRecommended) {
                              this.hasCollapsedRecommended = !this.hasCollapsedRecommended;
                              this.rebuildPanel();
                              hud.speak(this.hasCollapsedRecommended
                                  ? 'Collapsed recommended devices.'
                                  : `Expanded recommended devices, ${item.count} ${item.count === 1 ? 'device' : 'devices'}.`);
                              return;
                          }
                          if (this.expandedAreas.has(item.area)) {
                              this.expandedAreas.delete(item.area);
                              hud.speak(`Collapsed ${item.area}.`);
                          } else {
                              this.expandedAreas.add(item.area);
                              hud.speak(`Expanded ${item.area}, ${item.count} ${item.count === 1 ? 'device' : 'devices'}.`);
                          }
                          this.rebuildPanel();
                      }
                  }));
              } else if (item.type === 'device') {
                  const dev = item.device;
                  const devDomain = dev.domain || dev.id.split('.')[0];
                  const icon = getCategoryIcon(devDomain, devDomain);
                  bodyChildren.push(new xb.UIButton({
                      label: `  • ${dev.name || dev.id}`,
                      userData: { interactive: true },
                      style: {
                          width: '100%',
                          height: 34,
                          borderRadius: 6,
                          backgroundColor: 'rgba(255, 255, 255, 0.08)',
                          borderWidth: 1,
                          borderColor: 'rgba(255, 255, 255, 0.35)',
                          fontSize: 14,
                          fontWeight: 'bold',
                          color: '#FFFFFF',
                          ':hover': {
                              backgroundColor: 'rgba(255, 255, 255, 0.75)',
                              color: '#000000',
                              borderColor: '#FFFFFF',
                          },
                      },
                      onClick: () => this.pairWithDevice(dev.id)
                  }));
              }
          });
          
          if (totalPages > 1) {
              const prevBtn = new xb.UIButton({
                  label: '<',
                  ariaLabel: 'Previous page',
                  disabled: this.devicePage <= 0,
                  style: {
                      width: 40,
                      height: 30,
                      borderRadius: 6,
                      borderWidth: 1,
                      borderColor: 'rgba(255, 255, 255, 0.4)',
                      backgroundColor: 'rgba(255, 255, 255, 0.12)',
                      color: '#FFFFFF',
                      ':hover': {
                          backgroundColor: 'rgba(255, 255, 255, 0.75)',
                          color: '#000000',
                          borderColor: '#FFFFFF',
                      },
                  },
                  onClick: () => {
                      if (this.devicePage > 0) {
                          this.devicePage--;
                          this.rebuildPanel();
                          hud.speak(`Page ${this.devicePage + 1} of ${totalPages}.`);
                      }
                  }
              });
              const pageIndicator = new xb.UIText({
                  text: `${this.devicePage + 1} / ${totalPages}`,
                  style: { fontSize: 13, color: '#FFFFFF', textAlign: 'center', flexGrow: 1 }
              });
              const nextBtn = new xb.UIButton({
                  label: '>',
                  ariaLabel: 'Next page',
                  disabled: this.devicePage >= totalPages - 1,
                  style: {
                      width: 40,
                      height: 30,
                      borderRadius: 6,
                      borderWidth: 1,
                      borderColor: 'rgba(255, 255, 255, 0.4)',
                      backgroundColor: 'rgba(255, 255, 255, 0.12)',
                      color: '#FFFFFF',
                      ':hover': {
                          backgroundColor: 'rgba(255, 255, 255, 0.75)',
                          color: '#000000',
                          borderColor: '#FFFFFF',
                      },
                  },
                  onClick: () => {
                      if (this.devicePage < totalPages - 1) {
                          this.devicePage++;
                          this.rebuildPanel();
                          hud.speak(`Page ${this.devicePage + 1} of ${totalPages}.`);
                      }
                  }
              });
              bodyChildren.push(new xb.UIPanel({
                  style: { width: '100%', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
                  children: [prevBtn, pageIndicator, nextBtn]
              }));
          }
      }

      const listContainer = new xb.UIPanel({
          style: {
              width: '100%',
              flexDirection: 'column',
              gap: 8,
              padding: 0,
              backgroundColor: 'transparent',
              borderWidth: 0,
          },
          children: bodyChildren
      });

      this.panel = new xb.UICard({
          size: { width: this.panelWidth, height: 'auto' },
          sizeX: this.panelWidth,
          anchorX: 'center',
          anchorY: 'top',
          manipulation: false,
          style: {
              flexDirection: 'column',
              gap: 12,
              padding: 16,
              backgroundColor: 'rgba(0, 0, 0, 0.20)',
              borderWidth: 1.5,
              borderColor: '#FFFFFF',
              borderRadius: 20
          },
          children: [listContainer]
      });

      this.panel.position.set(0, 0, 0);
      this.add(this.panel);
      this.visible = true;
      if (this.panel) {
          this.panel.visible = true;
      }
      this.enforceDepth(true);
  }

  async pairWithDevice(deviceId) {
      const preDevice = (smartHome && smartHome.devices && smartHome.devices.get(deviceId)) || (realDevices && realDevices.find(d => d.id === deviceId));
      const preName = preDevice?.name || deviceId;
      hud.speak(`Pairing with ${preName}.`);
      hud.log(`Pairing to ${deviceId}...`, '#FFFFFF');
      console.log(`[HA-DEBUG:PAIR:START] Initiating pairing for deviceId: ${deviceId}`);

      // Query live state from HA on pairing BEFORE rendering the card
      if (smartHome && smartHome.fetchLiveStates) {
          console.log(`[HA-DEBUG:PAIR:FETCH] Querying live state for ${deviceId}...`);
          try {
              await smartHome.fetchLiveStates(deviceId);
          } catch (e) {
              console.warn(`[HA-DEBUG:PAIR:FETCH-ERR] Failed to fetch live state:`, e);
          }
      }

      const device = (smartHome && smartHome.devices && smartHome.devices.get(deviceId)) || (realDevices && realDevices.find(d => d.id === deviceId));
      console.log(`[HA-DEBUG:PAIR:DEVICE-LOADED]`, deviceId, device ? { id: device.id, domain: device.domain, state: device.state, isOn: device.isOn, attributes: device.attributes } : "NOT FOUND IN MAP!");

      if (device) {
          this.unpaired = false;
          this.linkedNodeId = deviceId;
          this.realDevice = device;
          this.labelText = device.name || deviceId;
          this.label = this.labelText;
          this._justPairedAt = Date.now();
          this.isSelectingDevice = false;
          this.isCondensed = true;
          this.isProximityExpanded = true;
          this.lastProximityTime = performance.now();
          this.visible = true;
          if (this.panel) this.panel.visible = true;
          if (typeof occlusionManager !== 'undefined' && occlusionManager) {
              this.isOccluded = false;
              this.isPassThroughOccluded = false;
          }
          
          if (smartHome && smartHome.saveDeviceAnchor) {
              const pos = this.position;
              const quat = this.quaternion;
              smartHome.saveDeviceAnchor({
                  id: deviceId,
                  entity_id: deviceId,
                  name: device.name || deviceId,
                  area: device.area || 'Other',
                  position: { x: pos.x, y: pos.y, z: pos.z },
                  quaternion: { x: quat.x, y: quat.y, z: quat.z, w: quat.w },
                  label: this.label,
                  category: this.category || device.domain || 'light'
              }).then(saved => {
                  if (saved) hud.log(`Saved coordinates: ${deviceId}`, '#FFFFFF');
              }).catch(err => {
                  console.warn("Failed to save anchor", err);
              });
          }
          
          console.log(`[HA-DEBUG:PAIR:RENDER] Rendering UICard with realDevice.state='${this.realDevice.state}', isOn=${this.realDevice.isOn}`);
          this.updateVisuals();
          hud.speak(`Paired with ${describeDeviceState(this, { includeArea: true })} Spatial location saved.`);
          refreshRealDevices();
      } else {
          hud.speak(`Could not find ${preName} in Home Assistant.`);
      }
  }

  updateVisuals() {
      const isPaired = !!(this.realDevice || this.linkedNodeId);
      const domain = (this.realDevice && this.realDevice.domain) ? this.realDevice.domain : (this.realDevice && this.realDevice.id ? this.realDevice.id.split('.')[0] : (this.category || 'light'));
      const isLock = (domain === 'lock' || this.category === 'lock' || (this.realDevice && this.realDevice.id && this.realDevice.id.startsWith('lock.')));
      const isOn = this.isOn;
      
      // Hydrate state from realDevice if available BEFORE rebuilding buttons
      if (this.realDevice) {
          this.isOn = this.realDevice.isOn;
          if (isLock) {
              console.log(`[HA-DEBUG:updateVisuals:LOCK] id=${this.realDevice.id}, label='${this.labelText}', realDevice.state='${this.realDevice.state}', realDevice.isOn=${this.realDevice.isOn}, hydrated this.isOn=${this.isOn}`);
          }
          if (this.realDevice.brightness !== undefined) {
              this.brightness = this.realDevice.brightness;
          }
          if (domain === 'light' || this.category === 'light') {
              if (this.realDevice.attributes?.rgb_color && Array.isArray(this.realDevice.attributes.rgb_color)) {
                  const [r, g, b] = this.realDevice.attributes.rgb_color;
                  const toHex = (n) => n.toString(16).padStart(2, '0');
                  this.stateColor = `#${toHex(r)}${toHex(g)}${toHex(b)}`;
                  this.currentHue = hexToHue(this.stateColor);
              } else if (this.realDevice.attributes?.hs_color && Array.isArray(this.realDevice.attributes.hs_color)) {
                  this.currentHue = Math.round(this.realDevice.attributes.hs_color[0]);
                  const [r, g, b] = hslToRgb(this.currentHue, (this.realDevice.attributes.hs_color[1] ?? 100) / 100);
                  const toHex = (n) => n.toString(16).padStart(2, '0');
                  this.stateColor = `#${toHex(r)}${toHex(g)}${toHex(b)}`;
              } else if (this.realDevice.color_temp_kelvin || this.realDevice.attributes?.color_temp_kelvin) {
                  this.colorTemp = this.realDevice.color_temp_kelvin || this.realDevice.attributes.color_temp_kelvin;
                  this.stateColor = kelvinToHex(this.colorTemp);
                  this.currentHue = hexToHue(this.stateColor);
              }
          }
      }

      let colorStr = '#FFFFFF';
      if (isPaired) {
          if (domain === 'dishwasher') {
              const dState = String(this.realDevice?.attributes?.status || this.realDevice?.state || '').toLowerCase();
              const isWash = dState.includes('run') || dState.includes('wash') || dState.includes('active');
              colorStr = isWash ? '#00FF88' : '#00DDFF';
          } else if (domain === 'light' || this.category === 'light') {
              if (!this.stateColor) {
                  this.stateColor = this.colorTemp ? kelvinToHex(this.colorTemp) : '#FFFFFF';
              }
              colorStr = this.stateColor;
          } else if (domain === 'climate' || this.category === 'climate') {
              colorStr = '#FFFFFF';
          } else if (domain === 'cover' || domain === 'garage_door' || this.category === 'garage_door') {
              const gState = String(this.realDevice?.state || '').toLowerCase();
              if (gState === 'open') colorStr = '#00FF88';
              else if (gState === 'opening' || gState === 'closing') colorStr = '#00DDFF';
              else if (gState === 'stopped') colorStr = '#FFCC00';
              else colorStr = '#FFFFFF';
          } else {
              colorStr = isOn ? '#FFFFFF' : 'rgba(255, 255, 255, 0.55)';
          }
      }
      
      this.stateColor = colorStr;
      
      // Rebuild Panel to update Text/Icon/Sliders
      this.rebuildPanel();
  }

  toggle() {
      if (this.isLightingGroup) {
          const nextOn = !this.isOn;
          this.isOn = nextOn;
          this.updateVisuals();
          if (typeof groupManager !== 'undefined' && groupManager) {
              groupManager.toggleGroupPower(this.groupId, nextOn, smartHome);
          }
          // Propagate immediately to member VirtualLight3Ds in the 3D scene
          const grp = (typeof groupManager !== 'undefined' && groupManager) ? groupManager.getGroup(this.groupId) : null;
          const memberIds = grp ? grp.memberIds : (this.memberIds || []);
          for (const vl of virtualLights) {
              if (vl.realDevice && memberIds.includes(vl.realDevice.id)) {
                  vl.isOn = nextOn;
                  vl.realDevice.isOn = nextOn;
                  vl.realDevice.state = nextOn ? 'on' : 'off';
                  vl.updateVisuals();
              }
          }
          hud.log(`${this.labelText} turned ${nextOn ? "ON" : "OFF"}`, '#FFFFFF');
          const memberCount = memberIds.length;
          hud.speak(nextOn
              ? `${this.labelText} turned on, ${memberCount} ${memberCount === 1 ? 'device' : 'devices'}.`
              : `${this.labelText} turned off.`);
          return;
      }

      const domain = (this.realDevice && this.realDevice.domain) ? this.realDevice.domain : (this.realDevice && this.realDevice.id ? this.realDevice.id.split('.')[0] : (this.category || 'light'));
      if (domain === 'lock') {
          this.toggleLock();
          return;
      }
      if (domain === 'cover' || domain === 'garage_door' || this.category === 'garage_door') {
          this.toggleGarageDoor();
          return;
      }
      if (domain === 'vacuum') {
          this.toggleVacuum();
          return;
      }

      const nextOn = !this.isOn;
      this.isOn = nextOn;
      this._lastCommandTime = Date.now();
      if (this.realDevice) {
          this.realDevice.isOn = nextOn;
      }
      this.updateVisuals();
      
      if (this.realDevice && smartHome) {
          console.log(`[Toggle] 3D Device ${this.labelText} -> ${nextOn}`);
          
          const stateStr = nextOn ? "ON" : "OFF";
          const colorStr = '#FFFFFF';
          hud.log(`${this.labelText} turned ${stateStr}`, colorStr);
          
          const togglePromise = (domain === 'switch') ? smartHome.toggleSwitch(this.realDevice.id, nextOn) : smartHome.toggleLight(this.realDevice.id, nextOn);
          togglePromise.then((success) => {
              if (success !== false) {
                  if (nextOn && domain === 'light' && this.brightness) {
                      hud.speak(`${this.labelText} turned on, ${this.brightness} percent brightness.`);
                  } else {
                      hud.speak(`${this.labelText} turned ${nextOn ? 'on' : 'off'}.`);
                  }
              } else {
                  // Revert on failure
                  hud.log(`Failed to toggle ${this.labelText}`, '#FFFFFF');
                  hud.speak(`Failed to turn ${nextOn ? 'on' : 'off'} ${this.labelText}. Reverted to ${nextOn ? 'off' : 'on'}.`);
                  this.isOn = !nextOn;
                  if (this.realDevice) this.realDevice.isOn = !nextOn;
                  this.updateVisuals();
              }
          }).catch(() => {
              hud.log(`Network error syncing ${this.labelText}`, '#FFFFFF');
              hud.speak(`Network error communicating with ${this.labelText}.`);
              this.isOn = !nextOn;
              if (this.realDevice) this.realDevice.isOn = !nextOn;
              this.updateVisuals();
          });
      } 
  }

  handleGroupClick() {
      if (!this.realDevice && this.linkedNodeId && typeof smartHome !== 'undefined' && smartHome.devices) {
          this.realDevice = smartHome.devices.get(this.linkedNodeId);
      }
      if (!this.realDevice) {
          hud.log("Pair a device first before adding to a group", '#FFFFFF');
          hud.speak('Please pair this device before adding it to a lighting group.');
          return;
      }
      const devId = this.realDevice.id;
      const devArea = this.realDevice.area || 'Other';
      const existingGroup = (typeof groupManager !== 'undefined' && groupManager) ? groupManager.isEntityInGroup(devId) : null;

      if (existingGroup) {
          // Device is currently in a group -> REMOVE IT (- Group action)
          groupManager.removeMember(existingGroup.id, devId);

          // If group is empty, remove it; otherwise refresh its panel
          const grpCard = virtualLights.find(vl => vl.isLightingGroup && vl.groupId === existingGroup.id);
          if (grpCard) {
              if (existingGroup.memberIds.length === 0) {
                  const idx = virtualLights.indexOf(grpCard);
                  if (idx !== -1) virtualLights.splice(idx, 1);
                  if (grpCard.parent) grpCard.parent.remove(grpCard);
                  else if (xb.scene) xb.scene.remove(grpCard);
                  else if (typeof xb.remove === 'function') xb.remove(grpCard);
                  if (smartHome && smartHome.deleteDeviceAnchor) {
                      smartHome.deleteDeviceAnchor(existingGroup.id).catch(e => console.warn(e));
                  }
              } else {
                  // Preserve live 3D position
                  if (grpCard.syncTransformFromPanel) grpCard.syncTransformFromPanel();
                  grpCard.hasBeenMoved = true;
                  if (grpCard.isPositionLocked && existingGroup.position) {
                      grpCard.position.set(existingGroup.position.x, existingGroup.position.y, existingGroup.position.z);
                      if (existingGroup.quaternion) {
                          grpCard.quaternion.set(existingGroup.quaternion.x, existingGroup.quaternion.y, existingGroup.quaternion.z, existingGroup.quaternion.w);
                      }
                  } else {
                      existingGroup.isPositionLocked = !!grpCard.isPositionLocked;
                      existingGroup.position = { x: grpCard.position.x, y: grpCard.position.y, z: grpCard.position.z };
                      existingGroup.quaternion = { x: grpCard.quaternion.x, y: grpCard.quaternion.y, z: grpCard.quaternion.z, w: grpCard.quaternion.w };
                  }
                  grpCard.memberIds = existingGroup.memberIds;
                  if (grpCard.rebuildPanel) grpCard.rebuildPanel();
              }
          }
          groupManager.saveGroups(smartHome);

          this.rebuildPanel();
          const remCount = existingGroup.memberIds.length;
          hud.speak(remCount === 0
              ? `Removed ${this.labelText} and disbanded ${existingGroup.name}.`
              : `Removed ${this.labelText} from ${existingGroup.name}. ${remCount} ${remCount === 1 ? 'device' : 'devices'} remaining.`);
          hud.log(`Removed ${this.labelText} from ${existingGroup.name}`, '#FFFFFF');
          return;
      }

      // Device is NOT in a group -> ADD IT (+ Group action)
      let targetGroup = (typeof groupManager !== 'undefined' && groupManager)
          ? (groupManager.getAllGroups().find(g => g.area === devArea) || groupManager.getAllGroups()[0])
          : null;

      if (targetGroup) {
          // Add to existing room group
          if (!targetGroup.memberIds.includes(devId)) {
              targetGroup.memberIds.push(devId);
          }

          let grpCard = virtualLights.find(vl => vl.isLightingGroup && vl.groupId === targetGroup.id);
          if (grpCard) {
              // Crucial: keep card 100% stationary and update group metadata
              if (grpCard.syncTransformFromPanel) grpCard.syncTransformFromPanel();
              grpCard.hasBeenMoved = true;
              if (grpCard.isPositionLocked && targetGroup.position) {
                  grpCard.position.set(targetGroup.position.x, targetGroup.position.y, targetGroup.position.z);
                  if (targetGroup.quaternion) {
                      grpCard.quaternion.set(targetGroup.quaternion.x, targetGroup.quaternion.y, targetGroup.quaternion.z, targetGroup.quaternion.w);
                  }
              } else {
                  targetGroup.isPositionLocked = !!grpCard.isPositionLocked;
                  targetGroup.position = { x: grpCard.position.x, y: grpCard.position.y, z: grpCard.position.z };
                  targetGroup.quaternion = { x: grpCard.quaternion.x, y: grpCard.quaternion.y, z: grpCard.quaternion.z, w: grpCard.quaternion.w };
              }
              grpCard.memberIds = targetGroup.memberIds;
              grpCard.isCondensed = false; // Group UICards always in full display mode
              grpCard.isProximityExpanded = true;
              grpCard.lastProximityTime = performance.now();
              if (grpCard.rebuildPanel) grpCard.rebuildPanel();
          } else {
              // Target group exists in manager but does not have a 3D card spawned yet -> spawn it!
              const centroidPos = targetGroup.position 
                  ? new THREE.Vector3(targetGroup.position.x, targetGroup.position.y, targetGroup.position.z) 
                  : this.position.clone().add(new THREE.Vector3(0, 0.22, 0));
              const mockGemini = { xmin: 0.4, xmax: 0.6, ymin: 0.4, ymax: 0.6, category: 'light', type: 'lighting_group', groupId: targetGroup.id, memberIds: targetGroup.memberIds };
              grpCard = new VirtualLight3D(mockGemini, targetGroup.name, 0.36, 0.5);
              grpCard.position.copy(centroidPos);
              if (targetGroup.quaternion) {
                  grpCard.quaternion.set(targetGroup.quaternion.x, targetGroup.quaternion.y, targetGroup.quaternion.z, targetGroup.quaternion.w);
              }
              grpCard.isLightingGroup = true;
              grpCard.groupId = targetGroup.id;
              grpCard.memberIds = targetGroup.memberIds;
              grpCard.isPositionLocked = !!targetGroup.isPositionLocked;
              grpCard.unpaired = false;
              grpCard.isCondensed = false; // Group UICards always in full display mode
              grpCard.isProximityExpanded = true;
              grpCard.lastProximityTime = performance.now();
              grpCard.hasBeenMoved = true;
              grpCard.rebuildPanel();

              virtualLights.push(grpCard);
              if (xb.scene) xb.scene.add(grpCard);
              else if (this.parent) this.parent.add(grpCard);
              else if (typeof xb.add === 'function') xb.add(grpCard);
          }

          groupManager.saveGroups(smartHome);

          this.rebuildPanel();
          const totalMembers = targetGroup.memberIds.length;
          hud.speak(`Added ${this.labelText} to ${targetGroup.name}. Group now has ${totalMembers} ${totalMembers === 1 ? 'device' : 'devices'}.`);
          hud.log(`Added ${this.labelText} to ${targetGroup.name}`, '#FFFFFF');
      } else {
          // Create a new lighting group
          const grpName = `${devArea === 'Other' ? 'Room' : devArea} Lighting Group`;
          const centroidPos = this.position.clone();
          centroidPos.y += 0.22;

          const newGroup = groupManager.createGroup({
              name: grpName,
              area: devArea,
              memberIds: [devId],
              position: centroidPos
          });

          // Spawn Group 3D card
          const mockGemini = { xmin: 0.4, xmax: 0.6, ymin: 0.4, ymax: 0.6, category: 'light', type: 'lighting_group', groupId: newGroup.id, memberIds: newGroup.memberIds };
          const groupCard = new VirtualLight3D(mockGemini, grpName, 0.36, 0.5);
          groupCard.position.copy(centroidPos);
          groupCard.isLightingGroup = true;
          groupCard.groupId = newGroup.id;
          groupCard.memberIds = newGroup.memberIds;
          groupCard.unpaired = false;
          groupCard.isCondensed = false; // Group UICards always in full display mode
          groupCard.isProximityExpanded = true;
          groupCard.lastProximityTime = performance.now();
          groupCard.hasBeenMoved = true;
          groupCard.rebuildPanel();
          
          virtualLights.push(groupCard);
          if (xb.scene) xb.scene.add(groupCard);
          else if (this.parent) this.parent.add(groupCard);
          else if (typeof xb.add === 'function') xb.add(groupCard);

          groupManager.saveGroups(smartHome);
          this.rebuildPanel();
          hud.speak(`Created ${grpName} with ${this.labelText}.`);
          hud.log(`Created ${grpName} with ${this.labelText}`, '#FFFFFF');
      }
  }

  handleDeleteGroup() {
      if (!this.isLightingGroup || !this.groupId) return;
      const grpId = this.groupId;
      const grpName = this.labelText || 'Lighting Group';

      const grp = (typeof groupManager !== 'undefined' && groupManager) ? groupManager.getGroup(grpId) : null;
      const affectedMemberIds = grp ? [...grp.memberIds] : (this.memberIds || []);

      if (typeof groupManager !== 'undefined' && groupManager) {
          groupManager.deleteGroup(grpId, smartHome);
      }

      const idx = virtualLights.indexOf(this);
      if (idx !== -1) {
          virtualLights.splice(idx, 1);
      }
      if (this.parent) {
          this.parent.remove(this);
      } else if (xb.scene) {
          xb.scene.remove(this);
      }

      for (const vl of virtualLights) {
          if (vl.realDevice && affectedMemberIds.includes(vl.realDevice.id)) {
              if (vl.rebuildPanel) vl.rebuildPanel();
          }
      }

      hud.speak(`Disbanded ${grpName}. Member devices remain individually controlled.`);
      hud.log(`Disbanded ${grpName}`, '#FFFFFF');
  }

  toggleLock() {
      if (!this.realDevice || !smartHome) return;
      const lockState = (this.realDevice.state || '').toLowerCase();
      const isLocked = (lockState === 'locked' || (lockState === '' && this.isOn));
      const nextAction = isLocked ? 'unlock' : 'lock';
      this._lastCommandTime = Date.now();
      console.log(`[HA-DEBUG:toggleLock:CLICK] deviceId=${this.realDevice.id}, currentRawState='${this.realDevice.state}', this.isOn=${this.isOn}, isLocked=${isLocked} -> executing nextAction='${nextAction}'`);
      hud.speak(`${isLocked ? 'Unlocking' : 'Locking'} ${this.labelText}.`);
      smartHome.controlLock(this.realDevice.id, nextAction).then(success => {
          console.log(`[HA-DEBUG:toggleLock:RESPONSE] success=${success}, nextAction='${nextAction}'`);
          if (success !== false) {
              this.realDevice.state = nextAction === 'lock' ? 'locked' : 'unlocked';
              this.realDevice.isOn = (nextAction === 'lock');
              this.isOn = (nextAction === 'lock');
              this._pendingLockAction = { state: this.realDevice.state, expiresAt: Date.now() + 5000 };
              console.log(`[HA-DEBUG:toggleLock:APPLIED] Local state set: state='${this.realDevice.state}', isOn=${this.isOn}`);
              this.updateVisuals();
              hud.log(`${this.labelText} ${nextAction}ed`, nextAction === 'lock' ? '#00FF88' : '#FF5555');
              const batt = this.realDevice.battery;
              const lowBattNote = (batt !== null && batt !== undefined && Number(batt) <= 20) ? ` Low battery at ${Math.round(batt)} percent.` : '';
              hud.speak(`${this.labelText} is now ${this.realDevice.state}.${lowBattNote}`, { interrupt: false });
          } else {
              console.error(`[HA-DEBUG:toggleLock:FAIL] controlLock returned false for ${this.realDevice.id}`);
              hud.log(`Failed to ${nextAction} ${this.labelText}`, '#FF0000');
              hud.speak(`Warning: failed to ${nextAction} ${this.labelText}. Please check the door.`);
          }
      }).catch(err => {
          console.error("[HA-DEBUG:toggleLock:ERR]", err);
          hud.speak(`Error communicating with ${this.labelText}.`);
      });
  }

  toggleVacuum() {
      if (!this.realDevice || !smartHome) return;
      const isCleaning = (this.realDevice.state === 'cleaning');
      const nextAction = isCleaning ? 'pause' : 'start';
      this._lastCommandTime = Date.now();
      const batt = this.realDevice.battery;
      const battNote = (!isCleaning && batt !== null && batt !== undefined) ? ` Battery is ${Math.round(batt)} percent.` : '';
      hud.speak(isCleaning ? `Pausing ${this.labelText}.` : `Starting ${this.labelText} cleaning.${battNote}`);
      smartHome.controlVacuum(this.realDevice.id, nextAction).then(success => {
          if (success !== false) {
              this.realDevice.state = isCleaning ? 'paused' : 'cleaning';
              this.realDevice.isOn = !isCleaning;
              this.isOn = !isCleaning;
              this.updateVisuals();
              hud.log(`Vacuum ${nextAction === 'start' ? 'started' : 'paused'}`, '#00DDFF');
          } else {
              hud.log(`Failed to ${nextAction} Vacuum`, '#FF0000');
              hud.speak(`Failed to ${nextAction} ${this.labelText}.`);
          }
      }).catch(err => {
          console.error(err);
          hud.speak(`Error communicating with ${this.labelText}.`);
      });
  }

  dockVacuum() {
      if (!this.realDevice || !smartHome) return;
      this._lastCommandTime = Date.now();
      hud.speak(`Sending ${this.labelText} back to dock.`);
      smartHome.controlVacuum(this.realDevice.id, 'return_to_base').then(success => {
          if (success !== false) {
              this.realDevice.state = 'returning';
              this.updateVisuals();
              hud.log("Vacuum returning to dock", '#00DDFF');
          } else {
              hud.speak(`Failed to send ${this.labelText} to dock.`);
          }
      }).catch(err => {
          console.warn("Vacuum dock error:", err);
          hud.speak(`Error sending ${this.labelText} to dock.`);
      });
  }

  spotCleanVacuum() {
      if (!this.realDevice || !smartHome) return;
      this._lastCommandTime = Date.now();
      hud.speak(`Starting spot clean on ${this.labelText}.`);
      smartHome.controlVacuum(this.realDevice.id, 'clean_spot').then(success => {
          if (success !== false) {
              this.realDevice.state = 'cleaning';
              this.updateVisuals();
              hud.log("Vacuum spot cleaning", '#00FF88');
          } else {
              hud.speak(`Failed to start spot clean on ${this.labelText}.`);
          }
      }).catch(err => {
          console.warn("Vacuum spot clean error:", err);
          hud.speak(`Error starting spot clean on ${this.labelText}.`);
      });
  }

  emptyVacuumDock() {
      if (!this.realDevice || !smartHome) return;
      hud.speak(`Emptying ${this.labelText} dustbin at the dock.`);
      smartHome.triggerVacuumDockEmpty(this.realDevice.id).then(() => {
          hud.log("Dock Auto-Empty Triggered", '#00FF88');
      }).catch(err => {
          console.warn("Dock empty error:", err);
          hud.speak(`Failed to empty ${this.labelText} dustbin.`);
      });
  }

  setVacuumFanSpeed(speed) {
      if (!this.realDevice || !smartHome) return;
      hud.speak(`${this.labelText} suction set to ${speed}.`);
      smartHome.setVacuumFanSpeed(this.realDevice.id, speed.toLowerCase()).then(success => {
          if (success !== false) {
              this.realDevice.fanSpeed = speed.toLowerCase();
              this.updateVisuals();
              hud.log(`Vacuum suction set to ${speed}`, '#FFFFFF');
          } else {
              hud.speak(`Failed to set ${this.labelText} suction.`);
          }
      }).catch(err => {
          console.warn("Vacuum fan speed error:", err);
          hud.speak(`Error changing ${this.labelText} suction.`);
      });
  }

  stopOven() {
      if (!this.realDevice || !smartHome) return;
      this._lastCommandTime = Date.now();
      hud.speak(`Stopping ${this.labelText}.`);
      smartHome.stopAppliance(this.realDevice.id).then(() => {
          hud.log("Oven Stop Triggered", '#FF5555');
          this.realDevice.state = 'off';
          if (this.realDevice.attributes) {
              this.realDevice.attributes.operating_state = 'off';
              this.realDevice.attributes.status = 'off';
          }
          this.updateVisuals();
          hud.speak(`${this.labelText} stopped.`, { interrupt: false });
      }).catch(err => {
          console.warn("Oven stop error:", err);
          hud.speak(`Warning: failed to stop ${this.labelText}.`);
      });
  }

  toggleOvenLamp() {
      if (!this.realDevice || !smartHome) return;
      const currentLamp = String(this.realDevice.attributes?.lamp_state || 'off').toLowerCase().trim();
      const isCurrentlyOn = currentLamp && !['off', 'false', '0', 'unavailable', 'unknown'].includes(currentLamp);
      const nextLamp = isCurrentlyOn ? 'off' : 'on';
      hud.speak(`Turning ${this.labelText} lamp ${nextLamp}.`);
      const lampEnt = this.realDevice.attributes?.lamp_entity || null;
      smartHome.toggleOvenLamp(this.realDevice.id, nextLamp, lampEnt).then((res) => {
          if (res === false) {
              this.lampControlFailed = true;
              if (this.realDevice.attributes) {
                  this.realDevice.attributes.lamp_controllable = false;
              }
              this.updateVisuals();
              hud.log('Oven lamp is read-only', '#FFAA00');
              hud.speak(`${this.labelText} lamp is read-only and cannot be toggled remotely.`);
              return;
          }
          if (this.realDevice.attributes) this.realDevice.attributes.lamp_state = nextLamp;
          this.updateVisuals();
          hud.log(`Oven Lamp ${nextLamp.toUpperCase()}`, '#FFFFFF');
      }).catch(err => {
          console.warn("Oven lamp error:", err);
          this.lampControlFailed = true;
          if (this.realDevice.attributes) {
              this.realDevice.attributes.lamp_controllable = false;
          }
          this.updateVisuals();
          hud.log('Oven lamp is read-only', '#FFAA00');
          hud.speak(`${this.labelText} lamp is read-only and cannot be toggled remotely.`);
      });
  }

  resetLitterRobot() {
      if (!this.realDevice || !smartHome) return;
      hud.speak(`Resetting ${this.labelText}.`);
      hud.log("Resetting Litter-Robot...", '#FFFFFF');
      const resetBtnEntity = this.realDevice.attributes?.reset_button_entity || null;
      smartHome.resetLitterRobot(this.realDevice.id, resetBtnEntity).then(success => {
          if (success !== false) {
              hud.speak(`${this.labelText} reset complete.`, { interrupt: false });
              hud.log("Litter-Robot Reset Successful", '#00FF88');
              this.updateVisuals();
          } else {
              hud.speak(`Failed to reset ${this.labelText}.`);
              hud.log("Litter-Robot Reset Failed", '#FF5555');
          }
      }).catch(err => {
          console.warn("Litter-Robot reset error:", err);
          hud.speak(`Error resetting ${this.labelText}.`);
          hud.log("Reset Error", '#FF5555');
      });
  }

  hasPinRequirement() {
      const attrs = this.realDevice?.attributes || {};
      return !!(attrs.code_format || attrs.code_arm_required || this.realDevice?.code_format);
  }

  openKeypadForGarage(onPinEntered) {
      if (keypad) {
          if (!keypad.panel && (xb.scene || xb.add)) {
              const kpParent = xb.scene || { add: (obj) => xb.add(obj) };
              keypad.init(kpParent);
          }
          if (keypad.panel) {
              const cardWorldPos = new THREE.Vector3();
              this.getWorldPosition(cardWorldPos);
              const offset = new THREE.Vector3(0.42, 0, 0.05).applyQuaternion(this.quaternion);
              keypad.panel.position.copy(cardWorldPos).add(offset);
              keypad.panel.quaternion.copy(this.quaternion);
          }
          hud.speak(`Security PIN required for ${this.labelText}. Virtual keypad opened to the right of the card. Enter digits and select OK.`);
          keypad.open({
              title: 'ENTER GARAGE PIN',
              masked: true,
              maxLength: 8,
              silentOpen: true
          }, (enteredPin) => {
              onPinEntered(enteredPin);
          }, () => {
              hud.speak(`PIN entry cancelled for ${this.labelText}.`);
              hud.log("Garage Door: Action Cancelled", 'rgba(255, 255, 255, 0.7)');
          });
      } else {
          onPinEntered(null);
      }
  }

  toggleGarageDoor() {
      if (!this.realDevice || !smartHome) return;
      const rawState = (this.realDevice.state || '').toLowerCase();
      const isOpen = (rawState === 'open' || rawState === 'opening');
      if (isOpen) {
          this.closeGarageDoor();
      } else {
          this.openGarageDoor();
      }
  }

  openGarageDoor(pin = null) {
      if (!this.realDevice || !smartHome) return;
      if (pin === null && this.hasPinRequirement()) {
          this.openKeypadForGarage((enteredPin) => {
              this.openGarageDoor(enteredPin);
          });
          return;
      }

      this._lastCommandTime = Date.now();
      hud.speak(`Opening ${this.labelText}.`);
      hud.log(`Opening ${this.labelText}...`, '#00DDFF');

      smartHome.openCover(this.realDevice.id, pin).then(success => {
          if (success !== false) {
              this.realDevice.state = 'opening';
              this.realDevice.isOn = true;
              this.isOn = true;
              this.updateVisuals();
              hud.log(`${this.labelText} Opening`, '#00FF88');
          } else {
              hud.speak(`Warning: failed to open ${this.labelText}.`);
              hud.log(`Failed to open ${this.labelText}`, '#FF0000');
          }
      }).catch(err => {
          console.error("Open garage door error:", err);
          hud.speak(`Error opening ${this.labelText}.`);
          hud.log(`Error opening ${this.labelText}`, '#FF0000');
      });
  }

  closeGarageDoor(pin = null) {
      if (!this.realDevice || !smartHome) return;
      const attrs = this.realDevice.attributes || {};
      const requirePinOnClose = attrs.code_format && attrs.code_arm_required;
      if (pin === null && requirePinOnClose) {
          this.openKeypadForGarage((enteredPin) => {
              this.closeGarageDoor(enteredPin);
          });
          return;
      }

      this._lastCommandTime = Date.now();
      const obsWarning = this.realDevice.obstruction ? ' Warning: obstruction currently detected.' : '';
      hud.speak(`Closing ${this.labelText}.${obsWarning}`);
      hud.log(`Closing ${this.labelText}...`, '#00DDFF');

      smartHome.closeCover(this.realDevice.id, pin).then(success => {
          if (success !== false) {
              this.realDevice.state = 'closing';
              this.realDevice.isOn = false;
              this.isOn = false;
              this.updateVisuals();
              hud.log(`${this.labelText} Closing`, '#00DDFF');
          } else {
              hud.speak(`Warning: failed to close ${this.labelText}.`);
              hud.log(`Failed to close ${this.labelText}`, '#FF0000');
          }
      }).catch(err => {
          console.error("Close garage door error:", err);
          hud.speak(`Error closing ${this.labelText}.`);
          hud.log(`Error closing ${this.labelText}`, '#FF0000');
      });
  }

  stopGarageDoor() {
      if (!this.realDevice || !smartHome) return;
      this._lastCommandTime = Date.now();
      hud.speak(`Stopping ${this.labelText}.`);
      smartHome.stopCover(this.realDevice.id).then(success => {
          if (success !== false) {
              this.realDevice.state = 'stopped';
              this.updateVisuals();
              hud.log(`${this.labelText} Stopped`, '#FFCC00');
              hud.speak(`${this.labelText} stopped.`, { interrupt: false });
          } else {
              hud.speak(`Warning: failed to stop ${this.labelText}.`);
              hud.log(`Failed to stop ${this.labelText}`, '#FF0000');
          }
      }).catch(err => {
          console.error("Stop garage door error:", err);
          hud.speak(`Error stopping ${this.labelText}.`);
          hud.log(`Error stopping ${this.labelText}`, '#FF0000');
      });
  }

  setThermostatTemp(temp, commitToHa = true) {
      const attrs = this.realDevice?.attributes || {};
      const tempUnit = attrs.temperature_unit || attrs.unit_of_measurement || (attrs.min_temp > 40 ? '°F' : '°C');
      const isFahrenheit = tempUnit.includes('F');
      const minT = attrs.min_temp ?? this.realDevice?.min_temp ?? (isFahrenheit ? 45 : 7);
      const maxT = attrs.max_temp ?? this.realDevice?.max_temp ?? (isFahrenheit ? 95 : 35);
      const step = attrs.target_temp_step ?? (isFahrenheit ? 1.0 : 0.5);
      const clamped = Math.max(minT, Math.min(maxT, Math.round(temp / step) * step));
      
      if (!this.realDevice) this.realDevice = {};
      if (!this.realDevice.attributes) this.realDevice.attributes = {};
      this.realDevice.attributes.temperature = clamped;
      this.realDevice.temperature = clamped;

      if (commitToHa && this.realDevice.id && smartHome) {
          if (this._tempDebounce) clearTimeout(this._tempDebounce);
          this._tempDebounce = setTimeout(() => {
              console.log(`[Thermostat] Setting temperature for ${this.realDevice.id} -> ${clamped} ${tempUnit}`);
              smartHome.setThermostatTemperature(this.realDevice.id, clamped).then(success => {
                  if (success !== false) {
                      hud.log(`Thermostat set to ${clamped.toFixed(isFahrenheit ? 0 : 1)} ${tempUnit}`, '#FFFFFF');
                      const curTemp = this.realDevice.attributes?.current_temperature ?? this.realDevice.current_temperature;
                      const curNote = (curTemp !== null && curTemp !== undefined && !isNaN(Number(curTemp)))
                          ? ` Current temperature is ${formatSpokenTemperature(curTemp, tempUnit)}.`
                          : '';
                      hud.speak(`${this.labelText} target set to ${formatSpokenTemperature(clamped, tempUnit)}.${curNote}`);
                  } else {
                      hud.speak(`Failed to update ${this.labelText} temperature.`);
                  }
              }).catch(err => {
                  console.warn("[Thermostat] Set temperature error:", err);
                  hud.speak(`Error setting ${this.labelText} temperature.`);
              });
          }, 350);
      }
  }

  setThermostatDualTemp({ low, high }, commitToHa = true) {
      const attrs = this.realDevice?.attributes || {};
      const tempUnit = attrs.temperature_unit || attrs.unit_of_measurement || (attrs.min_temp > 40 ? '°F' : '°C');
      const isFahrenheit = tempUnit.includes('F');
      const minT = attrs.min_temp ?? this.realDevice?.min_temp ?? (isFahrenheit ? 45 : 7);
      const maxT = attrs.max_temp ?? this.realDevice?.max_temp ?? (isFahrenheit ? 95 : 35);
      const step = attrs.target_temp_step ?? (isFahrenheit ? 1.0 : 0.5);

      if (!this.realDevice) this.realDevice = {};
      if (!this.realDevice.attributes) this.realDevice.attributes = {};

      if (low !== undefined) {
          const clampedLow = Math.max(minT, Math.min(maxT, Math.round(low / step) * step));
          this.realDevice.attributes.target_temp_low = clampedLow;
          this.realDevice.target_temp_low = clampedLow;
      }
      if (high !== undefined) {
          const clampedHigh = Math.max(minT, Math.min(maxT, Math.round(high / step) * step));
          this.realDevice.attributes.target_temp_high = clampedHigh;
          this.realDevice.target_temp_high = clampedHigh;
      }

      if (commitToHa && this.realDevice.id && smartHome) {
          if (this._tempDebounce) clearTimeout(this._tempDebounce);
          this._tempDebounce = setTimeout(() => {
              const curLow = this.realDevice.attributes.target_temp_low;
              const curHigh = this.realDevice.attributes.target_temp_high;
              console.log(`[Thermostat] Setting dual temperature for ${this.realDevice.id} -> Heat ${curLow} ${tempUnit}, Cool ${curHigh} ${tempUnit}`);
              smartHome.setThermostatTemperature(this.realDevice.id, {
                  target_temp_low: curLow,
                  target_temp_high: curHigh
              }).then(success => {
                  if (success !== false) {
                      hud.log(`🔥 ${curLow.toFixed(isFahrenheit ? 0 : 1)} ${tempUnit} | ❄️ ${curHigh.toFixed(isFahrenheit ? 0 : 1)} ${tempUnit}`, '#FFFFFF');
                      hud.speak(`${this.labelText} heat target set to ${formatSpokenTemperature(curLow, tempUnit)}, cool target set to ${formatSpokenTemperature(curHigh, tempUnit)}.`);
                  } else {
                      hud.speak(`Failed to update ${this.labelText} temperature range.`);
                  }
              }).catch(err => {
                  console.warn("[Thermostat] Set dual temperature error:", err);
                  hud.speak(`Error setting ${this.labelText} temperature range.`);
              });
          }, 350);
      }
  }

  adjustThermostatTemp(delta) {
      const attrs = this.realDevice?.attributes || {};
      const currentSetpoint = attrs.temperature ?? 
                              attrs.target_temperature ?? 
                              attrs.setpoint ?? 
                              this.realDevice?.temperature ?? 
                              this.realDevice?.setpoint ?? 
                              this.realDevice?.current_temperature ?? 
                              20.0;
      const step = attrs.target_temp_step ?? 0.5;
      const nextTemp = Math.round((currentSetpoint + delta) / step) * step;
      this.setThermostatTemp(nextTemp, true);
      this.updateVisuals();
  }

  setThermostatMode(nextMode) {
      if (!nextMode) return;
      console.log(`[Thermostat] Setting mode for ${this.realDevice?.id} -> ${nextMode}`);
      if (!this.realDevice) this.realDevice = {};
      this.realDevice.state = nextMode;
      if (!this.realDevice.attributes) this.realDevice.attributes = {};
      this.realDevice.attributes.hvac_mode = nextMode;
      this.isOn = (nextMode !== 'off');

      const spokenMode = describeHvacMode(nextMode);
      if (this.realDevice.id && smartHome) {
          smartHome.setThermostatMode(this.realDevice.id, nextMode).then(success => {
              if (success !== false) {
                  hud.log(`Mode: ${formatHvacMode(nextMode)}`, '#FFFFFF');
                  hud.speak(`${this.labelText} mode set to ${spokenMode}.`);
              } else {
                  hud.speak(`Failed to set ${this.labelText} mode to ${spokenMode}.`);
              }
          }).catch(err => {
              console.warn("[Thermostat] Set mode error:", err);
              hud.speak(`Error changing ${this.labelText} mode.`);
          });
      }
      this.updateVisuals();
  }

  cycleThermostatMode() {
      const modes = this.realDevice?.attributes?.hvac_modes || ['off', 'heat', 'cool', 'heat_cool'];
      const currentMode = (this.realDevice?.state || 'heat').toLowerCase();
      const currentIndex = modes.indexOf(currentMode);
      const nextIndex = (currentIndex + 1) % modes.length;
      const nextMode = modes[nextIndex];
      this.setThermostatMode(nextMode);
  }

  setBrightness(val) {
      const prevBrightness = this.brightness;
      this.brightness = Math.max(1, Math.min(100, Math.round(val)));
      if (this.isLightingGroup) {
          if (typeof groupManager !== 'undefined' && groupManager) {
              groupManager.setGroupBrightness(this.groupId, this.brightness, smartHome);
          }
          // Propagate immediately to member VirtualLight3Ds in the 3D scene
          const grp = (typeof groupManager !== 'undefined' && groupManager) ? groupManager.getGroup(this.groupId) : null;
          const memberIds = grp ? grp.memberIds : (this.memberIds || []);
          for (const vl of virtualLights) {
              if (vl.realDevice && memberIds.includes(vl.realDevice.id)) {
                  vl.brightness = this.brightness;
                  if (vl.realDevice.attributes) {
                      vl.realDevice.attributes.brightness = Math.round((this.brightness / 100) * 255);
                  }
                  if (this.brightness > 0) {
                      vl.isOn = true;
                      vl.realDevice.isOn = true;
                      vl.realDevice.state = 'on';
                  }
                  vl.updateVisuals();
              }
          }
          hud.speak(`${this.labelText} brightness set to ${this.brightness} percent.`);
          return;
      }
      if (this.realDevice && smartHome) {
          smartHome.setBrightness(this.realDevice.id, this.brightness).then((success) => {
              if (success !== false && this.realDevice) {
                  this.realDevice.brightness = this.brightness;
                  hud.speak(`${this.labelText} brightness set to ${this.brightness} percent.`);
              } else if (success === false) {
                  this.brightness = prevBrightness;
                  hud.log(`Failed to set brightness for ${this.labelText}`, '#FFFFFF');
                  hud.speak(`Failed to set brightness for ${this.labelText}.`);
              }
          }).catch(() => {
              this.brightness = prevBrightness;
              hud.speak(`Error setting brightness for ${this.labelText}.`);
          });
      }
  }

  setColor(r, g, b) {
      if (this.isLightingGroup) {
          const toHex = (n) => Math.round(n).toString(16).padStart(2, '0');
          this.stateColor = `#${toHex(r)}${toHex(g)}${toHex(b)}`;
          this.currentHue = hexToHue(this.stateColor);
          if (typeof groupManager !== 'undefined' && groupManager) {
              groupManager.setGroupColor(this.groupId, r, g, b, smartHome);
          }
          // Propagate immediately to member VirtualLight3Ds in the 3D scene
          const grp = (typeof groupManager !== 'undefined' && groupManager) ? groupManager.getGroup(this.groupId) : null;
          const memberIds = grp ? grp.memberIds : (this.memberIds || []);
          for (const vl of virtualLights) {
              if (vl.realDevice && memberIds.includes(vl.realDevice.id)) {
                  vl.stateColor = this.stateColor;
                  vl.currentHue = this.currentHue;
                  if (vl.realDevice.attributes) {
                      vl.realDevice.attributes.rgb_color = [r, g, b];
                      delete vl.realDevice.attributes.color_temp_kelvin;
                  }
                  vl.updateVisuals();
              }
          }
          hud.speak(`${this.labelText} color set to ${describeHueName(this.currentHue)}.`);
          return;
      }
      if (this.realDevice && smartHome) {
          const prevColor = this.stateColor;
          const prevHue = this.currentHue;
          const toHex = (n) => {
              const hex = n.toString(16);
              return hex.length === 1 ? '0' + hex : hex;
          };
          this.stateColor = `#${toHex(r)}${toHex(g)}${toHex(b)}`;
          this.currentHue = hexToHue(this.stateColor);
          if (this.realDevice.attributes) {
              this.realDevice.attributes.rgb_color = [r, g, b];
              delete this.realDevice.attributes.color_temp_kelvin;
          }
          this.realDevice.color_temp_kelvin = undefined;

          // Note: Do NOT call this.rebuildPanel() here!
          // Rebuilding the card while the slider interaction ends cancels capture and resets value to 0 (red).
          const colorName = describeHueName(this.currentHue);
          smartHome.setColor(this.realDevice.id, r, g, b).then((success) => {
              if (success === false) {
                  this.stateColor = prevColor;
                  this.currentHue = prevHue;
                  this.rebuildPanel();
                  hud.log(`Failed to set color for ${this.labelText}`, '#FFFFFF');
                  hud.speak(`Failed to set color for ${this.labelText}.`);
              } else {
                  hud.speak(`${this.labelText} color set to ${colorName}.`);
              }
          }).catch(() => {
              this.stateColor = prevColor;
              this.currentHue = prevHue;
              this.rebuildPanel();
              hud.speak(`Error setting color for ${this.labelText}.`);
          });
      }
  }

  setColorTemp(kelvin, hexColor) {
      this.colorTemp = Math.round(kelvin);
      this.stateColor = hexColor || kelvinToHex(this.colorTemp);
      this.currentHue = hexToHue(this.stateColor);
      const warmthName = describeColorTempName(this.colorTemp);
      if (this.isLightingGroup) {
          this.rebuildPanel();
          if (typeof groupManager !== 'undefined' && groupManager) {
              groupManager.setGroupColorTemp(this.groupId, this.colorTemp, this.stateColor, smartHome);
          }
          // Propagate immediately to member VirtualLight3Ds in the 3D scene
          const grp = (typeof groupManager !== 'undefined' && groupManager) ? groupManager.getGroup(this.groupId) : null;
          const memberIds = grp ? grp.memberIds : (this.memberIds || []);
          for (const vl of virtualLights) {
              if (vl.realDevice && memberIds.includes(vl.realDevice.id)) {
                  vl.colorTemp = this.colorTemp;
                  vl.stateColor = this.stateColor;
                  vl.currentHue = this.currentHue;
                  if (vl.realDevice.attributes) {
                      vl.realDevice.attributes.color_temp_kelvin = this.colorTemp;
                      delete vl.realDevice.attributes.rgb_color;
                  }
                  vl.updateVisuals();
              }
          }
          hud.speak(`${this.labelText} set to ${warmthName}, ${this.colorTemp} Kelvin.`);
          return;
      }
      if (this.realDevice && this.realDevice.attributes) {
          this.realDevice.attributes.color_temp_kelvin = this.colorTemp;
          delete this.realDevice.attributes.rgb_color;
          delete this.realDevice.attributes.hs_color;
      }
      this.rebuildPanel();
      if (this.realDevice && smartHome) {
          hud.log(`Warmth set to ${this.colorTemp}K`, this.stateColor);
          hud.speak(`${this.labelText} set to ${warmthName}, ${this.colorTemp} Kelvin.`);
          smartHome.setColorTemp(this.realDevice.id, this.colorTemp).then((success) => {
              if (success !== false && this.realDevice) {
                  this.realDevice.color_temp_kelvin = this.colorTemp;
              } else if (success === false) {
                  hud.speak(`Failed to set color temperature for ${this.labelText}.`);
              }
          });
      }
  }

  toggleCameraStream() {
      if (this.isViewingCamera && !this.cameraStreamError) {
          this.stopCameraStream();
      } else {
          this.startCameraStream();
      }
  }

  updateCameraStream() {
      if (!this.isViewingCamera || !this._cameraVideo || !this._cameraCanvas || !this._cameraCtx) return;
      if (this._cameraVideo.readyState >= 2 && this._cameraVideo.videoWidth > 0) {
          if (!this._firstCameraFrameLogged) {
              this._firstCameraFrameLogged = true;
              console.log(`[VirtualLight3D:Camera] First frame drawn to texture: ${this._cameraVideo.videoWidth}x${this._cameraVideo.videoHeight}`);
          }
          this._cameraCtx.drawImage(this._cameraVideo, 0, 0, this._cameraCanvas.width, this._cameraCanvas.height);
          if (this._cameraTexture) {
              this._cameraTexture.needsUpdate = true;
          }
      }
  }

  async startCameraStream() {
      if (!this.realDevice || !smartHome) return;
      this.isViewingCamera = true;
      this.isWebRtcConnected = false;
      this.cameraStreamError = null;
      this._firstCameraFrameLogged = false;

      hud.speak(`Connecting live video feed for ${this.labelText}.`);
      hud.log(`Connecting WebRTC for ${this.labelText}...`, '#00DDFF');

      if (!this._cameraCanvas) {
          this._cameraCanvas = document.createElement('canvas');
          this._cameraCanvas.width = 640;
          this._cameraCanvas.height = 360;
          this._cameraCtx = this._cameraCanvas.getContext('2d');
      }
      this._cameraCtx.fillStyle = '#111111';
      this._cameraCtx.fillRect(0, 0, 640, 360);
      this._cameraCtx.fillStyle = '#FFFFFF';
      this._cameraCtx.font = 'bold 22px sans-serif';
      this._cameraCtx.textAlign = 'center';
      this._cameraCtx.textBaseline = 'middle';
      this._cameraCtx.fillText('Connecting to WebRTC stream...', 320, 180);

      if (!this._cameraTexture) {
          this._cameraTexture = new THREE.CanvasTexture(this._cameraCanvas);
          this._cameraTexture.colorSpace = THREE.SRGBColorSpace;
          this._cameraTexture.minFilter = THREE.LinearFilter;
          this._cameraTexture.magFilter = THREE.LinearFilter;
      } else {
          this._cameraTexture.needsUpdate = true;
      }

      this.rebuildPanel();

      if (!this._cameraVideo) {
          this._cameraVideo = document.createElement('video');
          this._cameraVideo.autoplay = true;
          this._cameraVideo.playsInline = true;
          this._cameraVideo.muted = true;
          // Keep in viewport with non-zero opacity behind canvas so browser compositor actively decodes frames
          this._cameraVideo.style.position = 'fixed';
          this._cameraVideo.style.bottom = '0px';
          this._cameraVideo.style.right = '0px';
          this._cameraVideo.style.width = '320px';
          this._cameraVideo.style.height = '180px';
          this._cameraVideo.style.opacity = '0.01';
          this._cameraVideo.style.pointerEvents = 'none';
          this._cameraVideo.style.zIndex = '-999';
          document.body.appendChild(this._cameraVideo);

          this._cameraVideo.onloadedmetadata = () => {
              console.log(`[VirtualLight3D:Camera] Video metadata ready: ${this._cameraVideo.videoWidth}x${this._cameraVideo.videoHeight}`);
          };
          this._cameraVideo.onplaying = () => {
              console.log(`[VirtualLight3D:Camera] Video stream playing`);
          };
      }

      const entityId = this.realDevice.id;

      try {
          await smartHome.startCameraWebRtc(entityId, (stream) => {
              if (!this.isViewingCamera) return;
              console.log(`[VirtualLight3D:Camera] WebRTC live stream active for ${entityId}`);
              const isFirstActivation = !this.isWebRtcConnected;
              this.isWebRtcConnected = true;
              this.cameraStreamError = null;
              if (isFirstActivation) {
                  hud.log(`🟢 WebRTC live: ${this.labelText}`, '#00FF88');
                  hud.speak(`${this.labelText} live feed connected.`, { interrupt: false });
              }

              if (this._cameraVideo.srcObject !== stream) {
                  this._cameraVideo.srcObject = stream;
              }

              if (this._cameraVideo.paused) {
                  this._cameraVideo.play().catch(e => {
                      if (e.name !== 'AbortError') {
                          console.warn('[VirtualLight3D:Camera] Play error:', e);
                      }
                  });
              }

              // Pipeline 1: Native hardware video decoder callback
              if ('requestVideoFrameCallback' in this._cameraVideo) {
                  const onVideoFrame = () => {
                      if (!this.isViewingCamera || !this._cameraVideo) return;
                      this.updateCameraStream();
                      this._cameraVideo.requestVideoFrameCallback(onVideoFrame);
                  };
                  this._cameraVideo.requestVideoFrameCallback(onVideoFrame);
              }

              // Pipeline 2: High-frequency timer fallback (independent of window.requestAnimationFrame)
              if (!this._cameraInterval) {
                  this._cameraInterval = setInterval(() => {
                      if (!this.isViewingCamera) {
                          clearInterval(this._cameraInterval);
                          this._cameraInterval = null;
                          return;
                      }
                      this.updateCameraStream();
                  }, 33);
              }

              if (isFirstActivation) {
                  this.rebuildPanel();
              }
          }, (err) => {
              if (!this.isViewingCamera) return;
              console.warn(`[VirtualLight3D:Camera] WebRTC failed for ${entityId}:`, err);
              this.isWebRtcConnected = false;
              this.cameraStreamError = err?.message || 'WebRTC Stream Unavailable';
              if (this._cameraCtx) {
                  this._cameraCtx.fillStyle = '#220000';
                  this._cameraCtx.fillRect(0, 0, this._cameraCanvas.width, this._cameraCanvas.height);
                  this._cameraCtx.fillStyle = '#FFFFFF';
                  this._cameraCtx.font = 'bold 20px sans-serif';
                  this._cameraCtx.textAlign = 'center';
                  this._cameraCtx.textBaseline = 'middle';
                  this._cameraCtx.fillText('⚠️ WebRTC Stream Unavailable', this._cameraCanvas.width / 2, this._cameraCanvas.height / 2);
                  if (this._cameraTexture) this._cameraTexture.needsUpdate = true;
              }
              this.rebuildPanel();
              hud.speak(`${this.labelText} live video stream is currently unavailable.`);
          });
      } catch (err) {
          console.error(`[VirtualLight3D:Camera] Error starting WebRTC for ${entityId}:`, err);
          this.isWebRtcConnected = false;
          this.cameraStreamError = err?.message || 'WebRTC Stream Unavailable';
          if (this._cameraCtx) {
              this._cameraCtx.fillStyle = '#220000';
              this._cameraCtx.fillRect(0, 0, this._cameraCanvas.width, this._cameraCanvas.height);
              this._cameraCtx.fillStyle = '#FFFFFF';
              this._cameraCtx.font = 'bold 20px sans-serif';
              this._cameraCtx.textAlign = 'center';
              this._cameraCtx.textBaseline = 'middle';
              this._cameraCtx.fillText('⚠️ WebRTC Stream Unavailable', this._cameraCanvas.width / 2, this._cameraCanvas.height / 2);
              if (this._cameraTexture) this._cameraTexture.needsUpdate = true;
          }
          this.rebuildPanel();
          hud.speak(`${this.labelText} live video stream is currently unavailable.`);
      }
  }

  stopCameraStream(options = {}) {
      this.isViewingCamera = false;
      this.isWebRtcConnected = false;
      this.cameraStreamError = null;
      this._firstCameraFrameLogged = false;

      if (this._cameraInterval) {
          clearInterval(this._cameraInterval);
          this._cameraInterval = null;
      }
      if (this.realDevice?.id && smartHome?.stopCameraWebRtc) {
          smartHome.stopCameraWebRtc(this.realDevice.id);
      }
      if (this._cameraVideo) {
          this._cameraVideo.pause();
          this._cameraVideo.srcObject = null;
          try {
              if (this._cameraVideo.parentNode) {
                  this._cameraVideo.parentNode.removeChild(this._cameraVideo);
              }
          } catch (_) {}
          this._cameraVideo = null;
      }

      hud.speak(`Stopped ${this.labelText} camera stream.`);
      hud.log(`Camera feed stopped`, '#FFFFFF');

      // When done watching a summoned camera/doorbell stream, fade out and return to anchor (or distant icon if > 3m away)
      if (this.isSummonedToFoV && !options.skipReturn && typeof occlusionManager !== 'undefined' && occlusionManager) {
          console.log(`[GazeDiag:StreamStop] Stopped stream for summoned '${this.labelText}' -> fading out & returning to anchor`);
          occlusionManager.returnSummonedCard(this);
          return;
      }

      this.rebuildPanel();
  }
  
  enforceDepth(bypassDepth = true) {
      applyDepthBypassToUIRoot(this, bypassDepth);
      if (this.panel && this.panel !== this) {
          applyDepthBypassToUIRoot(this.panel, bypassDepth);
      }
  }
  
  checkClick() { return false; }
}

const VirtualDevice3D = VirtualLight3D;


// --- Main App Logic ---

let isAppInitialized = false;

async function initApp(preloadedConfig = null) {
    if (isAppInitialized) {
        console.warn("initApp called multiple times. Ignoring.");
        return;
    }
    isAppInitialized = true;

    console.log("Initializing XRHome...");
    
    // Fetch Backend Config if not already preloaded
    let apiConfig = preloadedConfig;
    if (!apiConfig) {
        try {
            const configRes = await fetch('https://us-central1-xrhome-009ef8.cloudfunctions.net/getConfig');
            apiConfig = await configRes.json();
        } catch (e) {
            apiConfig = { projectId: 'xrhome-009ef8' };
        }
    }
    if (!apiConfig.projectId) apiConfig.projectId = 'xrhome-009ef8';

    if (apiConfig.geminiKey && !auth.config.geminiKey) {
        auth.config.geminiKey = apiConfig.geminiKey;
        auth.saveConfig(auth.config);
    }
    
    if (apiConfig.firebaseApiKey) {
        const firebaseConfig = {
            apiKey: apiConfig.firebaseApiKey,
            authDomain: `${apiConfig.projectId}.firebaseapp.com`,
            projectId: apiConfig.projectId,
        };
        smartHome = new FirebaseHAIntegration(apiConfig.projectId);

        // Scope smartHome to active user and custom HA/Nabu Casa credentials
        const currentUserId = auth.getUserId();
        const activeHaUrl = auth.config.haUrl || apiConfig.haUrl;
        const activeHaToken = auth.config.haToken || apiConfig.haToken;

        if (currentUserId) {
            smartHome.setUserCredentials(currentUserId, activeHaUrl, activeHaToken);
        }
        await smartHome.listen(activeHaUrl, activeHaToken);
        console.log(`Home Assistant Connected for user ${currentUserId || 'default'}! Successfully retrieved ${smartHome.devices.size} devices.`);
        
        // Listen for device changes
        smartHome.onDevicesChanged = (devices) => {
            console.log("Devices updated via HA:", devices);
            refreshRealDevices();
        };

        // Real-time Push State & Telemetry Updates via WebSocket
        smartHome.onEntityStateChanged = (entityId, newState, dev) => {
            virtualLights.forEach(vl => {
                if (!vl.realDevice) return;
                const isDirectMatch = (vl.realDevice.id === entityId || vl.linkedNodeId === entityId);
                const isRelatedMatch = (dev && vl.realDevice.id === dev.id) ||
                                       (vl.realDevice.attributes?.lamp_entity === entityId) ||
                                       (vl.realDevice.related && vl.realDevice.related.some(r => r.entity_id === entityId));

                if (isDirectMatch || isRelatedMatch) {
                    const isApplianceCard = (vl.realDevice.id.startsWith('appliance.') || vl.realDevice.domain === 'oven' || vl.realDevice.domain === 'dishwasher' || vl.realDevice.domain === 'litter_robot' || vl.realDevice.domain === 'climate');
                    const isLock = (vl.realDevice.domain === 'lock' || vl.category === 'lock' || vl.realDevice.id.startsWith('lock.'));
                    const isClimate = (vl.realDevice.domain === 'climate' || vl.category === 'climate' || vl.realDevice.id.startsWith('climate.'));
                    const isCover = (vl.realDevice.domain === 'cover' || vl.category === 'garage_door' || vl.realDevice.id.startsWith('cover.'));
                    const isOven = (vl.realDevice.domain === 'oven' || vl.category === 'oven' || vl.realDevice.id.includes('oven'));
                    const isDishwasher = (vl.realDevice.domain === 'dishwasher' || vl.category === 'dishwasher' || vl.realDevice.id.includes('dishwasher'));
                    const isLitterRobot = (vl.realDevice.domain === 'litter_robot' || vl.category === 'litter_robot' || vl.realDevice.id.includes('litter_robot'));

                    // Snapshot critical previous states for proactive safety/completion audio alerts
                    const prevPrimaryState = String(vl.realDevice.state || '').toLowerCase();
                    const prevObstruction = !!vl.realDevice.obstruction;
                    const prevDoorOpen = !!vl.realDevice.attributes?.door_open;
                    const prevCleanComplete = !!vl.realDevice.attributes?.clean_complete;
                    const prevRinseRefill = !!vl.realDevice.attributes?.rinse_refill_needed;
                    const prevWasteDrawer = vl.realDevice.attributes?.waste_drawer ?? null;

                    if (isLock) {
                        console.log(`[HA-DEBUG:onEntityStateChanged:LOCK] entityId=${entityId}, isDirectMatch=${isDirectMatch}, isRelatedMatch=${isRelatedMatch}, incomingState='${newState?.state}', currentVlState='${vl.realDevice?.state}', currentVlIsOn=${vl.isOn}`);
                    }

                    if (isDirectMatch) {
                        // Direct match with primary device
                        if (dev && (dev.id === vl.realDevice.id || dev.id === vl.linkedNodeId)) {
                            vl.realDevice = dev;
                            if (!isLock) {
                                vl.isOn = dev.isOn;
                            }
                            if (dev.brightness !== undefined) vl.brightness = dev.brightness;
                        } else if (dev && dev.id !== vl.realDevice.id) {
                            console.warn(`[HA-DEBUG:PREVENT-OVERWRITE] Blocked attempt to overwrite ${vl.realDevice.id} with mismatched device ${dev.id}`);
                        }
                        if (newState) {
                            if (isLock) {
                                const s = (newState.state || '').toLowerCase();
                                console.log(`[HA-DEBUG:onEntityStateChanged:LOCK-DIRECT] Lock ${vl.realDevice.id} received state='${newState.state}' -> parsed='${s}'`);
                                const isGraceActive = vl._pendingLockAction && (Date.now() < vl._pendingLockAction.expiresAt);
                                if (isGraceActive && s !== vl._pendingLockAction.state) {
                                    console.warn(`[HA-DEBUG:onEntityStateChanged:LOCK-IGNORED] Ignored state '${newState.state}' for ${vl.realDevice.id} during command grace window for '${vl._pendingLockAction.state}'`);
                                } else if (['locked', 'unlocked', 'jammed'].includes(s)) {
                                    vl.realDevice.state = s;
                                    vl.realDevice.isOn = (s === 'locked');
                                    vl.isOn = (s === 'locked');
                                    if (vl._pendingLockAction && s === vl._pendingLockAction.state) {
                                        vl._pendingLockAction = null;
                                    }
                                    console.log(`[HA-DEBUG:onEntityStateChanged:LOCK-DIRECT-APPLIED] Set vl.realDevice.state='${vl.realDevice.state}', vl.isOn=${vl.isOn}`);
                                } else {
                                    console.warn(`[HA-DEBUG:onEntityStateChanged:LOCK-DIRECT-IGNORED] Ignored non-terminal state '${newState.state}' for ${vl.realDevice.id}`);
                                }
                            } else if (isClimate) {
                                vl.realDevice.state = newState.state;
                                vl.realDevice.isOn = (newState.state !== 'off');
                                vl.isOn = (newState.state !== 'off');
                                if (newState.attributes?.temperature !== undefined && newState.attributes?.temperature !== null) {
                                    vl.realDevice.attributes.temperature = newState.attributes.temperature;
                                    vl.realDevice.temperature = newState.attributes.temperature;
                                }
                                if (newState.attributes?.target_temperature !== undefined && newState.attributes?.target_temperature !== null) {
                                    vl.realDevice.attributes.target_temperature = newState.attributes.target_temperature;
                                    vl.realDevice.attributes.temperature = newState.attributes.target_temperature;
                                    vl.realDevice.temperature = newState.attributes.target_temperature;
                                }
                                if (newState.attributes?.setpoint !== undefined && newState.attributes?.setpoint !== null) {
                                    vl.realDevice.attributes.setpoint = newState.attributes.setpoint;
                                }
                                if (newState.attributes?.target_temp_low !== undefined) {
                                    vl.realDevice.attributes.target_temp_low = newState.attributes.target_temp_low;
                                    vl.realDevice.target_temp_low = newState.attributes.target_temp_low;
                                }
                                if (newState.attributes?.target_temp_high !== undefined) {
                                    vl.realDevice.attributes.target_temp_high = newState.attributes.target_temp_high;
                                    vl.realDevice.target_temp_high = newState.attributes.target_temp_high;
                                }
                                if (newState.attributes?.current_temperature !== undefined) {
                                    vl.realDevice.attributes.current_temperature = newState.attributes.current_temperature;
                                    vl.realDevice.current_temperature = newState.attributes.current_temperature;
                                }
                            } else {
                                vl.realDevice.state = newState.state;
                                vl.isOn = ['on', 'cleaning', 'locked', 'running', 'lamp_on', 'open', 'opening'].includes(newState.state);
                                if (vl.realDevice.domain === 'cover' || vl.category === 'garage_door') {
                                    if (newState.attributes?.current_position !== undefined) {
                                        vl.realDevice.current_position = newState.attributes.current_position;
                                    }
                                    if (newState.attributes?.obstruction_detected !== undefined || newState.attributes?.obstruction !== undefined) {
                                        vl.realDevice.obstruction = !!(newState.attributes.obstruction_detected || newState.attributes.obstruction);
                                    }
                                }
                            }
                            vl.realDevice.attributes = { ...vl.realDevice.attributes, ...newState.attributes };
                        }
                    } else if (isRelatedMatch) {
                        if (isLock) {
                            console.log(`[HA-DEBUG:onEntityStateChanged:LOCK-RELATED] Secondary entity ${entityId} changed to '${newState?.state}', preserving primary lock state='${vl.realDevice.state}'`);
                        }
                        // Secondary / subordinate entity (e.g. battery sensor, contact sensor) changed
                        // NEVER overwrite vl.realDevice or its primary state with the secondary entity!
                        if (vl.realDevice.related) {
                            const relItem = vl.realDevice.related.find(r => r.entity_id === entityId);
                            if (relItem && newState) {
                                relItem.state = newState.state;
                                relItem.attributes = { ...relItem.attributes, ...newState.attributes };
                            }
                        }
                        if (newState?.attributes?.battery_level !== undefined) {
                            vl.realDevice.battery = newState.attributes.battery_level;
                        } else if (newState?.attributes?.battery !== undefined) {
                            vl.realDevice.battery = newState.attributes.battery;
                        } else if (entityId.includes('battery') && !isNaN(parseFloat(newState?.state))) {
                            vl.realDevice.battery = parseFloat(newState.state);
                        }
                        if (entityId.includes('door') || entityId.includes('contact')) {
                            if (!vl.realDevice.attributes) vl.realDevice.attributes = {};
                            vl.realDevice.attributes.door_open = (newState.state === 'on' || newState.state === 'open');
                        }

                        // Appliance specific sub-entity handling
                        if (isApplianceCard && newState) {
                            if (entityId.includes('operating_state') || entityId.includes('job_state') || entityId.includes('current_status') || entityId.includes('operation_state')) {
                                vl.realDevice.state = newState.state;
                                vl.realDevice.attributes.operating_state = newState.state;
                                vl.realDevice.attributes.status = newState.state;
                            }
                            if (entityId.includes('setpoint') || entityId.includes('target_temperature')) {
                                vl.realDevice.attributes.setpoint = parseFloat(newState.state);
                                if (newState.attributes?.unit_of_measurement) {
                                    vl.realDevice.attributes.setpoint_unit = newState.attributes.unit_of_measurement;
                                }
                            }
                            if (entityId.includes('second_cavity_setpoint')) {
                                vl.realDevice.attributes.second_cavity_setpoint = parseFloat(newState.state);
                                if (newState.attributes?.unit_of_measurement) {
                                    vl.realDevice.attributes.second_cavity_setpoint_unit = newState.attributes.unit_of_measurement;
                                }
                            }
                            if (entityId.includes('lamp') || entityId.includes('light') || vl.realDevice.attributes?.lamp_entity === entityId) {
                                const s = String(newState.state || '').toLowerCase().trim();
                                const isLampOn = s && !['off', 'false', '0', 'unavailable', 'unknown'].includes(s);
                                vl.realDevice.attributes.lamp_state = isLampOn ? 'on' : 'off';
                                console.log(`[HA-DEBUG:OVEN:LAMP-UPDATE] Updated oven lamp_state to '${vl.realDevice.attributes.lamp_state}' (from ${entityId}='${newState.state}')`);
                            }
                            if (entityId.includes('completion_time') || entityId.includes('end_time') || entityId.includes('completion')) {
                                vl.realDevice.attributes.completion_time = newState.state;
                            }
                            if (entityId.includes('remaining_time') || 
                                entityId.includes('time_remaining') || 
                                entityId.includes('running_time') || 
                                entityId.includes('remaining_program_time') || 
                                entityId.includes('program_remaining_time') || 
                                entityId.includes('program_time') || 
                                entityId.includes('duration') || 
                                entityId.includes('cycle_duration') || 
                                entityId.includes('program_duration') || 
                                entityId.includes('countdown') || 
                                entityId.includes('program_progress')) {
                                vl.realDevice.attributes.remaining_time = newState.state;
                                if (newState.attributes?.unit_of_measurement) {
                                    vl.realDevice.attributes.remaining_time_unit = newState.attributes.unit_of_measurement;
                                }
                                vl._cycleChangedTimePending = false;
                                if (vl._cyclePendingTimeout) {
                                    clearTimeout(vl._cyclePendingTimeout);
                                    vl._cyclePendingTimeout = null;
                                }
                            }
                            if (entityId.includes('door')) {
                                vl.realDevice.attributes.door_open = (newState.state === 'on' || newState.state === 'open');
                            }
                            if (entityId.includes('child_lock')) {
                                vl.realDevice.attributes.child_lock = (newState.state === 'on' || newState.state === 'true');
                            }
                            if (entityId.includes('cycle') || entityId.includes('program')) {
                                const prevCycle = vl.realDevice.attributes.cycle;
                                vl.realDevice.attributes.cycle = newState.state;
                                vl.realDevice.attributes.current_cycle = newState.state;
                                if (prevCycle && prevCycle !== newState.state) {
                                    vl._cycleChangedTimePending = true;
                                    // Trigger immediate Home Assistant refresh for related time entities
                                    if (smartHome && Array.isArray(vl.realDevice?.related)) {
                                        const timeEntities = vl.realDevice.related.filter(r => 
                                            r.entity_id.includes('time') || 
                                            r.entity_id.includes('remaining') || 
                                            r.entity_id.includes('duration') || 
                                            r.entity_id.includes('countdown')
                                        );
                                        timeEntities.forEach(te => {
                                            console.log(`[Dishwasher] Triggering immediate HA entity refresh for ${te.entity_id}`);
                                            smartHome.requestEntityUpdate(te.entity_id);
                                        });
                                    }
                                    if (vl._cyclePendingTimeout) clearTimeout(vl._cyclePendingTimeout);
                                    vl._cyclePendingTimeout = setTimeout(() => {
                                        vl._cycleChangedTimePending = false;
                                        vl.updateVisuals();
                                    }, 4000);
                                }
                            }
                            if (entityId.includes('total_time') || entityId.includes('cycle_time')) {
                                vl.realDevice.attributes.total_time = newState.state;
                                if (newState.attributes?.unit_of_measurement) {
                                    vl.realDevice.attributes.total_time_unit = newState.attributes.unit_of_measurement;
                                }
                                vl._cycleChangedTimePending = false;
                                if (vl._cyclePendingTimeout) {
                                    clearTimeout(vl._cyclePendingTimeout);
                                    vl._cyclePendingTimeout = null;
                                }
                            }
                            if (entityId.includes('mode')) {
                                vl.realDevice.attributes.mode = newState.state;
                            }
                            if (entityId.includes('rinse_refill')) {
                                vl.realDevice.attributes.rinse_refill_needed = (newState.state === 'on');
                            }
                            if (entityId.includes('clean_indicator') || entityId.includes('clean_complete')) {
                                vl.realDevice.attributes.clean_complete = (newState.state === 'on');
                            }
                            if (entityId.includes('litter_level')) {
                                const val = parseFloat(newState.state);
                                if (!isNaN(val)) vl.realDevice.attributes.litter_level = Math.round(val);
                            }
                            if (entityId.includes('waste_drawer')) {
                                const val = parseFloat(newState.state);
                                if (!isNaN(val)) vl.realDevice.attributes.waste_drawer = Math.round(val);
                            }
                        }
                        if (isClimate && newState) {
                            if (entityId.includes('setpoint') || entityId.includes('target_temp') || entityId.includes('target_temperature') || entityId.includes('target')) {
                                const val = parseFloat(newState.state);
                                if (!isNaN(val)) {
                                    if (!vl.realDevice.attributes) vl.realDevice.attributes = {};
                                    vl.realDevice.attributes.temperature = val;
                                    vl.realDevice.attributes.setpoint = val;
                                    vl.realDevice.temperature = val;
                                }
                            } else if (entityId.includes('current_temperature') || entityId.includes('temperature') || entityId.includes('temp')) {
                                const val = parseFloat(newState.state);
                                if (!isNaN(val)) {
                                    if (!vl.realDevice.attributes) vl.realDevice.attributes = {};
                                    vl.realDevice.attributes.current_temperature = val;
                                    vl.realDevice.current_temperature = val;
                                }
                            }
                            if (entityId.includes('humidity')) {
                                const val = parseFloat(newState.state);
                                if (!isNaN(val)) {
                                    if (!vl.realDevice.attributes) vl.realDevice.attributes = {};
                                    vl.realDevice.attributes.current_humidity = val;
                                }
                            }
                        }
                    }

                    // Render updates
                    if (isApplianceCard && (entityId.includes('cycle') || entityId.includes('program'))) {
                        if (vl._cardUpdateTimer) clearTimeout(vl._cardUpdateTimer);
                        vl.updateVisuals();
                    } else if (isApplianceCard) {
                        if (vl._cardUpdateTimer) clearTimeout(vl._cardUpdateTimer);
                        vl._cardUpdateTimer = setTimeout(() => {
                            vl.updateVisuals();
                        }, 50);
                    } else {
                        vl.updateVisuals();
                    }

                    // Proactive audible alerts for critical external state changes (security, safety, appliance completion)
                    const wasRecentLocalCmd = vl._lastCommandTime && (Date.now() - vl._lastCommandTime < 3500);
                    const nextPrimaryState = String(vl.realDevice.state || '').toLowerCase();
                    const cardName = vl.labelText || vl.realDevice.name || 'Device';

                    if (isLock && nextPrimaryState && nextPrimaryState !== prevPrimaryState) {
                        if (nextPrimaryState === 'jammed') {
                            hud.speak(`Warning: ${cardName} is jammed. Please check the door.`, { interrupt: false });
                        } else if (!wasRecentLocalCmd && (nextPrimaryState === 'unlocked' || nextPrimaryState === 'locked')) {
                            hud.speak(`Security alert: ${cardName} is now ${nextPrimaryState}.`, { interrupt: false });
                        }
                    } else if (isCover) {
                        if (vl.realDevice.obstruction && !prevObstruction) {
                            hud.speak(`Warning: obstruction detected on ${cardName}.`, { interrupt: false });
                        } else if (nextPrimaryState && nextPrimaryState !== prevPrimaryState) {
                            if (nextPrimaryState === 'open' || nextPrimaryState === 'closed') {
                                hud.speak(`${cardName} is now ${nextPrimaryState}.`, { interrupt: false });
                            } else if (!wasRecentLocalCmd && (nextPrimaryState === 'opening' || nextPrimaryState === 'closing')) {
                                hud.speak(`Alert: ${cardName} is ${nextPrimaryState}.`, { interrupt: false });
                            }
                        }
                    } else if (isOven) {
                        const wasHeating = prevPrimaryState.includes('heat') || prevPrimaryState.includes('run') || prevPrimaryState.includes('bake');
                        const isFinished = nextPrimaryState.includes('finish') || nextPrimaryState.includes('ready') || nextPrimaryState === 'off';
                        if (wasHeating && isFinished && !wasRecentLocalCmd) {
                            hud.speak(`${cardName} has finished.`, { interrupt: false });
                        } else if (vl.realDevice.attributes?.door_open && !prevDoorOpen) {
                            hud.speak(`Notice: ${cardName} door is open.`, { interrupt: false });
                        }
                    } else if (isDishwasher) {
                        if (vl.realDevice.attributes?.clean_complete && !prevCleanComplete) {
                            hud.speak(`${cardName} cycle is complete.`, { interrupt: false });
                        } else if (vl.realDevice.attributes?.rinse_refill_needed && !prevRinseRefill) {
                            hud.speak(`Notice: ${cardName} needs rinse aid refilled.`, { interrupt: false });
                        }
                    } else if (isLitterRobot) {
                        const nextWaste = vl.realDevice.attributes?.waste_drawer ?? null;
                        if (nextPrimaryState && nextPrimaryState !== prevPrimaryState && ['dfs', 'df1', 'df2', 'csf', 'pd', 'otf'].includes(nextPrimaryState)) {
                            hud.speak(`Notice: ${cardName}, ${expandLitterRobotStatus(nextPrimaryState)}.`, { interrupt: false });
                        } else if (nextWaste !== null && nextWaste >= 85 && (prevWasteDrawer === null || prevWasteDrawer < 85)) {
                            hud.speak(`Notice: ${cardName} waste drawer is at ${nextWaste} percent.`, { interrupt: false });
                        }
                    }
                }
            });

            // Refresh Lighting Groups containing entityId
            if (typeof groupManager !== 'undefined' && groupManager) {
                groupManager.getAllGroups().forEach(grp => {
                    if (grp.memberIds.includes(entityId)) {
                        groupManager.refreshGroupState(grp.id, smartHome.devices);
                        const groupVL = virtualLights.find(vl => vl.groupId === grp.id);
                        if (groupVL) {
                            groupVL.isOn = grp.isOn;
                            if (grp.brightness !== undefined) groupVL.brightness = grp.brightness;
                            groupVL.updateVisuals();
                        }
                    }
                });
            }
        };
    } else {
        console.warn("No Firebase API Key found, skipping Firebase initialization.");
    }
    
    // 1. Fetch Real Devices (Local Cache from Firestore)
    await refreshRealDevices();

    // Check for AR Support FIRST before starting any cameras
    let isARSupported = false;
    if (navigator.xr) {
        try {
            isARSupported = await navigator.xr.isSessionSupported('immersive-ar');
        } catch(e) {
            console.warn("XR Check failed", e);
        }
    }
    console.log("AR Supported:", isARSupported);

    // 2. Start Camera (Only use webrtc.js if NOT in AR)
    if (!isARSupported) {
        console.log("Starting 2D Desktop Camera (webrtc.js)...");
        await camera.startCamera();
    }

    // 3. Init XRBlocks
    await RAPIER.init(); // Fix: No arguments
    const o = new xb.Options();
    // Enable Ray Visualization to fix "invisible pointer" issue
    o.controllers.visualizeRays = true;
    if (o.reticles) {
        o.reticles.enabled = true;
    }

    if (isARSupported) {
        if (typeof o.enableUI === 'function') o.enableUI();
        if (o.xrButton) {
            o.xrButton.enabled = true;
            o.xrButton.startText = 'Enter AR';
        }
        if (typeof o.enableCamera === 'function') {
            o.enableCamera();
        }
        o.referenceSpaceType = 'local-floor';
        console.log("Configured XRBlocks for AR with local-floor reference space.");
    } else {
        if (o.xrButton) {
            o.xrButton.enabled = false;
        }
        o.enableSimulator = false;
        // Desktop Mode: Create a transparent canvas manually
        if (!o.canvas) {
            o.canvas = document.createElement('canvas');
            o.canvas.id = 'xr-canvas';
            // Force transparency via context attributes - this is critical for WebGLRenderer
            const gl = o.canvas.getContext('webgl2', { alpha: true, antialias: true }) 
                    || o.canvas.getContext('webgl', { alpha: true, antialias: true });
        }
    }
    
    o.physics.RAPIER = RAPIER;
    o.physics.useEventQueue = true;
    o.physics.worldStep = true;
    o.hands.enabled = true; // Use Hands
    o.simulator.defaultMode = xb.SimulatorMode.POSE; // Or generic

    // WebXR Depth Sensing and Hardware Occlusion (invisible depth geometry, no debug mesh/web lines)
    if (xb.xrDepthMeshOptions) {
        o.depth = new xb.DepthOptions(xb.xrDepthMeshOptions);
        o.depth.enabled = true;
        if (o.depth.depthMesh) {
            o.depth.depthMesh.enabled = true;
            o.depth.depthMesh.showDebugTexture = false;
            o.depth.depthMesh.renderShadow = false;
            o.depth.depthMesh.useDownsampledGeometry = true;
            o.depth.depthMesh.updateFullResolutionGeometry = true;
        }
        if (o.depth.depthTexture) {
            o.depth.depthTexture.enabled = true;
        }
        if (o.depth.occlusion) {
            o.depth.occlusion.enabled = true;
        }
    }

    xb.init(o);

    // Option 1: Configure WebXR Hardware Z-Buffer Depth Occluder
    if (xb.core && xb.core.depth && xb.core.depth.depthMesh) {
        const dm = xb.core.depth.depthMesh;
        dm.material = new THREE.MeshBasicMaterial({
            colorWrite: false, // Invisible: does not draw any color so camera passthrough is unaffected
            depthWrite: true,  // Writes real-world physical depth into WebGL Z-buffer
            side: THREE.DoubleSide
        });
        dm.material.polygonOffset = true;
        dm.material.polygonOffsetFactor = 1.0;
        dm.material.polygonOffsetUnits = 1.0;
        dm.renderOrder = -1;  // Render BEFORE all virtual UICards
        dm.visible = true;    // Active in resting mode
        dm.userData._isOccluderConfigured = true;
    }

    if (xb.ui && xb.ui.setTheme) {
        xb.ui.setTheme({
            colors: {
                primary: '#FFFFFF',
                outline: 'rgba(255, 255, 255, 0.30)',
            }
        });
    }

    if (xb.scene && typeof scanningWeb !== 'undefined' && scanningWeb && scanningWeb.mesh) {
        xb.scene.add(scanningWeb.mesh);
    } else if (xb.add && typeof scanningWeb !== 'undefined' && scanningWeb && scanningWeb.mesh) {
        xb.add(scanningWeb.mesh);
    }

    // Mount Scripts immediately to start per-frame loops
    xb.add(new HUDInteraction());

    // Attach XR Controller Listeners
    const attachXRListeners = () => {
        if (xb.renderer && xb.renderer.xr) {
            const controller0 = xb.renderer.xr.getController(0);
            const controller1 = xb.renderer.xr.getController(1);
            
            if (controller0) {
                controller0.removeEventListener('select', onXRSelect);
                controller0.removeEventListener('selectstart', onXRSelectStart);
                controller0.removeEventListener('selectend', onXRSelectEnd);
                controller0.removeEventListener('disconnected', onXRSelectEnd);

                controller0.addEventListener('select', onXRSelect);
                controller0.addEventListener('selectstart', onXRSelectStart);
                controller0.addEventListener('selectend', onXRSelectEnd);
                controller0.addEventListener('disconnected', onXRSelectEnd);
            }
            if (controller1) {
                controller1.removeEventListener('select', onXRSelect);
                controller1.removeEventListener('selectstart', onXRSelectStart);
                controller1.removeEventListener('selectend', onXRSelectEnd);
                controller1.removeEventListener('disconnected', onXRSelectEnd);

                controller1.addEventListener('select', onXRSelect);
                controller1.addEventListener('selectstart', onXRSelectStart);
                controller1.addEventListener('selectend', onXRSelectEnd);
                controller1.addEventListener('disconnected', onXRSelectEnd);
            }
            console.log("XR Interaction Listeners Attached to controllers");
        }
        try {
            if (xb.core && xb.core.input) {
                xb.core.input.bindListener('selectstart', onXRSelectStart);
                xb.core.input.bindListener('selectend', onXRSelectEnd);
                xb.core.input.bindListener('select', onXRSelect);
                xb.core.input.bindListener('disconnected', onXRSelectEnd);
            }
        } catch (_) {}
    };

    setTimeout(attachXRListeners, 1000);
    if (xb.renderer && xb.renderer.xr) {
        xb.renderer.xr.addEventListener('sessionstart', attachXRListeners);
    }

    // 4. Create Passthrough Plane (HUD) - ONLY for AR (or if we want it in VR)
    if (isARSupported) {
         createPassthrough();
    } else {
        // Ensure scene is transparent so HTML video shows through
        // Try safe access to scene
        try {
             if (xb.scene) {
                 xb.scene.background = null;
             } else if (typeof xb.get === 'function') {
                 const app = xb.get();
                 if (app && app.scene) app.scene.background = null;
             }
        } catch(e) {
            console.warn("Could not set scene background to null", e);
        }
    }
    
    // 5. Init HUD
    if (!isARSupported) {
        // Desktop: 2D Overlay
        console.log("HUD: Initializing 2D Desktop Overlay...");
        hud.init(document.body, '2D');
        console.log("HUD: 2D Overlay Attached to Body");
    } else {
        // XR: 3D Plane - NEVER attach to Camera (prevents head-lock)
        setTimeout(() => {
             const worldScene = xb.scene || (xb.core && xb.core.scene);
             
             if (worldScene) {
                hud.init(worldScene, '3D');
                console.log("HUD: 3D Plane Attached to World Scene");
             } else {
                console.warn("Could not find Scene for 3D HUD");
             }
        }, 500);
    }
    
    // 5b. Init VirtualKeypad
    try {
        const kpParent = xb.scene || (xb.core && xb.core.scene) || null;
        if (kpParent) {
            keypad.init(kpParent);
            console.log("[Keypad] Initialized VirtualKeypad in 3D Scene");
        } else if (typeof xb.add === 'function') {
            keypad.init({ add: (obj) => xb.add(obj) });
            console.log("[Keypad] Initialized VirtualKeypad with xb.add");
        }
    } catch (kpErr) {
        console.warn("[Keypad] VirtualKeypad init warning:", kpErr);
    }
    
    // 6. Init Vision Loop
    const activeGeminiKey = auth.config.geminiKey || apiConfig.geminiKey;
    vision.init(activeGeminiKey);
    startVisionLoop();

    // 7. Load saved pairings from Firestore Native
    await loadSavedAnchors();
}

function startVisionLoop() {
    // Handle specific status updates
    vision.onStatus = (msg) => {
        hud.log(msg, msg.includes("Found") ? '#00FFFF' : '#00FF00');
        
        // Speak actionable vision warnings/errors without duplicating device-found speech from spawnVirtualLights
        if (msg.includes("402")) {
            hud.speak("Vision API error: Gemini credits depleted. Please check your Google AI Studio account.");
        } else if (msg.includes("Black frame")) {
            hud.speak("Camera frame is blank. Please check camera permissions.");
        } else if (msg.includes("Error")) {
            hud.speak(`Vision scanning error: ${msg}`);
        }
    };

    let lastProcessedScanTime = 0;
    const handleDevicesFound = (lights, cameraMatrix) => {
        if (!lights || lights.length === 0) {
            console.log("[Vision] 0 devices in result.");
            return;
        }

        const now = Date.now();
        if (now - lastProcessedScanTime < 500) {
            console.log("[Vision] Skipping duplicate scan callback within 500ms");
            return;
        }
        lastProcessedScanTime = now;

        console.log(`[Vision] Processing ${lights.length} detected devices...`);
        hud.log(`Detected ${lights.length} devices`, '#00FF00');
        spawnVirtualLights(lights, cameraMatrix);
    };

    vision.onDevicesFound = handleDevicesFound;

    hud.speak("XR Home ready. Use the HUD in front of you to start scanning, open the Room and Device Menu, or toggle Audio Guidance.");
    
    // Decoupled Scanning Logic:
    // 1. Fast Capture Loop (300ms) - Keeps frame buffer fresh / "Live"
    // 2. Slow Analysis Loop (Motion-Gated) - Sends latest frame to API only when pose changes

    // Buffers are now global

    // Fast Capture Loop
    let isCapturing = false;

    // --- XR 3D CAPTURE LOOP ---
    // Fast capture to freeze camera matrix for precise 3D placement
    setInterval(async () => {
        if (!isScanning || hud.mode === '2D') return;
        if (isCapturing) return; // SKIP if previous capture is still running
        
        isCapturing = true;
        const canvas = document.getElementById('process-canvas');
        
        try {
            let blob = null;
            
            try {
                const app = xb.core;
                if (app && app.deviceCamera && app.deviceCamera.loaded && app.deviceCamera.video) {
                    const video = app.deviceCamera.video;
                    if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
                        try {
                            const ctx = canvas.getContext('2d', { willReadFrequently: true });
                            // Calculate scale to maintain aspect ratio within 640px width
                            const scale = 640 / video.videoWidth;
                            canvas.width = 640;
                            canvas.height = video.videoHeight * scale;
                            
                            // Draw the raw, un-3D-rendered video straight to the canvas
                            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
                            
                            // Check for pure black frames (e.g. Quest virtual avatar camera or missing camera permissions)
                            let isBlackFrame = false;
                            try {
                                const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
                                const data = imgData.data;
                                let maxBrightness = 0;
                                // Sample every 100 pixels (approx. 2,300 sample points across 640x360)
                                for (let i = 0; i < data.length; i += 400) {
                                    const brightness = data[i] + data[i + 1] + data[i + 2];
                                    if (brightness > maxBrightness) {
                                        maxBrightness = brightness;
                                        if (maxBrightness > 15) break; // Light detected, early exit
                                    }
                                }
                                if (maxBrightness <= 5) {
                                    isBlackFrame = true;
                                }
                            } catch (pixErr) {
                                console.warn("[FastLoop] Pixel check failed:", pixErr);
                            }

                            if (isBlackFrame) {
                                if (!window._consecutiveBlackFrames) window._consecutiveBlackFrames = 0;
                                window._consecutiveBlackFrames++;

                                if (window._consecutiveBlackFrames === 2 || window._consecutiveBlackFrames % 20 === 0) {
                                    console.warn(`[CameraDiagnostic] Solid black frame detected (${window._consecutiveBlackFrames} consecutive frames).`);
                                    const track = app.deviceCamera?.currentTrackSettings_;
                                    console.warn("[CameraDiagnostic] Current track settings:", track);

                                    const isQuest = /Quest|Oculus/i.test(navigator.userAgent);
                                    const isUserFacing = track?.facingMode === 'user' || track?.colorTemperature === 0;
                                    if (isQuest && isUserFacing) {
                                        hud.log("⚠️ Quest avatar camera active (black feed). Enable Camera permissions in Quest Browser & Horizon OS Privacy Settings.", '#FFCC00');
                                        hud.speak("Camera feed is black. Please enable camera permissions in Meta Quest Browser settings.");
                                    } else {
                                        hud.log("⚠️ Camera feed is dark or warming up. Check physical camera permissions in browser settings.", '#FFCC00');
                                        hud.speak("Camera feed is dark or warming up. Please check camera permissions or lighting.");
                                    }
                                }
                                blob = null;
                            } else {
                                window._consecutiveBlackFrames = 0;
                                // Convert directly to Blob for the Vision API
                                blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.8));
                            }
                        } catch (drawErr) {
                            console.warn("[FastLoop] Native Video to Canvas draw failed:", drawErr);
                        }
                    }
                }
            } catch (err) {
                console.warn("[FastLoop] DeviceCamera direct capture failed:", err);
            }
            
            // Fallback just in case, though the 2D loop handles non-XR normally
            if (!blob && camera.videoElement && camera.videoElement.readyState >= 2) {
                 blob = await camera.captureFrame(canvas, false); 
            }
            
            if (blob) {
                latestFrameBlob = blob;
                
                let cam = null;
                if (xb.renderer && xb.renderer.xr && xb.renderer.xr.isPresenting) {
                     cam = xb.renderer.xr.getCamera();
                } else {
                     try { cam = xb.core?.camera || xb.camera; } catch(e) {}
                }
                
                if (cam) {
                    cam.updateMatrixWorld(true);
                    latestCameraMatrix = cam.matrixWorld.clone();
                }
            }
        } catch (e) {
            console.warn("Fast Capture Loop Error:", e);
        } finally {
            isCapturing = false;
        }
    }, 300);

    // --- XR 3D ANALYSIS LOOP ---
    // Motion-Gated: Only analyze when headset moves or pans to a new viewpoint
    const _poseCurrPos = new THREE.Vector3();
    const _poseLastPos = new THREE.Vector3();
    const _poseCurrQuat = new THREE.Quaternion();
    const _poseLastQuat = new THREE.Quaternion();
    const _poseScale = new THREE.Vector3();

    setInterval(() => {
        if (!isScanning || hud.mode === '2D') return;
        
        if (latestFrameBlob && latestCameraMatrix) {
            const now = Date.now();
            let shouldScan = false;

            if (!lastScannedCameraMatrix || (now - lastScanTimestamp > 30000)) {
                // First scan of session or periodic heartbeat (30s max idle)
                shouldScan = true;
            } else {
                latestCameraMatrix.decompose(_poseCurrPos, _poseCurrQuat, _poseScale);
                lastScannedCameraMatrix.decompose(_poseLastPos, _poseLastQuat, _poseScale);

                const posDelta = _poseCurrPos.distanceTo(_poseLastPos);
                const angleDelta = _poseCurrQuat.angleTo(_poseLastQuat);

                // Only send to Gemini if user translated > 0.45m or rotated > 22 degrees (0.38 rad)
                if (posDelta > 0.45 || angleDelta > 0.38) {
                    shouldScan = true;
                }
            }

            if (shouldScan) {
                console.log("Scanning 3D (camera pose changed sufficiently or initial scan)..."); 
                lastScannedCameraMatrix = latestCameraMatrix.clone();
                lastScanTimestamp = now;
                const matrixToPass = latestCameraMatrix.clone();
                vision.analyzeFrame(latestFrameBlob, matrixToPass);
            } else {
                // Standing still; drop redundant frame without calling Gemini API
                console.log("[Vision] Headset stationary; skipping redundant frame analysis.");
            }
            
            latestFrameBlob = null; 
        }
    }, 4000);

    // --- 2D DESKTOP CAPTURE & ANALYSIS LOOP ---
    // Matches exact behavior of commit 3d289675a
    setInterval(async () => {
        if (!isScanning || hud.mode !== '2D') return;
        
        const canvas = document.getElementById('process-canvas');
        if (!camera.videoElement || camera.videoElement.readyState < 2) return;
        
        const blob = await camera.captureFrame(canvas, false); 
        if (blob) {
            console.log("Scanning 2D...");
            hud.log("Scanning...", '#888888');
            vision.analyzeFrame(blob);
        }
    }, 5000);

    // Manual Trigger Setup
    const scanBtn = document.getElementById('scan-now-btn');
    if (scanBtn) {
        scanBtn.style.display = 'block';
        scanBtn.innerText = "Start Scanning ▶️";
        scanBtn.addEventListener('click', () => {
             toggleScan();
        });
    }

    const searchBtn = document.getElementById('search-btn');
    if (searchBtn) {
        searchBtn.style.display = 'none'; // Integrated into Stop flow
    }
    
    // Keyboard Input for Search
    // Keyboard Input for Search
    window.addEventListener('keydown', (e) => {
        if (menu.visible) {
            // Trap Enter
            if (e.key === 'Enter') {
                e.preventDefault();
                e.stopPropagation();
                menu.selectTopResult();
                return;
            }
            
            // Ignore system keys?
            if (e.key.length === 1 || e.key === 'Backspace') {
                menu.type(e.key);
            }
        }
    });
    // Voice Command Setup removed
}

// --- Firestore Anchor Restoration ---
async function loadSavedAnchors() {
    if (!smartHome || !smartHome.getSavedAnchors) return;
    try {
        console.log("[Persistence] Checking Firestore for saved anchors...");
        if (smartHome && smartHome.fetchLiveStates) {
            await smartHome.fetchLiveStates();
        }
        const anchors = await smartHome.getSavedAnchors();
        if (!anchors || anchors.length === 0) {
            console.log("[Persistence] No saved anchors found.");
            return;
        }

        console.log(`[Persistence] Loaded ${anchors.length} saved anchors:`, anchors);
        let restoredCount = 0;

        for (const anchor of anchors) {
            const devId = anchor.id || anchor.entity_id;
            if (!devId) continue;

            const existing = virtualLights.find(vl => vl.linkedNodeId === devId);
            if (existing) continue;

            const device = (smartHome.devices && smartHome.devices.get(devId)) || {
                id: devId,
                name: anchor.name || devId,
                area: anchor.area || 'Other',
                isOn: false
            };

            const label = anchor.name || anchor.label || device.name || devId;
            const cat = anchor.category || (device.domain || 'light');
            const isGroup = (anchor.type === 'lighting_group' || anchor.id?.startsWith('group_light_'));
            const mockGemini = {
                xmin: 0.4,
                xmax: 0.6,
                ymin: 0.4,
                ymax: 0.6,
                category: isGroup ? 'light' : cat,
                type: isGroup ? 'lighting_group' : undefined,
                isLightingGroup: isGroup,
                groupId: anchor.id,
                memberIds: Array.isArray(anchor.memberIds) ? anchor.memberIds : [],
                isPositionLocked: !!anchor.isPositionLocked
            };
            const vLight = new VirtualLight3D(mockGemini, label, 0.36, 0.5);

            if (anchor.position) {
                vLight.position.set(anchor.position.x, anchor.position.y, anchor.position.z);
            }
            if (anchor.quaternion) {
                vLight.quaternion.set(anchor.quaternion.x, anchor.quaternion.y, anchor.quaternion.z, anchor.quaternion.w);
            }

            if (isGroup) {
                vLight.isLightingGroup = true;
                vLight.groupId = anchor.id;
                vLight.memberIds = Array.isArray(anchor.memberIds) ? anchor.memberIds : [];
                vLight.category = 'light';
                vLight.isPositionLocked = !!anchor.isPositionLocked;
                vLight.isCondensed = false;
                vLight.isProximityExpanded = true;
            }

            vLight.unpaired = false;
            vLight.linkedNodeId = devId;
            vLight.realDevice = device;
            vLight.labelText = label;
            vLight.label = label;
            vLight.hasBeenMoved = true;
            vLight.updateVisuals();

            virtualLights.push(vLight);
            if (xb.scene) {
                xb.scene.add(vLight);
            } else if (xb.add) {
                xb.add(vLight);
            }
            restoredCount++;
        }

        // Hydrate GroupManager from loaded anchors
        if (typeof groupManager !== 'undefined' && groupManager) {
            groupManager.loadFromAnchors(anchors);
            if (smartHome && smartHome.devices) {
                groupManager.getAllGroups().forEach(grp => {
                    groupManager.refreshGroupState(grp.id, smartHome.devices);
                });
            }
        }

        if (restoredCount > 0) {
            hud.speak(describeHomeSummary(virtualLights, smartHome), { interrupt: false });
            hud.log(`Restored ${restoredCount} saved devices`, '#FFFFFF');
        }
    } catch (e) {
        console.warn("[Persistence] Error loading saved anchors:", e);
    }
}

// Keep-alive reference for AR Video frames
let hiddenCameraKeepalive = null;

/**
 * Intelligently selects the best physical world-facing camera device
 * across Meta Quest 3/3s, XREAL Aura / Android XR glasses, and mobile/desktop.
 *
 * @param {MediaDeviceInfo[]} videoInputs
 * @returns {MediaDeviceInfo|null}
 */
function pickOptimalXRCamera(videoInputs) {
    if (!videoInputs || videoInputs.length === 0) return null;
    if (videoInputs.length === 1) return videoInputs[0];

    const isQuest = /Quest|Oculus/i.test(navigator.userAgent);
    const isAndroid = /Android/i.test(navigator.userAgent);

    let bestDevice = null;
    let highestScore = -Infinity;

    for (const dev of videoInputs) {
        const label = (dev.label || '').toLowerCase();
        let score = 0;

        // Severe penalty for synthetic / virtual / avatar cameras (e.g. Quest virtual avatar camera)
        if (label.includes('avatar') || label.includes('virtual') || label.includes('synthetic') || label.includes('dummy')) {
            score -= 100;
        }

        // Environment / world / passthrough cameras (Primary choice on Quest and mobile)
        if (label.includes('environment') || label.includes('back') || label.includes('rear') || label.includes('world') || label.includes('passthrough')) {
            score += isQuest ? 60 : 30;
        }

        // Smart glasses / RGB front camera keywords (e.g. XREAL Aura, Project Aura, external UVC)
        if (label.includes('rgb') || label.includes('xreal') || label.includes('aura') || label.includes('glasses') || label.includes('external')) {
            score += 50;
        }

        // If on Android XR / AR glasses and labeled "front" or "camera 0", it may be the forward-facing glasses camera
        if (isAndroid && !isQuest && (label.includes('front') || label.includes('camera 0') || label.includes('primary'))) {
            score += 25;
        }

        // Prefer non-empty labels over blank labels
        if (dev.label) {
            score += 5;
        }

        if (score > highestScore) {
            highestScore = score;
            bestDevice = dev;
        }
    }

    return bestDevice || videoInputs[0];
}

// Re-entry Guard
let isToggling = false;

async function toggleScan() {
    if (isToggling) return;
    isToggling = true;

    // Determine target state and immediately flip scan state flags
    const targetState = !isScanning;
    isScanning = targetState;

    // Flip UI buttons immediately for instant feedback
    if (hud && hud.setScanState) hud.setScanState(targetState);
    const domScanBtn = document.getElementById('scan-now-btn');
    if (domScanBtn) {
        domScanBtn.innerText = targetState ? "Stop Scanning ⏹️" : "Start Scanning ▶️";
        domScanBtn.style.background = targetState ? "#e53935" : "#4285f4";
    }

    try {
        if (targetState) {
            // --- STARTING SCAN ---
            hud.log("Starting Camera...", '#FFFF00');
            
            // Inform OcclusionManager: Bypass line-of-sight occlusion so newly detected devices on walls are fully visible
            if (typeof occlusionManager !== 'undefined' && occlusionManager) {
                occlusionManager.setScanningMode(true, virtualLights);
            }
            
            // Disable depth mesh Z-buffer occluder during active scanning
            if (typeof xb !== 'undefined' && xb.core && xb.core.depth && xb.core.depth.depthMesh) {
                xb.core.depth.depthMesh.visible = false;
                if (xb.core.depth.depthMesh.material) {
                    xb.core.depth.depthMesh.material.depthWrite = false;
                }
            }
            
            // 0. Cleanup Unmapped Anchors from PREVIOUS session
            const unmappedLights = virtualLights.filter(vl => !vl.realDevice && !vl.linkedNodeId);
            unmappedLights.forEach(vl => {
                try {
                    if (vl.parent) {
                        vl.parent.remove(vl);
                    } else if (xb.scene) {
                        xb.scene.remove(vl);
                    }
                } catch (e) {
                    console.warn("[toggleScan] Cleanup anchor error:", e);
                }
            });
            if (unmappedLights.length > 0) {
                hud.log(`Cleaned up ${unmappedLights.length} unmapped anchors.`, '#FF8800');
            }
            
            // Keep only mapped lights
            virtualLights = virtualLights.filter(vl => vl.realDevice || vl.linkedNodeId);

            // 1. Flush Logic
            latestFrameBlob = null;
            latestCameraMatrix = null;
            lastScannedCameraMatrix = null;
            lastScanTimestamp = 0;
            
            // 1b. Lifecycle: Inject hidden VideoView to force WebGL to poll AR frames
            if (hud.mode !== '2D') {
                const app = xb.core;
                if (app && app.deviceCamera && app.deviceCamera.loaded) {
                    const video = app.deviceCamera.video;
                    
                    if (video) {
                        hud.log("Waking up camera hardware...", '#FFFF00');
                        
                        // Force the video element to try playing if it was suspended
                        video.play().catch(e => console.warn("Video play failed:", e));
                        
                        // Attach to DOM invisibly to signal the browser compositor to decode frames
                        video.style.position = 'absolute';
                        video.style.opacity = '0.01';
                        video.style.width = '1px';
                        video.style.height = '1px';
                        video.style.pointerEvents = 'none';
                        if (!video.parentNode) {
                            document.body.appendChild(video);
                        }
                        
                        console.log("[DEBUG-SCAN] Starting 2-frame hardware wait...");
                        const hardwareWaitStart = performance.now();
                        let frames = 0;
                        let timedOut = false;
                        await new Promise(resolve => {
                            const onFrame = () => {
                                frames++;
                                if (frames >= 2) {
                                    resolve();
                                } else if (video.requestVideoFrameCallback) {
                                    video.requestVideoFrameCallback(onFrame);
                                } else {
                                    requestAnimationFrame(onFrame);
                                }
                            };
                            
                            const timeout = setTimeout(() => {
                                timedOut = true;
                                resolve();
                            }, 1500);
                            
                            if (video.requestVideoFrameCallback) {
                                video.requestVideoFrameCallback(onFrame);
                            } else {
                                setTimeout(onFrame, 100);
                            }
                        });
                        const waitDuration = performance.now() - hardwareWaitStart;
                        console.log(`[DEBUG-SCAN] Hardware wait resolved in ${waitDuration}ms (frames received: ${frames}, timedOut: ${timedOut}).`);

                        const trackSettings = app.deviceCamera.currentTrackSettings_;
                        console.log("[CameraDiagnostic] Active track settings:", trackSettings);

                        const isQuest = /Quest|Oculus/i.test(navigator.userAgent);

                        if (timedOut && frames < 2) {
                            console.warn("[CameraDiagnostic] Camera hardware wait timed out with 0 frames. Physical camera stream may be blocked or ungranted.");
                            if (isQuest && (trackSettings?.facingMode === 'user' || trackSettings?.colorTemperature === 0)) {
                                hud.log("⚠️ Virtual avatar camera active (0 frames). Please allow Camera permission in Meta Quest Browser Settings & Horizon OS Privacy Settings.", '#FFCC00');
                                hud.speak("Virtual camera active. Please grant camera permission in Meta Quest Browser settings.");
                            } else {
                                hud.log("⚠️ Camera frames timed out. Please check Camera permission in browser settings.", '#FFCC00');
                                hud.speak("Camera timed out. Please check that camera permissions are granted.");
                            }
                        }

                        // Enumerate devices to inspect video inputs and ensure optimal camera selection
                        if (navigator.mediaDevices && typeof navigator.mediaDevices.enumerateDevices === 'function') {
                            navigator.mediaDevices.enumerateDevices().then(devices => {
                                const videoInputs = devices.filter(d => d.kind === 'videoinput');
                                console.log("[CameraDiagnostic] Available videoinput devices:", videoInputs.map(d => ({ deviceId: d.deviceId, label: d.label, groupId: d.groupId })));

                                const currentDev = (typeof app.deviceCamera.getCurrentDevice === 'function') ? app.deviceCamera.getCurrentDevice() : null;
                                const currentLabel = (currentDev?.label || '').toLowerCase();
                                const isCurrentDummy = currentLabel.includes('avatar') || currentLabel.includes('virtual') || currentLabel.includes('dummy');

                                const optimalDevice = pickOptimalXRCamera(videoInputs);
                                console.log("[CameraDiagnostic] Optimal camera evaluated:", optimalDevice?.label || optimalDevice?.deviceId);

                                const isQuestAvatar = isQuest && (trackSettings?.facingMode === 'user');
                                const isClearlySuperior = optimalDevice && currentDev && optimalDevice.deviceId !== currentDev.deviceId &&
                                    (optimalDevice.label.toLowerCase().includes('rgb') || optimalDevice.label.toLowerCase().includes('xreal') || optimalDevice.label.toLowerCase().includes('aura'));

                                const shouldSwitch = (isQuestAvatar || isCurrentDummy || isClearlySuperior) &&
                                                     optimalDevice && typeof app.deviceCamera.setDeviceId === 'function' &&
                                                     (!currentDev || currentDev.deviceId !== optimalDevice.deviceId);

                                if (shouldSwitch) {
                                    console.log("[CameraDiagnostic] Switching to optimal camera device:", optimalDevice.deviceId, optimalDevice.label);
                                    app.deviceCamera.setDeviceId(optimalDevice.deviceId).catch(e => console.warn("[CameraDiagnostic] Failed switching camera:", e));
                                }
                            }).catch(e => console.warn("[CameraDiagnostic] enumerateDevices error:", e));
                        }
                        
                        if (app.deviceCamera.texture) {
                            app.deviceCamera.texture.needsUpdate = true;
                        }
                    }

                    // Wait for 1 more frame just to ensure video size is propagated to DOM
                    await new Promise(r => setTimeout(r, 50)); 
                    console.log("[DEBUG-SCAN] deviceCamera hardware is successfully streaming.");
                }
            } else {
                const canvas = document.getElementById('process-canvas');
                await camera.captureFrame(canvas, false); 
            }

            if (typeof scanningWeb !== 'undefined' && scanningWeb) {
                scanningWeb.show();
            }
            
            // Update all visual lights (skip any card actively being dragged)
            virtualLights.forEach(vl => {
                if (vl.isDragging) return;
                try {
                    vl.updateVisuals();
                } catch (e) {
                    console.warn("[toggleScan] vl.updateVisuals error:", e);
                }
            });
            
            hud.speak("Room scanning started. Slowly pan your head around the room to detect smart devices.");
            hud.log("Scanning Active...", '#00FF00');

        } else {
            // --- STOPPING SCAN ---
            if (typeof scanningWeb !== 'undefined' && scanningWeb) {
                scanningWeb.hide();
            }
            
            // Pause camera video element decoding to release CPU/GPU memory & bandwidth
            if (hud.mode !== '2D') {
                const app = xb.core;
                if (app && app.deviceCamera && app.deviceCamera.video) {
                    try {
                        app.deviceCamera.video.pause();
                        console.log("[toggleScan] Camera hardware video paused for resting mode.");
                    } catch (e) {
                        console.warn("[toggleScan] Video pause error:", e);
                    }
                }
            }

            // Re-enable depth mesh Z-buffer occluder for resting mode with polygon offset
            if (typeof xb !== 'undefined' && xb.core && xb.core.depth && xb.core.depth.depthMesh) {
                const dm = xb.core.depth.depthMesh;
                dm.visible = true;
                if (dm.material) {
                    dm.material.depthWrite = true;
                    dm.material.polygonOffset = true;
                    dm.material.polygonOffsetFactor = 1.0;
                    dm.material.polygonOffsetUnits = 1.0;
                }
            }

            // Ensure all unpaired cards sit safely in front of the active plane (walls / ceilings)
            let activeCam = null;
            try {
                if (xb.renderer && xb.renderer.xr && xb.renderer.xr.isPresenting) {
                    activeCam = xb.renderer.xr.getCamera();
                } else if (xb.camera) {
                    activeCam = xb.camera;
                }
            } catch (_) {}

            if (activeCam && typeof xb !== 'undefined' && xb.core && xb.core.depth && xb.core.depth.depthMesh) {
                const dm = xb.core.depth.depthMesh;
                const camPos = new THREE.Vector3();
                activeCam.getWorldPosition(camPos);

                virtualLights.forEach(vl => {
                    const isPaired = !!(vl.realDevice || vl.linkedNodeId || vl.isLightingGroup);
                    if (!isPaired && !vl.hasBeenMoved) {
                        const cardPos = new THREE.Vector3();
                        vl.getWorldPosition(cardPos);
                        const distToCard = camPos.distanceTo(cardPos);
                        if (distToCard > 0.1) {
                            const dir = new THREE.Vector3().subVectors(cardPos, camPos).normalize();
                            const ray = new THREE.Raycaster(camPos, dir, 0.1, distToCard + 0.5);
                            const hits = ray.intersectObject(dm, true);
                            if (hits && hits.length > 0 && hits[0].distance <= (distToCard + 0.05)) {
                                const safeDist = Math.max(0.55, hits[0].distance - 0.08);
                                const targetPos = camPos.clone().add(dir.multiplyScalar(safeDist));
                                vl.position.copy(targetPos);
                                vl.lookAt(camPos);
                                vl.updateMatrixWorld(true);
                                console.log(`[toggleScan] Adjusted unpaired card '${vl.labelText}' in front of active plane at ${safeDist.toFixed(2)}m (surface at ${hits[0].distance.toFixed(2)}m)`);
                            }
                        }
                    }
                });
            }
            
            // Update all visual lights to toggle draggability ON (if unpaired)
            virtualLights.forEach(vl => {
                if (vl.isDragging) return;
                try {
                    vl.updateVisuals();
                } catch (e) {
                    console.warn("[toggleScan] vl.updateVisuals error:", e);
                }
            });

            // Inform OcclusionManager: Resume line-of-sight occlusion on fresh panels
            if (typeof occlusionManager !== 'undefined' && occlusionManager) {
                occlusionManager.setScanningMode(false, virtualLights);
            }
            
            const unpairedCount = virtualLights.filter(vl => !vl.realDevice && !vl.linkedNodeId && !vl.isLightingGroup).length;
            if (unpairedCount > 0) {
                hud.speak(`Scanning paused. ${unpairedCount} detected ${unpairedCount === 1 ? 'device is' : 'devices are'} ready to pair. Point at a card and select Pair Device.`);
            } else {
                hud.speak("Scanning paused. No new unpaired devices detected.");
            }
            hud.log("Scanning Paused", '#FFFF00');
        }
    } catch (err) {
        console.error("[toggleScan] Execution error:", err);
        hud.speak("Scanning encountered an error. Please check camera permissions and try again.");
        hud.log("Scan error: " + (err.message || err), '#FF4444');
    } finally {
        isToggling = false;
    }
}

async function startAssignmentFlow() {
    const btn = document.getElementById('scan-now-btn');
    
    // Lock UI
    isConfiguring = true;
    if (btn) {
        btn.disabled = true;
        btn.innerText = "Configuring... (Locked)";
        btn.style.background = "#999";
        btn.style.cursor = "not-allowed";
    }

    // Refresh Devices to ensure list is up to date
    hud.speak("Refreshing device list...");
    await refreshRealDevices();

    configIndex = 0;
    if (virtualLights.length === 0) {
        // hud.speak("No lights found to configure.");
        // endAssignmentFlow();
        // return;
        // User might want to pair a device even if we haven't "found" one visually? 
        // No, the flow is "Scan -> Detect -> Configure".
        // Use "No lights found" logic as is.
        hud.speak("No lights found to configure.");
        endAssignmentFlow();
        return;
    }
    configureNextLight();
}

async function refreshRealDevices() {
    try {
        console.log("Fetching Smart Home Devices...");
        const devices = await smartHome.listDevices();
        console.log("Raw Devices Returned:", devices);
        
        realDevices = devices;
        
        console.log(`Loaded Devices: ${realDevices.length}`);

        if (realDevices.length === 0) {
            console.log("No existing devices found. User can pair later.");
        } else {
            console.log(`Found ${realDevices.length} Real Devices.`);
        }
        
        // Update Links whenever devices change
        linkLightsToDevices();
        
    } catch (e) {
        console.error("Failed to list real devices", e);
        hud.speak("Failed to fetch devices. Check console.");
    }
}

function endAssignmentFlow() {
    isConfiguring = false;
    const btn = document.getElementById('scan-now-btn');
    if (btn) {
        btn.disabled = false;
        btn.innerText = "Start Scanning ▶️";
        btn.style.background = "#4285f4"; // Blue
        btn.style.cursor = "pointer";
    }
}

function configureNextLight() {
    if (configIndex >= virtualLights.length) {
        hud.speak("All lights configured.");
        // Clear Highlights?
        endAssignmentFlow();
        return;
    }
    
    // In 2D Desktop mode, virtualLights might be just data objects, not meshes.
    // We need to handle that.
    const vl = virtualLights[configIndex];
    selectedLight = vl;
    
    // Highlight (3D Overlay or 2D Box Color change?)
    // For 2D, we can update drawing via HUD?
    // Let's modify the 'vl' object to have a 'highlight' property which HUD reads.
    // If vl extends xb.Script (3D), it has a mesh.
    
    if (vl.mesh) {
        vl.mesh.material.color.setHex(0x00FFFF); // Cyan Highlight
    } else {
        // Desktop 2D fallback: We can't easily change color of drawn box unless we update HUD state.
        // hud.highlightLight(configIndex)?
        // For now, let's just log.
    }
    
    hud.speak(`Configuring Device ${configIndex + 1}. Select a device from the list.`);
    
    const menuItems = [...realDevices];

    // Open Menu
    // We reuse openSearchMenu logic but specific to this flow
    menu.show(menuItems, async (device) => {
        // Normal Select
        vl.realDevice = device;
        if (vl.mesh) vl.mesh.material.color.setHex(0x00FF00); // Green (Done)
        hud.speak(`Linked Light to ${device.traits?.["sdm.devices.traits.Info"]?.customName || "Device"}`);
        
        // Fetch current state and update immediately
        if (typeof smartHome !== 'undefined') {
            smartHome.getLightState(device.id).then(isOn => {
                if (isOn !== null) {
                    vl.isOn = isOn;
                    if (vl.updateVisuals) vl.updateVisuals();
                    if (typeof hud !== 'undefined' && hud.drawLights) hud.drawLights(virtualLights);
                }
            });
        }
        
        // Next
        configIndex++;
        // Small delay
        setTimeout(configureNextLight, 1000);
        
    }, (text) => hud.speak(text));
}

// Removed Voice Command and Speech Recognition logic completely per user request


// Updated spawnVirtualLights with category-aware proximity gating, same-scan preservation,
// side-by-side de-overlapping, and detailed DevTools diagnostics
async function spawnVirtualLights(lights, cameraMatrix) {
    if (!lights || !Array.isArray(lights) || lights.length === 0) return;

    const scanDiag = {
        timestamp: new Date().toISOString(),
        detectedCount: lights.length,
        hasCameraMatrix: !!cameraMatrix,
        preExistingCount: virtualLights.length,
        items: []
    };
    console.groupCollapsed(`[SpawnDiag] Processing ${lights.length} detected device(s) (existing=${virtualLights.length}, hasCamMatrix=${!!cameraMatrix})`);
    console.log('[SpawnDiag] Raw detections:', JSON.parse(JSON.stringify(lights)));

    const SAME_CATEGORY_THRESHOLD = 0.35; // 35cm dedupe against pre-existing card of same category
    const DIFF_CATEGORY_THRESHOLD = 0.12; // 12cm only for different-category pre-existing cards (e.g. camera next to lamp)
    const MIN_CARD_SEPARATION = 0.38;     // Nudge cards apart if two distinct devices project on top of each other
    const _checkPos = new THREE.Vector3();

    // Snapshot pre-existing cards so two distinct devices detected in the SAME scan frame never block each other
    const preExistingCards = [...virtualLights];

    // Get Camera for projection
    let cam = null;
    try {
        if (xb.renderer && xb.renderer.xr && xb.renderer.xr.isPresenting) {
            cam = xb.renderer.xr.getCamera();
        }
    } catch (err) { console.warn("[SpawnDiag] XR Camera error:", err); }
    if (!cam) {
        cam = xb.camera || xb.core?.camera || null;
    }

    // Derive camera right & up axes for fallback projection and side-by-side de-overlapping
    const camRight = new THREE.Vector3(1, 0, 0);
    const camUp = new THREE.Vector3(0, 1, 0);
    if (cameraMatrix) {
        const rotMat = new THREE.Matrix4().extractRotation(cameraMatrix);
        camRight.set(1, 0, 0).applyMatrix4(rotMat).normalize();
        camUp.set(0, 1, 0).applyMatrix4(rotMat).normalize();
    } else if (cam && typeof cam.getWorldQuaternion === 'function') {
        const camQuat = new THREE.Quaternion();
        cam.getWorldQuaternion(camQuat);
        camRight.set(1, 0, 0).applyQuaternion(camQuat).normalize();
        camUp.set(0, 1, 0).applyQuaternion(camQuat).normalize();
    }

    const newlySpawned = [];

    for (let idx = 0; idx < lights.length; idx++) {
        const l = lights[idx];
        const rawLabel = l.label || (l.category ? `Smart ${toTitleCase(l.category)}` : "Device");
        const label = toTitleCase(rawLabel);
        const normCategory = (l.category || 'light').toLowerCase();

        // Safeguard: if Gemini returned 0..1000 coordinates instead of 0..1, normalize them
        const maxCoord = Math.max(l.xmin || 0, l.xmax || 0, l.ymin || 0, l.ymax || 0);
        const coordScale = maxCoord > 1.5 ? 1000.0 : 1.0;
        const xmin = (l.xmin || 0) / coordScale;
        const xmax = (l.xmax || 0) / coordScale;
        const ymin = (l.ymin || 0) / coordScale;
        const ymax = (l.ymax || 0) / coordScale;

        const cx = (xmin + xmax) / 2;
        const cy = (ymin + ymax) / 2;
        const boxSize = Math.max(xmax - xmin, ymax - ymin);

        let z = -1.15;
        if (boxSize > 0) {
            const size = Math.max(0.05, boxSize);
            z = -Math.max(0.75, Math.min(1.45, 0.15 / size));
        }

        let vH = 1.8;
        let vW = 3.2;
        if (cam && cam.isPerspectiveCamera && Number.isFinite(cam.fov) && cam.fov > 0 && Number.isFinite(cam.aspect) && cam.aspect > 0) {
            vH = 2 * Math.tan(THREE.MathUtils.degToRad(cam.fov / 2)) * Math.abs(z);
            vW = vH * cam.aspect;
        }

        const x = (cx - 0.5) * vW;
        const y = -(cy - 0.5) * vH;

        const candidatePos = new THREE.Vector3();
        let lookTarget = null;
        let surfaceDist = null;
        let finalDist = Math.abs(z);

        if (cameraMatrix) {
            const camPos = new THREE.Vector3().setFromMatrixPosition(cameraMatrix);
            const rayDir = new THREE.Vector3(x, y, z).normalize().transformDirection(cameraMatrix);

            // Probe real physical wall/ceiling depth
            if (typeof xb !== 'undefined' && xb.core && xb.core.depth && typeof xb.core.depth.getDepth === 'function') {
                try {
                    const d = xb.core.depth.getDepth(cx, cy);
                    if (d > 0.35 && d < 6.0) surfaceDist = d;
                } catch (_) {}
            }
            if (!surfaceDist && typeof xb !== 'undefined' && xb.core && xb.core.depth && xb.core.depth.depthMesh) {
                try {
                    const dm = xb.core.depth.depthMesh;
                    const testRay = new THREE.Raycaster(camPos, rayDir, 0.2, 6.0);
                    const hits = testRay.intersectObject(dm, true);
                    if (hits && hits.length > 0 && hits[0].distance > 0.35) {
                        surfaceDist = hits[0].distance;
                    }
                } catch (_) {}
            }

            finalDist = surfaceDist !== null ? Math.max(0.55, surfaceDist - 0.08) : Math.max(0.75, Math.min(1.05, Math.abs(z)));
            candidatePos.copy(camPos).add(rayDir.clone().multiplyScalar(finalDist));

            let currentCam = xb.camera;
            try {
                if (xb.renderer && xb.renderer.xr && xb.renderer.xr.isPresenting) {
                    currentCam = xb.renderer.xr.getCamera();
                }
            } catch (_) {}
            lookTarget = currentCam ? currentCam.position : camPos;
        } else if (cam && typeof cam.getWorldPosition === 'function') {
            const camPos = new THREE.Vector3();
            const camDir = new THREE.Vector3();
            cam.getWorldPosition(camPos);
            cam.getWorldDirection(camDir);
            finalDist = Math.max(0.75, Math.min(1.05, Math.abs(z)));
            candidatePos.copy(camPos)
                .add(camDir.multiplyScalar(finalDist))
                .addScaledVector(camRight, x * 0.65)
                .addScaledVector(camUp, y * 0.65);
            candidatePos.y = Math.max(0.8, candidatePos.y);
            lookTarget = camPos;
        } else {
            candidatePos.set(x, 1.4 + y, z);
        }

        // Category-aware Spatial Proximity Gating against PRE-EXISTING cards only
        let blockedBy = null;
        let nearestPreDist = Infinity;
        let nearestPreLabel = null;
        for (const existing of preExistingCards) {
            if (!existing) continue;
            existing.getWorldPosition(_checkPos);
            const distToExisting = _checkPos.distanceTo(candidatePos);
            if (distToExisting < nearestPreDist) {
                nearestPreDist = distToExisting;
                nearestPreLabel = `${existing.labelText || existing.category} (${existing.category})`;
            }
            const existingCat = (existing.category || existing.realDevice?.domain || '').toLowerCase();
            const isSameCategory = (existingCat === normCategory) ||
                ((existingCat.includes('light') || existingCat.includes('lamp')) && (normCategory.includes('light') || normCategory.includes('lamp'))) ||
                ((existingCat.includes('camera') || existingCat.includes('doorbell')) && (normCategory.includes('camera') || normCategory.includes('doorbell')));
            const threshold = isSameCategory ? SAME_CATEGORY_THRESHOLD : DIFF_CATEGORY_THRESHOLD;

            if (distToExisting < threshold) {
                blockedBy = {
                    label: existing.labelText || existing.originalLabel,
                    category: existingCat,
                    dist: +distToExisting.toFixed(2),
                    threshold
                };
                break;
            }
        }

        if (blockedBy) {
            const entry = {
                idx, label, category: normCategory,
                bbox: { xmin: +xmin.toFixed(2), xmax: +xmax.toFixed(2), ymin: +ymin.toFixed(2), ymax: +ymax.toFixed(2), coordScale },
                surfaceDist: surfaceDist !== null ? +surfaceDist.toFixed(2) : null,
                finalDist: +finalDist.toFixed(2),
                candidatePos: { x: +candidatePos.x.toFixed(2), y: +candidatePos.y.toFixed(2), z: +candidatePos.z.toFixed(2) },
                decision: 'SKIPPED_PROXIMITY',
                blockedBy
            };
            scanDiag.items.push(entry);
            console.log(`[SpawnDiag] SKIPPED '${label}' (${normCategory}) — within ${blockedBy.dist}m (< ${blockedBy.threshold}m) of existing '${blockedBy.label}' (${blockedBy.category})`);
            continue;
        }

        // Side-by-side de-overlap nudge: if another card (including one just spawned in this scan) is too close,
        // nudge horizontally along camera right/left so BOTH UICards remain clearly separated and clickable
        let nudged = false;
        for (let attempt = 1; attempt <= 6; attempt++) {
            const overlapsAny = virtualLights.some(existing => {
                if (!existing) return false;
                existing.getWorldPosition(_checkPos);
                return _checkPos.distanceTo(candidatePos) < MIN_CARD_SEPARATION;
            });
            if (!overlapsAny) break;
            const sign = (attempt % 2 === 1) ? 1 : -1;
            const step = Math.ceil(attempt / 2) * MIN_CARD_SEPARATION;
            candidatePos.addScaledVector(camRight, sign * step * 0.65);
            nudged = true;
        }

        try {
            // Create new 3D panel with standardized title-cased label
            const normItem = { ...l, xmin, xmax, ymin, ymax };
            const vLight = new VirtualLight3D(normItem, label, 0.36, 0.5);
            const targetVisibleWidth = Math.max(0.36, (xmax - xmin) * vW * 1.2);
            const uniformScale = Math.max(1.0, Math.min(1.25, targetVisibleWidth / 0.36));
            vLight.scale.setScalar(uniformScale);

            vLight.position.copy(candidatePos);
            if (lookTarget) vLight.lookAt(lookTarget);
            vLight.updateMatrixWorld(true);

            virtualLights.push(vLight);
            newlySpawned.push(vLight);
            xb.add(vLight);

            const entry = {
                idx, label, category: normCategory,
                bbox: { xmin: +xmin.toFixed(2), xmax: +xmax.toFixed(2), ymin: +ymin.toFixed(2), ymax: +ymax.toFixed(2), coordScale },
                surfaceDist: surfaceDist !== null ? +surfaceDist.toFixed(2) : null,
                finalDist: +finalDist.toFixed(2),
                nearestPreDist: Number.isFinite(nearestPreDist) ? +nearestPreDist.toFixed(2) : null,
                nearestPreLabel,
                pos: { x: +vLight.position.x.toFixed(2), y: +vLight.position.y.toFixed(2), z: +vLight.position.z.toFixed(2) },
                decision: nudged ? 'SPAWNED_NUDGED' : 'SPAWNED'
            };
            scanDiag.items.push(entry);
            console.log(`[SpawnDiag] ${entry.decision} '${label}' (${normCategory}) at (${entry.pos.x}, ${entry.pos.y}, ${entry.pos.z}) [dist=${entry.finalDist}m, surface=${entry.surfaceDist ?? 'none'}]`);
        } catch (spawnErr) {
            const entry = { idx, label, category: normCategory, decision: 'ERROR', error: spawnErr?.message || String(spawnErr) };
            scanDiag.items.push(entry);
            console.error(`[SpawnDiag] ERROR spawning '${label}' (${normCategory}):`, spawnErr);
        }
    }

    scanDiag.spawnedCount = newlySpawned.length;
    scanDiag.totalCardsAfter = virtualLights.length;
    if (typeof window !== 'undefined') {
        window._lastScanDebug = scanDiag;
        if (!window.dumpScanState) {
            window.dumpScanState = () => {
                console.group('%c=== [XRHome Last Scan Diagnostic] ===', 'color: #00ddff; font-weight: bold;');
                console.log(window._lastScanDebug);
                if (window._lastScanDebug?.items) console.table(window._lastScanDebug.items);
                console.groupEnd();
                return window._lastScanDebug;
            };
        }
    }
    console.log(`[SpawnDiag] Summary: detected=${lights.length}, spawned=${newlySpawned.length}, totalCards=${virtualLights.length}`);
    console.groupEnd();

    if (newlySpawned.length > 0) {
        const activeCam = getActiveXRCamera() || cam;
        const spokenSummary = describeDetectedDevices(newlySpawned, activeCam);
        if (spokenSummary) {
            hud.speak(spokenSummary);
        }
    }

    // Refresh visuals for any existing lights (skip cards actively being dragged)
    for (const vl of virtualLights) {
        if (vl.isDragging) continue;
        if (vl.updateVisuals) vl.updateVisuals();
    }

    // Re-Link
    linkLightsToDevices();
 } 



 function linkLightsToDevices() {
     console.log("[Link] Updating Links between Virtual Lights and Real Devices...");
     if (virtualLights.length === 0) return;
     
     for (const vl of virtualLights) {
         let matchedDevice = null;

         if (vl.unpaired) {
             if (vl.realDevice) {
                 vl.realDevice = null;
                 if (vl.updateVisuals) vl.updateVisuals();
             }
             continue;
         }

         // A. Check Explicit Link (nodeId or entity_id)
         if (vl.linkedNodeId) {
              matchedDevice = (smartHome && smartHome.devices && smartHome.devices.get(vl.linkedNodeId)) ||
                  realDevices.find(d => d.id === vl.linkedNodeId || d.nodeId === vl.linkedNodeId);
         }
         
         // B. Check Label Match (Name-based) - only if explicit and not original label
         if (!matchedDevice && vl.labelText && vl.labelText !== vl.originalLabel) {
             matchedDevice = realDevices.find(d => d.name === vl.labelText || (d.traits && d.traits["sdm.devices.traits.Info"]?.customName === vl.labelText));
         }

         if (matchedDevice) {
              if (vl.realDevice !== matchedDevice) {
                  vl.realDevice = matchedDevice;
                  // If we didn't have ID, save it now
                  vl.linkedNodeId = matchedDevice.id; 
                  
                  const devName = matchedDevice.traits?.["sdm.devices.traits.Info"]?.customName || matchedDevice.name || "Device";
                  console.log(`[Link] Linked '${vl.labelText}' <-> Device: ${devName} (ID: ${matchedDevice.id})`);
                  if (!vl._justPairedAt || (Date.now() - vl._justPairedAt > 3000)) {
                      hud.speak(`Linked to ${devName}.`, { interrupt: false });
                  }
                  if (vl.mesh) vl.mesh.material.color.setHex(0x00FF00); // Green (Linked)
                  if (vl.updateVisuals) vl.updateVisuals();
              }
         } else {
              const stillInSmartHome = vl.linkedNodeId && smartHome && smartHome.devices && smartHome.devices.has(vl.linkedNodeId);
              if (!stillInSmartHome && vl.realDevice && realDevices.length > 0) {
                   console.log(`[Link] Unlinked '${vl.labelText}'`);
                   vl.realDevice = null;
                   if (vl.mesh) vl.mesh.material.color.setHex(0xFFFF00); // Yellow (Unlinked)
                   if (vl.updateVisuals) vl.updateVisuals();
              }
          }

          // Poll State if linked (Throttle during scan)
          if (vl.realDevice && smartHome && !isScanning) {
              const isLock = (vl.realDevice.domain === 'lock' || vl.category === 'lock' || vl.realDevice.id.startsWith('lock.'));
              const currentDev = smartHome.devices.get(vl.realDevice.id);
              if (currentDev) {
                  const stateChanged = (vl.realDevice.state !== currentDev.state) ||
                                       (vl.isOn !== currentDev.isOn) ||
                                       (vl.realDevice.battery !== currentDev.battery) ||
                                       (vl.realDevice.fanSpeed !== currentDev.fanSpeed) ||
                                       (vl.realDevice.current_position !== currentDev.current_position) ||
                                       (vl.realDevice.obstruction !== currentDev.obstruction);
                  if (isLock) {
                      console.log(`[HA-DEBUG:linkLightsToDevices:LOCK-CHECK] ${vl.labelText} (${vl.realDevice.id}): vlState='${vl.realDevice.state}', vlIsOn=${vl.isOn} vs mapState='${currentDev.state}', mapIsOn=${currentDev.isOn}, stateChanged=${stateChanged}`);
                  }
                  if (stateChanged) {
                      if (isLock) {
                          console.warn(`[HA-DEBUG:linkLightsToDevices:LOCK-OVERWRITE!] Syncing/Overwriting Lock ${vl.labelText} from state='${vl.realDevice.state}'/isOn=${vl.isOn} to state='${currentDev.state}'/isOn=${currentDev.isOn}`);
                      } else {
                          console.log(`[Poll] Syncing State for ${vl.labelText}: ${currentDev.state || (currentDev.isOn ? 'ON' : 'OFF')}`);
                      }
                      vl.realDevice = currentDev;
                      vl.isOn = currentDev.isOn;
                      if (vl.mesh) {
                          const color = vl.isOn ? 0xFFFFFF : 0x00FF00;
                          vl.mesh.material.color.setHex(color);
                          vl.mesh.material.emissive.setHex(color);
                          vl.mesh.material.emissiveIntensity = vl.isOn ? 1.0 : 0.2;
                      }
                      if (vl.updateVisuals) {
                          vl.updateVisuals();
                      }
                      if (hud && hud.drawLights) hud.drawLights(virtualLights);
                  }
              }
          }
     }
     
     // Update HUD
     if(hud && hud.drawLights) hud.drawLights(virtualLights);
 }


// --- Global Helpers ---
function createPassthrough() {
    // In WebXR AR, the browser handles passthrough naturally.
    // Creating a plane with the webcam feed (videoTex) often shows the "User Facing" camera 
    // or an Avatar in some browsers/devices (like Quest), which overlays the real world.
    // User requested "Virtual camera overlay... isn't needed".
    // So we DISABLING this manual plane creation.
    
    console.log("Skipping manual VideoPlane creation for AR (using native passthrough)");
    return;

    /* REPLACED: 
    if (!camera.videoElement) return;
    const videoTex = new THREE.VideoTexture(camera.videoElement);
    ...
    xb.add(videoPlane);
    */
}

// createStatusText - REMOVED (Replaced by HUDManager)

// createStatusText - REMOVED (Replaced by HUDManager)

// Interaction System for Gestures
// We register a global system to check hands against our virtual lights
class GestureSystem {
    update(dt) {
        // Access Hands safely
        const hands = (typeof xb.get === 'function' ? xb.get()?.hands?.hands : xb.core?.hands?.hands) || [];
        
        for (const hand of hands) {
            if (!hand || !hand.joints['index-finger-tip'] || !hand.joints['thumb-tip']) continue;
            
            const indexTip = hand.joints['index-finger-tip'].position;
            const thumbTip = hand.joints['thumb-tip'].position;
            
            // 1. Pinch Detection
            const pinchDist = indexTip.distanceTo(thumbTip);
            const isPinching = pinchDist < 0.02; // 2cm
            const pinchCenter = new THREE.Vector3().addVectors(indexTip, thumbTip).multiplyScalar(0.5);


            // B. Check against lights
            for (const vl of virtualLights) {
                if (!vl || !vl.mesh) continue;
                // Get world position of light mesh
                const lightPos = new THREE.Vector3();
                vl.mesh.getWorldPosition(lightPos);
                
                // 1. Check Icon Hit (Pairing)
                let iconHit = false;
                if (vl.iconHitMesh) {
                     const iconPos = new THREE.Vector3();
                     vl.iconHitMesh.getWorldPosition(iconPos);
                     if (pinchCenter.distanceTo(iconPos) < 0.15) { // 15cm radius around icon
                          iconHit = true;
                          if (isPinching && !vl.lastPinch) {
                              console.log("Pinch Icon -> Configure");
                              startAssignmentFlow(vl);
                          }
                     }
                }
                
                if (iconHit) {
                    vl.lastPinch = isPinching;
                    continue; 
                }

                // 2. Check Main Mesh Hit (Toggle)
                const distToLight = pinchCenter.distanceTo(lightPos);
                
                if (distToLight < 0.3) { // 30cm interaction radius (Box)
                    if (isPinching && !vl.lastPinch) {
                        // Pinch Start -> Toggle
                        vl.toggle();
                    }
                }
                vl.lastPinch = isPinching;
            }
        }
    }
}

// Register System
// xb.registerSystem(new GestureSystem()); // If XRBlocks has system registry
// Or just hook into a global loop or behavior.
// For simplicity, let's attach this logic to the VirtualLight behavior or a Global Manager Behavior.

class GlobalManager extends xb.Script {
    onStart() {
        this.gestureSystem = new GestureSystem();
    }
    
    onUpdate(dt) {
        this.gestureSystem.update(dt);
        if (hud && typeof hud.enforceDepth === 'function') {
            hud.enforceDepth();
        }
        if (hud && hud.panel && hud.panel.update) {
            hud.panel.update();
        }
        if (typeof virtualLights !== 'undefined' && virtualLights && virtualLights.length > 0) {
            const scanningActive = typeof isScanning !== 'undefined' && isScanning;
            for (const vl of virtualLights) {
                if (!vl) continue;
                const isPaired = !!(vl.realDevice || vl.linkedNodeId || vl.isLightingGroup);
                const isLocked = isPaired && (!vl.isLightingGroup || vl.isPositionLocked);
                const isBypassed = scanningActive || !isLocked || vl.isSelectingDevice || vl.isSummonedToFoV || vl.isDragging;
                if (isBypassed && typeof vl.enforceDepth === 'function') {
                    vl.enforceDepth(true);
                }
            }
        }
    }
}
xb.add(new GlobalManager());


// --- Interaction (Mouse/Touch Raycasting) ---
// raycaster defined globally at top
const mouse = new THREE.Vector2();

window.addEventListener('pointerdown', (event) => {
    // if (menu.visible) return; // REMOVED: menu is undefined

    // Aspect Ratio Correction for object-fit: cover
    const video = camera.videoElement;
    if (!video || !video.videoWidth) return;

    const vw = video.videoWidth;
    const vh = video.videoHeight;
    const sw = window.innerWidth;
    const sh = window.innerHeight;
    
    // Scale: "Cover" means max of width/height ratios
    const scale = Math.max(sw / vw, sh / vh);
    const displayedW = vw * scale;
    const displayedH = vh * scale;
    
    // Offsets to center the scaled video
    const offsetX = (sw - displayedW) / 2;
    const offsetY = (sh - displayedH) / 2;
    
    // Convert Screen Click -> Image Space
    const clickX = event.clientX - offsetX;
    const clickY = event.clientY - offsetY;
    
    const normX = clickX / displayedW;
    const normY = clickY / displayedH;

    // Check HUD UI First (Screen Coordinates)
    const hudAction = hud.checkClick(event.clientX, event.clientY);
    if (hudAction) {
        if (hudAction.type === 'SCAN') {
            console.log("HUD Scan Clicked");
            toggleScan();
        } else if (hudAction.type === 'AUDIO_TOGGLE') {
            console.log("HUD Audio Toggle Clicked");
            hud.toggleAudio();
        } else if (hudAction.type === 'CONFIG') {
            const l = hudAction.light;
            const vl = virtualLights[hudAction.index];
            console.log("HUD Config Clicked:", l.label, vl);
            
            if (vl.realDevice) {
                // --- UNPAIR FLOW ---
                const devName = vl.realDevice.name || vl.labelText || 'device';
                hud.speak(`Unpairing ${devName}.`);
                hud.log(`Unpairing ${vl.realDevice.id}...`, '#FFFF00');
                
                smartHome.unpairDevice(vl.realDevice.id).then(success => {
                    if (success) {
                        hud.speak(`${devName} unpaired and removed.`);
                        hud.log("Unpaired & Removed.", '#00FF00');
                        
                        // Reset State fully
                        vl.realDevice = null;
                        vl.linkedNodeId = null; 
                        vl.isOn = false;        
                        
                        if (vl.updateVisuals) vl.updateVisuals();
                        if (hud && hud.drawLights) hud.drawLights(virtualLights);
                        setTimeout(refreshRealDevices, 500);
                    } else {
                        hud.speak(`Failed to unpair ${devName}.`);
                    }
                });
            } else {
                // --- PAIR FLOW ---
                if (typeof vl.handleConfigClick === 'function') {
                    vl.handleConfigClick();
                } else if (typeof startAssignmentFlow === 'function') {
                    startAssignmentFlow(vl);
                }
            }
        }
        return;
    }
    
    // Check distant security pass-through cards (Lock, Cover, Camera) for pointer activation summon
    if (typeof occlusionManager !== 'undefined' && occlusionManager && virtualLights && virtualLights.length > 0) {
        let activeCam = null;
        try {
            if (xb.renderer && xb.renderer.xr && xb.renderer.xr.isPresenting) {
                activeCam = xb.renderer.xr.getCamera();
            } else if (xb.camera && xb.camera.isCamera) {
                activeCam = xb.camera;
            } else if (typeof xb !== 'undefined' && xb.core && xb.core.camera) {
                activeCam = xb.core.camera;
            }
        } catch (_) {}

        if (activeCam && typeof activeCam.getWorldPosition === 'function') {
            mouse.x = (event.clientX / window.innerWidth) * 2 - 1;
            mouse.y = -(event.clientY / window.innerHeight) * 2 + 1;
            raycaster.setFromCamera(mouse, activeCam);

            const camPos = new THREE.Vector3();
            activeCam.getWorldPosition(camPos);

            let bestSummonCard = null;
            let bestSummonAngle = Infinity;
            for (const vl of virtualLights) {
                if (!vl || vl.isSummonedToFoV || vl._isTransitioningSummon || vl._isTransitioningReturn) continue;
                if (vl._summonCooldownUntil && performance.now() < vl._summonCooldownUntil) continue;
                if (occlusionManager.isSecurityPassThrough(vl)) {
                    const cardPos = new THREE.Vector3();
                    vl.getWorldPosition(cardPos);
                    if (camPos.distanceTo(cardPos) > 0.50) {
                        const match = typeof occlusionManager.isRayNearSecurityCard === 'function'
                            ? occlusionManager.isRayNearSecurityCard(raycaster.ray, vl)
                            : null;
                        if (match && match.angleDeg < bestSummonAngle) {
                            bestSummonAngle = match.angleDeg;
                            bestSummonCard = vl;
                        }
                    }
                }
            }
            if (bestSummonCard) {
                occlusionManager.summonCardToFoV(bestSummonCard, activeCam);
                return;
            }
        }
    }

    // Check Virtual Lights
    for (const vl of virtualLights) {
        if (vl.checkClick(normX, normY)) {
            if (typeof occlusionManager !== 'undefined' && occlusionManager && occlusionManager.isSecurityPassThrough(vl) && !vl.isSummonedToFoV) {
                if (vl._summonCooldownUntil && performance.now() < vl._summonCooldownUntil) {
                    return;
                }
                let activeCam = null;
                try {
                    if (xb.renderer && xb.renderer.xr && xb.renderer.xr.isPresenting) {
                        activeCam = xb.renderer.xr.getCamera();
                    } else if (xb.camera && xb.camera.isCamera) {
                        activeCam = xb.camera;
                    } else if (typeof xb !== 'undefined' && xb.core && xb.core.camera) {
                        activeCam = xb.core.camera;
                    }
                } catch (_) {}
                if (activeCam && activeCam.getWorldPosition) {
                    const camPos = new THREE.Vector3();
                    const cardPos = new THREE.Vector3();
                    activeCam.getWorldPosition(camPos);
                    vl.getWorldPosition(cardPos);
                    if (camPos.distanceTo(cardPos) > 0.50) {
                        occlusionManager.summonCardToFoV(vl, activeCam);
                        return;
                    }
                }
            }
            console.log("Clicked Light:", vl.labelText);
            vl.toggle();
            
            if (vl.mesh) {
                // Flash Highlight
                vl.mesh.material.color.setHex(0xFFFFFF);
                setTimeout(() => {
                    vl.mesh.material.color.setHex(vl.isOn ? 0xFFFFFF : 0xFFFF00);
                }, 200);
            }
            return;
        }
    }
}); 



// Start UI
document.addEventListener('DOMContentLoaded', () => {
    setupUI();
});