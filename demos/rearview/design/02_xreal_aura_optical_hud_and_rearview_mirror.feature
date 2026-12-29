@xreal @aura @webxr @hud @mirror @ergonomics
Feature: XREAL Aura Optical See-Through HUD, True Rearview Mirror Flip, and Spatial Placement
  As a user wearing XREAL Aura optical see-through glasses (or a WebXR headset)
  I want a crisp, horizontally mirrored VDO.Ninja rearview display positioned cleanly in my peripheral field of view or pinned in 3D space
  So that I can monitor behind myself naturally without blocking my central optical see-through vision or tethering a camera to the glasses puck

  Background:
    Given Rearview runs as a single unified XR Blocks application across XREAL Aura ("immersive-ar"), WebXR passthrough headsets, and desktop browsers
    And XREAL Aura uses Sony Micro-OLED additive optical see-through displays (1920x1200 per eye, 70-degree diagonal FOV, electrochromic dimming) where pure black ("#000000") emits zero light and is completely transparent

  Scenario: Additive-display transparency and Jetpack Glimmer high-contrast styling on XREAL Aura
    Given Rearview enters an "immersive-ar" WebXR session on XREAL Aura
    When the 3D scene renders
    Then the scene background outside the Rearview mirror and HUD pills must remain pure transparent/black ("#000000", alpha 0) so zero background light haze is emitted across the lenses
    And HUD controls must use Jetpack Glimmer high-contrast tokens (crisp white outlines, high-legibility white typography, dark semi-opaque backing behind text) so labels remain readable across all 5 electrochromic dimming levels

  Scenario: True optical rearview mirror horizontal flip and physical mount rotation
    Given a remote VDO.Ninja rear-facing camera mounted behind the user reverses left and right unless horizontally mirrored
    When "RearviewMirrorView" renders the live VDO.Ninja WebRTC "MediaStream"
    Then Horizontal Mirror Mode ("MIRROR") must default to ON ("u' = 1.0 - u") so a person or cyclist approaching over the user's left shoulder appears on the left side of the mirror
    And a compact orientation badge ("MIRROR" vs "RAW") should display on the mirror border
    When the user toggles "Raw View" (for reading signs or text behind them) or cycles "Rotate 90°" (0°, 90°, 180°, 270°)
    Then the video texture UV matrix and panel aspect ratio should update instantaneously on the GPU without reconnecting the WebRTC session

  Scenario: User-selectable Window Position across 70-degree peripheral Visor slots and World-Pin mode
    Given Rearview provides a Window Position selector in both the pre-XR bar/dialog and the in-XR 3D Jetpack Glimmer menu
    When the user selects a Rearview window placement option:
      | WindowPosition  | SpatialPlacementInFOV                                                       |
      | top-center      | Classic overhead automotive rearview mirror in upper peripheral band        |
      | top-left        | Upper-left peripheral corner mirror                                         |
      | top-right       | Upper-right peripheral corner mirror                                        |
      | bottom-left     | Lower-left peripheral monitor                                               |
      | bottom-right    | Lower-right peripheral monitor                                              |
      | world-pin       | Detached 6DoF spatial window anchored at a draggable pose in physical space |
    Then Rearview should immediately move the rearview window to the chosen position inside XREAL Aura's 70-degree diagonal FOV
    And all five Visor Dock positions must keep the central 60% forward sightline completely clear with smooth lazy-follow head damping
    And if the user is signed in with Firebase Authentication, the selected "windowPosition" (and any custom 3D "worldAnchorOffset") should automatically persist to their per-user Cloud Firestore preferences document

  Scenario: Detaching into a 3D World-Anchored Spatial Panel and recalling to Visor
    Given XREAL Aura provides 6DoF spatial tracking via its world-facing SLAM cameras
    When the user switches from "Visor Dock" to "World Pin"
    Then the rearview mirror should detach from head-lock and anchor at a fixed 3D pose in the user's physical room
    And support optional gentle panel curvature for oblique viewing angles
    When the user activates a peripheral Visor slot
    Then the mirror should smoothly return to their active peripheral Visor Dock position

  Scenario: Outdoor daylight contrast boost for optical see-through prisms
    Given bright ambient lighting can reduce perceived contrast on optical see-through displays
    When the user toggles "Daylight Contrast Boost" from the settings panel or 3D Glimmer menu
    Then "RearviewMirrorView" should apply a GPU contrast and midtone boost preset to maintain clear rearview video visibility across all electrochromic dimming levels
