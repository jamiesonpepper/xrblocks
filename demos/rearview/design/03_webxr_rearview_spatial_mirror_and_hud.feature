@webxr @xrblocks @glasses @hud @mirror @ergonomics
Feature: Unified XR Blocks Spatial Rearview Mirror, Optical Flip, and Peripheral Glasses/Headset HUD
  As a user wearing a WebXR passthrough headset or AR smart glasses
  I want an optically intuitive, non-obstructive spatial rearview mirror that can dock in my peripheral visor or anchor in 3D room space
  So that I can see behind myself naturally while keeping my central forward field of view completely clear

  Background:
    Given Rearview is built as a single unified XR Blocks application ("demos/rearview/")
    And uses the high-contrast Jetpack Glimmer visual language (semi-opaque dark surfaces, crisp white borders, white typography) suitable for both optical see-through AR glasses and video-passthrough headsets

  Scenario: Unified XR Blocks runtime across AR glasses, WebXR passthrough headsets, and desktop simulator
    Given the user opens Rearview on any supported platform:
      | PlatformTarget                      | XRBlocksRuntimeBehavior                                                                 |
      | WebXR passthrough headset           | Enters "immersive-ar" with passthrough background and 3D spatial/visor mirror HUD       |
      | AR smart glasses                    | Renders high-contrast Glimmer peripheral visor mirror suitable for additive waveguides  |
      | Desktop / mobile browser simulator  | Runs XR Blocks simulator with mouse/keyboard controls and live bridge or local preview  |
    When the application initializes
    Then Rearview should execute a single unified XR Blocks scene graph across all targets without maintaining separate 2D and XR codebases

  Scenario: True optical rearview mirror horizontal flip by default
    Given a rear-facing camera mounted behind the user reverses left and right relative to forward-facing intuition unless horizontally mirrored
    When the Rearview video surface initializes
    Then Horizontal Mirror Mode ("MIRRORED") must be enabled by default so an object approaching over the user's left shoulder appears on the left side of the rearview mirror
    And a subtle badge ("MIRROR" vs "RAW") on the mirror frame should indicate the current orientation
    When the user toggles "Raw Orientation" (e.g., to read text or a sign located behind them)
    Then the "RearviewMirrorView" UV horizontal transform should immediately flip without restarting the video stream
    And the user should also be able to rotate the feed in 90-degree increments (0, 90, 180, 270) to accommodate upside-down or sideways physical mounting of the UBox E11

  Scenario: Non-obstructive peripheral Visor Dock Mode keeping central 60% FOV clear
    Given the user is in Head-Locked Visor Mirror Mode (default)
    Then Rearview should dock the compact mirror in one of four user-selectable peripheral slots:
      | VisorSlot       | ErgonomicPlacement                                                  |
      | top-center      | Classic automotive overhead rearview mirror in upper peripheral FOV |
      | top-left        | Upper-left peripheral corner mirror                                 |
      | top-right       | Upper-right peripheral corner mirror                                |
      | bottom-right    | Lower-right glanceable corner monitor                               |
    And Rearview must never place opaque panels inside the central 60% forward field-of-view safe zone
    And head-locked movement should apply configurable micro-jitter smoothing (lazy-follow damping) so walking or subtle head motion feels comfortable and stable

  Scenario: Detaching into World-Anchored Spatial Monitor Mode
    Given the user is working at a desk or stationary workspace and wants the rear camera pinned in the room
    When the user switches placement mode from "Visor Dock" to "World Pin" (or grabs and drags the "xb.SpatialPanel")
    Then the mirror should detach from the head-locked rig and anchor in 3D world coordinates
    And render on a draggable, resizable curved or flat "VideoView" with anisotropic mipmap sharpening ("textureGrad" derivative scaling) for crisp viewing at any angle
    When the user triggers "Recall to Visor"
    Then the panel should smoothly return to their active peripheral Visor Dock slot

  Scenario: Glance-to-Expand and Auto-Dim peripheral ergonomics
    Given the user enables "Compact Glance Mode" to minimize visual distraction on AR glasses
    When the user is looking straight ahead and not interacting with the mirror
    Then the mirror should rest at a compact peripheral thumbnail scale and reduced border brightness
    When the user's gaze/controller ray/hand pointer enters the mirror's proximity halo (< 0.35 m) or hovers over it
    Then the mirror should smoothly expand over 200 ms to comfortable inspection size and full contrast
    And apply a 600 ms hysteresis debounce before returning to resting scale so brief pointer drift never causes flicker
