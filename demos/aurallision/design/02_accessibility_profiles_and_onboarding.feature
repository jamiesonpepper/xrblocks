@accessibility @onboarding @profiles @firestore
Feature: Accessible Onboarding, Multi-Modal Profiles, and Sensor Consent
  As a Deaf/Hard of Hearing, Blind/Low Vision, or Neurodivergent user
  I want an onboarding flow that works effortlessly with my preferred senses and lets me combine assistance profiles
  So that Aurallision adapts to my exact needs from the very first screen and syncs my preferences securely across devices

  Background:
    Given the user is signed in with their Google account via Firebase Authentication
    And Aurallision is running in a WebXR headset, smart glasses, or web browser

  Scenario: Modality-first accessible entry screen
    Given a first-time user opens Aurallision after signing in
    When the onboarding screen loads
    Then every interactive control should have full semantic ARIA labels, keyboard navigation, and screen-reader announcements
    And a high-contrast visual layout with clear iconography should be immediately visible without relying on audio cues
    And an optional gentle voice-guided setup prompt should be available for users who prefer hands-free or eyes-free onboarding

  Scenario Outline: Selecting a primary accessibility profile preset
    Given the user is on the profile selection step
    When the user selects the "<ProfilePreset>" preset
    Then Aurallision should preconfigure default inputs, outputs, and alert tone as follows:
      | ProfilePreset      | DefaultSensors        | PrimaryOutputs                         | BaselineStyle                 |
      | Deaf / HoH         | Microphone + Camera   | Spatial Visual HUD, Captions, Haptics  | Visual-first, silent audio    |
      | Blind / Low Vision | Camera + Microphone   | Spatial Speech, Earcons, Haptics       | Eyes-free, concise audio      |
      | Neurodivergent     | Microphone + Camera   | Calm Visual/Audio Cues, Reassurances   | Low-stimulation, quiet idle   |

    Examples:
      | ProfilePreset      |
      | Deaf / HoH         |
      | Blind / Low Vision |
      | Neurodivergent     |

  Scenario: Composing blended multi-accessibility profiles
    Given a user has intersecting needs (such as Hard of Hearing and ADHD, or Low Vision and Autism)
    When the user selects multiple presets or toggles individual channels in Profile Customization
    Then Aurallision should allow independent configuration of:
      | Setting                | Configurable Options                                              |
      | Active Sensors         | Microphone only, Camera only, Both Microphone and Camera          |
      | Alert Outputs          | Visual HUD, Live Captions, Spoken Audio, Earcons, Haptics         |
      | Verbosity              | Minimal (Hazards Only), Concise (Balanced), Detailed (Descriptive)|
      | Speech Rate & Voice    | Adjustable speed (0.8x to 1.8x), calm/neutral voice selection     |
      | Visual Contrast & Size | Standard, High Contrast, Large Text, Colorblind-safe palettes     |
      | Personal Trigger Words | User's name, family names, or custom alert keywords               |

  Scenario: Transparent sensor permission requests with clear fallback behavior
    Given the user has chosen a profile requiring microphone and camera access
    When Aurallision requests browser or WebXR sensor permissions
    Then the app should clearly explain why each sensor is used and that audio/video is streamed live to Gemini using the user's own API key
    When the user grants microphone permission but denies camera permission
    Then Aurallision should not crash or block entry
    And it should activate in Audio-Only mode with a clear indicator that visual hazard detection is unavailable until camera access is enabled

  Scenario: Persisting accessibility profiles strictly under the user's Firestore account
    Given User Alice with UID "uid_alice_001" customizes her profile settings and trigger words
    When Alice saves her profile
    Then Aurallision should store the preferences at Firestore document "users/uid_alice_001/settings/profile"
    And Firestore security rules should restrict read/write access on "users/uid_alice_001/settings/profile" exclusively to "uid_alice_001"
    When Alice signs in later on another device (e.g., switching from desktop browser to an XR headset)
    Then Aurallision should automatically restore Alice's exact accessibility profile and thresholds
