@xr @xrblocks @hud @privacy @cross-device
Feature: Unified XR Blocks Spatial Experience, Peripheral HUD, Hands-Free Controls, and Privacy
  As an Aurallision user running on a WebXR headset, AR glasses, desktop browser, or mobile browser
  I want a single unified XR Blocks application with a safe, non-obstructive spatial HUD and instant privacy controls
  So that Aurallision works consistently across every device without maintaining a separate secondary web mode

  Background:
    Given Aurallision is built as a single unified XR Blocks application
    And the user is authenticated with a valid Gemini API key

  Scenario: Running one unified XR Blocks application across WebXR, desktop, and mobile browsers
    Given the user launches Aurallision on any supported device:
      | DeviceTarget                       | XRBlocksRuntimeBehavior                                                        |
      | WebXR passthrough headset / glasses| Enters immersive AR session with head-locked peripheral HUD over passthrough   |
      | Mobile browser                     | Runs the same XR Blocks scene with live device camera feed and touch/voice HUD |
      | Desktop browser                    | Runs the same XR Blocks scene with webcam/simulator view and keyboard/voice HUD|
    When the application initializes
    Then XR Blocks should automatically adapt camera input, viewport rendering, and input controls to the host device
    And Aurallision should use the same Spatial HUD, Gemini Live pipeline, and accessibility features across all targets without a separate secondary web mode

  Scenario: Keeping central vision unobstructed across all viewports
    Given Visual HUD alerts or live captions are active
    When Tier 1 or Tier 2 notifications appear
    Then Aurallision should place captions in the lower safe zone and status pills in the upper peripheral margin
    And Aurallision should never place opaque panels over the center 60% of the user's field of view
    When a Tier 3 critical hazard triggers
    Then Aurallision should use directional peripheral edge-glow and a concise top-margin banner so the user can still see the physical hazard directly

  Scenario: Unmistakable live Guardian status and privacy indicators
    Given Guardian Mode is running
    Then Aurallision should display a compact, persistent status indicator showing:
      | IndicatorState        | Meaning                                                      |
      | Active (Listening/Seeing) | Sensors and Gemini Live session are healthy and monitoring |
      | Audio-Only / Vision-Only  | One sensor is intentionally paused or unavailable           |
      | Privacy Paused            | Mic and camera streaming are intentionally paused by user   |
      | Offline / Reconnecting    | Connection lost; active hazard monitoring is NOT running    |
    And in Blind/Low Vision mode, state transitions into "Privacy Paused" or "Offline" should always be announced via a brief earcon and spoken status

  Scenario: Instant one-action Privacy Pause and Sensor Shutter
    Given Guardian Mode is actively streaming camera and microphone data to Gemini Live
    When the user triggers "Pause Guardian" via voice command ("Aurallision pause"), a quick pinch/controller shortcut, or a prominent screen toggle
    Then Aurallision should immediately halt sending camera frames and microphone audio to Gemini Live
    And Aurallision should visibly and audibly confirm "Guardian Paused"
    When the user resumes Guardian Mode
    Then sensor streaming should resume immediately with a brief confirmation

  Scenario: Zero-retention live session privacy by default
    Given the user uses Aurallision throughout the day in public and private spaces
    When camera frames and audio chunks are streamed to Gemini Live
    Then Aurallision should NOT store raw video recordings, audio recordings, or full conversation transcripts in Firestore by default
    And only the user's isolated API key ("users/{uid}/secrets/gemini") and accessibility preferences ("users/{uid}/settings/profile") should persist in Firestore

  Scenario: Safe motion and reduced-animation accessibility compliance
    Given a user has OS-level "prefers-reduced-motion" enabled or enables "Calm Visuals" in their Aurallision profile
    When alerts appear in the XR Blocks spatial HUD
    Then Aurallision should replace flashing or rapid animations with steady high-contrast borders, clear icons, and gentle opacity transitions
    And no alert should ever use rapid strobe patterns that could trigger photosensitivity or sensory distress
