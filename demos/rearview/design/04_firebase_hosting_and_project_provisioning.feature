@firebase @hosting @https @security @deployment @chromexr
Feature: Standalone Firebase Hosting, Auth, and Firestore Deployment in Project xrblocks-rearview
  As an XREAL Aura developer and wearer
  I want Rearview packaged as a self-contained static web app and deployed with Firebase Authentication and Cloud Firestore on Firebase project "xrblocks-rearview"
  So that ChromeXR on XREAL Aura loads Rearview wirelessly over trusted HTTPS with zero hardcoded API keys and connects directly to VDO.Ninja WebRTC streams

  Background:
    Given Rearview is a 100% client-side static ES module application located in "demos/rearview/"
    And the target Firebase project ID is "xrblocks-rearview"

  Scenario: Provisioning "xrblocks-rearview" with gitignored local CLI files and zero hardcoded keys
    Given the repository tracks reusable templates "demos/rearview/.firebaserc.example", "demos/rearview/firebase.json.example", "demos/rearview/firestore.rules", and "demos/rearview/firestore.indexes.json"
    And "demos/rearview/.gitignore" excludes ".firebaserc", "firebase.json", ".firebase/", and "firebase-debug*.log"
    When "demos/rearview/firebase-config.js" initializes in the browser
    Then it must fetch Firebase Web SDK configuration dynamically at runtime from Firebase Hosting's reserved "/__/firebase/init.json" endpoint so zero API keys or project secrets are hardcoded in tracked source files
    And "git status" must confirm that local ".firebaserc", "firebase.json", and ".firebase/" cache files are never staged or committed

  Scenario: Self-contained CDN dependencies including VDO.Ninja WebRTC SDK, Firebase Web SDKs, and XR Blocks
    Given Firebase Hosting deploys strictly from "demos/rearview/" ("hosting.public": ".")
    When "demos/rearview/index.html" is loaded on "https://xrblocks-rearview.web.app" or in the local Firebase Hosting Emulator
    Then it must load the pinned official "@vdoninja/sdk" browser bundle alongside the "<script type=\"importmap\">" for "firebase/app", "firebase/auth", "firebase/firestore", "xrblocks", "xrblocks/addons/", "three", and UI dependencies from HTTPS CDNs
    And Rearview should boot, prompt for the VDO.Ninja link, connect via WebRTC, sync Firestore preferences, and enter WebXR cleanly with zero bundler build step required

  Scenario: Enforcing WebXR, zero-local-camera Permissions-Policy, and Google Sign-In popup-compatible headers
    Given "firebase.json" (and "firebase.json.example") configures custom HTTP response headers for Firebase Hosting
    When ChromeXR requests assets from "https://xrblocks-rearview.web.app"
    Then Firebase Hosting should serve:
      | HeaderName              | HeaderValue                                       | Purpose                                                           |
      | Permissions-Policy      | camera=(), microphone=(), xr-spatial-tracking=(self) | Enables WebXR spatial tracking while locking down local mic/camera|
      | Cache-Control           | no-cache, no-store, must-revalidate               | Prevents stale ES module / CSS cache mismatches on XR glasses     |
      | X-Content-Type-Options  | nosniff                                           | Prevents MIME-type sniffing attacks                               |
      | Referrer-Policy         | strict-origin-when-cross-origin                   | Protects origin privacy on external CDN fetches                   |
    And Hosting must not set restrictive "Cross-Origin-Opener-Policy: same-origin" headers that would block Firebase Google Sign-In OAuth popups

  Scenario: Excluding Firestore rules, design specs, tests, and config templates from the public CDN bundle
    Given "demos/rearview/" contains backend rules ("firestore.rules", "firestore.indexes.json") and development folders ("design/**", "tests/**")
    When "npx -y firebase-tools@latest deploy --only hosting,firestore,auth" runs from "demos/rearview/"
    Then "hosting.ignore" must exclude "firestore.rules", "firestore.indexes.json", "design/**", "tests/**", "README.md", "firebase.json*", ".firebaserc*", ".gitignore", "**/.*", and "**/node_modules/**"
    And only the minimal production client assets should be uploaded to Firebase Hosting CDN
