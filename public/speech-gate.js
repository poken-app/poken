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
 *  - student silent: 192 ms of speech-like frames opens the teacher's turn (whispers and soft
 *    voices still work).
 *  - student talking ("barge"): 256 ms of speech, 128 ms of it voiced and louder than the
 *    student's own echo in the mic (+10 dB, between -45 and -24 dBFS), or 512 ms of speech
 *    with 96 ms of it voiced and loud, before the student is even paused; ~600 ms of speech
 *    in total before it is a real interruption. A shorter burst (cough, laugh, "mm") resumes
 *    the student where it paused, and its audio is never sent to Gemini.
 * Pauses shorter than 384 ms (600 ms once the student is paused) do not reset the count, so a
 * word, a breath and a word add up.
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
    confirmFrames: 6,          // student silent: 192 ms of speech frames opens a turn (a short "yes" counts)
    bargeSpeechFrames: 8,      // student talking: 256 ms of speech frames...
    bargeVoicedFrames: 4,      // ...of which 128 ms voiced (pitch present) and loud,
    bargeLongSpeechFrames: 16, // or 512 ms of speech with only bargeLongVoicedFrames voiced and loud
    bargeLongVoicedFrames: 3,  // (a soft or high-pitched voice whose pitch the check often misses)
    bargeMinDbfs: -30.5,       // loudness bar to cut the student off until the echo level is known (= old echo guard)
    echoMarginDb: 10,          // once known: this far above what the mic hears of the student...
    bargeFloorDbfs: -45,       // ...but never below this (quiet room, good echo cancellation)
    bargeCeilDbfs: -24,        // ...nor above this (loud speakers, weak echo cancellation)
    echoHistoryFrames: 94,     // ~3 s of mic level while the student is audible
    voicingMin: 0.5,           // normalised autocorrelation peak in the 70-400 Hz pitch range
    onsetQuietFrames: 12,      // 384 ms of silence ends an unconfirmed sound
    pausedQuietFrames: 19,     // ~600 ms of silence while the student is paused means it was a false alarm
    onsetMaxFrames: 47,        // ~1.5 s without confirming: give up on this sound
    verdictMaxFrames: 47,      // a paused student resumes after ~1.5 s without a verdict, whatever the noise
    commitSpeechFrames: 19,    // student talking: ~600 ms of speech in total makes it a real interruption,
    commitVoicedFrames: 6,     // or 192 ms of loud voiced speech (a short, clear "wait!")
    endQuietFrames: 72,        // 2.3 s of silence ends the teacher's turn (same as before)
    endGreyFrames: 220,        // ...and so does 7 s without one speech frame, silent or not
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

  function percentile(xs, q) {
    const s = xs.slice().sort((a, b) => a - b);
    return s[Math.min(s.length - 1, Math.floor(s.length * q))];
  }

  /**
   * Input gain for Silero only (and, capped, for what Gemini hears). Silero scores quiet speech
   * low: at -38 dBFS it found half the test sentences, at -50 almost none. This lifts the input so
   * the recent loud frames (90th percentile over ~3 s, i.e. speech when there is speech) sit near
   * -24 dBFS, by at most +18 dB. One gain for all frames keeps the signal-to-noise ratio, so room
   * noise is not turned into "speech", and claps, slams and typing still score low.
   */
  class InputAgc {
    constructor(opts) {
      this.o = Object.assign({ targetDbfs: -24, maxGainDb: 18, ceilingDbfs: -12, historyFrames: 94 }, opts || {});
      this.hist = [];
      this.gainDb = 0;
    }
    reset() { this.hist = []; this.gainDb = 0; }
    /** Update with this frame's level and return the gain (dB) to apply to it. */
    update(frame) {
      const db = rmsDbfs(frame);
      this.hist.push(db);
      if (this.hist.length > this.o.historyFrames) this.hist.shift();
      const p90 = percentile(this.hist, 0.9);
      // Instant ceiling: the first loud words after a quiet spell must not be driven into clipping
      // before the history catches up.
      this.gainDb = Math.max(0, Math.min(this.o.maxGainDb, this.o.targetDbfs - p90, this.o.ceilingDbfs - db));
      return this.gainDb;
    }
    static apply(frame, gainDb) {
      const g = Math.pow(10, gainDb / 20), out = new Float32Array(frame.length);
      for (let i = 0; i < frame.length; i++) out[i] = Math.max(-1, Math.min(1, frame[i] * g));
      return out;
    }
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
      this.verdictFrames = 0;
      this.speechFrames = 0;
      this.voicedLoudFrames = 0;
      this.quiet = 0;
      this.prev = null;
      this.last = { prob: 0, dbfs: -120, voiced: 0 };
      this.echo = [];           // mic level (dBFS) while only the student is talking
      this.pendingEcho = [];    // levels heard during an onset: echo only if the onset fizzles out
      this.levelBar = this.o.bargeMinDbfs;
    }

    /** Loudness a voice needs to cut the student off: above the student's own echo in the mic. */
    bargeLevel() {
      const o = this.o;
      if (this.echo.length < 16) return o.bargeMinDbfs;
      const p80 = percentile(this.echo, 0.8);
      return Math.min(o.bargeCeilDbfs, Math.max(o.bargeFloorDbfs, p80 + o.echoMarginDb));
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
      // The student's own voice leaks into the mic and can score as speech, so frames heard while
      // it plays count towards the echo level, speech-like or not. Frames of an onset are only
      // added if the onset turns out to be nothing loud and voiced: otherwise the teacher's own
      // attempt to cut in would raise the bar against the next attempt.
      if (studentAudible && this.state === "idle") this._addEcho([dbfs]);
      else if (studentAudible && this.state === "onset") this.pendingEcho.push(dbfs);
      if (this.state === "idle") this.levelBar = this.bargeLevel(); // frozen while a sound is judged
      const loud = dbfs >= this.levelBar;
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
        this.unspoken = 0;
        this.pendingEcho = studentAudible ? [dbfs] : [];
        events.push("maybe");
      } else {
        // Only a speech frame resets the counts. Frames in the 0.35-0.5 grey zone (a hum, a fan) are not
        // silence, so `quiet` alone would leave a turn open for ever over nothing but those: `unspoken` ends it.
        if (isSpeech) this.quiet = this.unspoken = 0; else { this.unspoken++; if (isQuiet) this.quiet++; }
        if (this.state === "speech") this.verdictFrames++;
        if (this.state === "speech" && this.committed) send.push(frame);
        else this.held.push(frame);
      }
      if (isSpeech) this.speechFrames++;
      if (isSpeech && loud && voiced >= o.voicingMin) this.voicedLoudFrames++;

      if (this.state === "onset") {
        this.onsetFrames++;
        const ok = this.barge
          ? (this.speechFrames >= o.bargeSpeechFrames && this.voicedLoudFrames >= o.bargeVoicedFrames) ||
            (this.speechFrames >= o.bargeLongSpeechFrames && this.voicedLoudFrames >= o.bargeLongVoicedFrames)
          : this.speechFrames >= o.confirmFrames;
        if (ok) {
          this.state = "speech";
          this.verdictFrames = 0;
          this.pendingEcho = [];
          if (this.barge) events.push("pause");
        } else if (this.quiet >= o.onsetQuietFrames || this.onsetFrames >= o.onsetMaxFrames) {
          if (this.voicedLoudFrames === 0) this._addEcho(this.pendingEcho);
          this.pendingEcho = [];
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
        } else if (this.quiet >= o.pausedQuietFrames || this.verdictFrames >= o.verdictMaxFrames) {
          this._toIdle();
          events.push("false_alarm");
        }
        return { events, send };
      }
      if (this.quiet >= o.endQuietFrames || this.unspoken >= o.endGreyFrames) {
        this._toIdle();
        events.push("end");
      }
      return { events, send };
    }

    _addEcho(levels) {
      for (const d of levels) this.echo.push(d);
      while (this.echo.length > this.o.echoHistoryFrames) this.echo.shift();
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
  SpeechGate.InputAgc = InputAgc;
  SpeechGate.voicing = voicing;
  SpeechGate.rmsDbfs = rmsDbfs;

  if (typeof module !== "undefined" && module.exports) module.exports = SpeechGate;
  else root.SpeechGate = SpeechGate;
})(typeof globalThis !== "undefined" ? globalThis : this);
