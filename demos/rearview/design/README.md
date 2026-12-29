# Rearview — Pure WebXR & Browser USB Camera Spatial Mirror (XREAL Aura / ChromeXR + Firebase Hosting)

**Rearview** is a 100% client-side, standards-compliant **XR Blocks** WebXR application (`demos/rearview/`) hosted as a standalone static web app on a **net-new Firebase Hosting project** (`https://<project-id>.web.app`) and designed for **XREAL Aura** (Android XR optical see-through glasses running **ChromeXR**) as well as any WebXR-compliant headset or desktop browser. It accesses any standard **UVC-compliant (USB Video Class) USB-C camera or webcam** directly through native browser permission prompts (`navigator.mediaDevices.getUserMedia` + `enumerateDevices`) and XR Blocks' built-in camera stack (`xb.core.deviceCamera`) — with **zero proprietary protocols, zero companion apps, and zero custom backend relay servers**.

---

## Hardware Compatibility Notice: UBox E11 vs. Standard USB-C UVC Cameras

> [!IMPORTANT]
> **Why the Javiscam UBox E11 Cannot Be Queried Over USB-C by ChromeXR**
>
> - Our live Windows USB bus / `Win32_PnPEntity` / `Kernel-PnP` scan with the **Javiscam UBox E11** physically plugged into USB confirmed **zero USB device enumeration** at the hardware level.
> - The UBox E11 is a battery-powered proprietary Wi-Fi camera whose USB port is wired strictly to its 5V battery-charging circuit (`VBUS` + `GND` only, with `D+`/`D-` USB data pins physically unconnected and no USB Video Class firmware). Because it never signals on the USB data bus, **neither XREAL Aura, Android XR, ChromeXR, `getUserMedia()`, nor WebUSB can detect or query the UBox E11 over a USB-C cable**.
> - **Standards-Compliant Hardware Requirement:** To connect directly to the USB-C port on XREAL Aura (or any PC/XR device) and query the camera via standard ChromeXR browser prompts with zero proprietary software, use **any UVC-compliant (USB Video Class 1.1 / 1.5) USB-C camera or mini webcam** (plug-and-play USB cameras exposing USB Interface Class `0x0E`). Rearview works out of the box with any compliant UVC webcam.

---

## Why Firebase Hosting Fits XREAL Aura + USB-C Perfectly

1. **Frees XREAL Aura's Physical USB-C Port + Instant WebXR Secure Context:**
   - Both WebXR (`navigator.xr.requestSession('immersive-ar')`) and W3C Camera Capture (`navigator.mediaDevices.getUserMedia`) strictly mandate a trusted **HTTPS Secure Context** (or `localhost`).
   - Hosting Rearview on a dedicated **Firebase Hosting** site (`https://<project-id>.web.app`) provides automatic zero-config TLS/HTTPS over Wi-Fi, eliminating any need for a wired `adb reverse` USB cable to a dev PC — **leaving XREAL Aura's USB-C port 100% free for the external USB-C UVC camera**.
2. **Self-Contained Standalone Deployment (`demos/rearview/`):**
   - Following the repository convention in `demos/aurallision/`, `demos/rearview/` is completely self-contained (`"public": "."` in `firebase.json`) using a browser-native `<script type="importmap">` pinned to HTTPS ESM CDNs (`xrblocks`, `three@0.182.0`, `@pmndrs/uikit`, `troika-three-text`) so it never depends on parent `../../build/` files outside the Hosting directory.
   - Works entirely on the free **Firebase Spark plan** (static CDN hosting only — no Cloud Functions, Blaze billing, or database required).
3. **Git-Safe Project Configuration:**
   - Local `.firebaserc` and `firebase.json` are excluded via `demos/rearview/.gitignore`, while tracked `.firebaserc.example` and `firebase.json.example` templates configure `Permissions-Policy: camera=(self), xr-spatial-tracking=(self)`, `Cache-Control: no-cache, no-store, must-revalidate` (preventing stale ES module caching on glasses), and `hosting.ignore` rules excluding `design/**` and `tests/**` from public CDN uploads.

---

## Target Hardware & XR Blocks Integration Insights

