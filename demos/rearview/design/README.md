# Rearview — Pure WebXR & Browser USB Camera Spatial Mirror (XREAL Aura / ChromeXR)

**Rearview** is a 100% client-side, standards-compliant **XR Blocks** WebXR application (`demos/rearview/`) designed for **XREAL Aura** (Android XR optical see-through glasses running **ChromeXR**) and any WebXR-compliant headset or desktop browser. It accesses any standard **UVC-compliant (USB Video Class) USB-C camera or webcam** directly through native browser permission prompts (`navigator.mediaDevices.getUserMedia` + `enumerateDevices`) and XR Blocks' built-in camera stack (`xb.core.deviceCamera`) — with **zero proprietary protocols, zero companion apps, and zero backend relay servers**.

---

## Hardware Compatibility Notice: UBox E11 vs. Standard USB-C UVC Cameras

> [!IMPORTANT]
> **Why the Javiscam UBox E11 Cannot Be Queried Over USB-C by ChromeXR**
>
> - Our live Windows USB bus / `Win32_PnPEntity` / `Kernel-PnP` scan with the **Javiscam UBox E11** physically plugged into USB confirmed **zero USB device enumeration** at the hardware level.
> - The UBox E11 is a battery-powered proprietary Wi-Fi camera whose USB port is wired strictly to its 5V battery-charging circuit (`VBUS` + `GND` only, with `D+`/`D-` USB data pins physically unconnected and no USB Video Class firmware). Because it never signals on the USB data bus, **neither XREAL Aura, Android XR, ChromeXR, `getUserMedia()`, nor WebUSB can detect or query the UBox E11 over a USB-C cable**.
> - **Standards-Compliant Hardware Requirement:** To connect directly to the USB-C port on XREAL Aura (or any PC/XR device) and query the camera via standard ChromeXR browser prompts with zero proprietary software, use **any UVC-compliant (USB Video Class 1.1 / 1.5) USB-C camera or mini webcam** (plug-and-play USB cameras exposing USB Interface Class `0x0E`). Rearview works out of the box with any compliant UVC webcam.

---

## Target Hardware & XR Blocks Integration Insights

1. **XREAL Aura (Android XR + ChromeXR) Optical Profile:**
   - **Optics:** Sony Micro-OLED optical see-through prism display (`1920 × 1200` per eye, `70°` diagonal FOV, up to `120 Hz`, 5-level electrochromic dimming).
   - **Additive See-Through Rendering:** On Micro-OLED optical see-through displays, pure black (`#000000`) emits zero light and renders completely transparent. Rearview keeps the entire viewport pure black/transparent outside the compact peripheral mirror and Jetpack Glimmer controls, preserving 100% unobstructed natural forward vision.
2. **XR Blocks `XRDeviceCamera` (`xb.core.deviceCamera`) Enhancements Required in App Layer:**
   - **Two-Stage Browser Permission & Re-Enumeration:** Chromium/ChromeXR redacts `MediaDeviceInfo.label` and external camera entries in `enumerateDevices()` _until_ the user grants the native browser camera prompt (`getUserMedia`). Rearview triggers the standard browser permission prompt via XR Blocks, immediately re-enumerates `navigator.mediaDevices.enumerateDevices()`, and surfaces full USB camera names so external USB-C cameras can be auto-selected over XREAL Aura's built-in front-facing world camera.
   - **USB-C Hot-Plug Lifecycle:** Subscribes to `navigator.mediaDevices.addEventListener('devicechange', ...)` and `MediaStreamTrack` `ended`/`mute` events so plugging or unplugging a USB-C webcam while wearing the glasses updates the camera selector and reconnects cleanly.
   - **Desktop Simulator Bypass:** When `SimulatorAddons.js` is active on desktop, `XRDeviceCamera` defaults `facingMode: 'environment'` to the synthetic 3D `SimulatorCamera`. Rearview explicitly binds real enumerated `deviceId`s via `xb.core.deviceCamera.setDeviceId(deviceId)` so real USB webcams prompt and stream natively during desktop development too.

