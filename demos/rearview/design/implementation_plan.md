# Implementation Plan: Rearview (Pure WebXR + USB UVC Camera on XREAL Aura / ChromeXR)

## Overview

This plan outlines a **100% standards-compliant, pure client-side WebXR architecture** for **Rearview** (`demos/rearview/`) built on **XR Blocks**. It connects to any **UVC-compliant (USB Video Class) USB-C camera** via native ChromeXR browser permission prompts (`navigator.mediaDevices.getUserMedia` + `enumerateDevices`) and renders a low-latency spatial rearview mirror optimized for **XREAL Aura** optical see-through glasses (`1920×1200` Sony Micro-OLED, `70°` diagonal FOV, Android XR) as well as standard WebXR headsets and desktop browsers — with **zero proprietary protocols, zero companion apps, and zero backend servers**.

---

## Architecture Overview

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│                 Physical USB-C Camera Hardware (UVC 1.1 / 1.5)               │
│                                                                              │
│  • Standard USB-C UVC Webcam / Wearable Clip Camera (USB Class 0x0E)         │
│  • Connected directly to XREAL Aura Compute Puck USB-C / Host USB-C port     │
│  • Note: Charge-only cameras without USB D+/D- data lines (like Javiscam     │
│    UBox E11) cannot enumerate over USB; any standard UVC webcam works.       │
└──────────────────────────────────────┬───────────────────────────────────────┘
                                       │ (Standard USB Video Class — No Drivers/Apps)
                                       ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│            Host OS Camera HAL & ChromeXR W3C MediaDevices Layer              │
│                                                                              │
│  • Android XR Camera2 External Camera HAL / Desktop OS UVC Driver            │
│  • Browser Native Permission Prompt: navigator.mediaDevices.getUserMedia()   │
│  • Post-Grant Full Hardware Discovery: navigator.mediaDevices.enumerateDevices│
│  • Hot-Plug Detection: navigator.mediaDevices 'devicechange' + track 'ended' │
└──────────────────────────────────────┬───────────────────────────────────────┘
                                       │ (Direct GPU MediaStream — <50ms Latency)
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
> **Hardware Decision: Pure USB Video Class (UVC) Only — No Proprietary Bridges**
>
> - Per your requirements, all proprietary protocols, cloud APIs, and local Python relay servers have been completely removed.
> - Because our live USB hardware scan proved the **Javiscam UBox E11** has a charge-only USB port (`5V`/`GND` only, no `D+`/`D-` data pins or UVC descriptors), it cannot be queried over USB by any OS or browser. Rearview instead targets **any standard UVC-compliant USB-C webcam / wearable mini camera**, and surfaces a clear diagnostic message if only internal cameras are detected when a non-UVC/charge-only cable is plugged in.

> [!NOTE]
> **XR Blocks `XRDeviceCamera` Integration: Two-Stage Browser Prompt & Post-Grant Re-Enumeration**
>
> - Inspection of `src/camera/XRDeviceCamera.ts` revealed three behaviors we handle cleanly in `UsbCameraManager` without needing invasive core hacks:
>   1. **Unlocking USB Labels:** ChromeXR hides device labels (`label: ""`) before `getUserMedia` permission is granted. `UsbCameraManager` awaits the initial browser prompt, immediately re-runs `navigator.mediaDevices.enumerateDevices()`, and syncs `xb.core.deviceCamera` so external USB cameras are identifiable by name.
>   2. **External USB Auto-Selection:** Default `facingMode: 'environment'` selects XREAL Aura's forward-facing world camera (or `SimulatorCamera` on desktop). Once labels are unlocked, `UsbCameraManager` prioritizes external USB/UVC labels (and remembers the user's choice in `localStorage`) via `deviceCamera.setDeviceId(usbDeviceId)`.
>   3. **Hot-Plug & Graceful Constraint Fallback:** Listens to `navigator.mediaDevices` `devicechange` events and retries `OverconstrainedError` automatically so compact USB cameras with non-standard resolutions always connect.

