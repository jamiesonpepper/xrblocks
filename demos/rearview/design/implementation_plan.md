# Implementation Plan: Rearview (Pure WebXR + USB UVC Camera on XREAL Aura / ChromeXR + Firebase Hosting)

## Overview

This plan outlines a **100% standards-compliant, pure client-side WebXR architecture** for **Rearview** (`demos/rearview/`) built on **XR Blocks** and deployed as a standalone static HTTPS site on a **net-new Firebase Hosting project** (`https://<project-id>.web.app`). Serving Rearview wirelessly over Firebase Hosting's automatic HTTPS Secure Context satisfies ChromeXR's security requirements for both WebXR (`immersive-ar`) and `navigator.mediaDevices.getUserMedia()` while leaving **XREAL Aura's physical USB-C port completely free for the external UVC-compliant USB-C camera** — with **zero proprietary protocols, zero companion apps, and zero custom backend servers**.

---

## Architecture Overview

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│           Firebase Hosting CDN (Net-New Firebase Project — Spark Tier)       │
│                                                                              │
│  • URL: https://<project-id>.web.app (Zero-config TLS/HTTPS Secure Context)  │
│  • Root: demos/rearview/ ("public": ".", standalone CDN ES Module importmap) │
│  • Headers: Permissions-Policy: camera=(self), xr-spatial-tracking=(self)    │
│             Cache-Control: no-cache, no-store, must-revalidate               │
│  • Git Hygiene: .firebaserc & firebase.json gitignored (.example templates)  │
└──────────────────────────────────────┬───────────────────────────────────────┘
                                       │ (HTTPS over Wi-Fi — Frees USB-C Port!)
                                       ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│      XREAL Aura (ChromeXR) + USB-C UVC Camera (USB Video Class 0x0E)         │
│                                                                              │
│  • Standard USB-C UVC Webcam plugged directly into XREAL Aura USB-C port     │
│  • Android XR Camera2 External Camera HAL / Desktop OS UVC Driver            │
│  • Browser Native Permission Prompt: navigator.mediaDevices.getUserMedia()   │
│  • Post-Grant Full Hardware Discovery: navigator.mediaDevices.enumerateDevices│
│  • Hot-Plug Detection: navigator.mediaDevices 'devicechange' + track 'ended' │
└──────────────────────────────────────┬───────────────────────────────────────┘
                                       │ (100% Local GPU MediaStream — <50ms)
                                       ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│             Pure Client-Side XR Blocks Application (demos/rearview/)         │
│                                                                              │
│  ┌─────────────────────────────────┐   ┌──────────────────────────────────┐  │
│  │ UsbCameraManager                │   │ StreamHealthMonitor (Safety)     │  │
│  │ • Two-stage prompt + re-enum    │   │ • requestVideoFrameCallback +    │  │
│  │ • Auto-prioritizes external USB │   │   currentTime advancement check  │  │
│  │   over internal world/front cam │   │ • >500ms => STALE / FROZEN alert │  │
│  │ • OverconstrainedError fallback │   │ • Track mute / USB unplug handler│  │
│  │ • Binds xb.core.deviceCamera    │   │ • True hardware track.stop()     │  │
│  └────────────────┬────────────────┘   └─────────────────┬────────────────┘  │
│                   ▼                                      ▼                   │
│  ┌────────────────────────────────────────────────────────────────────────┐  │
│  │ RearviewMirrorView & XREAL Aura Jetpack Glimmer Spatial HUD            │  │
│  │ • Pure #000000 transparent surround (0 light emission on Micro-OLED)   │  │
│  │ • Optical Horizontal Mirror Flip (Default ON: Left-behind = Left-side) │  │
│  │ • 90° Rotation Steps (0°/90°/180°/270°) + Daylight Contrast Boost      │  │
│  │ • 70° FOV Peripheral Visor Slots (Central 60% sightline always clear)  │  │
│  │ • 6DoF World-Anchored SpatialPanel Mode + Collapsible 3D Glimmer Menu  │  │
│  └────────────────────────────────────────────────────────────────────────┘  │
└──────────────────────────────────────────────────────────────────────────────┘
```

---

## Architecture Decisions

> [!IMPORTANT]
> **Hosting Decision: Standalone Static Firebase Hosting in a Net-New Project**
>
> - **Eliminates USB-C Port Contention & TLS Hassles:** Hosting on Firebase (`https://<project-id>.web.app`) gives ChromeXR on XREAL Aura a globally trusted HTTPS Secure Context over Wi-Fi, so you never have to tether XREAL Aura to a computer via USB `adb reverse` — keeping the physical USB-C port dedicated to your external USB-C webcam.
> - **Self-Contained `demos/rearview/` Root (`"public": "."`):** Matching the `demos/aurallision/` pattern in this repo, `demos/rearview/index.html` uses a browser-native `<script type="importmap">` pointing to pinned HTTPS ESM CDNs (`xrblocks`, `xrblocks/addons/`, `three@0.182.0`, `@pmndrs/uikit`, `troika-three-text`) rather than `../../build/xrblocks.js`, allowing direct static deployment with zero bundler build step and free Spark-plan compatibility.
> - **Security, Permissions-Policy & Cache Hygiene:** `firebase.json.example` sets `Permissions-Policy: camera=(self), xr-spatial-tracking=(self)`, `Cache-Control: no-cache, no-store, must-revalidate` on `.html/.js/.css` assets, and `hosting.ignore` rules excluding `design/**`, `tests/**`, `README.md`, and config templates from CDN upload. Local `.firebaserc` and `firebase.json` are gitignored so your project ID is never committed to public git history.

