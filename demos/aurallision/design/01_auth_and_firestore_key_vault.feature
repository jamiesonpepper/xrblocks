@auth @security @firestore
Feature: Google Authentication and Per-User Firestore Gemini API Key Vault
  As an Aurallision user
  I want to sign in with my Google account and securely store my own Gemini API key in Cloud Firestore
  So that I can power real-time Gemini Live sessions across my XR and web devices while guaranteeing that no other user can ever access or modify my key

  Background:
    Given the Aurallision application is hosted on Firebase Hosting within the configured GCP project
    And Firebase Authentication with Google Sign-In is enabled
    And Cloud Firestore is initialized with strict per-user security rules

  Scenario: Signing in with a Google account via Firebase Authentication
    Given an unauthenticated user opens Aurallision in a WebXR headset or web browser
    When the user activates the "Sign in with Google" action
    And completes the Google OAuth sign-in flow
    Then Firebase Authentication should issue a verified session with the user's unique UID
    And the application should display the authenticated user's account identity and a "Sign out" control
    And the application should attempt to load the user's configuration from Firestore path "users/{uid}/secrets/gemini"

  Scenario: Storing a user's Gemini API key strictly under their authenticated Firestore document
    Given User Alice is authenticated via Google Sign-In with UID "uid_alice_001"
    When Alice enters her Gemini API key in the masked API key input field
    And saves her configuration
    Then the application should validate that the Gemini API key is non-empty and passes a lightweight Gemini API check
    And the application should write the key record strictly to Firestore document "users/uid_alice_001/secrets/gemini"
    And the stored document should record ownership metadata including "ownerUid: uid_alice_001" and an "updatedAt" server timestamp
    And the UI should mask the saved key so it is never displayed in plain text by default
    And Aurallision should initialize the Gemini Live client using Alice's retrieved API key

  Scenario: Enforcing Firestore security rules to prevent cross-user API key access
    Given User Alice with UID "uid_alice_001" has stored her Gemini API key at "users/uid_alice_001/secrets/gemini"
    And User Bob is authenticated via Google Sign-In with UID "uid_bob_002"
    When Bob attempts to read Firestore document "users/uid_alice_001/secrets/gemini"
    Then Firestore security rules should reject the read with "PERMISSION_DENIED"
    When Bob attempts to create, update, or delete Firestore document "users/uid_alice_001/secrets/gemini"
    Then Firestore security rules should reject the write with "PERMISSION_DENIED"
    When Bob attempts to list the top-level "users" collection
    Then Firestore security rules should reject the query with "PERMISSION_DENIED"
    And Bob's UI should only show Bob's own key state or an empty setup prompt

  Scenario: Blocking all unauthenticated reads and writes to Firestore
    Given no user is currently signed in to Firebase Authentication
    When any client attempts to read or write any document under "users/{anyUid}/secrets/gemini" or "users/{anyUid}/settings/profile"
    Then Firestore security rules should deny the request with "PERMISSION_DENIED"
    And the application should prevent starting a Gemini Live session until authentication and a valid API key are present

  Scenario: Updating or revoking a stored Gemini API key
    Given User Alice with UID "uid_alice_001" has an active Gemini API key stored in Firestore
    When Alice replaces her Gemini API key with a newly generated key and saves
    Then Firestore document "users/uid_alice_001/secrets/gemini" should be updated with the new key
    And any active Gemini Live session should gracefully reconnect using the new key
    When Alice selects "Delete Saved API Key" and confirms
    Then Firestore document "users/uid_alice_001/secrets/gemini" should be deleted
    And any active Gemini Live session should be terminated immediately
    And any locally cached key copy for "uid_alice_001" should be purged from browser storage

  Scenario: Handling an invalid, expired, or quota-exceeded Gemini API key
    Given User Alice is authenticated with UID "uid_alice_001"
    And her stored Gemini API key is revoked or has exceeded its API quota
    When Aurallision attempts to open a Gemini Live session
    Then the application should surface an accessible error alert tailored to Alice's active modality
    And it should prompt Alice to update her Gemini API key without exposing the raw key string in error logs or UI text

  Scenario: Signing out or switching Google accounts clears all sensitive state
    Given User Alice with UID "uid_alice_001" is signed in with an active Gemini Live session and live sensors
    When Alice activates "Sign out"
    Then Aurallision should immediately close the Gemini Live WebSocket session
    And Aurallision should stop all active microphone and camera tracks
    And Aurallision should clear Alice's API key and profile data from in-memory state and session storage
    When User Bob with UID "uid_bob_002" signs in on the same device
    Then Aurallision should load only Bob's Firestore profile and Bob's Gemini API key from "users/uid_bob_002/..."
    And none of Alice's credentials, transcripts, or preferences should be accessible to Bob