> [!TIP]
> **XREAL Aura Optical See-Through Tuning (`1920×1200` Micro-OLED, `70°` FOV)**
>
> - On XREAL Aura's Sony Micro-OLED prism optics, `#000000` pixels emit zero photons (100% transparent). Rearview leaves the entire central 60% forward sightline empty and renders only the compact peripheral mirror and crisp white-outlined Jetpack Glimmer HUD controls, calibrated specifically within a `70°` diagonal FOV frustum so edges are never clipped.

> [!WARNING]
> **Safety & Privacy Guardrails: `500 ms` Frame Watchdog & Hardware `track.stop()`**
>
> - `StreamHealthMonitor` uses `video.requestVideoFrameCallback()` (with `currentTime` fallback) to detect hung USB buses within `500 ms`, immediately desaturating the frozen frame with a `"FROZEN / CHECK USB"` border.
> - Engaging **Privacy Shutter** calls `track.stop()` on the underlying `MediaStreamTrack` (not just hiding the mesh), turning off the USB camera's hardware sensor and LED until resumed.

---

## Dependency Graph

```text
Task 1 (StreamHealthMonitor + Mirror UV/Rotation Math + Vitest Tests)
  │
  ├──► Task 2 (UsbCameraManager: Browser Prompt, Post-Grant Re-Enum, Hot-Plug & Vitest Tests)
  │       │
  │       └──► Task 4 (XREAL Aura Glimmer Visor HUD, World-Pin Panel & Hands-Free Menu)
  │               │
  └──► Task 3 (RearviewMirrorView: Custom VideoView Shader for Flip, 90° Rotate, Contrast & Stale State)
                  │
                  └──► Task 5 (Unified App Bootstrap, Pre-XR Diagnostics Bar & End-to-End Verification)
```

---

## Task List

### Phase 1: Core Camera Discovery & Safety Logic

#### Task 1: Implement `StreamHealthMonitor` & Optical Orientation Math with Unit Tests

**Description:** Build `demos/rearview/services/stream-health-monitor.js` to track live frame delivery (`requestVideoFrameCallback` + `video.currentTime` fallback + `MediaStreamTrack` `ended`/`mute` signals) across states (`IDLE`, `PROMPTING`, `LIVE`, `STALE` at `> 500 ms`, `DISCONNECTED`, `SHUTTER_PAUSED`), plus pure UV transform helpers for horizontal mirror (`MIRROR` vs `RAW`) and `0°/90°/180°/270°` physical mount rotation.

**Acceptance criteria:**

- [ ] Transitions to `STALE` within `500 ms` when video frame callbacks stop advancing while track is live, and transitions to `DISCONNECTED` immediately when `track.readyState === 'ended'`.
- [ ] Computes exact UV offset/repeat/rotation and swapped aspect ratios (`90°`/`270°`) for all 8 mirror + rotation combinations.
- [ ] 100% unit-tested in Vitest without requiring a physical headset.

**Verification:**

- [ ] Tests pass: `npx vitest run demos/rearview/tests/stream-health-monitor.test.js`
- [ ] Linter passes: `npm run lint`

**Dependencies:** None

**Files likely touched:**

- `demos/rearview/services/stream-health-monitor.js`
- `demos/rearview/tests/stream-health-monitor.test.js`

**Estimated scope:** Small (2 files)

---

#### Task 2: Build `UsbCameraManager` for Browser Permission Prompts, USB Prioritization & Hot-Plug

**Description:** Implement `demos/rearview/services/usb-camera-manager.js` wrapping `navigator.mediaDevices` and XR Blocks' `xb.core.deviceCamera`:

- Triggers standard browser permission prompt (`getUserMedia`), handles `NotAllowedError` / `NotReadableError` / `OverconstrainedError` (automatic unconstrained retry), and re-enumerates `enumerateDevices()` post-grant to unlock full USB hardware labels.
- Auto-selects external USB/UVC cameras over internal world/front cameras or synthetic `SimulatorCamera`, persists user preference by label in `localStorage`, and listens to `devicechange` for live USB-C hot-plugging and hardware-releasing Privacy Shutter (`track.stop()` + resume).

**Acceptance criteria:**

- [ ] Re-enumerates devices after initial `getUserMedia` grant and selects external USB/UVC camera via `deviceId: {exact: id}`.
- [ ] Retries automatically without resolution constraints if a compact UVC camera throws `OverconstrainedError`.
- [ ] Fires clean state updates on `devicechange` hot-plug/unplug and fully stops `MediaStreamTrack`s when Privacy Shutter is engaged.

