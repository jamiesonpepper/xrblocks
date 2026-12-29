@usb @uvc @permissions @chromexr @xrblocks
Feature: Standards-Compliant USB Camera Discovery, Browser Permission Prompts, and Hot-Plug Lifecycle
  As an XREAL Aura wearer running Rearview in ChromeXR
  I want to authorize and select a USB-C connected UVC camera using standard browser permission prompts and XR Blocks
  So that I can stream any compliant external USB webcam directly into WebXR without proprietary apps or relay servers

  Background:
    Given Rearview is served over trusted HTTPS from Firebase Hosting ("https://<project-id>.web.app") or locally via the Firebase Hosting Emulator ("http://localhost:5000") with "Permissions-Policy: camera=(self), xr-spatial-tracking=(self)"
    And wireless HTTPS delivery leaves the XREAL Aura USB-C port untethered and available for the external USB-C UVC camera
    And Rearview initializes XR Blocks with camera and UI support ("options.enableCamera()" and "options.enableUI()")
    And zero proprietary protocols or custom backend relay servers are running

  Scenario: Triggering the native browser camera permission prompt and unlocking USB device labels
    Given the user opens Rearview for the first time with a UVC-compliant USB-C camera connected
    And the browser withholds full "MediaDeviceInfo.label" strings prior to permission grant
    When the user activates "Connect USB Camera" (or initializes the Rearview camera flow)
    Then Rearview should invoke standard "navigator.mediaDevices.getUserMedia()" to trigger ChromeXR's native camera permission prompt
    When the user clicks "Allow" in the browser prompt
    Then Rearview must immediately re-query "navigator.mediaDevices.enumerateDevices()" to retrieve full hardware labels and unique "deviceId" values for all connected "videoinput" cameras
    And bind the selected stream to XR Blocks' "xb.core.deviceCamera"

  Scenario: Prioritizing an external USB-C camera over built-in forward-facing glasses or laptop cameras
    Given camera permission is granted and multiple "videoinput" devices are enumerated (such as XREAL Aura's internal front world camera alongside an external USB-C webcam)
    When Rearview selects the initial rearview source
    Then Rearview should check "localStorage" for a previously chosen camera label first
    And otherwise auto-prioritize devices whose label indicates an external USB/UVC source (e.g., matching "USB", "UVC", "External", or non-internal camera labels) over internal user/world cameras or synthetic simulator cameras
    And allow the user to manually switch to any enumerated "videoinput" camera at any time via the in-XR and pre-XR camera selector

  Scenario: Live USB-C camera hot-plug and unplug handling during an active WebXR session
    Given the user is already inside an active "immersive-ar" WebXR session on XREAL Aura
    When the user plugs a compliant USB-C webcam into the USB-C port
    Then "navigator.mediaDevices" fires a "devicechange" event
    And Rearview should refresh the available camera list in the 3D Glimmer HUD and automatically connect if no live external USB stream is currently active
    When the USB-C camera cable is unplugged
    Then the active "MediaStreamTrack" fires an "ended" event
    And Rearview should immediately display a "USB CAMERA DISCONNECTED" state and wait cleanly for reconnection without crashing the WebXR session

  Scenario: Requesting low-latency UVC resolution and frame-rate constraints with graceful fallback
    Given different UVC webcams support varying resolutions and frame rates over USB-C
    When Rearview opens a selected USB "deviceId"
    Then it should request low-latency ideal constraints ("width: {ideal: 1280}, height: {ideal: 720}, frameRate: {ideal: 30}") with "{deviceId: {exact: selectedId}}"
    And if a compact USB camera rejects 720p constraints with "OverconstrainedError", Rearview must automatically retry with unconstrained "{deviceId: {exact: selectedId}}" so any compliant UVC camera streams reliably

  Scenario: Actionable browser-native diagnostics when a camera is denied, busy, or non-UVC
    Given the user attempts to connect a USB camera
    When a failure or missing-device condition occurs:
      | Condition                              | ExpectedRearviewDiagnostic                                                                                   |
      | NotAllowedError (Prompt denied)        | Explain that camera permission was blocked and guide the user to re-enable camera access in ChromeXR site settings |
      | NotReadableError (Hardware in use)     | Explain that another app or tab holds exclusive USB camera access and offer a one-tap "Retry Camera" button  |
      | Only internal camera found / No USB UVC| Display enumerated cameras and note that the USB device must be UVC-compliant (charge-only cameras like UBox E11 lack USB data lines, and Android XR must expose the port via External Camera HAL) |
    Then Rearview should keep the UI responsive and allow retrying once the user plugs in a compliant UVC camera