> [!IMPORTANT]
> **Hardware Decision: Pure USB Video Class (UVC) Only — No Proprietary Bridges**
>
> - All proprietary protocols, cloud APIs, and local relay servers are excluded. Camera video never leaves the device.
> - Because our live USB hardware scan confirmed the **Javiscam UBox E11** has a charge-only USB port (`5V`/`GND` only, no `D+`/`D-` data pins or UVC descriptors), it cannot be queried over USB by any OS or browser. Rearview targets **any standard UVC-compliant USB-C webcam / wearable mini camera**, and surfaces a clear in-app diagnostic if only internal cameras enumerate.

> [!NOTE]
> **XR Blocks `XRDeviceCamera` Integration: Two-Stage Browser Prompt & Post-Grant Re-Enumeration**
>
> - Inspection of `src/camera/XRDeviceCamera.ts` revealed three behaviors we handle cleanly in `UsbCameraManager`:
>   1. **Unlocking USB Labels:** ChromeXR hides device labels (`label: ""`) before `getUserMedia` permission is granted. `UsbCameraManager` awaits the initial browser prompt, immediately re-runs `navigator.mediaDevices.enumerateDevices()`, and syncs `xb.core.deviceCamera` so external USB cameras are identifiable by name.
>   2. **External USB Auto-Selection:** Default `facingMode: 'environment'` selects XREAL Aura's forward-facing world camera (or `SimulatorCamera` on desktop). Once labels are unlocked, `UsbCameraManager` prioritizes external USB/UVC labels (and remembers the user's choice in `localStorage`) via `deviceCamera.setDeviceId(usbDeviceId)`.
>   3. **Hot-Plug & Graceful Constraint Fallback:** Listens to `navigator.mediaDevices` `devicechange` events and retries `OverconstrainedError` automatically so compact USB cameras with non-standard resolutions always connect.

> [!TIP]
> **XREAL Aura Optical See-Through Tuning (`1920×1200` Micro-OLED, `70°` FOV)**
>
> - On XREAL Aura's Sony Micro-OLED prism optics, `#000000` pixels emit zero photons (100% transparent). Rearview leaves the entire central 60% forward sightline empty and renders only the compact peripheral mirror and crisp white-outlined Jetpack Glimmer HUD controls within a `70°` diagonal FOV frustum.

> [!WARNING]
> **Safety & Privacy Guardrails: `500 ms` Frame Watchdog & Hardware `track.stop()`**
>
> - `StreamHealthMonitor` uses `video.requestVideoFrameCallback()` (with `currentTime` fallback) to detect hung USB buses within `500 ms`, immediately desaturating the frozen frame with a `"FROZEN / CHECK USB"` border.
> - Engaging **Privacy Shutter** calls `track.stop()` on the underlying `MediaStreamTrack`, powering down the USB camera's hardware sensor and activity LED until resumed.

---

## Dependency Graph

