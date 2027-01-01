# Aurallision

**Aurallision** is a unified **XR Blocks** real-time situational awareness assistant powered by the **Gemini Live API**, **Firebase Authentication**, and **Cloud Firestore**.

Inspired by *Spidey-sense* and *F.R.I.D.A.Y.*, Aurallision acts as an always-on ambient guardian using live microphone and camera streams to help:
- **Deaf / Hard of Hearing (D/HoH) users** receive immediate visual HUD alerts, directional peripheral edge-glows, live captions, PA announcement summaries, and haptic alerts for alarms, sirens, horns, trigger names, and household sounds.
- **Blind / Low Vision (BLV) users** receive proactive, concise spatial audio hazard callouts (clock-face directions + human distances), urgency earcons, instant sign/label reading, and hands-free scene descriptions.
- **Neurodivergent users** stay protected during hyperfocus or distraction with a silent, low-stimulation baseline, sensory throttling (*Quiet Shield* with Tier 3 critical safety overrides), and instant calm live reassurances on demand.

Built as a **single unified XR Blocks application**, Aurallision runs across WebXR passthrough headsets/AR glasses, desktop browsers, and mobile browsers with the same Spatial HUD, Gemini Live pipeline, and accessibility features.

---

## Architecture & Directory Layout

```text
demos/aurallision/
├── design/                          # Gherkin (.feature) specifications & design index
│   ├── README.md
│   ├── 01_auth_and_firestore_key_vault.feature
│   ├── 02_accessibility_profiles_and_onboarding.feature
│   ├── 03_gemini_live_realtime_pipeline.feature
│   ├── 04_deaf_hoh_visual_guardian.feature
│   ├── 05_blind_low_vision_audible_guardian.feature
│   ├── 06_neurodivergent_focus_and_reassurance.feature
│   └── 07_xr_and_web_spatial_experience.feature
├── services/
│   ├── auth-vault.js                # Firebase Google Sign-In + Firestore per-UID key vault & profile sync
│   ├── device-profile.js            # Browser & WebXR optics detection (Quest 3 / Galaxy XR passthrough vs XREAL Aura additive glasses)
│   ├── vdo-ninja-camera.js          # Headless WebRTC VDO.Ninja rear-camera stream receiver (@vdoninja/sdk)
│   ├── profile-config.js            # Accessibility presets, blended profiles, Gemini Live prompts & alert/FaceID query tools
│   ├── gemini-live-guardian.js      # Sub-second Gemini Live WebSocket, 16 kHz PCM AudioWorklet, offscreen front+rear vision, live FaceID grounding
│   ├── local-reflex-engine.js       # Main-thread WebAI trainer & FaceID presence coordinator (Mic audio + Front-Camera video/FaceID synced to Firestore)
│   ├── local-reflex-worker.js       # Off-thread WebGPU/MediaPipe WebAI worker (YAMNet audio + Front-Camera EfficientDet & multi-face FaceID + f16 heads)
│   ├── voice-menu-navigator.js      # Hands-free Voice-Only Menu Navigation, XR voice trainer commands & spoken name dictation
│   └── feedback-engine.js           # Spatial stereo audio playback, urgency earcons, WebXR & mobile haptics, local TTS
├── xr/
│   └── aurallision-hud.js           # Unified XR Blocks (`xb.Script`) Jetpack Glimmer 3D HUD, `+ Train` Spatial Trainer Card & 3D interactive buttons
├── index.html                       # Unified entry page, importmap & Jetpack Glimmer onboarding modal
├── styles.css                       # Jetpack Glimmer styling (white outlines, semi-opaque dark surfaces, all-white fonts, reduced-motion)
├── main.js                          # Application controller wiring XR Blocks, Auth Vault, Guardian, and HUD
├── firebase-config.js               # Runtime loader for Firebase Hosting `/__/firebase/init.json` (zero hardcoded keys)
├── firebase.json.example            # Template for local `firebase.json` (gitignored)
├── .firebaserc.example              # Template for local `.firebaserc` (gitignored)
├── firestore.rules                  # Strict per-UID Cloud Firestore Security Rules
└── firestore.indexes.json           # Cloud Firestore index definitions
```

---

## Hardware Optics & Offscreen Camera Modes

- **Always-Hidden Camera Feeds:** Local and remote `<video>` elements never render visibly on screen. Cameras run strictly offscreen to inform Gemini Live while keeping your physical view unobstructed.
- **Passthrough XR Headsets (Meta Quest 3 / 3S, Samsung Galaxy XR):** Clicking **Activate Aurallision Guardian** launches straight into an `immersive-ar` WebXR session (`alpha-blend`). The headset OS renders native stereo passthrough while outward cameras (`getUserMedia` or WebXR `camera-access`) feed Gemini Live offscreen.
- **Optical See-Through Display Glasses (XREAL Aura / Android XR Glasses):** Detected via WebXR `environmentBlendMode === 'additive'`, UA Client Hints, or `?display=glasses` / Setup override. Uses pure `#000000` zero-light backgrounds and additive-safe Jetpack Glimmer outlines so the real world shines cleanly through the lenses.
- **Optional Rear Camera via VDO.Ninja:** Provide a `https://vdo.ninja/?view=...` link (or `?vdo=...` query param) on the initial Setup screen to stream an external rear camera over WebRTC (`@vdoninja/sdk`). When both front and rear cameras are active, frames composite side-by-side (`FRONT` | `REAR`) offscreen for 360° hazard callouts.

---

## Security & Privacy Model

