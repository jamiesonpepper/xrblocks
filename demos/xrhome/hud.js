import * as THREE from 'three';
import * as xb from 'xrblocks';
import { applyDepthBypassToUIRoot } from './services/occlusion-manager.js?v=22';
import { cleanSpeechText } from './services/audio-guidance.js?v=1';

const AUDIO_GUIDANCE_STORAGE_KEY = 'xrhome_audio_guidance_enabled';

/**
 * HUDManager
 * Renders an immersive 3D spatial menu using xb.SpatialPanel.
 * Implements a flawless, monochromatic Jetpack Glimmer aesthetic.
 */
export class HUDManager {
    constructor() {
        this.mesh = null; // 2D Canvas Mesh (Legacy/2D)
        this.panel = null; // 3D SpatialPanel
        this.grabHandle = null;
        this.grabBar = null;
        this.mode = '3D';
        
        // 2D Canvas for Desktop Mode
        this.canvas = document.createElement('canvas');
        this.ctx = this.canvas.getContext('2d');
        this.lines = []; 
        this.maxLines = 5;
        this.isScanning = false;

        // Audible Guidance Toggle (persisted locally, enabled by default for accessibility)
        this.audioEnabled = this._loadAudioPreference();
        this._lastSpokenText = '';
        this._lastSpokenTime = 0;
        
        // 3D UI Refs
        this.statusText = null;
        this.scanButton = null;
        this.audioToggleButton = null;
        this.clearPairingsButton = null;
        this.onResetPairings = null;
        this.onOpenRoomMenu = null;
        this.onAudioToggle = null;
        this.logGrid = null;
    }

    _loadAudioPreference() {
        try {
            const saved = localStorage.getItem(AUDIO_GUIDANCE_STORAGE_KEY);
            if (saved === null) return true;
            return saved === 'true';
        } catch (_) {
            return true;
        }
    }

    _saveAudioPreference() {
        try {
            localStorage.setItem(AUDIO_GUIDANCE_STORAGE_KEY, String(!!this.audioEnabled));
        } catch (_) {}
    }

