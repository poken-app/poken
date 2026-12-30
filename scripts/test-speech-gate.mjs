// Unit tests for public/speech-gate.js (no model needed: Silero probabilities are scripted).
// Run: node scripts/test-speech-gate.mjs
import assert from 'node:assert/strict';
await import('../public/speech-gate.js');
const SpeechGate = globalThis.SpeechGate;

const SR = 16000, N = 512;
let phase = 0;
/** Voiced frame: 150 Hz pulse-like tone with harmonics, at the given RMS dBFS. */
function voiced(dbfs) {
  const f = new Float32Array(N);
  for (let i = 0; i < N; i++, phase++) {
    let v = 0;
    for (let h = 1; h <= 6; h++) v += Math.sin(2 * Math.PI * 150 * h * phase / SR) / h;
    f[i] = v;
  }
  return scale(f, dbfs);
}
/** Unvoiced frame (whisper, breath, noise burst): white noise at the given RMS dBFS. */
function noise(dbfs) {
  const f = new Float32Array(N);
  for (let i = 0; i < N; i++) f[i] = Math.random() * 2 - 1;
  return scale(f, dbfs);
}
function scale(f, dbfs) {
  let s = 0; for (const v of f) s += v * v;
  const k = 10 ** (dbfs / 20) / Math.sqrt(s / f.length);
  return f.map(v => v * k);
}
const silence = () => noise(-70);

/** Feed [frame, prob] pairs; collect events and how many frames were forwarded. */
function run(gate, seq, studentAudible) {
  const events = []; let sent = 0;
  for (const [frame, prob] of seq) {
    const r = gate.push(frame, prob, studentAudible);
    events.push(...r.events); sent += r.send.length;
  }
  return { events, sent };
}
const rep = (n, mk, p) => Array.from({ length: n }, () => [mk(), p]);

let passed = 0;
function test(name, fn) { fn(); passed++; console.log('ok -', name); }

test('voiced frame scores as voiced, noise does not', () => {
  assert.ok(SpeechGate.voicing(voiced(-20), voiced(-20), SR) > 0.8);
  assert.ok(SpeechGate.voicing(noise(-20), noise(-20), SR) < 0.4);
});

test('a desk slam (high energy, low Silero score) never starts anything', () => {
  const g = new SpeechGate();
  const r = run(g, [...rep(4, () => noise(-3), 0.2), ...rep(10, silence, 0.02)], true);
  assert.deepEqual(r.events, []);
  assert.equal(r.sent, 0);
});

test('student silent: a short burst of speech opens a turn and forwards the pre-roll too', () => {
  const g = new SpeechGate();
  const r = run(g, [...rep(10, silence, 0.02), ...rep(8, () => voiced(-25), 0.9)], false);
  assert.deepEqual(r.events, ['maybe', 'commit']);
  assert.equal(r.sent, 10 + 8, 'pre-roll (10) + onset (8) are forwarded');
  assert.ok(g.inTurn);
});

test('a hum in the grey zone does not keep a turn open for ever', () => {
  const g = new SpeechGate();
  const r = run(g, [...rep(8, () => voiced(-25), 0.9), ...rep(240, () => noise(-45), 0.4)], false);
  assert.ok(r.events.includes('end'));
  assert.ok(!g.inTurn);
});

test('speech with long grey gaps stays one turn', () => {
  const g = new SpeechGate();
  const gap = () => rep(150, () => noise(-45), 0.4);
  const r = run(g, [...rep(8, () => voiced(-25), 0.9), ...gap(), ...rep(8, () => voiced(-25), 0.9), ...gap()], false);
  assert.ok(!r.events.includes('end'));
  assert.ok(g.inTurn);
});

test('student silent: a whisper can still open a turn', () => {
  const g = new SpeechGate();
  const r = run(g, rep(8, () => noise(-45), 0.8), false);
  assert.ok(r.events.includes('commit'));
});

test('student talking: a whisper ducks then cancels, never pauses the student', () => {
  const g = new SpeechGate();
  const r = run(g, [...rep(20, () => noise(-40), 0.8), ...rep(14, silence, 0.02)], true);
  assert.equal(r.events[0], 'maybe');
  assert.ok(!r.events.includes('pause'));
  assert.ok(r.events.includes('cancel'));
  assert.equal(r.sent, 0, 'nothing reaches Gemini');
});

test('student talking: a soft voice below the loudness bar does not pause the student', () => {
  const g = new SpeechGate();
  const r = run(g, [...rep(20, () => voiced(-40), 0.9), ...rep(14, silence, 0.02)], true);
  assert.ok(!r.events.includes('pause'));
});

