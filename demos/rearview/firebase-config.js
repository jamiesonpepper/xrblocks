/**
 * firebase-config.js
 * Loads Firebase Web SDK configuration dynamically at runtime from Firebase
 * Hosting's reserved `/__/firebase/init.json` endpoint (served both on live
 * Firebase Hosting and `firebase emulators:start --only hosting`) so zero
 * project IDs or API keys are ever hardcoded in tracked source files.
 */

let cachedConfig = null;

/**
 * Loads the runtime Firebase configuration object, or returns null when served
 * outside Firebase Hosting (allowing Rearview to run cleanly in local guest mode).
 * @param {{fetchImpl?: typeof fetch}} [options]
 * @returns {Promise<Record<string, unknown>|null>}
 */
export async function loadFirebaseConfig(options = {}) {
  if (cachedConfig) return cachedConfig;

  if (typeof window !== 'undefined' && window.__REARVIEW_FIREBASE_CONFIG__) {
    cachedConfig = window.__REARVIEW_FIREBASE_CONFIG__;
    return cachedConfig;
  }

  const fetchFn =
    options.fetchImpl || (typeof fetch === 'function' ? fetch : null);
  if (!fetchFn) return null;

  try {
    const response = await fetchFn('/__/firebase/init.json', {
      cache: 'no-store',
    });
    if (!response.ok) {
      return null;
    }
    const config = await response.json();
    if (!config?.apiKey || !config?.projectId) {
      return null;
    }
    cachedConfig = config;
    return cachedConfig;
  } catch {
    return null;
  }
}

/**
 * Resets cached config (used in unit tests).
 */
export function resetFirebaseConfigCache() {
  cachedConfig = null;
}