    stopSpeaking() {
        if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
            try {
                window.speechSynthesis.cancel();
            } catch (_) {}
        }
    }

    setAudioEnabled(enabled, { announce = true } = {}) {
        const nextState = !!enabled;
        this.audioEnabled = nextState;
        this._saveAudioPreference();

        if (!nextState) {
            this.stopSpeaking();
        }

        if (this.mode === '2D') {
            this.draw2D();
        } else if (this.panel) {
            // Re-render menu to refresh toggle button label, icon, and highlight state cleanly
            this.renderMenu();
        }

        this.log(nextState ? 'Audio Guidance: ON' : 'Audio Guidance: OFF', '#FFFFFF');

        if (announce) {
            if (nextState) {
                this.speak('Audio guidance enabled. Spoken device status and spatial directions are active.', { force: true, interrupt: true });
            } else {
                this.speak('Audio guidance muted.', { force: true, interrupt: true });
            }
        }

        if (this.onAudioToggle) {
            this.onAudioToggle(this.audioEnabled);
        }
    }

    toggleAudio() {
        this.setAudioEnabled(!this.audioEnabled);
    }

    speak(text, options = {}) {
        const {
            interrupt = true,
            force = false,
            dedupeMs = 700,
            rate = 1.0
        } = options || {};

        if (!this.audioEnabled && !force) return;

        const cleaned = cleanSpeechText(text);
        if (!cleaned) return;

        const now = Date.now();
        if (!force && cleaned === this._lastSpokenText && (now - this._lastSpokenTime) < dedupeMs) {
            return;
        }
        this._lastSpokenText = cleaned;
        this._lastSpokenTime = now;

        if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
            try {
                if (interrupt) {
                    window.speechSynthesis.cancel();
                }
                const utterance = new SpeechSynthesisUtterance(cleaned);
                utterance.lang = 'en-US';
                utterance.rate = rate;
                window.speechSynthesis.speak(utterance);
            } catch (err) {
                console.warn('[HUD] Speech synthesis error:', err);
            }
        }
    }
    
    init(parent, mode = '3D') {
        this.mode = mode;
        
        if (mode === '2D') {
            this.init2D(parent);
        } else {
            this.init3D(parent);
        }
    }

    init2D(parent) {
        this.canvas.width = window.innerWidth;
        this.canvas.height = window.innerHeight;
        
        this.canvas.style.position = 'fixed';
        this.canvas.style.top = '0';
        this.canvas.style.left = '0';
        this.canvas.style.width = '100%';
        this.canvas.style.height = '100%';
        this.canvas.style.zIndex = '1000';
        this.canvas.style.pointerEvents = 'none';
        
        window.addEventListener('resize', () => {
             this.canvas.width = window.innerWidth;
             this.canvas.height = window.innerHeight;
             this.draw2D();
        });

        if (parent && parent.appendChild) {
            parent.appendChild(this.canvas);
        } else {
            document.body.appendChild(this.canvas);
        }
        this.draw2D();
    }

    init3D(scene) {
        // Guarantee HUD is anchored in 3D world scene, NEVER head-locked to the Camera
        let worldScene = scene;
        if (!worldScene || worldScene.isCamera || worldScene instanceof THREE.Camera) {
            worldScene = xb.scene || (xb.core && xb.core.scene) || null;
        }
        this.scene = worldScene;
        this.isMenuExpanded = true;

        let cam = null;
        try {
            if (xb.renderer?.xr?.isPresenting) {
                cam = xb.renderer.xr.getCamera();
            } else {
                cam = xb.core?.camera || xb.camera;
            }
        } catch (e) {}

        const camPos = new THREE.Vector3();
        const camDir = new THREE.Vector3();

        if (cam) {
            cam.getWorldPosition(camPos);
            cam.getWorldDirection(camDir);
            // Place 0.95m in front of where the user is looking (ergonomic touch distance)
            this.menuPos = camPos.clone().add(camDir.multiplyScalar(0.95));
            // Set at comfortable chest/eye level
            this.menuPos.y = Math.max(1.15, camPos.y - 0.1);
        } else {
            this.menuPos = new THREE.Vector3(0, 1.35, -0.95);
        }

        this.menuRot = new THREE.Euler(0, 0, 0);
        this.renderMenu();

        if (cam) {
            const targetPos = new THREE.Vector3(camPos.x, this.menuPos.y, camPos.z);
            this.panel.lookAt(targetPos);
            this.menuRot.copy(this.panel.rotation);
            this.syncGrabHandle();
        }
        console.log("HUD initialized in 3D Mode (World Anchor) at Y =", this.menuPos.y);
    }

    renderMenu() {
        if (this.panel) {
            this.menuPos.copy(this.panel.position);
            this.menuRot.copy(this.panel.rotation);
            if (this.panel.parent) {
                this.panel.parent.remove(this.panel);
            } else if (this.scene) {
                this.scene.remove(this.panel);
            } else if (typeof xb.remove === 'function') {
                xb.remove(this.panel);
            }
        }

        if (this.grabHandle) {
            if (this.grabHandle.parent) {
                this.grabHandle.parent.remove(this.grabHandle);
            } else if (this.scene) {
                this.scene.remove(this.grabHandle);
            } else if (typeof xb.remove === 'function') {
                xb.remove(this.grabHandle);
            }
            if (this.grabHandle.geometry) this.grabHandle.geometry.dispose();
            if (this.grabHandle.material) this.grabHandle.material.dispose();
            this.grabHandle = null;
        }

        // Collapsed shows only 1 line, Expanded shows 4
        const maxLines = this.isMenuExpanded ? 4 : 1;
        this.logLines3D = [];
        const logChildren = [];
        for (let i = 0; i < maxLines; i++) {
            const txt = new xb.UIText({
                text: '',
                style: {
                    fontSize: 14,
                    color: '#ffffff',
                    width: '100%',
                }
            });
            this.logLines3D.push(txt);
            logChildren.push(txt);
        }

        const scanStyle = {
            width: '100%',
            height: 40,
            borderRadius: 12,
            backgroundColor: 'rgba(255, 255, 255, 0.18)',
            borderWidth: 1,
            borderColor: '#FFFFFF',
            color: '#FFFFFF',
            ':hover': {
                backgroundColor: 'rgba(255, 255, 255, 0.75)',
                color: '#000000',
                borderColor: '#FFFFFF',
            },
        };

        this.scanButton = new xb.UIButton({
            label: this.isScanning ? "STOP SCAN" : "START SCAN",
            icon: this.isScanning ? "stop" : "search",
            ariaLabel: this.isScanning ? "Stop Scan" : "Start Scan",
            userData: { interactive: true },
            style: scanStyle,
            onClick: () => {
                if (this.onScanToggle) this.onScanToggle();
            }
        });

        const toggleBtn = new xb.UIButton({
            label: this.isMenuExpanded ? '-' : '+',
            ariaLabel: 'Toggle HUD expand',
            userData: { interactive: true },
            style: {
                width: 36,
                height: 36,
                borderRadius: 8,
                backgroundColor: 'rgba(255, 255, 255, 0.15)',
                borderWidth: 1,
                borderColor: '#FFFFFF',
                color: '#FFFFFF',
                ':hover': {
                    backgroundColor: 'rgba(255, 255, 255, 0.75)',
                    color: '#000000',
                    borderColor: '#FFFFFF',
                },
            },
            onClick: () => {
                this.isMenuExpanded = !this.isMenuExpanded;
                this.renderMenu();
                this.speak(this.isMenuExpanded
                    ? 'HUD expanded. Showing Scan, Audio Guidance, Room Menu, and Clear Pairings.'
                    : 'HUD collapsed to compact view. Scan and Audio Guidance remain available.');
            }
        });
        this.toggleBtn = toggleBtn;

        const headerRow = new xb.UIPanel({
            style: {
                width: '100%',
                flexDirection: 'row',
                justifyContent: 'space-between',
                alignItems: 'center',
            },
            children: [
                new xb.UIText({
                    text: "XR Home Control",
                    style: { fontSize: 18, fontWeight: 'bold', color: '#ffffff' }
                }),
                toggleBtn
            ]
        });

        const logPanel = new xb.UIPanel({
            style: {
                width: '100%',
                flexDirection: 'column',
                gap: 4,
                padding: 8,
                backgroundColor: 'rgba(255, 255, 255, 0.08)',
                borderWidth: 1,
                borderColor: 'rgba(255, 255, 255, 0.35)',
                borderRadius: 10,
            },
            children: logChildren
        });

        this.audioToggleButton = new xb.UIButton({
            label: this.audioEnabled ? "AUDIO GUIDANCE: ON" : "AUDIO GUIDANCE: OFF",
            icon: this.audioEnabled ? "volume_up" : "volume_off",
            ariaLabel: this.audioEnabled ? "Mute Audio Guidance" : "Enable Audio Guidance",
            userData: { interactive: true },
            style: {
                width: '100%',
                height: 38,
                borderRadius: 12,
                backgroundColor: this.audioEnabled ? 'rgba(255, 255, 255, 0.28)' : 'rgba(255, 255, 255, 0.10)',
                borderWidth: this.audioEnabled ? 1.5 : 1,
                borderColor: this.audioEnabled ? '#FFFFFF' : 'rgba(255, 255, 255, 0.55)',
                color: '#FFFFFF',
                ':hover': {
                    backgroundColor: 'rgba(255, 255, 255, 0.75)',
                    color: '#000000',
                    borderColor: '#FFFFFF',
                },
            },
            onClick: () => {
                this.toggleAudio();
            }
        });

        const actionButtons = [this.scanButton, this.audioToggleButton];
        if (this.isMenuExpanded) {
            const roomMenuBtn = new xb.UIButton({
                label: "ROOM & DEVICE MENU",
                icon: "meeting_room",
                ariaLabel: "Room and Device Menu",
                userData: { interactive: true },
                style: {
                    width: '100%',
                    height: 38,
                    borderRadius: 12,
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
                onClick: () => {
                    if (this.onOpenRoomMenu) this.onOpenRoomMenu();
                }
            });
            this.roomMenuBtn = roomMenuBtn;
            actionButtons.push(roomMenuBtn);

            this.clearPairingsButton = new xb.UIButton({
                label: "CLEAR PAIRINGS",
                icon: "delete_sweep",
                userData: { interactive: true },
                style: {
                    width: '100%',
                    height: 38,
                    borderRadius: 12,
                    backgroundColor: 'rgba(255, 255, 255, 0.12)',
                    borderWidth: 1,
                    borderColor: 'rgba(255, 255, 255, 0.6)',
                    color: '#FFFFFF',
                    ':hover': {
                        backgroundColor: 'rgba(255, 255, 255, 0.75)',
                        color: '#000000',
                        borderColor: '#FFFFFF',
                    },
                },
                onClick: () => {
                    if (this.onResetPairings) this.onResetPairings();
                }
            });
            actionButtons.push(this.clearPairingsButton);
        }

        const grabBar = new xb.UIPanel({
            style: {
                width: 64,
                height: 5,
                borderRadius: 3,
                backgroundColor: 'rgba(255, 255, 255, 0.40)',
                alignSelf: 'center',
                marginBottom: 2
            }
        });
        this.grabBar = grabBar;

        this.panel = new xb.UICard({
            size: { width: 0.54, height: 'auto' },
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
            children: [
                grabBar,
                headerRow,
                logPanel,
                ...actionButtons
            ]
        });

        // 3D Physical Grab & Raycast Collider for WebXR direct and distant dragging
        // Note: Raw THREE.Mesh CANNOT be added to UICard (.add validates UIElement/TransformScript)
        const grabGeom = new THREE.PlaneGeometry(0.56, this.isMenuExpanded ? 0.56 : 0.32);
        const grabMat = new THREE.MeshBasicMaterial({
            transparent: true,
            opacity: 0.0,
            depthWrite: false,
            side: THREE.DoubleSide
        });
        const grabMesh = new THREE.Mesh(grabGeom, grabMat);
        grabMesh.name = 'HUDGrabHandle';
        this.grabHandle = grabMesh;

        // Ensure standard Three.js raycasting against hud.panel directly hits the physical grab collider
        this.panel.raycast = (raycaster, intersects) => {
            if (this.grabHandle) {
                this.syncGrabHandle();
                const prevLen = intersects.length;
                this.grabHandle.raycast(raycaster, intersects);
                for (let i = prevLen; i < intersects.length; i++) {
                    intersects[i].object = this.panel;
                }
            }
        };

        // Gaze protection: gate UX so gaze can never focus, hover, or select HUD
        if (this.panel.ux) {
            const origUxUpdate = this.panel.ux.update.bind(this.panel.ux);
            this.panel.ux.update = (ctrl, isect) => {
                if (typeof isGazeSource === 'function' && isGazeSource(ctrl)) return;
                if (typeof xb !== 'undefined' && xb.core?.input?.gazeController && ctrl === xb.core.input.gazeController) return;
                return origUxUpdate(ctrl, isect);
            };
        }

        this.panel.position.copy(this.menuPos);
        this.panel.rotation.copy(this.menuRot);

        const targetScene = (this.scene && !this.scene.isCamera) ? this.scene : (xb.scene || null);
        if (targetScene) {
            targetScene.add(this.panel);
            targetScene.add(this.grabHandle);
        } else {
            xb.add(this.panel);
            xb.add(this.grabHandle);
        }

        this.syncGrabHandle();
        this.sync3DLogs();
        this.enforceDepth();
    }

    syncGrabHandle() {
        if (this.grabHandle && this.panel) {
            const normal = new THREE.Vector3(0, 0, -0.005).applyQuaternion(this.panel.quaternion);
            this.grabHandle.position.copy(this.panel.position).add(normal);
            this.grabHandle.quaternion.copy(this.panel.quaternion);
            this.grabHandle.visible = (this.panel.visible !== false);
            this.grabHandle.updateMatrixWorld(true);
        }
    }
    
    enforceDepth() {
        if (!this.panel) return;
        applyDepthBypassToUIRoot(this.panel, true);
    }
    
    sync3DLogs() {
        if (!this.logLines3D) return;
        const maxDisplayed = this.logLines3D.length;
        const startIdx = Math.max(0, this.lines.length - maxDisplayed);
        for (let i = 0; i < maxDisplayed; i++) {
             const lineData = this.lines[startIdx + i];
             if (this.logLines3D[i]) {
                  this.logLines3D[i].text = lineData ? lineData.text : "";
             }
        }
    }

    drawLights(lights) {
        this.currentLights = lights;
        if (this.mode === '2D') this.draw2D();
    }
    
    setScanState(scanning) {
        this.isScanning = scanning;
        if (this.mode === '2D') {
            this.draw2D();
        } else {
            if (this.scanButton) {
                this.scanButton.label = scanning ? "STOP SCAN" : "START SCAN";
                this.scanButton.icon = scanning ? "stop" : "search";
                this.scanButton.ariaLabel = scanning ? "Stop Scan" : "Start Scan";
            } else {
                this.renderMenu();
            }
        }
    }

    draw2D() {
        const ctx = this.ctx;
        const w = this.canvas.width;
        const h = this.canvas.height;
        
        ctx.clearRect(0, 0, w, h);
        this.configRects = []; 
        
        ctx.font = '24px Arial';
        ctx.textAlign = 'left';
        
        this.lines.forEach((line, i) => {
            const y = 100 + i * 35;
            ctx.fillStyle = 'black';
            ctx.fillText(line.text, 22, y + 2);
            ctx.fillStyle = '#ffffff';
            ctx.fillText(line.text, 20, y);
        });

        const scanY = h - 100;
        const isScanning = this.isScanning;
        
        ctx.fillStyle = isScanning ? '#ffffff' : '#444444'; 
        ctx.fillRect(20, scanY, 140, 40);
        
        ctx.fillStyle = isScanning ? '#000000' : '#FFFFFF';
        ctx.textAlign = 'center';
        ctx.font = 'bold 20px Arial';
        ctx.fillText(isScanning ? "STOP SCAN" : "START SCAN", 90, scanY + 28);
        
        this.scanButtonRect = { x: 20, y: scanY, w: 140, h: 40 };

        // 2D Audio Guidance Toggle Button
        const audioX = 176;
        const audioW = 165;
        ctx.fillStyle = this.audioEnabled ? '#ffffff' : '#444444';
        ctx.fillRect(audioX, scanY, audioW, 40);
        ctx.fillStyle = this.audioEnabled ? '#000000' : '#FFFFFF';
        ctx.textAlign = 'center';
        ctx.font = 'bold 18px Arial';
        ctx.fillText(this.audioEnabled ? "AUDIO: ON" : "AUDIO: OFF", audioX + audioW / 2, scanY + 27);
        this.audioButtonRect = { x: audioX, y: scanY, w: audioW, h: 40 };

        if (this.currentLights) {
            const video = document.getElementById('webrtc-video');
            let offsetX = 0, offsetY = 0, displayedW = w, displayedH = h;
            
            if (video && video.videoWidth) {
                const scale = Math.max(w / video.videoWidth, h / video.videoHeight);
                displayedW = video.videoWidth * scale;
                displayedH = video.videoHeight * scale;
                offsetX = (w - displayedW) / 2;
                offsetY = (h - displayedH) / 2;
            }

            this.currentLights.forEach((l, i) => {
                const x1 = offsetX + l.xmin * displayedW;
                const y1 = offsetY + l.ymin * displayedH;
                const bw = (l.xmax - l.xmin) * displayedW;
                const bh = (l.ymax - l.ymin) * displayedH;
                
                const bx = x1;
                const by = y1;

                let color = '#FFFF00'; 
                const isPaired = !!(l.linkedNodeId || l.realDevice);
                const isOn = l.isOn;
                
                if (isPaired) {
                   color = isOn ? '#FFFFFF' : '#00FF00';
                }

                ctx.strokeStyle = color;
                ctx.lineWidth = 3;
                ctx.strokeRect(bx, by, bw, bh);

                ctx.fillStyle = color;
                if (color === '#FFFFFF' || color === '#FFFF00') {
                    ctx.shadowColor = 'black';
                    ctx.shadowBlur = 4;
                } else {
                    ctx.shadowBlur = 0;
                }
                
                ctx.font = 'bold 16px monospace';
                ctx.textAlign = 'center';
                const labelY = by + bh + 20;
                ctx.fillText(l.label || "Light", bx + bw/2, labelY);
                ctx.shadowBlur = 0;

                const cfgX = bx + bw/2 + 60; 
                const cfgY = labelY - 15;
                const cfgSize = 24;

                if (isPaired) {
                    ctx.fillStyle = '#CC0000';
                    ctx.fillRect(cfgX, cfgY, cfgSize, cfgSize);
                    ctx.fillStyle = '#FFF';
                    ctx.font = '16px Arial';
                    ctx.fillText("X", cfgX + 12, cfgY + 18);
                } else {
                    ctx.fillStyle = '#555';
                    ctx.fillRect(cfgX, cfgY, cfgSize, cfgSize);
                    ctx.fillStyle = '#FFF';
                    ctx.font = '12px Arial';
                    ctx.fillText("SET", cfgX + 12, cfgY + 16);
                }

                if (!this.configRects) this.configRects = [];
                this.configRects[i] = { x: cfgX, y: cfgY, w: cfgSize, h: cfgSize, index: i, light: l };
                ctx.shadowBlur = 0;
            });
        }
    }

    checkClick(x, y) {
        if (this.mode !== '2D') return null;
        
        if (this.scanButtonRect) {
            const b = this.scanButtonRect;
            if (x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) {
                return { type: 'SCAN' };
            }
        }

        if (this.audioButtonRect) {
            const a = this.audioButtonRect;
            if (x >= a.x && x <= a.x + a.w && y >= a.y && y <= a.y + a.h) {
                return { type: 'AUDIO_TOGGLE' };
            }
        }
        
        if (this.configRects) {
            for (const r of this.configRects) {
                if (x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) {
                    return { type: 'CONFIG', light: r.light, index: r.index };
                }
            }
        }
        return null;
    }

    log(text, color = '#FFFFFF') {
        this.lines.push({ text, color: '#ffffff', time: Date.now() });
        if (this.lines.length > 5) this.lines.shift();
        
        if (this.mode === '2D') {
            this.draw2D();
        } else if (this.panel) {
            this.sync3DLogs();
        }
        console.log(`[HUD] ${text}`);
    }
    
    update(text) { this.log(text); }
}
