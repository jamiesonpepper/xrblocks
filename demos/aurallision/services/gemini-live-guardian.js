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
    rearDisplayVideoElement = null,
    getXRCameraFrameSource = null,
    localReflexEngine = null,
    onEvent,
  }) {
    this.feedback = feedbackEngine;
    this.videoEl = videoElement;
    this.rearVideoEl = rearVideoElement;
    this.rearDisplayVideoEl = rearDisplayVideoElement;
    this.getXRCameraFrameSource = getXRCameraFrameSource || (() => null);
    this.localReflex = localReflexEngine;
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

    // Media streams (local camera always offscreen; VDO split into capture + display)
    this.micStream = null;
    this.camStream = null;
    this.hasMic = false;
    this.hasCam = false;
    this.hasXrRawCam = false;
    this.hasVdoCam = false;
    this.vdoFramesSent = 0;
    this._captureTurn = 0;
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

    // Optional VDO.Ninja WebRTC rear-camera receiver (splits track into capture + display streams)
    this.vdoService = new VdoNinjaCameraService({
      captureVideoElement: this.rearVideoEl,
      displayVideoElement: this.rearDisplayVideoEl,
      onStateChange: (st) => this._handleVdoStateChange(st),
    });

    // Adaptive camera capture (independent motion tracking for front & rear VDO streams)
    this.canvas = document.createElement('canvas');
    this.canvas.width = 640;
    this.canvas.height = 360;
    this.canvasCtx = this.canvas.getContext('2d', { willReadFrequently: true });
    this.prevThumb = null;
    this.prevRearThumb = null;
    this.frameTimer = null;
    this.boostUntil = 0;
    this.currentFps = 1;

    // Transcripts, spoken-to trigger phrase matcher & alert deduplication
    this.currentInputText = '';
    this.currentOutputText = '';
    this._triggeredInCurrentTurn = new Set();
    this._compiledTriggerMatchers = [];
    this.recentAlerts = new Map();
    this.lastFrameSentAt = 0;
    this._lastPresenceContextSig = '';
    this._lastPresenceContextAt = 0;
    this._muteModelTurnUntil = 0;
    this._pcmTaps = new Set();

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

    const incomingLink = String(vdoNinjaLink || '').trim();
    const preserveLiveVdo = Boolean(
      incomingLink &&
        incomingLink === this.vdoNinjaLink &&
        (this.vdoService.state === 'streaming' || this.vdoService.state === 'connecting')
    );

    await this.stop({ keepVdo: preserveLiveVdo });

    const gen = ++this._runGeneration;
    this.apiKey = apiKey.trim();
    this.profile = normalizeProfile(profile);
    this._rebuildTriggerMatchers();
    this.vdoNinjaLink = incomingLink;
    this.vdoFramesSent = 0;
    this._captureTurn = 0;
    this.feedback.setProfile(this.profile);
    this.shouldRun = true;
    this.isPaused = false;
    this.reconnectAttempts = 0;

    window.addEventListener('offline', this._onOffline);
    window.addEventListener('online', this._onOnline);

    this._setStatus('connecting', 'Requesting sensors and opening Gemini Live...');

    // Start optional VDO.Ninja rear-camera WebRTC handshake in parallel (reusing live connection if already streaming)
    let vdoConnectRequested = false;
    if (this.vdoNinjaLink) {
      vdoConnectRequested = true;
      this.vdoService.ensureConnected(this.vdoNinjaLink).catch((err) => {
        console.warn('[Guardian] VDO.Ninja rear camera warning:', err);
      });
    }

    // Request local mic/camera independently (or adopt pre-acquired gesture streams)
    await this._acquireSensors(preAcquiredStreams);
    if (gen !== this._runGeneration || !this.shouldRun) {
      return false;
    }

    // Start local WebAI audio, front-video & FaceID pipelines (Mic + Front Camera)
    if (this.localReflex) {
      this.localReflex.setPaused(false);
      this.localReflex.warmup({
        audio: Boolean(this.hasMic),
        video: true,
        face: true,
      });
      this.localReflex.startFrontVideoLoop(() => this.getFrontCaptureDrawable());
      this.localReflex.startFaceLoop({
        getFrontDrawable: () => this.getFrontCaptureDrawable(),
      });
    }
    if (this.hasMic && this.micStream && !this.captureAudioCtx) {
      await this._startAudioCapture();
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

    if (this.localReflex) {
      this.runtimeContext.enrolledFaceNames = (this.localReflex.trainedFaces || []).map(
        (f) => f.label
      );
      this.runtimeContext.enrolledCueNames = (this.localReflex.trainedClasses || []).map(
        (c) => `${c.label} (${c.modality === 'video' ? 'front video' : 'audio'})`
      );
    }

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

  /**
   * Registers a temporary 16 kHz mono Int16 PCM tap on Guardian's open microphone stream
   * so spoken-name dictation can capture audio without opening a second competing getUserMedia stream.
   */
  addPcmTap(fn) {
    if (typeof fn === 'function') {
      this._pcmTaps.add(fn);
    }
    return () => this._pcmTaps.delete(fn);
  }

  resetCurrentInputTurn() {
    this.currentInputText = '';
  }

  _sendPcmBuffer(arrayBuffer) {
    if (this._pcmTaps.size > 0 && arrayBuffer) {
      const pcmView = new Int16Array(arrayBuffer);
      for (const tap of this._pcmTaps) {
        try {
          tap(pcmView);
        } catch {}
      }
    }
    if (this.isPaused || !this.shouldRun) return;

    // Always feed local WebAI audio reflex first (operates sub-50ms even when offline!)
    if (this.localReflex) {
      this.localReflex.feedPcmBuffer(arrayBuffer);
    }

    if (!this.session) return;
    const base64 = this._arrayBufferToBase64(arrayBuffer);
    try {
      this.session.sendRealtimeInput({
        audio: { data: base64, mimeType: 'audio/pcm;rate=16000' },
      });
    } catch {
      // Ignore transient write errors during reconnect
    }
  }

  getFrontCaptureDrawable() {
    if (
      this.hasCam &&
      this.videoEl &&
      this.videoEl.readyState >= 2 &&
      this.videoEl.videoWidth > 0
    ) {
      return this.videoEl;
    }
    const xrCanvas = this.getXRCameraFrameSource();
    if (xrCanvas && xrCanvas.width > 0 && xrCanvas.height > 0) {
      return xrCanvas;
    }
    return null;
  }

  _hasFrontVideoSource() {
    return Boolean(this.hasCam || this.hasXrRawCam);
  }

  _hasRearVdoVideoSource() {
    return Boolean(this.hasVdoCam || this.vdoService.getCaptureDrawable());
  }

  _hasAnyActiveVideoSource() {
    return Boolean(this._hasFrontVideoSource() || this._hasRearVdoVideoSource());
  }

  _scheduleNextFrame() {
    if (this.frameTimer) clearTimeout(this.frameTimer);
    if (!this.shouldRun || !this._hasAnyActiveVideoSource()) return;

    const boosted = Date.now() < this.boostUntil;
    const dualActive = this._hasFrontVideoSource() && this._hasRearVdoVideoSource();
    // When alternating full 16:9 front + rear frames, double the tick rate so BOTH
    // front and rear VDO cameras send >= 1 full uncropped frame/sec at baseline (3 fps boosted).
    const baseDelay = boosted ? BOOSTED_FRAME_INTERVAL_MS : BASELINE_FRAME_INTERVAL_MS;
    const delay = dualActive ? Math.max(180, Math.round(baseDelay / 2)) : baseDelay;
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

    // Resolve optional VDO.Ninja rear-camera capture branch (split stream)
    let rearSource = null;
    let rearW = 0;
    let rearH = 0;
    const vdoDrawable = this.vdoService.getCaptureDrawable();
    if (vdoDrawable) {
      rearSource = vdoDrawable;
      rearW = vdoDrawable.videoWidth || 640;
      rearH = vdoDrawable.videoHeight || 360;
      if (!this.hasVdoCam) {
        this.hasVdoCam = true;
      }
    }

    if (!frontSource && !rearSource) return;

    const w = this.canvas.width;
    const h = this.canvas.height;
    this.canvasCtx.clearRect(0, 0, w, h);

    // Send full uncropped 16:9 frames for rear VDO analysis (alternating with front when both active)
    let capturingRear = false;
    if (frontSource && rearSource) {
      capturingRear = this._captureTurn % 2 === 1;
      this._captureTurn++;
    } else if (rearSource) {
      capturingRear = true;
    }

    if (capturingRear) {
      this._drawCoverSource(rearSource, rearW, rearH, 0, 0, w, h);
      this._drawFrameBadge('REAR-FACING CAMERA (BEHIND USER — 6 O\'CLOCK)', 8, 8);
    } else {
      this._drawCoverSource(frontSource, frontW, frontH, 0, 0, w, h);
      if (rearSource) {
        this._drawFrameBadge('FRONT CAMERA (AHEAD — 12 O\'CLOCK)', 8, 8);
      }
      const presence = this.localReflex?.getPresenceSummary?.();
      if (presence?.currentlyPresentFaces?.length > 0) {
        const faceTag = presence.currentlyPresentFaces
          .map(
            (p) =>
              `${p.name} (${p.positionDescription || p.direction}, ${p.confidencePercent}%)`
          )
          .join(' | ');
        this._drawFrameBadge(
          `LOCAL FACEID VERIFIED IN VIEW: ${faceTag}`.slice(0, 86),
          8,
          h - 28
        );
      }
    }

    // Lightweight motion detection per stream to dynamically boost FPS when scene changes quickly
    if (this._detectMotion(capturingRear ? 'rear' : 'front')) {
      this.boostUntil = Date.now() + BOOST_HOLD_MS;
    }

    const dataUrl = this.canvas.toDataURL('image/jpeg', 0.68);
    const base64 = dataUrl.split(',')[1];
    if (!base64) return;

    this.lastFrameSentAt = performance.now();
    try {
      this.session.sendRealtimeInput({
        video: { data: base64, mimeType: 'image/jpeg' },
      });
      if (capturingRear) {
        this.vdoFramesSent++;
        if (this.vdoFramesSent === 1) {
          this._emit('vdo_capture_active', { framesSent: this.vdoFramesSent });
        }
      }
    } catch {
      // Ignore transient send errors
    }
  }

  _detectMotion(channel = 'front') {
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

    const prev = channel === 'rear' ? this.prevRearThumb : this.prevThumb;
    let moved = false;
    if (prev) {
      let diffSum = 0;
      for (let i = 0; i < sample.length; i++) {
        diffSum += Math.abs(sample[i] - prev[i]);
      }
      const meanDiff = diffSum / sample.length;
      if (meanDiff > 16) moved = true;
    }
    if (channel === 'rear') {
      this.prevRearThumb = sample;
    } else {
      this.prevThumb = sample;
    }
    return moved;
  }

  _handleServerMessage(message) {
    // 1. Handle VAD barge-in interruption from server
    if (message?.serverContent?.interrupted) {
      this.feedback.flushAudio();
      this._emit('interrupted');
    }

    // 2. Handle structured tool calls (`emit_guardian_alert` & `query_local_trained_models`)
    if (message?.toolCall?.functionCalls?.length) {
      this._handleToolCalls(message.toolCall.functionCalls).catch((err) => {
        console.warn('[Guardian] Tool call handler error:', err);
      });
    }

    // 3. Handle incoming audio PCM chunks ONCE per message (unless suppressed for local voice menu / dictation).
    const muteActive = Date.now() < this._muteModelTurnUntil;
    const parts = message?.serverContent?.modelTurn?.parts;
    let playedFromParts = false;
    if (!muteActive && Array.isArray(parts) && parts.length > 0) {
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
      !muteActive &&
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
      const trimmedInput = this.currentInputText.trim();
      this._emit('caption', {
        source: 'environment',
        text: trimmedInput,
        partial: true,
      });
      this._emit('voice_transcript', {
        text: trimmedInput,
        isFinal: false,
      });
      this._checkHandsFreeCommands(trimmedInput);
      this._checkTriggerPhrases(trimmedInput);
    }

    const outputTx = message?.serverContent?.outputTranscription?.text;
    if (outputTx && Date.now() >= this._muteModelTurnUntil) {
      this.currentOutputText += outputTx;
      const cleanPartial = this._sanitizeGuardianOutputText(this.currentOutputText);
      if (cleanPartial) {
        this._emit('caption', {
          source: 'guardian',
          text: cleanPartial,
          partial: true,
        });
      }
    }

    if (message?.serverContent?.turnComplete) {
      this._muteModelTurnUntil = 0;
      const finalInput = this.currentInputText.trim();
      if (finalInput) {
        this._emit('voice_transcript', {
          text: finalInput,
          isFinal: true,
        });
        this._checkTriggerPhrases(finalInput);
        this._emit('caption', {
          source: 'environment',
          text: finalInput,
          partial: false,
        });
      }
      const cleanFinal = this._sanitizeGuardianOutputText(this.currentOutputText);
      if (cleanFinal) {
        this._emit('caption', {
          source: 'guardian',
          text: cleanFinal,
          partial: false,
        });
      }
      this.currentInputText = '';
      this.currentOutputText = '';
      this._triggeredInCurrentTurn.clear();
    }
  }

  /**
   * Strips any leaked internal tool-call narration or system-instruction phrases
   * (e.g. "Calling query_local_trained_models..." or "Call local models when user asks who is here")
   * so the 3D Caption Ribbon only displays natural user-facing Guardian responses.
   */
  _sanitizeGuardianOutputText(rawText) {
    const raw = String(rawText || '').trim();
    if (!raw) return '';

    const leakPattern =
      /(?:\bquery_local_trained_models\b|\bemit_guardian_alert\b|\bSYSTEM\s+CONTEXT\b|\bLOCAL\s+FACEID\s+(?:VERIFIED|PRESENCE)\b|\bcall(?:ing)?\s+(?:the\s+)?(?:local\s+(?:trained\s+)?models?|face\s*id\s+tool)\b|\bwhen(?:ever)?\s+(?:the\s+)?user\s+asks\s+who\s+is\s+(?:here|present|in\s+front)\b)/i;

    if (!leakPattern.test(raw)) {
      return raw;
    }

    // Filter only the offending meta-narration sentence(s) while preserving any real answer sentences
    const sentences = raw.match(/[^.!?]+[.!?]*/g) || [raw];
    const kept = sentences
      .map((s) => s.trim())
      .filter((s) => s && !leakPattern.test(s));
    return kept.join(' ').replace(/\s+/g, ' ').trim();
  }

  _processStructuredAlert(args, { latencyOverrideMs = null, fromLocalReflex = false } = {}) {
    const tier = Math.min(3, Math.max(1, Number(args.tier || 2)));
    const category = String(args.category || 'hazard').toLowerCase();
    const direction = String(args.direction || 'none').toLowerCase();
    const headline = String(args.headline || 'Attention Needed').trim();
    const detail = String(args.detail || '').trim();

    // Respect Quiet Shield: suppress Tier 1 and non-urgent chatter,
    // NEVER suppress Tier 3 critical hazards OR personal `trigger_name` spoken-to alerts!
    if (
      this.profile?.quietShield &&
      tier < 3 &&
      category !== 'reassurance' &&
      category !== 'trigger_name'
    ) {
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

    const latencyMs =
      latencyOverrideMs ??
      (this.lastFrameSentAt
        ? Math.max(1, Math.round(performance.now() - this.lastFrameSentAt))
        : null);

    const alert = {
      id: `alert_${now}_${Math.random().toString(36).slice(2, 6)}`,
      tier,
      category,
      direction,
      headline,
      detail,
      latencyMs,
      fromLocalReflex,
      timestamp: now,
    };

    this.feedback.dispatchAlert(alert);

    // For critical local WebAI reflexes (or while cloud session is offline), announce concise spoken warning
    if (
      fromLocalReflex &&
      this.profile?.outputs?.spokenAudio &&
      (tier >= 3 || !this.session) &&
      this.feedback.activeSources?.size === 0
    ) {
      this.feedback.speakLocal(headline, { force: false, interrupt: false });
    }

    this._emit('alert', { alert });
  }

  async _handleToolCalls(functionCalls) {
    const responses = [];
    for (const call of functionCalls) {
      if (call.name === 'emit_guardian_alert') {
        this._processStructuredAlert(call.args || {});
        responses.push({
          id: call.id,
          name: call.name,
          response: { ok: true, delivered: true },
        });
      } else if (call.name === 'query_local_trained_models') {
        const rawFilter = String(call.args?.personNameFilter || '').trim();
        const filterLower = rawFilter.toLowerCase();
        const summary = this.localReflex
          ? await this.localReflex.queryFacePresenceNow(() =>
              this.getFrontCaptureDrawable()
            )
          : {
              faceRecognitionEnabled: false,
              enrolledFaceCount: 0,
              enrolledFaces: [],
              enrolledCustomCueCount: 0,
              enrolledCues: [],
              currentlyPresentFaces: [],
              recentlySeenFaces: [],
              totalFacesDetectedInView: 0,
              unrecognizedFacesInView: 0,
            };

        let filterMatch = null;
        if (filterLower) {
          const matchesName = (candidate) => {
            const c = String(candidate || '').toLowerCase();
            return Boolean(c && (c.includes(filterLower) || filterLower.includes(c)));
          };
          const enrolledMatch = (summary.enrolledFaces || []).find((f) =>
            matchesName(f.name)
          );
          const presentMatch = (summary.currentlyPresentFaces || []).find((f) =>
            matchesName(f.name)
          );
          const recentMatch = (summary.recentlySeenFaces || []).find((f) =>
            matchesName(f.name)
          );
          filterMatch = {
            queriedName: rawFilter,
            isEnrolled: Boolean(enrolledMatch),
            isCurrentlyPresentInFrontView: Boolean(presentMatch),
            presentDetails: presentMatch || null,
            recentlySeenDetails: recentMatch || null,
          };
        }

        responses.push({
          id: call.id,
          name: call.name,
          response: {
            ok: true,
            ...summary,
            ...(filterMatch ? { filterMatch } : {}),
          },
        });
      } else {
        responses.push({
          id: call.id,
          name: call.name,
          response: { ok: false, error: `Unsupported tool: ${call.name}` },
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

  /**
   * Updates the enrolled FaceID / custom cue roster in runtimeContext and pushes an out-of-band
   * systemInstruction update when `session.sendContextUpdate` is available.
   * Never injects developer/tool rules via `sendClientContent` (`role: 'user'`), which would
   * cause Gemini Live to acknowledge or echo internal tool instructions in the responses HUD.
   */
  notifyLocalModelsUpdated() {
    if (!this.localReflex) return false;
    const faces = (this.localReflex.trainedFaces || []).map((f) => f.label);
    const cues = (this.localReflex.trainedClasses || []).map(
      (c) => `${c.label} (${c.modality === 'video' ? 'front video' : 'audio'})`
    );
    this.runtimeContext.enrolledFaceNames = faces;
    this.runtimeContext.enrolledCueNames = cues;
    if (!this.session || this.isPaused) return false;

    if (typeof this.session.sendContextUpdate === 'function') {
      try {
        this.session.sendContextUpdate({
          systemInstruction: {
            parts: [
              {
                text: buildGuardianSystemInstruction(
                  this.profile,
                  this.runtimeContext
                ),
              },
            ],
          },
          tools: GUARDIAN_TOOLS,
        });
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }

  /**
   * Temporarily boosts Front-Camera frame delivery when an enrolled person enters or leaves view
   * so Gemini Live immediately receives an updated visual frame without injecting synthetic
   * `role: 'user'` text turns into the conversation buffer.
   */
  notifyFacePresenceChanged(summary) {
    if (!this.session || this.isPaused || !summary) return false;
    const now = Date.now();
    const present = Array.isArray(summary.currentlyPresentFaces)
      ? summary.currentlyPresentFaces
      : [];
    const sig = present
      .map((p) => `${p.name}:${p.direction}`)
      .sort()
      .join(',');

    if (
      sig === this._lastPresenceContextSig &&
      now - this._lastPresenceContextAt < 10000
    ) {
      return false;
    }
    this._lastPresenceContextSig = sig;
    this._lastPresenceContextAt = now;
    this.boostUntil = Math.max(this.boostUntil, now + 2500);
    return true;
  }

  /**
   * Ingests a sub-50ms local WebAI reflex alert (YAMNet audio, front-camera visual cue,
   * or front-camera FaceID) into the unified alert & deduplication router.
   */
  ingestLocalReflexAlert({ alert, inferMs, boostGeminiFps = false } = {}) {
    if (!alert || this.isPaused || !this.shouldRun) return;
    if (boostGeminiFps) {
      this.boostUntil = Date.now() + BOOST_HOLD_MS;
    }
    this._processStructuredAlert(alert, {
      latencyOverrideMs: inferMs || 25,
      fromLocalReflex: true,
    });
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
   * Suppresses Gemini Live's spoken reply for the current utterance when that utterance was
   * consumed locally as a hands-free menu command or 3D XR Trainer name dictation.
   */
  suppressCurrentTurnOutput(maxHoldMs = 2800) {
    this._muteModelTurnUntil = Date.now() + maxHoldMs;
    this.currentOutputText = '';
    this.feedback.flushAudio();
  }

  /**
   * Sends a direct text query or reassurance prompt into the live Gemini session.
   */
  sendTextPrompt(text) {
    if (!this.session || !text) return false;
    this._muteModelTurnUntil = 0;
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
    this.localReflex?.setPaused(this.isPaused);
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

  _rebuildTriggerMatchers() {
    const phrases = Array.isArray(this.profile?.triggerWords)
      ? this.profile.triggerWords
      : [];
    // Sort longest multi-word phrases first so e.g. "excuse me" matches before "excuse"
    const sorted = [...phrases]
      .map((p) => String(p || '').trim())
      .filter(Boolean)
      .sort((a, b) => b.length - a.length);

    this._compiledTriggerMatchers = sorted.map((phrase) => {
      const escaped = phrase
        .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        .replace(/\s+/g, '\\s+');
      return {
        phrase,
        key: phrase.toLowerCase(),
        regex: new RegExp(`(?:^|[^\\p{L}\\p{N}])(${escaped})(?=$|[^\\p{L}\\p{N}])`, 'iu'),
      };
    });
  }

  /**
   * Deterministic real-time spoken-to phrase matcher running directly on live
   * microphone transcriptions so user-defined space- or comma-separated phrases
   * immediately notify the user when they are being spoken to.
   */
  _checkTriggerPhrases(transcript) {
    if (!transcript || !this._compiledTriggerMatchers.length) return;
    // Ignore self-directed Aurallision system commands
    if (/\b(aurallision\s+pause|pause\s+guardian|quiet\s+mode|quiet\s+shield)\b/i.test(transcript)) {
      return;
    }

    for (const matcher of this._compiledTriggerMatchers) {
      if (this._triggeredInCurrentTurn.has(matcher.key)) continue;
      if (matcher.regex.test(transcript)) {
        this._triggeredInCurrentTurn.add(matcher.key);
        const snippet = transcript.length > 72 ? `…${transcript.slice(-71)}` : transcript;
        this._processStructuredAlert({
          tier: 2,
          category: 'trigger_name',
          direction: 'around',
          headline: `SPOKEN TO: "${matcher.phrase}"`,
          detail: snippet,
        });
        break;
      }
    }
  }

  updateProfile(nextProfile) {
    this.profile = normalizeProfile(nextProfile);
    this._rebuildTriggerMatchers();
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

  async setVdoNinjaLink(rawLink) {
    const cleaned = String(rawLink || '').trim();
    this.vdoNinjaLink = cleaned;
    if (!cleaned) {
      await this.vdoService.disconnect();
      return false;
    }
    const ok = await this.vdoService.ensureConnected(cleaned);
    if (this.shouldRun) {
      this.runtimeContext.hasVdoRearCam = true;
      if (!this.frameTimer) {
        this._scheduleNextFrame();
      }
    }
    return ok;
  }

  async stop({ keepVdo = false } = {}) {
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

    this.localReflex?.stopFrontVideoLoop();
    this.localReflex?.stopFaceLoop();
    if (!keepVdo) {
      await this.vdoService.disconnect();
    }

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
    this.hasVdoCam = Boolean(keepVdo && this.vdoService.state === 'streaming');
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
