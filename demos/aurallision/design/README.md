# Aurallision — Design Specifications (Gherkin Draft)

**Aurallision** is an XR/Web-based real-time situational awareness assistant built on **XR Blocks** and the **Gemini Live API**. Inspired by *Spidey-sense* and *F.R.I.D.A.Y.*, Aurallision acts as an always-on ambient guardian that uses live microphone and camera streams to translate environmental hazards, social cues, and missing accessibility infrastructure into immediate visual, audible, and haptic guidance.

---

## Target Personas

| Persona | Primary Input | Primary Output | Core Value |
| :--- | :--- | :--- | :--- |
| **Deaf / Hard of Hearing (D/HoH)** | Always-on microphone (+ camera context) | Spatial visual HUD, directional edge-glow, live captions, haptics | Detects sirens, alarms, horns, knocks, PA announcements, and name callouts; bridges missing deaf accessibility supports. |
| **Blind / Low Vision (BLV)** | Always-on camera (+ microphone context) | Concise spatialized speech, earcons, haptics | Warns of immediate physical hazards (vehicles, drop-offs, obstacles), reads signs/displays, and answers instant scene questions. |
| **Neurodivergent** | Always-on camera & microphone (configurable) | Low-stimulation ambient monitoring, calm spoken/visual reassurances, urgent hazard overrides | Protects users during hyperfocus or cognitive overload without causing sensory fatigue; provides instant reality-checks and reassurances. |

> **Blended Profiles:** Users can combine modalities (for example, Hard of Hearing + Low Vision, or Blind + ADHD) and customize alert thresholds independently.

---

## Urgency Tiers

All personas share a three-tier alert hierarchy so critical safety warnings always cut through without causing alarm fatigue during everyday moments:

1. **Tier 1 — Ambient / Informational:** Quiet background context (e.g., live captions, requested descriptions, calm reassurances). Never interrupts active speech unless requested.
2. **Tier 2 — Caution / Heads-Up:** Potential upcoming risk or important social cue (e.g., someone calling your name, wet floor ahead, pot starting to boil, transit announcement). Distinct visual/audible cue without panic framing.
3. **Tier 3 — Critical Hazard (Immediate Action):** Sub-second preemption ("Spidey-sense" interrupt) for imminent danger (e.g., fast-approaching vehicle, fire alarm, drop-off step, oncoming cyclist). Immediately barges in over lower-priority output with directional cues and haptic pulse.

---

## Architecture Highlights

- **Sub-Second Intelligence:** Bidirectional WebSocket streaming via the **Gemini Live API** (`@google/genai` via XR Blocks) with adaptive video frame rates, continuous 16 kHz PCM audio streaming, Voice Activity Detection (VAD), and barge-in interruption.
- **GCP & Firebase Hosting + Auth:** Deployed on a dedicated GCP/Firebase project using **Firebase Authentication (Google Sign-In)**.
- **Firestore Per-User Key Vault:** Following the user-isolation pattern from the `homexr` branch—upgraded to **Cloud Firestore**—each user's Gemini API key and accessibility profile are stored strictly under `users/{uid}/...` and protected by Firestore Security Rules (`request.auth != null && request.auth.uid == uid`), ensuring keys are only ever readable or writable by the exact Google account that entered them.
- **Safety-First Connection Monitoring:** Because users may rely on Aurallision for real-world awareness, any loss of sensor permissions, network connectivity, or Gemini Live session state surfaces an immediate, unmistakable degraded-mode signal.

---

## Gherkin Specification Index

1. [01_auth_and_firestore_key_vault.feature](./01_auth_and_firestore_key_vault.feature) — Google Sign-In via Firebase Auth, Firestore storage & strict per-user isolation of Gemini API keys, key lifecycle, and session teardown.
2. [02_accessibility_profiles_and_onboarding.feature](./02_accessibility_profiles_and_onboarding.feature) — Accessible onboarding across modalities, composable user profiles, sensor consent, and Firestore profile syncing.
3. [03_gemini_live_realtime_pipeline.feature](./03_gemini_live_realtime_pipeline.feature) — Always-on audio/video streaming, sub-second latency targets, adaptive frame budgeting, barge-in preemption, and disconnect fail-safes.
4. [04_deaf_hoh_visual_guardian.feature](./04_deaf_hoh_visual_guardian.feature) — Visual & haptic hazard alerts, directional sound cues, live speech/PA captions, and bridging missing D/HoH supports.
5. [05_blind_low_vision_audible_guardian.feature](./05_blind_low_vision_audible_guardian.feature) — Audible obstacle/hazard warnings, spatial clock-face guidance, instant text/scene reading, and hands-free environmental Q&A.
6. [06_neurodivergent_focus_and_reassurance.feature](./06_neurodivergent_focus_and_reassurance.feature) — Background safety monitoring during hyperfocus, instant live reassurances, sensory throttling, and anti-overload controls.
7. [07_xr_and_web_spatial_experience.feature](./07_xr_and_web_spatial_experience.feature) — Unified XR Blocks runtime across WebXR headsets, desktop, and mobile browsers, peripheral non-obstructive HUD, hands-free controls, and privacy shutter.
