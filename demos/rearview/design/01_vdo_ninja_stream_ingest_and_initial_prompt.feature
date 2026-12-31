@vdoninja @webrtc @ingest @prompt @chromexr @xrblocks
Feature: Initial Screen VDO.Ninja Link Prompt and Direct WebRTC Stream Ingest for WebXR
  As an XREAL Aura wearer running Rearview in ChromeXR
  I want to paste or confirm a VDO.Ninja view link on the initial screen and receive the remote camera stream directly over WebRTC without an iframe
  So that I can see any wireless rear-facing camera inside a 3D WebXR spatial mirror without plugging a physical or DP-in camera into the XREAL Aura puck

  Background:
    Given Rearview is served over trusted HTTPS from Firebase Hosting ("https://xrblocks-rearview.web.app") or locally via the Firebase Hosting Emulator ("http://localhost:5000")
    And Rearview loads the official VDO.Ninja JavaScript WebRTC SDK ("@vdoninja/sdk") with "salt: 'vdo.ninja'" so incoming WebRTC video tracks bind directly to a Three.js "VideoTexture" inside WebXR
    And zero physical USB-C or DP-in cameras need to be connected to the XREAL Aura Compute Puck

  Scenario: Prompting for the VDO.Ninja link on the initial screen
    Given the user opens Rearview in ChromeXR on XREAL Aura or a desktop/mobile browser
    Then the initial screen must present a focused Jetpack Glimmer VDO.Ninja Setup Prompt containing:
      | PromptElement               | Purpose                                                                                      |
      | VDO.Ninja Link / ID Input   | Accepts a full "https://vdo.ninja/?view=..." link, "?room=..." link, or bare stream ID       |
      | Optional Stream Password    | Allows entering a plaintext stream/room password when the publisher configured encryption    |
      | Connect & Enter XR          | Validates input, starts WebRTC viewer, and immediately enters WebXR inside the user gesture  |
      | Enter XR Only               | Enters WebXR ("immersive-ar" / "immersive-vr") immediately even before connecting a stream   |
      | Optional Google Sign-In     | Pre-fills and syncs the user's saved "vdoNinjaLink" from Cloud Firestore across devices      |
    And if the user has a previously saved "vdoNinjaLink" (from Cloud Firestore or guest "localStorage"), the input should pre-fill on the initial screen ready for one-tap confirmation
    And an explicit "Enter XR" button (and XR Blocks' floating ".XRButton" pill) must remain visible whenever WebXR is supported and not currently presenting, without forcing "hand-tracking" into WebXR "requiredFeatures"

  Scenario: Passing the VDO.Ninja stream URL or ID directly via a URL query parameter
    Given the user opens Rearview with a VDO.Ninja launch parameter in the page URL:
      | LaunchUrlQueryExample                                                                 | ExpectedAutoConnectTarget                                          |
      | ?vdo=https%3A%2F%2Fvdo.ninja%2F%3Fview%3DrearCam01                                    | Auto-connects to "https://vdo.ninja/?view=rearCam01"               |
      | ?vdo=https://vdo.ninja/?view=rearCam01&room=bikeRoom&password=secret                  | Reassembles unencoded nested query params and auto-connects        |
      | ?stream=helmet_cam_99                                                                 | Auto-connects to stream ID "helmet_cam_99"                         |
      | ?view=rearCam01&wss2=apibackup.vdo.ninja                                              | Auto-connects using direct "?view=" / "?room=" query parameters    |
    When Rearview initializes on page load
    Then Rearview should automatically dismiss the initial screen prompt and begin connecting to the specified VDO.Ninja stream
    And if the launch URL included any "&password=" parameter, Rearview must scrub the plaintext password from the browser address bar via "history.replaceState" and strip it before persisting "vdoNinjaLink"
    And if the URL parameter contains a malformed VDO.Ninja value, Rearview must keep the initial prompt open with the value pre-filled and display an actionable validation message

  Scenario: Parsing VDO.Ninja view links, room links, custom signaling hosts, and bare stream IDs
    Given the user enters a VDO.Ninja source on the initial screen prompt:
      | UserInputExample                                                      | ParsedViewerConfig                                                      |
      | https://vdo.ninja/?view=rearCam01                                     | Direct stream view ("streamIds: ['rearCam01']", host "wss://wss.vdo.ninja") |
      | https://vdo.ninja/?view=camA,camB&room=bikeRoom&password=secret       | Room-scoped multi-stream view ("room: 'bikeRoom'", "password: 'secret'")|
      | https://vdo.ninja/?room=rearRoom&scene                                | Room discovery mode auto-viewing published video streams in "rearRoom"  |
      | https://vdo.ninja/alpha/?view=cam1&wss2=apibackup.vdo.ninja           | Custom signaling host ("wss://apibackup.vdo.ninja")                     |
      | rearCam01                                                             | Shorthand stream ID normalized to "https://vdo.ninja/?view=rearCam01"   |
    When the user submits the prompt
    Then Rearview should normalize and validate the link without requiring an "<iframe>"
    And if the user accidentally pastes a publisher "?push=rearCam01" link instead of "?view=rearCam01", Rearview should extract "rearCam01" as a viewer stream and display a helpful non-blocking notice
    And if the URL contains "&hash=" without "&password=" or a typed password, Rearview should warn that VDO.Ninja password-hashed links require entering the plaintext stream password to decrypt WebRTC SDP signaling

  Scenario: Binding incoming VDO.Ninja WebRTC video tracks directly to the 3D WebXR spatial mirror
    Given the user clicks "Connect VDO.Ninja Stream" with a valid VDO.Ninja link
    When "@vdoninja/sdk" completes WebRTC ICE/DTLS negotiation and emits a remote video "MediaStreamTrack"
    Then Rearview should attach the incoming track to an internal "<video autoplay playsinline muted>" element
    And upload live video frames directly into "RearviewMirrorView"'s GPU "THREE.VideoTexture" so the stream renders in full stereo inside WebXR "immersive-ar" on XREAL Aura

  Scenario: Switching between multiple streams in a VDO.Ninja room or changing the VDO.Ninja link
    Given the user connects to a VDO.Ninja room or multi-stream link ("?room=..." or "?view=cam1,cam2") with multiple active publishers
    When the user activates "Switch Stream" in the 3D Glimmer menu (or presses "C")
    Then Rearview should cycle sequentially across all active remote VDO.Ninja streams in stable discovery order
    And the user can reopen the VDO.Ninja Link prompt at any time from the top bar or 3D "Setup / Link" button to switch to a different VDO.Ninja URL

  Scenario: Actionable WebRTC connection diagnostics and automatic ICE/TURN recovery
    Given Rearview connects to a VDO.Ninja link
    When a connection condition occurs:
      | Condition                              | ExpectedRearviewBehavior                                                                     |
      | Waiting for publisher                  | Show "Waiting for VDO.Ninja publisher..." until the remote camera starts pushing frames      |
      | Temporary ICE / network drop           | Leverage VDO.Ninja SDK auto-recovery and TURN relay escalation while flagging stale frames   |
      | Invalid URL or connection failure      | Surface a clear diagnostic banner with a one-tap "Change Link / Retry" action                |
    Then Rearview must keep the 3D WebXR session responsive without crashing
