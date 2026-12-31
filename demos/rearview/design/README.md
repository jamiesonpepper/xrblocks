# Rearview — WebXR Spatial Rearview Mirror via VDO.Ninja (XREAL Aura / ChromeXR + Firebase)

**Rearview** is a 100% client-side **XR Blocks** WebXR application (`demos/rearview/`) hosted on Firebase (**`xrblocks-rearview`**, `https://xrblocks-rearview.web.app`) and designed for **XREAL Aura** (Android XR optical see-through glasses running **ChromeXR**) as well as any WebXR-compliant headset or desktop browser.

Instead of plugging a physical USB camera or DisplayPort-In device directly into the XREAL Aura Compute Puck, Rearview **prompts for a VDO.Ninja link on the initial screen** and uses the official **VDO.Ninja JavaScript WebRTC SDK** (`@vdoninja/sdk`, MPL-2.0) to receive the live peer-to-peer `MediaStream` directly into a Three.js WebGL `VideoTexture` inside WebXR — with **no `<iframe>` cross-origin texture limitations and zero custom backend relay servers**.

---

## Why VDO.Ninja WebRTC SDK Fits XREAL Aura + WebXR Perfectly

1. **Zero Hardware Tethered to the XREAL Aura Compute Puck:**
   - Any device with a camera (a smartphone clipped to a backpack/collar/bike, a wireless tablet, a PC/Mac webcam, OBS, or Raspberry.Ninja) can publish a rear-facing stream at `https://vdo.ninja/?push=YOUR_STREAM_ID`.
   - On XREAL Aura in ChromeXR, you simply open `https://xrblocks-rearview.web.app`, confirm or paste your **`https://vdo.ninja/?view=YOUR_STREAM_ID`** link on the initial screen prompt, and enter WebXR `immersive-ar`.
2. **Direct WebRTC `MediaStream` -> Three.js `VideoTexture` (No Cross-Origin `<iframe>` Trap):**
   - Standard HTML `<iframe>` embeds cannot be rendered inside an active stereo WebXR `immersive-ar` WebGL session and cannot be copied into WebGL textures due to browser Same-Origin Policy.
   - Using `@vdoninja/sdk` (`VDONinjaSDK` with `salt: 'vdo.ninja'`) negotiates the encrypted WebRTC peer connection directly in JavaScript and emits raw `MediaStreamTrack`s, feeding `<video>` -> `THREE.VideoTexture` -> `RearviewMirrorView` at native 30–60 fps with ultra-low P2P WebRTC latency.
3. **Initial Screen Prompt, URL Query Launch (`?vdo=...`), & Per-User Cloud Firestore Pre-Fill:**
   - You can pass a VDO.Ninja stream directly in the Rearview URL (e.g. `https://xrblocks-rearview.web.app/?vdo=https://vdo.ninja/?view=YOUR_STREAM_ID`, `?stream=YOUR_STREAM_ID`, or `?view=YOUR_STREAM_ID`) to skip the initial prompt and auto-connect immediately on launch (ideal for QR codes, bookmarks, or companion-phone launches).
   - Otherwise, when signed in with **Google Sign-In**, your sanitized `vdoNinjaLink` and preferred **Window Position** (`top-center`, `top-left`, `top-right`, `bottom-left`, `bottom-right`, or 6DoF `world-pin`) are stored strictly under `users/{uid}/settings/preferences` in Cloud Firestore — so you can set your VDO.Ninja link once on a phone/PC and have it **automatically pre-filled on the initial screen** on XREAL Aura.

---

## Firebase Architecture (`xrblocks-rearview` — Hosting + Auth + Cloud Firestore)

1. **Firebase Hosting (`https://xrblocks-rearview.web.app`):**
   - Standalone static deployment from `demos/rearview/` (`"public": "."`) using pinned HTTPS CDN imports (`xrblocks`, `three@0.182.0`, `firebase/*`, `@vdoninja/sdk@1.6.2`).
   - Enforces `Permissions-Policy: camera=(), microphone=(), xr-spatial-tracking=(self)` (locking down local camera/mic hardware on the glasses while enabling WebXR spatial tracking) and `Cache-Control: no-cache, no-store, must-revalidate`.
