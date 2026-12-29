# Rearview — Pure WebXR & Browser USB Camera Spatial Mirror (XREAL Aura / ChromeXR + Firebase)

**Rearview** is a 100% client-side, standards-compliant **XR Blocks** WebXR application (`demos/rearview/`) hosted on the net-new **Firebase** project **`xrblocks-rearview`** (`https://xrblocks-rearview.web.app`) and designed for **XREAL Aura** (Android XR optical see-through glasses running **ChromeXR**) as well as any WebXR-compliant headset or desktop browser.

It accesses any standard **UVC-compliant (USB Video Class) USB-C camera or webcam** directly through native browser permission prompts (`navigator.mediaDevices.getUserMedia` + `enumerateDevices`) and XR Blocks' built-in camera stack (`xb.core.deviceCamera`), lets users select their preferred **Rearview Window Position** (five peripheral visor slots or 6DoF world-pinned spatial window), and provides optional **Firebase Google Authentication** + **Cloud Firestore** per-user preference syncing following the exact security and zero-hardcoded-key patterns of the `aurallision` and `homexr` branches.

---

## Hardware Standard: UVC-Compliant USB-C Cameras

- **Plug-and-Play USB Video Class (UVC 1.1 / 1.5):** Rearview works out of the box with any standard UVC-compliant USB-C webcam or wearable mini camera (USB Interface Class `0x0E`) plugged directly into XREAL Aura (or any WebXR-capable host).
- **Zero Proprietary Drivers or Relay Servers:** Camera enumeration, permission prompts, and video capture run strictly through W3C `navigator.mediaDevices` (`getUserMedia`, `enumerateDevices`, `devicechange`) and XR Blocks' `xb.core.deviceCamera`. Camera frames never leave local device memory.

---

## Firebase Architecture (`xrblocks-rearview` — Hosting + Auth + Cloud Firestore)

1. **Wireless HTTPS Secure Context Frees XREAL Aura's USB-C Port:**
   - Hosting Rearview on **`https://xrblocks-rearview.web.app`** provides automatic TLS/HTTPS over Wi-Fi, satisfying ChromeXR's Secure Context requirement for both WebXR (`immersive-ar`) and `getUserMedia()` while leaving XREAL Aura's physical USB-C port 100% untethered for the external UVC camera.
2. **Optional Google Sign-In + Per-User Firestore Preferences (Matching `aurallision` & `homexr`):**
   - **Instant Guest Mode + Cloud Sync Option:** Users can immediately connect a USB camera and position the Rearview window without a forced login wall (backed locally by `localStorage`), or click **"Sign in with Google"** (featuring the Google `"G"` logo button matching `Aurallision` and `XRHome`) to persist and auto-restore preferences across devices and sessions.
   - **Strict Per-UID Isolation (`users/{uid}/settings/preferences`):** Protected by Cloud Firestore Security Rules ([`firestore.rules`](../firestore.rules)) enforcing verified Google Sign-In (`sign_in_provider == 'google.com'`), `request.auth.uid == uid`, immutable `ownerUid`, strict field whitelist/enum validation (`hasOnly`), and zero collection listing (`allow read, write: if false` default).
   - **Persisted Preferences Schema:** Selected `windowPosition` (`top-center` | `top-left` | `top-right` | `bottom-left` | `bottom-right` | `world-pin`), `worldAnchorOffset` (`{x, y, z}`), `windowSize` (`small` | `medium` | `large`), `mirrorHorizontal` (`bool`), `rotationDeg` (`0` | `90` | `180` | `270`), `curvedPanel` (`bool`), `glanceMode` (`bool`), `daylightBoost` (`bool`), `calmVisuals` (`bool`), and `preferredCameraLabel` (`string`).
3. **Zero Hardcoded Keys or Project Secrets in Git:**
   - Runtime Firebase Web SDK config loads dynamically from Firebase Hosting's reserved `/__/firebase/init.json` endpoint via `firebase-config.js` (both live and in `firebase emulators:start --only hosting`).
   - Local `.firebaserc` and `firebase.json` are excluded via `demos/rearview/.gitignore`, with reusable `.firebaserc.example` and `firebase.json.example` templates tracked in Git.

---

## Target Hardware & XR Blocks Integration Insights

