@xreal @aura @webxr @hud @mirror @ergonomics
Feature: XREAL Aura Optical See-Through HUD, True Rearview Mirror Flip, and Spatial Placement
  As a user wearing XREAL Aura optical see-through glasses (or a WebXR headset)
  I want a crisp, horizontally mirrored rearview display positioned cleanly in my peripheral field of view or pinned in 3D space
  So that I can monitor behind myself naturally without blocking my central optical see-through vision

  Background:
    Given Rearview runs as a single unified XR Blocks application across XREAL Aura ("immersive-ar"), WebXR passthrough headsets, and desktop browsers
    And XREAL Aura uses Sony Micro-OLED additive optical see-through displays (1920x1200 per eye, 70-degree diagonal FOV, electrochromic dimming) where pure black ("#000000") emits zero light and is completely transparent

  Scenario: Additive-display transparency and Jetpack Glimmer high-contrast styling on XREAL Aura
    Given Rearview enters an "immersive-ar" WebXR session on XREAL Aura
    When the 3D scene renders
    Then the scene background outside the Rearview mirror and HUD pills must remain pure transparent/black ("#000000", alpha 0) so zero background light haze is emitted across the lenses
    And HUD controls must use Jetpack Glimmer high-contrast tokens (crisp white outlines, high-legibility white typography, dark semi-opaque backing behind text) so labels remain readable across all 5 electrochromic dimming levels

  Scenario: True optical rearview mirror horizontal flip and physical mount rotation
    Given a rear-facing USB-C camera clipped behind the user reverses left and right unless horizontally mirrored
    When "RearviewMirrorView" renders the live USB "xb.VideoStream"
    Then Horizontal Mirror Mode ("MIRROR") must default to ON ("u' = 1.0 - u") so a person or cyclist approaching over the user's left shoulder appears on the left side of the mirror
    And a compact orientation badge ("MIRROR" vs "RAW") should display on the mirror border
    When the user toggles "Raw View" (for reading signs or text behind them) or cycles "Rotate 90°" (0°, 90°, 180°, 270°)
    Then the video texture UV matrix and panel aspect ratio should update instantaneously on the GPU without re-prompting or restarting the USB "MediaStream"

  Scenario: User-selectable Window Position across 70-degree peripheral Visor slots and World-Pin mode
    Given Rearview provides a Window Position selector in both the pre-XR settings panel and the in-XR 3D Jetpack Glimmer menu
    When the user selects a Rearview window placement option:
      | WindowPosition  | SpatialPlacementInFOV                                                       |
      | top-center      | Classic overhead automotive rearview mirror in upper peripheral band        |
      | top-left        | Upper-left peripheral corner mirror                                         |
      | top-right       | Upper-right peripheral corner mirror                                        |
      | bottom-left     | Lower-left peripheral glanceable monitor                                    |
      | bottom-right    | Lower-right peripheral glanceable monitor                                   |
      | world-pin       | Detached 6DoF spatial window anchored at a draggable pose in physical space |
    Then Rearview should immediately move the rearview window to the chosen position inside XREAL Aura's 70-degree diagonal FOV
    And all five Visor Dock positions must keep the central 60% forward sightline completely clear with smooth lazy-follow head damping
    And if the user is signed in with Firebase Authentication, the selected "windowPosition" (and any custom 3D "worldAnchorOffset") should automatically persist to their per-user Cloud Firestore preferences document

  Scenario: Detaching into a 3D World-Anchored Spatial Panel and recalling to Visor
    Given XREAL Aura provides 6DoF spatial tracking via its world-facing SLAM cameras
    When the user switches from "Visor Dock" to "World Pin" (or drags the "xb.SpatialPanel" into room space)
    Then the rearview mirror should detach from head-lock and anchor at a fixed 3D pose in the user's physical room (e.g., beside a physical laptop monitor watching a doorway behind them)
    And support optional gentle panel curvature and anisotropic mipmap sharpening for oblique viewing angles
    When the user activates "Recall to Visor"
    Then the mirror should smoothly return to their active peripheral Visor Dock slot

  Scenario: Glance-to-Expand and outdoor brightness/contrast boost
    Given the user enables "Compact Glance Mode" while walking or working
    When no hand ray, controller pointer, or gaze reticle is near the mirror
    Then the mirror should rest at a compact peripheral scale with subtle border luminance
    When the user's pointer or gaze enters the mirror's proximity zone (< 0.35 m)
    Then the mirror should expand smoothly over 200 ms and hold for a 600 ms hysteresis grace period after pointer exit
    And the user should be able to toggle a "Daylight Contrast Boost" shader preset to maintain video clarity in bright ambient lighting
