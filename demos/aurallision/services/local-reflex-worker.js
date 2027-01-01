/**
 * local-reflex-worker.js
 * Classic Web Worker (retaining `importScripts` compatibility required by MediaPipe WASM loaders)
 * implementing Aurallision's sub-50ms local WebAI Tier-0 Reflex Engine:
 *
 * 1. Small Audio Reflex Model (`yamnet.tflite`, ~3.9 MB, cached via Cache API):
 *    - Sub-50ms zero-shot classification of critical hazards (smoke/fire alarms, sirens,
 *      car/truck horns, shattering glass, screams, doorbells, knocking, barking, appliance timers)
 *    - Local acoustic speech/VAD activity detection
 *    - Extracts 544-dim L2-normalized acoustic + envelope embeddings for custom training
 *
 * 2. Small Front-Camera Vision Model (`efficientdet_lite0` int8, ~4.4 MB, cached via Cache API):
 *    - Extracts 544-dim spatial + object descriptor embeddings strictly from Front-Facing Camera
 *      frames (`ImageBitmap` transferred zero-copy from main thread) for custom visual cue training
 *      and sub-50ms front-camera cue recognition.
 *
 * 3. Custom Trainable Dense Classifier Head (`[K, 544]`, `f16` / `f32`) with WebGPU Compute Shader
 *    & CPU Fallback (following Modern Web Guidance `custom-ml-model-inference`):
 *    - Few-shot trains in <15ms directly inside the worker from 3.5s user recordings
 *    - Serializes compact `f16` weights (~1.1 KB per custom class) to base64 for Cloud Firestore
 *      (`users/{uid}/models/reflex_weights`)
 */

const CACHE_NAME = 'aurallision-webai-v1';

const MEDIAPIPE_AUDIO_ESM =
  'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-audio@0.10.21/audio_bundle.mjs';
const MEDIAPIPE_AUDIO_WASM =
  'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-audio@0.10.21/wasm';
const YAMNET_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/audio_classifier/yamnet/float32/1/yamnet.tflite';

const MEDIAPIPE_VISION_ESM =
  'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21/vision_bundle.mjs';
const MEDIAPIPE_VISION_WASM =
  'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21/wasm';
const EFFICIENTDET_LITE0_INT8_URL =
  'https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/int8/1/efficientdet_lite0.tflite';
const BLAZEFACE_SHORT_RANGE_F16_URL =
  'https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite';
const FACE_LANDMARKER_F16_URL =
  'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';
const MOBILENET_V3_SMALL_EMBEDDER_URL =
  'https://storage.googleapis.com/mediapipe-models/image_embedder/mobilenet_v3_small/float32/1/mobilenet_v3_small.tflite';

// Padded to multiples of 4 & even so f16 buffers are always 4-byte aligned on WebGPU
const FEATURE_DIM = 544;
const FACE_FEATURE_DIM = 1280; // 1024-dim eye-aligned appearance + 256-dim 3D rigid FaceMesh geometry

// 64 rigid anatomical FaceMesh landmark indices (excluding dynamic mouth-open / eyelid blink points)
const RIGID_FACE_LANDMARK_INDICES = [
  10, 151, 9, 8, 168, 6, 197, 195, 5, 4, 1, 2, 164, 152,
  33, 133, 159, 145, 263, 362, 386, 374,
  70, 63, 105, 66, 107, 300, 293, 334, 296, 336,
  48, 115, 220, 45, 275, 440, 344, 278,
  127, 234, 93, 132, 58, 172, 136, 150, 149, 176, 148,
  356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377,
  50, 280,
];

// Built-in zero-shot YAMNet hazard rules
const BUILTIN_AUDIO_RULES = [
  {
    id: 'fire_alarm',
    tier: 3,
    category: 'alarm',
    direction: 'around',
    headline: 'FIRE / SMOKE ALARM',
    detail: 'Local WebAI detected an active smoke or fire alarm.',
    threshold: 0.34,
    cooldownMs: 7500,
    matches: ['Smoke detector, smoke alarm', 'Fire alarm'],
  },
  {
    id: 'siren',
    tier: 3,
    category: 'alarm',
    direction: 'around',
    headline: 'EMERGENCY SIREN NEARBY',
    detail: 'Local WebAI detected an approaching emergency siren.',
    threshold: 0.36,
    cooldownMs: 7500,
    matches: [
      'Siren',
      'Civil defense siren',
      'Police car (siren)',
      'Ambulance (siren)',
      'Fire engine, fire truck (siren)',
    ],
  },
  {
    id: 'horn',
    tier: 3,
    category: 'vehicle',
    direction: 'around',
    headline: 'VEHICLE HORN — HEADS UP',
    detail: 'Local WebAI detected a loud vehicle or train horn.',
    threshold: 0.38,
    cooldownMs: 6500,
    matches: [
      'Vehicle horn, car horn, honking',
      'Air horn, truck horn',
      'Train horn',
      'Bicycle bell',
    ],
  },
  {
    id: 'glass_shatter',
    tier: 3,
    category: 'hazard',
    direction: 'around',
    headline: 'GLASS SHATTERING DETECTED',
    detail: 'Local WebAI detected breaking glass nearby.',
    threshold: 0.44,
    cooldownMs: 8000,
    matches: ['Shatter'],
  },
  {
    id: 'doorbell',
    tier: 2,
    category: 'sound_cue',
    direction: 'around',
    headline: 'DOORBELL RINGING',
    detail: 'Local WebAI heard a doorbell chime.',
    threshold: 0.36,
    cooldownMs: 8500,
    matches: ['Doorbell', 'Ding-dong'],
  },
  {
    id: 'knock',
    tier: 2,
    category: 'sound_cue',
    direction: 'around',
    headline: 'DOOR KNOCK DETECTED',
    detail: 'Local WebAI heard knocking nearby.',
    threshold: 0.40,
    cooldownMs: 8000,
    matches: ['Knock'],
  },
  {
    id: 'dog_bark',
    tier: 2,
    category: 'sound_cue',
    direction: 'around',
    headline: 'DOG BARKING NEARBY',
    detail: 'Local WebAI detected barking or growling.',
    threshold: 0.44,
    cooldownMs: 9000,
    matches: ['Bark', 'Growling'],
  },
  {
    id: 'crying',
    tier: 2,
    category: 'sound_cue',
    direction: 'around',
    headline: 'CRYING DETECTED NEARBY',
    detail: 'Local WebAI detected crying.',
    threshold: 0.44,
    cooldownMs: 10000,
    matches: ['Baby cry, infant cry', 'Crying, sobbing'],
  },
  {
    id: 'appliance_beep',
    tier: 2,
    category: 'domestic',
    direction: 'around',
    headline: 'TIMER / APPLIANCE BEEP',
    detail: 'Local WebAI detected an appliance timer or buzzer.',
    threshold: 0.48,
    cooldownMs: 10000,
    matches: ['Microwave oven', 'Alarm clock', 'Buzzer'],
  },
];

const FRONT_CLASS_SLOT = {
  person: 0,
  bicycle: 1,
  car: 2,
  motorcycle: 3,
  bus: 4,
  truck: 5,
  dog: 6,
  chair: 7,
  door: 8,
};

let audioClassifierPromise = null;
let objectDetectorPromise = null;
let visionFilesetPromise = null;
let facePipelinePromise = null;
let workerQueue = Promise.resolve();

// Rolling 16 kHz mono float32 ring buffer (15,600 samples = 0.975s YAMNet window)
const YAMNET_WINDOW_SAMPLES = 15600;
const HOP_SAMPLES = 5600; // ~350ms hop between local audio inferences
const audioRing = new Float32Array(YAMNET_WINDOW_SAMPLES);
let audioSamplesFilled = 0;
let samplesSinceLastInfer = 0;

// Alert streak confirmation & cooldown maps
const audioRuleHits = new Map();
const alertCooldowns = new Map();

// Front-camera visual patch canvas state
let offscreenFrontCanvas = null;
let offscreenFrontCtx = null;

// Custom trained model state + WebGPU pipeline
let customModel = {
  classes: [], // [{ id, label, modality: 'audio'|'video', tier, direction, sampleCount, threshold }]
  weightsF32: new Float32Array(0), // [K * FEATURE_DIM]
  biasF32: new Float32Array(0), // [K]
  precision: 'f16',
};
let customCueStreaks = new Map();

// Active recording collector for few-shot training
let activeTrainingSession = null;

// Custom trained Face Recognition model state (`users/{uid}/models/face_weights`)
let faceModel = {
  classes: [], // [{ id, label, tier, sampleCount, threshold, prototypeF32 }]
  weightsF32: new Float32Array(0), // [K * FACE_FEATURE_DIM]
  biasF32: new Float32Array(0), // [K]
  precision: 'f16',
};
let faceMatchStreaks = new Map();
let activeFaceTrainingSession = null;
let offscreenFaceCanvas = null;
let offscreenFaceCtx = null;
let offscreenMaskCanvas = null;
let offscreenMaskCtx = null;

// WebGPU custom dense-head resources
let gpuStatePromise = null;
let activeGpu = null;

// ---------- IEEE-754 Half-Precision (`f16`) Helpers & Fallbacks ----------

function float32ToHalfBits(float32Values) {
  const paddedLen = float32Values.length + (float32Values.length % 2);
  if (typeof Float16Array === 'function') {
    const f16 = new Float16Array(paddedLen);
    f16.set(float32Values);
    return new Uint16Array(f16.buffer);
  }
  const bits = new Uint16Array(paddedLen);
  const f32 = new Float32Array(float32Values);
  const u32 = new Uint32Array(f32.buffer);
  for (let i = 0; i < u32.length; i++) {
    const x = u32[i];
    const sign = (x >>> 16) & 0x8000;
    const exp = ((x >>> 23) & 0xff) - 112;
    if (exp <= 0) bits[i] = sign;
    else if (exp >= 31) bits[i] = sign | 0x7c00;
    else bits[i] = sign | (exp << 10) | ((x >>> 13) & 0x3ff);
  }
  return bits;
}

