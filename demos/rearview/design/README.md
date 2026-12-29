# Rearview — WebXR Spatial Rearview Mirror for UBox E11 (Design & Spec)

**Rearview** is a unified **XR Blocks** WebXR application and local stream-ingest bridge that turns a rear-facing **Javiscam UBox E11** wireless mini camera (powered continuously over USB) into a low-latency, non-obstructive spatial rearview mirror inside **WebXR passthrough headsets**, **AR smart glasses**, and **desktop/mobile browsers** — **without requiring the proprietary UBox mobile app during live operation**.

---

## Empirical Hardware Investigation: UBox E11 & USB Bus Scan

Before designing the transport architecture, we performed both firmware/hardware research on the **Javiscam E11 (UBox ecosystem)** and a live Windows PnP / USB controller / Kernel-PnP arrival scan on this host PC (`192.168.0.125`) with the camera physically connected via USB:

1. **USB Port Is 5V Charge-Only (`VBUS` + `GND` Only — No `D+`/`D-` Data Enumeration):**
   - Full enumeration of `Win32_PnPEntity`, USB host hubs, `Camera`/`Image` classes, `Ports` (COM/Serial), `USBSTOR` LUNs, and `Microsoft-Windows-Kernel-PnP/Configuration` event logs confirmed **zero USB data enumeration** when the UBox E11 is plugged in (the only UVC device present is the laptop's internal `USB\VID_0408&PID_A061` webcam).
   - Like other ultra-compact UBox / UBIA battery cameras built on the **Ingenic T23 (MIPS32)** SoC + **Hi3861 / ESP-Hosted 2.4 GHz Wi-Fi** platform (`ubia_first` encoder + `ubia_t23` P4P daemon), the USB receptacle connects strictly to the battery-charging PMIC. There is no USB Video Class (UVC), USB Mass Storage, or USB RNDIS/CDC driver in the camera's SquashFS firmware.
2. **Role of the USB Cable in Rearview:**
   - Although video frames cannot traverse the USB cable, **keeping the UBox E11 plugged into USB (PC USB port or wearable USB battery bank) supplies continuous 5V DC power**, preventing battery drain while Rearview keeps the camera awake for continuous rear-facing monitoring.
3. **App-Free Camera Connection Paths (Bypassing the Proprietary UBox App):**
   - UBox cameras do **not** run native RTSP (`:554`) or ONVIF (`:80`/`:8080`) daemons. Instead, we leverage two proven app-free wireless ingest paths over 2.4 GHz Wi-Fi (plus a universal UVC/RTSP fallback adapter):
     - **Adapter 1 — Standalone UBox P4P Direct Protocol Client (Default, Zero Camera Modification):** Speaks the reverse-engineered UBox/UBIA P4P UDP protocol (re-badged TUTK IOTC: fixed 16-byte block cipher + `0x1301` UDP LAN broadcast wake on `:32762` + relay wake + direct KCP/RDT streaming of H.265/H.264 NAL units) using the camera's 20-character `UBOX_UID` and device password. No mobile phone or UBox app needs to run.
     - **Adapter 2 — Pure Local LAN Shared-Memory Stream (`shm_stream` SD Autorun, 100% Cloud-Free):** On units where SD-card `/tmp/mnt/sdcard/ubia_test` or telnet (`:2323`) is enabled, taps `ubia_first`'s world-readable SysV shared-memory ring buffers (`0x4201009c` `640×360` Sub stream or `0x4101009c` `2304×1296` Main stream, H.264 30 fps) and pushes raw H.264 out via outbound reverse-TCP (`--connect <host>:5555`) to bypass Wi-Fi power-save inbound SYN drops and UBox cloud servers entirely.
     - **Adapter 3 — Universal UVC / RTSP / Simulator Camera Adapter:** Captures any standard USB UVC webcam, RTSP URL, or browser `getUserMedia` camera so Rearview can be developed, tested in the XR Blocks simulator, or paired directly with future USB-C UVC cameras without changing a single line of WebXR frontend code.

---

## Assumptions

1. **Physical Setup:** The UBox E11 remains plugged into USB for continuous 5V power and is paired once to the same 2.4 GHz LAN subnet (`192.168.0.x`) as the local PC running the Python Rearview Bridge Server.
2. **One-Time Provisioning Credentials:** Because the UBox E11 lacks physical Wi-Fi input controls or USB data configuration, initial 2.4 GHz Wi-Fi pairing (QR scan) and retrieval of the 20-character `UBOX_UID` + password happen once during hardware provisioning; all ongoing viewing, waking, and XR streaming run 100% outside the UBox app.
3. **Headset / Glasses Connectivity:** The WebXR client connects to the Rearview Bridge Server either over wired USB (`adb reverse tcp:8765 tcp:8765` + `adb reverse tcp:8080 tcp:8080`, giving Chrome on AndroidXR a native `http://localhost:8080` WebXR Secure Context) or over local Wi-Fi LAN via HTTPS/WSS (`https://<host-ip>:8080` + `wss://<host-ip>:8765`).
4. **Safety-First Staleness Handling:** Because a frozen rearview image looks identical to an empty space behind the user, frame-staleness detection (`>500 ms` without a decoded frame) is treated as a safety-critical requirement.

---

## Specification Summary

### 1. Objective

Build **Rearview** (`demos/rearview/`), a unified XR Blocks WebXR spatial rearview mirror application paired with a lightweight Python camera-ingest bridge (`demos/rearview/server/`) that delivers sub-200 ms live rear-camera awareness to XR headsets and AR smart glasses without obstructing central forward vision.

### 2. Tech Stack

- **Frontend (WebXR):** XR Blocks (`xrblocks`), Three.js (`three`), WebXR Device API (`immersive-ar`), **WebCodecs API** (`VideoDecoder` -> offscreen `<canvas>` -> `xb.VideoStream` / `xb.VideoView`), and Jetpack Glimmer high-contrast spatial UI primitives.
- **Bridge Server (Local Host):** Python 3.10+, `websockets` (multiplexed JSON-RPC control + binary encoded video chunks, extending `samples/virtual_screens`), `av` (PyAV) or `ffmpeg` subprocess for H.265 -> H.264/VP8 low-latency baseline normalization when headset WebCodecs lacks HEVC hardware decode, and pluggable UBox P4P / `shm_stream` / UVC ingest adapters.
- **Testing:** Vitest (`vitest.config.ts`) for JS/TS state, staleness watchdog, mirror matrix, and protocol framing unit tests; `pytest` for Python bridge framing and adapter lifecycle tests.

### 3. Commands

```powershell
# Install JS workspace dependencies & build XR Blocks core
npm install
npm run build

# Run JS unit tests & linter
npm test
npm run lint

# Start XR Blocks local web server (serves demos/rearview/)
npm start

# Start Rearview Python Camera Bridge (in demos/rearview/server/)
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r demos/rearview/server/requirements.txt
python demos/rearview/server/main.py --adapter ubox-p4p

# Optional: Forward Web + WebSocket ports over USB to AndroidXR headset/glasses
adb reverse tcp:8080 tcp:8080
adb reverse tcp:8765 tcp:8765
```

### 4. Project Structure

```text
demos/rearview/
├── design/                                             # Living specifications & plan
│   ├── README.md                                       # Spec overview & USB hardware findings
│   ├── implementation_plan.md                          # Architecture & phased task breakdown
│   ├── 01_ubox_e11_hardware_and_ingest_bridge.feature  # UBox E11 wake, P4P, SHM & UVC adapters
│   ├── 02_low_latency_websocket_webcodecs_transport.feature # WSS/ADB transport & WebCodecs decode
│   ├── 03_webxr_rearview_spatial_mirror_and_hud.feature     # Visor mirror, world panel & mirror flip
│   └── 04_stream_health_safety_and_handsfree_controls.feature # Frozen-frame safety & XR controls
├── index.html                                          # Unified XR Blocks entry page & importmap
├── styles.css                                          # Pre-XR connection bar & diagnostics overlay
├── main.js                                             # XR Blocks bootstrap & RearviewApp script
├── xr/
│   ├── rearview-mirror-view.js                         # Curved/flat VideoView + horizontal mirror UV + sharpness shader
│   └── rearview-hud.js                                 # Head-locked Glimmer visor dock, world-pin panel & stale alert
├── services/
│   ├── bridge-client.js                                # WebSocket JSON-RPC + binary chunk receiver & reconnect
│   ├── webcodecs-stream.js                             # VideoDecoder -> Canvas -> xb.VideoStream pipeline
│   └── stream-health-monitor.js                        # FPS, glass-to-glass latency & >500ms freeze detector
├── server/
│   ├── requirements.txt                                # Python bridge dependencies (websockets, av/opencv, kcp)
│   ├── .env.example                                    # UBOX_UID, UBOX_PASSWORD, UBOX_LAN_IP template (never committed)
│   ├── main.py                                         # Bridge CLI entrypoint & WebSocket broadcaster (:8765)
│   └── adapters/
│       ├── base.py                                     # Abstract FrameIngestAdapter interface
│       ├── ubox_p4p_adapter.py                         # UBox P4P cipher, dual-wake (0x1301 + relay) & KCP/RDT demux
│       ├── ubox_shm_adapter.py                         # Reverse-TCP listener (:5555) for on-camera shm_stream H.264
│       └── uvc_fallback_adapter.py                     # OpenCV / FFmpeg UVC webcam & test-pattern adapter
└── tests/
    ├── stream-health-monitor.test.js                   # Staleness & recovery state machine unit tests
    └── bridge-framing.test.js                          # Binary frame header & mirror UV transform tests
```

### 5. Code Style

Follow XR Blocks ES module conventions (`2-space` indentation, single quotes, Prettier `.prettierrc.json`, ESLint `eslint.config.mjs`, JSDoc annotations, and `xb.Script` lifecycle hooks `init()`, `update()`, `onSelectStart()`):

```javascript
import * as xb from 'xrblocks';

export class RearviewController extends xb.Script {
  constructor({healthMonitor, mirrorView}) {
    super();
    this.healthMonitor = healthMonitor;
    this.mirrorView = mirrorView;
    this.isMirrored = true; // True optical rearview mirror by default
  }

  update() {
    const status = this.healthMonitor.evaluate(performance.now());
    this.mirrorView.setStaleWarning(status.isStale);
  }
}
```

### 6. Testing Strategy

- **JS Unit Tests (`Vitest`):** Test `StreamHealthMonitor` freeze thresholds (`500 ms` stale, `3000 ms` disconnected), binary chunk header parsing, horizontal mirror UV matrix toggles, and dock slot coordinate math without requiring physical WebXR hardware.
- **Python Bridge Tests (`pytest`):** Test UBox P4P 16-byte block cipher round-trip involution, `0x1301` 36-byte LAN discovery packet construction, KCP+RDT NAL extraction, and synthetic UVC test-pattern streaming over WebSocket `:8765`.
- **Simulator & Hardware-in-the-Loop Verification:** Verify in desktop XR Blocks simulator first using `uvc_fallback_adapter.py`, then validate live UBox E11 wake + continuous USB-powered streaming into WebXR headset/glasses.

### 7. Boundaries

- **Always do:**
  - Keep camera credentials (`UBOX_UID`, `UBOX_PASSWORD`) strictly in gitignored `.env` / local environment variables.
  - Keep the central 60% of the user's XR field of view unobstructed in Head-Locked Visor Mode.
  - Display an unmistakable visual staleness state whenever no fresh frame arrives within `500 ms`.
  - Run `npm run lint` and `npm test` before committing code changes.
- **Ask first:**
  - Before executing any active LAN UDP broadcast/telnet probe against devices on `192.168.0.x` or deploying persistent binaries (`shm_stream` / `isp_patch`) onto the UBox E11's Micro-SD card.
  - Before adding heavy npm dependencies to the root `package.json`.
- **Never do:**
  - Never flash or overwrite MTD NOR flash partitions on the UBox E11 (high brick risk on Ingenic T23 + Hi3861 MCU).
  - Never hardcode `UBOX_UID`, passwords, or Wi-Fi credentials in tracked source files.
  - Never leave a frozen last video frame rendered as if it were live without a staleness overlay.

---

## Success Criteria

- [ ] **App-Free Live Ingest:** Starting the Python bridge wakes and streams video from the USB-powered UBox E11 (or configured fallback camera) without opening the proprietary UBox mobile app.
- [ ] **Continuous Operation (>10 min):** Bridge keepalive / reconnect logic overcomes the UBox 28-second idle encoder timeout with zero manual intervention.
- [ ] **Low-Latency WebXR Playback:** Video renders smoothly inside XR Blocks at `>= 24 fps` (Sub stream `640×360`) with `< 200 ms` local glass-to-glass latency over `adb reverse` or LAN Wi-Fi.
- [ ] **True Rearview Ergonomics:** Horizontal mirror flip defaults to `ON` (objects over the user's left shoulder appear on the left of the mirror), central 60% FOV remains clear in Visor Mode, and users can toggle between Head-Locked Visor slots and World-Anchored Spatial Panel mode hands-free.
- [ ] **Fail-Safe Freeze Alert:** Cutting or pausing the camera feed triggers an unmistakable `"STALE FEED"` HUD state within `500 ms` and auto-recovers within `3 s` when frames resume.

---

## Specification & Plan Index

1. [01_ubox_e11_hardware_and_ingest_bridge.feature](./01_ubox_e11_hardware_and_ingest_bridge.feature) — USB power reality, UBox P4P direct UDP client, LAN `shm_stream` reverse-TCP adapter, dual-wake, keepalive, and UVC simulator fallback.
2. [02_low_latency_websocket_webcodecs_transport.feature](./02_low_latency_websocket_webcodecs_transport.feature) — WebSocket + WebCodecs streaming over `adb reverse` & LAN WSS, codec normalization, keyframe sync, and zero-queue-bloat backpressure.
3. [03_webxr_rearview_spatial_mirror_and_hud.feature](./03_webxr_rearview_spatial_mirror_and_hud.feature) — Unified XR Blocks WebXR runtime, peripheral Visor Mirror slots, World-Anchored curved/flat panel, optical horizontal mirror flip, and Glance-to-Expand UX.
4. [04_stream_health_safety_and_handsfree_controls.feature](./04_stream_health_safety_and_handsfree_controls.feature) — Frozen-frame hazard guardrails, sleep/wake telemetry states, hands-free XR controls, instant privacy shutter, and reduced-motion accessibility.
5. [implementation_plan.md](./implementation_plan.md) — System architecture, technical decisions, vertical-slice task breakdown, verification checkpoints, risks, and open questions.
