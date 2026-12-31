/**
 * local-reflex-engine.js
 * Main-thread coordinator for Aurallision's off-thread Local WebAI Reflex Worker:
 * - Streams 16 kHz PCM microphone chunks and ~10 FPS `ImageBitmap` rear-VDO frames
 *   zero-copy into `local-reflex-worker.js` without touching the 72-90 Hz WebXR render loop
 * - Orchestrates 3.5-second in-browser few-shot recording & training for custom personal
 *   audio or rear-VDO visual cues (capturing a temporary mic stream automatically if
 *   training from the Setup screen before Guardian Mode is active!)
 * - Dispatches sub-50ms local reflex alerts and syncs compact `f16` trained weights
 *   with Cloud Firestore (`users/{uid}/models/reflex_weights`).
 */

const WEBAI_PREFS_KEY = 'aurallision_webai_prefs';

export function loadLocalReflexPrefs() {
  try {
    const raw = localStorage.getItem(WEBAI_PREFS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        enableAudioReflex: parsed.enableAudioReflex !== false,
        enableVdoReflex: parsed.enableVdoReflex !== false,
      };
    }
  } catch {}
  return {
    enableAudioReflex: true,
    enableVdoReflex: true,
  };
}

export function saveLocalReflexPrefs(prefs) {
  const clean = {
    enableAudioReflex: prefs?.enableAudioReflex !== false,
    enableVdoReflex: prefs?.enableVdoReflex !== false,
  };
  try {
    localStorage.setItem(WEBAI_PREFS_KEY, JSON.stringify(clean));
  } catch {}
  return clean;
}

export class LocalReflexEngine {
  constructor({ onReflexAlert, onStatusChange, onWeightsChanged } = {}) {
    this.onReflexAlert = onReflexAlert || (() => {});
    this.onStatusChange = onStatusChange || (() => {});
    this.onWeightsChanged = onWeightsChanged || (() => {});

    this.prefs = loadLocalReflexPrefs();
    this.worker = null;
    this.vdoTimer = null;
    this.vdoSourceGetter = null;
    this._vdoFrameInFlight = false;
    this._isPaused = false;

    this.audioModelStatus = { state: 'idle', detail: 'Standby' };
    this.vdoModelStatus = { state: 'idle', detail: 'Standby' };
    this.trainedClasses = [];
    this.isTraining = false;
    this._tempMicCleanup = null;
  }

  ensureWorker() {
    if (this.worker) return this.worker;
    const workerUrl = new URL('./local-reflex-worker.js?v=10', import.meta.url);
    // Classic Worker (not type: 'module') so MediaPipe's internal `importScripts` WASM loader works natively
    this.worker = new Worker(workerUrl);
    this.worker.addEventListener('message', (ev) => this._handleWorkerMessage(ev.data || {}));
    this.worker.addEventListener('error', (err) => {
      console.warn('[LocalReflexEngine] Worker error:', err?.message || err);
    });

    this.worker.postMessage({
      type: 'configure',
      enableBuiltinAudio: this.prefs.enableAudioReflex,
      enableBuiltinVdo: this.prefs.enableVdoReflex,
    });
    return this.worker;
  }

  setPreferences(nextPrefs) {
    this.prefs = saveLocalReflexPrefs(nextPrefs);
    if (this.worker) {
      this.worker.postMessage({
        type: 'configure',
        enableBuiltinAudio: this.prefs.enableAudioReflex,
        enableBuiltinVdo: this.prefs.enableVdoReflex,
      });
    }
    this._emitStatus();
  }

  setPaused(paused) {
    this._isPaused = Boolean(paused);
  }

  /**
   * Hydrates trained `f16` custom cue weights fetched from Firestore into the worker.
   */
  hydrateWeights(modelPayload) {
    const worker = this.ensureWorker();
    worker.postMessage({
      type: 'hydrate_weights',
      modelPayload: modelPayload || null,
    });
  }

  /**
   * Pre-warms small models (~3.9 MB YAMNet and/or ~4.4 MB EfficientDet-Lite0) in the background.
   */
  warmup({ audio = true, vdo = false } = {}) {
    const worker = this.ensureWorker();
    worker.postMessage({
      type: 'configure',
      enableBuiltinAudio: this.prefs.enableAudioReflex,
      enableBuiltinVdo: this.prefs.enableVdoReflex,
      warmupAudio: Boolean(audio && (this.prefs.enableAudioReflex || this.trainedClasses.length)),
      warmupVdo: Boolean(vdo && (this.prefs.enableVdoReflex || this.trainedClasses.length)),
    });
  }

