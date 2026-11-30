@blind @low-vision @audible-guardian @accessibility
Feature: Blind and Low Vision Audible & Spatial Guardian
  As a Blind or Low Vision user
  I want an always-on camera (paired with microphone voice control) to proactively warn me of immediate physical hazards and answer live questions about my surroundings
  So that I can navigate unfamiliar spaces safely and independently even when tactile paving, Braille signage, or audible crosswalk signals are absent

  Background:
    Given the user is authenticated and Guardian Mode is active with the "Blind / Low Vision" profile
    And the always-on camera and microphone streams are connected to Gemini Live
    And concise spoken audio, urgency earcons, and haptic feedback are enabled

  Scenario Outline: Proactive sub-second warnings for immediate physical hazards
    Given the user is walking or moving with the camera facing forward
    When the live video stream detects "<VisualHazard>" entering the user's path
    Then within 1 second Aurallision should play a Tier 3 warning earcon and speak a concise directional warning "<SpokenGuidance>"
    And if the device supports spatial audio, the alert should pan toward the hazard's horizontal direction
    And Aurallision should immediately interrupt any lower-priority narration to deliver the warning

    Examples:
      | VisualHazard                                    | SpokenGuidance                              |
      | Fast-approaching cyclist from the right         | Cyclist fast on your right — pause          |
      | Unmarked downward stairs or curb drop-off ahead | Drop-off step directly ahead                |
      | Low-hanging tree branch or open cabinet at head | Head-height obstacle straight ahead         |
      | Wet floor sign or large puddle in path          | Wet floor ahead, clear to your left         |
      | Vehicle backing out of a driveway on the left   | Car reversing at 10 o'clock — stop          |

  Scenario: Using consistent clock-face and distance conventions for spatial clarity
    Given Aurallision reports an obstacle, doorway, or landmark to a Blind/Low Vision user
    When speaking directional guidance
    Then Aurallision should consistently use relative clock-face directions (e.g., "12 o'clock", "2 o'clock", "10 o'clock") or simple left/right/ahead cues
    And it should express proximity in plain human terms (e.g., "two steps ahead", "arm's reach on your left")
    And it should keep urgent guidance under 7 words to minimize reaction time

  Scenario: Bridging missing audible crosswalk and transit accessibility supports
    Given the user is approaching an intersection that lacks an audible pedestrian signal (APS)
    When the user asks "What does the crosswalk signal say?" or enters Crosswalk Assist check
    Then Aurallision should inspect the live camera feed and report the signal state and visible traffic context (e.g., "Don't Walk hand is lit; cars moving left to right")
    And Aurallision should explicitly state if the signal is occluded, blurry, or out of frame rather than guessing
    And Aurallision should remind the user when confidence is low so the user never relies on an uncertain visual reading

  Scenario: Instant on-demand reading of signs, displays, menus, and product labels
    Given the user points the headset or phone camera toward printed or digital text without Braille
    When the user asks "What does that sign say?" or "Read this label"
    Then Gemini Live should read the relevant text aloud immediately in a natural conversational voice
    And when asked follow-up questions (e.g., "Any allergens?" or "Which button is Floor 4?"), Aurallision should answer directly from the live camera view without restarting a capture flow

  Scenario: Hands-free F.R.I.D.A.Y.-style scene scanning and object finding
    Given the user is in an unfamiliar room or looking for a dropped or misplaced item
    When the user asks "Describe the room briefly" or "Where are my keys?"
    Then Aurallision should guide the user gently if panning is needed (e.g., "Pan slightly right")
    And once located, Aurallision should confirm the object's position clearly (e.g., "Keys on the counter at 1 o'clock, about arm's reach")

  Scenario: Low-vision high-contrast visual reinforcement mode
    Given a user has Low Vision and enables both Audible Guidance and High-Contrast Visual Reinforcement
    When a Tier 2 or Tier 3 obstacle is detected
    Then Aurallision should pair the concise spoken warning with a large, high-contrast directional highlight in the HUD
    And the visual overlay should never rely solely on color to communicate urgency