```text
Task 1 (Firebase Hosting Templates + .gitignore + Standalone Scaffold)
  │
  ├──► Task 2 (StreamHealthMonitor + Mirror UV/Rotation Math + Vitest Tests)
  │       │
  │       ├──► Task 3 (UsbCameraManager: Browser Prompt, Re-Enum, Hot-Plug & Vitest Tests)
  │       │       │
  │       └──► Task 4 (RearviewMirrorView: Flip, 90° Rotate, Contrast & Stale Shader)
  │               │
  │               └──► Task 5 (XREAL Aura 70° Visor HUD, World-Pin Panel & App Assembly)
  │                       │
  └───────────────────────┴──► Task 6 (Provision Net-New Firebase Project, Emulator Verify & Deploy)
```

---

## Task List

### Phase 1: Firebase Hosting Scaffold & Core Camera/Safety Services

#### Task 1: Create Standalone Firebase Hosting Templates & Git Hygiene in `demos/rearview/`

**Description:** Set up `demos/rearview/.gitignore`, `demos/rearview/.firebaserc.example`, and `demos/rearview/firebase.json.example` configured for standalone static deployment (`"public": "."`, `cleanUrls: true`, `Permissions-Policy: camera=(self), xr-spatial-tracking=(self)`, `Cache-Control: no-cache, no-store, must-revalidate` for `.html/.js/.css`, and `hosting.ignore` excluding `design/**`, `tests/**`, `README.md`, and config templates).

**Acceptance criteria:**

- [ ] `demos/rearview/.gitignore` excludes `.firebaserc`, `firebase.json`, `.firebase/`, and `firebase-debug*.log`.
- [ ] `firebase.json.example` includes explicit `Permissions-Policy`, `Cache-Control`, `X-Content-Type-Options`, `Referrer-Policy`, and `ignore` globs keeping `design/**` and `tests/**` off the public CDN.
- [ ] JSON templates validate cleanly with Prettier.

**Verification:**

- [ ] `npx prettier --check "demos/rearview/*.example"` passes.
- [ ] Copying `.example` files locally shows zero tracked secrets or `.firebaserc`/`firebase.json` entries in `git status`.

**Dependencies:** None

**Files likely touched:**

- `demos/rearview/.gitignore`
- `demos/rearview/.firebaserc.example`
- `demos/rearview/firebase.json.example`

**Estimated scope:** Small (3 files)

---

#### Task 2: Implement `StreamHealthMonitor` & Optical Orientation Math with Unit Tests

**Description:** Build `demos/rearview/services/stream-health-monitor.js` to track live frame delivery (`requestVideoFrameCallback` + `video.currentTime` fallback + `MediaStreamTrack` `ended`/`mute` signals) across states (`IDLE`, `PROMPTING`, `LIVE`, `STALE` at `> 500 ms`, `DISCONNECTED`, `SHUTTER_PAUSED`), plus pure UV transform helpers for horizontal mirror (`MIRROR` vs `RAW`) and `0°/90°/180°/270°` physical mount rotation.

**Acceptance criteria:**

- [ ] Transitions to `STALE` within `500 ms` when video frame callbacks stop advancing while track is live, and transitions to `DISCONNECTED` immediately when `track.readyState === 'ended'`.
- [ ] Computes exact UV offset/repeat/rotation and swapped aspect ratios (`90°`/`270°`) for all 8 mirror + rotation combinations.
- [ ] 100% unit-tested in Vitest without requiring a physical headset.

**Verification:**

- [ ] Tests pass: `npx vitest run demos/rearview/tests/stream-health-monitor.test.js`

**Dependencies:** None

**Files likely touched:**

- `demos/rearview/services/stream-health-monitor.js`
- `demos/rearview/tests/stream-health-monitor.test.js`

**Estimated scope:** Small (2 files)

---

#### Task 3: Build `UsbCameraManager` for Browser Permission Prompts, USB Prioritization & Hot-Plug

**Description:** Implement `demos/rearview/services/usb-camera-manager.js` wrapping `navigator.mediaDevices` and XR Blocks' `xb.core.deviceCamera`:

- Triggers standard browser permission prompt (`getUserMedia`), handles `NotAllowedError` / `NotReadableError` / `OverconstrainedError` (automatic unconstrained retry), and re-enumerates `enumerateDevices()` post-grant to unlock full USB hardware labels.
- Auto-selects external USB/UVC cameras over internal world/front cameras or synthetic `SimulatorCamera`, persists user preference by label in `localStorage`, and listens to `devicechange` for live USB-C hot-plugging and hardware-releasing Privacy Shutter (`track.stop()` + resume).

**Acceptance criteria:**

