@auth @firestore @preferences @security @multiuser
Feature: Optional Google Authentication and Per-User Cloud Firestore VDO.Ninja & Window Preferences
  As an XREAL Aura or WebXR headset wearer using Rearview across sessions and devices
  I want an optional "Sign in with Google" flow matching Aurallision and XRHome that saves my VDO.Ninja view link, selected window position, and mirror settings in Cloud Firestore under my isolated Google UID
  So that my VDO.Ninja link pre-fills on the initial screen without re-typing long URLs on AR glasses, while remaining strictly inaccessible to any other user and still allowing instant guest use without sign-in

  Background:
    Given Rearview is hosted on Firebase project "xrblocks-rearview"
    And Firebase Web SDK configuration is loaded dynamically at runtime from "/__/firebase/init.json"
    And Firebase Authentication is configured with the Google Sign-In provider ("sign_in_provider == 'google.com'")
    And Cloud Firestore enforces strict per-user security rules on "users/{uid}/settings/preferences"

  Scenario: Instant guest usage with local storage fallback when not signed in
    Given an unauthenticated user opens Rearview on XREAL Aura or desktop browser
    When the user enters a VDO.Ninja view link on the initial screen prompt and selects a window position (such as "top-right") without signing in
    Then Rearview must allow full VDO.Ninja WebRTC streaming and window customization immediately without gating behind a login wall
    And persist guest settings (excluding separate plaintext passwords) locally in browser "localStorage"
    And make zero unauthenticated read or write calls to Cloud Firestore

  Scenario: Signing in with Google pre-fills the user's saved VDO.Ninja link and restores spatial layout
    Given Rearview displays a "Sign in with Google" button featuring the Google "G" emblem matching Aurallision and XRHome
    When User Alice activates "Sign in with Google" and completes the Google OAuth popup (or redirect fallback on XR browsers)
    Then Firebase Authentication issues a verified session for Alice's unique UID "uid_alice_001"
    And Rearview reads "users/uid_alice_001/settings/preferences" from Cloud Firestore:
      | ExistingCloudDocState | ExpectedPreferenceBehavior                                                                     |
      | Document exists       | Pre-fills Alice's saved "vdoNinjaLink" on the initial prompt and applies her window position   |
      | Document does not exist| Seeds "users/uid_alice_001/settings/preferences" with Alice's current session preferences      |

  Scenario: Persisting user-selected Window Position, VDO.Ninja link, and mirror preferences per UID
    Given User Alice is signed in via Google Sign-In with UID "uid_alice_001"
    When Alice connects to a VDO.Ninja link (e.g., "https://vdo.ninja/?view=aliceRearCam") or updates her window position, mirror flip, 90-degree mount rotation, window size, curved surface, daylight boost, or calm visuals
    Then Rearview should debounce and write the validated preferences document strictly to "users/uid_alice_001/settings/preferences"
    And strip any sensitive "&password=" query parameter from the persisted "vdoNinjaLink" before saving
    And include immutable ownership metadata "ownerUid: 'uid_alice_001'" and an "updatedAt" server timestamp
    And never write any video frames, camera snapshots, or raw media streams to Cloud Firestore

  Scenario: Strict Cloud Firestore Security Rules preventing cross-user or unauthenticated access
    Given User Alice ("uid_alice_001") has saved her preferences at "users/uid_alice_001/settings/preferences"
    And User Bob is authenticated via Google Sign-In with UID "uid_bob_002"
    When Bob attempts to read, create, update, or delete "users/uid_alice_001/settings/preferences"
    Then Cloud Firestore security rules must reject the request with "PERMISSION_DENIED"
    When Bob or an unauthenticated client attempts to list the "users" or "settings" collections or write unexpected schema fields
    Then Cloud Firestore security rules must reject the request with "PERMISSION_DENIED"

  Scenario: Signing out or switching Google accounts isolates each user's VDO.Ninja link and spatial layout
    Given User Alice ("uid_alice_001") is signed in with "vdoNinjaLink: 'https://vdo.ninja/?view=aliceCam'" and window position "bottom-right"
    And User Bob ("uid_bob_002") has stored "vdoNinjaLink: 'https://vdo.ninja/?view=bobCam'" and window position "top-left"
    When Alice clicks "Sign out"
    Then Rearview should clear Alice's in-memory cloud profile and revert to clean local defaults without touching Alice's saved Firestore document
    When Bob signs in with his Google account on the same glasses or browser
    Then Rearview should load "users/uid_bob_002/settings/preferences", pre-fill "https://vdo.ninja/?view=bobCam", and move the Rearview window to "top-left"
