@firebase @hosting @https @security @deployment @chromexr
Feature: Standalone Firebase Hosting, Auth, and Firestore Deployment in Net-New Project xrblocks-rearview
  As an XREAL Aura developer and wearer
  I want Rearview packaged as a self-contained static web app and deployed with Firebase Authentication and Cloud Firestore on the net-new Firebase project "xrblocks-rearview"
  So that ChromeXR on XREAL Aura loads Rearview wirelessly over trusted HTTPS with zero hardcoded API keys while leaving the USB-C port completely free for the external UVC camera

  Background:
    Given Rearview is a 100% client-side static ES module application located in "demos/rearview/"
    And the target net-new Firebase project ID is "xrblocks-rearview"
    And both WebXR ("immersive-ar") and W3C MediaDevices ("getUserMedia" / "enumerateDevices") require a trusted browser Secure Context (HTTPS or localhost)

  Scenario: Provisioning net-new project "xrblocks-rearview" with gitignored local CLI files and zero hardcoded keys
    Given the repository tracks reusable templates "demos/rearview/.firebaserc.example", "demos/rearview/firebase.json.example", "demos/rearview/firestore.rules", and "demos/rearview/firestore.indexes.json"
    And "demos/rearview/.gitignore" excludes ".firebaserc", "firebase.json", ".firebase/", and "firebase-debug*.log"
    When the net-new Firebase project "xrblocks-rearview" is provisioned and bound locally inside "demos/rearview/"
    Then local ".firebaserc" and "firebase.json" should configure Hosting, Google Sign-In Authentication, and Cloud Firestore for "xrblocks-rearview"
    And "demos/rearview/firebase-config.js" must fetch Firebase Web SDK configuration dynamically at runtime from Firebase Hosting's reserved "/__/firebase/init.json" endpoint so zero API keys or project secrets are hardcoded in tracked source files
    And "git status" must confirm that local ".firebaserc", "firebase.json", and ".firebase/" cache files are never staged or committed

  Scenario: Self-contained ES module import map including Firebase Web SDKs and XR Blocks
    Given Firebase Hosting deploys strictly from "demos/rearview/" ("hosting.public": ".")
    And parent relative paths outside the Hosting root (such as "../../build/xrblocks.js") are unreachable on Firebase CDN
    When "demos/rearview/index.html" is loaded on "https://xrblocks-rearview.web.app" or in the local Firebase Hosting Emulator
    Then its browser-native "<script type=\"importmap\">" must resolve "firebase/app", "firebase/auth", "firebase/firestore", "xrblocks", "xrblocks/addons/", "three", "@pmndrs/uikit", and text dependencies from pinned HTTPS ESM CDNs
    And Rearview should boot, authenticate, sync Firestore preferences, and enter WebXR cleanly as a standalone static site with zero bundler build step required

  Scenario: Enforcing WebXR, USB camera, and Google Sign-In popup-compatible HTTP headers
    Given "firebase.json" (and "firebase.json.example") configures custom HTTP response headers for Firebase Hosting
    When ChromeXR requests HTML, JS, or CSS assets from "https://xrblocks-rearview.web.app"
    Then Firebase Hosting should serve:
      | HeaderName              | HeaderValue                                       | Purpose                                                           |
      | Permissions-Policy      | camera=(self), xr-spatial-tracking=(self)         | Explicitly allows first-party USB camera & WebXR while blocking 3P|
      | Cache-Control           | no-cache, no-store, must-revalidate               | Prevents stale ES module / CSS cache mismatches on XR glasses     |
      | X-Content-Type-Options  | nosniff                                           | Prevents MIME-type sniffing attacks                               |
      | Referrer-Policy         | strict-origin-when-cross-origin                   | Protects origin privacy on external CDN module fetches            |
    And Hosting must not set restrictive "Cross-Origin-Opener-Policy: same-origin" headers that would block Firebase Google Sign-In OAuth popups

  Scenario: Excluding Firestore rules, design specs, tests, and config templates from the public CDN bundle
    Given "demos/rearview/" contains backend rules ("firestore.rules", "firestore.indexes.json") and development folders ("design/**", "tests/**")
    When "npx -y firebase-tools@latest deploy --only hosting,firestore,auth" runs from "demos/rearview/"
    Then "hosting.ignore" must exclude "firestore.rules", "firestore.indexes.json", "design/**", "tests/**", "README.md", "firebase.json*", ".firebaserc*", ".gitignore", "**/.*", and "**/node_modules/**"
    And only the minimal production client assets ("index.html", "styles.css", "main.js", "firebase-config.js", "services/**", "xr/**") should be uploaded to Firebase Hosting CDN

  Scenario: End-to-end verification from local Hosting Emulator to live "xrblocks-rearview" deployment
    Given "xrblocks-rearview" is active in "demos/rearview/" with Google Sign-In and Cloud Firestore provisioned
    When the developer runs "npx -y firebase-tools@latest emulators:start --only hosting"
    Then Rearview should run locally at "http://localhost:5000" serving "/__/firebase/init.json" automatically
    When the developer deploys live ("npx -y firebase-tools@latest deploy --only hosting,firestore,auth")
    Then Firebase Hosting should publish Rearview at "https://xrblocks-rearview.web.app" and "https://xrblocks-rearview.firebaseapp.com" with zero-config SSL
    And XREAL Aura can open "https://xrblocks-rearview.web.app" wirelessly in ChromeXR, sign in with Google to restore window position preferences, and plug the UVC camera directly into its USB-C port
