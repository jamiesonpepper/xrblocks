/**
 * gemini-live-guardian.js
 * Always-on sub-second multimodal streaming pipeline over the Gemini Live API:
 * - 16 kHz mono PCM microphone streaming (AudioWorklet with ScriptProcessor fallback)
 * - Adaptive-FPS camera frame streaming (1 FPS calm baseline -> 3 FPS on motion/alert)
 * - Structured alert tool calling (`emit_guardian_alert`) + Tier 3 preemption
 * - Alert deduplication with escalation override
 * - Voice Activity Detection (VAD) barge-in + hands-free voice command triggers
 * - Immediate offline/sensor-loss signaling & exponential-backoff auto-reconnect
 */

import { GoogleGenAI, Modality } from '@google/genai';
import {
  buildGuardianSystemInstruction,
  GUARDIAN_TOOLS,
  normalizeProfile,
} from './profile-config.js';
import { VdoNinjaCameraService } from './vdo-ninja-camera.js';

const LIVE_MODEL_CANDIDATES = [
  'gemini-3.1-flash-live-preview',
  'gemini-2.5-flash-native-audio-preview-12-2025',
  'gemini-2.0-flash-live-001',
];

const BASELINE_FRAME_INTERVAL_MS = 1000; // 1 FPS calm baseline
const BOOSTED_FRAME_INTERVAL_MS = 333;   // ~3 FPS during motion or elevated caution
const BOOST_HOLD_MS = 4500;
const DEDUP_WINDOW_MS = 8000;

const PCM_WORKLET_SOURCE = `
class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._buffer = new Float32Array(2048);
    this._offset = 0;
  }
  process(inputs) {
    const input = inputs[0];
    if (!input || !input[0]) return true;
    const channel = input[0];
    for (let i = 0; i < channel.length; i++) {
      this._buffer[this._offset++] = channel[i];
      if (this._offset >= this._buffer.length) {
        const pcm = new Int16Array(this._buffer.length);
        for (let j = 0; j < this._buffer.length; j++) {
          const s = Math.max(-1, Math.min(1, this._buffer[j]));
          pcm[j] = s < 0 ? s * 0x8000 : s * 0x7fff;
        }
        this.port.postMessage(pcm.buffer, [pcm.buffer]);
        this._offset = 0;
      }
    }
    return true;
  }
}
registerProcessor('aurallision-pcm-processor', PcmCaptureProcessor);
`;

export class GeminiLiveGuardian {
  constructor({
    feedbackEngine,
    videoElement,
    rearVideoElement = null,
    getXRCameraFrameSource = null,
    onEvent,
  }) {
    this.feedback = feedbackEngine;
    this.videoEl = videoElement;
    this.rearVideoEl = rearVideoElement;
    this.getXRCameraFrameSource = getXRCameraFrameSource || (() => null);
    this.onEvent = onEvent || (() => {});

    this.apiKey = '';
    this.profile = null;
    this.ai = null;
    this.session = null;
    this.activeModel = LIVE_MODEL_CANDIDATES[0];

    this.status = 'idle'; // idle | connecting | active | paused | offline | error
    this.isPaused = false;
    this.shouldRun = false;
    this._runGeneration = 0;

    // Media streams (always offscreen — never displayed visually to the viewport)
    this.micStream = null;
    this.camStream = null;
    this.hasMic = false;
    this.hasCam = false;
    this.hasXrRawCam = false;
    this.hasVdoCam = false;
    this.vdoNinjaLink = '';
    this.runtimeContext = {
      opticsMode: 'desktop_2d',
      deviceName: '',
      hasFrontCam: false,
      hasVdoRearCam: false,
    };
    this.captureAudioCtx = null;
    this.audioNode = null;
    this.micSource = null;

    // Optional VDO.Ninja WebRTC rear-camera receiver
    this.vdoService = new VdoNinjaCameraService({
      videoElement: this.rearVideoEl,
      onStateChange: (st) => this._handleVdoStateChange(st),
    });

    // Adaptive camera capture
    this.canvas = document.createElement('canvas');
    this.canvas.width = 640;
    this.canvas.height = 360;
    this.canvasCtx = this.canvas.getContext('2d', { willReadFrequently: true });
    this.prevThumb = null;
    this.frameTimer = null;
    this.boostUntil = 0;
    this.currentFps = 1;

    // Transcripts & alert deduplication
    this.currentInputText = '';
    this.currentOutputText = '';
    this.recentAlerts = new Map();
    this.lastFrameSentAt = 0;

    // Reconnection backoff
    this.reconnectAttempts = 0;
    this.reconnectTimer = null;

    this._onOffline = () => this._handleConnectivityLoss('Network went offline');
    this._onOnline = () => {
      if (this.shouldRun && !this.session) {
        this._scheduleReconnect(300);
      }
    };
  }