1. **XREAL Aura (Android XR + ChromeXR) Optical Profile:**
   - **Optics:** Sony Micro-OLED optical see-through prism display (`1920 × 1200` per eye, `70°` diagonal FOV, up to `120 Hz`, 5-level electrochromic dimming).
   - **Additive See-Through Rendering:** Pure black (`#000000`) emits zero light on Micro-OLED prisms (100% transparent). Rearview keeps the entire viewport pure black/transparent outside the compact rearview window and Jetpack Glimmer controls.
   - **Selectable Window Position:** Users can select `Top-Center`, `Top-Left`, `Top-Right`, `Bottom-Left`, `Bottom-Right` (all keeping the central 60% sightline clear), or `World-Pin` (6DoF room-anchored draggable `xb.SpatialPanel`) from either the pre-XR settings bar or the in-XR 3D Glimmer menu.
2. **XR Blocks `XRDeviceCamera` (`xb.core.deviceCamera`) Enhancements in App Layer:**
   - **Two-Stage Browser Permission & Re-Enumeration:** Triggers standard `getUserMedia()`, immediately re-runs `enumerateDevices()` to unlock full USB hardware labels, matches the user's saved `preferredCameraLabel` (or auto-prioritizes external USB/UVC labels over internal world/front cameras), and binds `xb.core.deviceCamera.setDeviceId()`.
   - **USB-C Hot-Plug Lifecycle:** Subscribes to `navigator.mediaDevices` `devicechange` and `MediaStreamTrack` `ended`/`mute` events for seamless in-session USB hot-plugging.

---

## Assumptions

1. **Net-New Firebase Project (`xrblocks-rearview`):** Provisioned with Firebase Hosting, Firebase Authentication (Google Sign-In provider), and Cloud Firestore, linked locally via gitignored `demos/rearview/.firebaserc`.
2. **Standards-Compliant Camera:** The rear-facing camera plugged into the USB-C host port is a standard UVC-compliant webcam exposed to `navigator.mediaDevices` via the host OS Camera HAL.
3. **Zero Media Retention:** Only lightweight layout/camera preference metadata is saved to `users/{uid}/settings/preferences`; zero video frames, snapshots, or audio ever leave the local device.

---

## Specification Summary

### 1. Objective

Build and deploy **Rearview** (`demos/rearview/`) on the net-new Firebase project **`xrblocks-rearview`** as a pure client-side **XR Blocks** WebXR application that queries USB-connected UVC cameras via standard ChromeXR browser permission prompts, provides user-selectable spatial window positioning on **XREAL Aura** glasses and WebXR headsets, and syncs preferences per authenticated Google user in Cloud Firestore.

### 2. Tech Stack

- **Runtime & Engine:** **XR Blocks** (`xrblocks` via self-contained ESM `importmap`), **Three.js** (`three@0.182.0`), WebXR Device API (`immersive-ar`).
- **Camera & Permissions:** Standard W3C **Media Capture and Streams API** (`navigator.mediaDevices.getUserMedia`, `enumerateDevices`, `devicechange`) integrated with `xb.core.deviceCamera` (`XRDeviceCamera`), `xb.VideoStream`, and `xb.VideoView`.
- **Firebase Platform (`xrblocks-rearview`):**
  - **Firebase Hosting** (automatic SSL/HTTPS, `/__/firebase/init.json`, `Permissions-Policy` & `Cache-Control` headers).
  - **Firebase Authentication** (`firebase/auth` v11.6.0 ESM — optional Google Sign-In with popup + redirect fallback).
  - **Cloud Firestore** (`firebase/firestore` v11.6.0 ESM — strict per-UID `users/{uid}/settings/preferences` document & `firestore.rules`).
- **Spatial UI:** Jetpack Glimmer high-contrast 3D UI primitives (`xb.SpatialPanel` + crisp white outlines / dark semi-opaque surfaces).
- **Testing & Tooling:** ESLint, Prettier, **Vitest** (`vitest.config.ts`), and Firebase Local Emulator Suite.

### 3. Commands

