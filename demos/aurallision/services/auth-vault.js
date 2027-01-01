/**
 * auth-vault.js
 * Firebase Google Sign-In authentication + strict per-UID Cloud Firestore storage
 * for Aurallision's Gemini API key (`users/{uid}/secrets/gemini`) and
 * accessibility profile (`users/{uid}/settings/profile`).
 */

import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  signOut,
  onAuthStateChanged,
} from 'firebase/auth';
import {
  getFirestore,
  doc,
  getDoc,
  setDoc,
  deleteDoc,
  serverTimestamp,
} from 'firebase/firestore';
import { loadFirebaseConfig } from '../firebase-config.js';
import { createDefaultProfile, normalizeProfile } from './profile-config.js';

export class AuthVaultService {
  constructor() {
    this.app = null;
    this.auth = null;
    this.db = null;
    this.currentUser = null;
    this.geminiApiKey = '';
    this.hasSavedKey = false;
    this.profile = createDefaultProfile(['deaf_hoh']);
    this.hasSavedProfile = false;
    this.reflexWeights = null;
    this.faceWeights = null;
    this.listeners = new Set();
    this._unsubscribeAuth = null;
    this._initPromise = null;
  }

  async init() {
    if (this.app) return;
    if (this._initPromise) return this._initPromise;

    this._initPromise = (async () => {
      const firebaseConfig = await loadFirebaseConfig();
      this.app = getApps().length ? getApp() : initializeApp(firebaseConfig);
      this.auth = getAuth(this.app);
      this.db = getFirestore(this.app);

      // Handle redirect fallback result (useful on mobile browsers / WebXR headsets)
      getRedirectResult(this.auth).catch((err) => {
        console.warn('[AuthVault] Redirect sign-in check warning:', err?.code || err);
      });

      this._unsubscribeAuth = onAuthStateChanged(this.auth, async (user) => {
        await this._handleAuthChange(user);
      });
    })();

    return this._initPromise;
  }

  onChange(callback) {
    this.listeners.add(callback);
    return () => this.listeners.delete(callback);
  }

  _emit(eventType, extra = {}) {
    const snapshot = {
      eventType,
      user: this.currentUser,
      hasSavedKey: this.hasSavedKey,
      hasSavedProfile: this.hasSavedProfile,
      profile: this.profile,
      reflexWeights: this.reflexWeights,
      faceWeights: this.faceWeights,
      ...extra,
    };
    for (const cb of this.listeners) {
      try {
        cb(snapshot);
      } catch (err) {
        console.error('[AuthVault] Listener error:', err);
      }
    }
  }

  async _handleAuthChange(user) {
    // Always purge previous user's in-memory credentials before loading new state
    this.geminiApiKey = '';
    this.hasSavedKey = false;
    this.hasSavedProfile = false;
    this.profile = createDefaultProfile(['deaf_hoh']);
    this.reflexWeights = null;
    this.faceWeights = null;
    this.currentUser = user;

    if (!user) {
      this._emit('signed_out');
      return;
    }

    try {
      await Promise.all([
        this.loadGeminiApiKey(user.uid),
        this.loadProfile(user.uid),
        this.loadReflexWeights(user.uid),
        this.loadFaceWeights(user.uid),
      ]);
      this._emit('signed_in');
    } catch (err) {
      console.error('[AuthVault] Error hydrating user vault:', err);
      this._emit('vault_error', { error: err });
    }
  }