- **Google Sign-In Only:** Firebase Authentication is configured with Google Sign-In (`sign_in_provider == 'google.com'`).
- **Strict Per-User Firestore Isolation ([firestore.rules](./firestore.rules)):**
  - `users/{uid}/secrets/gemini` — stores the user's own Gemini API key. Readable, writable, and deletable **only** when `request.auth.uid == uid` and `ownerUid == request.auth.uid`.
  - `users/{uid}/settings/profile` — stores the user's accessibility profile and preferences under the same strict per-UID rules.
  - `users/{uid}/models/reflex_weights` — stores compact `f16` user-trained WebAI custom audio and front-camera visual cue weights (~1.1 KB/cue) under strict per-UID ownership validation.
  - `users/{uid}/models/face_weights` — stores compact `f16` user-trained front-camera Face Recognition identity weights under strict per-UID ownership validation.
  - Collection listing (`users`, `secrets`, `settings`) and all unmatched paths are explicitly denied (`allow read, write: if false;`).
- **Zero-Retention Live Media:** Camera frames and microphone audio stream directly from the user's device to the Gemini Live API using the user's own key. Raw video, audio, and conversation transcripts are never written to Firestore.
- **No Project IDs or Keys in Source or Git:** Local Firebase CLI files (`.firebaserc`, `firebase.json`) are gitignored, and `firebase-config.js` loads project configuration dynamically at runtime from Firebase Hosting's reserved `/__/firebase/init.json` endpoint — zero hardcoded keys anywhere in the workspace.
- **Instant Privacy Pause & Clean Sign-Out:** Triggering *Pause Guardian* (button, shortcut `P`, or voice `"Aurallision pause"`) immediately halts sensor transmission. Signing out immediately closes the Gemini Live WebSocket, stops all camera/mic tracks, and clears in-memory credentials.

---

## Urgency Tiers

| Tier | Name | Behavior |
| :--- | :--- | :--- |
| **Tier 1** | Ambient / Informational | Live captions, on-demand scene Q&A, calm reassurances. Suppressed proactively in *Quiet Shield*. |
| **Tier 2** | Caution / Heads-Up | Trigger name callouts, PA announcements, doorbells/timers, wet floors. Distinct visual banner, gentle earcon, double-tap haptic. |
| **Tier 3** | Critical Hazard | Imminent danger (approaching vehicles/cyclists, fire alarms, sirens, drop-offs, smoke). Sub-second barge-in preemption, ultra-concise 3–7 word action cue, directional edge-glow, urgent earcon + haptic pulse. Always overrides *Quiet Shield*. |

---

## Local Setup & Deployment

### 1. Configure Your Firebase Project Locally (Gitignored)

Copy the two CLI template files and fill in your Firebase project ID (both local files are ignored by `.gitignore`; Firebase Web SDK configuration loads automatically via `/__/firebase/init.json`):

```bash
cd demos/aurallision
cp .firebaserc.example .firebaserc
cp firebase.json.example firebase.json
```

### 2. Run Locally

Because `demos/aurallision/` uses browser-native ES Module import maps, you can serve it directly with Firebase Hosting Emulator (no build step required):

```bash
cd demos/aurallision
npx -y firebase-tools@latest emulators:start --only hosting
```

Then open **`http://localhost:5000`** in your browser (or WebXR headset over HTTPS/tunnel).

> **Note:** On Windows PowerShell if `npx.ps1` is blocked by execution policy, use `npx.cmd -y firebase-tools@latest emulators:start --only hosting`.

### 3. Deploy to Firebase Hosting, Firestore & Auth

```bash
cd demos/aurallision
npx -y firebase-tools@latest deploy --only hosting,firestore,auth
```

---

## Controls & Shortcuts

- **Open / Close 3D XR Local WebAI Trainer:** `T` key, tap the always-visible **`+ Train`** pill on the bottom 3D XR HUD bar, tap **Train** inside the 3D menu, or say `"Open trainer"` (supports hands-free **`🎙 Speak Name`**, **`+ Face (5s)`**, **`+ Sound (3.5s)`**, **`+ Front Vid`**, and **`Who's Here?`**)
- **Expand / Collapse 3D Menu:** `M` key, or tap the offset bottom-center **Status Pill** / **`Menu ▴`** button in the XR scene
- **Pause / Resume Guardian:** `P` key, **Pause** button inside 3D menu, or say `"Aurallision pause"`
- **Toggle Quiet Shield:** `Q` key, **Quiet Shield** button inside 3D menu, or say `"Quiet mode"`
- **Ask / Speak Aloud:** Tap the 3D **Ask / Speak** input or **Phrases** button inside the expandable 3D menu
- **Dismiss Alert / Interrupt Speech:** `Space` or `Esc`, 3D **Dismiss** button, XR pinch/select, or say `"Stop"`
- **Open Setup & Key Vault:** `,` key or **Setup** button inside the 3D menu

---

## Implementation Status

- [x] Gherkin design specifications (`design/*.feature`)
- [x] GCP / Firebase project provisioned with Cloud Firestore (`us-central1`)
- [x] Google Sign-In Auth & strict per-UID `firestore.rules` deployed
- [x] Unified XR Blocks app shell & peripheral 3D Spatial HUD (`xr/aurallision-hud.js`)
- [x] Firebase Auth + Firestore API Key Vault & composable accessibility profile sync (`services/auth-vault.js`, `services/profile-config.js`)
- [x] Always-on sub-second Gemini Live Guardian pipeline with adaptive FPS, structured alerts, deduplication, and offline fail-safe (`services/gemini-live-guardian.js`)
- [x] Spatial stereo audio playback, urgency earcons, and mobile/WebXR haptics (`services/feedback-engine.js`)
- [x] Deployed to Firebase Hosting
- [ ] Run live end-to-end testing in browser / WebXR headset with Google Sign-In & Gemini API key
