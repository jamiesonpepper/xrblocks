/**
 * profile-config.js
 * Defines accessibility profile presets (Deaf/HoH, Blind/Low Vision, Neurodivergent),
 * composable profile normalization (strictly matching firestore.rules schema),
 * and dynamic Gemini Live system instructions + alert tool declarations.
 */

export const PROFILE_PRESETS = {
  deaf_hoh: {
    id: 'deaf_hoh',
    label: 'Deaf / Hard of Hearing',
    shortDesc: 'Visual HUD, directional edge-glow, live captions, and haptic hazard alerts.',
    sensors: { microphone: true, camera: true },
    outputs: {
      visualHud: true,
      liveCaptions: true,
      spokenAudio: false,
      earcons: false,
      haptics: true,
    },
    verbosity: 'concise',
    speechRate: 1.0,
    voiceName: 'Aoede',
    visualMode: 'high_contrast',
    calmVisuals: false,
    quietShield: false,
  },
  blind_low_vision: {
    id: 'blind_low_vision',
    label: 'Blind / Low Vision',
    shortDesc: 'Proactive spatial spoken hazard warnings, earcons, and instant scene reading.',
    sensors: { microphone: true, camera: true },
    outputs: {
      visualHud: true,
      liveCaptions: false,
      spokenAudio: true,
      earcons: true,
      haptics: true,
    },
    verbosity: 'concise',
    speechRate: 1.15,
    voiceName: 'Aoede',
    visualMode: 'large_text',
    calmVisuals: false,
    quietShield: false,
  },
  neurodivergent: {
    id: 'neurodivergent',
    label: 'Neurodivergent Focus & Reassurance',
    shortDesc: 'Quiet background safety net during hyperfocus with calm live reassurances on demand.',
    sensors: { microphone: true, camera: true },
    outputs: {
      visualHud: true,
      liveCaptions: true,
      spokenAudio: true,
      earcons: true,
      haptics: true,
    },
    verbosity: 'minimal',
    speechRate: 0.95,
    voiceName: 'Aoede',
    visualMode: 'standard',
    calmVisuals: true,
    quietShield: true,
  },
};

export const VALID_VERBOSITIES = ['minimal', 'concise', 'detailed'];
export const VALID_VISUAL_MODES = [
  'standard',
  'high_contrast',
  'large_text',
  'colorblind_safe',
];

export function createDefaultProfile(presetIds = ['deaf_hoh']) {
  const validPresets = presetIds.filter((id) => PROFILE_PRESETS[id]);
  const selected = validPresets.length ? validPresets : ['deaf_hoh'];
  const base = PROFILE_PRESETS[selected[0]];

  // Merge multi-preset selections so blended profiles enable union of helpful channels.
  const merged = {
    presets: selected.slice(0, 5),
    sensors: { ...base.sensors },
    outputs: { ...base.outputs },
    verbosity: base.verbosity,
    speechRate: base.speechRate,
    voiceName: base.voiceName,
    visualMode: base.visualMode,
    calmVisuals: base.calmVisuals,
    quietShield: base.quietShield,
    triggerWords: [],
  };

  for (let i = 1; i < selected.length; i++) {
    const p = PROFILE_PRESETS[selected[i]];
    merged.sensors.microphone = merged.sensors.microphone || p.sensors.microphone;
    merged.sensors.camera = merged.sensors.camera || p.sensors.camera;
    merged.outputs.visualHud = merged.outputs.visualHud || p.outputs.visualHud;
    merged.outputs.liveCaptions = merged.outputs.liveCaptions || p.outputs.liveCaptions;
    merged.outputs.spokenAudio = merged.outputs.spokenAudio || p.outputs.spokenAudio;
    merged.outputs.earcons = merged.outputs.earcons || p.outputs.earcons;
    merged.outputs.haptics = merged.outputs.haptics || p.outputs.haptics;
    if (p.calmVisuals) merged.calmVisuals = true;
    if (p.visualMode === 'high_contrast' || p.visualMode === 'large_text') {
      merged.visualMode = p.visualMode;
    }
  }

  return normalizeProfile(merged);
}

