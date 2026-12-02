/**
 * Poken — speech gate: decides, frame by frame, whether the teacher is really talking.
 *
 * Input: 32 ms frames (512 samples @ 16 kHz) plus Silero VAD's speech probability for each.
 * Output: what to do with playback and which audio to forward to Gemini.
 *
 * Why not loudness: a desk slam rings for longer than 256 ms and a whisper is louder than
 * -50 dBFS, so an RMS threshold treats both as speech. Silero tells voices from bangs; two
 * cheap checks on top (pitch present, loud enough) stop whispers from cutting the student off.
 *
 * Two modes, fixed at the onset of each sound:
 *  - student silent: 256 ms of speech-like frames opens the teacher's turn (whispers and soft
 *    voices still work).
 *  - student talking ("barge"): 256 ms of speech, 128 ms of it voiced and loud, before the
 *    student is even paused; ~600 ms of speech in total before it is a real interruption.
 *    A shorter burst (cough, laugh, "mm") resumes the student where it paused, and its audio
 *    is never sent to Gemini.
 * Pauses shorter than 384 ms do not reset the count, so a word, a breath and a word add up.
 *
 * Pure logic, no audio APIs: public/app.js drives it, scripts/test-speech-gate.mjs tests it.
 */
(function (root) {
  "use strict";

  const DEFAULTS = {
    frameSize: 512,
    sampleRate: 16000,
    positive: 0.5,             // Silero probability that counts as a speech frame
    negative: 0.35,            // below this a frame counts as silence (between = neither)
    prerollFrames: 10,         // 320 ms kept from before the onset so the first syllable is not clipped
    confirmFrames: 8,          // student silent: 256 ms of speech frames opens a turn
    bargeSpeechFrames: 8,      // student talking: 256 ms of speech frames...
    bargeVoicedFrames: 4,      // ...of which 128 ms voiced (pitch present) and loud
    bargeMinDbfs: -30.5,       // = the old echo guard (RMS 0.006 x 5) on the pre-gained signal
    voicingMin: 0.5,           // normalised autocorrelation peak in the 70-400 Hz pitch range
    onsetQuietFrames: 12,      // 384 ms of silence ends an unconfirmed sound (or a pause before commit)
    onsetMaxFrames: 47,        // ~1.5 s without confirming: give up on this sound
    commitSpeechFrames: 19,    // student talking: ~600 ms of speech in total makes it a real interruption,
    commitVoicedFrames: 6,     // or 192 ms of loud voiced speech (a short, clear "wait!")
    endQuietFrames: 72,        // 2.3 s of silence ends the teacher's turn (same as before)
  };

  function rmsDbfs(frame) {
    let s = 0;
    for (let i = 0; i < frame.length; i++) s += frame[i] * frame[i];
    return 10 * Math.log10(s / frame.length + 1e-12);
  }

  /** Peak normalised autocorrelation for lags in the 70-400 Hz pitch range. Voiced speech
   *  scores ~0.6-0.95; whispers, knocks, typing and most noise score below ~0.4. */
  function voicing(prev, frame, sampleRate) {
    const n = (prev ? prev.length : 0) + frame.length;
    const x = new Float32Array(n);
    if (prev) x.set(prev, 0);
    x.set(frame, prev ? prev.length : 0);
    let mean = 0;
    for (let i = 0; i < n; i++) mean += x[i];
    mean /= n;
    for (let i = 0; i < n; i++) x[i] -= mean;
    const minLag = Math.floor(sampleRate / 400), maxLag = Math.ceil(sampleRate / 70);
    let best = 0;
    for (let lag = minLag; lag <= maxLag && lag < n - 64; lag++) {
      let xy = 0, xx = 0, yy = 0;
      for (let i = 0; i + lag < n; i++) {
        const a = x[i], b = x[i + lag];
        xy += a * b; xx += a * a; yy += b * b;
      }
      const c = xy / Math.sqrt(xx * yy + 1e-12);
      if (c > best) best = c;
    }
    return best;
  }

  class SpeechGate {
    constructor(opts) {
      this.o = Object.assign({}, DEFAULTS, opts || {});
      this.reset();
    }

    reset() {
      this.state = "idle";      // idle | onset | speech
      this.barge = false;       // mode fixed at onset: was the student audible?
      this.committed = false;   // speech is a real teacher turn (audio flows to Gemini)
      this.preroll = [];        // last few idle frames, prepended at onset
      this.held = [];           // frames not yet forwarded
      this.onsetFrames = 0;
      this.speechFrames = 0;
      this.voicedLoudFrames = 0;
      this.quiet = 0;
      this.prev = null;
      this.last = { prob: 0, dbfs: -120, voiced: 0 };
    }

    /**
     * @param {Float32Array} frame   512 samples, already a copy (the gate keeps it)
     * @param {number} prob          Silero speech probability for this frame
     * @param {boolean} studentAudible  is the AI student's voice playing right now?
     * @returns {{events: string[], send: Float32Array[]}}
     *   events: maybe | cancel | pause | commit | false_alarm | end
     *   send:   frames to forward to Gemini now, in order
     */
    push(frame, prob, studentAudible) {
      const o = this.o;
      const events = [], send = [];
      const isSpeech = prob >= o.positive;
      const isQuiet = prob < o.negative;
      const dbfs = rmsDbfs(frame);
      const loud = dbfs >= o.bargeMinDbfs;
      const voiced = isSpeech && loud ? voicing(this.prev, frame, o.sampleRate) : 0;
      this.prev = frame;
      this.last = { prob, dbfs, voiced };

      if (this.state === "idle") {
        if (!isSpeech) {
          this.preroll.push(frame);
          if (this.preroll.length > o.prerollFrames) this.preroll.shift();
          return { events, send };
        }
        this.state = "onset";
        this.barge = !!studentAudible;
        this.committed = false;
        this.held = this.preroll.concat([frame]);
        this.preroll = [];
        this.onsetFrames = 1;
        this.speechFrames = 0;
        this.voicedLoudFrames = 0;
        this.quiet = 0;
        events.push("maybe");
      } else {
        this.quiet = isQuiet ? this.quiet + 1 : 0;
        if (this.state === "speech" && this.committed) send.push(frame);
        else this.held.push(frame);
      }
      if (isSpeech) this.speechFrames++;
      if (isSpeech && loud && voiced >= o.voicingMin) this.voicedLoudFrames++;

      if (this.state === "onset") {
        this.onsetFrames++;
        const ok = this.barge
          ? this.speechFrames >= o.bargeSpeechFrames && this.voicedLoudFrames >= o.bargeVoicedFrames
          : this.speechFrames >= o.confirmFrames;
        if (ok) {
          this.state = "speech";
          if (this.barge) events.push("pause");
        } else if (this.quiet >= o.onsetQuietFrames || this.onsetFrames >= o.onsetMaxFrames) {
          this._toIdle();
          events.push("cancel");
          return { events, send };
        } else {
          return { events, send };
        }
      }

      // state === "speech"
      if (!this.committed) {
        if (!this.barge || this.speechFrames >= o.commitSpeechFrames || this.voicedLoudFrames >= o.commitVoicedFrames) {
          this.committed = true;
          events.push("commit");
          send.push(...this.held);
          this.held = [];
          this.quiet = 0;
        } else if (this.quiet >= o.onsetQuietFrames) {
          this._toIdle();
          events.push("false_alarm");
        }
        return { events, send };
      }
      if (this.quiet >= o.endQuietFrames) {
        this._toIdle();
        events.push("end");
      }
      return { events, send };
    }

    _toIdle() {
      this.state = "idle";
      this.committed = false;
      this.held = [];
      this.preroll = [];
    }

    /** True while the teacher's turn is live (audio is flowing to Gemini). */
    get inTurn() { return this.state === "speech" && this.committed; }
    /** True while the student is paused waiting to learn whether this was a real interruption. */
    get awaitingVerdict() { return this.state === "speech" && !this.committed; }
  }

  SpeechGate.DEFAULTS = DEFAULTS;
  SpeechGate.voicing = voicing;
  SpeechGate.rmsDbfs = rmsDbfs;

  if (typeof module !== "undefined" && module.exports) module.exports = SpeechGate;
  else root.SpeechGate = SpeechGate;
})(typeof globalThis !== "undefined" ? globalThis : this);