**Verification:**

- [ ] Tests pass: `npx vitest run demos/rearview/tests/usb-camera-manager.test.js`
- [ ] Linter passes: `npm run lint`

**Dependencies:** Task 1

**Files likely touched:**

- `demos/rearview/services/usb-camera-manager.js`
- `demos/rearview/tests/usb-camera-manager.test.js`

**Estimated scope:** Small (2 files)

---

### Checkpoint 1: Camera & Safety Services Verified

- [ ] `npx vitest run demos/rearview/tests` and `npm run lint` pass with zero warnings/errors.

---

### Phase 2: XREAL Aura Spatial Mirror & Glimmer HUD

#### Task 3: Implement `RearviewMirrorView` (Optical Mirror Shader, 90° Mount Rotation, Daylight Boost & Stale Overlay)

**Description:** Create `demos/rearview/xr/rearview-mirror-view.js` extending `xb.VideoView` (and incorporating the anisotropic mipmap `textureGrad` sharpness technique from `samples/virtual_screens/js/WindowView.js`):

- GPU fragment shader uniforms for instant horizontal mirror (`uMirror = true` default), `0°/90°/180°/270°` UV rotation, optional curved geometry, **Daylight Contrast Boost** for bright environments with optical see-through lenses, and desaturated high-contrast visual dimming when `StreamHealthMonitor` reports `STALE` or `DISCONNECTED`.

**Acceptance criteria:**

- [ ] Defaults to horizontally mirrored view (`MIRROR`) and flips/rotates instantaneously with zero stream interruption.
- [ ] Preserves true video aspect ratio across both landscape (`0°/180°`) and portrait (`90°/270°`) mount rotations.
- [ ] Applies unmistakable visual desaturation when marked `STALE` so frozen frames cannot look live.

**Verification:**

- [ ] `npm run lint` passes.
- [ ] Visual check in browser simulator with live webcam feed across all mirror, rotation, curvature, and stale states.

**Dependencies:** Task 1

**Files likely touched:**

- `demos/rearview/xr/rearview-mirror-view.js`

**Estimated scope:** Small (1 file)

---

#### Task 4: Build XREAL Aura `70°` FOV Peripheral Visor Dock, 6DoF World-Pin Panel & Hands-Free 3D Glimmer Menu

**Description:** Create `demos/rearview/xr/rearview-hud.js` implementing the Jetpack Glimmer spatial interface calibrated for XREAL Aura's `70°` diagonal FOV and additive Micro-OLED transparency:

- **Visor Dock Mode:** 4 peripheral slots (`Top-Center`, `Top-Left`, `Top-Right`, `Bottom-Right`) strictly outside the central 60% forward FOV safe zone, with smooth lazy-follow head damping and optional Glance-to-Expand (`< 0.35 m` pointer/gaze proximity + `600 ms` hysteresis).
- **World-Pin Mode:** Detachable 6DoF `xb.SpatialPanel` draggable anywhere in room space + 1-pinch `Recall to Visor`.
- **Collapsible 3D Glimmer Menu (`Menu ▴`):** Hands-free pinch/ray/keyboard buttons for `Switch Camera`, `Mirror / Raw`, `Rotate 90°`, `Visor Slot / World Pin`, `Size / Daylight Boost`, and `Privacy Shutter`, honoring `prefers-reduced-motion`.

**Acceptance criteria:**

- [ ] Viewport surround is pure `#000000` / alpha `0` (zero additive light spill on optical see-through glasses) and central 60% FOV is unobstructed in all Visor slots.
- [ ] All controls are operable hands-free in 3D XR space via pinch/ray as well as keyboard shortcuts in desktop simulator.

**Verification:**

- [ ] `npm run lint` passes.
- [ ] Simulator check verifying slot cycling, World-Pin detach/recall, Glance-to-Expand debounce, and reduced-motion behavior.

**Dependencies:** Task 2, Task 3

**Files likely touched:**

- `demos/rearview/xr/rearview-hud.js`

**Estimated scope:** Small (1 file)

---

### Phase 3: Unified App Assembly & Verification