const STANDALONE_STOPWORDS = new Set([
  'a',
  'an',
  'and',
  'are',
  'at',
  'be',
  'by',
  'for',
  'from',
  'i',
  'in',
  'is',
  'it',
  'me',
  'my',
  'of',
  'on',
  'or',
  'so',
  'the',
  'to',
  'up',
  'us',
  'we',
]);

/**
 * Parses a user's personal trigger input into a normalized array of phrases/keywords
 * (max 20 items, each <= 64 chars to strictly satisfy Firestore security rules).
 * Supports:
 * - Comma / semicolon / newline separated phrases: `Jamie, excuse me, hey dad`
 * - Space-separated keywords: `Jamie Mom Dad` -> `['Jamie', 'Mom', 'Dad']`
 * - Quoted multi-word phrases mixed with spaces: `"excuse me" Jamie Mom`
 * - Two-to-four word unquoted phrases like `excuse me` (retains full phrase without
 *   creating false-positive standalone stopwords like `me`).
 */
export function parseTriggerPhrases(rawInput) {
  if (Array.isArray(rawInput)) {
    const out = [];
    const seen = new Set();
    for (const item of rawInput) {
      const s = String(item || '').trim().replace(/\s+/g, ' ').slice(0, 64);
      if (!s) continue;
      const lower = s.toLowerCase();
      if (!seen.has(lower)) {
        seen.add(lower);
        out.push(s);
      }
      if (out.length >= 20) break;
    }
    return out;
  }

  let text = String(rawInput || '').trim();
  if (!text) return [];

  const results = [];
  const seen = new Set();
  const addPhrase = (candidate) => {
    const cleaned = String(candidate || '')
      .trim()
      .replace(/\s+/g, ' ')
      .slice(0, 64);
    if (!cleaned || results.length >= 20) return;
    const key = cleaned.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      results.push(cleaned);
    }
  };

  // 1. Extract any explicitly quoted multi-word phrases ("excuse me" or 'hey you')
  text = text.replace(/"([^"]+)"|'([^']+)'/g, (_match, dq, sq) => {
    addPhrase(dq || sq);
    return ' ';
  });

  const remainder = text.trim();
  if (!remainder) return results;

  const hasExplicitDelimiters = /[,;\n|]/.test(remainder);
  if (hasExplicitDelimiters) {
    // Comma/semicolon separated: keep each comma-delimited phrase or keyword intact verbatim
    const segments = remainder.split(/[,;\n|]+/);
    for (const seg of segments) {
      addPhrase(seg);
    }
  } else {
    // Pure space-separated input (no commas)
    const words = remainder.split(/\s+/).filter(Boolean);
    const hasStopword = words.some((w) =>
      STANDALONE_STOPWORDS.has(w.toLowerCase())
    );
    if (words.length >= 2 && words.length <= 4 && hasStopword) {
      // E.g. "excuse me" or "talk to me" -> keep the full phrase intact
      addPhrase(words.join(' '));
    } else {
      for (const w of words) {
        const cleanWord = w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
        if (
          cleanWord.length >= 2 &&
          !STANDALONE_STOPWORDS.has(cleanWord.toLowerCase())
        ) {
          addPhrase(cleanWord);
        }
      }
      if (!results.length) {
        addPhrase(words.join(' '));
      }
    }
  }

  return results;
}

/**
 * Normalizes any profile object to strictly match the Firestore security rules schema
 * for `users/{uid}/settings/profile`.
 */
