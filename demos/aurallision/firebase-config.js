/**
 * Runtime Firebase Web SDK configuration loader for Aurallision.
 * Loads project config dynamically from Firebase Hosting's reserved
 * `/__/firebase/init.json` endpoint (supported on Firebase Hosting and
 * `firebase emulators:start --only hosting`) so zero project IDs or API keys
 * are ever hardcoded in source files.
 */

let cachedConfig = null;

export async function loadFirebaseConfig() {
  if (cachedConfig) return cachedConfig;

  // Optional runtime injection for custom local servers outside Firebase Hosting
  if (typeof window !== 'undefined' && window.__AURALLISION_FIREBASE_CONFIG__) {
    cachedConfig = window.__AURALLISION_FIREBASE_CONFIG__;
    return cachedConfig;
  }

  const response = await fetch('/__/firebase/init.json', {
    cache: 'no-store',
  });
  if (!response.ok) {
    throw new Error(
      'Could not load /__/firebase/init.json. Serve Aurallision via Firebase Hosting or `firebase emulators:start --only hosting`.'
    );
  }

  const config = await response.json();
  if (!config?.apiKey || !config?.projectId) {
    throw new Error('Firebase Hosting returned an incomplete /__/firebase/init.json configuration.');
  }

  cachedConfig = config;
  return cachedConfig;
}
