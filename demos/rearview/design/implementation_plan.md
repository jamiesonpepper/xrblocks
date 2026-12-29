# Implementation Plan: Rearview (UBox E11 -> WebXR Spatial Mirror)

## Overview

This document defines the architecture and phased implementation plan for **Rearview** (`demos/rearview/`), an **XR Blocks** WebXR application and local Python camera-ingest bridge that streams live video from a USB-powered **Javiscam UBox E11** camera into **WebXR passthrough headsets**, **AR smart glasses**, and **desktop/mobile browsers** without requiring the proprietary UBox app during operation.

---

## Architecture Overview

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│                     Physical Rear-Facing Camera Layer                        │
│                                                                              │
│  ┌────────────────────────────────────────────────────────────────────────┐  │
│  │ Javiscam UBox E11 (Ingenic T23 + 2.4 GHz Wi-Fi)                        │  │
│  │  • USB Cable ────────► Continuous 5V DC Power ONLY (No USB D+/D- UVC)  │  │
│  │  • Wireless Video ───► Path A: UBox P4P UDP (Cipher + KCP/RDT NALs)    │  │
│  │                        Path B: LAN SHM Reverse-TCP (:5555 Raw H.264)   │  │
│  └───────────────────────────────┬────────────────────────────────────────┘  │
│                                  │ (2.4 GHz Wi-Fi LAN — No UBox App Running) │
└──────────────────────────────────┼───────────────────────────────────────────┘
                                   ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│               Local Host PC — Python Rearview Bridge (:8765)                 │
│                                                                              │
│  ┌──────────────────────────┐    ┌────────────────────────────────────────┐  │
│  │ Pluggable Ingest Adapters│    │ Low-Latency Codec & Frame Normalizer   │  │
│  │ 1. UBoxP4PAdapter        │───►│ • Pass-through H.264/HEVC Annex-B when │  │
│  │    (0x1301 + Relay Wake, │    │   supported by headset VideoDecoder    │  │
│  │     P4P Keepalive)       │    │ • Zero-latency PyAV/FFmpeg fallback to │  │
│  │ 2. UBoxShmAdapter (:5555)│    │   H.264 Baseline / VP8 when needed     │  │
│  │ 3. UvcFallbackAdapter    │    │ • Queue cap <= 3 frames (drop stale)   │  │
│  └──────────────────────────┘    └───────────────────┬────────────────────┘  │
│                                                      │                       │
│                                   WebSocket Multiplexer (JSON-RPC + Binary)  │
└──────────────────────────────────────────────────────┼───────────────────────┘
                                                       │
               ┌───────────────────────────────────────┴────────────────┐
               │ Wired USB: adb reverse tcp:8765 tcp:8765 (localhost)   │
               │ Wireless:  wss://<lan-ip>:8765 (HTTPS Secure Context)  │
               ▼                                                        ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│            Unified XR Blocks WebXR Client (demos/rearview/)                  │