---

## Assumptions

1. **Pure Static Web App:** Rearview runs entirely in the browser (ChromeXR on XREAL Aura, WebXR headset browsers, or desktop Chrome) served over HTTPS or `localhost` (required by W3C specs for both `navigator.mediaDevices.getUserMedia` and `navigator.xr.requestSession('immersive-ar')`).
2. **Standards-Compliant Camera:** The rear-facing camera plugged into the USB-C host port is a standard UVC-compliant webcam recognized by the host OS's Camera HAL (e.g., Android XR External Camera HAL / desktop UVC driver) and exposed to `navigator.mediaDevices`.
3. **Zero Proprietary Dependencies:** No Python relay server, no reverse-engineered P2P protocols, no vendor SDKs, and no cloud services are used.

---

## Specification Summary

### 1. Objective

Build **Rearview** (`demos/rearview/`), a pure client-side **XR Blocks** WebXR application that queries USB-connected UVC cameras via standard ChromeXR browser permission prompts and renders a low-latency, horizontally mirrored spatial rearview feed in a peripheral visor dock or draggable 3D spatial panel on **XREAL Aura** glasses and WebXR headsets.

### 2. Tech Stack

- **Runtime & Engine:** **XR Blocks** (`xrblocks`), **Three.js** (`three`), WebXR Device API (`immersive-ar`).
- **Camera & Permissions:** Standard W3C **Media Capture and Streams API** (`navigator.mediaDevices.getUserMedia`, `enumerateDevices`, `devicechange`) integrated with `xb.core.deviceCamera` (`XRDeviceCamera`), `xb.VideoStream`, and `xb.VideoView`.
- **Spatial UI:** Jetpack Glimmer high-contrast 3D UI primitives (`xb.SpatialPanel` + crisp white outlines / dark semi-opaque surfaces optimized for XREAL Aura's additive Micro-OLED prisms).
- **Testing & Tooling:** Vite / Rollup workspace build, ESLint, Prettier, and **Vitest** (`vitest.config.ts`).

### 3. Commands

```powershell
# Install workspace dependencies & build XR Blocks core bundle
npm install
npm run build

# Run unit tests (Vitest)
npx vitest run demos/rearview/tests

# Run linter & formatting check
npm run lint

# Start local HTTPS / localhost dev server for ChromeXR & desktop testing
npm start
```

### 4. Project Structure

```text
demos/rearview/
├── design/                                                   # Living specs & plan
│   ├── README.md                                             # Spec & USB UVC hardware findings
│   ├── implementation_plan.md                                # Pure WebXR architecture & task breakdown
│   ├── 01_usb_camera_discovery_and_browser_permissions.feature # Browser prompt, enumerateDevices & hot-plug
│   ├── 02_xreal_aura_optical_hud_and_rearview_mirror.feature # 70° FOV visor mirror, optical flip & world pin
│   └── 03_stream_health_safety_and_handsfree_controls.feature# Freeze guardrail, track disconnect & shutter
├── index.html                                                # Unified XR Blocks entry page & importmap
├── styles.css                                                # Pre-XR permission banner & camera picker bar
├── main.js                                                   # XR Blocks bootstrap & RearviewApp script
├── services/
│   ├── usb-camera-manager.js                                 # Permission prompt, post-grant re-enum & hot-plug
│   └── stream-health-monitor.js                              # requestVideoFrameCallback / currentTime watchdog
├── xr/
│   ├── rearview-mirror-view.js                               # VideoView + mirror UV flip, 90° rotate & contrast
│   └── rearview-hud.js                                       # XREAL Aura Glimmer visor dock, world pin & menu
└── tests/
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

- **Unit Tests (`Vitest`):** Mock `navigator.mediaDevices` (`getUserMedia`, `enumerateDevices`, `devicechange`) and `HTMLVideoElement` frame callbacks to verify:
  - Post-permission device re-enumeration and external USB label prioritization over built-in world/front cameras.
  - USB hot-plug (`devicechange`) and unplug (`track.onended`) state transitions.
  - `StreamHealthMonitor` frozen-frame detection (`> 500 ms` without frame advance) and UV mirror/rotation transforms.
- **Browser & Glasses Verification:** Test live USB webcam permission prompts, device switching, mirror flip, and visor slots in desktop Chrome + XR Blocks simulator, then validate directly in ChromeXR on XREAL Aura.

### 7. Boundaries

- **Always do:**
  - Use only W3C-standard browser APIs (`navigator.mediaDevices`, WebXR) and XR Blocks components (`xb.core.deviceCamera`, `xb.SpatialPanel`, `xb.VideoView`) with user-initiated browser permission prompts.
  - Keep the central 60% of XREAL Aura's `70°` FOV clear and pure-black/transparent (`#000000`) in Visor Mode.
  - Flag stalled or disconnected USB camera tracks within `500 ms` so a frozen frame never masquerades as a clear space behind the user.
  - Stop active `MediaStreamTrack`s (`track.stop()`) immediately when Privacy Shutter is engaged so hardware camera privacy LEDs turn off.
- **Ask first:**
  - Before modifying shared XR Blocks core library files under `src/` (prefer extending or composing `xb.core.deviceCamera` inside `demos/rearview/` unless a core bug fix in `XRDeviceCamera.ts` is explicitly desired).
  - Before adding any external npm packages.
- **Never do:**
  - Never introduce proprietary camera protocols, vendor cloud SDKs, native companion apps, or background Python/Node relay servers.
  - Never record, persist, or transmit camera frames over the network.

---

## Success Criteria

- [ ] **Native Browser Prompt & USB Selection:** Opening Rearview over HTTPS/`localhost` triggers ChromeXR's standard camera permission prompt, enumerates all connected `videoinput` devices with full labels, and prioritizes external USB-C UVC cameras over internal headset/laptop cameras.
- [ ] **Zero-Server Direct Playback:** Live USB camera video streams directly into XR Blocks (`xb.VideoView`) at native camera frame rate (`30–60 fps`) with sub-frame (`< 50 ms`) local texture upload latency.
- [ ] **Hot-Plug Resilience:** Plugging in or unplugging a USB-C webcam fires `devicechange` / `ended` handlers, updates the in-XR camera selector, and recovers cleanly without reloading the WebXR session.
- [ ] **XREAL Aura Optical Ergonomics:** Horizontal mirror flip defaults to `ON` (left-shoulder = left-side), 90° rotation compensates for physical clip orientation, central 60% FOV stays completely unobstructed, and additive-display brightness/contrast presets remain legible across electrochromic dimming levels.
- [ ] **500 ms Freeze Guardrail & Privacy Shutter:** Freezing or unplugging the USB camera triggers an unmistakable `"FEED STALE / USB DISCONNECTED"` overlay within `500 ms`, and Privacy Shutter releases the hardware `MediaStreamTrack` immediately.

---

## Specification & Plan Index

1. [01_usb_camera_discovery_and_browser_permissions.feature](./01_usb_camera_discovery_and_browser_permissions.feature) — Standard browser camera permission prompt, post-grant `enumerateDevices()` USB identification, camera switcher, hot-plug detection, and non-UVC / Android HAL diagnostics.
2. [02_xreal_aura_optical_hud_and_rearview_mirror.feature](./02_xreal_aura_optical_hud_and_rearview_mirror.feature) — XREAL Aura `70°` Micro-OLED optical see-through HUD, peripheral Visor Dock slots, World-Anchored panel mode, optical horizontal mirror flip, and brightness/contrast controls.
3. [03_stream_health_safety_and_handsfree_controls.feature](./03_stream_health_safety_and_handsfree_controls.feature) — `500 ms` frozen-frame watchdog, USB unplug handling, hands-free 3D Glimmer menu, hardware-releasing Privacy Shutter, and reduced-motion accessibility.
4. [implementation_plan.md](./implementation_plan.md) — Pure client-side XR Blocks architecture, `XRDeviceCamera` integration details, 5 vertical-slice tasks, verification checkpoints, risks, and open questions.
