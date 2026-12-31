# Rearview — WebXR VDO.Ninja Spatial Mirror (XR Blocks)

**Rearview** is a 100% client-side, standards-compliant **XR Blocks** WebXR spatial rearview mirror hosted on Firebase (**`xrblocks-rearview`**) and tuned for **XREAL Aura** optical see-through glasses (**ChromeXR**, `1920×1200` Sony Micro-OLED, `70°` diagonal FOV) as well as WebXR passthrough headsets and desktop browsers.

- **Initial Screen VDO.Ninja Prompt, URL Launch Parameter (`?vdo=`), & Direct WebRTC Ingest (`@vdoninja/sdk`):** Prompts immediately on launch for a **VDO.Ninja View Link** (`https://vdo.ninja/?view=...`), **Room Link** (`?room=...`), or bare **Stream ID** — or auto-connects directly when passed via a URL parameter (`?vdo=<url_or_id>`, `?url=`, `?link=`, `?stream=`, or `?view=` / `?room=`, scrubbing any `&password=` from `history.replaceState`) — receiving incoming WebRTC `MediaStreamTrack`s directly into a GPU `THREE.VideoTexture` with `salt: 'vdo.ninja'` and zero cross-origin `<iframe>` restrictions inside stereo WebXR scenes.
- **Selectable Spatial Window Position:** Choose between 5 peripheral Visor Dock positions (`Top-Center`, `Top-Left`, `Top-Right`, `Bottom-Left`, `Bottom-Right` — keeping the central 60% sightline clear with a `#000000` zero-light surround) or a 6DoF room-anchored **`World Pin`** window.
- **Optional Google Sign-In & Per-UID Cloud Firestore Sync:** Works immediately in local guest mode (`localStorage`), or sign in with Google right from the initial prompt to load and sync your layout, orientation, and password-stripped `vdoNinjaLink` strictly under `users/{uid}/settings/preferences`.
- **Safety-Critical `500 ms` Freeze Guardrail & WebRTC Privacy Shutter:** Immediately desaturates stalled/disconnected feeds within `500 ms` so a frozen frame never masquerades as a clear space behind you, and cleanly disconnects the WebRTC peer session when Privacy Shutter is engaged.

---

## Local Setup & Firebase Deployment

### 1. Configure Local Firebase CLI Files (Gitignored)

```powershell
cd demos/rearview
Copy-Item .firebaserc.example .firebaserc
Copy-Item firebase.json.example firebase.json
```

Replace `<your-firebase-project-id>` with `xrblocks-rearview` (and `<your-support-email>` in `firebase.json` if deploying Auth config via CLI). Both local files are excluded by `.gitignore`, while runtime Firebase Web SDK config loads dynamically from `/__/firebase/init.json` (`firebase-config.js`).

### 2. Run Unit Tests

```powershell
node --test demos/rearview/tests/*.test.js
```

### 3. Serve Locally with Firebase Hosting Emulator

```powershell
cd demos/rearview
npx -y firebase-tools@latest emulators:start --only hosting
```

Open **`http://localhost:5000`** in Chrome / ChromeXR.

### 4. Deploy to Firebase (`xrblocks-rearview`)

```powershell
cd demos/rearview
npx -y firebase-tools@latest deploy --only hosting,firestore:rules --project xrblocks-rearview --non-interactive
```

---

## Controls & Shortcuts

- **Enter / Exit WebXR (`immersive-ar` / `immersive-vr`):** Automatic on `Connect & Enter XR`, top-bar `Enter XR` button, floating `Enter XR` pill, or `X`
- **Open VDO.Ninja Link Prompt / Cycle Remote Streams:** `VDO.Ninja Link` button, 3D `Switch Stream` button, `L` (open link prompt), or `C` (cycle active room/multi-view streams)
- **Expand / Collapse 3D Menu:** `Menu ▴` in XR scene or `M`
- **Cycle Window Position:** Initial prompt / top bar dropdown, 3D `Menu ▴` position row, or `P`
- **Flip Horizontal Mirror / Raw View:** `Mirror: ON` button or `F`
- **Rotate Physical Mount Angle (`0° / 90° / 180° / 270°`):** Setup dialog, 3D `Rotate` button, or `R`
- **Privacy Shutter (Disconnects WebRTC Session):** `Shutter` button or `S`
- **Open Setup & Google Sync Dialog:** `Setup & Sync` button or `,`
