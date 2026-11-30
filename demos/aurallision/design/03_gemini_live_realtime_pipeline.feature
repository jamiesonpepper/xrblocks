@gemini-live @realtime @latency @safety
Feature: Always-On Sub-Second Gemini Live Multimodal Pipeline
  As an Aurallision user relying on real-time situational awareness
  I want continuous microphone and camera streams to connect over the Gemini Live API with sub-second response latency
  So that urgent environmental hazards reach me immediately like a Spidey-sense while routine moments remain calm and efficient

  Background:
    Given the user is authenticated with a valid Gemini API key loaded from Firestore
    And the user has granted the required microphone and/or camera permissions for their active profile
    And the Aurallision Guardian Mode is enabled

  Scenario: Establishing a low-latency bidirectional Gemini Live session
    When the user activates Guardian Mode
    Then Aurallision should open a bidirectional WebSocket session to the Gemini Live API
    And it should configure system instructions tailored to the user's accessibility profile and safety rules
    And it should register structured alert tools for urgency tier, hazard category, spatial direction, and modality output
    And it should confirm "Guardian Active" using the user's preferred feedback channel within 2 seconds of activation

  Scenario: Streaming continuous audio and adaptive-rate video frames
    Given the Gemini Live session is connected
    And the user's profile uses both microphone and camera inputs
    When Guardian Mode is monitoring the environment
    Then Aurallision should stream continuous 16 kHz mono PCM audio chunks via Web Audio Worklet
    And Aurallision should capture and stream compressed camera frames at an adaptive baseline rate (e.g., 1 frame per second when calm)
    When motion, approaching objects, user movement, or a Tier 2 caution cue is detected
    Then Aurallision should dynamically boost the video frame rate (up to 2 to 4 frames per second) to maximize hazard precision
    And it should return to the baseline frame rate once the environment is stable to conserve battery and bandwidth

  Scenario: Delivering Tier 3 critical hazard alerts with sub-second latency and barge-in preemption
    Given the Gemini Live session is actively speaking or displaying a Tier 1 informational response
    When a Tier 3 critical hazard appears in the audio or video stream (such as a fast-approaching vehicle or fire alarm)
    Then the pipeline should preempt and cancel the lower-priority output immediately
    And the time from hazard frame/audio ingestion to first rendered visual, audible, or haptic alert should target under 1000 milliseconds
    And the alert should remain ultra-concise (3 to 7 words max for speech or headline) with clear directional and action guidance

  Scenario: Supporting natural hands-free barge-in by the user
    Given Aurallision is currently narrating a scene description or reassurance
    When the user speaks a new question, says "stop", or triggers a dismiss gesture
    Then Gemini Live Voice Activity Detection (VAD) should immediately interrupt the current output stream
    And Aurallision should flush its queued audio playback buffer within 200 milliseconds
    And it should process the user's new utterance immediately

  Scenario: Structured tool-driven multi-modal alert dispatch
    Given the Gemini Live model detects an environmental event
    When the model emits a structured alert payload containing urgency tier, event type, direction, and concise message
    Then Aurallision should route the alert simultaneously to all enabled output channels for the user's profile:
      | Channel       | Behavior                                                               |
      | Visual HUD    | Renders urgency-coded icon, directional indicator, and short caption   |
      | Spatial Audio | Plays urgency earcon and speaks concise message panned to direction    |
      | Haptics       | Fires distinct vibration pattern mapped to Tier 2 vs Tier 3 urgency    |

  Scenario: Preventing alert fatigue through short-window deduplication
    Given a continuous environmental condition is active (such as a prolonged siren or a stationary hazard already acknowledged)
    When the same hazard persists across consecutive seconds without escalating in proximity or risk
    Then Aurallision should avoid repeating identical full verbal warnings every second
    And it should maintain a subtle persistent visual or low-intensity status indicator until the hazard clears or escalates
    When the hazard escalates (e.g., vehicle closes distance or alarm intensifies)
    Then Aurallision should immediately issue an escalated update

  Scenario: Immediate safety signaling and automatic recovery on connection or sensor drop
    Given Guardian Mode is active and monitoring the user's surroundings
    When the WebSocket connection to Gemini Live drops, the network goes offline, or a sensor track ends unexpectedly
    Then within 1 second Aurallision should present an unmistakable "Guardian Offline — Not Monitoring" warning in the user's active modality
    And it should automatically attempt exponential-backoff reconnection to Gemini Live
    When connectivity and sensor streams are restored
    Then Aurallision should resume monitoring automatically and notify the user with a brief "Guardian Restored" confirmation