- [ ] Re-enumerates devices after initial `getUserMedia` grant and selects external USB/UVC camera via `deviceId: {exact: id}`.
- [ ] Retries automatically without resolution constraints if a compact UVC camera throws `OverconstrainedError`.
- [ ] Fires clean state updates on `devicechange` hot-plug/unplug and fully stops `MediaStreamTrack`s when Privacy Shutter is engaged.

**Verification:**

- [ ] Tests pass: `npx vitest run demos/rearview/tests/usb-camera-manager.test.js`

**Dependencies:** Task 2

**Files likely touched:**

- `demos/rearview/services/usb-camera-manager.js`
- `demos/rearview/tests/usb-camera-manager.test.js`

**Estimated scope:** Small (2 files)

---

### Checkpoint 1: Hosting Config & Core Services Ready

- [ ] `npx vitest run demos/rearview/tests` passes with zero errors.
- [ ] Hosting configuration templates and `.gitignore` verified.

---

### Phase 2: XREAL Aura Spatial Mirror, Glimmer HUD & Standalone Web App

#### Task 4: Implement `RearviewMirrorView` (Optical Mirror Shader, 90° Mount Rotation, Daylight Boost & Stale Overlay)

**Description:** Create `demos/rearview/xr/rearview-mirror-view.js` extending `xb.VideoView` (incorporating anisotropic mipmap `textureGrad` sharpening):

- GPU fragment shader uniforms for instant horizontal mirror (`uMirror = true` default), `0°/90°/180°/270°` UV rotation, optional curved geometry, **Daylight Contrast Boost** for bright ambient lighting on optical see-through lenses, and desaturated high-contrast visual dimming when `StreamHealthMonitor` reports `STALE` or `DISCONNECTED`.

**Acceptance criteria:**

- [ ] Defaults to horizontally mirrored view (`MIRROR`) and flips/rotates instantaneously with zero stream interruption.
- [ ] Preserves true video aspect ratio across both landscape (`0°/180°`) and portrait (`90°/270°`) mount rotations.
- [ ] Applies unmistakable visual desaturation when marked `STALE` so frozen frames cannot look live.

**Verification:**

- [ ] Visual verification in browser simulator across all mirror, rotation, curvature, contrast, and stale states.

**Dependencies:** Task 2

**Files likely touched:**

- `demos/rearview/xr/rearview-mirror-view.js`

**Estimated scope:** Small (1 file)

---

#### Task 5: Build XREAL Aura `70°` FOV Visor HUD, Standalone CDN `index.html` & Pre-XR USB Inspector

**Description:** Build `demos/rearview/xr/rearview-hud.js`, `index.html` (with self-contained HTTPS ESM CDN `importmap` for standalone Firebase Hosting), `styles.css`, `main.js`, and `README.md`:

- **Visor Dock Mode:** 4 peripheral slots (`Top-Center`, `Top-Left`, `Top-Right`, `Bottom-Right`) strictly outside the central 60% forward FOV safe zone with pure `#000000` / alpha `0` surround, smooth lazy-follow head damping, and optional Glance-to-Expand (`< 0.35 m` pointer/gaze proximity + `600 ms` hysteresis).
- **World-Pin Mode:** Detachable 6DoF `xb.SpatialPanel` draggable anywhere in room space + 1-pinch `Recall to Visor`.
- **Collapsible 3D Glimmer Menu (`Menu ▴`):** Hands-free pinch/ray/keyboard buttons for `Switch Camera`, `Mirror / Raw`, `Rotate 90°`, `Visor Slot / World Pin`, `Size / Daylight Boost`, and `Privacy Shutter`, plus pre-XR **"Connect USB Camera"** gesture button and live **MediaDevices Inspector**.

**Acceptance criteria:**

- [ ] Runs 100% standalone from `demos/rearview/` with zero references to `../../build/` outside the Hosting directory.
- [ ] Viewport surround is pure `#000000` / alpha `0` (zero additive light spill on XREAL Aura) and central 60% FOV is unobstructed across all Visor slots.

**Verification:**

- [ ] `npx vitest run demos/rearview/tests` and `npm run format:check` pass.
- [ ] Serve via local Firebase Hosting Emulator (`http://localhost:5000`) and verify zero 404s, clean ESM importmap loading, live USB camera prompt, switching, mirror flip, rotation, and Privacy Shutter.

**Dependencies:** Task 1, Task 3, Task 4

**Files likely touched:**

- `demos/rearview/index.html`
- `demos/rearview/styles.css`
- `demos/rearview/main.js`
- `demos/rearview/xr/rearview-hud.js`
- `demos/rearview/README.md`