  async signInWithGoogle() {
    if (!this.auth) await this.init();
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });

    try {
      const result = await signInWithPopup(this.auth, provider);
      return result.user;
    } catch (err) {
      // Fallback to redirect if popups are blocked (common in mobile/headset browsers)
      if (
        err?.code === 'auth/popup-blocked' ||
        err?.code === 'auth/operation-not-supported-in-this-environment'
      ) {
        await signInWithRedirect(this.auth, provider);
        return null;
      }
      throw err;
    }
  }

  async signOutUser() {
    if (!this.auth) return;
    // Clear sensitive in-memory state immediately before Firebase signOut resolves
    this.geminiApiKey = '';
    this.hasSavedKey = false;
    this.hasSavedProfile = false;
    this.profile = createDefaultProfile(['deaf_hoh']);
    this.reflexWeights = null;
    this.faceWeights = null;
    this._emit('signing_out');
    await signOut(this.auth);
  }

  getGeminiApiKey() {
    return this.geminiApiKey;
  }

  getMaskedApiKey() {
    if (!this.geminiApiKey) return '';
    const key = this.geminiApiKey;
    if (key.length <= 8) return '••••••••';
    return `${key.slice(0, 6)}••••••••••••${key.slice(-4)}`;
  }

  _requireUid() {
    if (!this.currentUser?.uid) {
      throw new Error('Google Sign-In is required before accessing your Firestore vault.');
    }
    return this.currentUser.uid;
  }

  /**
   * Lightweight validation against Gemini API to verify key format and live auth
   * without leaking the raw key in any error message.
   */
  async validateGeminiApiKey(apiKey) {
    const trimmed = String(apiKey || '').trim();
    if (trimmed.length < 10 || trimmed.length > 256) {
      return {
        valid: false,
        reason: 'API key must be between 10 and 256 characters.',
      };
    }

    try {
      const resp = await fetch(
        'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1',
        {
          method: 'GET',
          headers: { 'x-goog-api-key': trimmed },
        }
      );
      if (resp.ok) {
        return { valid: true };
      }
      if (resp.status === 400 || resp.status === 401 || resp.status === 403) {
        return {
          valid: false,
          reason: 'Gemini API rejected this key. Please verify it in Google AI Studio.',
        };
      }
      if (resp.status === 429) {
        return {
          valid: true,
          warning: 'Key recognized, though quota limits may currently apply.',
        };
      }
      return {
        valid: false,
        reason: `Gemini API validation returned HTTP ${resp.status}.`,
      };
    } catch {
      // Allow saving if offline/network hiccup, while noting validation was skipped
      return {
        valid: true,
        warning: 'Saved key (network verification skipped while offline).',
      };
    }
  }

  async loadGeminiApiKey(uid = this._requireUid()) {
    const ref = doc(this.db, 'users', uid, 'secrets', 'gemini');
    const snap = await getDoc(ref);
    if (snap.exists()) {
      const data = snap.data();
      this.geminiApiKey = typeof data.geminiApiKey === 'string' ? data.geminiApiKey : '';
      this.hasSavedKey = this.geminiApiKey.length >= 10;
    } else {
      this.geminiApiKey = '';
      this.hasSavedKey = false;
    }
    return this.hasSavedKey;
  }

  async saveGeminiApiKey(apiKey) {
    const uid = this._requireUid();
    const trimmed = String(apiKey || '').trim();
    const check = await this.validateGeminiApiKey(trimmed);
    if (!check.valid) {
      throw new Error(check.reason);
    }

    const ref = doc(this.db, 'users', uid, 'secrets', 'gemini');
    const existing = await getDoc(ref);

    // Strictly match firestore.rules schema (`hasOnly` & immutable `createdAt`/`ownerUid`)
    const payload = existing.exists()
      ? {
          geminiApiKey: trimmed,
          ownerUid: uid,
          updatedAt: serverTimestamp(),
          ...(existing.data().createdAt ? { createdAt: existing.data().createdAt } : {}),
        }
      : {
          geminiApiKey: trimmed,
          ownerUid: uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };

    await setDoc(ref, payload);
    this.geminiApiKey = trimmed;
    this.hasSavedKey = true;
    this._emit('key_updated', { warning: check.warning });
    return check;
  }

  async deleteGeminiApiKey() {
    const uid = this._requireUid();
    const ref = doc(this.db, 'users', uid, 'secrets', 'gemini');
    await deleteDoc(ref);
    this.geminiApiKey = '';
    this.hasSavedKey = false;
    this._emit('key_deleted');
  }

  async loadProfile(uid = this._requireUid()) {
    const ref = doc(this.db, 'users', uid, 'settings', 'profile');
    const snap = await getDoc(ref);
    if (snap.exists()) {
      this.profile = normalizeProfile(snap.data());
      this.hasSavedProfile = true;
    } else {
      this.profile = createDefaultProfile(['deaf_hoh']);
      this.hasSavedProfile = false;
    }
    return this.profile;
  }

  async saveProfile(nextProfile) {
    const uid = this._requireUid();
    const normalized = normalizeProfile(nextProfile);
    const ref = doc(this.db, 'users', uid, 'settings', 'profile');

    await setDoc(ref, {
      ...normalized,
      ownerUid: uid,
      updatedAt: serverTimestamp(),
    });

    this.profile = normalized;
    this.hasSavedProfile = true;
    this._emit('profile_updated');
    return this.profile;
  }

  _modelCacheKey(uid, modelId) {
    return `aurallision_${modelId}_${uid}`;
  }

  async _loadUserModelDoc(uid, modelId, defaultFeatureDim = 544) {
    const cacheKey = this._modelCacheKey(uid, modelId);
    let loaded = null;
    try {
      const cachedRaw = localStorage.getItem(cacheKey);
      if (cachedRaw) {
        loaded = JSON.parse(cachedRaw);
      }
    } catch {
      // Ignore storage errors
    }

    try {
      const ref = doc(this.db, 'users', uid, 'models', modelId);
      const snap = await getDoc(ref);
      if (snap.exists()) {
        const data = snap.data();
        let classes = [];
        try {
          classes = JSON.parse(data.classesJson || '[]');
        } catch {
          classes = [];
        }
        loaded = {
          version: Number(data.version || 1),
          featureDim: Number(data.featureDim || defaultFeatureDim),
          precision: data.precision === 'f32' ? 'f32' : 'f16',
          classCount: Number(data.classCount || classes.length || 0),
          classes,
          classesJson: String(data.classesJson || '[]'),
          weightsBase64: String(data.weightsBase64 || ''),
          biasBase64: String(data.biasBase64 || ''),
        };
        try {
          localStorage.setItem(cacheKey, JSON.stringify(loaded));
        } catch {}
      } else {
        loaded = null;
        try {
          localStorage.removeItem(cacheKey);
        } catch {}
      }
    } catch (err) {
      console.warn(`[AuthVault] Could not load ${modelId} from Firestore:`, err?.message || err);
    }

    return loaded;
  }

  async _saveUserModelDoc(uid, modelId, modelPayload, defaultFeatureDim = 544) {
    const ref = doc(this.db, 'users', uid, 'models', modelId);
    const cacheKey = this._modelCacheKey(uid, modelId);

    if (!modelPayload || !Number(modelPayload.classCount)) {
      await deleteDoc(ref).catch(() => {});
      try {
        localStorage.removeItem(cacheKey);
      } catch {}
      return null;
    }

    const classes = Array.isArray(modelPayload.classes)
      ? modelPayload.classes.slice(0, 16)
      : [];
    const classesJson = String(
      modelPayload.classesJson || JSON.stringify(classes)
    ).slice(0, 16384);
    const weightsBase64 = String(modelPayload.weightsBase64 || '');
    const biasBase64 = String(modelPayload.biasBase64 || '');
    if (weightsBase64.length > 524288 || biasBase64.length > 16384) {
      throw new Error('Trained weight buffer exceeds Firestore document limits.');
    }

    const existing = await getDoc(ref);
    const baseDoc = {
      ownerUid: uid,
      version: Math.min(10, Math.max(1, Math.round(Number(modelPayload.version || 1)))),
      featureDim: Math.min(
        2048,
        Math.max(16, Math.round(Number(modelPayload.featureDim || defaultFeatureDim)))
      ),
      precision: modelPayload.precision === 'f32' ? 'f32' : 'f16',
      classCount: Math.min(16, Math.max(0, classes.length)),
      classesJson,
      weightsBase64,
      biasBase64,
      updatedAt: serverTimestamp(),
    };

    const firestorePayload = existing.exists()
      ? {
          ...baseDoc,
          ...(existing.data().createdAt ? { createdAt: existing.data().createdAt } : {}),
        }
      : {
          ...baseDoc,
          createdAt: serverTimestamp(),
        };

    await setDoc(ref, firestorePayload);

    const saved = {
      version: baseDoc.version,
      featureDim: baseDoc.featureDim,
      precision: baseDoc.precision,
      classCount: baseDoc.classCount,
      classes,
      classesJson,
      weightsBase64,
      biasBase64,
    };
    try {
      localStorage.setItem(cacheKey, JSON.stringify(saved));
    } catch {}
    return saved;
  }

  async loadReflexWeights(uid = this._requireUid()) {
    this.reflexWeights = await this._loadUserModelDoc(uid, 'reflex_weights', 544);
    return this.reflexWeights;
  }

  async saveReflexWeights(modelPayload) {
    const uid = this._requireUid();
    this.reflexWeights = await this._saveUserModelDoc(uid, 'reflex_weights', modelPayload, 544);
    this._emit('reflex_weights_updated');
    return this.reflexWeights;
  }

  async loadFaceWeights(uid = this._requireUid()) {
    this.faceWeights = await this._loadUserModelDoc(uid, 'face_weights', 1280);
    return this.faceWeights;
  }

  async saveFaceWeights(modelPayload) {
    const uid = this._requireUid();
    this.faceWeights = await this._saveUserModelDoc(uid, 'face_weights', modelPayload, 1280);
    this._emit('face_weights_updated');
    return this.faceWeights;
  }
}
