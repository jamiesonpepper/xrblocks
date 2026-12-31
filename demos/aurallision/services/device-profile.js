/**
 * device-profile.js
 * Detects XR device type and display optics from the browser across:
 * - Video Passthrough Headsets: Meta Quest 3/3S/Pro, Samsung Galaxy XR (`alpha-blend`)
 * - Optical See-Through Display Glasses: XREAL Aura / Android XR glasses (`additive`)
 * - 2D Desktop / Mobile Browsers (`desktop_2d`)
 *
 * Combines:
 * 1. Authoritative WebXR runtime inspection (`XRSession.environmentBlendMode`:
 *    `'additive'` -> optical display glasses, `'alpha-blend'` -> passthrough headset)
 * 2. WebXR `navigator.xr.isSessionSupported('immersive-ar')` capability check
 * 3. User-Agent Client Hints (`navigator.userAgentData.getHighEntropyValues(['formFactors', 'model'])`)
 *    & User-Agent device tokens (`Quest`, `OculusBrowser`, `XREAL`, `Aura`, `Galaxy XR`, `Moohan`)
 * 4. Optional user/URL override (`?display=glasses|passthrough|desktop` or Setup selector)
 *    for tethered USB-C DisplayPort glasses modes where WebXR is not exposed.
 */

export const OPTICS_MODES = {
  AUTO: 'auto',
  PASSTHROUGH_XR: 'passthrough_xr',
  DISPLAY_GLASSES: 'display_glasses',
  DESKTOP_2D: 'desktop_2d',
};

const STORAGE_KEY_OPTICS_OVERRIDE = 'aurallision_optics_override';

const GLASSES_PATTERN =
  /\b(xreal|project\s*aura|\baura\b|rayneo|vuzix|magic\s*leap|magicleap|hololens|spectacles|even\s*g1|frame\s*glasses)\b/i;
const QUEST_PATTERN = /\b(oculusbrowser|quest\s*[23s]|meta\s*quest|\bquest\b)\b/i;
const GALAXY_XR_PATTERN =
  /\b(galaxy\s*xr|moohan|sm-i\d{3}|samsungbrowser.*(?:\bxr\b|\bvr\b))\b/i;

export function getUrlOpticsOverride() {
  if (typeof window === 'undefined') return null;
  const params = new URLSearchParams(window.location.search);
  const raw = (params.get('display') || params.get('optics') || '').trim().toLowerCase();
  if (!raw) return null;
  if (raw === 'glasses' || raw === 'display_glasses' || raw === 'additive' || raw === 'aura') {
    return OPTICS_MODES.DISPLAY_GLASSES;
  }
  if (raw === 'passthrough' || raw === 'passthrough_xr' || raw === 'quest' || raw === 'galaxyxr') {
    return OPTICS_MODES.PASSTHROUGH_XR;
  }
  if (raw === 'desktop' || raw === '2d' || raw === 'desktop_2d') {
    return OPTICS_MODES.DESKTOP_2D;
  }
  return null;
}

export function loadSavedOpticsOverride() {
  const urlOverride = getUrlOpticsOverride();
  if (urlOverride) return urlOverride;
  try {
    const saved = localStorage.getItem(STORAGE_KEY_OPTICS_OVERRIDE);
    if (
      saved === OPTICS_MODES.PASSTHROUGH_XR ||
      saved === OPTICS_MODES.DISPLAY_GLASSES ||
      saved === OPTICS_MODES.DESKTOP_2D
    ) {
      return saved;
    }
  } catch {
    // Ignore storage restrictions
  }
  return OPTICS_MODES.AUTO;
}

export function saveOpticsOverride(mode) {
  const valid = Object.values(OPTICS_MODES).includes(mode) ? mode : OPTICS_MODES.AUTO;
  try {
    if (valid === OPTICS_MODES.AUTO) {
      localStorage.removeItem(STORAGE_KEY_OPTICS_OVERRIDE);
    } else {
      localStorage.setItem(STORAGE_KEY_OPTICS_OVERRIDE, valid);
    }
  } catch {
    // Ignore storage restrictions
  }
  return valid;
}

/**
 * Probes browser capabilities, Client Hints, and WebXR support to classify the host device.
 */