2. **Optional Google Sign-In + Per-User Firestore Preferences (`users/{uid}/settings/preferences`):**
   - Instant unauthenticated guest mode (`localStorage` fallback) with optional **"Sign in with Google"** (official Google `"G"` button matching `Aurallision` and `XRHome`).
   - Strict per-UID Cloud Firestore Security Rules ([`firestore.rules`](../firestore.rules)) enforcing `sign_in_provider == 'google.com'`, `request.auth.uid == uid`, immutable `ownerUid`, and strict `hasOnly` validation across: `windowPosition`, `worldAnchorOffset`, `windowSize`, `mirrorHorizontal`, `rotationDeg`, `curvedPanel`, `daylightBoost`, `calmVisuals`, and `vdoNinjaLink` (`0..256` chars, automatically stripped of any `&password=` query parameter before persistence).
3. **Zero Hardcoded Keys in Git:**
   - Runtime Firebase config loads dynamically from `/__/firebase/init.json` (`firebase-config.js`); local `.firebaserc` and `firebase.json` stay gitignored behind `.example` templates.

---

## Specification Summary

### 1. Objective

Provide a pure client-side **XR Blocks** WebXR spatial rearview mirror on **`xrblocks-rearview`** that prompts for a **VDO.Ninja** stream link on the initial screen, ingests live WebRTC video directly into a 3D GPU mirror shader on **XREAL Aura** glasses and WebXR headsets, and syncs window placement and stream link preferences per Google user in Cloud Firestore.

### 2. Commands

```powershell
# Run unit tests (Node built-in test runner)
node --test demos/rearview/tests/*.test.js

# Format check
npx prettier --check "demos/rearview/**/*.{js,html,css,json,md}"

# Serve locally with Firebase Hosting Emulator (http://localhost:5000)
cd demos/rearview
npx -y firebase-tools@latest emulators:start --only hosting

# Deploy Hosting, Cloud Firestore Rules & Google Auth to xrblocks-rearview
cd demos/rearview
npx -y firebase-tools@latest deploy --only hosting,firestore,auth --project xrblocks-rearview --non-interactive
```

### 3. Project Structure

```text
demos/rearview/
├── design/                                                   # Living specs & plan (excluded from CDN deploy)
│   ├── README.md                                             # VDO.Ninja + WebXR + Firebase spec overview
│   ├── implementation_plan.md                                # Architecture & phased task breakdown
│   ├── 01_vdo_ninja_stream_ingest_and_initial_prompt.feature # Initial VDO.Ninja prompt, URL parser & WebRTC SDK
│   ├── 02_xreal_aura_optical_hud_and_rearview_mirror.feature # 70° FOV selectable window positions & mirror flip
│   ├── 03_stream_health_safety_and_handsfree_controls.feature# 500ms freeze guardrail, controls & stream shutter
│   ├── 04_firebase_hosting_and_project_provisioning.feature  # xrblocks-rearview Hosting, headers & deploy
│   └── 05_firebase_auth_and_firestore_preferences.feature    # Google Sign-In & per-UID vdoNinjaLink sync
├── .gitignore                                                # Excludes local .firebaserc, firebase.json, .firebase/
├── .firebaserc.example                                       # Template for local Firebase project alias binding
├── firebase.json.example                                     # Template for Hosting, Google Auth & Firestore CLI config
├── firestore.rules                                           # Strict per-UID Cloud Firestore Security Rules
├── firestore.indexes.json                                    # Cloud Firestore index definitions
├── firebase-config.js                                        # Dynamic /__/firebase/init.json loader (zero hardcoded keys)
├── index.html                                                # Entry page, initial VDO.Ninja prompt, importmap & dialog
├── styles.css                                                # Jetpack Glimmer prompt card, top bar & modal styles
├── main.js                                                   # XR Blocks bootstrap & RearviewApp controller
├── services/
│   ├── auth-preferences.js                                   # Google Sign-In + Firestore per-UID vdoNinjaLink & layout sync
│   ├── vdo-ninja-manager.js                                  # VDO.Ninja link parser + @vdoninja/sdk WebRTC viewer lifecycle
│   ├── stream-health-monitor.js                              # requestVideoFrameCallback 500ms freeze watchdog & UV math
│   └── xr-session-bridge.js                                  # WebXR immersive-ar/vr detection, options hardening & auto-entry
├── xr/
│   ├── rearview-mirror-view.js                               # ShaderMaterial VideoTexture + mirror flip, 90° rotate & contrast
│   └── rearview-hud.js                                       # XREAL Aura Glimmer selectable window slots, world pin & menu
└── tests/                                                    # Unit tests (excluded from CDN deploy)
    ├── auth-preferences.test.js                              # Preference validation, password stripping & UID isolation
    ├── vdo-ninja-manager.test.js                             # VDO.Ninja URL/ID parsing, multi-stream cycling & shutter tests
    ├── stream-health-monitor.test.js                         # >500ms frozen-frame & orientation math unit tests
    └── xr-session-bridge.test.js                             # WebXR mode detection, zero requiredFeatures & gesture entry tests
```

