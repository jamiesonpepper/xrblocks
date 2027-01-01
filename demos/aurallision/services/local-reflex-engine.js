/**
 * local-reflex-engine.js
 * Main-thread coordinator for Aurallision's off-thread Local WebAI Reflex & FaceID Worker:
 * - Uses exclusively the local Microphone and Front-Facing Camera
 * - Streams 16 kHz PCM microphone chunks and Front-Facing Camera `ImageBitmap` frames
 *   zero-copy into `local-reflex-worker.js`
 * - Supports in-headset 3D XR HUD & Menu training (with live progress + cancellation) as well
 *   as 2D Setup training for Sound cues (3.5s), Front-Camera Video cues (3.5s), and Front-Camera
 *   Face Recognition (5s)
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
        enableFrontVideo: parsed.enableFrontVideo !== false,
        enableFaceRecognition: parsed.enableFaceRecognition !== false,
      };
    }
  } catch {}
  return {
    enableAudioReflex: true,
    enableFrontVideo: true,
    enableFaceRecognition: true,
  };
}

export function saveLocalReflexPrefs(prefs) {
  const clean = {
    enableAudioReflex: prefs?.enableAudioReflex !== false,
    enableFrontVideo: prefs?.enableFrontVideo !== false,
    enableFaceRecognition: prefs?.enableFaceRecognition !== false,
  };
  try {
    localStorage.setItem(WEBAI_PREFS_KEY, JSON.stringify(clean));
  } catch {}
  return clean;
}

function isDrawableReady(src) {
  if (!src) return false;
  if (typeof src.getContext === 'function' && src.width > 0 && src.height > 0) {
    return true;
  }
  if (src.readyState >= 2 && src.videoWidth > 0 && src.videoHeight > 0) {
    return true;
  }
  return false;
}

export class LocalReflexEngine {
  constructor({
    onReflexAlert,
    onFaceRecognized,
    onFacePresenceChanged,
    onStatusChange,
    onWeightsChanged,
    onFaceWeightsChanged,
  } = {}) {
    this.onReflexAlert = onReflexAlert || (() => {});
    this.onFaceRecognized = onFaceRecognized || (() => {});
    this.onFacePresenceChanged = onFacePresenceChanged || (() => {});
    this.onStatusChange = onStatusChange || (() => {});
    this.onWeightsChanged = onWeightsChanged || (() => {});
    this.onFaceWeightsChanged = onFaceWeightsChanged || (() => {});

    this.prefs = loadLocalReflexPrefs();
    this.worker = null;

    this.frontVideoTimer = null;
    this.frontVideoSourceGetter = null;
    this._frontVideoInFlight = false;

    this.faceTimer = null;
    this.faceFrontSourceGetter = null;
    this._faceFrameInFlight = false;

    this._isPaused = false;

    this.audioModelStatus = { state: 'idle', detail: 'Standby' };
    this.videoModelStatus = { state: 'idle', detail: 'Standby' };
    this.faceModelStatus = { state: 'idle', detail: 'Standby' };
    this.trainedClasses = [];
    this.trainedFaces = [];
    this.activePresentFaces = [];
    this.recentSeenFaces = new Map();
    this.lastFaceScanMeta = {
      totalFacesDetected: 0,
      unrecognizedFaceCount: 0,
      inferMs: 0,
      updatedAt: 0,
    };
    this._pendingFaceQueries = new Map();
    this._lastTrainedKind = 'face';
    this.isTraining = false;
    this._activeCancelTraining = null;
    this._tempMicCleanup = null;
    this._tempCamCleanup = null;
  }

  ensureWorker() {
    if (this.worker) return this.worker;
    const workerUrl = new URL('./local-reflex-worker.js?v=20', import.meta.url);
    // Classic Worker (not type: 'module') so MediaPipe's internal `importScripts` WASM loader works natively
    this.worker = new Worker(workerUrl);
    this.worker.addEventListener('message', (ev) => this._handleWorkerMessage(ev.data || {}));
    this.worker.addEventListener('error', (err) => {
      console.warn('[LocalReflexEngine] Worker error:', err?.message || err);
    });

    this.worker.postMessage({
      type: 'configure',
      enableBuiltinAudio: this.prefs.enableAudioReflex,
      enableFrontVideo: this.prefs.enableFrontVideo,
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
        enableFrontVideo: this.prefs.enableFrontVideo,
        enableFaceRecognition: this.prefs.enableFaceRecognition,
      });
    }
    this._emitStatus();
  }

  setPaused(paused) {
    this._isPaused = Boolean(paused);
  }

  get hasPendingFaceQuery() {
    return this._pendingFaceQueries.size > 0;
  }

  cancelActiveTraining() {
    if (typeof this._activeCancelTraining === 'function') {
      this._activeCancelTraining();
      this._activeCancelTraining = null;
      return true;
    }
    return false;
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

  warmup({ audio = true, video = false, face = false } = {}) {
    const worker = this.ensureWorker();
    const hasVisualCues = this.trainedClasses.some((c) => c.modality === 'video');
    worker.postMessage({
      type: 'configure',
      enableBuiltinAudio: this.prefs.enableAudioReflex,
      enableFrontVideo: this.prefs.enableFrontVideo,
      enableFaceRecognition: this.prefs.enableFaceRecognition,
      warmupAudio: Boolean(audio && (this.prefs.enableAudioReflex || this.trainedClasses.length)),
      warmupVideo: Boolean(video && this.prefs.enableFrontVideo && hasVisualCues),
      warmupFace: Boolean(face && this.prefs.enableFaceRecognition && this.trainedFaces.length),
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

  /**
   * Front-facing camera loop for user-trained custom visual cues (`modality === 'video'`).
   */
  startFrontVideoLoop(getFrontDrawableFn) {
    this.stopFrontVideoLoop();
    this.frontVideoSourceGetter = getFrontDrawableFn;

    const tick = async () => {
      if (!this.frontVideoSourceGetter) return;
      const hasVisualCues =
        this.prefs.enableFrontVideo &&
        this.trainedClasses.some((c) => c.modality === 'video');
      if (
        !this._frontVideoInFlight &&
        !this._isPaused &&
        !this.isTraining &&
        hasVisualCues
      ) {
        const frontSrc = this.frontVideoSourceGetter();
        if (isDrawableReady(frontSrc) && typeof createImageBitmap === 'function') {
          this._frontVideoInFlight = true;
          try {
            const bitmap = await createImageBitmap(frontSrc, {
              resizeWidth: 320,
              resizeHeight: 180,
              resizeQuality: 'low',
            });
            this.ensureWorker().postMessage(
              { type: 'front_video_frame', bitmap, timestampMs: Date.now() },
              [bitmap]
            );
          } catch {
            // Ignore transient frame decode races
          } finally {
            this._frontVideoInFlight = false;
          }
        }
      }
      if (this.frontVideoSourceGetter) {
        this.frontVideoTimer = setTimeout(tick, 165); // ~6 FPS front visual cue scan
      }
    };

    this.frontVideoTimer = setTimeout(tick, 165);
  }

  stopFrontVideoLoop() {
    this.frontVideoSourceGetter = null;
    if (this.frontVideoTimer) {
      clearTimeout(this.frontVideoTimer);
      this.frontVideoTimer = null;
    }
  }

  /**
   * Starts ~3 FPS off-thread Face Recognition loop strictly on the Front-Facing Camera.
   */
  startFaceLoop({ getFrontDrawable } = {}) {
    this.stopFaceLoop();
    this.faceFrontSourceGetter = getFrontDrawable || (() => null);
    if (this.prefs.enableFaceRecognition && this.trainedFaces.length > 0) {
      this.warmup({ audio: false, video: false, face: true });
    }

    const tick = async () => {
      if (!this.faceFrontSourceGetter) return;
      if (
        !this._faceFrameInFlight &&
        !this._isPaused &&
        !this.isTraining &&
        this.prefs.enableFaceRecognition &&
        this.trainedFaces.length > 0 &&
        typeof createImageBitmap === 'function'
      ) {
        const frontSrc = this.faceFrontSourceGetter();
        if (isDrawableReady(frontSrc)) {
          this._faceFrameInFlight = true;
          try {
            const bitmap = await createImageBitmap(frontSrc, {
              resizeWidth: 480,
              resizeHeight: 270,
              resizeQuality: 'medium',
            });
            this.ensureWorker().postMessage(
              {
                type: 'face_frame',
                bitmap,
                source: 'front',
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
      if (this.faceFrontSourceGetter) {
        this.faceTimer = setTimeout(tick, 340); // ~3 FPS balanced face scan
      }
    };

    this.faceTimer = setTimeout(tick, 340);
  }

  stopFaceLoop() {
    this.faceFrontSourceGetter = null;
    if (this.faceTimer) {
      clearTimeout(this.faceTimer);
      this.faceTimer = null;
    }
  }

  /**
   * Trains a custom Audio (`audio`) or Front-Facing Camera Video (`video`) cue.
   */
  async trainCustomCue({
    label,
    modality = 'audio',
    tier = 2,
    durationMs = 3500,
    isGuardianMicActive = false,
    getFrontDrawable = null,
    onProgress = null,
  }) {
    const cleanLabel = String(label || '').trim();
    if (!cleanLabel) {
      throw new Error('Enter a name for the custom cue first (e.g., "My Doorbell").');
    }
    if (this.isTraining) {
      throw new Error('A training capture is already in progress.');
    }

    const normalizedModality = modality === 'video' ? 'video' : 'audio';
    const worker = this.ensureWorker();
    this.isTraining = true;
    const trainId = `train_${Date.now()}`;

    let liveFrontGetter = null;
    try {
      if (normalizedModality === 'audio') {
        worker.postMessage({ type: 'configure', warmupAudio: true });
        if (!isGuardianMicActive) {
          await this._startTempMicCapture();
        }
      } else {
        worker.postMessage({ type: 'configure', warmupVideo: true });
        // Note: In WebXR on Galaxy XR / XREAL Aura, xrRawCameraSampler may deliver its first frame
        // ~150ms after `this.isTraining` becomes true; allow `getFrontDrawable` dynamically if present!
        if (typeof getFrontDrawable === 'function') {
          const waitStart = Date.now();
          while (!isDrawableReady(getFrontDrawable()) && Date.now() - waitStart < 600) {
            await new Promise((r) => setTimeout(r, 80));
          }
        }
        if (isDrawableReady(getFrontDrawable?.())) {
          liveFrontGetter = getFrontDrawable;
        } else {
          const tempVid = await this._startTempFrontCamCapture();
          liveFrontGetter = () => tempVid;
        }
      }
    } catch (err) {
      this._stopTempMicCapture();
      this._stopTempCamCapture();
      this.isTraining = false;
      throw err;
    }

    return new Promise((resolve, reject) => {
      let videoSampleTimer = null;
      const startedAt = Date.now();

      const onMsg = (ev) => {
        const d = ev.data || {};
        if (d.type === 'training_progress' && d.id === trainId) {
          const ratio = Math.min(1, (Date.now() - startedAt) / Math.max(1, durationMs));
          onProgress?.(d.collected, ratio);
        } else if (d.type === 'training_complete') {
          cleanup();
          this._lastTrainedKind = 'cue';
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
        this._activeCancelTraining = null;
        if (videoSampleTimer) clearInterval(videoSampleTimer);
        clearTimeout(finishTimer);
        clearTimeout(safetyTimer);
        worker.removeEventListener('message', onMsg);
        this._stopTempMicCapture();
        this._stopTempCamCapture();
        this.isTraining = false;
      };

      this._activeCancelTraining = () => {
        cleanup();
        reject(new Error('Training cancelled.'));
      };

      worker.addEventListener('message', onMsg);
      worker.postMessage({
        type: 'start_training',
        id: trainId,
        label: cleanLabel,
        modality: normalizedModality,
        tier,
      });

      if (normalizedModality === 'video' && liveFrontGetter) {
        let busy = false;
        videoSampleTimer = setInterval(async () => {
          if (busy) return;
          const src = liveFrontGetter();
          if (!isDrawableReady(src) || typeof createImageBitmap !== 'function') return;
          busy = true;
          try {
            const bmp = await createImageBitmap(src, {
              resizeWidth: 320,
              resizeHeight: 180,
              resizeQuality: 'low',
            });
            worker.postMessage(
              { type: 'front_video_frame', bitmap: bmp, timestampMs: Date.now() },
              [bmp]
            );
          } catch {
            // Ignore transient frame race
          } finally {
            busy = false;
          }
        }, 140);
      }

      const finishTimer = setTimeout(() => {
        if (videoSampleTimer) {
          clearInterval(videoSampleTimer);
          videoSampleTimer = null;
        }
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
   * strictly from 5 seconds of live Front-Facing Camera video.
   */
  async trainFaceFromVideo({
    label,
    tier = 2,
    durationMs = 5000,
    getFrontDrawable = null,
    onProgress = null,
  }) {
    const cleanLabel = String(label || '').trim();
    if (!cleanLabel) {
      throw new Error('Enter the person\'s name first (e.g., "Alex" or "Mom").');
    }
    if (this.isTraining) {
      throw new Error('Another training capture is currently in progress.');
    }

    const worker = this.ensureWorker();
    this.isTraining = true;
    const trainId = `facetrain_${Date.now()}`;

    let liveSourceGetter = null;
    try {
      if (typeof getFrontDrawable === 'function') {
        const waitStart = Date.now();
        while (!isDrawableReady(getFrontDrawable()) && Date.now() - waitStart < 600) {
          await new Promise((r) => setTimeout(r, 80));
        }
      }
      if (isDrawableReady(getFrontDrawable?.())) {
        liveSourceGetter = getFrontDrawable;
      } else {
        const tempVideoEl = await this._startTempFrontCamCapture();
        liveSourceGetter = () => tempVideoEl;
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
        if (
          d.type === 'model_status' &&
          d.pipeline === 'face' &&
          (d.state === 'ready' || d.state === 'error')
        ) {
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
      const startedAt = Date.now();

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
        this._activeCancelTraining = null;
        if (sampleInterval) clearInterval(sampleInterval);
        if (finishTimer) clearTimeout(finishTimer);
        clearTimeout(safetyTimer);
        worker.removeEventListener('message', onMsg);
        this._stopTempCamCapture();
        this.isTraining = false;
      };

      this._activeCancelTraining = () => {
        cleanup();
        reject(new Error('Face training cancelled.'));
      };

      const onMsg = (ev) => {
        const d = ev.data || {};
        if (d.type === 'face_training_progress' && d.id === trainId) {
          const ratio = Math.min(1, (Date.now() - startedAt) / Math.max(1, durationMs));
          onProgress?.({
            collected: d.collected,
            faceDetected: d.faceDetected,
            previewBitmap: d.previewBitmap || null,
            progressRatio: ratio,
          });
        } else if (d.type === 'face_training_complete') {
          cleanup();
          this._lastTrainedKind = 'face';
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
        source: 'front',
        tier,
      });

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
            { type: 'face_frame', bitmap: bmp, source: 'front', timestampMs: Date.now() },
            [bmp]
          );
        } catch {
          // Ignore transient frame race
        } finally {
          frameBusy = false;
        }
      }, 165);

      finishTimer = setTimeout(() => {
        requestFinish();
      }, durationMs);

      const safetyTimer = setTimeout(() => {
        cleanup();
        reject(new Error('Face video training timed out. Please try again.'));
      }, durationMs + 18000);
    });
  }

  removeCue(cueId) {
    if (!cueId) return false;
    this.ensureWorker().postMessage({ type: 'remove_cue', cueId });
    return true;
  }

  renameCue(cueId, nextLabel) {
    const clean = String(nextLabel || '').trim().slice(0, 48);
    if (!cueId || !clean) return false;
    this.ensureWorker().postMessage({ type: 'rename_cue', cueId, label: clean });
    return true;
  }

  removeCueByName(nameQuery) {
    const q = String(nameQuery || '').trim().toLowerCase();
    if (!q) return null;
    const match =
      this.trainedClasses.find((c) => c.label.toLowerCase() === q) ||
      this.trainedClasses.find((c) => c.label.toLowerCase().includes(q));
    if (!match) return null;
    this.removeCue(match.id);
    return { kind: 'cue', id: match.id, label: match.label };
  }

  clearAllCues() {
    const count = this.trainedClasses.length;
    this.ensureWorker().postMessage({ type: 'clear_cues' });
    return count;
  }

  removeFace(faceId) {
    if (!faceId) return false;
    this.activePresentFaces = this.activePresentFaces.filter((p) => p.id !== faceId);
    this.recentSeenFaces.delete(faceId);
    this.ensureWorker().postMessage({ type: 'remove_face', faceId });
    return true;
  }

  renameFace(faceId, nextLabel) {
    const clean = String(nextLabel || '').trim().slice(0, 48);
    if (!faceId || !clean) return false;
    this.activePresentFaces = this.activePresentFaces.map((p) =>
      p.id === faceId ? { ...p, label: clean } : p
    );
    if (this.recentSeenFaces.has(faceId)) {
      const prev = this.recentSeenFaces.get(faceId);
      this.recentSeenFaces.set(faceId, { ...prev, label: clean });
    }
    this.ensureWorker().postMessage({ type: 'rename_face', faceId, label: clean });
    return true;
  }

  removeFaceByName(nameQuery) {
    const q = String(nameQuery || '').trim().toLowerCase();
    if (!q) return null;
    const match =
      this.trainedFaces.find((f) => f.label.toLowerCase() === q) ||
      this.trainedFaces.find((f) => f.label.toLowerCase().includes(q));
    if (!match) return null;
    this.removeFace(match.id);
    return { kind: 'face', id: match.id, label: match.label };
  }

  clearAllFaces() {
    const count = this.trainedFaces.length;
    this.activePresentFaces = [];
    this.recentSeenFaces.clear();
    this.ensureWorker().postMessage({ type: 'clear_faces' });
    return count;
  }

  /**
   * Clears ALL trained FaceID weights and custom Sound/Video cue weights locally and in Firestore.
   */
  clearAllWeights() {
    const clearedFaces = this.trainedFaces.length;
    const clearedCues = this.trainedClasses.length;
    this.clearAllFaces();
    this.clearAllCues();
    return { clearedFaces, clearedCues, totalCleared: clearedFaces + clearedCues };
  }

  /**
   * Removes the most recently trained face or custom cue (powers 1-tap XR HUD "Remove Last").
   */
  removeLastTrainedModel() {
    if (this._lastTrainedKind === 'cue' && this.trainedClasses.length > 0) {
      const lastCue = this.trainedClasses[this.trainedClasses.length - 1];
      this.removeCue(lastCue.id);
      return { kind: 'cue', label: lastCue.label };
    }
    if (this.trainedFaces.length > 0) {
      const lastFace = this.trainedFaces[this.trainedFaces.length - 1];
      this.removeFace(lastFace.id);
      return { kind: 'face', label: lastFace.label };
    }
    if (this.trainedClasses.length > 0) {
      const lastCue = this.trainedClasses[this.trainedClasses.length - 1];
      this.removeCue(lastCue.id);
      return { kind: 'cue', label: lastCue.label };
    }
    return null;
  }

  /**
   * Returns a structured snapshot of all locally enrolled faces & custom cues,
   * who is currently in view of the Front-Facing Camera right now, and who was recently seen.
   */
  getPresenceSummary(now = Date.now()) {
    const enrolledFaces = this.trainedFaces.map((f) => ({
      id: f.id,
      name: f.label,
      sampleCount: f.sampleCount || 0,
    }));
    const enrolledCues = this.trainedClasses.map((c) => ({
      id: c.id,
      name: c.label,
      modality: c.modality === 'video' ? 'front_camera_video' : 'microphone_audio',
      tier: c.tier || 2,
    }));

    const scanAgeMs = this.lastFaceScanMeta.updatedAt
      ? Math.max(0, now - this.lastFaceScanMeta.updatedAt)
      : Infinity;

    let currentlyPresentFaces = [];
    if (scanAgeMs <= 4500 && this.activePresentFaces.length > 0) {
      currentlyPresentFaces = this.activePresentFaces.map((p) => ({
        name: p.label,
        confidencePercent: Math.round((p.confidence || 0) * 100),
        direction: p.direction || 'front',
        positionDescription: p.positionDescription || "ahead (12 o'clock)",
      }));
    } else if (
      scanAgeMs <= 2500 &&
      this.lastFaceScanMeta.totalFacesDetected > 0 &&
      this.recentSeenFaces.size > 0
    ) {
      // Hold recognition across a brief 1-frame head-turn blur while a face is still in frame
      for (const rec of this.recentSeenFaces.values()) {
        if (now - rec.lastSeenAt <= 2500) {
          currentlyPresentFaces.push({
            name: rec.label,
            confidencePercent: Math.round((rec.confidence || 0) * 100),
            direction: rec.direction || 'front',
            positionDescription: rec.positionDescription || "ahead (12 o'clock)",
          });
        }
      }
    }

    const presentNameSet = new Set(
      currentlyPresentFaces.map((p) => p.name.toLowerCase())
    );
    const recentlySeenFaces = [];
    for (const [id, rec] of this.recentSeenFaces.entries()) {
      const ageMs = now - rec.lastSeenAt;
      if (ageMs > 90000) {
        this.recentSeenFaces.delete(id);
        continue;
      }
      if (!presentNameSet.has(rec.label.toLowerCase())) {
        recentlySeenFaces.push({
          name: rec.label,
          confidencePercent: Math.round((rec.confidence || 0) * 100),
          lastDirection: rec.direction || 'front',
          lastPositionDescription: rec.positionDescription || "ahead (12 o'clock)",
          seenSecondsAgo: Math.max(1, Math.round(ageMs / 1000)),
        });
      }
    }
    recentlySeenFaces.sort((a, b) => a.seenSecondsAgo - b.seenSecondsAgo);

    return {
      faceRecognitionEnabled: Boolean(this.prefs.enableFaceRecognition),
      enrolledFaceCount: enrolledFaces.length,
      enrolledFaces,
      enrolledCustomCueCount: enrolledCues.length,
      enrolledCues,
      currentlyPresentFaces,
      recentlySeenFaces,
      totalFacesDetectedInView:
        scanAgeMs <= 4500 ? this.lastFaceScanMeta.totalFacesDetected : 0,
      unrecognizedFacesInView:
        scanAgeMs <= 4500 ? this.lastFaceScanMeta.unrecognizedFaceCount : 0,
      lastScanAgeMs: Number.isFinite(scanAgeMs) ? scanAgeMs : null,
      inferMs: this.lastFaceScanMeta.inferMs || null,
    };
  }

  /**
   * Executes an immediate on-demand Front-Camera FaceID scan right now (sub-60ms when warm)
   * so Guardian queries ("Who is in front of me?", "Do you see Alex?") always use fresh ground truth.
   */
  async queryFacePresenceNow(getFrontDrawableFn = null, timeoutMs = 1500) {
    const getter = getFrontDrawableFn || this.faceFrontSourceGetter;
    let src = typeof getter === 'function' ? getter() : null;

    if (!isDrawableReady(src) && typeof getter === 'function') {
      const waitStart = Date.now();
      while (!isDrawableReady(src) && Date.now() - waitStart < 240) {
        await new Promise((r) => setTimeout(r, 60));
        src = getter();
      }
    }

    if (!isDrawableReady(src) || typeof createImageBitmap !== 'function') {
      return {
        ...this.getPresenceSummary(),
        cameraAvailable: Boolean(isDrawableReady(src)),
        freshScan: false,
      };
    }

    let bitmap = null;
    try {
      bitmap = await createImageBitmap(src, {
        resizeWidth: 480,
        resizeHeight: 270,
        resizeQuality: 'medium',
      });
    } catch {
      return {
        ...this.getPresenceSummary(),
        cameraAvailable: false,
        freshScan: false,
      };
    }

    const worker = this.ensureWorker();
    const requestId = `fq_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this._pendingFaceQueries.delete(requestId);
        resolve({
          ...this.getPresenceSummary(),
          cameraAvailable: true,
          freshScan: false,
        });
      }, timeoutMs);

      this._pendingFaceQueries.set(requestId, {
        timer,
        resolve: (summary) =>
          resolve({
            ...summary,
            cameraAvailable: true,
            freshScan: true,
          }),
      });

      worker.postMessage(
        {
          type: 'query_face_frame',
          bitmap,
          requestId,
          timestampMs: Date.now(),
        },
        [bitmap]
      );
    });
  }

  async _startTempFrontCamCapture() {
    this._stopTempCamCapture();
    let stream = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 640 },
          height: { ideal: 360 },
        },
        audio: false,
      });
    } catch {
      stream = await navigator.mediaDevices.getUserMedia({
        video: true,
        audio: false,
      });
    }

    const vid = document.createElement('video');
    vid.muted = true;
    vid.playsInline = true;
    vid.autoplay = true;
    vid.style.cssText =
      'position:fixed;top:0;left:0;width:64px;height:36px;opacity:0.001;pointer-events:none;z-index:-10;';
    document.body.appendChild(vid);
    vid.srcObject = stream;
    await vid.play().catch(() => {});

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
        } else if (msg.pipeline === 'video') {
          this.videoModelStatus = { state: msg.state, detail: msg.detail };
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
        const validIds = new Set(this.trainedFaces.map((f) => f.id));
        this.activePresentFaces = this.activePresentFaces.filter((p) => validIds.has(p.id));
        for (const id of [...this.recentSeenFaces.keys()]) {
          if (!validIds.has(id)) this.recentSeenFaces.delete(id);
        }
        this._emitStatus();
        break;
      }

      case 'face_weights_updated': {
        this.trainedFaces = Array.isArray(msg.modelPayload?.classes)
          ? msg.modelPayload.classes
          : [];
        const validIds = new Set(this.trainedFaces.map((f) => f.id));
        this.activePresentFaces = this.activePresentFaces.filter((p) => validIds.has(p.id));
        for (const id of [...this.recentSeenFaces.keys()]) {
          if (!validIds.has(id)) this.recentSeenFaces.delete(id);
        }
        this.onFaceWeightsChanged(msg.modelPayload);
        this._emitStatus();
        break;
      }

      case 'face_presence': {
        const ts = msg.timestampMs || Date.now();
        const prevSig = this.activePresentFaces
          .map((p) => p.id)
          .sort()
          .join(',');
        const nextPresent = Array.isArray(msg.presentFaces) ? msg.presentFaces : [];
        this.activePresentFaces = nextPresent;
        this.lastFaceScanMeta = {
          totalFacesDetected: Number(msg.totalFacesDetected || 0),
          unrecognizedFaceCount: Number(msg.unrecognizedFaceCount || 0),
          inferMs: Number(msg.inferMs || 0),
          updatedAt: ts,
        };
        for (const person of nextPresent) {
          if (person?.id) {
            this.recentSeenFaces.set(person.id, {
              ...person,
              lastSeenAt: ts,
            });
          }
        }
        const nextSig = nextPresent
          .map((p) => p.id)
          .sort()
          .join(',');

        if (msg.requestId && this._pendingFaceQueries.has(msg.requestId)) {
          const pending = this._pendingFaceQueries.get(msg.requestId);
          this._pendingFaceQueries.delete(msg.requestId);
          clearTimeout(pending.timer);
          pending.resolve(this.getPresenceSummary(ts));
        }

        if (prevSig !== nextSig && !this._isPaused) {
          this.onFacePresenceChanged(this.getPresenceSummary(ts));
        }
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
      video: this.videoModelStatus,
      face: this.faceModelStatus,
      trainedClasses: this.trainedClasses,
      trainedFaces: this.trainedFaces,
    });
  }

  dispose() {
    this.stopFrontVideoLoop();
    this.stopFaceLoop();
    this._stopTempMicCapture();
    this._stopTempCamCapture();
    for (const pending of this._pendingFaceQueries.values()) {
      clearTimeout(pending.timer);
    }
    this._pendingFaceQueries.clear();
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
  }
}