  _emit(type, payload = {}) {
    this.onEvent({ type, timestamp: Date.now(), ...payload });
  }

  _setStatus(nextStatus, detail = '') {
    if (this.status === nextStatus && !detail) return;
    this.status = nextStatus;
    this._emit('status', {
      status: nextStatus,
      detail,
      hasMic: this.hasMic,
      hasCam: this.hasCam || this.hasXrRawCam,
      hasVdoCam: this.hasVdoCam,
      fps: this.currentFps,
      model: this.activeModel,
    });
  }

  _handleVdoStateChange(st) {
    const prevStreaming = this.hasVdoCam;
    this.hasVdoCam = Boolean(st.state === 'streaming');
    this._emit('vdo_status', st);

    if (this.hasVdoCam && !prevStreaming && this.shouldRun) {
      if (!this.frameTimer) {
        this._scheduleNextFrame();
      }
      if (this.status === 'active') {
        this._emit('status', {
          status: this.status,
          detail: 'Rear VDO.Ninja camera connected',
          hasMic: this.hasMic,
          hasCam: this.hasCam || this.hasXrRawCam,
          hasVdoCam: this.hasVdoCam,
          fps: this.currentFps,
          model: this.activeModel,
        });
      }
    } else if (!this.hasVdoCam && prevStreaming && this.shouldRun) {
      this._emit('status', {
        status: this.status,
        detail: st.detail || 'Rear VDO.Ninja camera disconnected',
        hasMic: this.hasMic,
        hasCam: this.hasCam || this.hasXrRawCam,
        hasVdoCam: false,
        fps: this.currentFps,
        model: this.activeModel,
      });
    }
  }

  notifyXRCameraAvailability(available) {
    const next = Boolean(available);
    if (this.hasXrRawCam === next) return;
    this.hasXrRawCam = next;
    if (next && this.shouldRun && !this.frameTimer) {
      this._scheduleNextFrame();
    }
    if (this.shouldRun) {
      this._emit('status', {
        status: this.status,
        detail: next ? 'WebXR outward camera active' : this.status,
        hasMic: this.hasMic,
        hasCam: this.hasCam || this.hasXrRawCam,
        hasVdoCam: this.hasVdoCam,
        fps: this.currentFps,
        model: this.activeModel,
      });
    }
  }

  async start({
    apiKey,
    profile,
    vdoNinjaLink = '',
    preAcquiredStreams = null,
    runtimeContext = {},
  }) {
    if (!apiKey || apiKey.trim().length < 10) {
      throw new Error('A valid Gemini API key is required to activate Guardian Mode.');
    }

    await this.stop();

    const gen = ++this._runGeneration;
    this.apiKey = apiKey.trim();
    this.profile = normalizeProfile(profile);
    this.vdoNinjaLink = String(vdoNinjaLink || '').trim();
    this.feedback.setProfile(this.profile);
    this.shouldRun = true;
    this.isPaused = false;
    this.reconnectAttempts = 0;

    window.addEventListener('offline', this._onOffline);
    window.addEventListener('online', this._onOnline);

    this._setStatus('connecting', 'Requesting sensors and opening Gemini Live...');

    // Start optional VDO.Ninja rear-camera WebRTC handshake in parallel
    let vdoConnectRequested = false;
    if (this.vdoNinjaLink) {
      vdoConnectRequested = true;
      this.vdoService.connect(this.vdoNinjaLink).catch((err) => {
        console.warn('[Guardian] VDO.Ninja rear camera warning:', err);
      });
    }

    // Request local mic/camera independently (or adopt pre-acquired gesture streams)
    await this._acquireSensors(preAcquiredStreams);
    if (gen !== this._runGeneration || !this.shouldRun) {
      return false;
    }

    const xrRawAvailable = Boolean(
      this.profile.sensors.camera && this.getXRCameraFrameSource()
    );
    this.hasXrRawCam = xrRawAvailable;

    this.runtimeContext = {
      opticsMode: runtimeContext.opticsMode || 'desktop_2d',
      deviceName: runtimeContext.deviceName || '',
      hasFrontCam: Boolean(this.hasCam || this.hasXrRawCam || runtimeContext.expectXrCam),
      hasVdoRearCam: vdoConnectRequested,
    };

    if (
      !this.hasMic &&
      !this.hasCam &&
      !this.hasXrRawCam &&
      !vdoConnectRequested &&
      !runtimeContext.expectXrCam
    ) {
      this.shouldRun = false;
      this._setStatus(
        'error',
        'No microphone, outward camera, or VDO.Ninja rear camera available. Enable at least one sensor.'
      );
      return false;
    }

    await this._connectLiveSession(gen);
    return this.status === 'active';
  }