│                                                                              │
│  ┌──────────────────────────────┐     ┌───────────────────────────────────┐  │
│  │ WebCodecs Decode Pipeline    │     │ StreamHealthMonitor (Safety)      │  │
│  │ • VideoDecoder (realtime)    │────►│ • Tracks frame arrival delta      │  │
│  │ • Keyframe gate & auto-sync  │     │ • >500ms => STALE / FROZEN overlay│  │
│  │ • Canvas -> xb.VideoStream   │     │ • Live FPS & latency telemetry    │  │
│  └──────────────┬───────────────┘     └─────────────────┬─────────────────┘  │
│                 ▼                                       ▼                    │
│  ┌────────────────────────────────────────────────────────────────────────┐  │
│  │ Spatial Rearview Mirror & Jetpack Glimmer HUD (Headset / Glasses / Sim)│  │
│  │ • Optical Horizontal Mirror Flip (Default ON: Left-behind = Left-side) │  │
│  │ • 90° Rotation Compensation (0° / 90° / 180° / 270° mount angles)      │  │
│  │ • Head-Locked Peripheral Visor Slots (Top-Center/L/R, Bottom-R;        │  │
│  │   Central 60% FOV always clear; smooth lazy-follow damping)            │  │
│  │ • World-Anchored Spatial Panel Mode (Curved/Flat + sharpness shader)   │  │
│  │ • Collapsible 3D Glimmer Controls + One-Pinch Privacy Shutter          │  │
│  └────────────────────────────────────────────────────────────────────────┘  │
└──────────────────────────────────────────────────────────────────────────────┘
```

---

## Architecture Decisions

> [!IMPORTANT]
> **Hardware Finding: UBox E11 USB Port Is Power-Only (VERIFIED ON HOST)**
>
> - Live Windows WMI `Win32_PnPEntity` and `Kernel-PnP` arrival scans confirmed the UBox E11 does **not** enumerate on USB (`D+`/`D-` are unconnected; no UVC, Mass Storage, or serial interface exists).
> - **Decision:** Keep the USB cable connected for **continuous 5V DC power** so the camera never drains its battery while awake, and ingest video wirelessly on the local 2.4 GHz network via our Python bridge.

> [!NOTE]
> **Ingest Strategy: Pluggable Adapter Pattern (`ubox-p4p` + `ubox-shm` + `uvc`)**
>
> - **Why:** UBox cameras lack RTSP/ONVIF. Supporting `UBoxP4PAdapter` (zero camera modification, uses 20-char `UBOX_UID` + password with the reverse-engineered P4P cipher, `0x1301` UDP broadcast wake, and KCP+RDT NAL demuxing), `UBoxShmAdapter` (100% offline reverse-TCP `:5555` shared-memory H.264 tap), and `UvcFallbackAdapter` (any local webcam or synthetic test stream) lets us build, test, and verify the entire WebXR stack immediately while supporting both stock and SD-customized UBox E11 units.

> [!NOTE]
> **Transport Decision: TCP WebSockets + WebCodecs (`VideoDecoder`)**
>
> - **Why:** Extending the proven pattern from `samples/virtual_screens`, TCP WebSockets work seamlessly over **both** wired `adb reverse tcp:8765 tcp:8765` (where UDP WebRTC fails without TURN) **and** local Wi-Fi `wss://`. Hardware-accelerated `VideoDecoder` keeps headset CPU/thermal overhead minimal and achieves `< 200 ms` local latency.

> [!TIP]
> **Ergonomics Decision: True Optical Mirror Default + Peripheral Safe Zone**
>
> - Un-mirrored rear cameras invert left/right spatial intuition. `RearviewMirrorView` flips horizontal texture UVs (`u' = 1.0 - u`) by default (`MIRROR` badge visible) with a 1-tap toggle to `RAW` for reading backward text, plus `90°` rotation steps for flexible physical camera clips/mounts.
> - In Head-Locked Visor Mode, the mirror docks strictly outside the central 60% FOV using Jetpack Glimmer high-contrast borders suitable for both optical AR waveguides and video passthrough headsets.

> [!WARNING]
> **Safety Decision: 500 ms Frozen-Frame Guardrail**
>
> - A stalled rearview texture creates a hazardous illusion of an empty blind spot. `StreamHealthMonitor` checks `now - lastDecodedFrameAt` every XR `update()` tick and immediately desaturates the frame with a `"FROZEN — RECONNECTING"` Glimmer border if `> 500 ms` elapses without a fresh frame.

---

## Dependency Graph

```text
Task 1 (Protocol Contract & Health Monitor Core + Unit Tests)
  │
  ├──► Task 2 (Python Bridge Server + UVC/Test-Pattern Adapter)
  │       │
  │       └──► Task 3 (UBox E11 P4P & LAN SHM Ingest Adapters + Keepalive)
  │
  └──► Task 4 (WebCodecs Stream Client + Optical Mirror VideoView)
          │
          └──► Task 5 (Visor Dock / World-Pin Spatial HUD & Glimmer Controls)
                  │
                  └──► Task 6 (End-to-End Integration, Latency Tuning & Docs)
```

---

## Task List

### Phase 1: Foundation & Local Bridge Pipeline

#### Task 1: Define Stream Protocol Contract, Mirror Transform Math & `StreamHealthMonitor`

**Description:** Create the shared binary frame header specification, stream state machine (`StreamHealthMonitor`), and UV orientation math helper (horizontal mirror + `0°/90°/180°/270°` mount rotation) along with unit tests in Vitest.

**Acceptance criteria:**

- [ ] `StreamHealthMonitor` transitions cleanly across `CONNECTING`, `WAKING`, `LIVE`, `STALE` (`> 500 ms` without frame), `PAUSED`, and `OFFLINE` (`> 3000 ms` or socket close).
- [ ] Binary packet parser encodes/decodes `[headerVersion, frameType (key/delta), codecId, width, height, timestampMs, payload]` cleanly with zero-copy `Uint8Array` views.
- [ ] Orientation helper computes exact UV scale/offset and aspect ratio swap for `90°`/`270°` rotations + horizontal mirror toggle.

