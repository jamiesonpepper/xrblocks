@neurodivergent @focus @reassurance @cognitive-support
Feature: Neurodivergent Background Safety Net and Instant Live Reassurances
  As a neurodivergent user who can experience hyperfocus, distraction, sensory overload, or anxiety about missing something important
  I want a calm, unobtrusive F.R.I.D.A.Y.-style assistant that quietly watches for real risks and offers instant live reassurances when I ask
  So that I can stay focused on my tasks without constant notifications while feeling safe and supported

  Background:
    Given the user is authenticated and Guardian Mode is active with the "Neurodivergent" profile
    And the baseline interface is set to Low-Stimulation mode with calm tone and minimal clutter

  Scenario: Staying silent and low-stimulation during safe routine activity
    Given the user is focused on cooking, working, studying, or walking in a calm environment
    When no Tier 2 caution or Tier 3 hazard conditions are detected
    Then Aurallision should remain completely silent and avoid unsolicited chatter or pop-ups
    And only a minimal, steady ambient indicator should confirm that Guardian Mode is quietly watching

  Scenario: Catching real-world safety risks during hyperfocus or distraction
    Given the user is deeply focused on a task or wearing noise-canceling headphones
    When the camera or microphone detects an emerging hazard such as:
      | ScenarioExample                                              | UrgencyTier |
      | Pot boiling over or smoke rising from a stove                | Tier 3      |
      | Sink faucet overflowing or water spreading on the floor      | Tier 2      |
      | Approaching vehicle or cyclist while user looks at a screen  | Tier 3      |
      | Door left propped open or smoke/CO alarm sounding            | Tier 3      |
      | Someone standing nearby trying to speak to the user          | Tier 2      |
    Then Aurallision should deliver a calm, direct, non-alarmist alert stating what is happening and the simplest next step
    And Tier 3 safety alerts should always override "Quiet / Focus Mode" so critical dangers are never suppressed

  Scenario: Providing instant, live, grounding reassurances on demand
    Given the user feels uncertain or anxious about something in their environment
    When the user asks a quick live question while pointing the camera or letting the mic listen, such as:
      | UserQuestion                                         | ExpectedReassuranceBehavior                                              |
      | "Did I turn off the stove?"                          | Checks live camera view and confirms burner/knob state calmly and clearly|
      | "What was that loud noise? Is it anything bad?"      | Identifies sound (e.g., garbage truck or thunder) and reassures calmly   |
      | "Am I safe to cross or is anything coming?"          | Scans visible surroundings and reports clearly without overwhelming data |
      | "Did I leave my bag or keys on the table?"           | Scans table in view and confirms whether items are present               |
    Then Gemini Live should respond in under 1 second with a grounded, factual, reassuring answer
    And if Aurallision cannot clearly see or hear enough to be certain, it should say so calmly and guide the user on how to check

  Scenario: Sensory throttling and anti-overload controls
    Given the user is in a busy or loud environment (such as a crowded street or grocery store)
    When multiple low-priority sounds and movements occur simultaneously
    Then Aurallision should suppress Tier 1 ambient noise and batch non-urgent cues according to the user's Sensory Budget setting
    And the user should be able to activate "Quiet Shield" via voice ("Quiet mode") or a single gesture to allow only Tier 3 safety hazards and direct user-initiated questions

  Scenario: Gentle step-by-step situational clarity when overwhelmed
    Given the user says "I'm overwhelmed, what's going on around me?" or "Help me orient"
    When Aurallision responds
    Then it should use a slow, steady, reassuring voice (or clean single-line text cards if visual-only)
    And it should summarize only the 2 to 3 most relevant facts (e.g., "You're safe; the noise is construction across the street; the quiet exit is to your left")
    And it should avoid dense lists, flashing animations, or urgent red styling unless an actual Tier 3 hazard exists
