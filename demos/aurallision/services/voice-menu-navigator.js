/**
 * voice-menu-navigator.js
 * Hands-free Voice-Only Menu Navigation controller for Aurallision (2D Setup + 3D WebXR HUD).
 *
 * Dual-engine design avoids hardware microphone conflicts on Quest 3, Galaxy XR, and XREAL Aura:
 * 1. While Guardian Mode is actively streaming microphone audio to Gemini Live, consumes live
 *    `inputAudioTranscription` partial/final transcripts with zero extra mic contention.
 * 2. While on the 2D Setup screen or when Guardian is idle/paused/offline, automatically runs
 *    the browser's native `SpeechRecognition` / `webkitSpeechRecognition` API if supported.
 *
 * Supports both:
 * - Step-by-step cursor traversal ("Open menu", "Next", "Previous", "Select", "Close menu")
 * - Direct one-shot voice commands for tabs, 8-position rear camera placement/sizing/hiding,
 *   quick reassurances, Deaf/HoH spoken phrases, Quiet Shield, Pause/Resume, and Setup/XR entry.
 */

const VOICE_NAV_PREFS_KEY = 'aurallision_voice_nav_prefs';

export function loadVoiceNavPrefs() {
  try {
    const raw = localStorage.getItem(VOICE_NAV_PREFS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        enabled: parsed.enabled !== false,
      };
    }
  } catch {}
  return { enabled: true };
}

export function saveVoiceNavPrefs(prefs = {}) {
  const clean = {
    enabled: prefs?.enabled !== false,
  };
  try {
    localStorage.setItem(VOICE_NAV_PREFS_KEY, JSON.stringify(clean));
  } catch {}
  return clean;
}

const POSITION_PATTERNS = [
  { id: 'top_left', label: 'Top Left', regex: /\btop\s+left\b/i },
  { id: 'top_center', label: 'Top Center', regex: /\btop\s+(?:center|middle)\b/i },
  { id: 'top_right', label: 'Top Right', regex: /\btop\s+right\b/i },
  { id: 'left_center', label: 'Left Center', regex: /\b(?:left\s+(?:center|middle)|middle\s+left|center\s+left)\b/i },
  { id: 'right_center', label: 'Right Center', regex: /\b(?:right\s+(?:center|middle)|middle\s+right|center\s+right)\b/i },
  { id: 'bottom_left', label: 'Bottom Left', regex: /\bbottom\s+left\b/i },
  { id: 'bottom_center', label: 'Bottom Center', regex: /\bbottom\s+(?:center|middle)\b/i },
  { id: 'bottom_right', label: 'Bottom Right', regex: /\bbottom\s+right\b/i },
];

export const VOICE_COMMAND_CHEATSHEET =
  'Say: "Open trainer", "Manage models", "Train face Alex", "Delete face Alex", "Clear all weights", "Open menu", "Next", "Previous", "Select", "Rear camera top left", "Safety check", or "Quiet shield".';

/**
 * Pure parser that maps a spoken transcript segment to a structured menu command
 * (or `null` when no menu command is intended). Exported for deterministic unit testing.
 */
