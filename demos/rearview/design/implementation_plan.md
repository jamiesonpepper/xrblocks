# Implementation Plan: Rearview (Pure WebXR + USB UVC Camera on XREAL Aura + Firebase `xrblocks-rearview`)

## Overview

This plan defines a **100% standards-compliant, pure client-side WebXR architecture** for **Rearview** (`demos/rearview/`) built on **XR Blocks** and hosted on the net-new **Firebase** project **`xrblocks-rearview`** (`https://xrblocks-rearview.web.app`). It pairs wireless HTTPS Firebase Hosting (leaving XREAL Aura's physical USB-C port completely free for a standard **UVC-compliant USB-C camera**) with user-selectable spatial **Window Positioning**, optional **Firebase Google Authentication**, and strict per-UID **Cloud Firestore** preference persistence (`users/{uid}/settings/preferences`) modeled directly on the `aurallision` and `homexr` branches.

---

## Architecture Overview

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│         Firebase Project: xrblocks-rearview (Hosting + Auth + Firestore)     │
│                                                                              │
│  • Firebase Hosting: https://xrblocks-rearview.web.app ("public": ".")       │
│    - Serves standalone CDN ESM importmap + dynamic /__/firebase/init.json    │
│    - Headers: Permissions-Policy: camera=(self), xr-spatial-tracking=(self)  │
│               Cache-Control: no-cache, no-store, must-revalidate             │
│    - Git Hygiene: .firebaserc & firebase.json gitignored (.example templates)│
│  • Firebase Auth: Optional Google Sign-In (Google "G" UI; popup + redirect)  │
│  • Cloud Firestore: users/{uid}/settings/preferences (Strict per-UID rules)  │
└──────────────────────┬───────────────────────────────────────▲───────────────┘
                       │ (HTTPS Delivery & Auth)               │ (Debounced Per-UID
                       ▼                                       │  Preference Sync)
┌──────────────────────────────────────────────────────────────┴───────────────┐
│             Pure Client-Side XR Blocks Application (demos/rearview/)         │
│                                                                              │
│  ┌─────────────────────────────────┐   ┌──────────────────────────────────┐  │
│  │ AuthPreferencesService          │   │ UsbCameraManager (W3C UVC)       │  │
│  │ • Dynamic /__/firebase/init.json│   │ • getUserMedia() browser prompt  │  │
│  │ • Optional Google Sign-In       │   │ • Post-grant enumerateDevices()  │  │
│  │ • Syncs windowPosition, size,   │   │ • Matches preferredCameraLabel   │  │
│  │   mirror, rotation, cameraLabel │   │   or external USB/UVC heuristic  │  │
│  │ • Instant localStorage guest UX │   │ • Hot-plug + track.stop() shutter│  │
│  └────────────────┬────────────────┘   └─────────────────┬────────────────┘  │
│                   ▼                                      ▼                   │
│  ┌────────────────────────────────────────────────────────────────────────┐  │
│  │ RearviewMirrorView, StreamHealthMonitor & XREAL Aura 70° Glimmer HUD   │  │
│  │ • Selectable Window Position: Top-Center, Top-Left, Top-Right,         │  │
│  │   Bottom-Left, Bottom-Right (Central 60% clear) OR 6DoF World-Pin      │  │
│  │ • Pure #000000 transparent surround (0 light emission on Micro-OLED)   │  │
│  │ • Optical Horizontal Mirror Flip (Default ON) + 90° Mount Rotation     │  │
│  │ • 500ms requestVideoFrameCallback Frozen-Frame Safety Overlay          │  │
│  └────────────────────────────────────────────────────────────────────────┘  │
└──────────────────────────────────────▲───────────────────────────────────────┘
                                       │ (100% Local GPU MediaStream — <50ms;
                                       │  Zero video frames ever sent to cloud)
┌──────────────────────────────────────┴───────────────────────────────────────┐
│         XREAL Aura (ChromeXR) + Plug-and-Play UVC USB-C Camera (0x0E)        │
└──────────────────────────────────────────────────────────────────────────────┘
```

---

## Architecture Decisions

> [!IMPORTANT]
> **Firebase Stack Decision: `xrblocks-rearview` (Hosting + Google Auth + Cloud Firestore)**
>
> - **Dynamic Zero-Key Configuration (`/__/firebase/init.json`):** Matching `demos/aurallision/firebase-config.js`, Rearview loads its Firebase SDK config dynamically at runtime from `/__/firebase/init.json` (served natively by both Firebase Hosting and `firebase emulators:start --only hosting`). Local `.firebaserc` and `firebase.json` stay gitignored behind `.example` templates so zero keys or project secrets enter Git history.
> - **Optional Google Sign-In + Instant Guest Fallback:** Matching `XRHome` and `Aurallision`, users see a Jetpack Glimmer **"Sign in with Google"** button (with the official Google `"G"` icon). Unauthenticated users can still use their USB camera immediately with `localStorage` settings, while signing in automatically loads/saves their layout to Cloud Firestore (`users/{uid}/settings/preferences`).
> - **Popup-Compatible Security Headers:** `firebase.json.example` sets `Permissions-Policy: camera=(self), xr-spatial-tracking=(self)` and `Cache-Control: no-cache, no-store, must-revalidate` while omitting restrictive `Cross-Origin-Opener-Policy: same-origin` headers so `signInWithPopup` (with `signInWithRedirect` fallback) completes cleanly.

> [!IMPORTANT]
> **Security Decision: Strict Per-UID `firestore.rules` Isolation**
>
> - `demos/rearview/firestore.rules` (authored via the specialist `firestore-rules-author` subagent) restricts access exclusively to `users/{uid}/settings/preferences` when `request.auth != null`, `sign_in_provider == 'google.com'`, `request.auth.uid == uid`, and `ownerUid == uid` (immutable).
> - Enforces an exact field whitelist (`hasOnly`) and value constraints (`windowPosition` enum, `rotationDeg` in `[0, 90, 180, 270]`, bounded `worldAnchorOffset` floats, `preferredCameraLabel <= 128` chars), denies collection listing, and ensures zero camera media can ever be written to Firestore.

> [!TIP]
> **Ergonomics Decision: User-Selectable Window Position (Pre-XR & In-XR Synced)**
>
> - Users can select from **5 peripheral Head-Locked Visor positions** (`top-center`, `top-left`, `top-right`, `bottom-left`, `bottom-right` — all calibrated inside XREAL Aura's `70°` diagonal Micro-OLED FOV with central 60% clear and `#000000` zero-light surround) or **6DoF `world-pin` mode** (draggable room-anchored `xb.SpatialPanel` saving `worldAnchorOffset`), controlled from either the pre-XR bar or the hands-free 3D Glimmer menu and synced automatically to Firestore.

> [!NOTE]
> **XR Blocks `XRDeviceCamera` Integration & `500 ms` Safety Guardrail**
>
> - `UsbCameraManager` triggers ChromeXR's standard `getUserMedia()` prompt, re-enumerates `enumerateDevices()` post-grant to unlock full USB hardware labels, matches `preferredCameraLabel` from the user's Firestore preferences (or auto-selects external USB/UVC labels), handles `devicechange` hot-plugging, and executes true `track.stop()` on Privacy Shutter.
> - `StreamHealthMonitor` monitors `requestVideoFrameCallback` / `currentTime` and triggers a desaturated `"FROZEN / CHECK USB"` warning within `500 ms` if frames stall.

---

## Dependency Graph

```text
Task 1 (Firebase Templates, firebase-config.js & Strict Per-UID firestore.rules)
  │
  ├──► Task 2 (AuthPreferencesService: Google Sign-In, Firestore Sync, Guest Fallback + Tests)
  │       │
  ├──► Task 3 (StreamHealthMonitor + Mirror UV/Rotation Math + Vitest Tests)
  │       │
  │       ├──► Task 4 (UsbCameraManager: Browser Prompt, Re-Enum, Preferred Label & Hot-Plug + Tests)
  │       │       │
  │       └──► Task 5 (RearviewMirrorView, Selectable Window Position Glimmer HUD & Standalone App)
  │               │
  └───────────────┴──► Task 6 (Provision 'xrblocks-rearview', Firestore DB & Auth, Verify & Deploy)
```

---

## Task List

### Phase 1: Firebase Foundation, Security Rules & Core Services

#### Task 1: Create Firebase Config Templates, `/__/firebase/init.json` Loader & Per-UID `firestore.rules`

**Description:** Create `demos/rearview/.gitignore`, `.firebaserc.example`, `firebase.json.example` (configuring `auth` Google Sign-In, `firestore`, and `hosting` with `Permissions-Policy`, `Cache-Control`, and `hosting.ignore`), `firestore.indexes.json`, `firebase-config.js` (runtime `/__/firebase/init.json` loader), and delegate `demos/rearview/firestore.rules` authoring to `firestore-rules-author` enforcing strict Google-authenticated per-UID schema rules on `users/{uid}/settings/preferences`.

**Acceptance criteria:**

- [ ] `.gitignore` excludes `.firebaserc`, `firebase.json`, `.firebase/`, and debug logs; `firebase-config.js` contains zero hardcoded keys.
- [ ] `firestore.rules` enforces `sign_in_provider == 'google.com'`, `request.auth.uid == uid`, immutable `ownerUid`, strict `hasOnly` field/type/enum validation for all Rearview preference fields, and denies collection listing and all other paths.
- [ ] `firebase.json.example` excludes `firestore.rules`, `firestore.indexes.json`, `design/**`, and `tests/**` from Hosting CDN uploads.

**Verification:**

- [ ] Audit `firestore.rules` against security checklist and verify JSON templates format cleanly.

**Dependencies:** None

**Files likely touched:**

- `demos/rearview/.gitignore`
- `demos/rearview/.firebaserc.example`
- `demos/rearview/firebase.json.example`
- `demos/rearview/firestore.indexes.json`
- `demos/rearview/firestore.rules`
- `demos/rearview/firebase-config.js`

**Estimated scope:** Medium (6 small config/rules files)

---

#### Task 2: Implement `AuthPreferencesService` (Optional Google Sign-In & Per-UID Firestore Sync)

**Description:** Build `demos/rearview/services/auth-preferences.js` handling Firebase Auth initialization (`GoogleAuthProvider`, `signInWithPopup` with `signInWithRedirect` fallback, `signOut`, `onAuthStateChanged`) and per-user Cloud Firestore persistence at `users/{uid}/settings/preferences` (`windowPosition`, `windowSize`, `mirrorHorizontal`, `rotationDeg`, `curvedPanel`, `glanceMode`, `daylightBoost`, `calmVisuals`, `preferredCameraLabel`, `worldAnchorOffset`), with debounced writes, schema validation, clean account-switch reset, and unauthenticated `localStorage` guest fallback.

**Acceptance criteria:**

- [ ] Unauthenticated sessions work immediately using validated `localStorage` preferences with zero Firestore network calls.
- [ ] Signing in loads existing `users/{uid}/settings/preferences` (or seeds it if absent), applies preferences live, debounces updates with `ownerUid: user.uid` + `serverTimestamp()`, and resets cleanly on sign-out.
- [ ] Unit tests cover schema sanitization, guest fallback, cloud load/save, and account switching.

**Verification:**

- [ ] Tests pass: `npx vitest run demos/rearview/tests/auth-preferences.test.js`

**Dependencies:** Task 1

**Files likely touched:**

- `demos/rearview/services/auth-preferences.js`
- `demos/rearview/tests/auth-preferences.test.js`

**Estimated scope:** Small (2 files)

---

#### Task 3: Implement `StreamHealthMonitor` & Optical Orientation Math with Unit Tests

**Description:** Build `demos/rearview/services/stream-health-monitor.js` tracking real video frame delivery (`requestVideoFrameCallback` + `video.currentTime` fallback + `MediaStreamTrack` `ended`/`mute` events) across states (`IDLE`, `PROMPTING`, `LIVE`, `STALE` at `> 500 ms`, `DISCONNECTED`, `SHUTTER_PAUSED`), plus pure UV transform helpers for horizontal mirror (`MIRROR` vs `RAW`) and `0°/90°/180°/270°` mount rotation.

**Acceptance criteria:**

- [ ] Flags `STALE` within `500 ms` of stalled frames and `DISCONNECTED` immediately on `track.readyState === 'ended'`.
- [ ] Computes exact UV transforms and swapped aspect ratios (`90°`/`270°`) across all 8 mirror + rotation combinations.

**Verification:**

- [ ] Tests pass: `npx vitest run demos/rearview/tests/stream-health-monitor.test.js`

**Dependencies:** None

**Files likely touched:**

- `demos/rearview/services/stream-health-monitor.js`
- `demos/rearview/tests/stream-health-monitor.test.js`

**Estimated scope:** Small (2 files)

---

#### Task 4: Build `UsbCameraManager` for Browser Prompts, Saved Camera Matching & Hot-Plug

**Description:** Implement `demos/rearview/services/usb-camera-manager.js` wrapping `navigator.mediaDevices` and `xb.core.deviceCamera`:

- Triggers standard `getUserMedia()` prompt, retries `OverconstrainedError` automatically, re-enumerates `enumerateDevices()` post-grant to unlock full USB hardware labels, selects the user's saved `preferredCameraLabel` from `AuthPreferencesService` (or external USB/UVC label heuristic), listens to `devicechange` hot-plugging, and executes hardware-releasing `track.stop()` on Privacy Shutter.

**Acceptance criteria:**

- [ ] Re-enumerates post-grant, prioritizes saved `preferredCameraLabel` or external USB/UVC device over built-in world/front cameras, and updates saved preference when the user manually switches cameras.
- [ ] Handles `devicechange` hot-plug/unplug and `OverconstrainedError` retry cleanly.

**Verification:**

- [ ] Tests pass: `npx vitest run demos/rearview/tests/usb-camera-manager.test.js`

**Dependencies:** Task 2, Task 3

**Files likely touched:**

- `demos/rearview/services/usb-camera-manager.js`
- `demos/rearview/tests/usb-camera-manager.test.js`

**Estimated scope:** Small (2 files)

---

### Checkpoint 1: Firebase Rules & Core Services Verified

- [ ] `npx vitest run demos/rearview/tests` passes all unit suites (`auth-preferences`, `stream-health-monitor`, `usb-camera-manager`).
- [ ] `firestore.rules` audited and Hosting/Auth/Firestore templates verified.

---

### Phase 2: Selectable Window Position Spatial HUD & Standalone App

#### Task 5: Build `RearviewMirrorView`, Selectable Window Position Glimmer HUD & Standalone Web App

**Description:** Implement `demos/rearview/xr/rearview-mirror-view.js`, `xr/rearview-hud.js`, `index.html` (standalone CDN ESM `importmap` including `firebase/app`, `firebase/auth`, `firebase/firestore`, and `xrblocks`), `styles.css`, `main.js`, and `README.md`:

- **Selectable Window Position Picker (Pre-XR & In-XR 3D Glimmer Menu):** Choose between `Top-Center`, `Top-Left`, `Top-Right`, `Bottom-Left`, `Bottom-Right` (calibrated within XREAL Aura's `70°` FOV with `#000000` transparent surround and central 60% clear) or `World-Pin` (draggable 6DoF `xb.SpatialPanel` persisting `worldAnchorOffset`).
- **Google Sign-In UI:** Pre-XR Jetpack Glimmer header card with official Google `"G"` Sign-In button, signed-in user pill + cloud sync indicator, `Sign out`, **"Connect USB Camera"** button, and live **MediaDevices Inspector**.
- **Optical Mirror & Safety Shader:** Horizontal mirror flip (`MIRROR` default), `90°` rotation steps, Daylight Contrast Boost, Glance-to-Expand, Privacy Shutter, and `500 ms` desaturated `FROZEN` warning overlay.

**Acceptance criteria:**

- [ ] Runs 100% standalone from `demos/rearview/` with zero parent `../../build/` dependencies.
- [ ] Selecting any window position or display toggle immediately updates the 3D scene and syncs to Firestore (when signed in) or `localStorage` (guest).

**Verification:**

- [ ] `npx vitest run demos/rearview/tests` passes.
- [ ] Local emulator check (`http://localhost:5000`) verifies standalone module loading, window position switching, USB camera prompt, mirror flip, and frozen-frame alert.

**Dependencies:** Task 1, Task 2, Task 3, Task 4

**Files likely touched:**

- `demos/rearview/xr/rearview-mirror-view.js`
- `demos/rearview/xr/rearview-hud.js`
- `demos/rearview/index.html`
- `demos/rearview/styles.css`
- `demos/rearview/main.js`
- `demos/rearview/README.md`

**Estimated scope:** Medium (6 files — can be landed in two clean commits: 3D XR views first, then entry HTML/CSS/controller)

---

### Phase 3: Provision `xrblocks-rearview` & Live Firebase Deployment

#### Task 6: Provision Net-New Project `xrblocks-rearview` (Hosting, Firestore & Google Auth) & Deploy Live

**Description:** Create the net-new Firebase project **`xrblocks-rearview`**, provision the Cloud Firestore database instance (checking/selecting edition and region per `firebase-firestore` workflow), configure Google Sign-In Authentication, hydrate local gitignored `demos/rearview/.firebaserc` and `demos/rearview/firebase.json`, test with Firebase Hosting Emulator (`http://localhost:5000`), and deploy live (`npx -y firebase-tools@latest deploy --only hosting,firestore,auth`).

**Acceptance criteria:**

- [ ] Project `xrblocks-rearview` is provisioned with Hosting, Cloud Firestore (`firestore.rules`), and Google Sign-In enabled.
- [ ] Live site at `https://xrblocks-rearview.web.app` serves `/__/firebase/init.json`, loads with zero console errors, enforces `Permissions-Policy: camera=(self), xr-spatial-tracking=(self)`, supports Google Sign-In + per-UID preference persistence, and prompts cleanly for USB UVC cameras.
- [ ] `git status` confirms local `.firebaserc`, `firebase.json`, and `.firebase/` remain untracked.

**Verification:**

- [ ] Live verification on `https://xrblocks-rearview.web.app` + `git status` cleanliness check.

**Dependencies:** Task 5

**Files likely touched:**

- `demos/rearview/.firebaserc` _(local only — gitignored)_
- `demos/rearview/firebase.json` _(local only — gitignored)_

**Estimated scope:** Small (cloud provisioning + deploy)

---

### Checkpoint 2: Live on `https://xrblocks-rearview.web.app`

- [ ] All unit tests, Firestore security rules, Google Sign-In preference sync, selectable window positions, and live HTTPS Hosting checks pass.

---

## Risks and Mitigations

| Risk                                                                                   | Impact | Mitigation                                                                                                                                                                                                                   |
| :------------------------------------------------------------------------------------- | :----- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Google Sign-In `signInWithPopup` blocked or awkward inside immersive XR browser**    | Medium | Offer pre-XR one-tap Google Sign-In before entering AR (persisting session automatically into `immersive-ar`), plus automatic `signInWithRedirect` fallback if popups are blocked, while never blocking guest camera access. |
| **Cross-Origin-Opener-Policy breaking Google OAuth popup callbacks**                   | Medium | Omit restrictive `COOP: same-origin` headers on Firebase Hosting while keeping `Permissions-Policy` and `nosniff` enabled.                                                                                                   |
| **USB `deviceId` hashes vary across browsers/origins**                                 | Low    | Persist `preferredCameraLabel` (the USB hardware name unlocked after `getUserMedia`) in Firestore rather than ephemeral `deviceId` hashes, matching it dynamically after enumeration.                                        |
| **Project ID `xrblocks-rearview` collision or Firestore region prompt**                | Low    | Check availability during `projects:create xrblocks-rearview` and default Firestore location to `us-central1` (matching `aurallision`) unless another region is requested.                                                   |
| **Android XR / ChromeXR `ExternalCameraProvider` HAL availability on XREAL Aura Puck** | High   | Include a live **MediaDevices Inspector** on `https://xrblocks-rearview.web.app` so every `videoinput` camera exposed by ChromeXR on the Puck is immediately visible.                                                        |