**Estimated scope:** Medium (5 files)

---

### Phase 3: Net-New Firebase Project Provisioning & Live HTTPS Deployment

#### Task 6: Provision Net-New Firebase Project, Verify in Hosting Emulator & Deploy Live HTTPS Site

**Description:** Using Firebase MCP / `npx -y firebase-tools@latest`, check Firebase authentication, create the user-approved net-new Firebase project (`projects:create <project-id>`), hydrate local gitignored `demos/rearview/.firebaserc` and `demos/rearview/firebase.json`, test via Firebase Hosting Emulator (`http://localhost:5000`), and deploy live to Firebase Hosting (`npx -y firebase-tools@latest deploy --only hosting`).

**Acceptance criteria:**

- [ ] Net-new Firebase project is created and bound locally in gitignored `demos/rearview/.firebaserc`.
- [ ] `npx -y firebase-tools@latest deploy --only hosting` succeeds and publishes Rearview at `https://<project-id>.web.app` (excluding `design/**` and `tests/**`).
- [ ] Live HTTPS response includes `Permissions-Policy: camera=(self), xr-spatial-tracking=(self)` and `Cache-Control: no-cache, no-store, must-revalidate`, and `git status` shows zero untracked/leaked Firebase project files.

**Verification:**

- [ ] Live HTTPS site loads cleanly with zero console or network errors and triggers the standard browser camera permission prompt.
- [ ] `git status` confirms `.firebaserc`, `firebase.json`, and `.firebase/` are properly ignored.

**Dependencies:** Task 5

**Files likely touched:**

- `demos/rearview/.firebaserc` _(local only — gitignored)_
- `demos/rearview/firebase.json` _(local only — gitignored)_

**Estimated scope:** Small (local gitignored config + remote Hosting deploy)

---

### Checkpoint 2: Live on Firebase Hosting & Ready for XREAL Aura

- [ ] `https://<project-id>.web.app` is live over trusted HTTPS, pure client-side XR Blocks loads cleanly, and all unit tests pass.

---

## Risks and Mitigations

| Risk                                                                                                       | Impact | Mitigation                                                                                                                                                                                                              |
| :--------------------------------------------------------------------------------------------------------- | :----- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Parent workspace files (`../../build/xrblocks.js`) are outside `demos/rearview/` Firebase Hosting root** | High   | Use a self-contained browser `<script type="importmap">` pinned to HTTPS ESM CDNs (`jsdelivr` / `esm.sh`) matching `demos/aurallision/index.html`, verified in `firebase emulators:start --only hosting` before deploy. |
| **Desired Firebase `<project-id>` already taken globally on GCP/Firebase**                                 | Low    | Confirm desired `<project-id>` (6–30 lowercase letters/digits/hyphens) with user before running `projects:create`, and append a suffix if globally claimed.                                                             |
| **Stale ES modules cached by ChromeXR while iterating on glasses**                                         | Medium | Serve `Cache-Control: no-cache, no-store, must-revalidate` on `**/*.@(html                                                                                                                                              | js  | css)`in`firebase.json` plus cache-busted query strings on local CSS/JS entrypoints. |
| **Non-UVC USB cameras (e.g., Javiscam UBox E11) have charge-only USB ports with no `D+`/`D-` data lines**  | High   | Require standard UVC-compliant USB-C camera hardware; surface an in-app diagnostic when only internal cameras enumerate.                                                                                                |
| **Android XR / ChromeXR `ExternalCameraProvider` HAL availability on XREAL Aura Compute Puck USB-C port**  | High   | Include a live **MediaDevices Inspector** on the page so you can verify immediately on the hosted HTTPS URL which `videoinput` devices ChromeXR exposes when plugging into the Puck.                                    |

---

## Open Questions for Review

1. **Firebase Project ID:** What globally-unique Firebase Project ID (6–30 lowercase characters, digits, and hyphens — e.g., `xrblocks-rearview` or `xreal-aura-rearview`) and display name would you like me to use when creating the net-new Firebase project?
2. **Default Visor Slot on XREAL Aura:** Should the spatial rearview mirror default to **Top-Center** (overhead automotive style) or **Top-Right / Top-Left** peripheral corner within XREAL Aura's `70°` FOV?
3. **Ready to Implement & Deploy:** Once you confirm those two preferences, I can proceed directly through Tasks 1–6 and deploy the live HTTPS site!
