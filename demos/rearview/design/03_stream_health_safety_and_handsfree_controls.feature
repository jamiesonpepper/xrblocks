@safety @health @controls @privacy @accessibility
Feature: Frozen-Frame Safety Guardrails, Hands-Free 3D Controls, WebRTC Stream Pause, and Accessibility
  As a user relying on a wireless VDO.Ninja Rearview stream on XREAL Aura glasses for rear situational awareness
  I want instant warnings if the WebRTC video stream freezes, lags, or disconnects, alongside hands-free XR controls and a clean stream-disconnect shutter
  So that I never mistake a stalled network video frame for an empty space behind me

  Background:
    Given Rearview is actively displaying a remote VDO.Ninja WebRTC "MediaStream" inside XR Blocks

  Scenario: Safety-critical 500 ms frozen-frame detection prevents false "all-clear" illusions
    Given "StreamHealthMonitor" tracks real video frame advancement via "HTMLVideoElement.requestVideoFrameCallback" (with "video.currentTime" and WebRTC peer state fallback)
    When wireless network packet loss, publisher pause, or ICE interruption stalls incoming frames for more than 500 milliseconds
    Then Rearview must immediately switch the mirror frame to a high-contrast "FEED STALE" warning border
    And desaturate/dim the frozen last image behind a clear non-strobing "FROZEN / CHECK STREAM" indicator so the static image cannot be mistaken for an empty blind spot
    When fresh WebRTC video frames resume advancing
    Then Rearview should automatically clear the warning overlay and restore the "LIVE" indicator

  Scenario: Hands-free collapsible 3D Jetpack Glimmer controls in XR
    Given the user is wearing XREAL Aura glasses using hand tracking (pinch), controller ray, or keyboard shortcuts
    Then all Rearview functions should be operable in 3D XR space via a compact peripheral status pill and collapsible "Menu ▴" drawer:
      | ControlButton         | Action                                                                           |
      | Switch Stream         | Cycles across active remote streams in a VDO.Ninja room or multi-view session    |
      | Mirror / Raw          | Flips horizontal mirror UV orientation                                           |
      | Rotate 90°            | Cycles 0° -> 90° -> 180° -> 270° physical camera mounting angle                  |
      | Window Position       | Selects Top-Center, Top-Left, Top-Right, Bottom-Left, Bottom-Right, or World Pin |
      | Size / Daylight       | Cycles mirror size (Small / Medium / Large) and toggles Daylight Contrast Boost  |
      | Pause / Shutter       | Disconnects the active VDO.Ninja WebRTC peer session and blanks the mirror       |
      | Link / Setup          | Opens the VDO.Ninja Link & Google Account Sync dialog                            |

  Scenario: True WebRTC-disconnecting Privacy Shutter and zero-retention media privacy
    Given a VDO.Ninja WebRTC stream is actively playing in Rearview
    When the user activates "Shutter" (Stream Pause)
    Then Rearview must tear down the active VDO.Ninja WebRTC connection ("vdo.disconnect()") and stop incoming "MediaStreamTrack"s rather than merely hiding the 3D mesh
    And blank the mirror surface with a clear "STREAM PAUSED / SHUTTER ON" badge
    When the user taps "Resume Stream"
    Then Rearview should reconnect cleanly to the configured VDO.Ninja link without losing mirror orientation or window placement settings
    And Rearview must never record or store video frames in Cloud Firestore or local storage

  Scenario: Reduced-motion and anti-photosensitivity accessibility compliance
    Given the user enables "Calm Visuals" or has OS-level "prefers-reduced-motion" active
    When "FEED STALE" or "STREAM DISCONNECTED" states trigger or panels transition between slots
    Then Rearview must use steady high-contrast Glimmer borders and gentle opacity changes with zero rapid blinking or strobing
