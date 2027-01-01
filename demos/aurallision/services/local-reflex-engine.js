/**
 * local-reflex-engine.js
 * Main-thread coordinator for Aurallision's off-thread Local WebAI Reflex & FaceID Worker:
 * - Streams 16 kHz PCM microphone chunks, ~8 FPS Rear-VDO `ImageBitmap` frames, and ~3 FPS
 *   Front/Rear Face Recognition `ImageBitmap` frames zero-copy into `local-reflex-worker.js`
 * - Orchestrates 3.5s few-shot training for custom audio/VDO hazard cues AND 5s local video
 *   face recognition enrollment (from Front Camera, Rear VDO.Ninja Stream, or Local Video File)
 * - Syncs compact `f16` trained weights with Cloud Firestore (`users/{uid}/models/reflex_weights`
 *   and `users/{uid}/models/face_weights`).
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
        enableFaceRecognition: parsed.enableFaceRecognition !== false,
      };
    }
  } catch {}
  return {
    enableAudioReflex: true,
    enableVdoReflex: true,
    enableFaceRecognition: true,
  };
}

export function saveLocalReflexPrefs(prefs) {
  const clean = {
    enableAudioReflex: prefs?.enableAudioReflex !== false,
    enableVdoReflex: prefs?.enableVdoReflex !== false,
    enableFaceRecognition: prefs?.enableFaceRecognition !== false,
  };
  try {
    localStorage.setItem(WEBAI_PREFS_KEY, JSON.stringify(clean));
  } catch {}
  return clean;
}

function isDrawableReady(src) {
  if (!src) return false;
  // HTMLCanvasElement / OffscreenCanvas
  if (typeof src.getContext === 'function' && src.width > 0 && src.height > 0) {
    return true;
  }
  // HTMLVideoElement
  if (src.readyState >= 2 && src.videoWidth > 0 && src.videoHeight > 0) {
    return true;
  }
  return false;
}

export class LocalReflexEngine {
  constructor({
    onReflexAlert,
    onFaceRecognized,
    onStatusChange,
    onWeightsChanged,
    onFaceWeightsChanged,
  } = {}) {
    this.onReflexAlert = onReflexAlert || (() => {});
    this.onFaceRecognized = onFaceRecognized || (() => {});
    this.onStatusChange = onStatusChange || (() => {});
    this.onWeightsChanged = onWeightsChanged || (() => {});
    this.onFaceWeightsChanged = onFaceWeightsChanged || (() => {});

    this.prefs = loadLocalReflexPrefs();
    this.worker = null;
    this.vdoTimer = null;
    this.vdoSourceGetter = null;
    this._vdoFrameInFlight = false;

    this.faceTimer = null;
    this.faceSources = null;
    this._faceFrameInFlight = false;
    this._faceTurn = 0;

    this._isPaused = false;

    this.audioModelStatus = { state: 'idle', detail: 'Standby' };
    this.vdoModelStatus = { state: 'idle', detail: 'Standby' };
    this.faceModelStatus = { state: 'idle', detail: 'Standby' };
    this.trainedClasses = [];
    this.trainedFaces = [];
    this.isTraining = false;
    this._tempMicCleanup = null;
    this._tempCamCleanup = null;
  }

  ensureWorker() {
    if (this.worker) return this.worker;
    const workerUrl = new URL('./local-reflex-worker.js?v=12', import.meta.url);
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
      enableFaceRecognition: this.prefs.enableFaceRecognition,
    });
    return this.worker;
  }

  setPreferences(nextPrefs) {
    this.prefs = saveLocalReflexPrefs({ ...this.prefs, ...nextPrefs });
    if (this.worker) {
      this.worker.postMessage({
        type: 'configure',
        enableBuiltinAudio: this.prefs.enableAudioReflex,
        enableBuiltinVdo: this.prefs.enableVdoReflex,
        enableFaceRecognition: this.prefs.enableFaceRecognition,
      });
    }
    this._emitStatus();
  }

  setPaused(paused) {
    this._isPaused = Boolean(paused);
  }

  hydrateWeights(modelPayload) {
    const worker = this.ensureWorker();
    worker.postMessage({
      type: 'hydrate_weights',
      modelPayload: modelPayload || null,
    });
  }

  hydrateFaceWeights(modelPayload) {
    const worker = this.ensureWorker();
    worker.postMessage({
      type: 'hydrate_face_weights',
      modelPayload: modelPayload || null,
    });
  }

  warmup({ audio = true, vdo = false, face = false } = {}) {
    const worker = this.ensureWorker();
    worker.postMessage({
      type: 'configure',
      enableBuiltinAudio: this.prefs.enableAudioReflex,
      enableBuiltinVdo: this.prefs.enableVdoReflex,
      enableFaceRecognition: this.prefs.enableFaceRecognition,
      warmupAudio: Boolean(audio && (this.prefs.enableAudioReflex || this.trainedClasses.length)),
      warmupVdo: Boolean(vdo && (this.prefs.enableVdoReflex || this.trainedClasses.length)),
      warmupFace: Boolean(face && (this.prefs.enableFaceRecognition && this.trainedFaces.length)),
    });
  }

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
        if (isDrawableReady(videoEl) && typeof createImageBitmap === 'function') {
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
   * Starts ~3 FPS off-thread Face Recognition loop across Front/XR Camera and Rear VDO stream.
   */
  startFaceLoop({ getFrontDrawable, getVdoDrawable } = {}) {
    this.stopFaceLoop();
    this.faceSources = {
      getFrontDrawable: getFrontDrawable || (() => null),
      getVdoDrawable: getVdoDrawable || (() => null),
    };
    if (this.prefs.enableFaceRecognition && this.trainedFaces.length > 0) {
      this.warmup({ audio: false, vdo: false, face: true });
    }

    const tick = async () => {
      if (!this.faceSources) return;
      if (
        !this._faceFrameInFlight &&
        !this._isPaused &&
        !this.isTraining &&
        this.prefs.enableFaceRecognition &&
        this.trainedFaces.length > 0 &&
        typeof createImageBitmap === 'function'
      ) {
        const frontSrc = this.faceSources.getFrontDrawable();
        const vdoSrc = this.faceSources.getVdoDrawable();
        const frontReady = isDrawableReady(frontSrc);
        const vdoReady = isDrawableReady(vdoSrc);

        let chosenSrc = null;
        let chosenChannel = 'front';
        if (frontReady && vdoReady) {
          const useVdo = this._faceTurn % 2 === 1;
          this._faceTurn++;
          chosenSrc = useVdo ? vdoSrc : frontSrc;
          chosenChannel = useVdo ? 'vdo' : 'front';
        } else if (frontReady) {
          chosenSrc = frontSrc;
          chosenChannel = 'front';
        } else if (vdoReady) {
          chosenSrc = vdoSrc;
          chosenChannel = 'vdo';
        }

        if (chosenSrc) {
          this._faceFrameInFlight = true;
          try {
            const bitmap = await createImageBitmap(chosenSrc, {
              resizeWidth: 480,
              resizeHeight: 270,
              resizeQuality: 'medium',
            });
            this.ensureWorker().postMessage(
              {
                type: 'face_frame',
                bitmap,
                source: chosenChannel,
                timestampMs: Date.now(),
              },
              [bitmap]
            );
          } catch {
            // Ignore transient frame decode races
          } finally {
            this._faceFrameInFlight = false;
          }
        }
      }
      if (this.faceSources) {
        this.faceTimer = setTimeout(tick, 340); // ~3 FPS balanced face scan
      }
    };

    this.faceTimer = setTimeout(tick, 340);
  }

  stopFaceLoop() {
    this.faceSources = null;
    if (this.faceTimer) {
      clearTimeout(this.faceTimer);
      this.faceTimer = null;
    }
  }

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

    if (modality === 'audio') {
      worker.postMessage({ type: 'configure', warmupAudio: true });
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

  /**
   * Enrolls or updates a person's local Face Recognition profile (`users/{uid}/models/face_weights`)
   * from 5 seconds of live camera/VDO video OR an uploaded local video clip (`File`).
   */
  async trainFaceFromVideo({
    label,
    source = 'front', // 'front' | 'vdo' | 'video_file'
    videoFile = null,
    tier = 2,
    durationMs = 5000,
    getFrontDrawable = null,
    getVdoDrawable = null,
    onProgress = null,
  }) {
    const cleanLabel = String(label || '').trim();
    if (!cleanLabel) {
      throw new Error('Enter the person\'s name first (e.g., "Alex" or "Sarah").');
    }
    if (this.isTraining) {
      throw new Error('Another training capture is currently in progress.');
    }

    const worker = this.ensureWorker();
    this.isTraining = true;
    const trainId = `facetrain_${Date.now()}`;

    let liveSourceGetter = null;
    let fileCleanup = null;

    try {
      if (source === 'video_file') {
        if (!videoFile) {
          throw new Error('Choose a local video file (.mp4 / .webm / .mov) containing the person\'s face.');
        }
      } else if (source === 'vdo') {
        const drawable = getVdoDrawable?.();
        if (!isDrawableReady(drawable)) {
          throw new Error('Connect an active VDO.Ninja rear-camera stream before training from Rear VDO.');
        }
        liveSourceGetter = getVdoDrawable;
      } else {
        // Front / Local camera: use existing Guardian camera if active, or open a temporary camera stream
        if (isDrawableReady(getFrontDrawable?.())) {
          liveSourceGetter = getFrontDrawable;
        } else {
          const tempVideoEl = await this._startTempCamCapture();
          liveSourceGetter = () => tempVideoEl;
        }
      }
    } catch (setupErr) {
      this._stopTempCamCapture();
      this.isTraining = false;
      throw setupErr;
    }

    // Wait for FaceID models (BlazeFace + FaceMesh + MobileNetV3-Small) to finish loading BEFORE starting timer
    await new Promise((resolveWarmup) => {
      if (this.faceModelStatus.state === 'ready') {
        resolveWarmup();
        return;
      }
      const onWarm = (ev) => {
        const d = ev.data || {};
        if (d.type === 'model_status' && d.pipeline === 'face' && (d.state === 'ready' || d.state === 'error')) {
          clearTimeout(wTimer);
          worker.removeEventListener('message', onWarm);
          resolveWarmup();
        }
      };
      const wTimer = setTimeout(() => {
        worker.removeEventListener('message', onWarm);
        resolveWarmup();
      }, 15000);
      worker.addEventListener('message', onWarm);
      worker.postMessage({ type: 'configure', warmupFace: true });
    });

    return new Promise((resolve, reject) => {
      let sampleInterval = null;
      let finishTimer = null;
      let finishedSent = false;

      const requestFinish = () => {
        if (finishedSent) return;
        finishedSent = true;
        if (sampleInterval) {
          clearInterval(sampleInterval);
          sampleInterval = null;
        }
        worker.postMessage({ type: 'finish_face_training', id: trainId });
      };

      const cleanup = () => {
        if (sampleInterval) clearInterval(sampleInterval);
        if (finishTimer) clearTimeout(finishTimer);
        clearTimeout(safetyTimer);
        worker.removeEventListener('message', onMsg);
        if (fileCleanup) {
          fileCleanup();
          fileCleanup = null;
        }
        this._stopTempCamCapture();
        this.isTraining = false;
      };

      const onMsg = (ev) => {
        const d = ev.data || {};
        if (d.type === 'face_training_progress' && d.id === trainId) {
          onProgress?.({
            collected: d.collected,
            faceDetected: d.faceDetected,
            previewBitmap: d.previewBitmap || null,
          });
        } else if (d.type === 'face_training_complete') {
          cleanup();
          this.trainedFaces = d.modelPayload?.classes || this.trainedFaces;
          this.onFaceWeightsChanged(d.modelPayload);
          this._emitStatus();
          resolve({ person: d.person, modelPayload: d.modelPayload });
        } else if (d.type === 'face_training_error') {
          cleanup();
          reject(new Error(d.message || 'Face recognition training failed.'));
        }
      };

      worker.addEventListener('message', onMsg);
      worker.postMessage({
        type: 'start_face_training',
        id: trainId,
        label: cleanLabel,
        source,
        tier,
      });

      if (source === 'video_file' && videoFile) {
        this._sampleFramesFromVideoFile(videoFile, async (videoEl) => {
          if (finishedSent) return;
          const bmp = await createImageBitmap(videoEl, {
            resizeWidth: 480,
            resizeHeight: 270,
            resizeQuality: 'medium',
          });
          worker.postMessage(
            { type: 'face_frame', bitmap: bmp, source: 'video_file', timestampMs: Date.now() },
            [bmp]
          );
        })
          .then((cleanupFn) => {
            fileCleanup = cleanupFn;
            requestFinish();
          })
          .catch((err) => {
            cleanup();
            reject(err);
          });
      } else {
        let frameBusy = false;
        sampleInterval = setInterval(async () => {
          if (frameBusy || finishedSent) return;
          const src = liveSourceGetter?.();
          if (!isDrawableReady(src) || typeof createImageBitmap !== 'function') return;
          frameBusy = true;
          try {
            const bmp = await createImageBitmap(src, {
              resizeWidth: 480,
              resizeHeight: 270,
              resizeQuality: 'medium',
            });
            worker.postMessage(
              { type: 'face_frame', bitmap: bmp, source, timestampMs: Date.now() },
              [bmp]
            );
          } catch {
            // Ignore transient frame race
          } finally {
            frameBusy = false;
          }
        }, 165); // ~6 FPS multi-pose video sampling

        finishTimer = setTimeout(() => {
          requestFinish();
        }, durationMs);
      }

      const safetyTimer = setTimeout(() => {
        cleanup();
        reject(new Error('Face video training timed out. Please try again.'));
      }, Math.max(durationMs, 12000) + 18000);
    });
  }

  async _sampleFramesFromVideoFile(file, onFrameReady) {
    const objectUrl = URL.createObjectURL(file);
    const vid = document.createElement('video');
    vid.muted = true;
    vid.playsInline = true;
    vid.preload = 'auto';
    vid.src = objectUrl;

    const cleanup = () => {
      try {
        vid.pause();
        vid.removeAttribute('src');
        vid.load();
      } catch {}
      URL.revokeObjectURL(objectUrl);
    };

    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Could not decode selected video file.')), 8000);
      vid.onloadedmetadata = () => {
        clearTimeout(timer);
        resolve();
      };
      vid.onerror = () => {
        clearTimeout(timer);
        reject(new Error('Unsupported video format. Use an MP4 or WebM video clip.'));
      };
    });

    const duration = Number.isFinite(vid.duration) && vid.duration > 0.2 ? vid.duration : 4.0;
    const targetSamples = Math.min(28, Math.max(12, Math.floor(duration * 5)));
    const stepSec = duration / targetSamples;

    for (let i = 0; i < targetSamples; i++) {
      const targetTime = Math.min(duration - 0.05, Math.max(0, i * stepSec));
      await new Promise((resolveSeek) => {
        const seekTimeout = setTimeout(resolveSeek, 600);
        vid.onseeked = () => {
          clearTimeout(seekTimeout);
          resolveSeek();
        };
        try {
          vid.currentTime = targetTime;
        } catch {
          clearTimeout(seekTimeout);
          resolveSeek();
        }
      });
      if (vid.readyState >= 2 && vid.videoWidth > 0) {
        await onFrameReady(vid);
      }
    }

    return cleanup;
  }

  removeCue(cueId) {
    if (!cueId) return;
    this.ensureWorker().postMessage({ type: 'remove_cue', cueId });
  }

  clearAllCues() {
    this.ensureWorker().postMessage({ type: 'clear_cues' });
  }

  removeFace(faceId) {
    if (!faceId) return;
    this.ensureWorker().postMessage({ type: 'remove_face', faceId });
  }

  clearAllFaces() {
    this.ensureWorker().postMessage({ type: 'clear_faces' });
  }

  async _startTempCamCapture() {
    this._stopTempCamCapture();
    const stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: 'user' },
        width: { ideal: 640 },
        height: { ideal: 360 },
      },
      audio: false,
    });
    const vid = document.createElement('video');
    vid.muted = true;
    vid.playsInline = true;
    vid.autoplay = true;
    vid.style.cssText =
      'position:fixed;top:0;left:0;width:32px;height:18px;opacity:0.001;pointer-events:none;z-index:-10;';
    document.body.appendChild(vid);
    vid.srcObject = stream;
    await vid.play().catch(() => {});

    // Wait briefly until first camera frame is decoded
    const startWait = Date.now();
    while (vid.readyState < 2 && Date.now() - startWait < 3500) {
      await new Promise((r) => setTimeout(r, 80));
    }

    this._tempCamCleanup = () => {
      try {
        vid.srcObject = null;
        vid.remove();
      } catch {}
      stream.getTracks().forEach((t) => t.stop());
    };
    return vid;
  }

  _stopTempCamCapture() {
    if (this._tempCamCleanup) {
      this._tempCamCleanup();
      this._tempCamCleanup = null;
    }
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
        } else if (msg.pipeline === 'face') {
          this.faceModelStatus = { state: msg.state, detail: msg.detail };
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

      case 'face_weights_hydrated': {
        this.trainedFaces = Array.isArray(msg.classes) ? msg.classes : [];
        this._emitStatus();
        break;
      }

      case 'face_weights_updated': {
        this.trainedFaces = Array.isArray(msg.modelPayload?.classes)
          ? msg.modelPayload.classes
          : [];
        this.onFaceWeightsChanged(msg.modelPayload);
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

      case 'face_recognized': {
        if (this._isPaused) return;
        this.onFaceRecognized({
          person: msg.person,
          inferMs: msg.inferMs,
          alert: msg.alert,
        });
        this.onReflexAlert({
          source: 'face_recognition',
          inferMs: msg.inferMs,
          boostGeminiFps: false,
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
      face: this.faceModelStatus,
      trainedClasses: this.trainedClasses,
      trainedFaces: this.trainedFaces,
    });
  }

  dispose() {
    this.stopVdoLoop();
    this.stopFaceLoop();
    this._stopTempMicCapture();
    this._stopTempCamCapture();
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
  }
}
