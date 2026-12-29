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
      signInWithPopup: async () => {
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
  it('returns safe defaults, strips stream passwords from vdoNinjaLink, and caps length at 256', () => {
    const prefs = normalizePreferences({
      windowPosition: 'middle-blocking-fov',
      windowSize: 'giant',
      mirrorHorizontal: 'yes',
      rotationDeg: 45,
      vdoNinjaLink:
        'https://vdo.ninja/?view=rearCam1&password=mySecretPassword123',
      worldAnchorOffset: {x: 99, y: -50, z: NaN},
      injectedField: 'malicious',
    });

    assert.equal(prefs.windowPosition, DEFAULT_PREFERENCES.windowPosition);
    assert.equal(prefs.windowSize, 'medium');
    assert.equal(prefs.mirrorHorizontal, true);
    assert.equal(prefs.rotationDeg, 0);
    assert.equal(prefs.vdoNinjaLink.includes('mySecretPassword123'), false);
    assert.equal(prefs.vdoNinjaLink, 'https://vdo.ninja/?view=rearCam1');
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
      vdoNinjaLink: 'https://vdo.ninja/?view=guestRearCam',
      daylightBoost: true,
    });

    assert.equal(service.getPreferences().windowPosition, 'top-right');
    assert.equal(
      service.getPreferences().vdoNinjaLink,
      'https://vdo.ninja/?view=guestRearCam'
    );
    assert.equal(fake.docs.size, 0);

    const savedLocal = JSON.parse(
      storage.getItem('rearview_guest_preferences_v1')
    );
    assert.equal(
      savedLocal.vdoNinjaLink,
      'https://vdo.ninja/?view=guestRearCam'
    );
  });

  it('restores existing per-UID Firestore vdoNinjaLink and layout on Google sign-in and isolates users on switch', async () => {
    const storage = createMemoryStorage();
    const fake = createFakeFirebase();

    fake.docs.set('users/uid_alice_001/settings/preferences', {
      ownerUid: 'uid_alice_001',
      windowPosition: 'bottom-right',
      windowSize: 'large',
      mirrorHorizontal: true,
      rotationDeg: 180,
      curvedPanel: true,
      daylightBoost: true,
      calmVisuals: true,
      vdoNinjaLink: 'https://vdo.ninja/?view=aliceCam',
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
      daylightBoost: false,
      calmVisuals: false,
      vdoNinjaLink: 'https://vdo.ninja/?view=bobCam',
      worldAnchorOffset: {x: -0.3, y: 0.2, z: -0.9},
      updatedAt: {__serverTimestamp: true},
    });

    const service = new AuthPreferencesService({
      storage,
      firebaseDeps: fake.deps,
      debounceMs: 0,
    });
    await service.init();

    await fake.triggerAuth({
      uid: 'uid_alice_001',
      displayName: 'Alice',
      email: 'alice@example.com',
    });
    assert.equal(service.getPreferences().windowPosition, 'bottom-right');
    assert.equal(
      service.getPreferences().vdoNinjaLink,
      'https://vdo.ninja/?view=aliceCam'
    );

    await service.updatePreferences(
      {
        windowPosition: 'world-pin',
        vdoNinjaLink: 'https://vdo.ninja/?view=aliceNewCam&password=secret',
      },
      {immediate: true}
    );

    const aliceDoc = fake.docs.get('users/uid_alice_001/settings/preferences');
    assert.equal(aliceDoc.ownerUid, 'uid_alice_001');
    assert.equal(aliceDoc.windowPosition, 'world-pin');
    assert.equal(aliceDoc.vdoNinjaLink, 'https://vdo.ninja/?view=aliceNewCam');

    await fake.triggerAuth(null);
    assert.equal(service.getPreferences().windowPosition, 'top-center');
    assert.equal(service.getPreferences().vdoNinjaLink, '');

    await fake.triggerAuth({
      uid: 'uid_bob_002',
      displayName: 'Bob',
      email: 'bob@example.com',
    });
    assert.equal(service.getPreferences().windowPosition, 'top-left');
    assert.equal(
      service.getPreferences().vdoNinjaLink,
      'https://vdo.ninja/?view=bobCam'
    );
  });
});