  async _selectPreferredOutwardStream(initialStream) {
    if (!navigator.mediaDevices?.enumerateDevices) return initialStream;
    const initialTrack = initialStream?.getVideoTracks?.()?.[0];
    if (!initialTrack) return initialStream;

    const settings = initialTrack.getSettings?.() || {};
    if (settings.facingMode === 'environment') {
      return initialStream;
    }

    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const videoDevices = devices.filter((d) => d.kind === 'videoinput' && d.deviceId);
      const outwardCandidate = videoDevices.find((d) =>
        /\b(passthrough|environment|world|outward|back|rear|external)\b/i.test(
          d.label || ''
        )
      );

      if (outwardCandidate && outwardCandidate.deviceId !== settings.deviceId) {
        const betterStream = await navigator.mediaDevices.getUserMedia({
          video: {
            deviceId: { exact: outwardCandidate.deviceId },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
          audio: false,
        });
        initialStream.getTracks().forEach((t) => t.stop());
        return betterStream;
      }
    } catch {
      // Keep initial stream if switching fails
    }

    return initialStream;
  }

  async _acquireSensors(preAcquiredStreams = null) {
    this.hasMic = false;
    this.hasCam = false;

    if (this.profile.sensors.microphone) {
      try {
        this.micStream =
          preAcquiredStreams?.micStream ||
          (await navigator.mediaDevices.getUserMedia({
            audio: {
              sampleRate: 16000,
              channelCount: 1,
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
            },
          }));
        this.hasMic = true;
        this.micStream.getAudioTracks().forEach((track) => {
          track.onended = () => {
            this.hasMic = false;
            this._emit('sensor_warning', {
              message: 'Microphone stream ended unexpectedly.',
            });
            if (!this.hasCam && !this.hasXrRawCam && !this.hasVdoCam) {
              this._handleConnectivityLoss('Microphone track ended');
            }
          };
        });
      } catch (err) {
        console.warn('[Guardian] Microphone unavailable:', err?.name || err);
        this._emit('sensor_warning', {
          message: 'Microphone permission denied — continuing without audio input.',
        });
      }
    } else if (preAcquiredStreams?.micStream) {
      preAcquiredStreams.micStream.getTracks().forEach((t) => t.stop());
    }

    if (this.profile.sensors.camera) {
      try {
        let rawCamStream = preAcquiredStreams?.camStream || null;
        if (!rawCamStream) {
          try {
            rawCamStream = await navigator.mediaDevices.getUserMedia({
              video: {
                facingMode: { ideal: 'environment' },
                width: { ideal: 1280 },
                height: { ideal: 720 },
              },
              audio: false,
            });
          } catch (firstErr) {
            if (
              firstErr?.name === 'OverconstrainedError' ||
              firstErr?.name === 'NotReadableError' ||
              firstErr?.name === 'AbortError'
            ) {
              rawCamStream = await navigator.mediaDevices.getUserMedia({
                video: true,
                audio: false,
              });
            } else {
              throw firstErr;
            }
          }
        }

        this.camStream = await this._selectPreferredOutwardStream(rawCamStream);
        this.hasCam = true;
        if (this.videoEl) {
          this.videoEl.srcObject = this.camStream;
          await this.videoEl.play().catch(() => {});
        }
        this.camStream.getVideoTracks().forEach((track) => {
          track.onended = () => {
            this.hasCam = false;
            this._emit('sensor_warning', {
              message: 'Local camera stream ended unexpectedly.',
            });
            if (!this.hasMic && !this.hasXrRawCam && !this.hasVdoCam) {
              this._handleConnectivityLoss('Camera track ended');
            }
          };
        });
      } catch (err) {
        const name = err?.name || 'Error';
        console.warn('[Guardian] Local getUserMedia camera unavailable:', name, err?.message || '');
        // On Galaxy XR / XREAL Aura (Android XR), WebXR camera-access or VDO.Ninja can provide vision
        if (this.vdoNinjaLink) {
          this._emit('sensor_warning', {
            message: 'Local device camera unavailable — using VDO.Ninja rear camera stream.',
          });
        } else if (name !== 'NotFoundError' && name !== 'DevicesNotFoundError') {
          const msg =
            name === 'NotReadableError'
              ? 'Local camera locked by XR runtime or another app — using WebXR camera-access / Audio mode.'
              : 'Camera permission denied — Guardian running without local camera.';
          this._emit('sensor_warning', { message: msg });
        }
      }
    } else if (preAcquiredStreams?.camStream) {
      preAcquiredStreams.camStream.getTracks().forEach((t) => t.stop());
    }
  }