```powershell
# Install workspace dependencies & run unit tests / formatter checks
npm install
npx vitest run demos/rearview/tests
npm run format:check

# Provision net-new Firebase project 'xrblocks-rearview' & bind locally inside demos/rearview/
cd demos/rearview
Copy-Item .firebaserc.example .firebaserc
Copy-Item firebase.json.example firebase.json
npx -y firebase-tools@latest projects:create xrblocks-rearview --display-name "Rearview XR"
npx -y firebase-tools@latest use xrblocks-rearview --non-interactive

# Run locally with Firebase Hosting Emulator (http://localhost:5000 serves /__/firebase/init.json)
npx -y firebase-tools@latest emulators:start --only hosting

# Deploy Hosting, Cloud Firestore Rules/Indexes & Google Auth config to xrblocks-rearview
npx -y firebase-tools@latest deploy --only hosting,firestore,auth --non-interactive
```

### 4. Project Structure

```text
demos/rearview/
├── design/                                                   # Living specs & plan (excluded from CDN deploy)
│   ├── README.md                                             # Spec, UVC, Auth/Firestore & Hosting overview
│   ├── implementation_plan.md                                # Architecture & phased task breakdown
│   ├── 01_usb_camera_discovery_and_browser_permissions.feature # Browser prompt, enumerateDevices & hot-plug
│   ├── 02_xreal_aura_optical_hud_and_rearview_mirror.feature # Selectable window positions, flip & world pin
│   ├── 03_stream_health_safety_and_handsfree_controls.feature# Freeze guardrail, track disconnect & shutter
│   ├── 04_firebase_hosting_and_project_provisioning.feature  # xrblocks-rearview Hosting, headers & deploy
│   └── 05_firebase_auth_and_firestore_preferences.feature    # Google Sign-In & per-UID Firestore sync
├── .gitignore                                                # Excludes local .firebaserc, firebase.json, .firebase/
├── .firebaserc.example                                       # Template for local Firebase project alias binding
├── firebase.json.example                                     # Template for Hosting, Google Auth & Firestore CLI config
├── firestore.rules                                           # Strict per-UID Cloud Firestore Security Rules
├── firestore.indexes.json                                    # Cloud Firestore index definitions
├── firebase-config.js                                        # Dynamic /__/firebase/init.json loader (zero hardcoded keys)
├── index.html                                                # Standalone entry page + CDN ESM importmap + Google Sign-In UI
├── styles.css                                                # Pre-XR Jetpack Glimmer bar, position picker & Auth badge
├── main.js                                                   # XR Blocks bootstrap & RearviewApp controller
├── services/
│   ├── auth-preferences.js                                   # Google Sign-In + Firestore per-UID preference sync & local fallback
│   ├── usb-camera-manager.js                                 # Permission prompt, post-grant re-enum & hot-plug
│   └── stream-health-monitor.js                              # requestVideoFrameCallback / currentTime watchdog
├── xr/
│   ├── rearview-mirror-view.js                               # VideoView + mirror UV flip, 90° rotate & contrast
│   └── rearview-hud.js                                       # XREAL Aura Glimmer selectable window slots, world pin & menu
└── tests/                                                    # Vitest unit tests (excluded from CDN deploy)
    ├── auth-preferences.test.js                              # Preference validation, guest fallback & UID isolation tests
    ├── usb-camera-manager.test.js                            # USB UVC selection heuristics & hot-plug unit tests
    └── stream-health-monitor.test.js                         # >500ms frozen-frame & orientation math unit tests
```

### 5. Code Style

Follow XR Blocks ES module conventions (`2-space` indentation, single quotes, JSDoc types, `xb.Script` lifecycle methods):

```javascript
export const WINDOW_POSITIONS = [
  'top-center',
  'top-left',
  'top-right',
  'bottom-left',
  'bottom-right',
  'world-pin',
];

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
  worldAnchorOffset: {x: 0, y: 0, z: -1.1},
});
```

### 6. Testing Strategy

- **Unit Tests (`Vitest`):** Verify preference schema sanitization & debounced Firestore sync (`auth-preferences.test.js`), post-permission USB re-enumeration & saved `preferredCameraLabel` matching (`usb-camera-manager.test.js`), and `500 ms` frozen-frame detection + UV transforms (`stream-health-monitor.test.js`).
- **Firestore Security Rules Audit:** Author and validate `firestore.rules` via the specialist `firestore-rules-author` subagent ensuring cross-UID reads/writes, collection listing, non-Google providers, and schema tampering are strictly rejected.
- **Firebase Hosting Emulator & Live `xrblocks-rearview` Verification:** Test `/__/firebase/init.json` loading, Google Sign-In, window position persistence, and live UVC camera capture at `http://localhost:5000` and `https://xrblocks-rearview.web.app`.