**Verification:**

- [ ] Unit tests pass: `npx vitest run demos/rearview/tests`
- [ ] Linter passes: `npm run lint`

**Dependencies:** None

**Files likely touched:**

- `demos/rearview/services/stream-health-monitor.js`
- `demos/rearview/services/frame-protocol.js`
- `demos/rearview/tests/stream-health-monitor.test.js`
- `demos/rearview/tests/bridge-framing.test.js`

**Estimated scope:** Medium (4 files)

---

#### Task 2: Build Python Rearview Bridge Server & Universal UVC / Test-Pattern Adapter

**Description:** Implement `demos/rearview/server/main.py` (WebSocket JSON-RPC + binary frame broadcaster on `:8765` with backpressure queue capping `<= 3` frames), USB diagnostic checker (`--check-usb`), and `UvcFallbackAdapter` (supporting local webcam or synthetic moving rearview test pattern with embedded millisecond clock for glass-to-glass latency measurement).

**Acceptance criteria:**

- [ ] Running `python demos/rearview/server/main.py --adapter test-pattern` streams real-time H.264/VP8 encoded chunks over `:8765` with keyframe-on-subscribe support.
- [ ] Running `--check-usb` lists local UVC capture devices and prints clear guidance that the UBox E11 USB connection is 5V power-only.
- [ ] Slow consumers exceeding 3 queued frames automatically drop stale delta frames and re-sync on the next keyframe.

**Verification:**

- [ ] Python bridge unit/smoke test passes: `python -m pytest demos/rearview/server/tests`
- [ ] Manual check: Connect via WebSocket test command and confirm keyframe + delta stream arrival at 30 fps.

**Dependencies:** Task 1

**Files likely touched:**

- `demos/rearview/server/requirements.txt`
- `demos/rearview/server/.env.example`
- `demos/rearview/server/main.py`
- `demos/rearview/server/adapters/base.py`
- `demos/rearview/server/adapters/uvc_fallback_adapter.py`

**Estimated scope:** Medium (5 files)

---

### Checkpoint 1: Foundation & Transport Ready

- [ ] `npx vitest run demos/rearview/tests` and `npm run lint` pass clean.
- [ ] Python bridge streams synthetic/webcam WebCodecs chunks reliably on `ws://localhost:8765`.

---

### Phase 2: UBox E11 App-Free Ingest & WebXR Spatial Mirror

#### Task 3: Implement UBox E11 App-Free Ingest Adapters (`UBoxP4PAdapter` & `UBoxShmAdapter`)

**Description:** Implement the UBox E11 wireless ingest adapters in Python:

1. `UBoxP4PAdapter`: 16-byte UBox P4P involution block cipher, 36-byte `0x1301` UDP LAN discovery broadcast (`:32762`) + relay wake (`:20001`), P4P session bind & keepalive (`> 28 s` continuous operation), KCP+RDT (`0x11`) NAL reassembly, and zero-latency H.265 -> H.264/VP8 normalization when requested by client capabilities.
2. `UBoxShmAdapter`: Reverse-TCP listener (`:5555`) for raw H.264 Annex-B streams pushed from on-camera `shm_stream` (`640×360` Sub and `2304×1296` Main profiles) for 100% offline LAN setups.

**Acceptance criteria:**

- [ ] P4P cipher passes byte-exact round-trip involution vectors (`decrypt(encrypt(buf)) == buf`) and `0x1301` wake packet matches the 36-byte firmware header specification.
- [ ] Credentials (`UBOX_UID`, `UBOX_PASSWORD`) load exclusively from `.env`/environment variables and are masked in all logs and RPC status responses.
- [ ] Keepalive / auto-rearm loop sustains streaming past the 28-second UBox idle encoder timeout and emits `WAKING` -> `LIVE` telemetry transitions.

**Verification:**

- [ ] Cipher, packet builder, and KCP+RDT demux unit tests pass: `python -m pytest demos/rearview/server/tests`
- [ ] Live hardware check (with user-provided `UBOX_UID` / `UBOX_PASSWORD` on `192.168.0.x`): Confirm USB-powered UBox E11 wakes and streams frames without the UBox mobile app running.

**Dependencies:** Task 2

**Files likely touched:**

- `demos/rearview/server/adapters/ubox_p4p_adapter.py`
- `demos/rearview/server/adapters/ubox_shm_adapter.py`
- `demos/rearview/server/tests/test_ubox_protocol.py`