export async function detectBrowserDeviceProfile() {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  let model = '';
  let platform = '';
  let formFactors = [];

  if (typeof navigator !== 'undefined' && navigator.userAgentData?.getHighEntropyValues) {
    try {
      const hints = await navigator.userAgentData.getHighEntropyValues([
        'formFactors',
        'model',
        'platform',
      ]);
      model = String(hints?.model || '');
      platform = String(hints?.platform || '');
      formFactors = Array.isArray(hints?.formFactors)
        ? hints.formFactors.map((f) => String(f))
        : [];
    } catch {
      // High-entropy hints optional
    }
  }

  let immersiveArSupported = false;
  let immersiveVrSupported = false;
  if (typeof navigator !== 'undefined' && navigator.xr?.isSessionSupported) {
    try {
      immersiveArSupported = Boolean(
        await navigator.xr.isSessionSupported('immersive-ar')
      );
    } catch {
      immersiveArSupported = false;
    }
    if (!immersiveArSupported) {
      try {
        immersiveVrSupported = Boolean(
          await navigator.xr.isSessionSupported('immersive-vr')
        );
      } catch {
        immersiveVrSupported = false;
      }
    }
  }

  const xrSupported = Boolean(immersiveArSupported || immersiveVrSupported);
  const preferredSessionMode = immersiveArSupported
    ? 'immersive-ar'
    : immersiveVrSupported
      ? 'immersive-vr'
      : null;

  const combinedIdentity = `${ua} ${model} ${platform}`.trim();
  const hasXrFormFactor = formFactors.some((f) => f.toLowerCase() === 'xr');
  const isGlassesHint = GLASSES_PATTERN.test(combinedIdentity);
  const isQuestHint = QUEST_PATTERN.test(combinedIdentity);
  const isGalaxyXrHint = GALAXY_XR_PATTERN.test(combinedIdentity);

  let detectedOptics = OPTICS_MODES.DESKTOP_2D;
  let deviceName = '2D Browser';

  if (isGlassesHint) {
    detectedOptics = OPTICS_MODES.DISPLAY_GLASSES;
    deviceName = /xreal|aura/i.test(combinedIdentity)
      ? `XREAL Aura (${xrSupported ? 'WebXR Optical' : '2D Optical'})`
      : `Display Glasses (${xrSupported ? 'WebXR Optical' : '2D Optical'})`;
  } else if (isQuestHint) {
    detectedOptics = OPTICS_MODES.PASSTHROUGH_XR;
    deviceName =
      model && /quest/i.test(model)
        ? `Meta ${model} (${xrSupported ? 'Passthrough WebXR' : '2D Panel'})`
        : `Meta Quest (${xrSupported ? 'Passthrough WebXR' : '2D Panel'})`;
  } else if (isGalaxyXrHint) {
    detectedOptics = OPTICS_MODES.PASSTHROUGH_XR;
    deviceName = `Samsung Galaxy XR (${xrSupported ? 'Passthrough WebXR' : '2D Panel'})`;
  } else if (xrSupported || hasXrFormFactor) {
    detectedOptics = OPTICS_MODES.PASSTHROUGH_XR;
    deviceName = hasXrFormFactor
      ? 'Android XR / WebXR Device'
      : `WebXR Capable (${preferredSessionMode || 'XR'})`;
  }

  return {
    detectedOptics,
    deviceName,
    immersiveArSupported,
    immersiveVrSupported,
    xrSupported,
    preferredSessionMode,
    hasXrFormFactor,
    model,
    formFactors,
    blendMode: null,
  };
}

/**
 * Refines the detected profile once a live WebXR `XRSession` starts using
 * the W3C WebXR AR standard `session.environmentBlendMode`.
 */
export function resolveSessionDeviceProfile(baseProfile, xrSession) {
  if (!xrSession) {
    return { ...baseProfile, blendMode: null };
  }

  const blendMode = xrSession.environmentBlendMode || 'alpha-blend';

  if (blendMode === 'additive') {
    return {
      ...baseProfile,
      blendMode,
      detectedOptics: OPTICS_MODES.DISPLAY_GLASSES,
      deviceName: /xreal|aura/i.test(baseProfile?.deviceName || '')
        ? 'XREAL Aura (WebXR Additive Optics)'
        : 'Display Glasses (WebXR Additive Optics)',
    };
  }

  if (blendMode === 'alpha-blend') {
    return {
      ...baseProfile,
      blendMode,
      detectedOptics:
        baseProfile?.detectedOptics === OPTICS_MODES.DISPLAY_GLASSES &&
        !xrSession.environmentBlendMode
          ? OPTICS_MODES.DISPLAY_GLASSES
          : OPTICS_MODES.PASSTHROUGH_XR,
      deviceName:
        baseProfile?.deviceName && baseProfile.deviceName !== '2D Browser'
          ? baseProfile.deviceName
          : 'Passthrough XR Headset (WebXR Alpha-Blend)',
    };
  }

  return {
    ...baseProfile,
    blendMode,
  };
}

/**
 * Computes the effective optics mode given auto-detection and any explicit user override.
 */
export function getEffectiveOpticsMode(deviceProfile, overrideMode = OPTICS_MODES.AUTO) {
  if (
    overrideMode === OPTICS_MODES.DISPLAY_GLASSES ||
    overrideMode === OPTICS_MODES.PASSTHROUGH_XR ||
    overrideMode === OPTICS_MODES.DESKTOP_2D
  ) {
    return overrideMode;
  }
  return deviceProfile?.detectedOptics || OPTICS_MODES.DESKTOP_2D;
}