1. **XREAL Aura (Android XR + ChromeXR) Optical Profile:**
   - **Optics:** Sony Micro-OLED optical see-through prism display (`1920 × 1200` per eye, `70°` diagonal FOV, up to `120 Hz`, 5-level electrochromic dimming).
   - **Additive See-Through Rendering:** On Micro-OLED optical see-through displays, pure black (`#000000`) emits zero light and renders completely transparent. Rearview keeps the entire viewport pure black/transparent outside the compact peripheral mirror and Jetpack Glimmer controls, preserving 100% unobstructed natural forward vision.
2. **XR Blocks `XRDeviceCamera` (`xb.core.deviceCamera`) Enhancements in App Layer:**
   - **Two-Stage Browser Permission & Re-Enumeration:** Chromium/ChromeXR redacts `MediaDeviceInfo.label` and external camera entries in `enumerateDevices()` _until_ the user grants the native browser camera prompt (`getUserMedia`). Rearview triggers the standard browser permission prompt, immediately re-enumerates `navigator.mediaDevices.enumerateDevices()`, and surfaces full USB camera names so external USB-C cameras are auto-selected over XREAL Aura's built-in front-facing world camera.
   - **USB-C Hot-Plug Lifecycle:** Subscribes to `navigator.mediaDevices.addEventListener('devicechange', ...)` and `MediaStreamTrack` `ended`/`mute` events so plugging or unplugging a USB-C webcam while wearing the glasses updates the camera selector and reconnects cleanly.
   - **Desktop Simulator Bypass:** Explicitly binds real enumerated `deviceId`s via `xb.core.deviceCamera.setDeviceId(deviceId)` so real USB webcams prompt and stream natively even when `SimulatorAddons.js` is loaded on desktop.

---

## Assumptions

1. **Net-New Firebase Hosting Deployment:** A new Firebase project will be created and linked locally to `demos/rearview/.firebaserc` (gitignored), serving Rearview as a static HTTPS web app at `https://<project-id>.web.app` (and locally via Firebase Hosting Emulator at `http://localhost:5000`).
2. **Standards-Compliant Camera:** The rear-facing camera plugged into the USB-C host port is a standard UVC-compliant webcam recognized by the host OS's Camera HAL (Android XR External Camera HAL / desktop UVC driver) and exposed to `navigator.mediaDevices`.
3. **Zero Proprietary Dependencies:** No Python relay server, no reverse-engineered P2P protocols, no vendor SDKs, and no cloud video ingestion services are used — camera frames stay 100% local in device GPU memory.

---

## Specification Summary

### 1. Objective

Build and deploy **Rearview** (`demos/rearview/`) on a net-new **Firebase Hosting** project as a pure client-side **XR Blocks** WebXR application that queries USB-connected UVC cameras via standard ChromeXR browser permission prompts and renders a low-latency, horizontally mirrored spatial rearview feed on **XREAL Aura** glasses and WebXR headsets.

### 2. Tech Stack