function halfBitsToFloat32(uint16Bits, exactLength) {
  if (typeof Float16Array === 'function') {
    const alignedBuf = uint16Bits.buffer.slice(
      uint16Bits.byteOffset,
      uint16Bits.byteOffset + uint16Bits.byteLength
    );
    const f16 = new Float16Array(alignedBuf);
    const out = new Float32Array(exactLength);
    out.set(f16.subarray(0, exactLength));
    return out;
  }
  const out = new Float32Array(exactLength);
  for (let i = 0; i < exactLength && i < uint16Bits.length; i++) {
    const h = uint16Bits[i];
    const sign = (h & 0x8000) ? -1 : 1;
    const exp = (h >>> 10) & 0x1f;
    const frac = h & 0x03ff;
    if (exp === 0) {
      out[i] = frac === 0 ? 0 : sign * Math.pow(2, -14) * (frac / 1024);
    } else if (exp === 31) {
      out[i] = frac === 0 ? sign * Infinity : 0;
    } else {
      out[i] = sign * Math.pow(2, exp - 15) * (1 + frac / 1024);
    }
  }
  return out;
}

function bytesToBase64(uint8) {
  const chunk = 0x8000;
  let binary = '';
  for (let i = 0; i < uint8.length; i += chunk) {
    binary += String.fromCharCode(...uint8.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(b64) {
  if (!b64) return new Uint8Array(0);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

// ---------- Cache API Model Weight Loader ----------

async function fetchCachedModelBytes(url) {
  if (typeof caches !== 'undefined') {
    try {
      const cache = await caches.open(CACHE_NAME);
      let resp = await cache.match(url);
      if (resp && resp.ok) {
        return { bytes: new Uint8Array(await resp.arrayBuffer()), fromCache: true };
      }
      resp = await fetch(url, { mode: 'cors' });
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status} fetching ${url}`);
      }
      await cache.put(url, resp.clone()).catch(() => {});
      return { bytes: new Uint8Array(await resp.arrayBuffer()), fromCache: false };
    } catch {
      // Fall back to direct network fetch below
    }
  }
  const resp = await fetch(url, { mode: 'cors' });
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status} fetching ${url}`);
  }
  return { bytes: new Uint8Array(await resp.arrayBuffer()), fromCache: false };
}

// ---------- MediaPipe Small Models Initialization ----------

async function ensureAudioClassifier() {
  if (!audioClassifierPromise) {
    audioClassifierPromise = (async () => {
      self.postMessage({
        type: 'model_status',
        pipeline: 'audio',
        state: 'loading',
        detail: 'Loading YAMNet (3.9 MB)...',
      });
      const [{ AudioClassifier, FilesetResolver }, modelData] = await Promise.all([
        import(MEDIAPIPE_AUDIO_ESM),
        fetchCachedModelBytes(YAMNET_MODEL_URL),
      ]);
      const wasmFileset = await FilesetResolver.forAudioTasks(MEDIAPIPE_AUDIO_WASM);
      const classifier = await AudioClassifier.createFromOptions(wasmFileset, {
        baseOptions: {
          modelAssetBuffer: modelData.bytes,
        },
        maxResults: 64,
        scoreThreshold: 0.002,
      });
      self.postMessage({
        type: 'model_status',
        pipeline: 'audio',
        state: 'ready',
        fromCache: modelData.fromCache,
        detail: `YAMNet Ready (${modelData.fromCache ? 'Cached' : '3.9 MB'})`,
      });
      return classifier;
    })().catch((err) => {
      audioClassifierPromise = null;
      self.postMessage({
        type: 'model_status',
        pipeline: 'audio',
        state: 'error',
        detail: err?.message || 'YAMNet load failed',
      });
      throw err;
    });
  }
  return audioClassifierPromise;
}

async function ensureVisionFileset() {
  if (!visionFilesetPromise) {
    visionFilesetPromise = (async () => {
      const visionPkg = await import(MEDIAPIPE_VISION_ESM);
      const wasmFileset = await visionPkg.FilesetResolver.forVisionTasks(
        MEDIAPIPE_VISION_WASM
      );
      return { visionPkg, wasmFileset };
    })().catch((err) => {
      visionFilesetPromise = null;
      throw err;
    });
  }
  return visionFilesetPromise;
}

async function ensureObjectDetector() {
  if (!objectDetectorPromise) {
    objectDetectorPromise = (async () => {
      self.postMessage({
        type: 'model_status',
        pipeline: 'video',
        state: 'loading',
        detail: 'Loading EfficientDet-Lite0 (4.4 MB)...',
      });
      const [{ visionPkg, wasmFileset }, modelData] = await Promise.all([
        ensureVisionFileset(),
        fetchCachedModelBytes(EFFICIENTDET_LITE0_INT8_URL),
      ]);
      const { ObjectDetector } = visionPkg;

      let detector = null;
      let delegateUsed = 'CPU';
      if (typeof OffscreenCanvas !== 'undefined') {
        try {
          detector = await ObjectDetector.createFromOptions(wasmFileset, {
            baseOptions: {
              modelAssetBuffer: modelData.bytes,
              delegate: 'GPU',
            },
            runningMode: 'IMAGE',
            maxResults: 8,
            scoreThreshold: 0.34,
          });
          delegateUsed = 'GPU';
        } catch {
          detector = null;
        }
      }
      if (!detector) {
        detector = await ObjectDetector.createFromOptions(wasmFileset, {
          baseOptions: {
            modelAssetBuffer: modelData.bytes,
            delegate: 'CPU',
          },
          runningMode: 'IMAGE',
          maxResults: 8,
          scoreThreshold: 0.34,
        });
        delegateUsed = 'WASM';
      }

      self.postMessage({
        type: 'model_status',
        pipeline: 'video',
        state: 'ready',
        fromCache: modelData.fromCache,
        delegate: delegateUsed,
        detail: `FrontVision Ready (${delegateUsed}, ${modelData.fromCache ? 'Cached' : '4.4 MB'})`,
      });
      return detector;
    })().catch((err) => {
      objectDetectorPromise = null;
      self.postMessage({
        type: 'model_status',
        pipeline: 'video',
        state: 'error',
        detail: err?.message || 'EfficientDet load failed',
      });
      throw err;
    });
  }
  return objectDetectorPromise;
}

async function ensureFacePipeline() {
  if (!facePipelinePromise) {
    facePipelinePromise = (async () => {
      self.postMessage({
        type: 'model_status',
        pipeline: 'face',
        state: 'loading',
        detail: 'Loading BlazeFace + FaceMesh + Embedder...',
      });
      const [
        { visionPkg, wasmFileset },
        blazeData,
        landmarkData,
        embedderData,
      ] = await Promise.all([
        ensureVisionFileset(),
        fetchCachedModelBytes(BLAZEFACE_SHORT_RANGE_F16_URL),
        fetchCachedModelBytes(FACE_LANDMARKER_F16_URL),
        fetchCachedModelBytes(MOBILENET_V3_SMALL_EMBEDDER_URL),
      ]);

      const { FaceDetector, FaceLandmarker, ImageEmbedder } = visionPkg;
      const createWithFallback = async (Cls, opts) => {
        if (typeof OffscreenCanvas !== 'undefined') {
          try {
            return await Cls.createFromOptions(wasmFileset, {
              ...opts,
              baseOptions: { ...opts.baseOptions, delegate: 'GPU' },
            });
          } catch {
            // Fallback to CPU/WASM delegate
          }
        }
        return Cls.createFromOptions(wasmFileset, {
          ...opts,
          baseOptions: { ...opts.baseOptions, delegate: 'CPU' },
        });
      };

      const [detector, landmarker, embedder] = await Promise.all([
        createWithFallback(FaceDetector, {
          baseOptions: { modelAssetBuffer: blazeData.bytes },
          runningMode: 'IMAGE',
          minDetectionConfidence: 0.52,
        }),
        createWithFallback(FaceLandmarker, {
          baseOptions: { modelAssetBuffer: landmarkData.bytes },
          runningMode: 'IMAGE',
          numFaces: 1,
          outputFaceBlendshapes: false,
          outputFacialTransformationMatrixes: false,
        }),
        createWithFallback(ImageEmbedder, {
          baseOptions: { modelAssetBuffer: embedderData.bytes },
          runningMode: 'IMAGE',
          l2Normalize: true,
          quantize: false,
        }),
      ]);

      const allCached = Boolean(
        blazeData.fromCache && landmarkData.fromCache && embedderData.fromCache
      );
      self.postMessage({
        type: 'model_status',
        pipeline: 'face',
        state: 'ready',
        fromCache: allCached,
        detail: `FaceID Ready (${allCached ? 'Cached' : '8.0 MB'})`,
      });
      return { detector, landmarker, embedder };
    })().catch((err) => {
      facePipelinePromise = null;
      self.postMessage({
        type: 'model_status',
        pipeline: 'face',
        state: 'error',
        detail: err?.message || 'Face recognition model load failed',
      });
      throw err;
    });
  }
  return facePipelinePromise;
}

// ---------- WebGPU Custom Dense Head (Modern Web Guidance `custom-ml-model-inference`) ----------

async function ensureCustomWebGpu() {
  if (activeGpu) return activeGpu;
  if (gpuStatePromise) return gpuStatePromise;

  gpuStatePromise = (async () => {
    if (typeof navigator === 'undefined' || !('gpu' in navigator)) return null;
    try {
      const adapter = await navigator.gpu.requestAdapter();
      if (!adapter) return null;
      const supportsF16 =
        adapter.features.has('shader-f16') && typeof Float16Array === 'function';
      const device = await adapter.requestDevice({
        requiredFeatures: supportsF16 ? ['shader-f16'] : [],
      });

      const header = supportsF16
        ? 'enable f16;\nalias wtype = f16;'
        : 'alias wtype = f32;';
      const shaderModule = device.createShaderModule({
        code: `
          ${header}
          struct Dims { inputSize: u32, outputSize: u32, _pad0: u32, _pad1: u32 };
          @group(0) @binding(0) var<uniform> dims: Dims;
          @group(0) @binding(1) var<storage, read> weights: array<wtype>;
          @group(0) @binding(2) var<storage, read> inputVec: array<wtype>;
          @group(0) @binding(3) var<storage, read> biasVec: array<wtype>;
          @group(0) @binding(4) var<storage, read_write> outputVec: array<f32>;

          @compute @workgroup_size(64)
          fn main(@builtin(global_invocation_id) id: vec3u) {
            let row = id.x;
            if (row >= dims.outputSize) { return; }
            var sum = f32(biasVec[row]);
            let rowOffset = row * dims.inputSize;
            for (var col = 0u; col < dims.inputSize; col++) {
              sum += f32(weights[rowOffset + col]) * f32(inputVec[col]);
            }
            outputVec[row] = 1.0 / (1.0 + exp(-clamp(sum, -20.0, 20.0)));
          }
        `,
      });

      const pipeline = await device.createComputePipelineAsync({
        layout: 'auto',
        compute: { module: shaderModule, entryPoint: 'main' },
      });

      const gpuObj = {
        device,
        pipeline,
        supportsF16,
        heads: {
          reflex: { weightsBuffer: null, biasBuffer: null, dimsBuffer: null, uploadedClassCount: 0, inputDim: 0 },
          face: { weightsBuffer: null, biasBuffer: null, dimsBuffer: null, uploadedClassCount: 0, inputDim: 0 },
        },
      };

      const disableGpu = () => {
        if (activeGpu === gpuObj) {
          try {
            device.destroy();
          } catch {}
          activeGpu = null;
          gpuStatePromise = null;
        }
      };

      device.addEventListener('uncapturederror', disableGpu);
      device.lost.then((info) => {
        if (info.reason !== 'destroyed') disableGpu();
      });

      activeGpu = gpuObj;
      return gpuObj;
    } catch {
      gpuStatePromise = null;
      return null;
    }
  })();

  return gpuStatePromise;
}

function toAlignedGpuUpload(f32Array, supportsF16) {
  if (!supportsF16) {
    const paddedLen = Math.max(4, f32Array.length + (f32Array.length % 4));
    if (paddedLen === f32Array.length) return f32Array;
    const out = new Float32Array(paddedLen);
    out.set(f32Array);
    return out;
  }
  const paddedLen = Math.max(4, f32Array.length + (f32Array.length % 2));
  const out = new Float16Array(paddedLen);
  out.set(f32Array);
  return out;
}

function invalidateUploadedGpuWeights(headKey = null) {
  if (!activeGpu?.heads) return;
  const keys = headKey ? [headKey] : Object.keys(activeGpu.heads);
  for (const k of keys) {
    const slot = activeGpu.heads[k];
    if (!slot) continue;
    try {
      slot.weightsBuffer?.destroy();
      slot.biasBuffer?.destroy();
      slot.dimsBuffer?.destroy();
    } catch {}
    slot.weightsBuffer = null;
    slot.biasBuffer = null;
    slot.dimsBuffer = null;
    slot.uploadedClassCount = 0;
    slot.inputDim = 0;
  }
}

function runDenseHeadCpu(modelState, inputVec, inputDim) {
  const K = modelState.classes.length;
  const out = new Float32Array(K);
  const W = modelState.weightsF32;
  const B = modelState.biasF32;
  for (let row = 0; row < K; row++) {
    let sum = B[row] || 0;
    const offset = row * inputDim;
    for (let col = 0; col < inputDim; col++) {
      sum += (W[offset + col] || 0) * inputVec[col];
    }
    const clamped = Math.max(-20, Math.min(20, sum));
    out[row] = 1 / (1 + Math.exp(-clamped));
  }
  return out;
}

async function runDenseHead(headKey, modelState, inputVec, inputDim) {
  const K = modelState.classes.length;
  if (K === 0) return new Float32Array(0);

  const gpu = await ensureCustomWebGpu();
  if (!gpu) {
    return runDenseHeadCpu(modelState, inputVec, inputDim);
  }

  try {
    const { device, pipeline, supportsF16 } = gpu;
    const slot = gpu.heads[headKey];
    if (!slot.weightsBuffer || slot.uploadedClassCount !== K || slot.inputDim !== inputDim) {
      invalidateUploadedGpuWeights(headKey);
      const wData = toAlignedGpuUpload(modelState.weightsF32, supportsF16);
      const bData = toAlignedGpuUpload(modelState.biasF32, supportsF16);

      device.pushErrorScope('out-of-memory');
      device.pushErrorScope('validation');

      const wBuf = device.createBuffer({
        size: wData.byteLength,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      const bBuf = device.createBuffer({
        size: bData.byteLength,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      const dBuf = device.createBuffer({
        size: 16,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });

      const valErr = await device.popErrorScope();
      const oomErr = await device.popErrorScope();
      if (valErr || oomErr) {
        throw new Error('WebGPU weight buffer allocation error');
      }

      device.queue.writeBuffer(wBuf, 0, wData);
      device.queue.writeBuffer(bBuf, 0, bData);
      device.queue.writeBuffer(dBuf, 0, new Uint32Array([inputDim, K, 0, 0]));

      slot.weightsBuffer = wBuf;
      slot.biasBuffer = bBuf;
      slot.dimsBuffer = dBuf;
      slot.uploadedClassCount = K;
      slot.inputDim = inputDim;
    }

    const inData = toAlignedGpuUpload(inputVec, supportsF16);
    const outByteLen = Math.max(16, K * 4);

    device.pushErrorScope('validation');
    const inBuf = device.createBuffer({
      size: inData.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    const outBuf = device.createBuffer({
      size: outByteLen,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
    });
    const readBuf = device.createBuffer({
      size: outByteLen,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(inBuf, 0, inData);

    const bindGroup = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: slot.dimsBuffer } },
        { binding: 1, resource: { buffer: slot.weightsBuffer } },
        { binding: 2, resource: { buffer: inBuf } },
        { binding: 3, resource: { buffer: slot.biasBuffer } },
        { binding: 4, resource: { buffer: outBuf } },
      ],
    });

    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bindGroup);
    pass.dispatchWorkgroups(Math.ceil(K / 64));
    pass.end();
    encoder.copyBufferToBuffer(outBuf, 0, readBuf, 0, K * 4);
    device.queue.submit([encoder.finish()]);

    const submitErr = await device.popErrorScope();
    if (submitErr) {
      inBuf.destroy();
      outBuf.destroy();
      readBuf.destroy();
      throw new Error('WebGPU compute validation error');
    }

    await readBuf.mapAsync(GPUMapMode.READ);
    const scores = new Float32Array(K);
    scores.set(new Float32Array(readBuf.getMappedRange(0, K * 4)));
    readBuf.unmap();
    inBuf.destroy();
    outBuf.destroy();
    readBuf.destroy();
    return scores;
  } catch {
    if (activeGpu) {
      try {
        activeGpu.device.destroy();
      } catch {}
      activeGpu = null;
      gpuStatePromise = null;
    }
    return runDenseHeadCpu(modelState, inputVec, inputDim);
  }
}

async function runCustomHead(inputVec) {
  return runDenseHead('reflex', customModel, inputVec, FEATURE_DIM);
}

async function runFaceHead(inputVec) {
  return runDenseHead('face', faceModel, inputVec, FACE_FEATURE_DIM);
}

// ---------- Feature Embedding Construction (544-dim L2-normalized) ----------

function l2NormalizeInPlace(vec) {
  let normSq = 0;
  for (let i = 0; i < vec.length; i++) {
    normSq += vec[i] * vec[i];
  }
  const norm = Math.sqrt(normSq);
  if (norm > 1e-6) {
    for (let i = 0; i < vec.length; i++) {
      vec[i] /= norm;
    }
  }
  return vec;
}

function buildAudioEmbedding(categories, samples) {
  const vec = new Float32Array(FEATURE_DIM);
  for (const cat of categories) {
    const idx = Number(cat.index);
    if (Number.isInteger(idx) && idx >= 0 && idx < 521) {
      vec[idx] = Number(cat.score || 0);
    }
  }

  // 16 temporal/envelope sub-band energy & zero-crossing descriptors (indices 521..536)
  const segLen = Math.floor(samples.length / 8);
  let zcr = 0;
  let peak = 0;
  let totalEnergy = 0;
  for (let s = 0; s < 8; s++) {
    let segEnergy = 0;
    const start = s * segLen;
    const end = start + segLen;
    for (let i = start; i < end; i++) {
      const v = samples[i];
      const absV = Math.abs(v);
      if (absV > peak) peak = absV;
      segEnergy += v * v;
      if (i > start && (v >= 0) !== (samples[i - 1] >= 0)) zcr++;
    }
    const rms = Math.sqrt(segEnergy / Math.max(1, segLen));
    vec[521 + s] = Math.min(1, rms * 4);
    totalEnergy += segEnergy;
  }
  const globalRms = Math.sqrt(totalEnergy / Math.max(1, samples.length));
  vec[529] = Math.min(1, globalRms * 4);
  vec[530] = Math.min(1, peak);
  vec[531] = globalRms > 1e-4 ? Math.min(1, peak / (globalRms * 8)) : 0;
  vec[532] = Math.min(1, zcr / Math.max(1, samples.length * 0.35));

  return l2NormalizeInPlace(vec);
}

function buildFrontVideoEmbedding(detections, bitmapW, bitmapH, patchPixels) {
  const vec = new Float32Array(FEATURE_DIM);
  // Encode object detections (slots 0..8 * 6 features = 54 dims)
  for (const det of detections) {
    const cat = det.categories?.[0];
    if (!cat) continue;
    const name = String(cat.categoryName || '').toLowerCase();
    const slot = FRONT_CLASS_SLOT[name] ?? 8;
    const bb = det.boundingBox;
    if (!bb) continue;
    const cx = (bb.originX + bb.width / 2) / Math.max(1, bitmapW);
    const cy = (bb.originY + bb.height / 2) / Math.max(1, bitmapH);
    const area = (bb.width * bb.height) / Math.max(1, bitmapW * bitmapH);
    const base = slot * 6;
    if (cat.score > vec[base]) {
      vec[base] = cat.score;
      vec[base + 1] = Math.min(1, Math.sqrt(Math.max(0, area)));
      vec[base + 2] = Math.max(0, Math.min(1, cx));
      vec[base + 3] = Math.max(0, Math.min(1, cy));
      vec[base + 4] = Math.min(1, bb.width / Math.max(1, bitmapW));
      vec[base + 5] = Math.min(1, bb.height / Math.max(1, bitmapH));
    }
  }

  // Encode 12x12 coarse RGB spatial grid (144 * 3 = 432 dims at offset 64..495)
  if (patchPixels && patchPixels.length >= 12 * 12 * 4) {
    let outIdx = 64;
    for (let i = 0; i < 144; i++) {
      const p = i * 4;
      vec[outIdx++] = patchPixels[p] / 255;
      vec[outIdx++] = patchPixels[p + 1] / 255;
      vec[outIdx++] = patchPixels[p + 2] / 255;
    }
  }

  return l2NormalizeInPlace(vec);
}

// ---------- Alert Cooldown Helper ----------

function canFireAlert(key, cooldownMs) {
  const now = Date.now();
  const prev = alertCooldowns.get(key) || 0;
  if (now - prev < cooldownMs) return false;
  alertCooldowns.set(key, now);
  return true;
}

// ---------- Audio Inference Step ----------

async function processAudioWindow(windowCopy, options) {
  // Skip near-dead digital silence to save battery/CPU
  let energy = 0;
  for (let i = 0; i < windowCopy.length; i += 4) {
    energy += windowCopy[i] * windowCopy[i];
  }
  const rms = Math.sqrt(energy / (windowCopy.length / 4));
  if (rms < 0.0025 && !activeTrainingSession) {
    return;
  }

  const startMs = performance.now();
  const classifier = await ensureAudioClassifier();
  const results = classifier.classify(windowCopy, 16000);
  const categories = results?.[0]?.classifications?.[0]?.categories || [];
  const inferMs = Math.max(1, Math.round(performance.now() - startMs));

  const embedding = buildAudioEmbedding(categories, windowCopy);

  // Collect training samples if user is recording an audio cue
  if (activeTrainingSession && activeTrainingSession.modality === 'audio') {
    activeTrainingSession.samples.push(embedding);
    self.postMessage({
      type: 'training_progress',
      id: activeTrainingSession.id,
      collected: activeTrainingSession.samples.length,
    });
  }

  // 1. Evaluate custom Firestore-synced audio cues via WebGPU / CPU head
  if (customModel.classes.some((c) => c.modality === 'audio')) {
    const scores = await runCustomHead(embedding);
    for (let k = 0; k < customModel.classes.length; k++) {
      const cls = customModel.classes[k];
      if (cls.modality !== 'audio') continue;
      const prob = scores[k];
      const thresh = Number(cls.threshold || 0.76);
      const streak = prob >= thresh ? (customCueStreaks.get(cls.id) || 0) + 1 : 0;
      customCueStreaks.set(cls.id, streak);
      if (streak >= 1 && canFireAlert(`custom:${cls.id}`, 6500)) {
        self.postMessage({
          type: 'reflex_alert',
          source: 'custom_audio',
          inferMs,
          alert: {
            tier: cls.tier || 2,
            category: cls.tier >= 3 ? 'alarm' : 'sound_cue',
            direction: cls.direction || 'around',
            headline: `${cls.label.toUpperCase()}`,
            detail: `Local WebAI matched your trained sound (${Math.round(prob * 100)}%, ${inferMs}ms).`,
          },
        });
      }
    }
  }

  if (!options?.enableBuiltinAudio) return;

  // 2. Evaluate built-in YAMNet zero-shot safety reflexes
  const scoreByName = new Map();
  for (const c of categories) {
    scoreByName.set(c.categoryName, Number(c.score || 0));
  }

  const speechScore = Math.max(
    scoreByName.get('Speech') || 0,
    scoreByName.get('Conversation') || 0,
    scoreByName.get('Shout') || 0
  );
  if (speechScore >= 0.45) {
    self.postMessage({ type: 'vad_activity', speechScore, inferMs });
  }

  for (const rule of BUILTIN_AUDIO_RULES) {
    let maxScore = 0;
    for (const label of rule.matches) {
      const s = scoreByName.get(label) || 0;
      if (s > maxScore) maxScore = s;
    }
    const prevHits = audioRuleHits.get(rule.id) || 0;
    if (maxScore >= rule.threshold) {
      const hits = prevHits + 1;
      audioRuleHits.set(rule.id, hits);
      // Immediate trigger for very high confidence (>= 0.62) or 2 consecutive hops
      const neededHits = maxScore >= 0.62 ? 1 : 2;
      if (hits >= neededHits && canFireAlert(`audio:${rule.id}`, rule.cooldownMs)) {
        audioRuleHits.set(rule.id, 0);
        self.postMessage({
          type: 'reflex_alert',
          source: 'yamnet_audio',
          inferMs,
          alert: {
            tier: rule.tier,
            category: rule.category,
            direction: rule.direction,
            headline: rule.headline,
            detail: `${rule.detail} (${inferMs}ms local reflex)`,
          },
        });
      }
    } else {
      audioRuleHits.set(rule.id, 0);
    }
  }
}

// ---------- Front-Camera Custom Video Cue Training & Inference Step ----------

async function processFrontVideoBitmap(bitmap) {
  const startMs = performance.now();
  try {
    const isTrainingVisual =
      activeTrainingSession && activeTrainingSession.modality === 'video';
    const hasCustomVisual =
      runtimeOpts.enableFrontVideo &&
      customModel.classes.some((c) => c.modality === 'video');
    if (!isTrainingVisual && !hasCustomVisual) return;

    const detector = await ensureObjectDetector();
    const bw = bitmap.width || 320;
    const bh = bitmap.height || 180;
    const result = detector.detect(bitmap);
    const detections = result?.detections || [];
    const inferMs = Math.max(1, Math.round(performance.now() - startMs));

    let patchPixels = null;
    if (typeof OffscreenCanvas !== 'undefined') {
      if (!offscreenFrontCanvas) {
        offscreenFrontCanvas = new OffscreenCanvas(12, 12);
        offscreenFrontCtx = offscreenFrontCanvas.getContext('2d', {
          willReadFrequently: true,
        });
      }
      offscreenFrontCtx.drawImage(bitmap, 0, 0, 12, 12);
      patchPixels = offscreenFrontCtx.getImageData(0, 0, 12, 12).data;
    }

    const visualEmbedding = buildFrontVideoEmbedding(detections, bw, bh, patchPixels);
    if (isTrainingVisual) {
      activeTrainingSession.samples.push(visualEmbedding);
      self.postMessage({
        type: 'training_progress',
        id: activeTrainingSession.id,
        collected: activeTrainingSession.samples.length,
      });
    }

    if (hasCustomVisual) {
      const scores = await runCustomHead(visualEmbedding);
      for (let k = 0; k < customModel.classes.length; k++) {
        const cls = customModel.classes[k];
        if (cls.modality !== 'video') continue;
        const prob = scores[k];
        const thresh = Number(cls.threshold || 0.78);
        const streak = prob >= thresh ? (customCueStreaks.get(cls.id) || 0) + 1 : 0;
        customCueStreaks.set(cls.id, streak);
        if (streak >= 2 && canFireAlert(`custom:${cls.id}`, 7000)) {
          self.postMessage({
            type: 'reflex_alert',
            source: 'custom_video',
            inferMs,
            alert: {
              tier: cls.tier || 2,
              category: 'hazard',
              direction: 'front',
              headline: `${cls.label.toUpperCase()} (AHEAD)`,
              detail: `Local WebAI matched your trained front-camera cue (${Math.round(prob * 100)}%, ${inferMs}ms).`,
            },
          });
        }
      }
    }
  } finally {
    try {
      bitmap.close?.();
    } catch {}
  }
}

// ---------- Few-Shot Custom Cue Training & Serialization ----------

function serializeCustomModelForFirestore() {
  const K = customModel.classes.length;
  const wBits = float32ToHalfBits(customModel.weightsF32);
  const bBits = float32ToHalfBits(customModel.biasF32);
  return {
    version: 1,
    featureDim: FEATURE_DIM,
    precision: 'f16',
    classCount: K,
    classes: customModel.classes,
    classesJson: JSON.stringify(customModel.classes),
    weightsBase64: bytesToBase64(new Uint8Array(wBits.buffer, wBits.byteOffset, wBits.byteLength)),
    biasBase64: bytesToBase64(new Uint8Array(bBits.buffer, bBits.byteOffset, bBits.byteLength)),
  };
}

function hydrateCustomModel(payload) {
  if (!payload || !payload.classCount) {
    customModel = {
      classes: [],
      weightsF32: new Float32Array(0),
      biasF32: new Float32Array(0),
      precision: 'f16',
    };
    invalidateUploadedGpuWeights();
    return false;
  }

  let rawClasses = Array.isArray(payload.classes) ? payload.classes : [];
  if (!rawClasses.length && typeof payload.classesJson === 'string') {
    try {
      rawClasses = JSON.parse(payload.classesJson);
    } catch {
      rawClasses = [];
    }
  }
  const rawK = Math.min(16, rawClasses.length);
  rawClasses = rawClasses.slice(0, rawK);

  const wBytes = base64ToBytes(payload.weightsBase64 || '');
  const bBytes = base64ToBytes(payload.biasBase64 || '');

  let rawW;
  let rawB;
  if (payload.precision === 'f32') {
    const wAligned = wBytes.buffer.slice(wBytes.byteOffset, wBytes.byteOffset + wBytes.byteLength);
    const bAligned = bBytes.buffer.slice(bBytes.byteOffset, bBytes.byteOffset + bBytes.byteLength);
    rawW = new Float32Array(rawK * FEATURE_DIM);
    rawB = new Float32Array(rawK);
    rawW.set(new Float32Array(wAligned).subarray(0, rawK * FEATURE_DIM));
    rawB.set(new Float32Array(bAligned).subarray(0, rawK));
  } else {
    const wU16 = new Uint16Array(
      wBytes.buffer.slice(wBytes.byteOffset, wBytes.byteOffset + wBytes.byteLength)
    );
    const bU16 = new Uint16Array(
      bBytes.buffer.slice(bBytes.byteOffset, bBytes.byteOffset + bBytes.byteLength)
    );
    rawW = halfBitsToFloat32(wU16, rawK * FEATURE_DIM);
    rawB = halfBitsToFloat32(bU16, rawK);
  }

  // Keep only supported 'audio' and front-camera 'video' cues (purges any legacy unsupported cue rows)
  const keptIndices = [];
  for (let i = 0; i < rawK; i++) {
    const mod = rawClasses[i]?.modality;
    if (mod === 'audio' || mod === 'video') {
      keptIndices.push(i);
    }
  }

  const K = keptIndices.length;
  const classes = keptIndices.map((idx) => rawClasses[idx]);
  const weightsF32 = new Float32Array(K * FEATURE_DIM);
  const biasF32 = new Float32Array(K);
  keptIndices.forEach((srcIdx, dstIdx) => {
    weightsF32.set(
      rawW.subarray(srcIdx * FEATURE_DIM, (srcIdx + 1) * FEATURE_DIM),
      dstIdx * FEATURE_DIM
    );
    biasF32[dstIdx] = rawB[srcIdx];
  });

  customModel = {
    classes,
    weightsF32,
    biasF32,
    precision: 'f16',
  };
  customCueStreaks.clear();
  invalidateUploadedGpuWeights();
  return K !== rawK;
}

function finalizeActiveTraining() {
  const session = activeTrainingSession;
  activeTrainingSession = null;
  if (!session) return;

  if (!session.samples.length) {
    self.postMessage({
      type: 'training_error',
      id: session.id,
      message:
        session.modality === 'video'
          ? 'No front-facing camera video frames were captured. Allow camera permission and keep the target in front view.'
          : 'No audio frames exceeded background silence. Make sure the sound is playing near your microphone.',
    });
    return;
  }

  // Compute mean L2-normalized prototype vector across recorded embeddings
  const centroid = new Float32Array(FEATURE_DIM);
  for (const s of session.samples) {
    for (let i = 0; i < FEATURE_DIM; i++) {
      centroid[i] += s[i];
    }
  }
  l2NormalizeInPlace(centroid);

  // Calibrate linear logit scale & bias so cosine similarity >= 0.72 maps to sigmoid >= 0.78:
  // logit = scale * (w · x) + bias, with scale = 12.0, bias = -7.35 -> sigmoid(12*0.72 - 7.35) = 0.784
  const scale = 12.0;
  const bias = -7.35;
  const scaledRow = new Float32Array(FEATURE_DIM);
  for (let i = 0; i < FEATURE_DIM; i++) {
    scaledRow[i] = centroid[i] * scale;
  }

  // Replace existing class with same label or append (max 16 custom classes)
  const existingIdx = customModel.classes.findIndex(
    (c) =>
      c.label.toLowerCase() === session.label.toLowerCase() &&
      c.modality === session.modality
  );

  const newMeta = {
    id:
      existingIdx >= 0
        ? customModel.classes[existingIdx].id
        : `cue_${Date.now().toString(36)}`,
    label: session.label.slice(0, 48),
    modality: session.modality === 'video' ? 'video' : 'audio',
    tier: session.tier || 2,
    direction: session.modality === 'video' ? 'front' : 'around',
    sampleCount: session.samples.length,
    threshold: 0.78,
  };

  if (existingIdx >= 0) {
    customModel.classes[existingIdx] = newMeta;
    customModel.weightsF32.set(scaledRow, existingIdx * FEATURE_DIM);
    customModel.biasF32[existingIdx] = bias;
  } else {
    if (customModel.classes.length >= 16) {
      // Drop oldest to stay strictly within 16-class Firestore rules cap
      customModel.classes.shift();
      customModel.weightsF32 = customModel.weightsF32.slice(FEATURE_DIM);
      customModel.biasF32 = customModel.biasF32.slice(1);
    }
    const prevK = customModel.classes.length;
    const nextW = new Float32Array((prevK + 1) * FEATURE_DIM);
    const nextB = new Float32Array(prevK + 1);
    nextW.set(customModel.weightsF32);
    nextW.set(scaledRow, prevK * FEATURE_DIM);
    nextB.set(customModel.biasF32);
    nextB[prevK] = bias;
    customModel.classes.push(newMeta);
    customModel.weightsF32 = nextW;
    customModel.biasF32 = nextB;
  }

  invalidateUploadedGpuWeights();
  const serialized = serializeCustomModelForFirestore();
  self.postMessage({
    type: 'training_complete',
    cue: newMeta,
    modelPayload: serialized,
  });
}

function removeCustomCueById(cueId) {
  const idx = customModel.classes.findIndex((c) => c.id === cueId);
  if (idx < 0) return;

  const prevK = customModel.classes.length;
  const nextClasses = customModel.classes.filter((_, i) => i !== idx);
  const nextW = new Float32Array(nextClasses.length * FEATURE_DIM);
  const nextB = new Float32Array(nextClasses.length);

  let dst = 0;
  for (let i = 0; i < prevK; i++) {
    if (i === idx) continue;
    nextW.set(
      customModel.weightsF32.subarray(i * FEATURE_DIM, (i + 1) * FEATURE_DIM),
      dst * FEATURE_DIM
    );
    nextB[dst] = customModel.biasF32[i];
    dst++;
  }

  customModel.classes = nextClasses;
  customModel.weightsF32 = nextW;
  customModel.biasF32 = nextB;
  invalidateUploadedGpuWeights();

  self.postMessage({
    type: 'weights_updated',
    modelPayload: serializeCustomModelForFirestore(),
  });
}

function renameCustomCueById(cueId, rawLabel) {
  const cleanLabel = String(rawLabel || '').trim().slice(0, 48);
  if (!cueId || !cleanLabel) return;
  const idx = customModel.classes.findIndex((c) => c.id === cueId);
  if (idx < 0) return;

  customModel.classes = customModel.classes.map((c, i) =>
    i === idx ? { ...c, label: cleanLabel } : c
  );
  self.postMessage({
    type: 'weights_updated',
    modelPayload: serializeCustomModelForFirestore(),
  });
}

// ---------- Local Video Face Recognition Pipeline & Few-Shot Trainer ----------

function extractAlignedFaceCrop(bitmap, detection) {
  if (typeof OffscreenCanvas === 'undefined') return null;
  const bw = bitmap.width || 320;
  const bh = bitmap.height || 180;
  const bb = detection.boundingBox;
  if (!bb || bb.width < 22 || bb.height < 22) return null;

  if (!offscreenFaceCanvas) {
    offscreenFaceCanvas = new OffscreenCanvas(160, 160);
    offscreenFaceCtx = offscreenFaceCanvas.getContext('2d', {
      willReadFrequently: true,
    });
    offscreenMaskCanvas = new OffscreenCanvas(160, 160);
    offscreenMaskCtx = offscreenMaskCanvas.getContext('2d');
  }

  const kps = Array.isArray(detection.keypoints) ? detection.keypoints : [];
  let lx;
  let ly;
  let rx;
  let ry;
  if (kps.length >= 2 && Number.isFinite(kps[0].x) && Number.isFinite(kps[1].x)) {
    const p0x = kps[0].x <= 1.5 ? kps[0].x * bw : kps[0].x;
    const p0y = kps[0].y <= 1.5 ? kps[0].y * bh : kps[0].y;
    const p1x = kps[1].x <= 1.5 ? kps[1].x * bw : kps[1].x;
    const p1y = kps[1].y <= 1.5 ? kps[1].y * bh : kps[1].y;
    if (p0x <= p1x) {
      lx = p0x;
      ly = p0y;
      rx = p1x;
      ry = p1y;
    } else {
      lx = p1x;
      ly = p1y;
      rx = p0x;
      ry = p0y;
    }
  } else {
    lx = bb.originX + bb.width * 0.32;
    ly = bb.originY + bb.height * 0.38;
    rx = bb.originX + bb.width * 0.68;
    ry = bb.originY + bb.height * 0.38;
  }

  const eyeDist = Math.max(12, Math.hypot(rx - lx, ry - ly));
  const angle = Math.atan2(ry - ly, rx - lx);
  const mx = (lx + rx) * 0.5;
  const my = (ly + ry) * 0.5;
  const targetEyeDist = 58.0; // Canonical 160x160 inter-ocular span
  const scale = targetEyeDist / eyeDist;

  // Warp aligned face onto temporary mask canvas
  const mctx = offscreenMaskCtx;
  mctx.setTransform(1, 0, 0, 1, 0, 0);
  mctx.clearRect(0, 0, 160, 160);
  mctx.save();
  mctx.translate(80, 62);
  mctx.rotate(-angle);
  mctx.scale(scale, scale);
  mctx.translate(-mx, -my);
  mctx.drawImage(bitmap, 0, 0);
  mctx.restore();

  // Composite inner facial oval onto neutral #808080 background so wall/room clutter never leaks
  const fctx = offscreenFaceCtx;
  fctx.setTransform(1, 0, 0, 1, 0, 0);
  fctx.fillStyle = '#808080';
  fctx.fillRect(0, 0, 160, 160);
  fctx.save();
  fctx.beginPath();
  fctx.ellipse(80, 82, 60, 72, 0, 0, Math.PI * 2);
  fctx.clip();
  fctx.drawImage(offscreenMaskCanvas, 0, 0);
  fctx.restore();

  const cx = (bb.originX + bb.width * 0.5) / Math.max(1, bw);
  return { canvas: offscreenFaceCanvas, cx };
}

function build3DFaceGeometryVector(landmarks, cropCtx) {
  const geom = new Float32Array(256);
  if (Array.isArray(landmarks) && landmarks.length >= 468) {
    const anchor = landmarks[168] || landmarks[1];
    const leftOuter = landmarks[33];
    const rightOuter = landmarks[263];
    const topForehead = landmarks[10];
    const chin = landmarks[152];

    // Orthonormal 3D facial coordinate frame (cancels head yaw, pitch, roll & scale)
    let ux = rightOuter.x - leftOuter.x;
    let uy = rightOuter.y - leftOuter.y;
    let uz = (rightOuter.z || 0) - (leftOuter.z || 0);
    const iod = Math.max(1e-4, Math.hypot(ux, uy, uz));
    ux /= iod;
    uy /= iod;
    uz /= iod;

    let vx = chin.x - topForehead.x;
    let vy = chin.y - topForehead.y;
    let vz = (chin.z || 0) - (topForehead.z || 0);
    // Gram-Schmidt orthogonalize v against u
    const dotUV = vx * ux + vy * uy + vz * uz;
    vx -= dotUV * ux;
    vy -= dotUV * uy;
    vz -= dotUV * uz;
    const vNorm = Math.max(1e-4, Math.hypot(vx, vy, vz));
    vx /= vNorm;
    vy /= vNorm;
    vz /= vNorm;

    // w = u x v (3D facial surface normal)
    const wx = uy * vz - uz * vy;
    const wy = uz * vx - ux * vz;
    const wz = ux * vy - uy * vx;

    let outIdx = 0;
    for (let i = 0; i < RIGID_FACE_LANDMARK_INDICES.length && outIdx + 2 < 192; i++) {
      const lm = landmarks[RIGID_FACE_LANDMARK_INDICES[i]];
      if (!lm) {
        outIdx += 3;
        continue;
      }
      const dx = (lm.x - anchor.x) / iod;
      const dy = (lm.y - anchor.y) / iod;
      const dz = ((lm.z || 0) - (anchor.z || 0)) / iod;
      geom[outIdx++] = dx * ux + dy * uy + dz * uz;
      geom[outIdx++] = dx * vx + dy * vy + dz * vz;
      geom[outIdx++] = dx * wx + dy * wy + dz * wz;
    }
  }

  // Illumination-invariant 8x8 central face contrast & chromaticity ratios (64 dims at 192..255)
  if (cropCtx) {
    try {
      const img = cropCtx.getImageData(40, 34, 80, 96).data;
      let meanLum = 0;
      const grid = new Float32Array(64);
      for (let gy = 0; gy < 8; gy++) {
        for (let gx = 0; gx < 8; gx++) {
          const px = ((gy * 12 + 4) * 80 + (gx * 10 + 4)) * 4;
          const lum = (0.299 * img[px] + 0.587 * img[px + 1] + 0.114 * img[px + 2]) / 255;
          grid[gy * 8 + gx] = lum;
          meanLum += lum;
        }
      }
      meanLum = Math.max(0.05, meanLum / 64);
      for (let i = 0; i < 64; i++) {
        geom[192 + i] = Math.max(-1, Math.min(1, (grid[i] - meanLum) / meanLum));
      }
    } catch {}
  }

  return l2NormalizeInPlace(geom);
}

const FACE_LOGIT_SCALE = 15.0;
const FACE_LOGIT_BIAS = -9.6;
const FACE_DEFAULT_THRESHOLD = 0.66;

async function computeFaceEmbeddingsInFrame(bitmap, maxFaces = 3) {
  const { detector, landmarker, embedder } = await ensureFacePipeline();
  const detRes = detector.detect(bitmap);
  const detections = detRes?.detections || [];
  if (!detections.length) {
    return { totalDetections: 0, faces: [] };
  }

  // Collect all confident front-camera face detections, sorted largest-first
  const validCandidates = [];
  for (const det of detections) {
    const score = Number(det.categories?.[0]?.score ?? 0.7);
    const bb = det.boundingBox;
    if (!bb || score < 0.50) continue;
    validCandidates.push({
      det,
      score,
      area: bb.width * bb.height,
    });
  }
  if (!validCandidates.length) {
    return { totalDetections: 0, faces: [] };
  }

  validCandidates.sort((a, b) => b.area - a.area);
  const limit = Math.max(1, Math.min(4, maxFaces));
  const faces = [];

  for (let idx = 0; idx < Math.min(limit, validCandidates.length); idx++) {
    const candidate = validCandidates[idx];
    const crop = extractAlignedFaceCrop(bitmap, candidate.det);
    if (!crop) continue;

    const [embRes, lmRes] = [
      embedder.embed(crop.canvas),
      landmarker.detect(crop.canvas),
    ];
    const rawAppear = embRes?.embeddings?.[0]?.floatEmbedding;
    if (!rawAppear || rawAppear.length < 256) continue;

    const appear = new Float32Array(1024);
    for (let i = 0; i < Math.min(1024, rawAppear.length); i++) {
      appear[i] = rawAppear[i];
    }
    l2NormalizeInPlace(appear);

    const faceLandmarks = lmRes?.faceLandmarks?.[0] || null;
    const geom = build3DFaceGeometryVector(faceLandmarks, offscreenFaceCtx);

    const fused = new Float32Array(FACE_FEATURE_DIM);
    for (let i = 0; i < 1024; i++) fused[i] = appear[i] * 0.78;
    for (let i = 0; i < 256; i++) fused[1024 + i] = geom[i] * 0.62;
    l2NormalizeInPlace(fused);

    faces.push({
      embedding: fused,
      cx: crop.cx,
      cropCanvas: crop.canvas,
      has3dMesh: Boolean(faceLandmarks),
      detectionScore: candidate.score,
    });
  }

  return {
    totalDetections: validCandidates.length,
    faces,
  };
}

async function computeFaceIdentityEmbedding(bitmap) {
  const res = await computeFaceEmbeddingsInFrame(bitmap, 1);
  return res.faces[0] || null;
}

function rebuildDiscriminativeFaceWeights(prototypesList) {
  const K = prototypesList.length;
  const nextW = new Float32Array(K * FACE_FEATURE_DIM);
  const nextB = new Float32Array(K);

  // Calibrated logit = 15.0 * (w_k · x) - 9.6 -> cosine >= 0.685 gives sigmoid >= 0.66
  const scale = FACE_LOGIT_SCALE;
  const bias = FACE_LOGIT_BIAS;

  for (let k = 0; k < K; k++) {
    const proto = prototypesList[k];
    const row = new Float32Array(proto);
    if (K > 1) {
      // Negative-prototype whitening pushes enrolled faces apart to prevent lookalike confusion
      for (let j = 0; j < K; j++) {
        if (j === k) continue;
        const other = prototypesList[j];
        let dot = 0;
        for (let d = 0; d < FACE_FEATURE_DIM; d++) dot += proto[d] * other[d];
        if (dot > 0.25) {
          const suppress = (0.32 * dot) / Math.max(1, K - 1);
          for (let d = 0; d < FACE_FEATURE_DIM; d++) {
            row[d] -= suppress * other[d];
          }
        }
      }
      l2NormalizeInPlace(row);
    }
    const offset = k * FACE_FEATURE_DIM;
    for (let d = 0; d < FACE_FEATURE_DIM; d++) {
      nextW[offset + d] = row[d] * scale;
    }
    nextB[k] = bias;
  }

  return { nextW, nextB };
}

function serializeFaceModelForFirestore() {
  const K = faceModel.classes.length;
  const wBits = float32ToHalfBits(faceModel.weightsF32);
  const bBits = float32ToHalfBits(faceModel.biasF32);
  const cleanMeta = faceModel.classes.map(({ prototypeF32, ...rest }) => rest);
  return {
    version: 2,
    featureDim: FACE_FEATURE_DIM,
    precision: 'f16',
    classCount: K,
    classes: cleanMeta,
    classesJson: JSON.stringify(cleanMeta),
    weightsBase64: bytesToBase64(new Uint8Array(wBits.buffer, wBits.byteOffset, wBits.byteLength)),
    biasBase64: bytesToBase64(new Uint8Array(bBits.buffer, bBits.byteOffset, bBits.byteLength)),
  };
}

function hydrateFaceModel(payload) {
  if (!payload || !payload.classCount) {
    faceModel = {
      classes: [],
      weightsF32: new Float32Array(0),
      biasF32: new Float32Array(0),
      precision: 'f16',
    };
    faceMatchStreaks.clear();
    invalidateUploadedGpuWeights('face');
    return;
  }

  let classes = Array.isArray(payload.classes) ? payload.classes : [];
  if (!classes.length && typeof payload.classesJson === 'string') {
    try {
      classes = JSON.parse(payload.classesJson);
    } catch {
      classes = [];
    }
  }
  const K = Math.min(16, classes.length);
  classes = classes.slice(0, K);

  const wBytes = base64ToBytes(payload.weightsBase64 || '');
  const bBytes = base64ToBytes(payload.biasBase64 || '');

  let weightsF32;
  let biasF32;
  if (payload.precision === 'f32') {
    const wAligned = wBytes.buffer.slice(wBytes.byteOffset, wBytes.byteOffset + wBytes.byteLength);
    const bAligned = bBytes.buffer.slice(bBytes.byteOffset, bBytes.byteOffset + bBytes.byteLength);
    weightsF32 = new Float32Array(K * FACE_FEATURE_DIM);
    biasF32 = new Float32Array(K);
    weightsF32.set(new Float32Array(wAligned).subarray(0, K * FACE_FEATURE_DIM));
    biasF32.set(new Float32Array(bAligned).subarray(0, K));
  } else {
    const wU16 = new Uint16Array(
      wBytes.buffer.slice(wBytes.byteOffset, wBytes.byteOffset + wBytes.byteLength)
    );
    const bU16 = new Uint16Array(
      bBytes.buffer.slice(bBytes.byteOffset, bBytes.byteOffset + bBytes.byteLength)
    );
    weightsF32 = halfBitsToFloat32(wU16, K * FACE_FEATURE_DIM);
    biasF32 = halfBitsToFloat32(bU16, K);
  }

  // Recover L2-normalized unit direction vector for each class row & upgrade v1 calibration in-memory
  const schemaVersion = Number(payload.version || 1);
  const hydratedClasses = classes.map((cls, k) => {
    const offset = k * FACE_FEATURE_DIM;
    const proto = new Float32Array(FACE_FEATURE_DIM);
    proto.set(weightsF32.subarray(offset, offset + FACE_FEATURE_DIM));
    l2NormalizeInPlace(proto);
    if (schemaVersion < 2) {
      for (let d = 0; d < FACE_FEATURE_DIM; d++) {
        weightsF32[offset + d] = proto[d] * FACE_LOGIT_SCALE;
      }
      biasF32[k] = FACE_LOGIT_BIAS;
    }
    const calibratedThreshold =
      schemaVersion < 2
        ? Math.min(Number(cls.threshold || FACE_DEFAULT_THRESHOLD), FACE_DEFAULT_THRESHOLD)
        : Number(cls.threshold || FACE_DEFAULT_THRESHOLD);
    return { ...cls, threshold: calibratedThreshold, prototypeF32: proto };
  });

  faceModel = {
    classes: hydratedClasses,
    weightsF32,
    biasF32,
    precision: 'f16',
  };
  faceMatchStreaks.clear();
  invalidateUploadedGpuWeights('face');
}

function describeFaceDirection(cx) {
  const direction = cx < 0.34 ? 'left' : cx > 0.66 ? 'right' : 'front';
  const positionDescription =
    direction === 'left'
      ? "ahead-left (10 o'clock)"
      : direction === 'right'
        ? "ahead-right (2 o'clock)"
        : "ahead (12 o'clock)";
  return { direction, positionDescription };
}

async function processFaceBitmap(
  bitmap,
  _source = 'front',
  timestampMs = Date.now(),
  requestId = null
) {
  const startMs = performance.now();
  try {
    const isTraining = Boolean(activeFaceTrainingSession);
    const isDirectQuery = Boolean(requestId);
    if (
      !isTraining &&
      !isDirectQuery &&
      (!runtimeOpts.enableFaceRecognition || !faceModel.classes.length)
    ) {
      return;
    }

    const frameRes = await computeFaceEmbeddingsInFrame(bitmap, isTraining ? 1 : 3);
    const inferMs = Math.max(1, Math.round(performance.now() - startMs));

    if (isTraining && !isDirectQuery) {
      const primaryFace = frameRes.faces[0] || null;
      if (!primaryFace) {
        self.postMessage({
          type: 'face_training_progress',
          id: activeFaceTrainingSession.id,
          collected: activeFaceTrainingSession.samples.length,
          faceDetected: false,
        });
        return;
      }

      activeFaceTrainingSession.samples.push(primaryFace.embedding);
      let previewBitmap = null;
      if (primaryFace.cropCanvas && typeof createImageBitmap === 'function') {
        try {
          previewBitmap = await createImageBitmap(primaryFace.cropCanvas, {
            resizeWidth: 72,
            resizeHeight: 72,
          });
        } catch {}
      }
      self.postMessage(
        {
          type: 'face_training_progress',
          id: activeFaceTrainingSession.id,
          collected: activeFaceTrainingSession.samples.length,
          faceDetected: true,
          has3dMesh: primaryFace.has3dMesh,
          previewBitmap,
        },
        previewBitmap ? [previewBitmap] : []
      );
      return;
    }

    // Evaluate all detected front-camera faces for live presence tracking & Guardian queries
    const presentFaces = [];
    const matchedByClassId = new Map();
    let unrecognizedFaceCount = 0;

    if (frameRes.faces.length > 0 && faceModel.classes.length > 0) {
      for (const faceItem of frameRes.faces) {
        const scores = await runFaceHead(faceItem.embedding);
        let bestIdx = -1;
        let bestProb = 0;
        let secondProb = 0;
        for (let k = 0; k < scores.length; k++) {
          const p = scores[k];
          if (p > bestProb) {
            secondProb = bestProb;
            bestProb = p;
            bestIdx = k;
          } else if (p > secondProb) {
            secondProb = p;
          }
        }

        if (bestIdx >= 0) {
          const cls = faceModel.classes[bestIdx];
          const thresh = Number(cls.threshold || FACE_DEFAULT_THRESHOLD);
          const marginOk = faceModel.classes.length === 1 || bestProb - secondProb >= 0.07;

          if (bestProb >= thresh && marginOk && !matchedByClassId.has(cls.id)) {
            const { direction, positionDescription } = describeFaceDirection(faceItem.cx);
            const entry = {
              id: cls.id,
              label: cls.label,
              confidence: Number(bestProb.toFixed(3)),
              source: 'front',
              direction,
              positionDescription,
              cx: Number(faceItem.cx.toFixed(3)),
              tier: cls.tier || 2,
              timestampMs,
            };
            matchedByClassId.set(cls.id, entry);
            presentFaces.push(entry);
          } else {
            unrecognizedFaceCount++;
          }
        } else {
          unrecognizedFaceCount++;
        }
      }
    } else {
      unrecognizedFaceCount = frameRes.totalDetections;
    }

    // Update multi-frame match streaks & emit proactive HUD entry alerts (with 16s cooldown)
    for (let k = 0; k < faceModel.classes.length; k++) {
      const cls = faceModel.classes[k];
      const matchEntry = matchedByClassId.get(cls.id);
      if (matchEntry) {
        const streak = (faceMatchStreaks.get(cls.id) || 0) + 1;
        faceMatchStreaks.set(cls.id, streak);
        if (streak >= 2 && canFireAlert(`face:${cls.id}:front`, 16000)) {
          self.postMessage({
            type: 'face_recognized',
            person: {
              id: cls.id,
              label: cls.label,
              confidence: matchEntry.confidence,
              source: 'front',
              direction: matchEntry.direction,
              positionDescription: matchEntry.positionDescription,
              timestampMs,
            },
            inferMs,
            alert: {
              tier: cls.tier || 2,
              category: 'trigger_name',
              direction: matchEntry.direction,
              headline: `${cls.label.toUpperCase()} IN VIEW`,
              detail: `Recognized ${matchEntry.positionDescription} (${Math.round(matchEntry.confidence * 100)}% local FaceID, ${inferMs}ms).`,
            },
          });
        }
      } else {
        faceMatchStreaks.set(cls.id, 0);
      }
    }

    // Always emit continuous face_presence state so Guardian can query live presence at any moment
    self.postMessage({
      type: 'face_presence',
      requestId: requestId || null,
      presentFaces,
      unrecognizedFaceCount,
      totalFacesDetected: frameRes.totalDetections,
      inferMs,
      timestampMs,
    });
  } finally {
    try {
      bitmap.close?.();
    } catch {}
  }
}

function finalizeActiveFaceTraining() {
  const session = activeFaceTrainingSession;
  activeFaceTrainingSession = null;
  if (!session) return;

  if (session.samples.length < 3) {
    self.postMessage({
      type: 'face_training_error',
      id: session.id,
      message: `Only ${session.samples.length} clear face frame(s) detected. Keep the person's face well-lit in view and try again.`,
    });
    return;
  }

  // Outlier-trimmed L2-normalized identity centroid across video frames
  const rawMean = new Float32Array(FACE_FEATURE_DIM);
  for (const s of session.samples) {
    for (let d = 0; d < FACE_FEATURE_DIM; d++) rawMean[d] += s[d];
  }
  l2NormalizeInPlace(rawMean);

  const centroid = new Float32Array(FACE_FEATURE_DIM);
  let kept = 0;
  for (const s of session.samples) {
    let sim = 0;
    for (let d = 0; d < FACE_FEATURE_DIM; d++) sim += s[d] * rawMean[d];
    if (sim >= 0.55 || session.samples.length <= 5) {
      for (let d = 0; d < FACE_FEATURE_DIM; d++) centroid[d] += s[d];
      kept++;
    }
  }
  if (kept === 0) {
    centroid.set(rawMean);
    kept = session.samples.length;
  } else {
    l2NormalizeInPlace(centroid);
  }

  const existingIdx = faceModel.classes.findIndex(
    (c) => c.label.toLowerCase() === session.label.toLowerCase()
  );

  const nextClasses = [...faceModel.classes];
  const newMeta = {
    id:
      existingIdx >= 0
        ? nextClasses[existingIdx].id
        : `face_${Date.now().toString(36)}`,
    label: session.label.slice(0, 48),
    modality: 'face',
    source: session.source || 'front',
    tier: session.tier || 2,
    sampleCount: kept,
    threshold: FACE_DEFAULT_THRESHOLD,
    prototypeF32: centroid,
  };

  if (existingIdx >= 0) {
    // Blend new video sweep with previous prototype for progressive multi-lighting refinement
    const blended = new Float32Array(FACE_FEATURE_DIM);
    const prevProto = nextClasses[existingIdx].prototypeF32;
    if (prevProto && prevProto.length === FACE_FEATURE_DIM) {
      for (let d = 0; d < FACE_FEATURE_DIM; d++) {
        blended[d] = prevProto[d] * 0.35 + centroid[d] * 0.65;
      }
      l2NormalizeInPlace(blended);
      newMeta.prototypeF32 = blended;
      newMeta.sampleCount = (nextClasses[existingIdx].sampleCount || 0) + kept;
    }
    nextClasses[existingIdx] = newMeta;
  } else {
    if (nextClasses.length >= 16) {
      nextClasses.shift();
    }
    nextClasses.push(newMeta);
  }

  const prototypes = nextClasses.map((c) => c.prototypeF32);
  const { nextW, nextB } = rebuildDiscriminativeFaceWeights(prototypes);

  faceModel = {
    classes: nextClasses,
    weightsF32: nextW,
    biasF32: nextB,
    precision: 'f16',
  };
  faceMatchStreaks.clear();
  invalidateUploadedGpuWeights('face');

  const serialized = serializeFaceModelForFirestore();
  const { prototypeF32: _omit, ...publicMeta } = newMeta;
  self.postMessage({
    type: 'face_training_complete',
    person: publicMeta,
    modelPayload: serialized,
  });
}

function removeFaceById(faceId) {
  const idx = faceModel.classes.findIndex((c) => c.id === faceId);
  if (idx < 0) return;

  const nextClasses = faceModel.classes.filter((_, i) => i !== idx);
  if (!nextClasses.length) {
    hydrateFaceModel(null);
  } else {
    const prototypes = nextClasses.map((c) => c.prototypeF32);
    const { nextW, nextB } = rebuildDiscriminativeFaceWeights(prototypes);
    faceModel = {
      classes: nextClasses,
      weightsF32: nextW,
      biasF32: nextB,
      precision: 'f16',
    };
    invalidateUploadedGpuWeights('face');
  }

  self.postMessage({
    type: 'face_weights_updated',
    modelPayload: serializeFaceModelForFirestore(),
  });
}

function renameFaceById(faceId, rawLabel) {
  const cleanLabel = String(rawLabel || '').trim().slice(0, 48);
  if (!faceId || !cleanLabel) return;
  const idx = faceModel.classes.findIndex((c) => c.id === faceId);
  if (idx < 0) return;

  faceModel.classes = faceModel.classes.map((c, i) =>
    i === idx ? { ...c, label: cleanLabel } : c
  );
  self.postMessage({
    type: 'face_weights_updated',
    modelPayload: serializeFaceModelForFirestore(),
  });
}

// ---------- Worker Message Router ----------

let runtimeOpts = {
  enableBuiltinAudio: true,
  enableFrontVideo: true,
  enableFaceRecognition: true,
};

self.addEventListener('message', (ev) => {
  const data = ev.data || {};

  switch (data.type) {
    case 'configure': {
      if (typeof data.enableBuiltinAudio === 'boolean') {
        runtimeOpts.enableBuiltinAudio = data.enableBuiltinAudio;
      }
      if (typeof data.enableFrontVideo === 'boolean') {
        runtimeOpts.enableFrontVideo = data.enableFrontVideo;
      }
      if (typeof data.enableFaceRecognition === 'boolean') {
        runtimeOpts.enableFaceRecognition = data.enableFaceRecognition;
      }
      if (data.warmupAudio) {
        workerQueue = workerQueue.then(() => ensureAudioClassifier().catch(() => {}));
      }
      if (data.warmupVideo) {
        workerQueue = workerQueue.then(() => ensureObjectDetector().catch(() => {}));
      }
      if (data.warmupFace) {
        workerQueue = workerQueue.then(() => ensureFacePipeline().catch(() => {}));
      }
      break;
    }

    case 'hydrate_face_weights': {
      hydrateFaceModel(data.modelPayload);
      self.postMessage({
        type: 'face_weights_hydrated',
        classCount: faceModel.classes.length,
        classes: faceModel.classes.map(({ prototypeF32, ...rest }) => rest),
      });
      break;
    }

    case 'remove_face': {
      removeFaceById(data.faceId);
      break;
    }

    case 'rename_face': {
      renameFaceById(data.faceId, data.label);
      break;
    }

    case 'clear_faces': {
      hydrateFaceModel(null);
      self.postMessage({
        type: 'face_weights_updated',
        modelPayload: serializeFaceModelForFirestore(),
      });
      break;
    }

    case 'start_face_training': {
      activeFaceTrainingSession = {
        id: data.id || `ftr_${Date.now()}`,
        label: String(data.label || 'Person').trim().slice(0, 48),
        source: 'front',
        tier: Number(data.tier) === 3 ? 3 : 2,
        samples: [],
      };
      workerQueue = workerQueue.then(() => ensureFacePipeline().catch(() => {}));
      break;
    }

    case 'finish_face_training': {
      workerQueue = workerQueue.then(() => finalizeActiveFaceTraining());
      break;
    }

    case 'face_frame': {
      const bitmap = data.bitmap;
      if (!bitmap) return;
      const ts = data.timestampMs || Date.now();
      workerQueue = workerQueue.then(() =>
        processFaceBitmap(bitmap, 'front', ts, null).catch(() => {})
      );
      break;
    }

    case 'query_face_frame': {
      const bitmap = data.bitmap;
      const reqId = data.requestId || `fq_${Date.now()}`;
      const ts = data.timestampMs || Date.now();
      if (!bitmap) {
        self.postMessage({
          type: 'face_presence',
          requestId: reqId,
          presentFaces: [],
          unrecognizedFaceCount: 0,
          totalFacesDetected: 0,
          inferMs: 0,
          timestampMs: ts,
        });
        return;
      }
      workerQueue = workerQueue.then(() =>
        processFaceBitmap(bitmap, 'front', ts, reqId).catch(() => {
          self.postMessage({
            type: 'face_presence',
            requestId: reqId,
            presentFaces: [],
            unrecognizedFaceCount: 0,
            totalFacesDetected: 0,
            inferMs: 0,
            timestampMs: ts,
          });
        })
      );
      break;
    }

    case 'front_video_frame': {
      const bitmap = data.bitmap;
      if (!bitmap) return;
      workerQueue = workerQueue.then(() =>
        processFrontVideoBitmap(bitmap).catch(() => {})
      );
      break;
    }

    case 'hydrate_weights': {
      const pruned = hydrateCustomModel(data.modelPayload);
      self.postMessage({
        type: 'weights_hydrated',
        classCount: customModel.classes.length,
        classes: customModel.classes,
      });
      if (pruned) {
        self.postMessage({
          type: 'weights_updated',
          modelPayload: serializeCustomModelForFirestore(),
        });
      }
      break;
    }

    case 'remove_cue': {
      removeCustomCueById(data.cueId);
      break;
    }

    case 'rename_cue': {
      renameCustomCueById(data.cueId, data.label);
      break;
    }

    case 'clear_cues': {
      hydrateCustomModel(null);
      self.postMessage({
        type: 'weights_updated',
        modelPayload: serializeCustomModelForFirestore(),
      });
      break;
    }

    case 'start_training': {
      const mod = data.modality === 'video' ? 'video' : 'audio';
      activeTrainingSession = {
        id: data.id || `tr_${Date.now()}`,
        label: String(data.label || 'Custom Cue').trim().slice(0, 48),
        modality: mod,
        tier: Number(data.tier) === 3 ? 3 : 2,
        samples: [],
      };
      if (mod === 'audio') {
        workerQueue = workerQueue.then(() => ensureAudioClassifier().catch(() => {}));
      } else {
        workerQueue = workerQueue.then(() => ensureObjectDetector().catch(() => {}));
      }
      break;
    }

    case 'finish_training': {
      workerQueue = workerQueue.then(() => finalizeActiveTraining());
      break;
    }

    case 'audio_pcm': {
      const pcmBuf = data.pcmBuffer;
      if (!pcmBuf) return;
      const int16 = new Int16Array(pcmBuf);
      const len = int16.length;
      if (!len) return;

      // Shift ring buffer and append normalized [-1, 1] float32 samples
      if (len >= YAMNET_WINDOW_SAMPLES) {
        const tailOffset = len - YAMNET_WINDOW_SAMPLES;
        for (let i = 0; i < YAMNET_WINDOW_SAMPLES; i++) {
          audioRing[i] = int16[tailOffset + i] / 32768.0;
        }
        audioSamplesFilled = YAMNET_WINDOW_SAMPLES;
      } else {
        audioRing.copyWithin(0, len);
        const start = YAMNET_WINDOW_SAMPLES - len;
        for (let i = 0; i < len; i++) {
          audioRing[start + i] = int16[i] / 32768.0;
        }
        audioSamplesFilled = Math.min(YAMNET_WINDOW_SAMPLES, audioSamplesFilled + len);
      }

      samplesSinceLastInfer += len;
      if (
        audioSamplesFilled >= YAMNET_WINDOW_SAMPLES &&
        samplesSinceLastInfer >= HOP_SAMPLES
      ) {
        samplesSinceLastInfer = 0;
        const windowCopy = new Float32Array(audioRing);
        const optsSnap = { ...runtimeOpts };
        workerQueue = workerQueue.then(() =>
          processAudioWindow(windowCopy, optsSnap).catch(() => {})
        );
      }
      break;
    }

    default:
      break;
  }
});