  /**
   * Feeds a 16 kHz Int16 PCM buffer into the worker (clones the tiny ~4 KB slice so the caller's
   * buffer stays untouched for Gemini Live streaming).
   */
  feedPcmBuffer(arrayBuffer) {
    if (!arrayBuffer) return;
    if (this._isPaused && !this.isTraining) return;
    if (
      !this.prefs.enableAudioReflex &&
      !this.isTraining &&
      !this.trainedClasses.some((c) => c.modality === 'audio')
    ) {
      return;
    }

    const worker = this.ensureWorker();
    const copy = arrayBuffer.slice(0);
    worker.postMessage({ type: 'audio_pcm', pcmBuffer: copy }, [copy]);
  }

  /**
   * Starts ~8-10 FPS zero-copy `ImageBitmap` sampling on the VDO.Ninja rear-camera stream.
   */
  startVdoLoop(getVdoDrawableFn) {
    this.stopVdoLoop();
    this.vdoSourceGetter = getVdoDrawableFn;
    this.warmup({ audio: false, vdo: true });

    const tick = async () => {
      if (!this.vdoSourceGetter) return;
      if (
        !this._vdoFrameInFlight &&
        (!this._isPaused || this.isTraining) &&
        (this.prefs.enableVdoReflex ||
          this.isTraining ||
          this.trainedClasses.some((c) => c.modality === 'vdo'))
      ) {
        const videoEl = this.vdoSourceGetter();
        if (
          videoEl &&
          videoEl.readyState >= 2 &&
          videoEl.videoWidth > 0 &&
          typeof createImageBitmap === 'function'
        ) {
          this._vdoFrameInFlight = true;
          try {
            const bitmap = await createImageBitmap(videoEl, {
              resizeWidth: 320,
              resizeHeight: 180,
              resizeQuality: 'low',
            });
            this.ensureWorker().postMessage(
              { type: 'vdo_frame', bitmap, timestampMs: Date.now() },
              [bitmap]
            );
          } catch {
            // Ignore transient frame decode races
          } finally {
            this._vdoFrameInFlight = false;
          }
        }
      }
      if (this.vdoSourceGetter) {
        this.vdoTimer = setTimeout(tick, 125); // ~8 FPS cool-running mobile XR cadence
      }
    };

    this.vdoTimer = setTimeout(tick, 125);
  }

  stopVdoLoop() {
    this.vdoSourceGetter = null;
    if (this.vdoTimer) {
      clearTimeout(this.vdoTimer);
      this.vdoTimer = null;
    }
  }

  /**
   * Records 3.5 seconds of live audio or rear-VDO video, trains a custom `f16` classifier
   * row in the WebAI worker, and resolves with `{ cue, modelPayload }` ready for Firestore.
   */
  async trainCustomCue({
    label,
    modality = 'audio',
    tier = 2,
    durationMs = 3500,
    isGuardianMicActive = false,
    getVdoDrawable = null,
    onProgress = null,
  }) {
    const cleanLabel = String(label || '').trim();
    if (!cleanLabel) {
      throw new Error('Enter a name for the custom cue first (e.g., "My Doorbell").');
    }
    if (this.isTraining) {
      throw new Error('A training capture is already in progress.');
    }

    const worker = this.ensureWorker();
    this.isTraining = true;
    const trainId = `train_${Date.now()}`;

    // Pre-warm the needed small backbone BEFORE starting the 3.5s capture timer
    if (modality === 'audio') {
      worker.postMessage({ type: 'configure', warmupAudio: true });
      // If Guardian Mode isn't currently streaming microphone PCM, open a temporary 16kHz mic capture
      if (!isGuardianMicActive) {
        await this._startTempMicCapture();
      }
    } else {
      const drawable = getVdoDrawable?.();
      if (!drawable) {
        this.isTraining = false;
        throw new Error(
          'Connect an active VDO.Ninja rear-camera stream before training a Rear VDO visual cue.'
        );
      }
      worker.postMessage({ type: 'configure', warmupVdo: true });
      if (!this.vdoTimer) {
        this.startVdoLoop(getVdoDrawable);
      }
    }

    return new Promise((resolve, reject) => {
      const onMsg = (ev) => {
        const d = ev.data || {};
        if (d.type === 'training_progress' && d.id === trainId) {
          onProgress?.(d.collected);
        } else if (d.type === 'training_complete') {
          cleanup();
          this.trainedClasses = d.modelPayload?.classes || this.trainedClasses;
          this.onWeightsChanged(d.modelPayload);
          this._emitStatus();
          resolve({ cue: d.cue, modelPayload: d.modelPayload });
        } else if (d.type === 'training_error') {
          cleanup();
          reject(new Error(d.message || 'Custom cue training failed.'));
        }
      };

      const cleanup = () => {
        clearTimeout(finishTimer);
        clearTimeout(safetyTimer);
        worker.removeEventListener('message', onMsg);
        this._stopTempMicCapture();
        this.isTraining = false;
      };

      worker.addEventListener('message', onMsg);
      worker.postMessage({
        type: 'start_training',
        id: trainId,
        label: cleanLabel,
        modality,
        tier,
      });

      const finishTimer = setTimeout(() => {
        worker.postMessage({ type: 'finish_training', id: trainId });
      }, durationMs);

      const safetyTimer = setTimeout(() => {
        cleanup();
        reject(new Error('Training timed out while loading WebAI model. Please try again.'));
      }, durationMs + 15000);
    });
  }

