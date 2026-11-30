@deaf @hoh @visual-guardian @accessibility
Feature: Deaf and Hard of Hearing Visual & Haptic Guardian
  As a Deaf or Hard of Hearing user
  I want an always-on microphone (optionally paired with camera context) to translate urgent environmental sounds, spoken callouts, and public announcements into immediate visual and haptic cues
  So that I stay safe and aware even in environments that lack visual alarms, captions, or deaf accessibility supports

  Background:
    Given the user is authenticated and Guardian Mode is active with the "Deaf / HoH" profile
    And the always-on microphone stream is connected to Gemini Live
    And visual HUD alerts, live captions, and haptic feedback are enabled

  Scenario Outline: Detecting and visually alerting critical environmental hazards
    Given the user is navigating an indoor or outdoor space
    When the microphone captures a "<SoundEvent>"
    Then within 1 second Aurallision should display a Tier 3 high-contrast alert banner with a distinct hazard icon and label "<AlertLabel>"
    And Aurallision should trigger a peripheral visual edge-pulse in the XR HUD or viewport
    And Aurallision should trigger a Tier 3 urgent haptic pulse pattern if the device supports haptics

    Examples:
      | SoundEvent                                  | AlertLabel                    |
      | Smoke detector or building fire alarm       | FIRE ALARM — EVACUATE         |
      | Approaching emergency vehicle siren         | SIREN APPROACHING             |
      | Loud car horn or screeching tires nearby    | VEHICLE HORN NEARBY           |
      | Glass shattering or heavy crash behind user | LOUD CRASH DETECTED           |
      | Dog barking aggressively at close range     | AGGRESSIVE BARKING NEARBY     |

  Scenario: Directional sound-to-visual cueing using camera and audio context
    Given both microphone and camera streams are active
    When an approaching siren or vehicle horn is detected while the camera sees a vehicle entering from the left side of the frame
    Then Aurallision should anchor a directional warning arrow and edge glow on the left periphery of the user's view
    And if the sound source is outside the camera's field of view (e.g., behind the user)
    Then Aurallision should display a "CHECK BEHIND / AROUND" directional cue rather than guessing a false front direction

  Scenario: Alerting when someone calls the user's name or tries to get their attention
    Given the user has configured personal trigger names <name> in their profile
    When a nearby person says "Hey <name>, watch out!" or "Excuse me!" directed toward the user
    Then Aurallision should trigger a Tier 2 visual highlight and gentle double-tap haptic cue
    And it should immediately surface the live captioned phrase with emphasis on the trigger word

  Scenario: Bridging missing physical accessibility supports in public spaces
    Given the user is in an airport, train station, waiting room, or office without visual display boards or captions
    When an overhead PA announcement begins (e.g., gate change, boarding call, or safety notice)
    Then Aurallision should classify the audio as a "PA ANNOUNCEMENT"
    And it should stream real-time readable captions to the visual HUD with a highlighted summary tag (e.g., "Gate B12 — Now Boarding")
    And it should keep the announcement readable in a quick-scroll recent log so the user does not miss details if they glance away

  Scenario: Everyday household sound awareness when visual indicators are missing
    Given the user is at home in Guardian Mode
    When the microphone detects a non-visual domestic cue such as a knocking door, ringing doorbell, boiling kettle, timer beeping, or running water
    Then Aurallision should show a Tier 2 visual notification badge identifying the sound (e.g., "Doorbell / Knocking" or "Timer Beeping")
    And the user should be able to dismiss or acknowledge the alert with a single tap, pinch gesture, or head nod

  Scenario: Live conversational captioning with low-latency visual readability
    Given the user is having a face-to-face conversation or visiting a service counter without a captioning screen
    When another person speaks within range of the microphone
    Then Aurallision should display rolling live captions in the lower-peripheral safe zone of the XR or web view
    And captions should clearly distinguish speech from non-speech environmental tags (e.g., "[Knock at door]", "[Phone ringing]")
    And the user should be able to reply via text-to-speech or quick-reply cards if they want Aurallision to speak aloud on their behalf
