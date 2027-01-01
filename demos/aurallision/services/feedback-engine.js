/**
 * feedback-engine.js
 * Multi-modal output engine for Aurallision:
 * - Low-latency 24 kHz PCM audio playback with StereoPanner spatial direction
 * - Sub-200ms barge-in audio flush
 * - Synthesized Web Audio urgency earcons (Tier 2, Tier 3, Active, Offline)
 * - Haptic vibration patterns (Navigator Vibrate + WebXR controller haptics)
 * - Local Web Speech API fallback for offline warnings & Deaf/HoH "Speak Aloud"
 */

const DIRECTION_PAN = {
  left: -0.82,
  right: 0.82,
  front: 0,
  behind: 0,
  around: 0,
  overhead: 0,
  none: 0,
};

export class FeedbackEngine {
  constructor() {
    this.playbackCtx = null;
    this.activeSources = new Set();
    this.nextPlayTime = 0;
    this.currentPan = 0;
    this.profile = null;
    this.xrSession = null;
    this._currentUtterance = null;
    this._utteranceDoneResolver = null;
    this._utteranceTimer = null;
  }

  setProfile(profile) {
    this.profile = profile;
  }

  setXRSession(session) {
    this.xrSession = session;
  }

  ensureAudioContext() {
    if (!this.playbackCtx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.playbackCtx = new AudioCtx({ sampleRate: 24000 });
    }
    if (this.playbackCtx.state === 'suspended') {
      this.playbackCtx.resume().catch(() => {});
    }
    return this.playbackCtx;
  }

  /**
   * Immediately stops and flushes all queued Gemini Live audio playback (barge-in / Tier 3 preempt).
   */
  flushAudio() {
    for (const src of this.activeSources) {
      try {
        src.stop(0);
        src.disconnect();
      } catch {
        // Ignore already-stopped nodes
      }
    }
    this.activeSources.clear();
    if (this.playbackCtx) {
      this.nextPlayTime = this.playbackCtx.currentTime;
    }
    if (this._utteranceTimer) {
      clearTimeout(this._utteranceTimer);
      this._utteranceTimer = null;
    }
    if (this._utteranceDoneResolver) {
      const resolve = this._utteranceDoneResolver;
      this._utteranceDoneResolver = null;
      resolve(false);
    }
    this._currentUtterance = null;
    if (
      typeof window !== 'undefined' &&
      'speechSynthesis' in window &&
      (window.speechSynthesis.speaking || window.speechSynthesis.pending)
    ) {
      try {
        window.speechSynthesis.cancel();
      } catch {}
    }
  }

  /**
   * Schedules a base64 24 kHz 16-bit mono PCM chunk from Gemini Live with spatial panning.
   */
  playPcmChunk(base64Pcm, direction = 'none') {
    if (!this.profile?.outputs?.spokenAudio) return;

    // Ensure local Web Speech API status announcements never talk simultaneously over Gemini Live
    if (
      this.activeSources.size === 0 &&
      typeof window !== 'undefined' &&
      'speechSynthesis' in window &&
      window.speechSynthesis.speaking
    ) {
      window.speechSynthesis.cancel();
    }

    const ctx = this.ensureAudioContext();
    const binary = atob(base64Pcm);
    const len = binary.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = binary.charCodeAt(i);
    }

    const int16 = new Int16Array(bytes.buffer);
    if (int16.length === 0) return;

    const audioBuffer = ctx.createBuffer(1, int16.length, 24000);
    const channelData = audioBuffer.getChannelData(0);
    for (let i = 0; i < int16.length; i++) {
      channelData[i] = int16[i] / 32768.0;
    }

    const source = ctx.createBufferSource();
    source.buffer = audioBuffer;
    const rate = Number(this.profile?.speechRate || 1.0);
    source.playbackRate.value = Math.min(1.8, Math.max(0.75, rate));

    const panValue = DIRECTION_PAN[direction] ?? this.currentPan ?? 0;
    if (typeof ctx.createStereoPanner === 'function') {
      const panner = ctx.createStereoPanner();
      panner.pan.value = panValue;
      source.connect(panner);
      panner.connect(ctx.destination);
    } else {
      source.connect(ctx.destination);
    }

    const now = ctx.currentTime;
    if (this.nextPlayTime < now) {
      this.nextPlayTime = now + 0.015;
    }

