import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {
  VdoNinjaStreamManager,
  extractVdoLaunchParams,
  parseVdoNinjaInput,
  sanitizeVdoLinkForStorage,
} from '../services/vdo-ninja-manager.js';

function createFakeVdoSdkFactory() {
  const instances = [];

  class FakeVdoSdk extends EventTarget {
    constructor(options = {}) {
      super();
      this.options = options;
      this.connected = false;
      this.joinedRoom = null;
      this.viewedStreams = [];
      this.disconnected = false;
      instances.push(this);
    }

    async connect() {
      this.connected = true;
      this.emit('connected', {});
    }

    async joinRoom(opts) {
      this.joinedRoom = opts;
      this.emit('roomJoined', {room: opts.room});
    }

    async view(streamID, opts) {
      this.viewedStreams.push({streamID, opts});
      return {};
    }

    async disconnect() {
      this.disconnected = true;
      this.connected = false;
      this.emit('disconnected', {});
    }

    emit(type, detail = {}) {
      const ev = new Event(type);
      ev.detail = detail;
      this.dispatchEvent(ev);
    }
  }

  return {
    instances,
    factory: (opts) => new FakeVdoSdk(opts),
  };
}

function createFakeVideoTrack(id) {
  return {
    id,
    kind: 'video',
    readyState: 'live',
    muted: false,
    stopped: false,
    stop() {
      this.stopped = true;
      this.readyState = 'ended';
    },
    addEventListener() {},
    removeEventListener() {},
  };
}

describe('parseVdoNinjaInput & sanitizeVdoLinkForStorage', () => {
  it('parses standard VDO.Ninja ?view= links, ?room= links, custom &wss2= hosts, and bare stream IDs', () => {
    const viewOnly = parseVdoNinjaInput('https://vdo.ninja/?view=rearCam01');
    assert.deepEqual(viewOnly.streamIds, ['rearCam01']);
    assert.equal(viewOnly.room, null);
    assert.equal(viewOnly.host, 'wss://wss.vdo.ninja');
    assert.equal(viewOnly.salt, 'vdo.ninja');

    const roomMulti = parseVdoNinjaInput(
      'https://vdo.ninja/alpha/?view=camA,camB&room=bikeRoom&password=mySecret&wss2=apibackup.vdo.ninja'
    );
    assert.deepEqual(roomMulti.streamIds, ['camA', 'camB']);
    assert.equal(roomMulti.room, 'bikeRoom');
    assert.equal(roomMulti.password, 'mySecret');
    assert.equal(roomMulti.host, 'wss://apibackup.vdo.ninja');

    const bareId = parseVdoNinjaInput('helmet_cam_99');
    assert.deepEqual(bareId.streamIds, ['helmet_cam_99']);
    assert.equal(bareId.sanitizedLink, 'https://vdo.ninja/?view=helmet_cam_99');
  });

  it('auto-converts accidental ?push= links to viewer mode with a helpful notice and flags &hash= without password', () => {
    const pushParsed = parseVdoNinjaInput('https://vdo.ninja/?push=phoneRear');
    assert.deepEqual(pushParsed.streamIds, ['phoneRear']);
    assert.equal(pushParsed.wasPushLink, true);

    const hashedParsed = parseVdoNinjaInput(
      'https://vdo.ninja/?view=phoneRear&hash=4f9a'
    );
    assert.equal(hashedParsed.requiresPlaintextPasswordWarning, true);

    const hashedWithExplicit = parseVdoNinjaInput(
      'https://vdo.ninja/?view=phoneRear&hash=4f9a',
      'actualSecret'
    );
    assert.equal(hashedWithExplicit.requiresPlaintextPasswordWarning, false);
    assert.equal(hashedWithExplicit.password, 'actualSecret');
  });

  it('strips sensitive password parameters when sanitizing links for localStorage and Cloud Firestore', () => {
    const clean = sanitizeVdoLinkForStorage(
      'https://vdo.ninja/?view=cam1&room=myRoom&password=superSecret123&pw=alsoSecret'
    );
    assert.equal(clean.includes('superSecret123'), false);
    assert.equal(clean.includes('alsoSecret'), false);
    assert.equal(clean.includes('view=cam1'), true);
    assert.equal(clean.includes('room=myRoom'), true);
  });

  it('extracts encoded and unencoded VDO.Ninja stream URLs, bare stream IDs, and direct ?view=/?room= launch parameters while scrubbing passwords', () => {
    assert.equal(extractVdoLaunchParams(''), null);
    assert.equal(extractVdoLaunchParams('?pos=top-left'), null);

    // 1. Percent-encoded ?vdo= URL with password
    const encoded = extractVdoLaunchParams(
      `?vdo=${encodeURIComponent('https://vdo.ninja/?view=rearCam01&password=encSecret')}`
    );
    assert.ok(encoded);
    const parsedEncoded = parseVdoNinjaInput(
      encoded.rawInput,
      encoded.explicitPassword
    );
    assert.deepEqual(parsedEncoded.streamIds, ['rearCam01']);
    assert.equal(parsedEncoded.password, 'encSecret');
    assert.equal(encoded.hadPasswordInUrl, true);
    assert.equal(encoded.sanitizedSearch.includes('encSecret'), false);
    assert.equal(encoded.sanitizedSearch.includes('rearCam01'), true);

    // 2. Unencoded nested VDO.Ninja URL where &room= and &password= split into outer query params
    const unencoded = extractVdoLaunchParams(
      '?vdo=https://vdo.ninja/?view=rearCam02&room=bikeRoom&password=rawSecret&wss2=apibackup.vdo.ninja'
    );
    assert.ok(unencoded);
    const parsedUnencoded = parseVdoNinjaInput(
      unencoded.rawInput,
      unencoded.explicitPassword
    );
    assert.deepEqual(parsedUnencoded.streamIds, ['rearCam02']);
    assert.equal(parsedUnencoded.room, 'bikeRoom');
    assert.equal(parsedUnencoded.password, 'rawSecret');
    assert.equal(parsedUnencoded.host, 'wss://apibackup.vdo.ninja');
    assert.equal(unencoded.hadPasswordInUrl, true);
    assert.equal(unencoded.sanitizedSearch.includes('rawSecret'), false);

    // 3. Shorthand ?stream= / ?url= / ?link= bare stream ID
    const shorthand = extractVdoLaunchParams('?stream=helmet_cam_99');
    assert.ok(shorthand);
    const parsedShort = parseVdoNinjaInput(
      shorthand.rawInput,
      shorthand.explicitPassword
    );
    assert.deepEqual(parsedShort.streamIds, ['helmet_cam_99']);
    assert.equal(shorthand.hadPasswordInUrl, false);

    // 4. Direct ?view= or ?room= query parameters on Rearview URL
    const directView = extractVdoLaunchParams(
      '?view=direct_cam_7&wss2=apibackup.vdo.ninja'
    );
    assert.ok(directView);
    const parsedDirect = parseVdoNinjaInput(
      directView.rawInput,
      directView.explicitPassword
    );
    assert.deepEqual(parsedDirect.streamIds, ['direct_cam_7']);
    assert.equal(parsedDirect.host, 'wss://apibackup.vdo.ninja');
  });
});

