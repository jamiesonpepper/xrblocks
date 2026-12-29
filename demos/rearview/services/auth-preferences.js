/**
 * auth-preferences.js
 * Optional Firebase Google Sign-In authentication + strict per-UID Cloud
 * Firestore preference persistence (`users/{uid}/settings/preferences`) with
 * instant unauthenticated `localStorage` guest fallback.
 */

import {loadFirebaseConfig} from '../firebase-config.js';

export const WINDOW_POSITIONS = Object.freeze([
  'top-center',
  'top-left',
  'top-right',
  'bottom-left',
  'bottom-right',
  'world-pin',
]);

export const WINDOW_SIZES = Object.freeze(['small', 'medium', 'large']);
export const ROTATION_DEGREES = Object.freeze([0, 90, 180, 270]);
export const GUEST_STORAGE_KEY = 'rearview_guest_preferences_v1';

export const DEFAULT_PREFERENCES = Object.freeze({
  windowPosition: 'top-center',
  windowSize: 'medium',
  mirrorHorizontal: true,
  rotationDeg: 0,
  curvedPanel: false,
  glanceMode: false,
  daylightBoost: false,
  calmVisuals: false,
  preferredCameraLabel: '',
  worldAnchorOffset: Object.freeze({x: 0, y: 0, z: -1.1}),
});

function clampCoord(value, fallback) {
  const num = typeof value === 'number' ? value : Number.NaN;
  if (!Number.isFinite(num)) return fallback;
  return Math.max(-10, Math.min(10, Math.round(num * 1000) / 1000));
}

/**
 * Sanitizes an untrusted preference object to match the exact Firestore
 * security rules schema (`users/{uid}/settings/preferences`).
 * @param {Record<string, unknown>|null|undefined} raw
 */
export function normalizePreferences(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const offsetSrc =
    src.worldAnchorOffset && typeof src.worldAnchorOffset === 'object'
      ? src.worldAnchorOffset
      : {};

  return {
    windowPosition: WINDOW_POSITIONS.includes(src.windowPosition)
      ? src.windowPosition
      : DEFAULT_PREFERENCES.windowPosition,
    windowSize: WINDOW_SIZES.includes(src.windowSize)
      ? src.windowSize
      : DEFAULT_PREFERENCES.windowSize,
    mirrorHorizontal:
      typeof src.mirrorHorizontal === 'boolean'
        ? src.mirrorHorizontal
        : DEFAULT_PREFERENCES.mirrorHorizontal,
    rotationDeg: ROTATION_DEGREES.includes(src.rotationDeg)
      ? src.rotationDeg
      : DEFAULT_PREFERENCES.rotationDeg,
    curvedPanel:
      typeof src.curvedPanel === 'boolean'
        ? src.curvedPanel
        : DEFAULT_PREFERENCES.curvedPanel,
    glanceMode:
      typeof src.glanceMode === 'boolean'
        ? src.glanceMode
        : DEFAULT_PREFERENCES.glanceMode,
    daylightBoost:
      typeof src.daylightBoost === 'boolean'
        ? src.daylightBoost
        : DEFAULT_PREFERENCES.daylightBoost,
    calmVisuals:
      typeof src.calmVisuals === 'boolean'
        ? src.calmVisuals
        : DEFAULT_PREFERENCES.calmVisuals,
    preferredCameraLabel:
      typeof src.preferredCameraLabel === 'string'
        ? src.preferredCameraLabel.trim().slice(0, 128)
        : DEFAULT_PREFERENCES.preferredCameraLabel,
    worldAnchorOffset: {
      x: clampCoord(offsetSrc.x, DEFAULT_PREFERENCES.worldAnchorOffset.x),
      y: clampCoord(offsetSrc.y, DEFAULT_PREFERENCES.worldAnchorOffset.y),
      z: clampCoord(offsetSrc.z, DEFAULT_PREFERENCES.worldAnchorOffset.z),
    },
  };
}

async function loadBrowserFirebaseDeps() {
  const [appMod, authMod, firestoreMod] = await Promise.all([
    import('firebase/app'),
    import('firebase/auth'),
    import('firebase/firestore'),
  ]);
  return {
    loadConfig: () => loadFirebaseConfig(),
    initializeApp: appMod.initializeApp,
    getApps: appMod.getApps,
    getApp: appMod.getApp,
    getAuth: authMod.getAuth,
    GoogleAuthProvider: authMod.GoogleAuthProvider,
    signInWithPopup: authMod.signInWithPopup,
    signInWithRedirect: authMod.signInWithRedirect,
    getRedirectResult: authMod.getRedirectResult,
    signOut: authMod.signOut,
    onAuthStateChanged: authMod.onAuthStateChanged,
    getFirestore: firestoreMod.getFirestore,
    doc: firestoreMod.doc,
    getDoc: firestoreMod.getDoc,
    setDoc: firestoreMod.setDoc,
    serverTimestamp: firestoreMod.serverTimestamp,
  };
}

