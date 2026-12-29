@safety @health @controls @privacy @accessibility
Feature: Frozen-Frame Safety Guardrails, Hands-Free 3D Controls, Hardware Privacy Shutter, and Accessibility
  As a user relying on Rearview on XREAL Aura glasses for rear situational awareness
  I want instant warnings if the USB camera feed freezes or disconnects, hands-free XR controls, and a true hardware-releasing privacy shutter
  So that I never mistake a frozen frame for an empty space behind me and can shut off the USB camera hardware instantly

  Background:
    Given Rearview is actively displaying a USB camera "MediaStream" inside XR Blocks

  Scenario: Safety-critical 500 ms frozen-frame detection prevents false "all-clear" illusions
    Given "StreamHealthMonitor" tracks real video frame advancement via "HTMLVideoElement.requestVideoFrameCallback" (with "video.currentTime" and "track.readyState" fallback)
    When the USB bus stalls, the camera hangs, or "track.muted" fires such that no new camera frame is presented for more than 500 milliseconds
    Then Rearview must immediately switch the mirror frame to a high-contrast "FEED STALE" warning border
    And desaturate/dim the frozen last image behind a clear non-strobing "FROZEN / CHECK USB CAMERA" indicator so the static image cannot be mistaken for an empty blind spot
    When fresh frames resume advancing from the USB camera
    Then Rearview should automatically clear the warning overlay and restore the "LIVE" indicator

  Scenario: Hands-free collapsible 3D Jetpack Glimmer controls in XR
    Given the user is wearing XREAL Aura glasses using hand tracking (pinch), controller ray, or keyboard shortcuts
    Then all Rearview functions should be operable in 3D XR space via a compact peripheral status pill and collapsible "Menu ▴" drawer:
      | ControlButton         | Action                                                                           |
      | Switch Camera         | Cycles through enumerated "videoinput" USB / device cameras                      |
      | Mirror / Raw          | Flips horizontal mirror UV orientation                                           |
      | Rotate 90°            | Cycles 0° -> 90° -> 180° -> 270° physical camera mounting angle                  |
      | Dock / World Pin      | Cycles Top-Center -> Top-Left -> Top-Right -> Bottom-Right -> 6DoF World Pin     |
      | Glance / Size         | Toggles Compact Glance Mode and cycles mirror size (Small / Medium / Large)      |
      | Privacy Shutter       | Stops the USB camera hardware stream immediately and blanks the mirror           |

  Scenario: Hardware-releasing Privacy Shutter and zero-network local privacy
    Given a USB-C camera is actively streaming into Rearview (and its hardware activity LED is illuminated)
    When the user activates "Privacy Shutter"
    Then Rearview must call "track.stop()" on every active "MediaStreamTrack" rather than merely hiding the 3D mesh, ensuring the USB camera hardware powers down its sensor and turns off its privacy LED
    And blank the mirror surface with a clear "PRIVACY SHUTTER ON" badge
    When the user taps "Resume Camera"
    Then Rearview should re-acquire the previously selected USB "deviceId" via "getUserMedia" without losing mirror orientation or dock placement settings
    And Rearview must never upload, record, or transmit any video frames over the network

  Scenario: Reduced-motion and anti-photosensitivity accessibility compliance
    Given the user enables "Calm Visuals" or has OS-level "prefers-reduced-motion" active
    When "FEED STALE" or "USB DISCONNECTED" states trigger or panels transition between slots
    Then Rearview must use steady high-contrast Glimmer borders and gentle opacity changes with zero rapid blinking or strobing