export function matchVoiceMenuCommand(rawTranscript, context = {}) {
  const cleaned = String(rawTranscript || '')
    .replace(/[^\p{L}\p{N}\s'-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return null;

  const lower = cleaned.toLowerCase();
  const words = lower.split(' ').filter(Boolean);

  // "Speak aloud <custom phrase>" (allowed up to 18 words)
  const speakAloudMatch = cleaned.match(/\b(?:speak\s+aloud|say\s+out\s+loud)\s+(.+)$/i);
  if (speakAloudMatch && speakAloudMatch[1]?.trim()) {
    return {
      id: 'speak_custom',
      label: `Speak: "${speakAloudMatch[1].trim().slice(0, 28)}"`,
      text: speakAloudMatch[1].trim(),
    };
  }

  // Ignore long conversational sentences (> 9 words) to prevent false-positive menu triggers
  if (words.length > 9) {
    // Still check the trailing <= 6 words if explicitly prefixed with "aurallision" or "menu"
    const wakeIdx = Math.max(
      words.lastIndexOf('aurallision'),
      words.lastIndexOf('menu')
    );
    if (wakeIdx < 0 || words.length - wakeIdx > 7) {
      return null;
    }
  }

  // 1. Voice Help
  if (/\b(?:voice\s+help|voice\s+commands|what\s+can\s+i\s+say)\b/i.test(lower)) {
    return { id: 'voice_help', label: 'Voice Commands Help' };
  }
  if (/\b(?:disable\s+voice\s+(?:menu|navigation)|voice\s+(?:menu|navigation)\s+off)\b/i.test(lower)) {
    return { id: 'voice_nav_off', label: 'Voice Navigation Off' };
  }

  // 2. In-Headset Local Model Training Commands (Strictly Front Camera FaceID, Sound, Front Video)
  if (/\b(?:cancel|stop|abort)\s+training\b/i.test(lower)) {
    return { id: 'cancel_training', label: 'Cancel Training' };
  }
  if (/\b(?:close|hide)\s+(?:the\s+)?(?:local\s+)?train(?:er|ing)\b/i.test(lower)) {
    return { id: 'close_trainer', label: 'Close XR Trainer' };
  }
  if (/\b(?:speak|dictate)\s+(?:the\s+)?name\b/i.test(lower)) {
    return { id: 'dictate_train_name', label: 'Speak Name' };
  }
  if (
    /\b(?:manage|view|list|edit)\s+(?:trained\s+|local\s+)?(?:models?|faces?|cues?|weights?|trainings?)\b/i.test(
      lower
    )
  ) {
    return { id: 'open_model_manager', label: 'Manage Trained Models' };
  }
  if (/\b(?:close|hide)\s+(?:the\s+)?(?:models?\s+)?manager\b/i.test(lower)) {
    return { id: 'close_model_manager', label: 'Close Models Manager' };
  }
  if (
    /\b(?:clear|delete|remove|reset|wipe)\s+all\s+(?:trained\s+|local\s+)?(?:weights?|trainings?|models?)\b/i.test(
      lower
    )
  ) {
    return { id: 'clear_all_weights', label: 'Clear All Weights' };
  }
  if (/\b(?:clear|delete|remove|wipe)\s+all\s+(?:enrolled\s+|trained\s+)?faces?\b/i.test(lower)) {
    return { id: 'clear_all_faces', label: 'Clear All Faces' };
  }
  if (/\b(?:clear|delete|remove|wipe)\s+all\s+(?:trained\s+|custom\s+)?cues?\b/i.test(lower)) {
    return { id: 'clear_all_cues', label: 'Clear All Cues' };
  }
  const delFaceMatch = cleaned.match(
    /\b(?:delete|remove|clear)\s+(?:enrolled\s+|trained\s+)?face(?:\s+(?:for|named))?\s+(.+)$/i
  );
  if (delFaceMatch && delFaceMatch[1]?.trim() && !/^all\b/i.test(delFaceMatch[1].trim())) {
    const targetLabel = delFaceMatch[1].trim().slice(0, 48);
    return {
      id: 'delete_named_face',
      targetLabel,
      label: `Clear Face: ${targetLabel}`,
    };
  }
  const delCueMatch = cleaned.match(
    /\b(?:delete|remove|clear)\s+(?:trained\s+|custom\s+)?(?:cue|sound)(?:\s+(?:for|named))?\s+(.+)$/i
  );
  if (delCueMatch && delCueMatch[1]?.trim() && !/^all\b/i.test(delCueMatch[1].trim())) {
    const targetLabel = delCueMatch[1].trim().slice(0, 48);
    return {
      id: 'delete_named_cue',
      targetLabel,
      label: `Clear Cue: ${targetLabel}`,
    };
  }
  // Never allow training commands targeting rear camera
  if (/\b(?:train|enroll|record|learn)\b/i.test(lower) && /\b(?:rear|vdo)\b/i.test(lower)) {
    return null;
  }
  const trainFaceMatch = cleaned.match(
    /\b(?:train|enroll|record|learn)\s+(?:a\s+|new\s+)?face(?:\s+(?:for|named|called))?(?:\s+(.+))?$/i
  );
  if (trainFaceMatch) {
    const targetLabel = (trainFaceMatch[1] || '').trim().slice(0, 48);
    return {
      id: 'train_face',
      targetLabel,
      label: targetLabel ? `Train Face: ${targetLabel}` : 'Train Face (Front Cam)',
    };
  }
  const trainAudioMatch = cleaned.match(
    /\b(?:train|record|learn)\s+(?:a\s+|new\s+)?(?:sound|audio)(?:\s+cue)?(?:\s+(?:for|named|called))?(?:\s+(.+))?$/i
  );
  if (trainAudioMatch) {
    const targetLabel = (trainAudioMatch[1] || '').trim().slice(0, 48);
    return {
      id: 'train_audio',
      targetLabel,
      label: targetLabel ? `Train Sound: ${targetLabel}` : 'Train Sound (Mic)',
    };
  }
  const trainVideoMatch = cleaned.match(
    /\b(?:train|record|learn)\s+(?:a\s+|new\s+)?(?:front\s+)?video(?:\s+cue)?(?:\s+(?:for|named|called))?(?:\s+(.+))?$/i
  );
  if (trainVideoMatch) {
    const targetLabel = (trainVideoMatch[1] || '').trim().slice(0, 48);
    return {
      id: 'train_video',
      targetLabel,
      label: targetLabel ? `Train Video: ${targetLabel}` : 'Train Video (Front Cam)',
    };
  }

  // 2.5. Rear Camera Viewport Layout Commands (Position / Size / Hide / Show)
  if (/\b(?:rear|vdo|camera|cam|viewport)\b/i.test(lower)) {
    for (const pos of POSITION_PATTERNS) {
      if (pos.regex.test(lower)) {
        return {
          id: 'vdo_position',
          position: pos.id,
          label: `Rear Cam → ${pos.label}`,
        };
      }
    }

    if (/\b(?:hide|turn\s+off|disable|close)\b/i.test(lower) && /\b(?:rear|vdo|camera|cam|viewport)\b/i.test(lower)) {
      return { id: 'vdo_hide', label: 'Hide Rear Cam' };
    }
    if (/\b(?:show|turn\s+on|enable|restore)\b/i.test(lower) && /\b(?:rear|vdo|camera|cam|viewport)\b/i.test(lower)) {
      return { id: 'vdo_show', label: 'Show Rear Cam' };
    }
    if (/\b(?:smaller|shrink|decrease|tiny|size\s+down|minus)\b/i.test(lower)) {
      return { id: 'vdo_smaller', label: 'Rear Cam Smaller' };
    }
    if (/\b(?:larger|bigger|enlarge|increase|size\s+up|plus)\b/i.test(lower)) {
      return { id: 'vdo_larger', label: 'Rear Cam Larger' };
    }
    if (/\b(?:unzoom|exit\s+zoom)\b/i.test(lower)) {
      return { id: 'vdo_unzoom', label: 'Unzoom Rear Cam' };
    }
    if (/\bzoom\b/i.test(lower)) {
      return { id: 'vdo_zoom', label: 'Zoom Rear Cam' };
    }
    if (/\b(?:move|cycle|rotate|next\s+position|switch\s+position)\b/i.test(lower)) {
      return { id: 'vdo_cycle_pos', label: 'Cycle Rear Cam Position' };
    }
  }

  // 3. Open / Close 3D Menu & Tabs
  if (/\b(?:open|show|expand)\s+(?:the\s+)?menu\b/i.test(lower) || lower === 'menu') {
    return { id: 'open_menu', label: 'Open Menu' };
  }
  if (/\b(?:close|hide|collapse)\s+(?:the\s+)?menu\b/i.test(lower)) {
    return { id: 'close_menu', label: 'Close Menu' };
  }
  if (/\btoggle\s+menu\b/i.test(lower)) {
    return { id: 'toggle_menu', label: 'Toggle Menu' };
  }

  if (/\b(?:prompts?\s+tab|open\s+prompts?|show\s+prompts?|quick\s+prompts?)\b/i.test(lower) || (context.menuExpanded && lower === 'prompts')) {
    return { id: 'tab_prompts', label: 'Prompts Tab' };
  }
  if (/\b(?:rear\s+cam(?:era)?\s+(?:tab|menu|controls?)|camera\s+(?:tab|menu|controls?)|open\s+rear\s+cam(?:era)?)\b/i.test(lower) || (context.menuExpanded && (lower === 'rear cam' || lower === 'rear camera'))) {
    return { id: 'tab_rear', label: 'Rear Cam Tab' };
  }
  if (
    /\b(?:train(?:er|ing)?\s+(?:tab|menu|model|card|hud)|open\s+(?:local\s+)?train(?:er|ing)?|show\s+(?:local\s+)?train(?:er|ing)?|train\s+local\s+model)\b/i.test(
      lower
    ) ||
    ((context.menuExpanded || context.hudActive) &&
      (lower === 'train' || lower === 'trainer'))
  ) {
    return { id: 'open_trainer', label: 'Open XR Trainer' };
  }
  if (/\b(?:ask\s+tab|ask\s+menu|ask\s+bar)\b/i.test(lower)) {
    return { id: 'tab_ask', label: 'Ask Tab' };
  }

  // 4. Alerts & Quick Phrases Drawers
  if (/\b(?:hide|close)\s+(?:recent\s+)?alerts?\b/i.test(lower)) {
    return { id: 'hide_alerts', label: 'Hide Alerts' };
  }
  if (/\b(?:show|open|view|toggle)\s+(?:recent\s+)?alerts?\b/i.test(lower) || lower === 'recent alerts' || (context.menuExpanded && lower === 'alerts')) {
    return { id: 'show_alerts', label: 'Recent Alerts' };
  }
  if (/\b(?:dismiss|clear)\s+alert\b/i.test(lower) || (context.alertVisible && lower === 'dismiss')) {
    return { id: 'dismiss_alert', label: 'Dismiss Alert' };
  }

  if (/\b(?:hide|close)\s+(?:quick\s+)?phrases?\b/i.test(lower)) {
    return { id: 'hide_phrases', label: 'Close Phrases' };
  }
  if (/\b(?:open|show|toggle)\s+(?:quick\s+)?phrases?\b/i.test(lower) || lower === 'quick phrases' || (context.menuExpanded && lower === 'phrases')) {
    return { id: 'show_phrases', label: 'Quick Phrases' };
  }

  // 5. Instant Spoken Replies & Reassurance Chips
  if (/\b(?:say|speak)\s+excuse\s+me\b/i.test(lower) || (context.phrasesOpen && lower === 'excuse me')) {
    return { id: 'phrase_excuse', label: 'Speak: Excuse me', text: 'Excuse me.' };
  }
  if (/\b(?:say|speak)\s+(?:please\s+)?repeat\b/i.test(lower) || (context.phrasesOpen && /\bplease\s+repeat\b/i.test(lower))) {
    return { id: 'phrase_repeat', label: 'Speak: Please repeat', text: 'Could you please repeat that?' };
  }
  if (/\b(?:say|speak)\s+i\s+am\s+(?:deaf|hard\s+of\s+hearing)\b/i.test(lower) || (context.phrasesOpen && /\bdeaf\b/i.test(lower))) {
    return { id: 'phrase_deaf', label: 'Speak: Deaf / HoH', text: 'Hi, I am Deaf or hard of hearing.' };
  }
  if (/\b(?:say|speak)\s+one\s+moment\b/i.test(lower) || (context.phrasesOpen && /\bone\s+moment\b/i.test(lower))) {
    return { id: 'phrase_moment', label: 'Speak: One moment', text: 'Please give me just one moment.' };
  }

  if (/\b(?:safety\s+check|check\s+safety)\b/i.test(lower)) {
    return { id: 'quick_safety', label: 'Safety Check' };
  }
  if (/\b(?:what\s+was\s+that\s+noise|check\s+that\s+noise|that\s+noise)\b/i.test(lower)) {
    return { id: 'quick_noise', label: 'That Noise?' };
  }
  if (/\b(?:check\s+(?:the\s+)?stove|stove\s+check)\b/i.test(lower)) {
    return { id: 'quick_stove', label: 'Check Stove' };
  }
  if (/\borient\s+me\b/i.test(lower)) {
    return { id: 'quick_orient', label: 'Orient Me' };
  }

  // 6. Core Guardian & Setup / XR Transitions
  if (/\b(?:pause\s+guardian|aurallision\s+pause)\b/i.test(lower) || (context.menuExpanded && lower === 'pause')) {
    return { id: 'pause_guardian', label: 'Pause Guardian' };
  }
  if (/\b(?:resume\s+guardian|unpause\s+guardian|aurallision\s+resume)\b/i.test(lower) || (context.menuExpanded && lower === 'resume')) {
    return { id: 'resume_guardian', label: 'Resume Guardian' };
  }
  if (/\b(?:quiet\s+shield\s+on|enable\s+quiet\s+shield|quiet\s+mode\s+on)\b/i.test(lower)) {
    return { id: 'quiet_on', label: 'Quiet Shield ON' };
  }
  if (/\b(?:quiet\s+shield\s+off|disable\s+quiet\s+shield|quiet\s+mode\s+off)\b/i.test(lower)) {
    return { id: 'quiet_off', label: 'Quiet Shield OFF' };
  }
  if (/\b(?:quiet\s+shield|toggle\s+quiet|quiet\s+mode)\b/i.test(lower) || (context.menuExpanded && lower === 'quiet')) {
    return { id: 'quiet_toggle', label: 'Toggle Quiet Shield' };
  }

  if (/\b(?:open\s+setup|open\s+settings|show\s+setup|go\s+to\s+setup)\b/i.test(lower) || (context.menuExpanded && lower === 'setup')) {
    return { id: 'open_setup', label: 'Open Setup' };
  }
  if (/\b(?:close\s+setup|return\s+to\s+guardian|exit\s+setup)\b/i.test(lower)) {
    return { id: 'close_setup', label: 'Return to Guardian' };
  }
  if (/\b(?:activate\s+guardian|start\s+guardian|launch\s+guardian)\b/i.test(lower)) {
    return { id: 'activate_guardian', label: 'Activate Guardian' };
  }
  if (/\b(?:enter\s+xr|start\s+xr|launch\s+xr)\b/i.test(lower)) {
    return { id: 'enter_xr', label: 'Enter XR Mode' };
  }

  // 7. Voice D-Pad / Cursor Traversal ("Next", "Previous", "Select") & 3D Keyboard Prompt Actions
  if (context.keyboardOpen) {
    if (/\b(?:start\s+train(?:ing)?|confirm\s+name|save\s+name|submit\s+name)\b/i.test(lower) || lower === 'done' || lower === 'start') {
      return { id: 'kb_confirm', label: 'Confirm Name' };
    }
    if (/\b(?:backspace|delete\s+(?:letter|character))\b/i.test(lower)) {
      return { id: 'kb_backspace', label: 'Backspace' };
    }
    if (/\b(?:clear\s+name|clear\s+text)\b/i.test(lower) || lower === 'clear') {
      return { id: 'kb_clear', label: 'Clear Name' };
    }
  }

  const navSurfaceOpen = Boolean(
    context.keyboardOpen ||
      context.managerOpen ||
      context.menuExpanded ||
      context.trainerOpen ||
      context.phrasesOpen ||
      context.alertVisible ||
      context.setupOpen
  );
  const hasMenuPrefix = /\b(?:menu|aurallision)\b/i.test(lower);

  if (words.length <= 4 && (navSurfaceOpen || hasMenuPrefix)) {
    if (/\b(?:next|next\s+item|next\s+button|next\s+option|move\s+right)\b/i.test(lower)) {
      return { id: 'cursor_next', label: 'Next Option' };
    }
    if (/\b(?:previous|prev|go\s+back|move\s+left|previous\s+option|last\s+option)\b/i.test(lower) || lower === 'back') {
      return { id: 'cursor_prev', label: 'Previous Option' };
    }
    if (/\b(?:select|activate|confirm|press\s+it|click\s+it)\b/i.test(lower) || lower === 'click') {
      return { id: 'cursor_select', label: 'Select Focused Option' };
    }
    if (navSurfaceOpen && (lower === 'close' || lower === 'cancel')) {
      if (context.keyboardOpen) {
        return { id: 'kb_cancel', label: 'Close Name Prompt' };
      }
      if (context.managerOpen) {
        return { id: 'close_model_manager', label: 'Close Models Manager' };
      }
      return context.trainerOpen && !context.menuExpanded
        ? { id: 'close_trainer', label: 'Close XR Trainer' }
        : { id: 'close_menu', label: 'Close Menu' };
    }
  }

  return null;
}

export class VoiceMenuNavigator {
  constructor({ getContext, onCommand, onListeningChange } = {}) {
    this.getContext = getContext || (() => ({}));
    this.onCommand = onCommand || (() => {});
    this.onListeningChange = onListeningChange || (() => {});

    this.prefs = loadVoiceNavPrefs();
    this.cloudTranscriptActive = false;
    this.recognition = null;
    this.localListening = false;
    this._permissionDenied = false;
    this._restartTimer = null;
    this._lastCommandAt = new Map();
    this._consumedTurnOffset = 0;
    this._dictationCallback = null;
    this._dictationTimeout = null;
    this._dictationDebounce = null;
    this._dictationDraft = '';

    const SpeechRec =
      typeof window !== 'undefined'
        ? window.SpeechRecognition || window.webkitSpeechRecognition || null
        : null;
    this.speechApiSupported = Boolean(SpeechRec);
    this._SpeechRecognitionCtor = SpeechRec;
  }

  get enabled() {
    return Boolean(this.prefs.enabled);
  }

  setEnabled(enabled) {
    this.prefs = saveVoiceNavPrefs({ enabled: Boolean(enabled) });
    this._consumedTurnOffset = 0;
    if (!this.prefs.enabled) {
      this._stopLocalRecognition();
    } else {
      this._syncEngine();
    }
    this._notifyState();
    return this.prefs.enabled;
  }

  /**
   * Notifies the navigator whether Gemini Live's microphone stream is currently active
   * so we never open a competing local SpeechRecognition mic session on mobile/XR headsets.
   */
  setCloudTranscriptActive(active) {
    const next = Boolean(active);
    if (this.cloudTranscriptActive === next) return;
    this.cloudTranscriptActive = next;
    this._consumedTurnOffset = 0;
    this._syncEngine();
    this._notifyState();
  }

  /**
   * Captures the user's next spoken utterance as a person/cue name for keyboardless XR headsets.
   */
  startNameDictation(onCaptured, optsOrTimeout = 10000) {
    this.cancelNameDictation(false);
    this._dictationCallback = typeof onCaptured === 'function' ? onCaptured : null;
    if (!this._dictationCallback) return false;

    const timeoutMs =
      typeof optsOrTimeout === 'number'
        ? optsOrTimeout
        : Number(optsOrTimeout?.timeoutMs || 10000);
    const currentTurnText =
      typeof optsOrTimeout === 'object' && optsOrTimeout !== null
        ? String(optsOrTimeout.currentTurnText || '')
        : '';

    this._consumedTurnOffset = currentTurnText.length;

    if (!this.cloudTranscriptActive && this.speechApiSupported && !this.recognition) {
      this._startLocalRecognition();
    }

    this._dictationTimeout = setTimeout(() => {
      const pending = this._dictationDraft.trim();
      if (pending) {
        this._completeNameDictation(pending);
      } else {
        this.cancelNameDictation(true);
      }
    }, timeoutMs);
    return true;
  }

  get isDictatingName() {
    return Boolean(this._dictationCallback);
  }

  cancelNameDictation(notifyEmpty = false) {
    if (this._dictationTimeout) {
      clearTimeout(this._dictationTimeout);
      this._dictationTimeout = null;
    }
    if (this._dictationDebounce) {
      clearTimeout(this._dictationDebounce);
      this._dictationDebounce = null;
    }
    const cb = this._dictationCallback;
    this._dictationCallback = null;
    this._dictationDraft = '';
    if (notifyEmpty && cb) {
      cb('');
    }
  }

  _sanitizeDictatedName(rawText) {
    return String(rawText || '')
      .replace(
        /^(?:the\s+name\s+is|my\s+name\s+is|their\s+name\s+is|name\s+is|call\s+them|call\s+it|named|it\s+is|this\s+is)\s+/i,
        ''
      )
      .replace(/[^\p{L}\p{N}\s'-]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 48);
  }

  _isPromptEcho(cleaned) {
    return /^(?:speak\s+name|dictate\s+name|say\s+(?:the\s+)?(?:person\s+or\s+cue\s+)?name(?:\s+now)?|open\s+trainer|train\s+face|train\s+sound|train\s+video)$/i.test(
      cleaned
    );
  }

  _completeNameDictation(rawText) {
    const cb = this._dictationCallback;
    this.cancelNameDictation(false);
    if (!cb) return null;
    const cleaned = this._sanitizeDictatedName(rawText);
    if (!cleaned || /^(?:cancel|stop|never\s*mind)$/i.test(cleaned)) {
      cb('');
      return null;
    }
    cb(cleaned);
    return cleaned;
  }

  /**
   * Processes a live partial or final transcript (from Gemini Live or local Web Speech API).
   * Returns the matched command object if executed, or `null`.
   */
  processTranscript(fullText, { isFinal = false } = {}) {
    if (!this.prefs.enabled && !this._dictationCallback) return null;
    const text = String(fullText || '');
    if (!text.trim()) {
      if (isFinal) this._consumedTurnOffset = 0;
      return null;
    }

    // Slice past any prefix already consumed earlier in this same streaming utterance.
    // Using Math.min ensures an identical-length final transcript never resets startOffset to 0!
    const startOffset =
      this._consumedTurnOffset > 0
        ? Math.min(this._consumedTurnOffset, text.length)
        : 0;
    const unconsumed = text.slice(startOffset).trim();

    if (isFinal) {
      this._consumedTurnOffset = 0;
    }
    if (!unconsumed) return null;

    // One-shot name dictation mode for the 3D XR Trainer Card & 3D Keyboard Prompt
    if (this._dictationCallback) {
      const candidate = this._sanitizeDictatedName(unconsumed);
      // Ignore empty trailing punctuation (e.g. "." arriving on turnComplete of previous command)
      // or acoustic echo of the "Speak Name" command/prompt itself!
      if (!candidate || this._isPromptEcho(candidate)) {
        if (!isFinal) {
          this._consumedTurnOffset = text.length;
        }
        return null;
      }

      if (/^(?:cancel|stop|never\s*mind)$/i.test(candidate)) {
        this._completeNameDictation('cancel');
        return { id: 'dictation_cancelled', label: 'Dictation Cancelled' };
      }

      this._dictationDraft = candidate;
      if (isFinal) {
        const captured = this._completeNameDictation(candidate);
        return captured
          ? { id: 'dictated_name', label: `Name: ${captured}`, dictatedText: captured }
          : null;
      }
      if (this._dictationDebounce) clearTimeout(this._dictationDebounce);
      this._dictationDebounce = setTimeout(() => {
        if (this._dictationCallback && this._dictationDraft.trim().length >= 2) {
          this._consumedTurnOffset = text.length;
          this._completeNameDictation(this._dictationDraft);
        }
      }, 900);
      return { id: 'dictating_partial', label: `Hearing: "${candidate}"` };
    }

    const ctx = this.getContext() || {};
    const cmd = matchVoiceMenuCommand(unconsumed, ctx);
    if (!cmd) return null;

    const now = Date.now();
    const cooldownKey = `${cmd.id}:${cmd.position || ''}`;
    const prevAt = this._lastCommandAt.get(cooldownKey) || 0;
    if (now - prevAt < 1300) {
      return null;
    }

    this._lastCommandAt.set(cooldownKey, now);
    if (!isFinal) {
      this._consumedTurnOffset = text.length;
    }

    this.onCommand(cmd);
    return cmd;
  }

  _syncEngine() {
    if (!this.prefs.enabled || this.cloudTranscriptActive || this._permissionDenied) {
      this._stopLocalRecognition();
      return;
    }
    if (this.speechApiSupported) {
      this._startLocalRecognition();
    }
  }

  _startLocalRecognition() {
    if (this.recognition || !this._SpeechRecognitionCtor) return;
    if (this._restartTimer) {
      clearTimeout(this._restartTimer);
      this._restartTimer = null;
    }

    try {
      const rec = new this._SpeechRecognitionCtor();
      rec.continuous = true;
      rec.interimResults = true;
      rec.lang = 'en-US';
      rec.maxAlternatives = 1;

      rec.onstart = () => {
        this.localListening = true;
        this._notifyState();
      };

      rec.onresult = (event) => {
        if (!this.prefs.enabled) return;
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const res = event.results[i];
          const transcript = res?.[0]?.transcript || '';
          if (transcript) {
            this.processTranscript(transcript, { isFinal: Boolean(res.isFinal) });
          }
        }
      };

      rec.onerror = (ev) => {
        const errCode = ev?.error || '';
        if (errCode === 'not-allowed' || errCode === 'service-not-allowed') {
          this._permissionDenied = true;
          this._stopLocalRecognition();
          this._notifyState();
        }
      };

      rec.onend = () => {
        this.localListening = false;
        this.recognition = null;
        this._notifyState();
        if (
          this.prefs.enabled &&
          !this.cloudTranscriptActive &&
          !this._permissionDenied
        ) {
          this._restartTimer = setTimeout(() => {
            this._syncEngine();
          }, 650);
        }
      };

      this.recognition = rec;
      rec.start();
    } catch {
      this.recognition = null;
      this.localListening = false;
    }
  }

  _stopLocalRecognition() {
    if (this._restartTimer) {
      clearTimeout(this._restartTimer);
      this._restartTimer = null;
    }
    const prev = this.recognition;
    this.recognition = null;
    this.localListening = false;
    if (prev) {
      try {
        prev.onend = null;
        prev.stop();
      } catch {}
    }
  }

  /**
   * Call inside a user click gesture to clear any initial autoplay/mic block on SpeechRecognition.
   */
  nudgeFromUserGesture() {
    if (this._permissionDenied) {
      this._permissionDenied = false;
    }
    this._syncEngine();
  }

  _notifyState() {
    const mode = !this.prefs.enabled
      ? 'off'
      : this.cloudTranscriptActive
        ? 'gemini_live'
        : this.localListening
          ? 'web_speech'
          : this.speechApiSupported
            ? 'standby'
            : 'active_on_guardian';
    this.onListeningChange({
      enabled: this.prefs.enabled,
      mode,
      speechApiSupported: this.speechApiSupported,
      cloudTranscriptActive: this.cloudTranscriptActive,
    });
  }

  dispose() {
    this.cancelNameDictation(false);
    this._stopLocalRecognition();
  }
}