describe('VdoNinjaStreamManager', () => {
  it('connects via VDONinjaSDK with salt vdo.ninja and binds incoming WebRTC video tracks without an iframe', async () => {
    const fakeSdk = createFakeVdoSdkFactory();
    const states = [];

    const manager = new VdoNinjaStreamManager({
      sdkFactory: fakeSdk.factory,
      mediaStreamFactory: (tracks) => ({
        tracks,
        getTracks: () => tracks,
        getVideoTracks: () => tracks.filter((t) => t.kind === 'video'),
      }),
      onStateChange: (s) => states.push(s.status),
    });

    await manager.connectFromInput('https://vdo.ninja/?view=rear_bike_cam');
    assert.equal(fakeSdk.instances.length, 1);
    assert.equal(fakeSdk.instances[0].options.salt, 'vdo.ninja');
    assert.equal(
      fakeSdk.instances[0].viewedStreams[0].streamID,
      'rear_bike_cam'
    );
    assert.equal(manager.status, 'waiting_for_publisher');

    // Simulate incoming WebRTC video track
    const track = createFakeVideoTrack('vt-1');
    fakeSdk.instances[0].emit('track', {
      track,
      streamID: 'rear_bike_cam',
      uuid: 'peer-1',
    });

    assert.equal(manager.status, 'streaming');
    assert.equal(manager.activeStreamId, 'rear_bike_cam');
    assert.ok(manager.activeStream);
    assert.ok(states.includes('waiting_for_publisher'));
    assert.ok(states.includes('streaming'));
  });

  it('discovers room streams automatically and cycles sequentially across multiple active VDO.Ninja streams', async () => {
    const fakeSdk = createFakeVdoSdkFactory();
    const manager = new VdoNinjaStreamManager({
      sdkFactory: fakeSdk.factory,
      mediaStreamFactory: (tracks) => ({
        tracks,
        getTracks: () => tracks,
        getVideoTracks: () => tracks,
      }),
    });

    await manager.connectFromInput('https://vdo.ninja/?room=multiCamRoom');
    const sdk = fakeSdk.instances[0];
    assert.equal(sdk.joinedRoom.room, 'multiCamRoom');

    // Room announces two cameras
    sdk.emit('streamAdded', {streamID: 'left_cam', uuid: 'u1'});
    sdk.emit('streamAdded', {streamID: 'right_cam', uuid: 'u2'});
    assert.equal(sdk.viewedStreams.length, 2);

    sdk.emit('track', {
      track: createFakeVideoTrack('t1'),
      streamID: 'left_cam',
      uuid: 'u1',
    });
    sdk.emit('track', {
      track: createFakeVideoTrack('t2'),
      streamID: 'right_cam',
      uuid: 'u2',
    });

    assert.equal(manager.activeStreamId, 'left_cam');
    assert.equal(manager.streams.length, 2);

    const next = await manager.cycleStream(1);
    assert.equal(next.streamId, 'right_cam');

    const wrapped = await manager.cycleStream(1);
    assert.equal(wrapped.streamId, 'left_cam');
  });

  it('disconnects WebRTC session on Privacy Shutter and reconnects cleanly on resume', async () => {
    const fakeSdk = createFakeVdoSdkFactory();
    const manager = new VdoNinjaStreamManager({
      sdkFactory: fakeSdk.factory,
      mediaStreamFactory: (tracks) => ({
        tracks,
        getTracks: () => tracks,
        getVideoTracks: () => tracks,
      }),
    });

    await manager.connectFromInput('https://vdo.ninja/?view=cam1');
    const track = createFakeVideoTrack('t1');
    fakeSdk.instances[0].emit('track', {
      track,
      streamID: 'cam1',
      uuid: 'u1',
    });
    assert.equal(manager.status, 'streaming');

    await manager.engagePrivacyShutter();
    assert.equal(fakeSdk.instances[0].disconnected, true);
    assert.equal(track.stopped, true);
    assert.equal(manager.status, 'shutter_paused');

    await manager.resumeFromPrivacyShutter();
    assert.equal(fakeSdk.instances.length, 2);
    assert.equal(fakeSdk.instances[1].viewedStreams[0].streamID, 'cam1');
  });
});