#### Task 5: Assemble Unified `demos/rearview/` Web App, Pre-XR USB Diagnostics & Documentation

**Description:** Wire together `demos/rearview/index.html`, `styles.css`, `main.js`, and `demos/rearview/README.md`:

- Pre-XR top bar with explicit **"Connect USB Camera"** button (ensuring a clean user-gesture trigger for ChromeXR's browser permission prompt), live enumerated camera dropdown, clear non-UVC / Android External Camera HAL troubleshooting diagnostics, and **"Enter AR (XREAL Aura / WebXR)"** launch flow.

**Acceptance criteria:**

- [ ] Launching `demos/rearview/` prompts cleanly for browser camera permission, lists connected USB cameras with full hardware names, streams live video into the spatial rearview mirror, and transitions seamlessly into `immersive-ar`.
- [ ] All Vitest unit tests, ESLint checks, and build checks pass.

**Verification:**

- [ ] `npx vitest run demos/rearview/tests`
- [ ] `npm run lint`
- [ ] `npm run build`
- [ ] Live browser verification on `localhost` with real USB camera permission prompt, switching, mirror flip, rotation, Privacy Shutter, and simulated track disconnect.

**Dependencies:** Task 4

**Files likely touched:**

- `demos/rearview/index.html`
- `demos/rearview/styles.css`
- `demos/rearview/main.js`
- `demos/rearview/README.md`

**Estimated scope:** Medium (4 files)

---

### Checkpoint 2: Complete & Ready for XREAL Aura Hardware Test

- [ ] Pure client-side XR Blocks app runs with zero proprietary dependencies or backend servers.
- [ ] All unit tests, lint checks, and browser webcam verification checks pass.

---

## Risks and Mitigations

| Risk                                                                                                      | Impact | Mitigation                                                                                                                                                                                                                                                                                                                               |
| :-------------------------------------------------------------------------------------------------------- | :----- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Non-UVC USB cameras (e.g., Javiscam UBox E11) have charge-only USB ports with no `D+`/`D-` data lines** | High   | Document clearly that UVC-compliant USB-C hardware is required; surface an explicit in-app diagnostic when only internal cameras enumerate so the user knows immediately whether a plugged USB camera exposed a UVC interface.                                                                                                           |
| **Android XR / ChromeXR `ExternalCameraProvider` HAL availability on XREAL Aura Compute Puck USB-C port** | High   | Include a live in-app **Enumerated MediaDevices Inspector** showing every `videoinput` device exposed by ChromeXR on the XREAL Aura Puck (note: on the Puck, one USB-C port drives the glasses while the second is Charging/DP-In, so verifying USB OTG host + External Camera HAL enumeration in ChromeXR is surfaced right on screen). |
| **Chromium blanks `MediaDeviceInfo.label` before `getUserMedia` grant**                                   | Medium | Implement explicit two-stage permission -> `enumerateDevices()` re-scan in `UsbCameraManager` before running external-USB auto-selection.                                                                                                                                                                                                |
| **XREAL Aura `70°` diagonal FOV clips panels placed too far into periphery**                              | Medium | Constrain Visor Dock angular offsets within a safe `±22°` horizontal / `±14°` vertical peripheral band inside the `70°` frustum, with user-adjustable distance and scale presets.                                                                                                                                                        |
| **Bright outdoor ambient light washes out dark video regions on optical see-through prisms**              | Medium | Provide a 1-tap **Daylight Contrast Boost** shader mode and opaque Glimmer backing behind HUD labels to complement XREAL Aura's 5-level electrochromic dimming.                                                                                                                                                                          |

---

## Open Questions for Review

1. **UVC Replacement Camera:** Since the UBox E11's USB port is hardware-wired for 5V charging only (no USB data pins or UVC support), do you already have another standard USB-C UVC webcam handy to test on your XREAL Aura Compute Puck (and/or this PC's built-in `HD User Facing` camera for initial layout testing)?
2. **Default Visor Slot on XREAL Aura:** Which default peripheral position do you prefer when entering AR on your XREAL Aura glasses — **Top-Center** (like a car's overhead rearview mirror) or **Top-Right / Top-Left** corner?
3. **Ready to Implement:** If this pure browser + XR Blocks spec looks good, say the word and I will implement Tasks 1–5!