**Estimated scope:** Medium (3 files)

---

#### Task 4: Build Browser `BridgeClient`, `WebCodecsStream`, and `RearviewMirrorView`

**Description:** Create the browser-side WebSocket receiver (`bridge-client.js`), hardware-accelerated WebCodecs decoder (`webcodecs-stream.js` extending `xb.VideoStream` with proper `VideoFrame.close()` lifecycle), and `RearviewMirrorView` (`rearview-mirror-view.js` extending `xb.VideoView` with true horizontal mirror UV flip, `90°` mount rotation, curved/flat geometry option, anisotropic mipmap sharpness shader, and desaturated `FEED STALE` shader/overlay state).

**Acceptance criteria:**

- [ ] `WebCodecsStream` negotiates supported codecs via `VideoDecoder.isConfigSupported()`, gates on the first keyframe, and feeds an `xb.VideoStream` at `>= 24 fps` with zero leaked `VideoFrame` handles.
- [ ] `RearviewMirrorView` defaults to `isMirrored = true`, supports instant horizontal flip and `0°/90°/180°/270°` rotation without stream interruption, and visibly renders the `FROZEN — RECONNECTING` state within `500 ms` of pausing the bridge.

**Verification:**

- [ ] `npm run lint` and `npx vitest run demos/rearview/tests` pass.
- [ ] Manual check in desktop browser (`http://localhost:8080/demos/rearview/`): Verify live stream renders, mirror flip reverses left/right cleanly, and killing the bridge triggers the `FEED STALE` state within `500 ms`.

**Dependencies:** Task 1, Task 2

**Files likely touched:**

- `demos/rearview/services/bridge-client.js`
- `demos/rearview/services/webcodecs-stream.js`
- `demos/rearview/xr/rearview-mirror-view.js`

**Estimated scope:** Medium (3 files)

---

### Checkpoint 2: Core Ingest & Decode End-to-End

- [ ] Live video frames flow from Python bridge -> WebSocket -> WebCodecs -> `RearviewMirrorView` in XR Blocks.
- [ ] `500 ms` frozen-frame detection and automatic keyframe recovery verified.

---

### Phase 3: Spatial Headset/Glasses HUD, Hands-Free Controls & Polish

#### Task 5: Implement Unified XR Blocks App, Peripheral Visor Dock, World-Pin Panel & Glimmer Controls

**Description:** Build `demos/rearview/index.html`, `styles.css`, `main.js`, and `xr/rearview-hud.js` using the Jetpack Glimmer visual system:

- **Head-Locked Visor Mode:** Peripheral slots (`Top-Center`, `Top-Left`, `Top-Right`, `Bottom-Right`) strictly outside the central 60% FOV safe zone, with configurable lazy-follow head damping and Glance-to-Expand (`< 0.35 m` proximity / ray hover + `600 ms` hysteresis).
- **World-Anchored Mode:** Detachable draggable `xb.SpatialPanel` in 3D room coordinates with 1-tap `Recall to Visor`.
- **Collapsible 3D Glimmer Menu (`Menu ▴`):** Hands-free pinch / controller / keyboard controls for `Mirror/Raw`, `Rotate 90°`, `Dock Slot / World Pin`, `Sub / HD Quality`, `Hide/Show`, and `Privacy Shutter`, plus `prefers-reduced-motion` compliance.

**Acceptance criteria:**

- [ ] Single unified XR Blocks app runs in WebXR `immersive-ar` headsets, AR smart glasses aesthetic mode, and desktop/mobile simulator.
- [ ] Central 60% forward FOV remains completely clear across all four Visor Dock slots.
- [ ] Activating `Privacy Shutter` blanks the texture immediately and instructs the bridge to pause camera ingest.

**Verification:**

- [ ] `npm run lint` and `npm run build` succeed cleanly.
- [ ] Browser / XR Blocks Simulator verification: Test all 4 visor slots, detach to World Pin, toggle Mirror/Raw, Rotate 90°, Compact Glance Mode, and Privacy Shutter.

**Dependencies:** Task 4

**Files likely touched:**

- `demos/rearview/index.html`
- `demos/rearview/styles.css`
- `demos/rearview/main.js`
- `demos/rearview/xr/rearview-hud.js`

**Estimated scope:** Medium (4 files)

---

#### Task 6: End-to-End Hardware Validation, ADB/HTTPS Setup Guide & Documentation