export function normalizeProfile(raw = {}) {
  const presets = Array.isArray(raw.presets)
    ? raw.presets
        .map((s) => String(s || '').trim().slice(0, 32))
        .filter(Boolean)
        .slice(0, 5)
    : ['deaf_hoh'];

  const triggerWords = parseTriggerPhrases(raw.triggerWords ?? []);

  const rawRate = Number(raw.speechRate);
  const speechRate = Number.isFinite(rawRate)
    ? Math.min(2.0, Math.max(0.5, Math.round(rawRate * 100) / 100))
    : 1.0;

  return {
    presets,
    sensors: {
      microphone: Boolean(raw.sensors?.microphone ?? true),
      camera: Boolean(raw.sensors?.camera ?? true),
    },
    outputs: {
      visualHud: Boolean(raw.outputs?.visualHud ?? true),
      liveCaptions: Boolean(raw.outputs?.liveCaptions ?? true),
      spokenAudio: Boolean(raw.outputs?.spokenAudio ?? true),
      earcons: Boolean(raw.outputs?.earcons ?? true),
      haptics: Boolean(raw.outputs?.haptics ?? true),
    },
    verbosity: VALID_VERBOSITIES.includes(raw.verbosity)
      ? raw.verbosity
      : 'concise',
    speechRate,
    voiceName: String(raw.voiceName || 'Aoede').slice(0, 64),
    visualMode: VALID_VISUAL_MODES.includes(raw.visualMode)
      ? raw.visualMode
      : 'standard',
    calmVisuals: Boolean(raw.calmVisuals ?? false),
    quietShield: Boolean(raw.quietShield ?? false),
    triggerWords,
  };
}

/**
 * Returns true if ANY Deaf / Hard of Hearing option is active on the profile:
 * - Deaf / HoH preset (`deaf_hoh`) is selected (alone or blended), OR
 * - Live Captions (`outputs.liveCaptions`) is enabled, OR
 * - Visual HUD is enabled with Spoken Audio turned off.
 */
export function hasHardOfHearingOptions(profile) {
  if (!profile) return false;
  const presets = Array.isArray(profile.presets) ? profile.presets : [];
  if (presets.includes('deaf_hoh')) return true;
  if (profile.outputs?.liveCaptions) return true;
  if (profile.outputs?.visualHud && !profile.outputs?.spokenAudio) return true;
  return false;
}

/**
 * Builds the Gemini Live system instruction tailored to the user's active profile
 * and connected camera topology (headset/glasses outward camera + optional VDO.Ninja rear camera).
 */