export class AuthPreferencesService {
  /**
   * @param {{
   *   storage?: Pick<Storage, 'getItem'|'setItem'|'removeItem'>,
   *   firebaseDeps?: Record<string, Function>,
   *   debounceMs?: number,
   * }} [options]
   */
  constructor(options = {}) {
    this._storage =
      options.storage ??
      (typeof localStorage !== 'undefined' ? localStorage : null);
    this._injectedDeps = options.firebaseDeps ?? null;
    this._debounceMs = options.debounceMs ?? 350;

    this._deps = null;
    this.app = null;
    this.auth = null;
    this.db = null;
    this.firebaseAvailable = false;
    this.currentUser = null;
    this.syncStatus = 'local'; // 'local' | 'syncing' | 'synced' | 'error'
    this.preferences = this._loadGuestPreferences();

    this._wasAuthenticated = false;
    this._existingCreatedAt = null;
    this._saveTimer = null;
    this._unsubscribeAuth = null;
    this._initPromise = null;
    this._listeners = new Set();
  }

  getPreferences() {
    return structuredClone(this.preferences);
  }

  onChange(listener) {
    this._listeners.add(listener);
    return () => this._listeners.delete(listener);
  }

  _emit(eventType, extra = {}) {
    const payload = {
      eventType,
      user: this.currentUser,
      firebaseAvailable: this.firebaseAvailable,
      syncStatus: this.syncStatus,
      preferences: this.getPreferences(),
      ...extra,
    };
    for (const cb of this._listeners) {
      try {
        cb(payload);
      } catch (err) {
        console.error('[AuthPreferences] Listener error:', err);
      }
    }
  }

  _loadGuestPreferences() {
    if (!this._storage) return normalizePreferences(DEFAULT_PREFERENCES);
    try {
      const raw = this._storage.getItem(GUEST_STORAGE_KEY);
      if (!raw) return normalizePreferences(DEFAULT_PREFERENCES);
      return normalizePreferences(JSON.parse(raw));
    } catch {
      return normalizePreferences(DEFAULT_PREFERENCES);
    }
  }

  _saveGuestPreferences(prefs) {
    if (!this._storage) return;
    try {
      this._storage.setItem(GUEST_STORAGE_KEY, JSON.stringify(prefs));
    } catch (err) {
      console.warn('[AuthPreferences] Could not save guest preferences:', err);
    }
  }

  async init() {
    if (this._initPromise) return this._initPromise;

    this._initPromise = (async () => {
      try {
        const deps = this._injectedDeps || (await loadBrowserFirebaseDeps());
        const config = await deps.loadConfig();
        if (!config?.apiKey || !config?.projectId) {
          this.firebaseAvailable = false;
          this.syncStatus = 'local';
          this._emit('guest_ready');
          return;
        }

        this._deps = deps;
        this.app = deps.getApps().length
          ? deps.getApp()
          : deps.initializeApp(config);
        this.auth = deps.getAuth(this.app);
        this.db = deps.getFirestore(this.app);
        this.firebaseAvailable = true;

        deps.getRedirectResult(this.auth).catch((err) => {
          console.warn(
            '[AuthPreferences] Redirect sign-in check warning:',
            err?.code || err
          );
        });

        await new Promise((resolve) => {
          let initialResolved = false;
          this._unsubscribeAuth = deps.onAuthStateChanged(
            this.auth,
            async (user) => {
              await this._handleAuthChange(user);
              if (!initialResolved) {
                initialResolved = true;
                resolve();
              }
            }
          );
        });
      } catch (err) {
        console.warn(
          '[AuthPreferences] Running in offline/guest mode (Firebase unavailable):',
          err?.message || err
        );
        this.firebaseAvailable = false;
        this.syncStatus = 'local';
        this._emit('guest_ready');
      }
    })();

    return this._initPromise;
  }