  removeCue(cueId) {
    if (!cueId) return;
    this.ensureWorker().postMessage({ type: 'remove_cue', cueId });
  }

  clearAllCues() {
    this.ensureWorker().postMessage({ type: 'clear_cues' });
  }

  async _startTempMicCapture() {
    this._stopTempMicCapture();
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        sampleRate: 16000,
        channelCount: 1,
        echoCancellation: false,
        noiseSuppression: false,
      },
    });
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    const ctx = new AudioCtx({ sampleRate: 16000 });
    if (ctx.state === 'suspended') await ctx.resume();
    const src = ctx.createMediaStreamSource(stream);
    const proc = ctx.createScriptProcessor(4096, 1, 1);
    proc.onaudioprocess = (ev) => {
      const ch = ev.inputBuffer.getChannelData(0);
      const pcm = new Int16Array(ch.length);
      for (let i = 0; i < ch.length; i++) {
        const s = Math.max(-1, Math.min(1, ch[i]));
        pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
      }
      this.feedPcmBuffer(pcm.buffer);
    };
    src.connect(proc);
    proc.connect(ctx.destination);

    this._tempMicCleanup = () => {
      try {
        proc.disconnect();
        src.disconnect();
      } catch {}
      ctx.close().catch(() => {});
      stream.getTracks().forEach((t) => t.stop());
    };
  }

  _stopTempMicCapture() {
    if (this._tempMicCleanup) {
      this._tempMicCleanup();
      this._tempMicCleanup = null;
    }
  }

  _handleWorkerMessage(msg) {
    switch (msg.type) {
      case 'model_status': {
        if (msg.pipeline === 'audio') {
          this.audioModelStatus = { state: msg.state, detail: msg.detail };
        } else if (msg.pipeline === 'vdo') {
          this.vdoModelStatus = { state: msg.state, detail: msg.detail };
        }
        this._emitStatus();
        break;
      }

      case 'weights_hydrated': {
        this.trainedClasses = Array.isArray(msg.classes) ? msg.classes : [];
        this._emitStatus();
        break;
      }

      case 'weights_updated': {
        this.trainedClasses = Array.isArray(msg.modelPayload?.classes)
          ? msg.modelPayload.classes
          : [];
        this.onWeightsChanged(msg.modelPayload);
        this._emitStatus();
        break;
      }

      case 'reflex_alert': {
        if (this._isPaused) return;
        this.onReflexAlert({
          source: msg.source,
          inferMs: msg.inferMs,
          boostGeminiFps: Boolean(msg.boostGeminiFps),
          alert: msg.alert,
        });
        break;
      }

      default:
        break;
    }
  }

  _emitStatus() {
    this.onStatusChange({
      prefs: this.prefs,
      audio: this.audioModelStatus,
      vdo: this.vdoModelStatus,
      trainedClasses: this.trainedClasses,
    });
  }

  dispose() {
    this.stopVdoLoop();
    this._stopTempMicCapture();
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
  }
}