export function buildGuardianSystemInstruction(profile, runtimeContext = {}) {
  const p = normalizeProfile(profile);
  const presetLabels = p.presets
    .map((id) => PROFILE_PRESETS[id]?.label || id)
    .join(', ');
  const triggers = p.triggerWords.length
    ? `SPOKEN-TO TRIGGER PHRASES (HIGH PRIORITY — Tier 2): Listen continuously for any of these names, keywords, or phrases so the user knows immediately when they are being spoken to: ${p.triggerWords.map((w) => `"${w}"`).join(', ')}. Whenever anyone says any of these phrases or addresses the user directly, immediately invoke emit_guardian_alert with tier=2, category="trigger_name", headline="SPOKEN TO: <matched phrase>", and detail summarizing what the speaker said.`
    : 'Watch for people calling out "excuse me", "watch out", or addressing the user directly, and invoke emit_guardian_alert with tier=2 and category="trigger_name".';

  const cameraDirectives = [];
  if (runtimeContext.opticsMode === 'display_glasses') {
    cameraDirectives.push(
      `- WEARABLE CONTEXT: User is wearing optical see-through display glasses (${runtimeContext.deviceName || 'XREAL Aura'}). They see the physical world directly through clear lenses; local camera feeds are hidden and used strictly by you to inform them of hazards, signs, or surroundings.`
    );
  } else if (runtimeContext.opticsMode === 'passthrough_xr') {
    cameraDirectives.push(
      `- WEARABLE CONTEXT: User is wearing a passthrough XR headset (${runtimeContext.deviceName || 'Meta Quest / Galaxy XR'}). They see native passthrough; local camera feeds are hidden and used strictly by you to inform them.`
    );
  }

  if (runtimeContext.hasVdoRearCam && runtimeContext.hasFrontCam) {
    cameraDirectives.push(
      '- DUAL FRONT + REAR CAMERA STREAM: You will receive full 16:9 frames alternating between "FRONT CAMERA (AHEAD — 12 O\'CLOCK)" and "REAR-FACING CAMERA (BEHIND USER — 6 O\'CLOCK)" (streamed via VDO.Ninja). Carefully inspect every REAR-FACING CAMERA frame for approaching people, cyclists, vehicles, or someone trying to get the user\'s attention from behind, and ALWAYS report hazards or activity seen in REAR-FACING CAMERA frames with direction="behind" (or "6 o\'clock").'
    );
  } else if (runtimeContext.hasVdoRearCam) {
    cameraDirectives.push(
      '- REAR-FACING CAMERA STREAM (VDO.Ninja): All incoming video frames labeled "REAR-FACING CAMERA (BEHIND USER — 6 O\'CLOCK)" come from a live VDO.Ninja rear-facing camera showing what is behind the user. Analyze these images continuously as a rear-facing camera and ALWAYS report hazards, approaching people, vehicles, or activity seen in this feed with direction="behind" (or "6 o\'clock").'
    );
  }

  const enrolledFaces = Array.isArray(runtimeContext.enrolledFaceNames)
    ? runtimeContext.enrolledFaceNames.map((n) => String(n || '').trim()).filter(Boolean)
    : [];
  const enrolledCues = Array.isArray(runtimeContext.enrolledCueNames)
    ? runtimeContext.enrolledCueNames.map((n) => String(n || '').trim()).filter(Boolean)
    : [];

  const localModelDirectives = [
    '- ON-DEVICE LOCAL FACEID & CUSTOM WEBAI MODELS (USER-ENROLLED): The user has expressly enrolled personal on-device Face Recognition (FaceID) and custom sound/video cue models stored in their private vault, and expects you to identify enrolled people by name when they are present.',
    enrolledFaces.length
      ? `  Currently enrolled FaceID people: ${enrolledFaces.join(', ')} (more may be enrolled mid-session via the XR HUD + Train card).`
      : '  (No FaceID profiles were enrolled at session start, though the user can enroll faces mid-session via the XR HUD + Train card.)',
    ...(enrolledCues.length
      ? [`  Currently enrolled custom local cues: ${enrolledCues.join(', ')}.`]
      : []),
    '  FACE & MODEL QUERIES: Whenever the user asks who is in front of them, who is here/present, who they are looking at or talking to, whether a named person is visible, who was just seen, or which faces/local models are trained, invoke `query_local_trained_models` first and use its `currentlyPresentFaces`, `recentlySeenFaces`, and `enrolledFaces` fields as ground truth.',
    '  SILENT TOOL EXECUTION (NO META-NARRATION): Execute `query_local_trained_models` and `emit_guardian_alert` silently in the background. NEVER speak or write tool names, internal rules (such as "call local models when user asks who is here"), or frame-badge tags ("LOCAL FACEID VERIFIED") to the user—respond ONLY with the natural, direct answer (e.g., "Alex is right in front of you at 12 o\'clock.").',
  ];

  const personaDirectives = [];
  if (p.presets.includes('deaf_hoh')) {
    personaDirectives.push(
      '- DEAF / HARD OF HEARING GUARDIAN: Classify urgent environmental sounds immediately (fire/smoke alarms, sirens, car horns, screeching tires, shattering glass, aggressive barking, knocking, doorbells, boiling kettles, timers, overhead PA announcements). Use emit_guardian_alert with accurate direction when visible or "around" when out of view.'
    );
  }
  if (p.presets.includes('blind_low_vision')) {
    personaDirectives.push(
      '- BLIND / LOW VISION GUARDIAN: Proactively warn of immediate physical obstacles (approaching vehicles/cyclists, stairs/drop-offs, head-height hazards, wet floors). Use consistent clock-face directions ("12 o\'clock", "2 o\'clock", "10 o\'clock") and human distances ("two steps ahead", "arm\'s reach"). Never guess occluded traffic/crosswalk signals—explicitly state uncertainty.'
    );
  }
  if (p.presets.includes('neurodivergent')) {
    personaDirectives.push(
      '- NEURODIVERGENT FOCUS & REASSURANCE GUARDIAN: Stay completely silent during safe routine activity. Only interrupt for genuine hazards (stove boiling over/smoke, overflowing water, approaching traffic while distracted, alarms) or when the user asks a direct question. When providing reassurances ("Did I turn off the stove?", "What was that noise?"), be calm, factual, grounding, and limit summaries to 2–3 clear points.'
    );
  }

  const quietRule = p.quietShield
    ? 'QUIET SHIELD IS ACTIVE: Suppress Tier 1 unsolicited commentary and non-critical Tier 2 chatter. ONLY proactively interrupt for Tier 3 critical safety hazards, or answer direct user questions.'
    : 'Stay unobtrusive during safe moments. Proactively alert on Tier 2 cautions and Tier 3 critical hazards.';

  return [
    'You are Aurallision, a real-time F.R.I.D.A.Y. / Spidey-sense situational awareness assistant running on XR Blocks.',
    `Active accessibility profile(s): ${presetLabels || 'General Guardian'}.`,
    `Verbosity preference: ${p.verbosity}.`,
    triggers,
    quietRule,
    ...(cameraDirectives.length ? ['', ...cameraDirectives] : []),
    '',
    ...localModelDirectives,
    '',
    'URGENCY TIERS (ALWAYS call the emit_guardian_alert tool for Tier 2 and Tier 3 events):',
    '- Tier 1 (ambient): Requested descriptions, live reassurance, everyday Q&A.',
    '- Tier 2 (caution): Trigger name callout, PA announcement, doorbell/knock, timer/kettle, wet floor ahead, person trying to get attention.',
    '- Tier 3 (critical): Imminent danger — fast-approaching vehicle/cyclist, fire/smoke alarm, siren nearby, drop-off/stairs ahead, head-height obstacle, stove fire/smoke. Keep headline & speech ultra-concise (3–7 words max) with immediate directional action.',
    '',
    ...personaDirectives,
    '',
    'CRITICAL SAFETY HONESTY: If an object, sign, stove knob, or crosswalk signal is blurry, dark, or out of frame, say so plainly and guide the user to adjust the camera rather than guessing.',
  ].join('\n');
}

