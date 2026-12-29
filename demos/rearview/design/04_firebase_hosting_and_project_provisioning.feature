@firebase @hosting @https @security @deployment @chromexr
Feature: Standalone Firebase Hosting Deployment in a Net-New Firebase Project
  As an XREAL Aura developer and wearer
  I want Rearview packaged as a self-contained static web app and hosted on a net-new Firebase Hosting project over HTTPS
  So that ChromeXR on XREAL Aura can load Rearview wirelessly over trusted HTTPS while leaving the physical USB-C port completely free for the external USB-C camera

  Background:
    Given Rearview is a 100% client-side static ES module application located in "demos/rearview/"
    And both WebXR ("immersive-ar") and W3C MediaDevices ("getUserMedia" / "enumerateDevices") require a trusted browser Secure Context (HTTPS or localhost)

  Scenario: Provisioning a net-new Firebase project without committing project IDs to Git
    Given the repository tracks reusable templates "demos/rearview/.firebaserc.example" and "demos/rearview/firebase.json.example"
    And "demos/rearview/.gitignore" excludes ".firebaserc", "firebase.json", ".firebase/", and "firebase-debug*.log"
    When a net-new Firebase project is created and bound locally inside "demos/rearview/"
    Then local ".firebaserc" and "firebase.json" should point to the new Firebase Project ID for CLI deployments
    And "git status" must confirm that no project-specific ".firebaserc", "firebase.json", or CLI cache files are staged or tracked in version control

  Scenario: Self-contained ES module import map decoupling Rearview from parent workspace build folders
    Given Firebase Hosting deploys strictly from "demos/rearview/" ("hosting.public": ".")
    And parent relative paths outside the Hosting root (such as "../../build/xrblocks.js") are unreachable on Firebase CDN
    When "demos/rearview/index.html" is loaded on Firebase Hosting or in the local Firebase Hosting Emulator
    Then its browser-native "<script type=\"importmap\">" must resolve "xrblocks", "xrblocks/addons/", "three", "@pmndrs/uikit", and text dependencies from pinned HTTPS ESM CDNs
    And Rearview should boot and enter WebXR cleanly as a standalone static site with zero server-side runtime or bundler build step required

  Scenario: Enforcing WebXR and USB camera Permissions-Policy, security headers, and cache freshness
    Given "firebase.json" (and "firebase.json.example") configures custom HTTP response headers for Firebase Hosting
    When ChromeXR requests HTML, JS, or CSS assets from "https://<project-id>.web.app"
    Then Firebase Hosting should serve:
      | HeaderName              | HeaderValue                                       | Purpose                                                           |
      | Permissions-Policy      | camera=(self), xr-spatial-tracking=(self)         | Explicitly allows first-party USB camera & WebXR while blocking 3P|
      | Cache-Control           | no-cache, no-store, must-revalidate               | Prevents stale ES module / CSS cache mismatches on XR glasses     |
      | X-Content-Type-Options  | nosniff                                           | Prevents MIME-type sniffing attacks                               |
      | Referrer-Policy         | strict-origin-when-cross-origin                   | Protects origin privacy on external CDN module fetches            |

  Scenario: Excluding design specs, tests, and config templates from the public CDN bundle
    Given "demos/rearview/" contains development-only folders ("design/**", "tests/**") and template dotfiles
    When "npx -y firebase-tools@latest deploy --only hosting" runs from "demos/rearview/"
    Then "hosting.ignore" must exclude "design/**", "tests/**", "README.md", "firebase.json*", ".firebaserc*", ".gitignore", "**/.*", and "**/node_modules/**"
    And only the minimal production web application assets ("index.html", "styles.css", "main.js", "services/**", "xr/**") should be uploaded to Firebase Hosting

  Scenario: End-to-end verification from local Hosting Emulator to Preview Channel and Live HTTPS URL
    Given the net-new Firebase project is active in "demos/rearview/"
    When the developer runs "npx -y firebase-tools@latest emulators:start --only hosting"
    Then Rearview should run locally at "http://localhost:5000" (a valid Secure Context) for desktop USB webcam verification
    When the developer deploys to a preview channel or live Hosting ("npx -y firebase-tools@latest deploy --only hosting")
    Then Firebase Hosting should publish Rearview at "https://<project-id>.web.app" with zero-config SSL
    And XREAL Aura can open the HTTPS URL directly over Wi-Fi in ChromeXR while keeping its USB-C port dedicated to the external UVC camera