### 4. Boundaries

- **Always do:**
  - Prompt for the VDO.Ninja link on the initial screen (or auto-connect immediately when passed via a `?vdo=`, `?url=`, `?link=`, `?stream=`, `?view=`, or `?room=` URL query parameter), pre-fill saved `vdoNinjaLink` if available, scrub any URL-passed `&password=` via `history.replaceState`, and strip `&password=` before persisting `vdoNinjaLink` to `localStorage` or Cloud Firestore.
  - Use the official `@vdoninja/sdk` for VDO.Ninja signaling (direct raw WebSocket access to VDO.Ninja handshake servers is prohibited by upstream policy).
  - Delegate any `firestore.rules` updates to the `firestore-rules-author` subagent.
  - Keep XREAL Aura's central 60% FOV clear (`#000000` alpha-`0` surround) in all Visor slots, auto-enter WebXR (`immersive-ar` primary, `immersive-vr` fallback) synchronously inside the user gesture when accepting stream setup (`Connect & Enter XR`) without forcing `hand-tracking` into `requiredFeatures`, and flag frozen WebRTC frames within `500 ms`.
- **Never do:**
  - Never use an `<iframe>` for the VDO.Ninja feed (incompatible with WebXR stereo WebGL textures).
  - Never commit `.firebaserc`, `firebase.json`, API keys, or stream passwords to Git or Firestore.

---

## Specification & Plan Index

1. [01_vdo_ninja_stream_ingest_and_initial_prompt.feature](./01_vdo_ninja_stream_ingest_and_initial_prompt.feature) — Initial screen VDO.Ninja link prompt, URL/room/ID parser, `@vdoninja/sdk` WebRTC track ingest, and multi-stream cycling.
2. [02_xreal_aura_optical_hud_and_rearview_mirror.feature](./02_xreal_aura_optical_hud_and_rearview_mirror.feature) — XREAL Aura `70°` Micro-OLED HUD, 6 selectable Window Positions, optical horizontal mirror flip, and daylight contrast boost.
3. [03_stream_health_safety_and_handsfree_controls.feature](./03_stream_health_safety_and_handsfree_controls.feature) — `500 ms` frozen-frame watchdog, hands-free 3D Glimmer menu, WebRTC-disconnecting shutter, and reduced-motion compliance.
4. [04_firebase_hosting_and_project_provisioning.feature](./04_firebase_hosting_and_project_provisioning.feature) — `xrblocks-rearview` Hosting, `/__/firebase/init.json`, zero-local-camera `Permissions-Policy`, and CDN ignore rules.
5. [05_firebase_auth_and_firestore_preferences.feature](./05_firebase_auth_and_firestore_preferences.feature) — Optional Google Sign-In, per-UID Firestore `vdoNinjaLink` & window position sync, and guest fallback.
6. [implementation_plan.md](./implementation_plan.md) — Architecture diagram, technical decisions, task breakdown, and risk mitigations.