/**
 * Gemini Live tool declaration for structured multi-modal alert routing.
 */
export const GUARDIAN_TOOLS = [
  {
    functionDeclarations: [
      {
        name: 'emit_guardian_alert',
        description:
          'Emit a structured situational awareness alert to Aurallision HUD, directional edge-glow, spatial earcons, and haptics. Always invoke for Tier 2 cautions and Tier 3 critical hazards.',
        parameters: {
          type: 'OBJECT',
          properties: {
            tier: {
              type: 'INTEGER',
              description: 'Urgency tier: 1 (ambient/info), 2 (caution/heads-up), 3 (critical hazard — immediate action).',
            },
            category: {
              type: 'STRING',
              description:
                'Short category: alarm, vehicle, obstacle, sound_cue, pa_announcement, trigger_name, domestic, reassurance, hazard.',
            },
            direction: {
              type: 'STRING',
              description:
                'Spatial direction relative to user: left, right, front, behind, around, overhead, or none.',
            },
            headline: {
              type: 'STRING',
              description:
                'Ultra-concise alert headline (3–7 words max for Tier 3, e.g. "CAR REVERSING — 10 O\'CLOCK" or "FIRE ALARM — EVACUATE").',
            },
            detail: {
              type: 'STRING',
              description: 'Optional brief 1-sentence context or calm next step.',
            },
          },
          required: ['tier', 'category', 'direction', 'headline'],
        },
      },
      {
        name: 'query_local_trained_models',
        description:
          'Query Aurallision\'s on-device Front-Camera Face Recognition (FaceID) and custom local WebAI models to check who is currently standing in front of the user right now, whether a specific named person is present, who was recently seen, or which faces and custom cues are enrolled. ALWAYS invoke this tool whenever the user asks who is in front of them, who is here/present, who they are looking at, whether a specific person is visible, or what local faces/models are trained.',
        parameters: {
          type: 'OBJECT',
          properties: {
            personNameFilter: {
              type: 'STRING',
              description:
                'Optional specific person name the user asked about (e.g. "Alex" or "Mom"), or empty string to check everyone currently in view and list all enrolled models.',
            },
          },
        },
      },
    ],
  },
];