test('student talking: a cough-like burst pauses, then resumes as a false alarm', () => {
  const g = new SpeechGate();
  const burst = [...rep(4, () => voiced(-20), 0.9), ...rep(5, () => noise(-20), 0.8)];
  const r = run(g, [...burst, ...rep(20, silence, 0.02)], true);
  assert.deepEqual(r.events, ['maybe', 'pause', 'false_alarm']);
  assert.equal(r.sent, 0, 'the cough never reaches Gemini');
  assert.equal(g.state, 'idle');
});

test('student talking: real speech pauses, then commits and forwards everything held', () => {
  const g = new SpeechGate();
  const r = run(g, [...rep(10, silence, 0.02), ...rep(20, () => voiced(-22), 0.95)], true);
  assert.deepEqual(r.events, ['maybe', 'pause', 'commit']);
  assert.equal(r.sent, 30);
});

test('a short pause between words does not reset the count', () => {
  const g = new SpeechGate();
  const word = () => [...rep(3, () => voiced(-22), 0.9), ...rep(2, () => noise(-22), 0.8)];
  const r = run(g, [...word(), ...rep(6, silence, 0.02), ...word()], true);
  assert.ok(r.events.includes('commit'), r.events.join(','));
});

test('the turn ends after 2.3 s of silence, and frames flow until then', () => {
  const g = new SpeechGate();
  const r = run(g, [...rep(30, () => voiced(-22), 0.95), ...rep(72, silence, 0.02)], false);
  assert.deepEqual(r.events, ['maybe', 'commit', 'end']);
  assert.equal(r.sent, 30 + 72);
  assert.equal(g.state, 'idle');
});

test('student talking: a clap train (loud, unpitched, low Silero score) never pauses the student', () => {
  const g = new SpeechGate();
  const clap = () => [...rep(2, () => noise(-6), 0.3), ...rep(4, silence, 0.05)];
  const r = run(g, [...rep(40, () => noise(-50), 0.02), ...clap(), ...clap(), ...clap(), ...clap()], true);
  assert.ok(!r.events.includes('pause'), r.events.join(','));
  assert.equal(r.sent, 0);
});

test('the loudness bar follows the student\'s echo: quiet room lets a quiet voice in', () => {
  const g = new SpeechGate();
  run(g, rep(60, () => voiced(-60), 0.1), true);          // faint echo while the student talks
  assert.equal(g.bargeLevel(), -45, 'floor applies');
  const r = run(g, rep(20, () => voiced(-40), 0.9), true); // a voice at -40 dBFS now interrupts
  assert.ok(r.events.includes('commit'), r.events.join(','));
});

test('the loudness bar follows the student\'s echo: loud echo needs a louder voice', () => {
  const g = new SpeechGate();
  run(g, rep(60, () => voiced(-34), 0.7), true);          // loud echo, Silero calls it speech
  assert.ok(g.bargeLevel() >= -25, String(g.bargeLevel()));
  g.reset(); run(g, rep(60, () => voiced(-34), 0.2), true);
  const r = run(g, rep(20, () => voiced(-34), 0.9), true); // the echo itself cannot cut in
  assert.ok(!r.events.includes('pause'), r.events.join(','));
});

test('the teacher\'s own cut-in attempt does not raise the bar against the next one', () => {
  const g = new SpeechGate();
  run(g, rep(16, () => voiced(-60), 0.1), true);          // faint echo: bar at the -45 floor
  // a voiced attempt that fizzles out before the student is paused
  run(g, [...rep(3, () => voiced(-30), 0.9), ...rep(4, () => noise(-30), 0.9), ...rep(12, silence, 0.02)], true);
  assert.equal(g.bargeLevel(), -45);
});

test('a paused student resumes after 1.5 s even if a hum keeps Silero undecided', () => {
  const g = new SpeechGate();
  const r = run(g, [...rep(4, () => voiced(-20), 0.9), ...rep(4, () => noise(-20), 0.8), ...rep(60, () => noise(-40), 0.4)], true);
  assert.deepEqual(r.events, ['maybe', 'pause', 'false_alarm']);
});

test('input AGC lifts a quiet voice towards -24 dBFS, by at most 18 dB, without clipping a loud one', () => {
  const agc = new SpeechGate.InputAgc();
  let gdb = 0;
  for (let i = 0; i < 94; i++) gdb = agc.update(voiced(-40));
  assert.ok(Math.abs(gdb - 16) < 0.5, String(gdb));
  const loud = voiced(-10);
  assert.equal(agc.update(loud), 0, 'a sudden loud frame gets no gain');
  agc.reset();
  for (let i = 0; i < 94; i++) gdb = agc.update(voiced(-70));
  assert.equal(gdb, 18);
});

console.log(`\n${passed} passed`);
