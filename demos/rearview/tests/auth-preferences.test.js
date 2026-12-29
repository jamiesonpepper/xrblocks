import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {
  AuthPreferencesService,
  DEFAULT_PREFERENCES,
  WINDOW_POSITIONS,
  normalizePreferences,
} from '../services/auth-preferences.js';

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

function createFakeFirebase() {
  const docs = new Map();
  let authListener = null;
  const auth = {currentUser: null};
  const db = {};

  return {
    docs,
    triggerAuth(user) {
      auth.currentUser = user;
      if (authListener) return authListener(user);
    },
    deps: {
      loadConfig: async () => ({
        apiKey: 'fake-key',
        projectId: 'xrblocks-rearview',
      }),
      initializeApp: () => ({name: '[DEFAULT]'}),
      getApps: () => [],
      getApp: () => ({name: '[DEFAULT]'}),
      getAuth: () => auth,
      GoogleAuthProvider: class {
        setCustomParameters() {}
      },
      signInWithPopup: async (_auth, _provider) => {
        const user = {
          uid: 'uid_alice_001',
          displayName: 'Alice',
          email: 'alice@example.com',
        };
        await authListener?.(user);
        return {user};
      },
      signInWithRedirect: async () => {},
      getRedirectResult: async () => null,
      signOut: async () => {
        await authListener?.(null);
      },
      onAuthStateChanged: (_auth, cb) => {
        authListener = cb;
        cb(auth.currentUser);
        return () => {
          authListener = null;
        };
      },
      getFirestore: () => db,
      doc: (_db, ...segments) => segments.join('/'),
      getDoc: async (path) => ({
        exists: () => docs.has(path),
        data: () => docs.get(path),
      }),
      setDoc: async (path, data) => {
        docs.set(path, structuredClone(data));
      },
      serverTimestamp: () => ({__serverTimestamp: true}),
    },
  };
}

describe('normalizePreferences', () => {
  it('returns safe defaults for invalid or out-of-range inputs', () => {
    const prefs = normalizePreferences({
      windowPosition: 'middle-blocking-fov',
      windowSize: 'giant',
      mirrorHorizontal: 'yes',
      rotationDeg: 45,
      preferredCameraLabel: 'x'.repeat(300),
      worldAnchorOffset: {x: 99, y: -50, z: NaN},
      injectedField: 'malicious',
    });

    assert.equal(prefs.windowPosition, DEFAULT_PREFERENCES.windowPosition);
    assert.equal(prefs.windowSize, 'medium');
    assert.equal(prefs.mirrorHorizontal, true);
    assert.equal(prefs.rotationDeg, 0);
    assert.equal(prefs.preferredCameraLabel.length, 128);
    assert.deepEqual(prefs.worldAnchorOffset, {x: 10, y: -10, z: -1.1});
    assert.equal('injectedField' in prefs, false);
  });

  it('accepts all 6 supported window positions and 90-degree rotations', () => {
    for (const pos of WINDOW_POSITIONS) {
      const prefs = normalizePreferences({
        windowPosition: pos,
        rotationDeg: 270,
        mirrorHorizontal: false,
      });
      assert.equal(prefs.windowPosition, pos);
      assert.equal(prefs.rotationDeg, 270);
      assert.equal(prefs.mirrorHorizontal, false);
    }
  });
});

describe('AuthPreferencesService', () => {
  it('supports immediate guest usage with localStorage and zero Firestore writes', async () => {
    const storage = createMemoryStorage();
    const fake = createFakeFirebase();
    const service = new AuthPreferencesService({
      storage,
      firebaseDeps: fake.deps,
      debounceMs: 5,
    });

    await service.init();
    await service.updatePreferences({
      windowPosition: 'top-right',
      daylightBoost: true,
    });

    assert.equal(service.getPreferences().windowPosition, 'top-right');
    assert.equal(service.getPreferences().daylightBoost, true);
    assert.equal(fake.docs.size, 0);

    const savedLocal = JSON.parse(
      storage.getItem('rearview_guest_preferences_v1')
    );
    assert.equal(savedLocal.windowPosition, 'top-right');
  });

  it('restores existing per-UID Firestore preferences on Google sign-in and isolates users on switch', async () => {
    const storage = createMemoryStorage();
    const fake = createFakeFirebase();

    fake.docs.set('users/uid_alice_001/settings/preferences', {
      ownerUid: 'uid_alice_001',
      windowPosition: 'bottom-right',
      windowSize: 'large',
      mirrorHorizontal: true,
      rotationDeg: 180,
      curvedPanel: true,
      glanceMode: false,
      daylightBoost: true,
      calmVisuals: true,
      preferredCameraLabel: 'USB 2.0 Rear Cam',
      worldAnchorOffset: {x: 0.4, y: 0.1, z: -1.3},
      updatedAt: {__serverTimestamp: true},
    });

    fake.docs.set('users/uid_bob_002/settings/preferences', {
      ownerUid: 'uid_bob_002',
      windowPosition: 'top-left',
      windowSize: 'small',
      mirrorHorizontal: false,
      rotationDeg: 90,
      curvedPanel: false,
      glanceMode: true,
      daylightBoost: false,
      calmVisuals: false,
      preferredCameraLabel: 'Bob UVC Clip',
      worldAnchorOffset: {x: -0.3, y: 0.2, z: -0.9},
      updatedAt: {__serverTimestamp: true},
    });

    const service = new AuthPreferencesService({
      storage,
      firebaseDeps: fake.deps,
      debounceMs: 0,
    });
    await service.init();

    // Sign in as Alice
    await fake.triggerAuth({
      uid: 'uid_alice_001',
      displayName: 'Alice',
      email: 'alice@example.com',
    });
    assert.equal(service.getPreferences().windowPosition, 'bottom-right');
    assert.equal(service.getPreferences().rotationDeg, 180);
    assert.equal(
      service.getPreferences().preferredCameraLabel,
      'USB 2.0 Rear Cam'
    );

    // Alice updates her window position to world-pin
    await service.updatePreferences(
      {
        windowPosition: 'world-pin',
        worldAnchorOffset: {x: 0.25, y: 0.15, z: -1.2},
      },
      {immediate: true}
    );

    const aliceDoc = fake.docs.get('users/uid_alice_001/settings/preferences');
    assert.equal(aliceDoc.ownerUid, 'uid_alice_001');
    assert.equal(aliceDoc.windowPosition, 'world-pin');
    assert.deepEqual(aliceDoc.worldAnchorOffset, {x: 0.25, y: 0.15, z: -1.2});

    // Sign out Alice -> reverts to clean guest preferences without mutating Alice's Firestore doc
    await fake.triggerAuth(null);
    assert.equal(service.getPreferences().windowPosition, 'top-center');
    assert.equal(
      fake.docs.get('users/uid_alice_001/settings/preferences').windowPosition,
      'world-pin'
    );

    // Sign in as Bob -> loads Bob's isolated document
    await fake.triggerAuth({
      uid: 'uid_bob_002',
      displayName: 'Bob',
      email: 'bob@example.com',
    });
    assert.equal(service.getPreferences().windowPosition, 'top-left');
    assert.equal(service.getPreferences().rotationDeg, 90);
    assert.equal(service.getPreferences().preferredCameraLabel, 'Bob UVC Clip');
  });
});