**Description:** Write `demos/rearview/README.md` covering USB continuous-power setup for the UBox E11, one-time `UBOX_UID` / password configuration, `adb reverse` vs LAN HTTPS/WSS headset connection workflows, latency benchmark overlay verification, and troubleshooting.

**Acceptance criteria:**

- [ ] `demos/rearview/README.md` documents step-by-step setup for UBox E11 (P4P and optional LAN SHM), UVC fallback, and XR headset/glasses connection.
- [ ] All Gherkin acceptance scenarios across `01`–`04` feature files are satisfied.

**Verification:**

- [ ] All JS and Python unit tests pass (`npm test`, `pytest`).
- [ ] Full end-to-end walkthrough verified in browser simulator and ready for headset test.

**Dependencies:** Task 3, Task 5

**Files likely touched:**

- `demos/rearview/README.md`

**Estimated scope:** Small (1 file)

---

### Checkpoint 3: Complete & Ready for Review

- [ ] All unit tests, lint checks, and XR Blocks simulator checks pass.
- [ ] Live UBox E11 continuous USB-powered streaming verified into WebXR spatial mirror.

---

## Parallelization Opportunities

- **Parallel Track A (Backend / Protocol):** Task 2 and Task 3 (Python Bridge + UBox E11 P4P / SHM adapters) can be developed and tested independently once Task 1 defines the binary frame header and JSON-RPC messages.
- **Parallel Track B (WebXR Frontend):** Task 4 and Task 5 (`WebCodecsStream`, `RearviewMirrorView`, and Jetpack Glimmer Spatial HUD) can be developed in parallel against the synthetic test-pattern stream before binding to physical UBox E11 hardware in Task 6.

---

## Risks and Mitigations

| Risk                                                                         | Impact | Mitigation                                                                                                                                                                                         |
| :--------------------------------------------------------------------------- | :----- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **UBox E11 Wi-Fi DTIM sleep delays initial connect (2–7 s)**                 | Medium | Implement dual-wake (`0x1301` UDP broadcast `:32762` + P4P relay wake) and surface explicit `"Waking UBox E11..."` HUD feedback so the user knows wake is in progress.                             |
| **28-second UBox firmware idle encoder cutoff**                              | High   | Send periodic P4P session keepalives (`p2p_bind` / `P4PSetActiveTimeReq`) and include an automatic fast re-arm loop (`< 2 s` seamless SPS/PPS + IDR resync) if an encoder cycle expires.           |
| **Newer UBox OTA firmware changes P4P auth or disables telnet**              | High   | Decouple ingest via `FrameIngestAdapter`: support P4P protocol, SD-card `shm_stream`, RTSP/MediaMTX, and standard USB UVC cameras interchangeably. Never attempt destructive MTD NOR flash writes. |
| **Headset browser lacks hardware HEVC (`H.265`) WebCodecs support**          | Medium | Negotiate `VideoDecoder.isConfigSupported()` on connect; Python bridge falls back to ultra-low-latency (`zerolatency`) H.264 Baseline / VP8 transcoding on the host PC.                            |
| **WebXR Secure Context blocked on raw LAN HTTP IP (`http://192.168.0.125`)** | High   | Document and support `adb reverse tcp:8080 tcp:8080` + `tcp:8765` (`http://localhost:8080` is a native Secure Context) AND local TLS (`https://` + `wss://`) for untethered Wi-Fi headsets.        |
| **Frozen video frame mistaken for clear space behind user**                  | High   | Enforce `500 ms` `StreamHealthMonitor` watchdog in the main XR render loop that immediately desaturates stale video and renders a high-contrast `"FROZEN"` border.                                 |

---

## Open Questions for Review

1. **Initial UBox E11 Pairing State:** Has your UBox E11 already been paired once to your `192.168.0.x` 2.4 GHz Wi-Fi (do you already have its 20-character `UBOX_UID` and device password, e.g., from its QR sticker or prior setup), or would you like our setup script to also include a local QR-code Wi-Fi provisioning helper / Micro-SD config inspector?
2. **Primary Target XR Device:** Which XR headset or smart glasses will you use first (e.g., AndroidXR headset/glasses over `adb reverse`, Meta Quest over Wi-Fi `wss://`, or another WebXR device) so we can tune the default Visor Dock FOV offset and default codec profile for it?
3. **Default Ingest Path Preference:** Would you like to start strictly with **Path A (`UBoxP4PAdapter` — zero SD card or camera changes)** first, and keep **Path B (`UBoxShmAdapter` SD-card shared-memory tap)** as an optional pure-offline upgrade?