    source.onended = () => {
      this.activeSources.delete(source);
    };
    this.activeSources.add(source);
    source.start(this.nextPlayTime);
    this.nextPlayTime += audioBuffer.duration / source.playbackRate.value;
  }

  /**
   * Plays a synthesized Web Audio urgency earcon panned to the hazard direction.
   */
  playEarcon(kind, direction = 'none') {
    if (!this.profile?.outputs?.earcons && kind !== 'offline') return;

    const ctx = this.ensureAudioContext();
    const now = ctx.currentTime;
    const panValue = DIRECTION_PAN[direction] ?? 0;

    const patterns = {
      active: [
        { freq: 523.25, dur: 0.09, delay: 0, gain: 0.14 },
        { freq: 659.25, dur: 0.14, delay: 0.1, gain: 0.16 },
      ],
      tier2: [
        { freq: 587.33, dur: 0.11, delay: 0, gain: 0.18 },
        { freq: 783.99, dur: 0.14, delay: 0.13, gain: 0.18 },
      ],
      tier3: [
        { freq: 880, dur: 0.1, delay: 0, gain: 0.28 },
        { freq: 1174.66, dur: 0.1, delay: 0.12, gain: 0.3 },
        { freq: 880, dur: 0.14, delay: 0.24, gain: 0.28 },
      ],
      offline: [
        { freq: 440, dur: 0.16, delay: 0, gain: 0.22 },
        { freq: 311.13, dur: 0.24, delay: 0.18, gain: 0.22 },
      ],
      paused: [{ freq: 392, dur: 0.15, delay: 0, gain: 0.14 }],
    };

    const notes = patterns[kind] || patterns.tier2;
    for (const note of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = kind === 'tier3' ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(note.freq, now + note.delay);

      gain.gain.setValueAtTime(0.0001, now + note.delay);
      gain.gain.exponentialRampToValueAtTime(note.gain, now + note.delay + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + note.delay + note.dur);

      osc.connect(gain);
      if (typeof ctx.createStereoPanner === 'function') {
        const panner = ctx.createStereoPanner();
        panner.pan.value = panValue;
        gain.connect(panner);
        panner.connect(ctx.destination);
      } else {
        gain.connect(ctx.destination);
      }

      osc.start(now + note.delay);
      osc.stop(now + note.delay + note.dur + 0.02);
    }
  }

  /**
   * Fires device or WebXR controller haptics mapped to urgency tier.
   */
  triggerHaptics(kind) {
    if (!this.profile?.outputs?.haptics && kind !== 'offline') return;

    const vibrationMap = {
      tier2: [90, 60, 90],
      tier3: [220, 60, 220, 60, 280],
      offline: [160, 90, 160],
      paused: [70],
    };

    const pattern = vibrationMap[kind];
    if (pattern && typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      try {
        navigator.vibrate(pattern);
      } catch {
        // Vibration not allowed or unsupported
      }
    }

    // Trigger WebXR controller haptics when in an active XR session
    if (this.xrSession?.inputSources) {
      const intensity = kind === 'tier3' ? 1.0 : kind === 'tier2' ? 0.6 : 0.4;
      const duration = kind === 'tier3' ? 350 : 140;
      for (const source of this.xrSession.inputSources) {
        const actuators = source.gamepad?.hapticActuators;
        if (actuators && actuators.length > 0 && typeof actuators[0].pulse === 'function') {
          actuators[0].pulse(intensity, duration).catch(() => {});
        }
      }
    }
  }

  /**
   * Speaks a short local safety or UI menu announcement (used for offline fail-safes,
   * privacy pause, Deaf/HoH "Speak Aloud" replies, and HoH / XR menu option readouts).
   * Returns a Promise that resolves once speech completes (or immediately if skipped).
   */
  speakLocal(text, { force = false, interrupt = false } = {}) {
    const clean = String(text || '').trim();
    if (
      typeof window === 'undefined' ||
      !('speechSynthesis' in window) ||
      !clean
    ) {
      return Promise.resolve(false);
    }
    if (!force && !this.profile?.outputs?.spokenAudio) {
      return Promise.resolve(false);
    }

    if (interrupt) {
      this.flushAudio();
    } else if (this.activeSources.size > 0) {
      // Do not layer local OS speech synthesis on top of active Gemini Live voice playback
      return Promise.resolve(false);
    }

    return new Promise((resolve) => {
      try {
        window.speechSynthesis.resume?.();
        const utterance = new SpeechSynthesisUtterance(clean);
        const rate = Math.min(
          1.8,
          Math.max(0.75, Number(this.profile?.speechRate || 1.0))
        );
        utterance.rate = rate;
        this._currentUtterance = utterance;

        let settled = false;
        const finish = (completed) => {
          if (settled) return;
          settled = true;
          if (this._utteranceTimer) {
            clearTimeout(this._utteranceTimer);
            this._utteranceTimer = null;
          }
          if (this._currentUtterance === utterance) {
            this._currentUtterance = null;
          }
          if (this._utteranceDoneResolver === finish) {
            this._utteranceDoneResolver = null;
          }
          resolve(completed);
        };

        this._utteranceDoneResolver = finish;
        utterance.onend = () => finish(true);
        utterance.onerror = () => finish(false);

        const maxDurationMs = Math.min(
          9000,
          Math.max(1200, Math.round((clean.length * 75) / rate) + 700)
        );
        this._utteranceTimer = setTimeout(() => finish(true), maxDurationMs);

        window.speechSynthesis.speak(utterance);
      } catch {
        resolve(false);
      }
    });
  }

  /**
   * Dispatches multi-modal feedback for a structured Guardian alert.
   */
  dispatchAlert(alert) {
    const tier = Number(alert.tier || 1);
    const direction = alert.direction || 'none';
    this.currentPan = DIRECTION_PAN[direction] ?? 0;

    if (tier >= 3) {
      this.flushAudio();
      this.playEarcon('tier3', direction);
      this.triggerHaptics('tier3');
    } else if (tier === 2) {
      this.playEarcon('tier2', direction);
      this.triggerHaptics('tier2');
    }
  }

  dispose() {
    this.flushAudio();
    if (this.playbackCtx) {
      this.playbackCtx.close().catch(() => {});
      this.playbackCtx = null;
    }
  }
}
