@safety @health @controls @privacy @accessibility
Feature: Frozen-Frame Safety Guardrails, Stream Health Telemetry, Hands-Free XR Controls, and Privacy
  As an XR headset or AR glasses wearer relying on Rearview for situational awareness behind me
  I want unmistakable warnings if the camera feed freezes or lags, alongside effortless hands-free controls and an instant privacy shutter
  So that I never mistake a frozen video frame for an empty space behind me and retain full control over my camera

  Background:
    Given the Rearview XR Blocks application is running and connected to the local Bridge Server

  Scenario: Safety-critical frozen-frame detection prevents false "all-clear" illusions
    Given a live rearview video stream is rendering in the spatial mirror
    And "StreamHealthMonitor" records the timestamp of every newly decoded WebCodecs "VideoFrame"
    When no new video frame arrives for more than 500 milliseconds
    Then Rearview must immediately transition the mirror border and status badge to a high-contrast "FEED STALE" warning state
    And dim or desaturate the frozen last frame behind a clear non-strobing "FROZEN — RECONNECTING" overlay so the user cannot mistake the static image for live motion
    When fresh frames resume arriving at normal cadence
    Then Rearview should automatically clear the warning overlay and restore live "LIVE" telemetry

  Scenario: Explicit camera sleep, wake, and bridge connection states in the Glimmer HUD
    Given the UBox E11 transitions between power-save and active states
    Then the compact peripheral status pill should accurately reflect the end-to-end pipeline state:
      | PipelineState         | HUDVisualIndicator                                                       |
      | LIVE                  | Crisp white Glimmer outline + live FPS / latency badge (optional)        |
      | WAKING CAMERA         | "Waking UBox E11 (2-7s)..." indicator while dual-wake packets are sent   |
      | FEED STALE            | Desaturated frame + high-contrast warning border (> 500 ms without frame)|
      | PRIVACY PAUSED        | Solid dark shutter surface + "Rearview Paused" confirmation              |
      | BRIDGE OFFLINE        | Clear offline notice + ADB / LAN connection helper instructions          |

  Scenario: Hands-free and one-pinch spatial controls in XR
    Given the user is wearing an XR headset or AR glasses without a physical keyboard in reach
    Then all primary Rearview controls should be accessible via a collapsible 3D Jetpack Glimmer menu ("Menu ▴") via hand pinch, controller trigger, or keyboard shortcuts in simulator:
      | ControlAction         | Behavior                                                                 |
      | Hide / Show Mirror    | Collapses video down to a minimal peripheral status pill or restores it  |
      | Flip Mirror / Raw     | Toggles horizontal mirror orientation                                    |
      | Rotate 90°            | Cycles 0° / 90° / 180° / 270° mounting compensation                      |
      | Cycle Dock / Pin      | Cycles Top-Center -> Top-Left -> Top-Right -> Bottom-Right -> World Pin  |
      | Quality (Sub / HD)    | Toggles 640x360 ultra-low-latency vs 2304x1296 HD stream profile         |
      | Privacy Shutter       | Immediately halts camera ingest and blanks the display                   |

  Scenario: Instant one-action Privacy Shutter and zero-retention local streaming by default
    Given Rearview is actively streaming video from the UBox E11
    When the user activates "Privacy Shutter"
    Then the client should immediately blank the spatial video texture and send a "pause_ingest" command to the Python bridge
    And the Python bridge should close the active camera stream socket so no frames are captured while paused
    And Rearview must never record, persist to disk, or upload video frames to any external server by default unless the user explicitly triggers a local "Snapshot" action

  Scenario: Reduced-motion and anti-photosensitivity compliance on XR displays
    Given the user enables "Calm Visuals" or has OS-level "prefers-reduced-motion" enabled
    When "FEED STALE" or "BRIDGE OFFLINE" warnings trigger or panels expand/dock
    Then Rearview must use steady high-contrast borders, instant or gentle opacity transitions, and zero rapid flashing or strobe effects