- **Runtime & Engine:** **XR Blocks** (`xrblocks` via self-contained ESM `importmap`), **Three.js** (`three@0.182.0`), WebXR Device API (`immersive-ar`).
- **Camera & Permissions:** Standard W3C **Media Capture and Streams API** (`navigator.mediaDevices.getUserMedia`, `enumerateDevices`, `devicechange`) integrated with `xb.core.deviceCamera` (`XRDeviceCamera`), `xb.VideoStream`, and `xb.VideoView`.
- **Hosting & Delivery:** **Firebase Hosting** (`npx -y firebase-tools@latest`, free Spark tier, automatic SSL/HTTPS, custom `Permissions-Policy` & `Cache-Control` headers, Preview Channels & Local Hosting Emulator).
- **Spatial UI:** Jetpack Glimmer high-contrast 3D UI primitives (`xb.SpatialPanel` + crisp white outlines / dark semi-opaque surfaces optimized for XREAL Aura's additive Micro-OLED prisms).
- **Testing & Tooling:** ESLint, Prettier, **Vitest** (`vitest.config.ts`), and Firebase Hosting Emulator.

### 3. Commands

```powershell
# Install workspace dependencies & run unit tests / formatter checks
npm install
npx vitest run demos/rearview/tests
npm run format:check

# Provision net-new Firebase project & bind locally inside demos/rearview/
cd demos/rearview
Copy-Item .firebaserc.example .firebaserc
Copy-Item firebase.json.example firebase.json
npx -y firebase-tools@latest projects:create <project-id> --display-name "Rearview XR"
npx -y firebase-tools@latest use <project-id> --non-interactive

# Run locally with Firebase Hosting Emulator (http://localhost:5000)
npx -y firebase-tools@latest emulators:start --only hosting

# Optional: Deploy to a temporary HTTPS preview channel before live promotion
npx -y firebase-tools@latest hosting:channel:deploy preview --expires 7d

# Deploy live to Firebase Hosting (https://<project-id>.web.app)
npx -y firebase-tools@latest deploy --only hosting --non-interactive
```

### 4. Project Structure

```text
demos/rearview/
├── design/                                                   # Living specs & plan (excluded from CDN deploy)
│   ├── README.md                                             # Spec, USB UVC & Firebase Hosting overview
│   ├── implementation_plan.md                                # Architecture & phased task breakdown
│   ├── 01_usb_camera_discovery_and_browser_permissions.feature # Browser prompt, enumerateDevices & hot-plug
│   ├── 02_xreal_aura_optical_hud_and_rearview_mirror.feature # 70° FOV visor mirror, optical flip & world pin
│   ├── 03_stream_health_safety_and_handsfree_controls.feature# Freeze guardrail, track disconnect & shutter
│   └── 04_firebase_hosting_and_project_provisioning.feature  # Net-new Firebase project, headers & deploy flow
├── .gitignore                                                # Excludes local .firebaserc, firebase.json, .firebase/
├── .firebaserc.example                                       # Template for local Firebase project alias binding
├── firebase.json.example                                     # Template for Hosting public root, headers & ignores
├── index.html                                                # Standalone entry page + CDN ESM importmap
├── styles.css                                                # Pre-XR permission banner & MediaDevices inspector
├── main.js                                                   # XR Blocks bootstrap & RearviewApp controller
├── services/
│   ├── usb-camera-manager.js                                 # Permission prompt, post-grant re-enum & hot-plug
│   └── stream-health-monitor.js                              # requestVideoFrameCallback / currentTime watchdog
├── xr/
│   ├── rearview-mirror-view.js                               # VideoView + mirror UV flip, 90° rotate & contrast
│   └── rearview-hud.js                                       # XREAL Aura Glimmer visor dock, world pin & menu
└── tests/                                                    # Vitest unit tests (excluded from CDN deploy)
    ├── usb-camera-manager.test.js                            # USB UVC selection heuristics & hot-plug unit tests
    └── stream-health-monitor.test.js                         # >500ms frozen-frame & orientation math unit tests
```

### 5. Code Style

Follow XR Blocks ES module conventions (`2-space` indentation, single quotes, JSDoc types, `xb.Script` lifecycle methods):

```javascript
import * as xb from 'xrblocks';

export class UsbCameraManager {
  /**
   * Requests browser camera permission, refreshes full USB device labels,
   * and selects the preferred external USB UVC camera via XRDeviceCamera.
   * @param {xb.XRDeviceCamera} deviceCamera
   */
  async requestAndSelectUsbCamera(deviceCamera) {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const videoInputs = devices.filter((d) => d.kind === 'videoinput');
    const externalUsb = videoInputs.find((d) =>
      /usb|uvc|external|webcam/i.test(d.label)
    );
    if (externalUsb) {
      await deviceCamera.setDeviceId(externalUsb.deviceId);
    }
    return videoInputs;
  }
}
```

### 6. Testing Strategy

- **Unit Tests (`Vitest`):** Mock `navigator.mediaDevices` (`getUserMedia`, `enumerateDevices`, `devicechange`) and `HTMLVideoElement` frame callbacks to verify post-permission USB re-enumeration, hot-plug/unplug resilience, `500 ms` frozen-frame detection, and UV mirror/rotation transforms.
- **Firebase Hosting Emulator Verification:** Validate standalone CDN `importmap` resolution, `Permissions-Policy` & `Cache-Control` headers, and real desktop USB webcam capture at `http://localhost:5000` before deploying.
- **Live HTTPS XREAL Aura Verification:** Open `https://<project-id>.web.app` in ChromeXR on XREAL Aura over Wi-Fi with a UVC USB-C camera plugged into the USB-C port.

### 7. Boundaries

- **Always do:**
  - Keep local `.firebaserc` and `firebase.json` gitignored (matching `demos/aurallision/`) and commit only `.firebaserc.example` and `firebase.json.example`.
  - Use `npx -y firebase-tools@latest` (or Firebase MCP tools) for Firebase CLI operations.
  - Use only W3C-standard browser APIs (`navigator.mediaDevices`, WebXR) and self-contained CDN ES module imports so `demos/rearview/` deploys standalone without external build folders.
  - Keep the central 60% of XREAL Aura's `70°` FOV clear and pure-black/transparent (`#000000`) in Visor Mode, flag frozen frames within `500 ms`, and call `track.stop()` on Privacy Shutter.
- **Ask first:**
  - Before creating the net-new Firebase project on your Google/Firebase account (to confirm the exact desired `<project-id>` and account).
  - Before modifying shared XR Blocks core library files under `src/` or adding npm dependencies.
- **Never do:**
  - Never commit hardcoded Firebase Project IDs, API keys, or `.firebaserc` / `firebase.json` to Git.
  - Never publish `design/**` or `tests/**` to public Firebase Hosting (`hosting.ignore` must exclude them).
  - Never introduce proprietary camera protocols, companion apps, or video-streaming backend servers.

---

## Success Criteria

- [ ] **Standalone Firebase Hosting Live HTTPS URL:** Rearview deploys cleanly from `demos/rearview/` to a net-new Firebase project (`https://<project-id>.web.app`) with valid SSL, `Permissions-Policy: camera=(self), xr-spatial-tracking=(self)`, and zero parent-folder dependencies.
- [ ] **Git-Clean Project Isolation:** `git status` confirms `.firebaserc` and `firebase.json` remain untracked while `.example` templates document setup cleanly.
- [ ] **Native Browser Prompt & USB Selection:** Opening the hosted HTTPS URL triggers ChromeXR's standard camera permission prompt, unlocks full `enumerateDevices()` USB labels, and prioritizes external USB-C UVC cameras over internal cameras.
- [ ] **Zero-Server Direct Playback & Hot-Plug:** Live USB camera video streams directly into `xb.VideoView` at native frame rate (`30–60 fps`) with `< 50 ms` local GPU latency and recovers cleanly across `devicechange` hot-plug events.
- [ ] **XREAL Aura Optical Ergonomics & 500 ms Freeze Guardrail:** Horizontal mirror flip defaults to `ON`, 90° rotation compensates for physical mount angle, central 60% FOV stays completely unobstructed, frozen/unplugged feeds trigger an alert within `500 ms`, and Privacy Shutter stops hardware `MediaStreamTrack`s immediately.

---

## Specification & Plan Index

1. [01_usb_camera_discovery_and_browser_permissions.feature](./01_usb_camera_discovery_and_browser_permissions.feature) — Standard browser camera permission prompt over HTTPS, post-grant `enumerateDevices()` USB identification, camera switcher, hot-plug detection, and non-UVC / Android HAL diagnostics.
2. [02_xreal_aura_optical_hud_and_rearview_mirror.feature](./02_xreal_aura_optical_hud_and_rearview_mirror.feature) — XREAL Aura `70°` Micro-OLED optical see-through HUD, peripheral Visor Dock slots, World-Anchored panel mode, optical horizontal mirror flip, and brightness/contrast controls.
3. [03_stream_health_safety_and_handsfree_controls.feature](./03_stream_health_safety_and_handsfree_controls.feature) — `500 ms` frozen-frame watchdog, USB unplug handling, hands-free 3D Glimmer menu, hardware-releasing Privacy Shutter, and reduced-motion accessibility.
4. [04_firebase_hosting_and_project_provisioning.feature](./04_firebase_hosting_and_project_provisioning.feature) — Net-new Firebase project provisioning, gitignored config templates, standalone ESM CDN `importmap`, `Permissions-Policy` & `Cache-Control` headers, and Hosting Emulator / live deploy workflow.
5. [implementation_plan.md](./implementation_plan.md) — Pure client-side XR Blocks + Firebase Hosting architecture, 6 vertical-slice tasks, verification checkpoints, risks, and open questions.