  async _handleAuthChange(user) {
    if (this._saveTimer) {
      clearTimeout(this._saveTimer);
      this._saveTimer = null;
    }
    this._existingCreatedAt = null;

    if (!user) {
      const signedOutFromAccount = this._wasAuthenticated;
      this._wasAuthenticated = false;
      this.currentUser = null;
      this.syncStatus = 'local';
      if (signedOutFromAccount) {
        this.preferences = this._loadGuestPreferences();
        this._emit('signed_out');
      } else {
        this._emit('guest_ready');
      }
      return;
    }

    this._wasAuthenticated = true;
    this.currentUser = user;
    this.syncStatus = 'syncing';
    this._emit('auth_loading');

    try {
      const prefRef = this._deps.doc(
        this.db,
        'users',
        user.uid,
        'settings',
        'preferences'
      );
      const snap = await this._deps.getDoc(prefRef);

      if (snap.exists()) {
        const data = snap.data() || {};
        this._existingCreatedAt = data.createdAt ?? null;
        this.preferences = normalizePreferences(data);
        this.syncStatus = 'synced';
      } else {
        // Seed new Google user's Firestore preferences from current session settings
        this.preferences = normalizePreferences(this.preferences);
        await this._writeFirestorePreferences(user.uid, this.preferences);
      }
      this._emit('signed_in');
    } catch (err) {
      console.error('[AuthPreferences] Failed to load cloud preferences:', err);
      this.syncStatus = 'error';
      this._emit('sync_error', {error: err});
    }
  }

  async signInWithGoogle() {
    if (!this.auth) await this.init();
    if (!this.firebaseAvailable || !this._deps || !this.auth) {
      throw new Error(
        'Firebase Authentication is unavailable outside Firebase Hosting.'
      );
    }

    const provider = new this._deps.GoogleAuthProvider();
    provider.setCustomParameters?.({prompt: 'select_account'});

    try {
      const result = await this._deps.signInWithPopup(this.auth, provider);
      return result?.user || null;
    } catch (err) {
      if (
        err?.code === 'auth/popup-blocked' ||
        err?.code === 'auth/operation-not-supported-in-this-environment'
      ) {
        await this._deps.signInWithRedirect(this.auth, provider);
        return null;
      }
      throw err;
    }
  }

  async signOutUser() {
    if (!this.auth || !this._deps) return;
    await this._deps.signOut(this.auth);
  }

  /**
   * Updates one or more preference fields, persisting to Cloud Firestore when
   * authenticated or `localStorage` when in guest mode.
   * @param {Partial<typeof DEFAULT_PREFERENCES>} patch
   * @param {{immediate?: boolean}} [options]
   */
  async updatePreferences(patch, options = {}) {
    this.preferences = normalizePreferences({
      ...this.preferences,
      ...(patch || {}),
    });

    if (!this.currentUser || !this.firebaseAvailable || !this._deps) {
      this.syncStatus = 'local';
      this._saveGuestPreferences(this.preferences);
      this._emit('preferences_changed');
      return this.getPreferences();
    }

    const targetUid = this.currentUser.uid;
    const snapshotPrefs = this.getPreferences();
    this.syncStatus = 'syncing';
    this._emit('preferences_changed');

    if (this._saveTimer) {
      clearTimeout(this._saveTimer);
      this._saveTimer = null;
    }

    if (options.immediate || this._debounceMs <= 0) {
      await this._writeFirestorePreferences(targetUid, snapshotPrefs);
      this._emit('preferences_synced');
      return this.getPreferences();
    }

    return new Promise((resolve) => {
      this._saveTimer = setTimeout(async () => {
        this._saveTimer = null;
        if (this.currentUser?.uid === targetUid) {
          await this._writeFirestorePreferences(targetUid, snapshotPrefs);
          this._emit('preferences_synced');
        }
        resolve(this.getPreferences());
      }, this._debounceMs);
    });
  }

  async _writeFirestorePreferences(uid, prefs) {
    try {
      const prefRef = this._deps.doc(
        this.db,
        'users',
        uid,
        'settings',
        'preferences'
      );
      const payload = {
        ownerUid: uid,
        ...normalizePreferences(prefs),
        updatedAt: this._deps.serverTimestamp(),
      };
      if (this._existingCreatedAt) {
        payload.createdAt = this._existingCreatedAt;
      }
      await this._deps.setDoc(prefRef, payload);
      this.syncStatus = 'synced';
    } catch (err) {
      console.error('[AuthPreferences] Failed to save cloud preferences:', err);
      this.syncStatus = 'error';
      this._emit('sync_error', {error: err});
    }
  }
}