  async _connectLiveSession(gen = this._runGeneration) {
    if (!this.shouldRun || gen !== this._runGeneration) return;

    // Guarantee any prior WebSocket is closed before opening a new live session
    if (this.session) {
      try {
        this.session.close();
      } catch {}
      this.session = null;
    }

    this.ai = new GoogleGenAI({
      apiKey: this.apiKey,
      httpOptions: { apiVersion: 'v1beta' },
    });

    const wantAudioOut = Boolean(this.profile.outputs.spokenAudio);
    const config = {
      responseModalities: [Modality.AUDIO],
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: {
            voiceName: this.profile.voiceName || 'Aoede',
          },
        },
      },
      systemInstruction: {
        parts: [
          {
            text: buildGuardianSystemInstruction(this.profile, this.runtimeContext),
          },
        ],
      },
      tools: GUARDIAN_TOOLS,
      inputAudioTranscription: {},
      outputAudioTranscription: {},
    };

    let lastErr = null;
    for (const model of LIVE_MODEL_CANDIDATES) {
      if (!this.shouldRun || gen !== this._runGeneration) return;
      try {
        this.activeModel = model;
        const connectedSession = await this.ai.live.connect({
          model,
          config,
          callbacks: {
            onopen: () => {
              if (gen !== this._runGeneration || !this.shouldRun) return;
              this.reconnectAttempts = 0;
              this._setStatus(
                this.isPaused ? 'paused' : 'active',
                this.isPaused ? 'Guardian Paused' : 'Guardian Active'
              );
              if (!this.isPaused) {
                this.feedback.playEarcon('active');
                if (wantAudioOut && this.profile.presets.includes('blind_low_vision')) {
                  this.feedback.speakLocal('Guardian active.', { force: true });
                }
              }
            },
            onmessage: (message) => {
              if (gen !== this._runGeneration || !this.shouldRun) return;
              this._handleServerMessage(message);
            },
            onerror: (err) => {
              if (gen !== this._runGeneration) return;
              const msg = err?.message || 'Gemini Live connection error';
              console.error('[Guardian] Live error:', msg);
              this._emit('error', { message: this._sanitizeError(msg) });
            },
            onclose: (event) => {
              if (gen !== this._runGeneration) return;
              const reason = event?.reason || 'Connection closed';
              this.session = null;
              if (this.shouldRun) {
                this._handleConnectivityLoss(reason);
              }
            },
          },
        });

        // If another start() or stop() occurred while connect() was awaiting, close stale socket immediately
        if (gen !== this._runGeneration || !this.shouldRun) {
          try {
            connectedSession.close();
          } catch {}
          return;
        }

        this.session = connectedSession;
        await this._startSensorPipelines();
        return;
      } catch (err) {
        lastErr = err;
        console.warn(`[Guardian] Model ${model} failed, trying fallback:`, err?.message || err);
      }
    }

    if (gen !== this._runGeneration) return;
    const sanitized = this._sanitizeError(lastErr?.message || 'Unable to connect to Gemini Live.');
    this._setStatus('error', sanitized);
    this._emit('error', { message: sanitized });
    if (this.shouldRun && !/API_KEY|INVALID|401|403|402/i.test(sanitized)) {
      this._scheduleReconnect();
    }
  }

  _sanitizeError(msg) {
    // Guarantee raw API key is never exposed in UI or logs
    const safe = String(msg || 'Unknown Gemini Live error').replace(/AIza[0-9A-Za-z_-]{10,}/g, '[REDACTED_KEY]');
    if (/401|403|API_KEY_INVALID|permission/i.test(safe)) {
      return 'Your Gemini API key was rejected or revoked. Please update your key in Setup.';
    }
    if (/429|quota|RESOURCE_EXHAUSTED/i.test(safe)) {
      return 'Gemini API quota exceeded. Check your Google AI Studio quota or switch keys.';
    }
    return safe;
  }

  async _startSensorPipelines() {
    if (this.hasMic && this.micStream && !this.captureAudioCtx) {
      await this._startAudioCapture();
    }
    if ((this.hasCam || this.hasXrRawCam || this.hasVdoCam) && !this.frameTimer) {
      this._scheduleNextFrame();
    }
  }

  async _startAudioCapture() {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    this.captureAudioCtx = new AudioCtx({ sampleRate: 16000 });
    if (this.captureAudioCtx.state === 'suspended') {
      await this.captureAudioCtx.resume();
    }

    this.micSource = this.captureAudioCtx.createMediaStreamSource(this.micStream);

    if (this.captureAudioCtx.audioWorklet) {
      try {
        const blob = new Blob([PCM_WORKLET_SOURCE], { type: 'application/javascript' });
        const url = URL.createObjectURL(blob);
        await this.captureAudioCtx.audioWorklet.addModule(url);
        URL.revokeObjectURL(url);

        const workletNode = new AudioWorkletNode(
          this.captureAudioCtx,
          'aurallision-pcm-processor'
        );
        workletNode.port.onmessage = (ev) => {
          this._sendPcmBuffer(ev.data);
        };
        this.micSource.connect(workletNode);
        this.audioNode = workletNode;
        return;
      } catch (err) {
        console.warn('[Guardian] AudioWorklet fallback to ScriptProcessor:', err);
      }
    }

    // Fallback for browsers without AudioWorklet support
    const processor = this.captureAudioCtx.createScriptProcessor(4096, 1, 1);
    processor.onaudioprocess = (event) => {
      const input = event.inputBuffer.getChannelData(0);
      const pcm = new Int16Array(input.length);
      for (let i = 0; i < input.length; i++) {
        const s = Math.max(-1, Math.min(1, input[i]));
        pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
      }
      this._sendPcmBuffer(pcm.buffer);
    };
    this.micSource.connect(processor);
    processor.connect(this.captureAudioCtx.destination);
    this.audioNode = processor;
  }

  _sendPcmBuffer(arrayBuffer) {
    if (!this.session || this.isPaused || !this.shouldRun) return;
    const base64 = this._arrayBufferToBase64(arrayBuffer);
    try {
      this.session.sendRealtimeInput({
        audio: { data: base64, mimeType: 'audio/pcm;rate=16000' },
      });
    } catch {
      // Ignore transient write errors during reconnect
    }
  }

  _hasAnyActiveVideoSource() {
    return Boolean(this.hasCam || this.hasXrRawCam || this.hasVdoCam);
  }

  _scheduleNextFrame() {
    if (this.frameTimer) clearTimeout(this.frameTimer);
    if (!this.shouldRun || !this._hasAnyActiveVideoSource()) return;

    const boosted = Date.now() < this.boostUntil;
    const delay = boosted ? BOOSTED_FRAME_INTERVAL_MS : BASELINE_FRAME_INTERVAL_MS;
    this.currentFps = boosted ? 3 : 1;

    this.frameTimer = setTimeout(() => {
      this._captureAndSendFrame();
      this._scheduleNextFrame();
    }, delay);
  }

  _drawCoverSource(source, srcW, srcH, dstX, dstY, dstW, dstH) {
    if (!srcW || !srcH) {
      this.canvasCtx.drawImage(source, dstX, dstY, dstW, dstH);
      return;
    }
    const srcAspect = srcW / srcH;
    const dstAspect = dstW / dstH;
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
    this.canvasCtx.drawImage(source, sx, sy, sw, sh, dstX, dstY, dstW, dstH);
  }

  _drawFrameBadge(label, x, y) {
    const ctx = this.canvasCtx;
    ctx.save();
    ctx.font = 'bold 13px sans-serif';
    const textW = ctx.measureText(label).width;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.72)';
    ctx.fillRect(x, y, textW + 12, 20);
    ctx.fillStyle = '#ffffff';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, x + 6, y + 10);
    ctx.restore();
  }

  _captureAndSendFrame() {
    if (!this.session || this.isPaused) return;

    // Resolve front/outward source: local getUserMedia <video> OR WebXR Raw Camera Access canvas
    let frontSource = null;
    let frontW = 0;
    let frontH = 0;
    if (this.hasCam && this.videoEl && this.videoEl.readyState >= 2) {
      frontSource = this.videoEl;
      frontW = this.videoEl.videoWidth || 640;
      frontH = this.videoEl.videoHeight || 360;
    } else if (this.profile?.sensors?.camera) {
      const xrCanvas = this.getXRCameraFrameSource();
      if (xrCanvas && xrCanvas.width > 0 && xrCanvas.height > 0) {
        frontSource = xrCanvas;
        frontW = xrCanvas.width;
        frontH = xrCanvas.height;
        this.hasXrRawCam = true;
      }
    }

    // Resolve optional VDO.Ninja rear-camera source
    let rearSource = null;
    let rearW = 0;
    let rearH = 0;
    if (this.vdoService.isStreaming && this.rearVideoEl && this.rearVideoEl.readyState >= 2) {
      rearSource = this.rearVideoEl;
      rearW = this.rearVideoEl.videoWidth || 640;
      rearH = this.rearVideoEl.videoHeight || 360;
    }

    if (!frontSource && !rearSource) return;

    const w = this.canvas.width;
    const h = this.canvas.height;
    this.canvasCtx.clearRect(0, 0, w, h);

    if (frontSource && rearSource) {
      // Composite side-by-side 360-degree view: FRONT (left) + REAR VDO.Ninja (right)
      const halfW = Math.floor(w / 2);
      this._drawCoverSource(frontSource, frontW, frontH, 0, 0, halfW - 1, h);
      this._drawCoverSource(rearSource, rearW, rearH, halfW + 1, 0, w - halfW - 1, h);
      this.canvasCtx.fillStyle = '#ffffff';
      this.canvasCtx.fillRect(halfW - 1, 0, 2, h);
      this._drawFrameBadge('FRONT (AHEAD)', 8, 8);
      this._drawFrameBadge('REAR (BEHIND)', halfW + 8, 8);
    } else if (rearSource) {
      this._drawCoverSource(rearSource, rearW, rearH, 0, 0, w, h);
      this._drawFrameBadge('REAR VIEW (BEHIND USER)', 8, 8);
    } else {
      this._drawCoverSource(frontSource, frontW, frontH, 0, 0, w, h);
    }

    // Lightweight motion detection across active camera view(s) to boost FPS dynamically
    if (this._detectMotion()) {
      this.boostUntil = Date.now() + BOOST_HOLD_MS;
    }

    const dataUrl = this.canvas.toDataURL('image/jpeg', 0.65);
    const base64 = dataUrl.split(',')[1];
    if (!base64) return;

    this.lastFrameSentAt = performance.now();
    try {
      this.session.sendRealtimeInput({
        video: { data: base64, mimeType: 'image/jpeg' },
      });
    } catch {
      // Ignore transient send errors
    }
  }

  _detectMotion() {
    // Sample sparse grid (16x9) from the drawn canvas for <1ms motion estimation
    const img = this.canvasCtx.getImageData(0, 0, this.canvas.width, this.canvas.height).data;
    const sample = new Uint8Array(144);
    let idx = 0;
    const stepX = Math.floor(this.canvas.width / 16);
    const stepY = Math.floor(this.canvas.height / 9);
    for (let y = 0; y < 9; y++) {
      for (let x = 0; x < 16; x++) {
        const p = ((y * stepY) * this.canvas.width + x * stepX) * 4;
        sample[idx++] = (img[p] + img[p + 1] + img[p + 2]) / 3;
      }
    }

    let moved = false;
    if (this.prevThumb) {
      let diffSum = 0;
      for (let i = 0; i < sample.length; i++) {
        diffSum += Math.abs(sample[i] - this.prevThumb[i]);
      }
      const meanDiff = diffSum / sample.length;
      if (meanDiff > 16) moved = true;
    }
    this.prevThumb = sample;
    return moved;
  }

  _handleServerMessage(message) {
    // 1. Handle VAD barge-in interruption from server
    if (message?.serverContent?.interrupted) {
      this.feedback.flushAudio();
      this._emit('interrupted');
    }

    // 2. Handle structured alert tool calls (`emit_guardian_alert`)
    if (message?.toolCall?.functionCalls?.length) {
      const responses = [];
      for (const call of message.toolCall.functionCalls) {
        if (call.name === 'emit_guardian_alert') {
          this._processStructuredAlert(call.args || {});
          responses.push({
            id: call.id,
            name: call.name,
            response: { ok: true, delivered: true },
          });
        }
      }
      if (responses.length && this.session) {
        try {
          this.session.sendToolResponse({ functionResponses: responses });
        } catch (err) {
          console.warn('[Guardian] Failed sending tool response:', err);
        }
      }
    }

    // 3. Handle incoming audio PCM chunks ONCE per message.
    // Note: In `@google/genai`, `message.data` is a computed getter that concatenates
    // `serverContent.modelTurn.parts[*].inlineData.data` — reading BOTH `message.data`
    // and `modelTurn.parts` plays every single audio packet twice!
    const parts = message?.serverContent?.modelTurn?.parts;
    let playedFromParts = false;
    if (Array.isArray(parts) && parts.length > 0) {
      for (const part of parts) {
        if (
          part?.inlineData?.data &&
          /audio\/pcm/i.test(part.inlineData.mimeType || 'audio/pcm')
        ) {
          this.feedback.playPcmChunk(part.inlineData.data);
          playedFromParts = true;
        }
      }
    } else if (
      !playedFromParts &&
      Object.prototype.hasOwnProperty.call(message || {}, 'data') &&
      typeof message.data === 'string' &&
      message.data.length > 0
    ) {
      this.feedback.playPcmChunk(message.data);
    }

    // 4. Handle live input & output transcriptions
    const inputTx = message?.serverContent?.inputTranscription?.text;
    if (inputTx) {
      this.currentInputText += inputTx;
      this._emit('caption', {
        source: 'environment',
        text: this.currentInputText.trim(),
        partial: true,
      });
      this._checkHandsFreeCommands(this.currentInputText);
    }

    const outputTx = message?.serverContent?.outputTranscription?.text;
    if (outputTx) {
      this.currentOutputText += outputTx;
      this._emit('caption', {
        source: 'guardian',
        text: this.currentOutputText.trim(),
        partial: true,
      });
    }

    if (message?.serverContent?.turnComplete) {
      if (this.currentInputText.trim()) {
        this._emit('caption', {
          source: 'environment',
          text: this.currentInputText.trim(),
          partial: false,
        });
      }
      if (this.currentOutputText.trim()) {
        this._emit('caption', {
          source: 'guardian',
          text: this.currentOutputText.trim(),
          partial: false,
        });
      }
      this.currentInputText = '';
      this.currentOutputText = '';
    }
  }

  _processStructuredAlert(args) {
    const tier = Math.min(3, Math.max(1, Number(args.tier || 2)));
    const category = String(args.category || 'hazard').toLowerCase();
    const direction = String(args.direction || 'none').toLowerCase();
    const headline = String(args.headline || 'Attention Needed').trim();
    const detail = String(args.detail || '').trim();

    // Respect Quiet Shield: suppress Tier 1 and non-urgent chatter, NEVER suppress Tier 3
    if (this.profile?.quietShield && tier < 3 && category !== 'reassurance') {
      return;
    }

    // Short-window deduplication (escalation immediately overrides)
    const key = `${category}:${headline.toLowerCase()}`;
    const prev = this.recentAlerts.get(key);
    const now = Date.now();
    if (prev && now - prev.time < DEDUP_WINDOW_MS && tier <= prev.tier) {
      return;
    }
    this.recentAlerts.set(key, { time: now, tier });

    // Boost FPS on Tier 2 or Tier 3 alerts
    if (tier >= 2) {
      this.boostUntil = now + BOOST_HOLD_MS;
    }

    const latencyMs = this.lastFrameSentAt
      ? Math.max(1, Math.round(performance.now() - this.lastFrameSentAt))
      : null;

    const alert = {
      id: `alert_${now}_${Math.random().toString(36).slice(2, 6)}`,
      tier,
      category,
      direction,
      headline,
      detail,
      latencyMs,
      timestamp: now,
    };

    this.feedback.dispatchAlert(alert);
    this._emit('alert', { alert });
  }

  _checkHandsFreeCommands(transcript) {
    const lower = transcript.toLowerCase();
    if (lower.includes('aurallision pause') || lower.includes('pause guardian')) {
      this.setPaused(true);
    } else if (lower.includes('quiet mode') || lower.includes('quiet shield')) {
      this._emit('voice_command', { command: 'toggle_quiet_shield' });
    } else if (/\bstop\b/.test(lower) && lower.length < 24) {
      this.feedback.flushAudio();
    }
  }

  /**
   * Sends a direct text query or reassurance prompt into the live Gemini session.
   */
  sendTextPrompt(text) {
    if (!this.session || !text) return false;
    this.feedback.flushAudio();
    try {
      this.session.sendClientContent({
        turns: [{ role: 'user', parts: [{ text }] }],
        turnComplete: true,
      });
      return true;
    } catch (err) {
      console.warn('[Guardian] sendClientContent failed:', err);
      return false;
    }
  }

  /**
   * Instant Privacy Pause / Sensor Shutter.
   */
  setPaused(paused) {
    this.isPaused = Boolean(paused);
    if (this.isPaused) {
      this.feedback.flushAudio();
      this.feedback.playEarcon('paused');
      this.feedback.triggerHaptics('paused');
      this.feedback.speakLocal('Guardian paused.', { force: true });
      this._setStatus('paused', 'Privacy Paused — sensors muted');
    } else if (this.session) {
      this.feedback.playEarcon('active');
      this.feedback.speakLocal('Guardian active.', { force: true });
      this._setStatus('active', 'Guardian Active');
    }
  }

  updateProfile(nextProfile) {
    this.profile = normalizeProfile(nextProfile);
    this.feedback.setProfile(this.profile);
  }

  _handleConnectivityLoss(reason) {
    this.feedback.flushAudio();
    this.feedback.playEarcon('offline');
    this.feedback.triggerHaptics('offline');
    this.feedback.speakLocal('Guardian offline. Not monitoring.', {
      force: true,
      interrupt: true,
    });
    this._setStatus('offline', `Guardian Offline — Not Monitoring (${reason})`);
    this._scheduleReconnect();
  }

  _scheduleReconnect(customDelayMs = null) {
    if (!this.shouldRun) return;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);

    const gen = this._runGeneration;
    const delay =
      customDelayMs ??
      Math.min(15000, 1000 * Math.pow(2, Math.min(this.reconnectAttempts, 4)));
    this.reconnectAttempts++;

    this.reconnectTimer = setTimeout(async () => {
      if (!this.shouldRun || this.session || gen !== this._runGeneration) return;
      this._setStatus('connecting', 'Reconnecting to Gemini Live...');
      await this._connectLiveSession(gen);
    }, delay);
  }

  async stop() {
    this._runGeneration++;
    this.shouldRun = false;
    this.isPaused = false;

    window.removeEventListener('offline', this._onOffline);
    window.removeEventListener('online', this._onOnline);

    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.frameTimer) {
      clearTimeout(this.frameTimer);
      this.frameTimer = null;
    }

    if (this.session) {
      try {
        this.session.close();
      } catch {
        // Ignore close errors
      }
      this.session = null;
    }

    if (this.audioNode) {
      try {
        this.audioNode.disconnect();
      } catch {}
      this.audioNode = null;
    }
    if (this.micSource) {
      try {
        this.micSource.disconnect();
      } catch {}
      this.micSource = null;
    }
    if (this.captureAudioCtx) {
      await this.captureAudioCtx.close().catch(() => {});
      this.captureAudioCtx = null;
    }

    await this.vdoService.disconnect();

    if (this.micStream) {
      this.micStream.getTracks().forEach((t) => t.stop());
      this.micStream = null;
    }
    if (this.camStream) {
      this.camStream.getTracks().forEach((t) => t.stop());
      this.camStream = null;
    }
    if (this.videoEl) {
      this.videoEl.srcObject = null;
    }

    this.hasMic = false;
    this.hasCam = false;
    this.hasXrRawCam = false;
    this.hasVdoCam = false;
    this.feedback.flushAudio();
    this._setStatus('idle', 'Guardian Stopped');
  }

  _arrayBufferToBase64(buffer) {
    const bytes = new Uint8Array(buffer);
    const chunkSize = 0x8000;
    let binary = '';
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
  }
}
