# Rearview — WebXR USB Camera Spatial Mirror (XR Blocks)

**Rearview** is a 100% client-side, standards-compliant **XR Blocks** WebXR spatial rearview mirror hosted on Firebase (**`xrblocks-rearview`**) and tuned for **XREAL Aura** optical see-through glasses (**ChromeXR**, `1920×1200` Sony Micro-OLED, `70°` diagonal FOV) as well as WebXR passthrough headsets and desktop browsers.

- **Pure USB Video Class (UVC 1.1 / 1.5):** Connects any standard USB-C UVC webcam directly via W3C browser permission prompts (`navigator.mediaDevices.getUserMedia` + post-grant `enumerateDevices` + `devicechange` hot-plug) with zero proprietary protocols or relay servers.
- **Selectable Spatial Window Position:** Choose between 5 peripheral Visor Dock positions (`Top-Center`, `Top-Left`, `Top-Right`, `Bottom-Left`, `Bottom-Right` — keeping the central 60% sightline clear with a `#000000` zero-light surround) or a 6DoF room-anchored **`World Pin`** window.
- **Optional Google Sign-In & Per-UID Cloud Firestore Sync:** Works immediately in local guest mode (`localStorage`), or sign in with Google to sync your layout, orientation, and preferred USB camera strictly under `users/{uid}/settings/preferences`.
- **Safety-Critical `500 ms` Freeze Guardrail & Hardware Shutter:** Immediately desaturates stalled/disconnected feeds within `500 ms` so a frozen frame never masquerades as a clear space behind you, and calls `track.stop()` on Privacy Shutter to power down the USB camera hardware LED.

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
npx -y firebase-tools@latest deploy --only hosting,firestore,auth
```

---

## Controls & Shortcuts

- **Connect / Cycle USB Camera:** `Connect USB Camera` button, 3D `Switch Cam` button, or `C`
- **Expand / Collapse 3D Menu:** `Menu ▴` in XR scene or `M`
- **Cycle Window Position:** Top bar dropdown, 3D `Menu ▴` position row, or `P`
- **Flip Horizontal Mirror / Raw View:** `Mirror: ON` button or `F`
- **Rotate Physical Mount Angle (`0° / 90° / 180° / 270°`):** Setup dialog, 3D `Rotate` button, or `R`
- **Privacy Shutter (Hardware `track.stop()`):** `Shutter` button or `S`
- **Open Setup & Google Sync Dialog:** `Setup & Sync` button or `,`