### 7. Boundaries

- **Always do:**
  - Delegate authoring or modifying `demos/rearview/firestore.rules` to the `firestore-rules-author` specialist subagent.
  - Keep local `.firebaserc` and `firebase.json` gitignored and load Firebase Web SDK config dynamically from `/__/firebase/init.json` (`firebase-config.js`) with zero hardcoded keys.
  - Allow immediate local guest camera usage without forcing login, while syncing preferences to `users/{uid}/settings/preferences` whenever signed in with Google.
  - Keep the central 60% of XREAL Aura's `70°` FOV clear in all Visor positions, flag frozen frames within `500 ms`, and call `track.stop()` on Privacy Shutter.
- **Ask first:**
  - If `xrblocks-rearview` is unavailable or requires selecting a specific Google Cloud billing/organization or Firestore database region during creation.
  - Before modifying shared XR Blocks core library files under `src/` or adding npm dependencies.
- **Never do:**
  - Never commit hardcoded Firebase API keys, `.firebaserc`, or `firebase.json` to Git.
  - Never store video frames, snapshots, or raw camera streams in Firestore.
  - Never deploy `firestore.rules`, `design/**`, or `tests/**` as public static files on Firebase Hosting CDN.

---

## Success Criteria

- [ ] **Live Firebase Project (`xrblocks-rearview`):** Deployed at `https://xrblocks-rearview.web.app` with Hosting, Google Sign-In Authentication, and Cloud Firestore (`firestore.rules`) active and zero project secrets committed to Git.
- [ ] **Selectable Window Positioning:** Users can choose `Top-Center`, `Top-Left`, `Top-Right`, `Bottom-Left`, `Bottom-Right`, or `World-Pin` both pre-XR and hands-free in XR, keeping central 60% vision clear in all Visor slots.
- [ ] **Google Sign-In & Per-User Firestore Persistence:** Signing in with Google saves and auto-restores the user's window position, orientation, visual modes, and preferred USB camera label under `users/{uid}/settings/preferences`, strictly isolated per UID.
- [ ] **Native Browser Prompt & Zero-Server USB Streaming:** ChromeXR prompts cleanly via `getUserMedia()`, unlocks full USB UVC device labels, streams directly to GPU (`30–60 fps`, `< 50 ms` local latency), handles USB hot-plugging, flags frozen frames within `500 ms`, and powers down hardware on Privacy Shutter.

---

## Specification & Plan Index

1. [01_usb_camera_discovery_and_browser_permissions.feature](./01_usb_camera_discovery_and_browser_permissions.feature) — Standard browser camera permission prompt over HTTPS, post-grant `enumerateDevices()` USB identification, camera switcher, and hot-plug detection.
2. [02_xreal_aura_optical_hud_and_rearview_mirror.feature](./02_xreal_aura_optical_hud_and_rearview_mirror.feature) — XREAL Aura `70°` Micro-OLED HUD, user-selectable Window Position slots (`top-center`, corners, `world-pin`), optical horizontal mirror flip, and daylight contrast boost.
3. [03_stream_health_safety_and_handsfree_controls.feature](./03_stream_health_safety_and_handsfree_controls.feature) — `500 ms` frozen-frame watchdog, USB unplug handling, hands-free 3D Glimmer menu, hardware-releasing Privacy Shutter, and reduced-motion accessibility.
4. [04_firebase_hosting_and_project_provisioning.feature](./04_firebase_hosting_and_project_provisioning.feature) — Net-new `xrblocks-rearview` project provisioning, `/__/firebase/init.json` dynamic config, standalone ESM CDN `importmap`, popup-safe security headers, and deploy workflow.
5. [05_firebase_auth_and_firestore_preferences.feature](./05_firebase_auth_and_firestore_preferences.feature) — Optional Google Sign-In matching `Aurallision` & `XRHome`, per-UID Cloud Firestore preference sync (`users/{uid}/settings/preferences`), strict security rules isolation, and guest fallback.
6. [implementation_plan.md](./implementation_plan.md) — Architecture diagram, technical decisions, 6 vertical-slice tasks, verification checkpoints, and risk mitigations.
