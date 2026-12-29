# Implementation Plan: Rearview (VDO.Ninja WebRTC Stream -> WebXR Spatial Mirror on XREAL Aura + Firebase)

## Overview

This plan updates **Rearview** (`demos/rearview/`, hosted on Firebase project **`xrblocks-rearview`**) to ingest any remote rear-facing camera via a **VDO.Ninja** link instead of a physical USB-C or DP-in camera connected to the XREAL Aura Compute Puck. On launch, Rearview **prompts for the VDO.Ninja link on the initial screen** (auto-prefilled from the user's per-UID Cloud Firestore preferences when signed in with Google, or `localStorage` in guest mode), connects directly over WebRTC using the official **`@vdoninja/sdk`** (`VDONinjaSDK` with `salt: 'vdo.ninja'`), and renders the incoming `MediaStream` onto a horizontally mirrored 3D `THREE.VideoTexture` inside **XR Blocks** across **XREAL Aura (ChromeXR)**, WebXR headsets, and desktop browsers.

---

## Architecture Overview

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│          Remote Rear-Facing Camera Publisher (Phone / Bike Cam / PC)         │
│                                                                              │
│  • Opens https://vdo.ninja/?push=<streamID> (or Raspberry.Ninja / OBS)       │
│  • No cable or DP-in connection to XREAL Aura Compute Puck required          │
└──────────────────────────────────────┬───────────────────────────────────────┘
                                       │ (Encrypted P2P WebRTC / TURN Fallback)
                                       ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│             Pure Client-Side XR Blocks Application (demos/rearview/)         │
│               Hosted on https://xrblocks-rearview.web.app                    │
│                                                                              │
│  ┌────────────────────────────────────────────────────────────────────────┐  │
│  │ Initial Screen VDO.Ninja Prompt Overlay (Jetpack Glimmer)              │  │
│  │ • VDO.Ninja View Link / Room Link / Stream ID Input + Optional Password│  │
│  │ • Pre-filled from Cloud Firestore (Google Sign-In) or localStorage     │  │
│  │ • Quick Window Position Picker + Google "G" Sign-In Option             │  │
│  └────────────────┬──────────────────────────────────────┬────────────────┘  │
│                   ▼                                      ▼                   │
│  ┌─────────────────────────────────┐   ┌──────────────────────────────────┐  │
│  │ VdoNinjaStreamManager           │   │ AuthPreferencesService           │  │
│  │ • Parses ?view=, ?room=, ?push=,│   │ • Dynamic /__/firebase/init.json │  │
│  │   &password=, &wss2=, bare IDs  │   │ • Syncs sanitized vdoNinjaLink   │  │
│  │ • Official @vdoninja/sdk@1.6.2  │   │   (passwords stripped), window   │  │
│  │   (salt: 'vdo.ninja', no iframe)│   │   position, mirror & optics      │  │
│  │ • Multi-stream room cycling     │   │ • Strict per-UID firestore.rules │  │
│  │ • True WebRTC disconnect shutter│   └─────────────────┬────────────────┘  │
│  └────────────────┬────────────────┘                     │                   │
│                   ▼                                      ▼                   │
│  ┌────────────────────────────────────────────────────────────────────────┐  │
│  │ RearviewMirrorView, StreamHealthMonitor & XREAL Aura 70° Glimmer HUD   │  │
│  │ • Direct <video> -> THREE.VideoTexture (works inside WebXR stereo AR!) │  │
│  │ • 6 Window Positions: Top-Center, Top-L, Top-R, Bottom-L, Bottom-R,    │  │
│  │   and 6DoF World-Pin (Central 60% sightline clear; #000000 surround)   │  │
│  │ • Optical Horizontal Mirror Flip (Default ON) + 90° Mount Rotation     │  │
│  │ • 500ms requestVideoFrameCallback Frozen-Frame Safety Overlay          │  │
│  └────────────────────────────────────────────────────────────────────────┘  │
└──────────────────────────────────────────────────────────────────────────────┘
```

---

## Architecture Decisions

> [!IMPORTANT]
> **Ingest Decision: Official `@vdoninja/sdk` WebRTC Receiver (No `<iframe>`)**
>
> - Cross-origin `<iframe>` embeds cannot render inside WebXR `immersive-ar` stereo scenes or upload pixels to `THREE.VideoTexture`.
> - Using Steve Seguin's official `@vdoninja/sdk@1.6.2` (`VDONinjaSDK` with `salt: 'vdo.ninja'`) complies with VDO.Ninja's signaling policy, handles STUN/TURN traversal and ICE auto-recovery, and delivers native `MediaStreamTrack` objects directly to our `<video>` -> `THREE.VideoTexture` shader pipeline.

> [!TIP]
> **UX Decision: Initial Screen VDO.Ninja Prompt, URL Query Auto-Connect (`?vdo=`), + Cloud Pre-Fill**
>
> - Users can launch directly into a stream via URL parameters (`?vdo=<url_or_id>`, `?url=`, `?link=`, `?stream=`, or direct `?view=` / `?room=`), supporting both percent-encoded and unencoded nested VDO.Ninja URLs while scrubbing any `&password=` parameter from `window.history.replaceState`.
> - When opened without a URL stream parameter, Rearview displays a clean, focused initial prompt card asking for the **VDO.Ninja View Link or Stream ID** (plus an optional password field and quick Window Position selector).
> - Signing in with Google syncs the sanitized `vdoNinjaLink` (with any `&password=` query parameter stripped for security) to `users/{uid}/settings/preferences` in Cloud Firestore, pre-filling the prompt on XREAL Aura so the user only needs a single tap to connect.

> [!WARNING]
> **Safety Decision: `500 ms` WebRTC Frozen-Frame Watchdog & True Disconnect Shutter**
>
> - Wireless WebRTC feeds can freeze on packet loss while continuing to display the last decoded video frame. `StreamHealthMonitor` monitors `requestVideoFrameCallback` / `currentTime` and desaturates the frame with a `"FROZEN / CHECK STREAM"` alert within `500 ms`.
> - Engaging **Shutter** calls `vdo.disconnect()` and stops active `MediaStreamTrack`s completely until resumed.

---

## Task Breakdown

### Task 1: Update Design Specs, `firestore.rules` (`vdoNinjaLink`), and Hosting `Permissions-Policy`

- Replace USB camera specs with VDO.Ninja specs (`01_vdo_ninja_stream_ingest_and_initial_prompt.feature`), update `firestore.rules` via `firestore-rules-author` (`vdoNinjaLink` `0..256` chars replacing `preferredCameraLabel`), and update `firebase.json` / `firebase.json.example` (`Permissions-Policy: camera=(), microphone=(), xr-spatial-tracking=(self)`).

### Task 2: Implement `VdoNinjaStreamManager` & URL/Stream Parser + Unit Tests (TDD)

- Build `demos/rearview/services/vdo-ninja-manager.js` (`parseVdoNinjaInput`, `sanitizeVdoLinkForStorage`, and `VdoNinjaStreamManager` wrapping `VDONinjaSDK` for single-stream `?view=`, room `?room=`, multi-stream sequential `cycleStream()`, `?push=` auto-conversion warning, `&hash=` password warning, and `engagePrivacyShutter()` / `resumeFromPrivacyShutter()`), plus comprehensive unit tests in `demos/rearview/tests/vdo-ninja-manager.test.js`.
- Update `auth-preferences.js` and `auth-preferences.test.js` to validate, sanitize (strip `&password=`), and sync `vdoNinjaLink`.

### Task 3: Build Initial Screen VDO.Ninja Link Prompt, Updated 3D Glimmer HUD & Controller

- Load `@vdoninja/sdk@1.6.2/vdoninja-sdk.min.js` in `demos/rearview/index.html` and add the initial-screen Jetpack Glimmer **VDO.Ninja Stream Prompt** overlay (with Link input, optional password input, quick Window Position selector, Google `"G"` Sign-In option, and `"Connect VDO.Ninja Stream"` CTA, plus `"Change Link"` access from the top bar and 3D `Menu ▴`).
- Update `rearview-hud.js`, `rearview-mirror-view.js`, `main.js`, `styles.css`, and `README.md` for VDO.Ninja connection states (`WAITING FOR STREAM`, `LIVE`, `FEED STALE`, `DISCONNECTED`, `SHUTTER ON`) and multi-stream `Switch Stream` cycling.

### Task 4: Verify, Commit, Push & Deploy `hosting,firestore:rules` to `xrblocks-rearview`

- Run all unit tests (`node --test`), format with Prettier, commit and push to `origin/rearview`, deploy `hosting,firestore:rules` to `https://xrblocks-rearview.web.app`, and verify the live initial screen VDO.Ninja prompt in Chrome DevTools.
