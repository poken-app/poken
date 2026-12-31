/**
 * Poken — Frontend: mic/camera, WebSocket, whiteboard, transcript, coaching, playback.
 */

// Only a device that never had room for the app gets the desktop-only screen. Over a tablet made small mid-lesson
// (split screen) it would hide Mute and End while the mic and camera are on.
function noteRoom() {
  if (getComputedStyle(document.getElementById("mobile-block")).display === "none") document.body.classList.add("had-room");
}
noteRoom();
window.addEventListener("resize", noteRoom);

// ── DOM refs ─────────────────────────────────────────────────────────────────
const landingScreen   = document.getElementById("landing-screen");
const setupScreen     = document.getElementById("setup-screen");
const sessionScreen   = document.getElementById("session-screen");
const reflectionScreen = document.getElementById("reflection-screen");
const getStartedBtn   = document.getElementById("getStartedBtn");
const customTopic     = document.getElementById("customTopic");
const sessionLanguageEl = document.getElementById("sessionLanguage");
const materialsEl     = document.getElementById("materials");
const useCameraEl     = document.getElementById("useCamera");
const useWhiteboardEl = document.getElementById("useWhiteboard");
const startBtn        = document.getElementById("startBtn");
const stopBtn         = document.getElementById("stopBtn");
const muteBtn         = document.getElementById("muteBtn");
const camToggleBtn    = document.getElementById("camToggleBtn");
const wbToggleBtn     = document.getElementById("wbToggleBtn");
const sessionTopicLabel = document.getElementById("sessionTopicLabel");
const sessionTimer    = document.getElementById("sessionTimer");
const statusDot       = document.getElementById("statusDot");
const statusText      = document.getElementById("statusText");
const sessionHomeBtn  = document.getElementById("sessionHomeBtn");
const orb             = document.getElementById("orb");
const orbWrap         = document.getElementById("orbWrap");
const orbLabel        = document.getElementById("orbLabel");
const speakerLabel    = document.getElementById("speakerLabel");
const orbArea         = document.getElementById("orbArea");
const orbPill         = document.getElementById("orbPill");
const orbPillDot      = document.getElementById("orbPillDot");
const orbPillLabel    = document.getElementById("orbPillLabel");
const micDot          = document.getElementById("micDot");
const micLabel        = document.getElementById("micLabel");
const chatInput       = document.getElementById("chatInput");
const chatSendBtn     = document.getElementById("chatSendBtn");
const mediaContainer  = document.getElementById("mediaContainer");
const whiteboardCanvas = document.getElementById("whiteboardCanvas");
const cameraFeed      = document.getElementById("cameraFeed");
const cameraContainer = document.getElementById("cameraContainer");
const cameraPipFeed   = document.getElementById("cameraPipFeed");
const screenContainer = document.getElementById("screenContainer");
const screenFeed      = document.getElementById("screenFeed");
const screenToggleBtn = document.getElementById("screenToggleBtn");
const wbToolbar       = document.getElementById("wbToolbar");
const wbFullscreenBtn = document.getElementById("wbFullscreenBtn");
const wbResetViewBtn  = document.getElementById("wbResetViewBtn");
const transcriptBody  = document.getElementById("transcriptBody");
const coachingBody    = document.getElementById("coachingBody");
const reflectionSummary    = document.getElementById("reflectionSummary");
const teachAgainBtn   = document.getElementById("teachAgainBtn");
const changeTopicBtn  = document.getElementById("changeTopicBtn");
const reflectionLoadingScreen = document.getElementById("reflection-loading-screen");
const transcriptPanel  = document.getElementById("transcriptPanel");
const coachingPanel    = document.getElementById("coachingPanel");
const resizerLeft      = document.getElementById("resizerLeft");
const resizerRight     = document.getElementById("resizerRight");
const toggleTranscriptBtn = document.getElementById("toggleTranscriptBtn");
const toggleCoachingBtn   = document.getElementById("toggleCoachingBtn");
const cameraDragHandle    = document.getElementById("cameraDragHandle");
const setupError          = document.getElementById("setupError");
const uploadMaterialBtn   = document.getElementById("uploadMaterialBtn");
const sessionFileInput    = document.getElementById("sessionFileInput");
const sessionToast        = document.getElementById("sessionToast");

// ── Ambient Visualizer ──────────────────────────────────────────────────────
let ambientViz = null;

class AmbientVisualizer {
  constructor(canvasId) {
    this.canvas = document.getElementById(canvasId);
    this.ctx = this.canvas.getContext("2d");
    this.rafId = null;
    this.waves = [];
    this.time = 0;
  }

  initWaves() {
    this.waves = [
      { amplitude: 45, frequency: 0.008, speed: 0.015, phase: 0,   opacity: 0.18, yOffset: 0.30 },
      { amplitude: 55, frequency: 0.006, speed: 0.012, phase: 1.2, opacity: 0.14, yOffset: 0.42 },
      { amplitude: 35, frequency: 0.010, speed: 0.018, phase: 2.5, opacity: 0.12, yOffset: 0.55 },
      { amplitude: 50, frequency: 0.007, speed: 0.010, phase: 3.8, opacity: 0.16, yOffset: 0.68 },
      { amplitude: 30, frequency: 0.012, speed: 0.014, phase: 5.0, opacity: 0.10, yOffset: 0.80 },
    ];
  }

  resize() {
    const dpr = window.devicePixelRatio || 1;
    const rect = this.canvas.parentElement.getBoundingClientRect();
    this.canvas.width = rect.width * dpr;
    this.canvas.height = rect.height * dpr;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.w = rect.width;
    this.h = rect.height;
  }

  draw() {
    this.ctx.clearRect(0, 0, this.w, this.h);
    const breathe = 1 + Math.sin(this.time * 0.002) * 0.15;

    for (const wave of this.waves) {
      this.ctx.beginPath();
      this.ctx.strokeStyle = `rgba(255, 115, 85, ${wave.opacity})`;
      this.ctx.lineWidth = 2;
      const baseY = this.h * wave.yOffset;
      const amp = wave.amplitude * breathe;

      for (let x = 0; x <= this.w; x += 4) {
        const y = baseY
          + Math.sin(x * wave.frequency + this.time * wave.speed + wave.phase) * amp
          + Math.sin(x * wave.frequency * 0.5 + this.time * wave.speed * 1.3) * amp * 0.3;
        if (x === 0) this.ctx.moveTo(x, y);
        else this.ctx.lineTo(x, y);
      }
      this.ctx.stroke();
    }

    this.time++;
    this.rafId = requestAnimationFrame(() => this.draw());
  }

  start() {
    this.stop(); // a double click starts twice, and only the newest loop could be stopped
    this.initWaves();
    this.time = 0;
    this.resize();
    this.draw();
    this._resizeHandler = () => this.resize();
    window.addEventListener("resize", this._resizeHandler);
  }

  stop() {
    if (this.rafId) { cancelAnimationFrame(this.rafId); this.rafId = null; }
    if (this._resizeHandler) { window.removeEventListener("resize", this._resizeHandler); this._resizeHandler = null; }
  }
}

// Colours and motion live in CSS (.pk-blob.is-<state> in index.html); this only holds what the DOM around the blob needs.
const ORB_STATES = {
  idle:      { rings: false, label: "" },
  listening: { rings: false, label: "Listening\u2026" },
  thinking:  { rings: false, label: "Thinking\u2026" },
  speaking:  { rings: true,  label: "Speaking\u2026" },
  curious:   { rings: false, label: "Curious!" },
  confused:  { rings: false, label: "Hmm\u2026" },
  excited:   { rings: true,  label: "Excited!" },
};

const SERVER_EMOTION_STATES = new Set(["curious", "confused", "excited", "listening", "thinking"]);

// ── State ────────────────────────────────────────────────────────────────────
let selectedPersona  = "eager";
const sessionPersonaEl = document.getElementById("sessionPersona");
if (sessionPersonaEl) {
  sessionPersonaEl.addEventListener("change", () => {
    // Before the lesson is ready the server drops it; Tab reaches this picker behind the loading screen.
    if ((wsOpen() && sessionReady) || handoverInProgress) wsSend(JSON.stringify({ type: "set_persona", persona: sessionPersonaEl.value }));
    else sessionPersonaEl.value = selectedPersona;
  });
}

let ws               = null;
let lastError        = null;
let micStream        = null;
let micContext       = null;
let micProcessor     = null;
let micMuted         = false;
let cameraStream     = null;
let cameraEnabled    = false;
let screenStream     = null;
let screenEnabled    = false;
let whiteboardEnabled = false;
let whiteboardInited = false;
let sessionReady     = false;
let playbackContext  = null;
let playbackGainNode = null;
let nextPlayTime     = 0;
let activeSources    = [];    // track AudioBufferSourceNodes for interruption
let suppressAudio    = false; // suppress student audio when teacher is interrupting
let lastAudioChunkAt = 0;    // timestamp of last queued audio chunk (echo guard grace period)
let micStartedAt     = 0;    // timestamp when mic started (VAD warm-up grace period)
let audioChunksReceived = 0;
let currentOrbState  = "idle";
let awaitingReflection = false;

// ── Session handover / resume ────────────────────────────────────────────────
// Cloud Run closes the WebSocket at the request timeout (3600s). The server
// issues a resume token after every turn and whenever else what it holds changes;
// on handover or any unexpected close we reconnect with it and the student picks the lesson back
// up. Outgoing frames are queued while the replacement socket connects.
let resumeToken        = null;
let materialsContext   = "";   // server-analyzed materials, handed back on resume so vision never re-runs
let handoverInProgress = false;
let handoverQueue      = [];
let resumeFailures     = 0;    // failed attempts since the lesson was last ready: how long to wait before the next
let refusals           = 0;    // those the server answered with a refusal, which more waiting will not change
let outageSince        = 0;    // when the connection was lost; 0 while there is one
let outageDue          = 0;    // when the latest timer of a lesson or a retry was due
let abandonAttempt     = null; // ends the reconnect now being made, as if it had closed
let shortSessions      = 0;    // sessions in a row that the server gave up on soon after they were ready, or asks for one reflection lost
let stableTimer        = null; // running while a new connection is too young to count as recovered
let resumeRetryTimer   = null;
let oldWs              = null; // socket being replaced; kept open until the new one is ready
const HANDOVER_AUDIO_BYTES = 1_600_000; // 50 s of 16 kHz speech
const RESUME_MAX_FAILURES = 3;      // refusals before giving up
const RESUME_WINDOW_MS    = 90_000; // a network that is down is tried for this long
const RESUME_MAX_DELAY_MS = 10_000;
const RESUME_OPEN_MS      = 15_000; // one attempt's own end: a socket can sit unopened for minutes,
const RESUME_READY_MS     = 45_000; // or open and then never hear that the lesson is ready
const SILENCE_MS          = 25_000; // the server sends something every 10 s at least
const STABLE_SESSION_MS   = 60_000; // Gemini can accept a session and then close it, so session_ready alone proves nothing
const STORED_SESSION_KEY  = "poken_session";
const STORED_SESSION_TTL_MS = 15 * 60 * 1000;

function wsOpen() {
  return !!ws && ws.readyState === WebSocket.OPEN;
}

/** Send to the live socket, or queue it during a handover. The new socket opens a second or two before
 *  the server can use what arrives on it, so an open socket is not enough: session_ready ends the handover. */
function wsSend(payload) {
  if (handoverInProgress) {
    handoverQueue.push(payload);
    // Full: drop the oldest audio, never a message.
    if (handoverQueue.reduce((sum, f) => sum + (f.byteLength || 0), 0) > HANDOVER_AUDIO_BYTES) handoverQueue.splice(handoverQueue.findIndex(f => f.byteLength), 1);
  } else {
    noteTyped(payload);
    if (wsOpen()) { try { ws.send(payload); } catch (_) {} }
  }
}
// Typed lines sent and not yet answered with typed_ok. One lost on the way (a drop, or a handover that was
// already on its way here) goes again on the next connection.
let unheard = [];
let typedUnanswered = 0;   // when the server took the last typed line, until the student says anything
function noteTyped(frame) {
  if (typeof frame === "string" && frame.startsWith('{"type":"text_input"')) unheard.push(frame);
}

// The server takes messages up to 1 MB, so files go in pieces. A multiple of 4 keeps each one valid base64.
const FILE_PIECE_CHARS = 700_000;
function sendFile(sock, { name, mimeType, base64 }) {
  for (let i = 0; i < base64.length; i += FILE_PIECE_CHARS) {
    sock.send(JSON.stringify({ type: "material_file", name, mimeType, base64: base64.slice(i, i + FILE_PIECE_CHARS), last: i + FILE_PIECE_CHARS >= base64.length }));
  }
}

// Goes up whenever a screen that uses the camera or mic is left. The browser can take seconds to hand
// over a stream (a permission prompt), and one that arrives after that must be switched off, not used.
let mediaGeneration = 0;
let mediaStarting = -1; // the generation whose camera and mic are being opened
class LeftScreen extends Error {}
async function openMedia(request, generation = mediaGeneration) {
  const stream = await request;
  if (generation === mediaGeneration) return stream;
  stream.getTracks().forEach(t => t.stop());
  throw new LeftScreen("left the screen");
}

// Closing the tab or the browser's Back ends the lesson and Resume with it. Only the browser's own "Leave site?" can ask.
window.addEventListener("beforeunload", e => {
  if (!resumeToken || (sessionScreen.style.display !== "flex" && !awaitingReflection)) return;
  e.preventDefault();
  e.returnValue = "";
});

let accountId, lessonAccount; // who is signed in, and who started the lesson
let resumedLearnTopic = null; // the Learn tree does not survive a reload; which topic it was must
const ownerGone = () => !!lessonAccount && lessonAccount !== accountId;
/** A lesson does not reconnect for whoever is at the computer after its owner has signed out. */
function endForSignOut() {
  lastError = "You are signed out, so the lesson was not reconnected.";
  disconnect();
}

function storeSessionForResume() {
  // A lesson still running after its owner left must not come back as the next person's "Resume last session".
  if (!resumeToken || (lessonAccount && lessonAccount !== accountId)) return;
  try {
    sessionStorage.setItem(STORED_SESSION_KEY, JSON.stringify({
      token: resumeToken,
      owner: lessonAccount,
      materialsContext,
      unfinished: unfinishedLine,
      // materials is the box only: Learn notes are not the teacher's typing, and materialsContext already has them.
      settings: { topic: sessionTopic, language: sessionLanguage, persona: selectedPersona, materials: materialsEl.value, seed: window.pokenSeedQuestion, learnTopic: window.pokenLearnTopicId?.(sessionTopic) || resumedLearnTopic },
      savedAt: Date.now(),
    }));
  } catch (_) {}
}

function loadStoredSession() {
  try {
    const raw = sessionStorage.getItem(STORED_SESSION_KEY);
    if (!raw) return null;
    const data = JSON.parse(raw);
    if (!data || !data.token || Date.now() - (data.savedAt || 0) > STORED_SESSION_TTL_MS) return null;
    // An account that changed while the page was away is never announced as a change.
    if (data.owner && data.owner !== accountId) return null;
    return data;
  } catch (_) { return null; }
}

function clearStoredSession() {
  try { sessionStorage.removeItem(STORED_SESSION_KEY); } catch (_) {}
}

// ── Debug event log (persists across screen transitions) ────────────────────
const debugEvents = [];
function debugLog(level, message) {
  debugEvents.push({ ts: Date.now(), level, message });
  if (debugEvents.length > 200) debugEvents.splice(0, debugEvents.length - 200);
}
function renderDebugPanel() {
  const panel = document.getElementById("debugPanel");
  const body = document.getElementById("debugPanelBody");
  if (!panel || !body) return;
  if (!debugEvents.some(e => e.level === "error")) {
    panel.style.display = "none";
    return;
  }
  body.innerHTML = "";
  for (const ev of debugEvents) {
    const d = new Date(ev.ts);
    const ts = d.toLocaleTimeString("en-US", { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" });
    const ms = String(d.getMilliseconds()).padStart(3, "0");
    const line = document.createElement("div");
    line.className = "debug-line debug-" + ev.level;
    line.innerHTML = `<span class="debug-ts">${ts}.${ms}</span> ${escapeHtml(ev.message)}`;
    body.appendChild(line);
  }
  panel.style.display = "flex";
  body.scrollTop = body.scrollHeight;
}
function clearDebugPanel() {
  const panel = document.getElementById("debugPanel");
  if (panel) panel.style.display = "none";
}
document.getElementById("debugDismissBtn")?.addEventListener("click", clearDebugPanel);
// **bold** that hugs words. Python's x**2 and 2**x are not bold. No lookbehind here: before Safari 16.4
// it is a syntax error, and then no lesson starts.
const BOLD = /(^|[^A-Za-z0-9_*])\*\*([^\s*](?:(?:[^*\n]|\*(?!\*))*?[^\s*([{])??)\*\*/g;   // f(**kw), g(**kw) is not bold

function escapeHtml(s) {
  const d = document.createElement("div");
  d.textContent = s;
  return d.innerHTML;
}

// Audio config
const SEND_SAMPLE_RATE        = 16000;
const RECV_SAMPLE_RATE        = 24000;
const BUFFER_SIZE             = 2048;
const SILENCE_BUFFERS_BEFORE_END = 18;
const SPEECH_ENERGY_THRESHOLD = 0.006;
// A fan or hum above that would hold a turn open for ever, so speech must also stand out from the quietest buffer
// of the last 5 s. ponytail: a sound held level for longer than that counts as noise; raise the window if it matters.
const NOISE_WINDOW_BUFFERS = 39; // 128 ms each
const NOISE_MARGIN = 2.5;
// When student audio is playing through speakers, the mic picks up echo.
// Use a higher threshold during playback so only real teacher speech triggers VAD,
// not speaker echo. This prevents both false interruptions and hallucinated teacher turns.
const ECHO_GUARD_MULTIPLIER   = 5; // 0.006 * 5 = 0.03 (echo ~0.01-0.02, real speech ~0.05+)
// Speech is sustained; a tap, click or knock is not. Requiring two consecutive
// 128 ms buffers above threshold rejects transients while costing ~256 ms of
// barge-in latency. Raise to 3 if knocks still get through in a noisy room.
const SPEECH_BUFFERS_BEFORE_START = 2;

let vadInSpeech     = false;
let vadSilenceCount = 0;
let vadPendingCount  = 0;
let vadPendingFrames = [];   // onset audio held until speech is confirmed
let noiseBuffers = [];       // loudness of the energy detector's last buffers

// ── Speech detection: Silero VAD + SpeechGate (public/speech-gate.js) ────────
// The energy check above treats any loud sound as speech, so desk slams and whispers cut the
// student off. Silero (a ~2 MB neural VAD) scores each 32 ms frame; SpeechGate turns those scores
// into decisions, and only voiced, loud speech can pause the student. A pause becomes a real
// interruption after ~0.6 s of speech; anything shorter resumes the student where it stopped.
// `?vad=energy` keeps the old detector for comparison; it is also the fallback until Silero loads.
const VAD_ENGINE = new URLSearchParams(location.search).get("vad") === "energy" ? "energy" : "silero";
const SILERO_MODEL_URL = "vendor/silero_vad_v5.onnx";
const SILERO_FRAME = 512;            // 32 ms at 16 kHz
const PLAYBACK_GAIN = 2.5;
const DUCK_FACTOR = 0.3;             // student volume while a sound is being judged
// Explicit, so every browser applies them: echo cancellation keeps the student's own voice out of
// the VAD, and AGC lifts soft voices enough for Silero to hear them.
const MIC_AUDIO_CONSTRAINTS = { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true };
let sileroSession = null;
let sileroState = null;              // recurrent state tensor, carried frame to frame
let sileroSr = null;
let sileroLoading = null;
let speechGate = null;
let inputAgc = null;                 // lifts quiet voices for Silero (and, capped, for Gemini)
const GEMINI_MAX_GAIN_DB = 12;
let vadChain = Promise.resolve();    // Silero inference is async; frames are judged strictly in order
let vadGeneration = 0;               // bumped on reset so in-flight frames from before are ignored
let sileroActive = false;            // Silero has taken over from the energy detector this mic session
let studentPausedByVad = false;
let studentDucked = false;

// Whiteboard
let currentTool  = "pen";
let currentColor = "#000000";
let canvasDirty  = false;
let wbDrawing    = false;
let wbLastX = 0, wbLastY = 0;
let wbPenSize    = 3;
let wbEraserSize = 30;
let wbZoom       = 1;
let wbPanX       = 0;
let wbPanY       = 0;
let wbIsPanning  = false;
let wbPanClientStartX = 0;
let wbPanClientStartY = 0;
let wbPanOriginX = 0;
let wbPanOriginY = 0;
let wbEventsBound = false;

// Fullscreen and overlays
let wbCssFullscreen = false;

// Camera floating PiP
let cameraDragging = false;
let cameraDragStartX = 0;
let cameraDragStartY = 0;
let cameraStartLeft = 0;
let cameraStartTop = 0;
let cameraFloatLeft = 0;
let cameraFloatTop = 0;

// Frame sending
let frameInterval   = null;
let lastSpeechFrameTime = 0;
let lastWordsHeardAt = 0;   // the server's last transcript of the teacher
let lastSilentFrameTime = 0;
const SILENT_FRAME_INTERVAL_MS = 8000; // send one camera frame every 8s when silent (for visual context without triggering hallucination)
const FRAME_SPEECH_WINDOW_MS = 4000;
const compositeCanvas = document.createElement("canvas");
compositeCanvas.width = 1280;
compositeCanvas.height = 720;

// Transcript
let transcriptEntryId = 0;
let currentTeacherEntry = null;
let unfinishedLine = null; // the teacher's last spoken line, handed back on resume in case the server had not logged it
let currentStudentEntry = null;
let lastTeacherFinalizedAt = 0;
let lastStudentFinalizedAt = 0;
const lastEntryOf = {};   // the last spoken line of each: the one that words arriving just after it closed belong to
const STALE_CHUNK_WINDOW_MS = 600;
const liveCleanupTimers = new Map();
const liveCleanupInFlight = new Map();
const LIVE_CLEANUP_DEBOUNCE_MS = 250;
const transcriptContextHistory = [];
const MAX_TRANSCRIPT_CONTEXT_ITEMS = 10;

// Session state
let sessionTopic     = "";
let sessionLanguage  = "English";
let sessionMaterials = "";
let sessionLearnNotes = "";   // the Learn Mode tree for this topic, compiled by learn.js
let sessionStartTime = 0;
let sessionDuration  = 0;
let timerInterval    = null;

// Idle timeout: 60s no activity (voice, click, keypress, upload) → modal, then 30s countdown → end session
const IDLE_WARN_MS      = 60 * 1000;
const IDLE_CHECK_MS     = 5000;
const IDLE_COUNTDOWN_SEC = 30;
let lastActivityTimestamp = 0;
let idleCheckInterval   = null;
let idleCountdownInterval = null;
let idleCountdownSec = IDLE_COUNTDOWN_SEC;

// File uploads
const fileDropZone = document.getElementById("fileDropZone");
const fileInput    = document.getElementById("fileInput");
let uploadedFiles  = []; // { name, mimeType, base64, size }
let filesReading   = 0;  // calls to processFiles still waiting for a file

// Panel resizing and toggles
const TRANSCRIPT_DEFAULT_WIDTH = 300;
const COACHING_DEFAULT_WIDTH   = 260;
const MIN_PANEL_WIDTH = 120;
const MAX_PANEL_WIDTH = 480;
let transcriptPanelWidth = TRANSCRIPT_DEFAULT_WIDTH;
let coachingPanelWidth   = COACHING_DEFAULT_WIDTH;
let transcriptCollapsed  = false;
let coachingCollapsed   = false;
let resizingLeft = false, resizingRight = false;

// ── Startup tone & sounds ────────────────────────────────────────────────────
let _audioCtx = null;
let _startupPlayed = false;

function getAudioCtx() {
  if (!_audioCtx) _audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  return _audioCtx;
}

function playStartupTone() {
  if (_startupPlayed) return;
  const ctx = getAudioCtx();
  const run = () => {
    if (_startupPlayed || ctx.state !== "running") return;
    _startupPlayed = true;
    const dur = 1.7, freq = 196, t = ctx.currentTime;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.38, t + 0.04);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    g.connect(ctx.destination);
    [1, 1.006, 2.48].forEach((mult, i) => {
      const o = ctx.createOscillator();
      o.type = "sine";
      o.frequency.setValueAtTime(freq * mult, t);
      if (i < 2) {
        o.frequency.linearRampToValueAtTime(freq * mult * 1.02, t + dur * 0.5);
        o.connect(g);
      } else {
        const g3 = ctx.createGain();
        g3.gain.setValueAtTime(0.22, t);
        g3.gain.exponentialRampToValueAtTime(0.001, t + dur * 0.6);
        o.connect(g3); g3.connect(g);
      }
      o.start(t); o.stop(t + dur);
    });
  };
  if (ctx.state === "suspended") ctx.resume().then(run); else run();
}

function playButtonSound(type) {
  try {
    const ctx = getAudioCtx();
    if (ctx.state === "suspended") return;
    const t = ctx.currentTime;
    const g = ctx.createGain();
    g.connect(ctx.destination);
    if (type === "confirm") {
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(0.2, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.28);
      [320, 324].forEach(f => {
        const o = ctx.createOscillator(); o.type = "sine";
        o.frequency.setValueAtTime(f, t);
        o.frequency.linearRampToValueAtTime(f + 80, t + 0.12);
        o.connect(g); o.start(t); o.stop(t + 0.28);
      });
    } else {
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(0.15, t + 0.015);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.22);
      const o = ctx.createOscillator(); o.type = "sine";
      o.frequency.setValueAtTime(220, t);
      o.frequency.exponentialRampToValueAtTime(180, t + 0.22);
      o.connect(g); o.start(t); o.stop(t + 0.22);
    }
  } catch (_) {}
}

["click", "touchstart", "keydown"].forEach(ev => {
  document.addEventListener(ev, playStartupTone, { once: true, capture: true });
});

// ── Setup hardware (camera preview + mic level) ───────────────────────────────
let setupPreviewStream = null;
let setupMicContext = null;
let setupMicAnimationId = null;
let proTipInterval = null;

function setSetupPreviewPlaceholder(previewEl, text) {
  previewEl.innerHTML = `<span style="font-size:0.75rem;color:var(--poken-text-secondary);">${text}</span>`;
}

function stopSetupHardware() {
  mediaGeneration++;
  if (setupMicAnimationId) {
    cancelAnimationFrame(setupMicAnimationId);
    setupMicAnimationId = null;
  }
  if (setupMicContext) {
    setupMicContext.close().catch(() => {});
    setupMicContext = null;
  }
  if (setupPreviewStream) {
    setupPreviewStream.getTracks().forEach(t => t.stop());
    setupPreviewStream = null;
  }
  const previewEl = document.getElementById("setupPreviewVideo");
  if (previewEl) setSetupPreviewPlaceholder(previewEl, "Camera preview");
  const barEl = document.getElementById("setupMicBar");
  if (barEl) {
    barEl.style.width = "";
    barEl.style.animation = "";
  }
  if (proTipInterval) {
    clearInterval(proTipInterval);
    proTipInterval = null;
  }
}

async function startSetupHardware() {
  stopSetupHardware();
  const previewEl = document.getElementById("setupPreviewVideo");
  const barEl = document.getElementById("setupMicBar");
  try {
    const stream = await openMedia(navigator.mediaDevices.getUserMedia({ video: true, audio: MIC_AUDIO_CONSTRAINTS }));
    setupPreviewStream = stream;
    if (previewEl) {
      previewEl.innerHTML = "";
      const video = document.createElement("video");
      video.autoplay = true;
      video.muted = true;
      video.playsInline = true;
      video.srcObject = stream;
      video.style.cssText = "width:100%;height:100%;object-fit:cover;transform:scaleX(-1);";
      previewEl.appendChild(video);
    }
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    setupMicContext = ctx;
    const src = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.8;
    src.connect(analyser);
    const dataArray = new Uint8Array(analyser.frequencyBinCount);
    function tick() {
      setupMicAnimationId = requestAnimationFrame(tick);
      analyser.getByteFrequencyData(dataArray);
      let sum = 0;
      for (let i = 0; i < dataArray.length; i++) sum += dataArray[i];
      const avg = sum / dataArray.length;
      const pct = Math.min(100, (avg / 128) * 100);
      if (barEl) {
        barEl.style.width = pct + "%";
        barEl.style.animation = "none";
      }
    }
    tick();
  } catch (e) {
    if (e instanceof LeftScreen) return;
    console.warn("[Poken] Setup hardware:", e);
    if (previewEl) setSetupPreviewPlaceholder(previewEl, "Camera unavailable");
  }
}

// ── Landing → Setup ──────────────────────────────────────────────────────────
getStartedBtn.addEventListener("click", () => {
  playButtonSound("confirm");
  landingScreen.classList.add("fade-out");
  setTimeout(() => {
    landingScreen.classList.remove("fade-out");
    if (landingScreen.style.display === "none") return;   // a double click, or another screen was opened meanwhile
    landingScreen.style.display = "none";
    setupError.hidden = true;
    setupScreen.style.display = "block";
    setupScreen.classList.add("fade-in");
    setTimeout(() => setupScreen.classList.remove("fade-in"), 300);
    if (!ambientViz) ambientViz = new AmbientVisualizer("ambientCanvas");
    ambientViz.start();
    startSetupHardware();
    setProTip();
    proTipInterval = setInterval(setProTip, 10000);
    updateStartButton();
    updateResumeButton();
  }, 280);
});

// ── Persona selection ────────────────────────────────────────────────────────
const personaCards = document.querySelectorAll(".persona-card");
function markPersona() {
  personaCards.forEach(c => {
    const on = c.dataset.persona === selectedPersona;
    c.classList.toggle("selected", on);
    c.setAttribute("aria-pressed", String(on));
  });
}
/** Lets the keyboard use an element that is not a real button. */
function keyboardButton(el) {
  el.tabIndex = 0;
  el.setAttribute("role", "button");
  el.addEventListener("keydown", (e) => {
    if (e.target !== el || (e.key !== "Enter" && e.key !== " ")) return;
    e.preventDefault();
    el.click();
  });
}
personaCards.forEach(card => {
  keyboardButton(card);
  card.addEventListener("click", () => { selectedPersona = card.dataset.persona; markPersona(); });
});
markPersona();

if (customTopic) {
  customTopic.addEventListener("input", updateStartButton);
  customTopic.addEventListener("change", updateStartButton);
}

function updateStartButton() {
  const hasTopic = !!customTopic?.value.trim();
  // A file kept in iCloud is fetched as it is read: a lesson started meanwhile would go without it.
  startBtn.disabled = !hasTopic || filesReading > 0;
  const label = filesReading > 0 ? "Reading your files\u2026" : hasTopic ? "Start teaching" : "Enter a topic";
  // Written only when it changes: on a translated page a rewrite on blur takes away the node under the finger, and the click is lost.
  if (startBtn.said !== label) startBtn.textContent = startBtn.said = label;
}

function getSelectedTopic() {
  return customTopic.value.trim() || "the topic";
}

function getSessionLanguage() {
  return sessionLanguageEl?.value?.trim() || "English";
}

// ── File upload handling ──────────────────────────────────────────────────────
const ACCEPTED_TYPES = new Set([
  "application/pdf",
  "image/png", "image/jpeg", "image/jpg", "image/gif", "image/webp",
  "text/plain", "text/markdown", "text/csv",
  "video/mp4", "video/quicktime", "video/webm", "video/x-msvideo", "video/mpeg",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
]);
// api/server.ts enforces the same limits; these are here so the teacher gets a clear reason.
const MAX_FILES = 5;
const MAX_FILE_SIZE = 12 * 1024 * 1024;
const MAX_TOTAL_FILE_SIZE = 30 * 1024 * 1024;
// By file ending, before the browser's word for it: that can be empty, and a CSV is an Excel file to
// Firefox on a Windows PC with Office, which would be refused.
const EXT_MIME_TYPES = {
  md: "text/markdown", txt: "text/plain", csv: "text/csv", pdf: "application/pdf",
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif", webp: "image/webp",
  mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm", avi: "video/x-msvideo",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
};
const fileExt = (name) => name.split(".").pop().toLowerCase();

/** Base64 payload of a File (the data URL with its prefix stripped). */
function readFileBase64(file) {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(",")[1] || "");
    reader.onerror = reader.onabort = () => resolve("");
    setTimeout(() => reader.abort(), 120_000);   // Start waits for it
    reader.readAsDataURL(file);
  });
}

function getFileIcon(mimeType) {
  if (mimeType === "application/pdf") return "\u{1F4C4}";
  if (mimeType.startsWith("image/"))  return "\u{1F5BC}";
  if (mimeType.startsWith("video/"))  return "\u{1F3AC}";
  return "\u{1F4DD}";
}

function formatFileSize(bytes) {
  if (bytes < 1024)           return bytes + " B";
  if (bytes < 1024 * 1024)    return (bytes / 1024).toFixed(1) + " KB";
  return (bytes / (1024 * 1024)).toFixed(1) + " MB";
}

/** Why `file` can't be added next to `others`, or "" when it can. */
function fileProblem(file, mimeType, others = []) {
  if (!ACCEPTED_TYPES.has(mimeType)) return `Your student can't read "${file.name}". Try a PDF, slides, Word, an image or text.`;
  if (!file.size) return `"${file.name}" is empty.`;
  if (file.size > MAX_FILE_SIZE) return `"${file.name}" is too big (${formatFileSize(file.size)}). The limit is ${formatFileSize(MAX_FILE_SIZE)}.`;
  if (others.length >= MAX_FILES) return `"${file.name}" wasn't added. A lesson can take ${MAX_FILES} files.`;
  if (others.reduce((sum, f) => sum + f.size, file.size) > MAX_TOTAL_FILE_SIZE) return `"${file.name}" wasn't added. Files can add up to ${formatFileSize(MAX_TOTAL_FILE_SIZE)}.`;
  return "";
}

function renderFileList(problem = "") {
  const zone = fileDropZone;
  zone.querySelector(".file-drop-problem")?.remove();
  if (problem) {
    const note = document.createElement("div");
    note.className = "file-drop-problem";
    note.setAttribute("role", "alert");
    note.textContent = problem;
    zone.prepend(note);
  }
  zone.querySelector(".file-list")?.remove();
  zone.querySelector(".file-drop-add-more")?.remove();

  const hasFiles = uploadedFiles.length > 0;
  zone.classList.toggle("has-files", hasFiles);
  for (const sel of [".file-drop-icon", ".file-drop-label"]) {
    const el = zone.querySelector(sel);
    if (el) el.style.display = hasFiles ? "none" : "";
  }
  if (!hasFiles) return;

  const list = document.createElement("div");
  list.className = "file-list";

  uploadedFiles.forEach((file, idx) => {
    const item = document.createElement("div");
    item.className = "file-item";
    item.innerHTML = `
      <span class="file-item-icon">${getFileIcon(file.mimeType)}</span>
      <span class="file-item-name">${escapeHtml(file.name)}</span>
      <span class="file-item-size">${formatFileSize(file.size)}</span>
    `;
    const removeBtn = document.createElement("button");
    removeBtn.className = "file-item-remove";
    removeBtn.textContent = "\u2715";
    removeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      uploadedFiles.splice(idx, 1);
      renderFileList();
    });
    item.appendChild(removeBtn);
    list.appendChild(item);
  });

  zone.appendChild(list);

  const addMore = document.createElement("button");
  addMore.className = "file-drop-add-more";
  addMore.textContent = "+ Add more files";
  addMore.addEventListener("click", (e) => { e.stopPropagation(); fileInput.click(); });
  zone.appendChild(addMore);
}

async function processFiles(files) {
  const list = uploadedFiles; // a new lesson or topic replaces it, and a late read is not for that one
  let problem = "";
  filesReading++;
  updateStartButton();
  for (const file of files) {
    if (uploadedFiles.some(f => f.name === file.name && f.size === file.size)) continue;
    const mimeType = EXT_MIME_TYPES[fileExt(file.name)] || file.type;
    const why = fileProblem(file, mimeType, uploadedFiles);
    if (why) { problem ||= why; continue; }
    const base64 = await readFileBase64(file);
    if (base64) list.push({ name: file.name, mimeType, base64, size: file.size });
    else problem ||= `Couldn't read "${file.name}".`;
  }
  filesReading--;
  updateStartButton();
  renderFileList(problem);
}

fileDropZone.addEventListener("click", () => fileInput.click());
keyboardButton(fileDropZone);
fileDropZone.setAttribute("aria-label", "Add study materials");

fileInput.addEventListener("change", () => {
  if (fileInput.files.length) processFiles(Array.from(fileInput.files));
  fileInput.value = ""; // so the same file can be re-added
});

fileDropZone.addEventListener("dragover", (e) => {
  e.preventDefault();
  e.stopPropagation();
  fileDropZone.classList.add("drag-over");
});

fileDropZone.addEventListener("dragleave", (e) => {
  e.preventDefault();
  e.stopPropagation();
  fileDropZone.classList.remove("drag-over");
});

fileDropZone.addEventListener("drop", (e) => {
  e.preventDefault();
  e.stopPropagation();
  fileDropZone.classList.remove("drag-over");
  if (e.dataTransfer.files.length) processFiles(Array.from(e.dataTransfer.files));
});

// ── Orb state machine ────────────────────────────────────────────────────────
function setOrbState(name) {
  if (name === currentOrbState) return;
  currentOrbState = name;
  const s = ORB_STATES[name] || ORB_STATES.idle;
  const stateClass = "is-" + (ORB_STATES[name] ? name : "idle");
  for (const el of [orb, orbPillDot]) {
    el.classList.remove(...Object.keys(ORB_STATES).map((k) => "is-" + k));
    el.classList.add(stateClass);
  }
  orbWrap.classList.toggle("rings-on", s.rings);
  orbLabel.textContent = s.label;
  orbPillLabel.textContent = s.label;
}

// ── Mic & status ─────────────────────────────────────────────────────────────
function setMicActive(active) {
  micDot.classList.toggle("active", active);
  micLabel.classList.toggle("active", active);
  micLabel.textContent = active ? "mic on" : "mic off";
}

function setStatus(msg, type) {
  if (statusText.said !== msg) statusText.textContent = statusText.said = msg; // a screen reader reads every write aloud
  statusText.title = msg; // the line is clipped to one row in CSS; hover shows the full text
  statusDot.className = "status-dot" + (type === "connected" ? " connected" : type === "error" ? " error" : "");
  // The full-screen board covers the status line; the toast is above it.
  if (type === "error" && isWbFullscreenActive()) showProblem(msg);
}

// ── PCM helpers ──────────────────────────────────────────────────────────────
function float32ToPcm16(f32) {
  const pcm = new Int16Array(f32.length);
  for (let i = 0; i < f32.length; i++) {
    const s = Math.max(-1, Math.min(1, f32[i]));
    pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return pcm.buffer;
}

function pcm16ToFloat32(pcm16) {
  const f32 = new Float32Array(pcm16.length);
  for (let i = 0; i < pcm16.length; i++) f32[i] = pcm16[i] / (pcm16[i] < 0 ? 0x8000 : 0x7fff);
  return f32;
}

// ── Audio playback ───────────────────────────────────────────────────────────
async function playPcm24k(arrayBuffer) {
  if (!arrayBuffer || arrayBuffer.byteLength === 0) return;
  if (awaitingReflection) return;
  if (suppressAudio) return; // teacher is interrupting — discard incoming student audio
  try {
    audioChunksReceived++;
    if (audioChunksReceived === 1) setOrbState("speaking");
    if (!playbackContext) playbackContext = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: RECV_SAMPLE_RATE });
    if (playbackContext.state === "suspended" && !studentPausedByVad) await playbackContext.resume();

    const pcm16 = new Int16Array(arrayBuffer);
    const f32 = pcm16ToFloat32(pcm16);
    const buf = playbackContext.createBuffer(1, f32.length, RECV_SAMPLE_RATE);
    buf.getChannelData(0).set(f32);

    const src = playbackContext.createBufferSource();
    src.buffer = buf;
    if (!playbackGainNode) {
      playbackGainNode = playbackContext.createGain();
      playbackGainNode.gain.value = studentDucked ? PLAYBACK_GAIN * DUCK_FACTOR : PLAYBACK_GAIN;
      playbackGainNode.connect(playbackContext.destination);
    }
    src.connect(playbackGainNode);
    const now = playbackContext.currentTime;
    if (nextPlayTime < now) nextPlayTime = now + 0.08; // 80ms jitter buffer to prevent audio pops from chunk gaps
    src.start(nextPlayTime);
    nextPlayTime += buf.duration;
    // Track source for interruption
    activeSources.push(src);
    lastAudioChunkAt = Date.now();
    src.onended = () => {
      const idx = activeSources.indexOf(src);
      if (idx !== -1) activeSources.splice(idx, 1);
    };
  } catch (err) { console.error("playPcm24k:", err); }
}

/** Immediately stop all queued audio playback (for teacher interruption) */
function interruptPlayback() {
  for (const src of activeSources) {
    try { src.stop(); } catch (_) {}
  }
  activeSources = [];
  nextPlayTime = 0;
  audioChunksReceived = 0;
  lastAudioChunkAt = 0; // genuine interruption — clear grace period
  // The stopped sources are gone, so a VAD pause or duck has nothing left to hold.
  resumeStudent();
  duckStudent(false);
}

/** Lower the student's volume while a sound is being judged (barge-in stage 1). */
function duckStudent(on) {
  studentDucked = on;
  if (!playbackGainNode || !playbackContext) return;
  const target = on ? PLAYBACK_GAIN * DUCK_FACTOR : PLAYBACK_GAIN;
  try { playbackGainNode.gain.setTargetAtTime(target, playbackContext.currentTime, 0.03); }
  catch (_) { playbackGainNode.gain.value = target; }
}

/** Freeze the student mid-word without losing its queued audio (barge-in stage 2). */
function pauseStudent() {
  if (!playbackContext || studentPausedByVad) return;
  studentPausedByVad = true;
  const ctx = playbackContext;
  // A resume can land while this suspend is still pending; honour whichever was asked for last.
  ctx.suspend().then(() => {
    if (!studentPausedByVad && ctx.state === "suspended") ctx.resume().catch(() => {});
  }).catch(() => {});
}

/** Continue the student exactly where pauseStudent() froze it. */
function resumeStudent() {
  if (!studentPausedByVad) return;
  studentPausedByVad = false;
  if (playbackContext && playbackContext.state === "suspended") playbackContext.resume().catch(() => {});
}

function stopPlayback() {
  for (const src of activeSources) { try { src.stop(); } catch (_) {} }
  activeSources = [];
  playbackGainNode = null;
  if (playbackContext) { try { playbackContext.close(); } catch (_) {} playbackContext = null; }
  nextPlayTime = 0;
  suppressAudio = false;
  studentPausedByVad = false;
  studentDucked = false;
}

// ── Transcript management ────────────────────────────────────────────────────
// New lines are followed until the teacher scrolls back to reread. Only a scroll changes that: a panel that
// shrinks (the board opens) moves the end away too.
let followTranscript = true;
transcriptBody.addEventListener("scroll", () => {
  followTranscript = transcriptBody.scrollHeight - transcriptBody.scrollTop - transcriptBody.clientHeight < 60;
});

function addTranscriptEntry(speaker, type) {
  const id = ++transcriptEntryId;
  const div = document.createElement("div");
  div.className = "t-entry";

  const sp = document.createElement("div");
  sp.className = `t-speaker ${type}`;
  sp.textContent = speaker;

  const txt = document.createElement("div");
  txt.className = "t-text";
  txt.dir = "auto"; // Arabic reads right to left

  div.appendChild(sp);
  div.appendChild(txt);
  transcriptBody.appendChild(div);
  if (followTranscript) transcriptBody.scrollTop = transcriptBody.scrollHeight;

  return { id, el: div, textEl: txt, rawText: "", speaker, type };
}

// A typed line is shown as soon as it leaves the box; the server says when it did not take one.
function markNotSent(text) {
  const line = Array.from(transcriptBody.children).reverse().find(e => e.typed === text);   // not by what is on screen: the browser's translator rewrites it
  if (line) { line.children[0].textContent = "You (typed, not sent)"; line.typed = null; }
}

function rememberTranscriptContext(speaker, text) {
  const clean = (text || "").replace(/\s+/g, " ").trim();
  if (!clean) return;
  transcriptContextHistory.push({ speaker: speaker || "Speaker", text: clean });
  if (transcriptContextHistory.length > MAX_TRANSCRIPT_CONTEXT_ITEMS) {
    transcriptContextHistory.splice(0, transcriptContextHistory.length - MAX_TRANSCRIPT_CONTEXT_ITEMS);
  }
}

function buildTranscriptContext(currentEntry) {
  const items = transcriptContextHistory.slice(-6).map(item => `${item.speaker}: ${item.text}`);
  if (currentEntry && currentEntry.speaker && currentEntry.rawText) {
    items.push(`${currentEntry.speaker}: ${currentEntry.rawText.replace(/\s+/g, " ").trim()}`);
  }
  return items.join("\n");
}

function appendToEntry(entry, chunk, options) {
  if (!entry) return;
  const live = options && options.live !== false;
  const predict = options && options.predict === true;
  entry.rawText += chunk;
  entry.final = false;
  entry.textEl.textContent = live ? entry.rawText : "\u2026";
  if (predict && live) scheduleLiveCleanup(entry);
  if (followTranscript) transcriptBody.scrollTop = transcriptBody.scrollHeight;
}

// Tidying trims a closed line, so a sentence added afterwards would run into it.
const spaced = (entry, more) => (/[.?!]$/.test(entry.rawText) && !/^\s/.test(more) ? " " : "") + more;

function scheduleLiveCleanup(entry) {
  if (!entry || !entry.rawText.trim()) return;
  const prev = liveCleanupTimers.get(entry.id);
  if (prev) clearTimeout(prev);
  const timer = setTimeout(() => {
    liveCleanupTimers.delete(entry.id);
    refineLiveTranscript(entry).catch(() => {});
  }, LIVE_CLEANUP_DEBOUNCE_MS);
  liveCleanupTimers.set(entry.id, timer);
}

async function requestTranscriptCleanup(entry, text, mode, extra) {
  const res = await fetch("/api/cleanup-transcript", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      text,
      topic: sessionTopic,
      language: sessionLanguage,
      mode,
      speaker: entry.speaker || "Speaker",
      ...extra,
    }),
  });
  return (await res.json()).cleaned;
}

// Rejects empty results and runaway output (a model echoing its prompt).
function isSaneCleanup(cleaned, source) {
  return !!(cleaned && cleaned.trim() && cleaned.length <= Math.max(source.length * 3, source.length + 80));
}

async function refineLiveTranscript(entry) {
  if (!entry || !entry.rawText.trim()) return;
  if (liveCleanupInFlight.get(entry.id)) return;
  liveCleanupInFlight.set(entry.id, true);
  const sourceText = entry.rawText;
  try {
    const cleaned = await requestTranscriptCleanup(entry, sourceText, "live", { context: buildTranscriptContext() });
    if (entry.final || !isSaneCleanup(cleaned, sourceText)) return; // the final cleanup had more to go on
    // If newer chunks arrived, preserve the newer suffix while applying corrected prefix.
    if (entry.rawText !== sourceText) {
      const latest = entry.rawText;
      const suffix = latest.startsWith(sourceText) ? latest.slice(sourceText.length) : "";
      entry.rawText = `${cleaned}${suffix}`;
      entry.textEl.textContent = entry.rawText;
      scheduleLiveCleanup(entry);
      return;
    }
    entry.rawText = cleaned;
    entry.textEl.textContent = cleaned;
  } catch (_) {
    // transient failures during streaming are fine to drop
  } finally {
    liveCleanupInFlight.delete(entry.id);
  }
}

async function cleanupEntry(entry, showCleaningState = true) {
  if (!entry || !entry.rawText.trim()) return;
  const t = liveCleanupTimers.get(entry.id);
  if (t) {
    clearTimeout(t);
    liveCleanupTimers.delete(entry.id);
  }
  entry.final = true;
  if (showCleaningState) entry.textEl.classList.add("cleaning");
  const sent = entry.rawText;
  try {
    const cleaned = await requestTranscriptCleanup(entry, entry.rawText, "final", {
      context: buildTranscriptContext(entry),
      materials: (sessionMaterials || materialsContext).substring(0, 2000),
    });
    if (entry.rawText !== sent) return;   // more words arrived meanwhile: a tidier old text must not replace them
    const text = isSaneCleanup(cleaned, entry.rawText) ? cleaned : entry.rawText;
    entry.rawText = text;
    entry.textEl.textContent = text;
    rememberTranscriptContext(entry.speaker, text);
  } catch (_) {
    entry.textEl.textContent = entry.rawText;
    rememberTranscriptContext(entry.speaker, entry.rawText);
  } finally {
    entry.textEl.classList.remove("cleaning");
  }
}

// ── Coaching tips ────────────────────────────────────────────────────────────
let coachingFadeTimer = null;
const MAX_COACHING_TIPS = 6;
const COACHING_EMPTY_HTML = '<div class="coaching-empty">Tips will appear as you teach…</div>';

function markTipPast(el) {
  el.classList.remove("active");
  el.classList.add("past");
}

function addCoachingTip(tipText) {
  coachingBody.querySelector(".coaching-empty")?.remove();

  if (coachingFadeTimer) { clearTimeout(coachingFadeTimer); coachingFadeTimer = null; }
  coachingBody.querySelectorAll(".coaching-tip.active").forEach(markTipPast);

  const div = document.createElement("div");
  div.className = "coaching-tip active";
  div.dir = "auto";
  div.innerHTML = escapeHtml(tipText).replace(BOLD, "$1<strong>$2</strong>");
  coachingBody.appendChild(div);
  coachingBody.scrollTop = coachingBody.scrollHeight;

  coachingFadeTimer = setTimeout(() => {
    markTipPast(div);
    coachingFadeTimer = null;
  }, 15_000);

  const tips = coachingBody.querySelectorAll(".coaching-tip");
  for (let i = 0; i < tips.length - MAX_COACHING_TIPS; i++) tips[i].remove();
}

// ── Whiteboard ───────────────────────────────────────────────────────────────
function initWhiteboard() {
  if (whiteboardInited) return;
  whiteboardInited = true;
  const ctx = whiteboardCanvas.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, whiteboardCanvas.width, whiteboardCanvas.height);
  applyWbTransform();
  setupWhiteboardEvents();
}

function setupWhiteboardEvents() {
  if (wbEventsBound) return;
  wbEventsBound = true;
  const canvas = whiteboardCanvas;
  const container = canvas.parentElement;
  if (!canvas || !container) return;

  function getClientPoint(e) {
    const touch = e.touches?.[0] || e.changedTouches?.[0];
    return {
      x: touch ? touch.clientX : e.clientX,
      y: touch ? touch.clientY : e.clientY,
    };
  }

  function getPosFromClient(clientX, clientY) {
    const rect = container.getBoundingClientRect();
    const baseScaleX = canvas.width / rect.width;
    const baseScaleY = canvas.height / rect.height;
    const localX = (clientX - rect.left - wbPanX) / wbZoom;
    const localY = (clientY - rect.top - wbPanY) / wbZoom;
    return { x: localX * baseScaleX, y: localY * baseScaleY };
  }

  function getPos(e) {
    const point = getClientPoint(e);
    return getPosFromClient(point.x, point.y);
  }

  function startPan(clientX, clientY) {
    if (!whiteboardEnabled) return;
    if (!wbIsPanning) {
      wbIsPanning = true;
      wbPanClientStartX = clientX;
      wbPanClientStartY = clientY;
      wbPanOriginX = wbPanX;
      wbPanOriginY = wbPanY;
      canvas.style.cursor = "grabbing";
    }
  }

  function onStart(e) {
    if (!whiteboardEnabled) return;
    const point = getClientPoint(e);
    const isRightMouse = e.type === "mousedown" && e.button === 2;
    const isPanTool = currentTool === "pan" && (e.type === "touchstart" || e.button === 0);

    if (isRightMouse || isPanTool) {
      e.preventDefault();
      startPan(point.x, point.y);
      return;
    }

    if (e.type === "mousedown" && e.button !== 0) return;

    if (currentTool === "text") {
      e.preventDefault();
      const pos = getPos(e);
      const text = prompt("Enter text:");
      if (text) {
        const ctx = canvas.getContext("2d");
        ctx.font = "bold 24px Inter, system-ui, sans-serif";
        ctx.fillStyle = currentColor;
        ctx.fillText(text, pos.x, pos.y);
        canvasDirty = true;
      }
      return;
    }

    e.preventDefault();
    wbDrawing = true;
    const pos = getPos(e);
    wbLastX = pos.x; wbLastY = pos.y;
  }

  function onMove(e) {
    if (!whiteboardEnabled) return;
    if (wbIsPanning) {
      e.preventDefault();
      const point = getClientPoint(e);
      wbPanX = wbPanOriginX + (point.x - wbPanClientStartX);
      wbPanY = wbPanOriginY + (point.y - wbPanClientStartY);
      applyWbTransform();
      return;
    }
    if (!wbDrawing) return;
    e.preventDefault();
    const pos = getPos(e);
    const ctx = canvas.getContext("2d");
    ctx.lineWidth = currentTool === "eraser" ? wbEraserSize : wbPenSize;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = currentTool === "eraser" ? "#ffffff" : currentColor;
    ctx.beginPath();
    ctx.moveTo(wbLastX, wbLastY);
    ctx.lineTo(pos.x, pos.y);
    ctx.stroke();
    wbLastX = pos.x; wbLastY = pos.y;
    canvasDirty = true;
  }

  function onEnd() {
    wbDrawing = false;
    if (wbIsPanning) {
      wbIsPanning = false;
      canvas.style.cursor = currentTool === "pan" ? "grab" : "crosshair";
    }
  }

  canvas.addEventListener("mousedown", onStart);
  canvas.addEventListener("mousemove", onMove);
  canvas.addEventListener("mouseup", onEnd);
  canvas.addEventListener("mouseleave", onEnd);
  canvas.addEventListener("contextmenu", (e) => {
    if (whiteboardEnabled) e.preventDefault();
  });
  document.addEventListener("mouseup", onEnd);
  canvas.addEventListener("touchstart", onStart, { passive: false });
  canvas.addEventListener("touchmove", onMove, { passive: false });
  canvas.addEventListener("touchend", onEnd);

  // Zoom with wheel, anchored at pointer position.
  container.addEventListener("wheel", (e) => {
    if (!whiteboardEnabled) return;
    e.preventDefault();
    const rect = container.getBoundingClientRect();
    const localX = e.clientX - rect.left;
    const localY = e.clientY - rect.top;
    const logicalX = (localX - wbPanX) / wbZoom;
    const logicalY = (localY - wbPanY) / wbZoom;
    const scaleDelta = e.deltaY > 0 ? 0.92 : 1.08;
    wbZoom = Math.max(0.25, Math.min(5, wbZoom * scaleDelta));
    wbPanX = localX - logicalX * wbZoom;
    wbPanY = localY - logicalY * wbZoom;
    applyWbTransform();
  }, { passive: false });
}

function applyWbTransform() {
  if (!whiteboardCanvas) return;
  whiteboardCanvas.style.transformOrigin = "0 0";
  whiteboardCanvas.style.transform = `translate(${wbPanX}px, ${wbPanY}px) scale(${wbZoom})`;
}

function resetWhiteboardView() {
  wbZoom = 1;
  wbPanX = 0;
  wbPanY = 0;
  applyWbTransform();
}

function clearWhiteboard() {
  const ctx = whiteboardCanvas.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, whiteboardCanvas.width, whiteboardCanvas.height);
  canvasDirty = true;
}

// ── Whiteboard toolbar ───────────────────────────────────────────────────────
const wbToolBtns   = document.querySelectorAll(".wb-btn");
const wbSwatches   = document.querySelectorAll(".wb-color");
const wbCustomWrap = document.querySelector(".wb-color-custom");

function updateWbSizeSliders() {
  const isPen = currentTool === "pen";
  const isEraser = currentTool === "eraser";
  document.getElementById("wbPenSizeWrap")?.classList.toggle("visible", isPen);
  document.getElementById("wbEraserSizeWrap")?.classList.toggle("visible", isEraser);
  const sep = document.getElementById("wbSizeSep");
  if (sep) sep.style.display = (isPen || isEraser) ? "" : "none";
  if (whiteboardCanvas) whiteboardCanvas.style.cursor = currentTool === "pan" ? "grab" : "crosshair";
}

function selectWbTool(tool) {
  currentTool = tool;
  wbToolBtns.forEach(b => b.classList.toggle("active", b.dataset.tool === tool));
  updateWbSizeSliders();
}

// Picking a colour while erasing or panning means the user wants to draw.
function selectWbColor(color, swatch, customBorder) {
  currentColor = color;
  wbSwatches.forEach(s => { s.classList.toggle("active", s === swatch); s.setAttribute("aria-pressed", s === swatch); });
  if (wbCustomWrap) wbCustomWrap.style.borderColor = customBorder;
  if (currentTool === "eraser" || currentTool === "pan") selectWbTool("pen");
}

wbToolBtns.forEach(btn => {
  btn.addEventListener("click", () => {
    const tool = btn.dataset.tool;
    if (!tool) return;
    if (tool === "clear") clearWhiteboard();
    else selectWbTool(tool);
  });
});

wbSwatches.forEach(swatch => {
  keyboardButton(swatch);
  swatch.setAttribute("aria-pressed", swatch.classList.contains("active"));
  swatch.addEventListener("click", () => selectWbColor(swatch.dataset.color, swatch, "transparent"));
});

document.getElementById("wbColorPicker")?.addEventListener("input", (e) => selectWbColor(e.target.value, null, "#111827"));

function bindWbSizeSlider(sliderId, labelId, apply) {
  const slider = document.getElementById(sliderId);
  const label = document.getElementById(labelId);
  slider?.addEventListener("input", () => {
    const size = Number(slider.value);
    apply(size);
    if (label) label.textContent = size;
  });
}
bindWbSizeSlider("wbPenSize", "wbPenSizeLabel", (size) => { wbPenSize = size; });
bindWbSizeSlider("wbEraserSize", "wbEraserSizeLabel", (size) => { wbEraserSize = size; });

function isWbFullscreenActive() {
  return !!(document.fullscreenElement === sessionScreen || wbCssFullscreen);
}

let panelsBeforeFull = null;
function syncWbFullscreenUi() {
  const active = isWbFullscreenActive();
  mediaContainer.classList.toggle("wb-fullscreen", active);
  sessionScreen.classList.toggle("wb-overlay-active", active);
  if (active) {
    panelsBeforeFull ||= [transcriptCollapsed, coachingCollapsed];
    transcriptCollapsed = false;
    coachingCollapsed = false;
  } else if (panelsBeforeFull) {   // or an upright tablet's board is left a strip between them again
    [transcriptCollapsed, coachingCollapsed] = panelsBeforeFull;
    panelsBeforeFull = null;
  }
  applyPanelWidths();
  if (wbFullscreenBtn) wbFullscreenBtn.textContent = active ? "\u2716" : "\u26F6";
  updateMediaLayout();
}

async function setWbFullscreen(enabled) {
  if (!mediaContainer) return;
  if (enabled) {
    wbCssFullscreen = false;
    if (!document.fullscreenElement && sessionScreen?.requestFullscreen) {
      try {
        // Fullscreen the whole session so transcript/tips overlays stay visible.
        await sessionScreen.requestFullscreen();
      } catch (_) {
        wbCssFullscreen = true;
      }
    } else if (!document.fullscreenElement) {
      wbCssFullscreen = true;
    }
  } else {
    wbCssFullscreen = false;
    if (document.fullscreenElement && document.exitFullscreen) {
      try { await document.exitFullscreen(); } catch (_) {}
    }
  }
  syncWbFullscreenUi();
}

wbFullscreenBtn?.addEventListener("click", () => setWbFullscreen(!isWbFullscreenActive()));
wbResetViewBtn?.addEventListener("click", resetWhiteboardView);
document.addEventListener("fullscreenchange", syncWbFullscreenUi);
window.addEventListener("resize", () => applyCameraPosition());

// ── Camera management ────────────────────────────────────────────────────────
async function startCamera(withAudio = false) {
  const stream = await openMedia(navigator.mediaDevices.getUserMedia({
    video: { width: 640, height: 360, frameRate: 30 },
    audio: withAudio,
  }));
  stopCamera(); // switched off and on while the browser was asking: keep one
  cameraStream = stream;
  stream.getVideoTracks()[0]?.addEventListener("ended", () => { // unplugged, or permission taken back
    if (cameraStream !== stream) return;
    cameraEnabled = false;
    stopCamera();
    updateMediaLayout();
    sendMediaState({ camera: false });
    setStatus("Camera disconnected.", "error");
  });
  cameraFeed.srcObject = cameraStream;
  cameraPipFeed.srcObject = cameraStream;
  await cameraFeed.play().catch(() => {});
  await cameraPipFeed.play().catch(() => {});
  return stream;
}

function stopCamera() {
  // Video only: the mic may be using this stream's sound. disconnect() stops both.
  if (cameraStream) { cameraStream.getVideoTracks().forEach(t => t.stop()); cameraStream = null; }
  cameraFeed.srcObject = null;
  cameraPipFeed.srcObject = null;
}

// ── Screen share management ─────────────────────────────────────────────────
async function startScreenShare() {
  const stream = await openMedia(navigator.mediaDevices.getDisplayMedia({
    video: { cursor: "always" },
  }));
  stopScreenShare(); // switched off and on while the browser was asking: keep one, as the camera does
  screenStream = stream;
  screenFeed.srcObject = screenStream;
  await screenFeed.play().catch(() => {});

  // The browser's own "Stop sharing" button ends the track.
  screenStream.getVideoTracks()[0].onended = () => { turnOffScreenShare(); sendMediaState({ screen: false }); };
}

function stopScreenShare() {
  if (screenStream) { screenStream.getTracks().forEach(t => t.stop()); screenStream = null; }
  screenFeed.srcObject = null;
}

function turnOffScreenShare() {
  screenEnabled = false;
  stopScreenShare();
  updateMediaLayout();
}

function getCameraBounds() {
  if (isWbFullscreenActive()) {
    const margin = 12;
    return {
      minX: margin,
      minY: 72,
      maxX: window.innerWidth - cameraContainer.offsetWidth - margin,
      maxY: window.innerHeight - cameraContainer.offsetHeight - 84,
    };
  }
  const hostRect = sessionCenter.getBoundingClientRect();
  const margin = 10;
  return {
    minX: margin,
    minY: margin,
    maxX: Math.max(margin, hostRect.width - cameraContainer.offsetWidth - margin),
    maxY: Math.max(margin, hostRect.height - cameraContainer.offsetHeight - margin),
  };
}

function applyCameraPosition() {
  if (!cameraContainer.classList.contains("floating")) return;
  const b = getCameraBounds();
  cameraFloatLeft = Math.min(b.maxX, Math.max(b.minX, cameraFloatLeft));
  cameraFloatTop = Math.min(b.maxY, Math.max(b.minY, cameraFloatTop));
  cameraContainer.style.left = `${cameraFloatLeft}px`;
  cameraContainer.style.top = `${cameraFloatTop}px`;
}

function enableCameraFloating() {
  if (!cameraContainer.classList.contains("floating")) {
    cameraContainer.classList.add("floating");
    sessionCenter.classList.add("camera-floating-host");
    // Bottom right at first (applyCameraPosition clamps it): the board's tools are top left.
    if (!cameraFloatLeft && !cameraFloatTop) cameraFloatLeft = cameraFloatTop = Number.MAX_SAFE_INTEGER;
  }
  cameraContainer.classList.toggle("fullscreen-floating", isWbFullscreenActive());
  applyCameraPosition();
}

function disableCameraFloating() {
  cameraContainer.classList.remove("floating", "fullscreen-floating");
  sessionCenter.classList.remove("camera-floating-host");
  cameraContainer.style.left = "";
  cameraContainer.style.top = "";
  cameraDragging = false;
}

function setupCameraDrag() {
  if (!cameraContainer || !cameraDragHandle) return;

  const dragStart = (clientX, clientY) => {
    if (!cameraContainer.classList.contains("floating")) return;
    cameraDragging = true;
    cameraDragStartX = clientX;
    cameraDragStartY = clientY;
    cameraStartLeft = cameraFloatLeft;
    cameraStartTop = cameraFloatTop;
  };
  const dragMove = (clientX, clientY) => {
    if (!cameraDragging) return;
    cameraFloatLeft = cameraStartLeft + (clientX - cameraDragStartX);
    cameraFloatTop = cameraStartTop + (clientY - cameraDragStartY);
    applyCameraPosition();
  };
  const dragEnd = () => { cameraDragging = false; };

  cameraDragHandle.addEventListener("mousedown", (e) => {
    e.preventDefault();
    dragStart(e.clientX, e.clientY);
  });
  cameraDragHandle.addEventListener("touchstart", (e) => {
    const touch = e.touches?.[0];
    if (!touch) return;
    e.preventDefault();
    dragStart(touch.clientX, touch.clientY);
  }, { passive: false });

  document.addEventListener("mousemove", (e) => dragMove(e.clientX, e.clientY));
  document.addEventListener("mouseup", dragEnd);
  document.addEventListener("touchmove", (e) => {
    const touch = e.touches?.[0];
    if (!touch) return;
    if (!cameraDragging) return;
    e.preventDefault();
    dragMove(touch.clientX, touch.clientY);
  }, { passive: false });
  document.addEventListener("touchend", dragEnd);
}

// ── Uploaded-document viewer ─────────────────────────────────────────────────
// Blob URLs of the Files shared this session: { name, mimeType, url }. Revoked on disconnect.
const sessionDocs = [];
const docViewer       = document.getElementById("docViewer");
const docViewerBar    = document.getElementById("docViewerBar");
const docViewerName   = document.getElementById("docViewerName");
const docViewerBody   = document.getElementById("docViewerBody");
const docViewerClose  = document.getElementById("docViewerClose");
const viewMaterialBtn = document.getElementById("viewMaterialBtn");

// Fixed-position drag; keeps at least `minVisible` px of the panel inside the viewport on every edge.
function makeDraggable(panel, handle, minVisible = 80) {
  let dragging = false, startX = 0, startY = 0, startLeft = 0, startTop = 0;
  const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), Math.max(lo, hi));
  const dragStart = (clientX, clientY) => {
    const r = panel.getBoundingClientRect();
    panel.style.left = r.left + "px";
    panel.style.top = r.top + "px";
    panel.style.right = "auto";
    panel.style.bottom = "auto";
    dragging = true;
    startX = clientX; startY = clientY;
    startLeft = r.left; startTop = r.top;
  };
  const dragMove = (clientX, clientY) => {
    if (!dragging) return;
    const left = clamp(startLeft + (clientX - startX), minVisible - panel.offsetWidth, window.innerWidth - minVisible);
    const top  = clamp(startTop + (clientY - startY), 0, window.innerHeight - minVisible);
    panel.style.left = left + "px";
    panel.style.top = top + "px";
  };
  const dragEnd = () => { dragging = false; };

  handle.addEventListener("mousedown", (e) => {
    if (e.target.closest("button")) return;
    e.preventDefault();
    dragStart(e.clientX, e.clientY);
  });
  handle.addEventListener("touchstart", (e) => {
    if (e.target.closest("button")) return;
    const touch = e.touches?.[0];
    if (!touch) return;
    e.preventDefault();
    dragStart(touch.clientX, touch.clientY);
  }, { passive: false });
  document.addEventListener("mousemove", (e) => dragMove(e.clientX, e.clientY));
  document.addEventListener("mouseup", dragEnd);
  document.addEventListener("touchmove", (e) => {
    if (!dragging) return;
    const touch = e.touches?.[0];
    if (!touch) return;
    e.preventDefault();
    dragMove(touch.clientX, touch.clientY);
  }, { passive: false });
  document.addEventListener("touchend", dragEnd);
}

// Images get an <img>; PDF, text, Markdown and CSV are left to the browser in an <iframe>. Browsers
// can't show Word or PowerPoint, and an iframe would download the file instead.
function renderDocInto(container, doc) {
  container.innerHTML = "";
  let el;
  if (doc.mimeType.startsWith("image/")) {
    el = document.createElement("img");
    el.alt = doc.name;
  } else if (doc.mimeType.includes("officedocument")) {
    container.textContent = "No preview for this file type."; // whether the student read it, the notice says
    return;
  } else {
    el = document.createElement("iframe");
    el.title = doc.name;
  }
  el.src = doc.url;
  container.appendChild(el);
}

function openDocViewer(doc) {
  if (!docViewer || !doc) return;
  docViewerName.textContent = doc.name;
  docViewerName.title = doc.name;
  renderDocInto(docViewerBody, doc);
  docViewer.hidden = false;
  if (!docViewer.style.left) {
    docViewer.style.left = Math.max(16, window.innerWidth - docViewer.offsetWidth - 24) + "px";
    docViewer.style.top = "72px";
  }
  keepDocViewerOnScreen();
}

// It stays where it was dragged, so a tablet turned upright could leave it, close button and all, off the screen.
function keepDocViewerOnScreen() {
  if (!docViewer || docViewer.hidden || !docViewer.style.left) return;
  const fit = (at, max) => Math.max(0, Math.min(parseFloat(at), max)) + "px";
  docViewer.style.left = fit(docViewer.style.left, window.innerWidth - docViewer.offsetWidth - 16);
  docViewer.style.top = fit(docViewer.style.top, window.innerHeight - docViewer.offsetHeight);
}
window.addEventListener("resize", keepDocViewerOnScreen);

function closeDocViewer() {
  if (!docViewer) return;
  if (docViewer.contains(document.activeElement)) viewMaterialBtn?.focus();   // or the keyboard is left nowhere
  docViewer.hidden = true;
  docViewerBody.innerHTML = "";
}

function clearSessionDocs() {
  for (const doc of sessionDocs) { try { URL.revokeObjectURL(doc.url); } catch (_) {} }
  sessionDocs.length = 0;
  closeDocViewer();
  if (docViewer) { docViewer.style.left = ""; docViewer.style.top = ""; }
  if (viewMaterialBtn) viewMaterialBtn.hidden = true;
}

function setupDocViewer() {
  if (!docViewer) return;
  makeDraggable(docViewer, docViewerBar);
  docViewerClose?.addEventListener("click", closeDocViewer);
  // An open confirm question takes Escape first (it stops the event before it gets here).
  document.addEventListener("keydown", e => { if (e.key === "Escape" && !e.isComposing && e.keyCode !== 229 && !docViewer.hidden) closeDocViewer(); });
  viewMaterialBtn?.addEventListener("click", () => {
    if (!sessionDocs.length) return;
    if (!docViewer.hidden) closeDocViewer();
    else openDocViewer(sessionDocs[sessionDocs.length - 1]);
  });
}

// ── Media layout ─────────────────────────────────────────────────────────────
const sessionCenter = document.querySelector(".session-center");

function updateMediaLayout() {
  const mediaCount = [cameraEnabled, whiteboardEnabled, screenEnabled].filter(Boolean).length;

  // Media boxes stay hidden until the session is ready, so no empty frames show while loading.
  mediaContainer.classList.toggle("hidden", !sessionReady || !whiteboardEnabled);
  whiteboardCanvas.style.display = whiteboardEnabled ? "block" : "none";
  cameraFeed.style.display = "none"; // only used as a frame source
  wbToolbar.classList.toggle("visible", whiteboardEnabled);
  orbPill.classList.toggle("visible", whiteboardEnabled);
  screenContainer.classList.toggle("visible", sessionReady && screenEnabled);
  cameraContainer.classList.toggle("visible", sessionReady && cameraEnabled);
  const shouldFloatCamera = sessionReady && cameraEnabled && (whiteboardEnabled || screenEnabled || isWbFullscreenActive());
  if (shouldFloatCamera) enableCameraFloating();
  else disableCameraFloating();

  sessionCenter.classList.toggle("dual-media", mediaCount === 2);
  sessionCenter.classList.toggle("triple-media", mediaCount === 3);
  orbArea.classList.toggle("hidden", mediaCount > 0);

  camToggleBtn.classList.toggle("active", cameraEnabled);
  wbToggleBtn.classList.toggle("active", whiteboardEnabled);
  screenToggleBtn.classList.toggle("active", screenEnabled);
}

// ── Panel resizers and toggles ──────────────────────────────────────────────
function applyPanelWidth(panel, resizer, toggleBtn, collapsed, width, collapsedLabel, openLabel) {
  panel.style.width = collapsed ? "0" : `${width}px`;
  panel.style.minWidth = collapsed ? "0" : `${MIN_PANEL_WIDTH}px`;
  panel.classList.toggle("collapsed", collapsed);
  panel.inert = collapsed;   // or Tab still walks through what cannot be seen
  if (resizer) resizer.classList.toggle("hidden", collapsed);
  if (toggleBtn) toggleBtn.textContent = collapsed ? collapsedLabel : openLabel;
}

function applyPanelWidths() {
  applyPanelWidth(transcriptPanel, resizerLeft, toggleTranscriptBtn, transcriptCollapsed, transcriptPanelWidth, "[>]", "[<]");
  applyPanelWidth(coachingPanel, resizerRight, toggleCoachingBtn, coachingCollapsed, coachingPanelWidth, "[<]", "[>]");
}

function setupPanelResizers() {
  if (!resizerLeft || !resizerRight) return;

  resizerLeft.addEventListener("mousedown", (e) => { e.preventDefault(); resizingLeft = true; });
  resizerRight.addEventListener("mousedown", (e) => { e.preventDefault(); resizingRight = true; });

  document.addEventListener("mousemove", (e) => {
    if (!resizingLeft && !resizingRight) return;
    const clampWidth = (w) => Math.min(MAX_PANEL_WIDTH, Math.max(MIN_PANEL_WIDTH, w));
    if (resizingLeft) {
      transcriptPanelWidth = clampWidth(e.clientX);
      transcriptPanel.style.width = `${transcriptPanelWidth}px`;
      transcriptPanel.style.minWidth = `${MIN_PANEL_WIDTH}px`;
    }
    if (resizingRight) {
      coachingPanelWidth = clampWidth(document.documentElement.clientWidth - e.clientX);
      coachingPanel.style.width = `${coachingPanelWidth}px`;
      coachingPanel.style.minWidth = `${MIN_PANEL_WIDTH}px`;
    }
  });

  document.addEventListener("mouseup", () => { resizingLeft = false; resizingRight = false; });
}

if (toggleTranscriptBtn) {
  toggleTranscriptBtn.addEventListener("click", () => {
    transcriptCollapsed = !transcriptCollapsed;
    if (!transcriptCollapsed && transcriptPanelWidth === 0) transcriptPanelWidth = TRANSCRIPT_DEFAULT_WIDTH;
    applyPanelWidths();
  });
}
if (toggleCoachingBtn) {
  toggleCoachingBtn.addEventListener("click", () => {
    coachingCollapsed = !coachingCollapsed;
    if (!coachingCollapsed && coachingPanelWidth === 0) coachingPanelWidth = COACHING_DEFAULT_WIDTH;
    applyPanelWidths();
  });
}

// ── In-session file drop and upload ─────────────────────────────────────────
let toastShown = 0, problemUntil = 0;
function showSessionToast(message, style, withProgress = false) {
  if (!sessionToast) return;
  // A problem stays until it can be read: "Analyzing…" or "Switched to…" would replace it at once, and a second problem joins it.
  const problemShowing = Date.now() < problemUntil;
  if (style !== "error") { if (problemShowing) return; }
  else {
    const shown = sessionToast.textContent;
    if (problemShowing) message = shown.includes(message) ? shown : `${shown} ${message}`;
    problemUntil = Date.now() + 8000;
  }
  toastShown++;
  sessionToast.textContent = message;
  if (withProgress) {
    const bar = document.createElement("span");
    bar.className = "pk-progress";
    bar.setAttribute("aria-hidden", "true");
    sessionToast.appendChild(bar);
  }
  sessionToast.className = "session-toast visible" + (style ? " toast-" + style : "");
}
function hideSessionToast() {
  problemUntil = 0;
  sessionToast?.classList.remove("visible");
}
/** Hides the toast on screen now, and never a newer one that took its place. */
function hideSessionToastIn(ms) {
  if (Date.now() + ms < problemUntil) return;   // the toast this was for was not shown
  const mine = toastShown;
  setTimeout(() => { if (mine === toastShown) hideSessionToast(); }, ms);
}

function showProblem(message) {
  showSessionToast(message, "error");
  hideSessionToastIn(8000);
}

// In-session material analyses still awaiting the server's material_processed ack.
let materialAnalysesInFlight = 0;
// Pre-session files whose material_progress 'done' frame has arrived.
let setupFilesDone = 0;
function resetMaterialAnalyses(lessonGoesOn = false) {
  if (materialAnalysesInFlight === 0) return;
  materialAnalysesInFlight = 0;
  if (Date.now() >= problemUntil) hideSessionToast();   // a refusal still being read stays, and joins the notice below
  if (!lessonGoesOn) return;
  // The connection that was reading these files is gone, so the student never got them.
  const lost = sessionDocs.filter(d => d.reading);
  for (const d of lost) { URL.revokeObjectURL(d.url); sessionDocs.splice(sessionDocs.indexOf(d), 1); }
  if (viewMaterialBtn) viewMaterialBtn.hidden = !sessionDocs.length;
  showProblem(`The connection dropped before your student read ${lost.map(d => `"${d.name}"`).join(", ")}. Share it again.`);
}

// In-session uploads only infer document types from the extension; other untyped files are refused.
const SESSION_EXT_MIME = new Set(["md", "txt", "csv", "pdf", "pptx", "docx"]);

// A browser downloads a CSV instead of showing it in the viewer; as plain text it shows.
const viewable = (file, type) => type === "text/csv" ? new Blob([file], { type: "text/plain;charset=utf-8" }) : file;

async function sendSessionMaterialFile(file) {
  const ext = fileExt(file.name);
  const mimeType = (SESSION_EXT_MIME.has(ext) && EXT_MIME_TYPES[ext]) || file.type || "application/octet-stream";
  // The server counts files across the lesson and answers for the count and total limits.
  const problem = fileProblem(file, mimeType);
  const lesson = mediaGeneration;
  const base64 = problem ? "" : await readFileBase64(file);
  if (lesson !== mediaGeneration || awaitingReflection) return; // the lesson it was for is over
  if (!base64) {
    showProblem(problem || `Couldn't read "${file.name}".`);
    return;
  }

  // Not queued: the queue is for speech, and the server is not ready for a file until the lesson is back.
  // Not sessionReady: the first connection is still preparing, and the server answers no file sent then.
  if (handoverInProgress || !sessionReady || !wsOpen()) {
    showProblem(`"${file.name}" was not shared. Try again once you're reconnected.`);
  } else {
    try {
      // Answers name the file, so no two may share a name: an iPad calls every photo "image.jpg".
      let name = file.name;
      for (let i = 2; sessionDocs.some(d => d.name === name); i++) name = `(${i}) ${file.name}`;
      sendFile(ws, { name, mimeType, base64 });
      sessionDocs.push({ name, mimeType, url: URL.createObjectURL(viewable(file, mimeType)), reading: true });
      if (viewMaterialBtn) viewMaterialBtn.hidden = false;
      materialAnalysesInFlight++;
      showSessionToast(`Analyzing "${name}"…`, "processing", true);
      updateActivity();
    } catch (_) {}
  }
}

function setupSessionFileDrop() {
  if (!sessionScreen) return;
  sessionScreen.addEventListener("dragover", (e) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    e.stopPropagation();
    sessionScreen.classList.add("drag-over-session");
  });
  sessionScreen.addEventListener("dragleave", (e) => {
    if (!sessionScreen.contains(e.relatedTarget)) {
      sessionScreen.classList.remove("drag-over-session");
    }
  });
  sessionScreen.addEventListener("drop", (e) => {
    // Words dragged into the message box are the browser's to insert.
    if (!e.dataTransfer.types.includes("Files") && e.target.closest("input, textarea")) return;
    e.preventDefault();
    e.stopPropagation();
    sessionScreen.classList.remove("drag-over-session");
    for (const file of e.dataTransfer.files || []) sendSessionMaterialFile(file);
  });
  if (uploadMaterialBtn && sessionFileInput) {
    uploadMaterialBtn.addEventListener("click", () => sessionFileInput.click());
    sessionFileInput.addEventListener("change", () => {
      if (sessionFileInput.files?.length) {
        for (const file of sessionFileInput.files) sendSessionMaterialFile(file);
        sessionFileInput.value = "";
      }
    });
  }
}
setupSessionFileDrop();
setupDocViewer();
setupPanelResizers();
setupCameraDrag();

// ── Frame sending: composite camera/screen + whiteboard so AI sees board ────
function startFrameSending() {
  if (frameInterval) clearInterval(frameInterval);
  frameInterval = setInterval(() => {
    if (awaitingReflection) return;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    if (!cameraEnabled && !whiteboardEnabled && !screenEnabled) return;

    // Only send frames when the teacher is speaking or recently spoke.
    // This is the PRIMARY fix for hallucination: the model interprets
    // incoming video frames as "the user is active" and generates
    // unprompted responses. By gating frames to the speech window,
    // we prevent the model from talking when the teacher is silent.
    const now = Date.now();
    const inSpeechWindow = vadInSpeech || (now - lastSpeechFrameTime < FRAME_SPEECH_WINDOW_MS);
    if (!inSpeechWindow) {
      // When camera is enabled, send a low-rate "silent" frame so Gemini
      // maintains visual awareness (e.g. teacher holding up fingers).
      // One frame every 8s is too infrequent to trigger hallucination.
      if (cameraEnabled && (now - lastSilentFrameTime >= SILENT_FRAME_INTERVAL_MS)) {
        lastSilentFrameTime = now;
        // fall through to capture & send
      } else {
        return;
      }
    }

    const W = 1280, H = 720;
    const ctx = compositeCanvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, W, H);

    const hasScreen = screenEnabled && screenFeed && screenFeed.srcObject;
    const hasWhiteboard = whiteboardEnabled && whiteboardCanvas.width;
    const hasCamera = cameraEnabled && cameraPipFeed && cameraPipFeed.srcObject;

    // Collect active sources into a list for smart tiling
    const sources = [];
    if (hasCamera)     sources.push({ type: "camera",     el: cameraPipFeed });
    if (hasScreen)     sources.push({ type: "screen",     el: screenFeed });
    if (hasWhiteboard) sources.push({ type: "whiteboard", el: whiteboardCanvas });

    if (sources.length === 1) {
      // Single source — full frame
      try { ctx.drawImage(sources[0].el, 0, 0, W, H); } catch (_) {}
    } else if (sources.length === 2) {
      // Two sources — side by side, each 640x720
      try { ctx.drawImage(sources[0].el, 0, 0, W / 2, H); } catch (_) {}
      try { ctx.drawImage(sources[1].el, W / 2, 0, W / 2, H); } catch (_) {}
    } else if (sources.length === 3) {
      // Three sources — camera top full width, other two bottom half each
      const camIdx = sources.findIndex(s => s.type === "camera");
      const cam = camIdx >= 0 ? sources.splice(camIdx, 1)[0] : sources.shift();
      try { ctx.drawImage(cam.el, 0, 0, W, H / 2); } catch (_) {}
      try { ctx.drawImage(sources[0].el, 0, H / 2, W / 2, H / 2); } catch (_) {}
      try { ctx.drawImage(sources[1].el, W / 2, H / 2, W / 2, H / 2); } catch (_) {}
    }

    const base64 = compositeCanvas.toDataURL("image/jpeg", 0.5).split(",")[1];
    try { ws.send(JSON.stringify({ type: "video_frame", base64 })); } catch (_) {}
    canvasDirty = false;
  }, 2000);
}

// ── Mic capture ──────────────────────────────────────────────────────────────
function resumeMicContextOnGesture() {
  if (micContext && micContext.state === "suspended") {
    micContext.resume().catch(() => {});
  }
}
// One-time listener: resume mic AudioContext when browser has suspended it (e.g. autoplay policy)
let micResumeListenerAttached = false;
function attachMicResumeOnGesture() {
  if (micResumeListenerAttached) return;
  micResumeListenerAttached = true;
  const resume = () => {
    resumeMicContextOnGesture();
    document.removeEventListener("click", resume);
    document.removeEventListener("keydown", resume);
    document.removeEventListener("touchstart", resume);
  };
  document.addEventListener("click", resume, { once: true });
  document.addEventListener("keydown", resume, { once: true });
  document.addEventListener("touchstart", resume, { once: true });
}

/** The teacher started talking: tell the server, and stop the student if it was speaking. */
function beginTeacherTurn() {
  vadInSpeech = true;
  hideTimeoutModal(); // talking answers "Are you still there?"
  lastSpeechFrameTime = Date.now();
  setMicActive(true);
  if (currentOrbState !== "speaking") setOrbState("listening");
  wsSend(JSON.stringify({ type: "speech_start" }));
  // Instantly kill student audio — mirrors Gemini Live Studio behavior.
  // Skip interruption during VAD warm-up: mic startup noise/pop can
  // falsely trigger this and kill the initial greeting audio.
  if (Date.now() - micStartedAt > 2000) {
    // Only suppress future audio if student audio was actively being
    // received (i.e., this is a real interruption). Without this guard,
    // suppressAudio stays true for ~2.3s (until speech_end fires) and
    // eats the beginning of the student's next response — causing the
    // intermittent "transcript shows but no audio" bug.
    const wasReceivingStudentAudio = audioChunksReceived > 0;
    interruptPlayback();
    if (wasReceivingStudentAudio) {
      suppressAudio = true;
    }
  } else {
    resumeStudent();
    duckStudent(false);
  }
}

/** The teacher stopped talking (2.3 s of silence): close the turn. */
function endTeacherTurn() {
  vadInSpeech = false;
  vadSilenceCount = 0;
  lastSpeechFrameTime = Date.now();
  setMicActive(!micMuted);
  if (currentOrbState !== "speaking") setOrbState("thinking");
  suppressAudio = false; // teacher stopped — allow next student response
  wsSend(JSON.stringify({ type: "speech_end", media: { camera: cameraEnabled, whiteboard: whiteboardEnabled, screen: screenEnabled } }));

  const entryToClean = currentTeacherEntry;
  // With no line yet, the words still to come are not the end of an earlier one, maybe an earlier lesson's.
  if (entryToClean) lastTeacherFinalizedAt = Date.now();
  currentTeacherEntry = null;
  if (entryToClean && entryToClean.rawText.trim()) {
    cleanupEntry(entryToClean, false).catch(() => {});
  }
}

/** Legacy loudness detector (`?vad=energy`, and the fallback until Silero loads). */
function processEnergyBuffer(input) {
  let sum = 0;
  for (let i = 0; i < input.length; i++) sum += input[i] * input[i];
  const rms = Math.sqrt(sum / input.length);
  if (noiseBuffers.push(rms) > NOISE_WINDOW_BUFFERS) noiseBuffers.shift();
  // Only a full window: at the start it may hold nothing but the teacher's first words.
  const floor = noiseBuffers.length === NOISE_WINDOW_BUFFERS ? Math.min(...noiseBuffers) : 0;

  // Dynamic threshold: when student audio is playing through speakers,
  // the mic picks up echo. Use a higher threshold so only real teacher
  // speech (not echo) triggers VAD. This prevents false interruptions
  // AND hallucinated teacher turns from echo being sent to Gemini.
  const studentIsPlaying = activeSources.length > 0 || (Date.now() - lastAudioChunkAt < 500);
  // While Silero is still loading, loudness alone may open a turn but never cut the student
  // off: that is exactly how claps and desk slams used to interrupt it.
  if (studentIsPlaying && !vadInSpeech && VAD_ENGINE === "silero" && sileroLoading && !sileroSession && Date.now() - micStartedAt < 10000) { // a load that hangs or dies is not waited for
    vadPendingCount = 0;
    vadPendingFrames = [];
    return;
  }
  const effectiveThreshold = Math.max(floor * NOISE_MARGIN, studentIsPlaying
    ? SPEECH_ENERGY_THRESHOLD * ECHO_GUARD_MULTIPLIER
    : SPEECH_ENERGY_THRESHOLD);

  if (rms > effectiveThreshold) {
    if (!vadInSpeech) {
      // Convert now: `input` is a live view the browser reuses after this callback.
      vadPendingFrames.push(float32ToPcm16(input));
      vadPendingCount++;
      if (vadPendingCount < SPEECH_BUFFERS_BEFORE_START) {
        vadSilenceCount = 0;
        return;                      // not speech yet — do not interrupt, do not send
      }
      vadPendingCount = 0;
      beginTeacherTurn();
      // Flush the held onset so the teacher's first syllable is not clipped.
      for (const frame of vadPendingFrames) wsSend(frame);
      vadPendingFrames = [];
      vadSilenceCount = 0;
      return;                        // already sent this buffer above
    }
    resetIdleTimer();
    lastSpeechFrameTime = Date.now();
    vadSilenceCount = 0;
  } else {
    // Below threshold: whatever spiked was a transient, not the start of a turn.
    vadPendingCount = 0;
    vadPendingFrames = [];
    if (vadInSpeech) {
      vadSilenceCount++;
      if (vadSilenceCount >= SILENCE_BUFFERS_BEFORE_END) endTeacherTurn();
    }
  }
  // Send mic audio only while teacher speech is active to avoid
  // silence/noise being interpreted as new teacher turns.
  if (vadInSpeech) {
    wsSend(float32ToPcm16(input));
  }
}

/** Load ONNX Runtime + Silero once. Until it resolves (or if it fails) the energy detector runs. */
function loadSilero() {
  if (VAD_ENGINE !== "silero") return Promise.resolve(null);
  if (sileroLoading) return sileroLoading;
  sileroLoading = (async () => {
    if (!window.ort) throw new Error("onnxruntime-web did not load");
    ort.env.wasm.wasmPaths = new URL("vendor/ort/", location.href).href; // must be absolute: it is a dynamic import()
    ort.env.wasm.numThreads = 1; // threads need cross-origin isolation, which Poken does not set
    const session = await ort.InferenceSession.create(SILERO_MODEL_URL, { executionProviders: ["wasm"] });
    sileroSr = new ort.Tensor("int64", BigInt64Array.from([16000n]), []);
    sileroSession = session;
    resetSpeechDetection();
    debugLog("info", "Silero VAD ready");
    return session;
  })().catch(err => {
    console.warn("Silero VAD unavailable, using the energy detector:", err);
    debugLog("warn", `Silero VAD unavailable, using the energy detector: ${err?.message || err}`);
    sileroLoading = null;
    return null;
  });
  return sileroLoading;
}

// Load the detector with the page, so it is ready long before the first lesson starts.
window.addEventListener("load", () => { loadSilero(); });

/** Forget any half-judged sound: new gate, fresh Silero state, student un-paused. */
function resetSpeechDetection() {
  vadGeneration++;
  vadChain = Promise.resolve();
  if (typeof SpeechGate === "function") {
    speechGate = new SpeechGate();
    inputAgc = new SpeechGate.InputAgc();
  }
  if (window.ort && sileroSession) sileroState = new ort.Tensor("float32", new Float32Array(2 * 128), [2, 1, 128]);
  resumeStudent();
  duckStudent(false);
}

async function sileroProbability(frame) {
  const out = await sileroSession.run({
    input: new ort.Tensor("float32", frame, [1, SILERO_FRAME]),
    state: sileroState,
    sr: sileroSr,
  });
  sileroState = out.stateN;
  return out.output.data[0];
}

/** One 2048-sample mic buffer = four Silero frames, each pushed through the gate in order. */
async function processSileroChunk(chunk, gen) {
  for (let off = 0; off + SILERO_FRAME <= chunk.length; off += SILERO_FRAME) {
    if (gen !== vadGeneration || !sileroSession || micMuted) return;
    const frame = chunk.slice(off, off + SILERO_FRAME);
    // Silero hears quiet, far-from-the-mic voices badly, so it gets a level-normalised copy; the
    // gate keeps judging loudness and pitch on the real signal.
    const gainDb = inputAgc.update(frame);
    frame.geminiGainDb = Math.min(gainDb, GEMINI_MAX_GAIN_DB);
    const prob = await sileroProbability(gainDb > 0 ? SpeechGate.InputAgc.apply(frame, gainDb) : frame);
    if (gen !== vadGeneration) return;
    const studentAudible = activeSources.length > 0 || (Date.now() - lastAudioChunkAt < 500);
    const { events, send } = speechGate.push(frame, prob, studentAudible);
    for (const ev of events) if (ev !== "end") onSpeechGateEvent(ev);
    for (const f of send) wsSend(float32ToPcm16(f.geminiGainDb > 0 ? SpeechGate.InputAgc.apply(f, f.geminiGainDb) : f));
    if (events.includes("end")) onSpeechGateEvent("end"); // after its last frame: the server takes audio to mean "still talking"
    if (speechGate.inTurn && prob >= speechGate.o.positive) {
      resetIdleTimer();
      lastSpeechFrameTime = Date.now();
    }
  }
}

function onSpeechGateEvent(ev) {
  const g = speechGate;
  switch (ev) {
    case "maybe":   // something speech-like; while the student talks, lower its volume
      if (g.barge) duckStudent(true);
      return;
    case "cancel":  // it was not speech
      duckStudent(false);
      return;
    case "pause":   // voiced and loud: freeze the student until we know it is a real interruption
      pauseStudent();
      debugLog("info", "Barge-in: student paused");
      return;
    case "false_alarm": // a cough, laugh or "mm": carry on as if nothing happened
      resumeStudent();
      duckStudent(false);
      debugLog("info", "Barge-in: false alarm, student resumed");
      return;
    case "commit":  // real speech: the teacher's turn starts (the gate then sends the held audio)
      beginTeacherTurn();
      return;
    case "end":
      endTeacherTurn();
      return;
  }
}

async function startMic(existingStream = null) {
  micStartedAt = Date.now();
  sileroActive = false;
  loadSilero(); // async; the energy detector covers the first moments until it is ready
  micStream = existingStream || await openMedia(navigator.mediaDevices.getUserMedia({ audio: MIC_AUDIO_CONSTRAINTS }));
  // Use only the audio tracks to avoid re-stopping video tracks on disconnect
  const audioOnlyStream = new MediaStream(micStream.getAudioTracks());
  micContext = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: SEND_SAMPLE_RATE });
  if (micContext.state === "suspended") attachMicResumeOnGesture();
  micContext.addEventListener("statechange", () => {
    if (micContext && micContext.state === "suspended") attachMicResumeOnGesture();
  });
  const source = micContext.createMediaStreamSource(audioOnlyStream);

  // Pre-gain so quieter / far-away speech is audible to the AI (e.g. when teacher is far from device)
  const preGain = micContext.createGain();
  preGain.gain.value = 1.8;
  source.connect(preGain);

  micProcessor = micContext.createScriptProcessor(BUFFER_SIZE, 1, 1);
  micProcessor.onaudioprocess = e => {
    if (awaitingReflection) return;
    if (micMuted) return;
    // Keep the mic hot during a handover — frames queue until the new socket is ready.
    if (!handoverInProgress && (!ws || ws.readyState !== WebSocket.OPEN)) return;
    const input = e.inputBuffer.getChannelData(0);
    // Hand over to Silero between turns only, never in the middle of an energy-detected turn.
    if (VAD_ENGINE === "silero" && sileroSession && speechGate && (sileroActive || !vadInSpeech)) {
      sileroActive = true;
      // Copy now: `input` is a live view the browser reuses after this callback.
      const chunk = new Float32Array(input);
      const gen = vadGeneration;
      vadChain = vadChain.then(() => processSileroChunk(chunk, gen)).catch(err => {
        console.error("Silero VAD:", err);
        debugLog("error", `Silero VAD failed, falling back to the energy detector: ${err?.message || err}`);
        sileroSession = null;
        sileroActive = false;
        resumeStudent();
        duckStudent(false);
      });
      return;
    }
    processEnergyBuffer(input);
  };

  preGain.connect(micProcessor);
  const gain = micContext.createGain();
  gain.gain.value = 0;
  micProcessor.connect(gain);
  gain.connect(micContext.destination);
  if (micContext.state === "suspended") await micContext.resume();

  // Reflect actual mic state: we have a stream and are not muted → show "mic on"
  setMicActive(!micMuted);
  if (statusText.said === MIC_ASKED) setStatus(turnStatus(), "connected");
  const audioTracks = (micStream || existingStream)?.getAudioTracks?.();
  if (audioTracks?.length) {
    const track = audioTracks[0];
    track.addEventListener("mute", () => setMicActive(false));
    track.addEventListener("unmute", () => setMicActive(!micMuted));
    // Unplugged, or permission taken back (stopping a track ourselves does not fire this).
    track.addEventListener("ended", () => {
      if (!micStream?.getAudioTracks().includes(track)) return;
      if (vadInSpeech) endTeacherTurn(); // or the server waits for the rest of the sentence
      closeMic();
      resetSpeechDetection();
      setMicActive(false);
      reopenMic(); // another mic, such as the laptop's own, can take over
    });
  }
}

function closeMic() {
  noiseBuffers = []; // another mic, another room
  if (micProcessor) { try { micProcessor.disconnect(); } catch (_) {} micProcessor = null; }
  if (micStream) { micStream.getAudioTracks().forEach(t => t.stop()); micStream = null; }
  if (micContext) { try { micContext.close(); } catch (_) {} micContext = null; }
}

/** Open the mic mid-lesson: the old one went away, or it was refused and the teacher is trying again. */
async function reopenMic() {
  if (mediaStarting === mediaGeneration) return;
  const generation = mediaStarting = mediaGeneration;
  try {
    await startMic();
    if (generation === mediaGeneration) setStatus(micMuted ? "Mic ready. Still muted." : "Microphone on \u2014 keep going.", "connected");
  } catch (e) {
    if (!(e instanceof LeftScreen)) setStatus("No mic. Type, or press Mute.", "error");
  } finally {
    if (mediaStarting === generation) mediaStarting = -1;
  }
}

// ── Session timer ────────────────────────────────────────────────────────────
function formatTime(sec) {
  const m = Math.floor(sec / 60).toString().padStart(2, "0");
  const s = (sec % 60).toString().padStart(2, "0");
  return `${m}:${s}`;
}

function startTimer(elapsedMs = 0) {
  sessionStartTime = Date.now() - elapsedMs;
  sessionDuration = Math.floor(elapsedMs / 1000);
  sessionTimer.textContent = formatTime(sessionDuration);
  timerInterval = setInterval(() => {
    sessionDuration = Math.floor((Date.now() - sessionStartTime) / 1000);
    sessionTimer.textContent = formatTime(sessionDuration);
  }, 1000);
}

function stopTimer() {
  if (timerInterval) { clearInterval(timerInterval); timerInterval = null; }
}

// ── Idle timeout ─────────────────────────────────────────────────────────────
const timeoutModal = document.getElementById("timeoutModal");

function updateActivity() {
  lastActivityTimestamp = Date.now();
}

function startIdleCheck() {
  lastActivityTimestamp = Date.now();
  if (idleCheckInterval) return;
  idleCheckInterval = setInterval(() => {
    if (!wsOpen() || handoverInProgress || awaitingReflection) return; // it can take two minutes, and nothing is asked of the teacher
    if (timeoutModal?.classList.contains("visible")) return;
    if (Date.now() - lastActivityTimestamp >= IDLE_WARN_MS) showTimeoutModal();
  }, IDLE_CHECK_MS);
}

function stopIdleCheck() {
  if (idleCheckInterval) { clearInterval(idleCheckInterval); idleCheckInterval = null; }
}

function resetIdleTimer() {
  if (wsOpen()) updateActivity();
}

window.addEventListener("mousedown", updateActivity);
window.addEventListener("keypress", updateActivity);
window.addEventListener("touchstart", updateActivity);
window.addEventListener("input", updateActivity); // an input method composes without keypress
window.addEventListener("wheel", updateActivity);

let focusBeforeTimeout = null;
/** A full-screen board is drawn above any question: leave it, and focus once the button can take it. */
function showOverBoard(button) {
  if (document.fullscreenElement) document.exitFullscreen?.().then(() => button.focus()).catch(() => {});
  button.focus();
}

function showTimeoutModal() {
  const countEl = document.getElementById("timeoutCountdown");
  if (!timeoutModal || !countEl) return;
  idleCountdownSec = IDLE_COUNTDOWN_SEC;
  countEl.textContent = String(idleCountdownSec);
  timeoutModal.classList.add("visible");
  focusBeforeTimeout = document.activeElement;
  const stayBtn = document.getElementById("timeoutStayBtn");
  if (stayBtn) showOverBoard(stayBtn);
  if (idleCountdownInterval) clearInterval(idleCountdownInterval);
  idleCountdownInterval = setInterval(() => {
    idleCountdownSec--;
    countEl.textContent = String(idleCountdownSec);
    if (idleCountdownSec <= 0) {
      hideTimeoutModal();
      endLesson();
    }
  }, 1000);
}

function hideTimeoutModal() {
  timeoutModal?.classList.remove("visible");
  focusBeforeTimeout?.focus?.();   // back to what they were typing in
  focusBeforeTimeout = null;
  if (idleCountdownInterval) { clearInterval(idleCountdownInterval); idleCountdownInterval = null; }
  resetIdleTimer();
}

const REQUEST_REFLECTION = JSON.stringify({ type: "request_reflection" });

// Over, and kept for Resume while setup is on its way: ending or leaving it again would forget it.
let keptForResume = false;

/** End the lesson: with a reflection if there is (or will again be) a connection to ask on. */
function endLesson() {
  if (awaitingReflection || keptForResume) return;
  if (sessionReady && (wsOpen() || handoverInProgress)) endSessionForReflection();
  else disconnect();
}

/** Ask the server for the reflection and show the loading screen while it is written. */
function endSessionForReflection() {
  dropQuestion();
  if (screenEnabled) turnOffScreenShare();
  awaitingReflection = true;
  clearTimeout(stableTimer); // from here shortSessions counts the asks for this reflection, however far apart
  stableTimer = null;
  shortSessions = 0;
  stopTimer(); // the lesson is over; writing the reflection is not part of it
  stopPlayback();
  wsSend(REQUEST_REFLECTION);
  stopBtn.disabled = true;
  sessionScreen.style.display = "none";
  reflectionLoadingScreen?.classList.add("visible");
}

// ── Session lifecycle ────────────────────────────────────────────────────────
function showSession(topic, sameLesson) {
  setupScreen.style.display = "none";
  landingScreen.style.display = "none";   // Learn Mode starts sessions straight from the landing/learn screens
  if (sessionPersonaEl) sessionPersonaEl.value = selectedPersona;
  if (ambientViz) ambientViz.stop();
  reflectionScreen.style.display = "none";
  if (reflectionLoadingScreen) reflectionLoadingScreen.classList.remove("visible");
  sessionScreen.style.display = "flex";

  // A tablet held upright needs the middle for the whiteboard.
  const sideMax = Math.max(MIN_PANEL_WIDTH, Math.round(window.innerWidth / 4));
  transcriptPanelWidth = Math.min(TRANSCRIPT_DEFAULT_WIDTH, sideMax);
  coachingPanelWidth   = Math.min(COACHING_DEFAULT_WIDTH, sideMax);
  transcriptCollapsed = false;
  coachingCollapsed   = false;
  applyPanelWidths();

  sessionTopicLabel.textContent = topic;
  speakerLabel.textContent = "";
  speakerLabel.style.color = "";
  setOrbState("idle");
  setStatus("Connecting\u2026", "");

  // Clear transcript & coaching
  if (!sameLesson) { transcriptBody.innerHTML = ""; transcriptEntryId = 0; transcriptContextHistory.length = 0; }
  followTranscript = true;
  coachingBody.innerHTML = COACHING_EMPTY_HTML;
  currentTeacherEntry = null;
  currentStudentEntry = null;
  liveCleanupTimers.forEach((timer) => clearTimeout(timer));
  liveCleanupTimers.clear();
  liveCleanupInFlight.clear();

  sessionReady = false;
  updateMediaLayout();
}

const PRO_TIPS = [
  "Start with one concept and check for understanding before moving on.",
  "Use the whiteboard to draw a quick diagram—it helps visual learners.",
  "Pause after each key point and ask: \"Does that make sense so far?\"",
  "If your student seems stuck, try rephrasing with a real-world example.",
  "Let silence sit for a moment; it gives them time to formulate questions.",
];

const setupBackBtn = document.getElementById("setupBackBtn");
if (setupBackBtn) {
  setupBackBtn.addEventListener("click", () => {
    playButtonSound("click");
    stopSetupHardware();
    showLanding();
  });
}

function setProTip() {
  const el = document.getElementById("setupProTip");
  if (el && PRO_TIPS.length) el.textContent = PRO_TIPS[Math.floor(Math.random() * PRO_TIPS.length)];
}

function showSetup() {
  dropQuestion();
  sessionScreen.style.display = "none";
  reflectionScreen.style.display = "none";
  landingScreen.style.display = "none";
  setupScreen.style.display = "block";
  renderDebugPanel(); // show debug log if session had errors
  if (!ambientViz) ambientViz = new AmbientVisualizer("ambientCanvas");
  ambientViz.start();
  startSetupHardware(); // first: it stops the old setup screen, tips included
  setProTip();
  proTipInterval = setInterval(setProTip, 10000);
  markPersona(); // it can be changed during a lesson
  setupError.hidden = true;
  updateStartButton();
  updateResumeButton();
  setOrbState("idle");
  stopBtn.disabled = false;
}

// ── Resume a session after a tab reload ──────────────────────────────────────
const resumeSessionBtn = document.getElementById("resumeSessionBtn");

function updateResumeButton() {
  if (!resumeSessionBtn) return;
  const stored = loadStoredSession();
  resumeSessionBtn.disabled = false; // a press that was given up on never came back to say so
  resumeSessionBtn.style.display = stored ? "block" : "none";
  if (stored) resumeSessionBtn.textContent = `Resume last session — ${stored.settings?.topic || "untitled"}`;
}

if (resumeSessionBtn) {
  resumeSessionBtn.addEventListener("click", async () => {
    const stored = loadStoredSession();
    if (!stored) {   // the screen was left open past the fifteen minutes
      updateResumeButton();
      setupError.textContent = "That lesson can no longer be resumed."; setupError.hidden = false;
      return;
    }
    playButtonSound("confirm");
    resumeSessionBtn.disabled = true;
    const s = stored.settings || {};
    // Restore the setup-screen state the URL builder reads from, through the existing UI handlers.
    const personaCard = document.querySelector(`.persona-card[data-persona="${s.persona || "eager"}"]`);
    if (personaCard) personaCard.click();
    if (customTopic) customTopic.value = s.topic || "";
    if (sessionLanguageEl && s.language) sessionLanguageEl.value = s.language;
    if (materialsEl) materialsEl.value = s.materials || "";
    window.pokenSeedQuestion = s.seed || null; // or answering it now leaves it open
    resumedLearnTopic = s.learnTopic || null;
    resumeToken = stored.token;
    materialsContext = stored.materialsContext || "";
    unfinishedLine = stored.unfinished || null;
    await connect({ resume: true });
    resumeSessionBtn.disabled = false;
  });
}

function showLanding() {
  sessionScreen.style.display = "none";
  setupScreen.style.display = "none";
  if (ambientViz) ambientViz.stop();
  reflectionScreen.style.display = "none";
  if (reflectionLoadingScreen) reflectionLoadingScreen.classList.remove("visible");
  landingScreen.style.display = "flex";
  landingScreen.classList.remove("fade-out");
}

// ── Returning from Google sign-in ───────────────────────────────────────────
// The OAuth redirect reloads the page, so the screen the user was on is gone. auth.js
// recorded which one it was; each screen says here how to re-open itself.
const screenRestorers = new Map();
window.pokenScreens = {
  register(name, restore) { screenRestorers.set(name, restore); },
};

// The button on the landing or Learn screen leaves for Google too, with a topic and notes still typed in setup.
window.addEventListener("pagehide", storeSessionForResume); // a reload keeps the unfinished line too
window.addEventListener("pagehide", () => { if (sessionStorage.getItem("poken_return")) stashSetup(); });

function restoreScreenAfterSignIn() {
  const screen = window.pokenAuth?.takeReturn?.();
  if (!screen) return;
  restoreSetup();   // whichever screen they signed in from
  const restore = screenRestorers.get(screen);
  if (!restore) return;
  try { restore(); } catch (e) { console.warn("[Poken] restoring after sign-in failed:", e); }
}

window.pokenShowLanding = showLanding;
// For lessons started from Learn or Open questions. They skip the setup screen, so files and notes left there
// from an earlier lesson must not go along unseen.
window.pokenConnect = () => {
  uploadedFiles = [];
  materialsEl.value = "";
  renderFileList();
  return connect();
};
window.pokenScreens.register("landing", () => showLanding());
window.pokenScreens.register("setup", () => {
  landingScreen.style.display = "none";
  setupScreen.style.display = "block";
});

// Signing in from setup leaves the page for Google, which would lose what was typed and attached.
const SETUP_STASH_KEY = "poken_setup_stash";
function stashSetup() {
  const s = { topic: customTopic.value, notes: materialsEl.value, language: sessionLanguageEl.value,
    persona: selectedPersona, files: uploadedFiles };
  // Over the ~5 MB quota the files are left out, and said so on return.
  for (const v of [s, { ...s, files: [], filesDropped: uploadedFiles.length > 0 }]) {
    try { sessionStorage.setItem(SETUP_STASH_KEY, JSON.stringify(v)); return; } catch (_) {}
  }
}
function takeSetupStash() {
  try {
    const s = JSON.parse(sessionStorage.getItem(SETUP_STASH_KEY));
    sessionStorage.removeItem(SETUP_STASH_KEY);
    return s;
  } catch (_) { return null; }
}
function restoreSetup() {
  const s = takeSetupStash();
  if (!s) return;
  customTopic.value = s.topic;
  materialsEl.value = s.notes;
  sessionLanguageEl.value = s.language;
  selectedPersona = s.persona;
  uploadedFiles = s.files;
  markPersona();
  updateStartButton();
  renderFileList(s.filesDropped ? "Your files were too big to keep through sign-in. Add them again." : "");
}

// ── In-app confirm dialog ───────────────────────────────────────────────────
// window.pokenConfirm({ title, body, confirmLabel, danger }) -> Promise<boolean>.
// Always resolves: cancel, Escape and a click on the backdrop resolve false, and a
// second call while one is open resolves false immediately instead of stacking.
let confirmOpen = false;
// What it asks about can go while it is up: the lesson ends (idle countdown, lost connection), another account signs in.
window.dropQuestion = () => { if (confirmOpen) document.getElementById("pokenConfirmCancel").click(); };
window.pokenConfirm = function pokenConfirm({ title = "Are you sure?", body = "", confirmLabel = "Delete", danger = false, focusCancel = false } = {}) {
  return new Promise((resolve) => {
    const root = document.getElementById("pokenConfirm");
    const okBtn = document.getElementById("pokenConfirmOk");
    const cancelBtn = document.getElementById("pokenConfirmCancel");
    if (confirmOpen || !root || !okBtn || !cancelBtn) { resolve(false); return; }
    confirmOpen = true;
    const previous = document.activeElement;
    try {
      document.getElementById("pokenConfirmTitle").textContent = title;
      document.getElementById("pokenConfirmBody").textContent = body;
      okBtn.textContent = confirmLabel;
      okBtn.classList.toggle("poken-confirm-danger", !!danger);
    } catch (e) { console.warn("[Poken] confirm setup failed:", e); }

    let done = false;
    const behind = [];
    const finish = (result) => {
      if (done) return;
      done = true;
      confirmOpen = false;
      okBtn.removeEventListener("click", onOk);
      cancelBtn.removeEventListener("click", onCancel);
      root.removeEventListener("click", onBackdrop);
      document.removeEventListener("keydown", onKey, true);
      behind.forEach(el => el.inert = false);
      root.classList.remove("visible");
      if (previous && typeof previous.focus === "function" && document.contains(previous)) {
        try { previous.focus(); } catch (_) { /* ignore */ }
      }
      resolve(result);
    };
    const onOk = () => finish(true);
    const onCancel = () => finish(false);
    const onBackdrop = (e) => { if (e.target === root) finish(false); };
    const onKey = (e) => {
      if (e.key === "Escape" && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); e.stopPropagation(); finish(false); }
    };
    okBtn.addEventListener("click", onOk);
    cancelBtn.addEventListener("click", onCancel);
    root.addEventListener("click", onBackdrop);
    document.addEventListener("keydown", onKey, true);
    root.classList.add("visible");
    // Tab stays in the question. "Are you still there?" can arrive over it, so it stays usable.
    behind.push(...[...document.body.children].filter(el => el !== root && el.id !== "timeoutModal" && !el.inert));
    behind.forEach(el => el.inert = true);
    // focusCancel: for a question that can arrive while Enter is still being pressed.
    try { showOverBoard(focusCancel ? cancelBtn : okBtn); } catch (_) { /* ignore */ }
  });
};

// ── Account control ─────────────────────────────────────────────────────────
// One renderer for every [data-poken-account] mount. The attribute's value is the screen
// name, so signing in from here comes back here. Never gates anything: signed out, the
// app works exactly as it does signed in.
function renderAccountControls(user) {
  for (const mount of document.querySelectorAll("[data-poken-account]")) {
    const screen = mount.getAttribute("data-poken-account") || "landing";
    mount.replaceChildren();
    if (!window.pokenAuth) return;
    if (!user) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "learn-google";
      b.textContent = "Sign in with Google";
      b.addEventListener("click", async () => {
        window.pokenStashForSignIn?.();
        if (screen === "setup") stashSetup();
        if (!(await window.pokenAuth.signIn(screen))) { window.pokenStayedAtSignIn?.(); takeSetupStash(); }
      });
      mount.append(b);
      continue;
    }
    const wrap = document.createElement("div");
    wrap.className = "learn-user";
    if (user.avatarUrl) {
      const img = document.createElement("img");
      img.src = user.avatarUrl;
      img.alt = "";
      img.referrerPolicy = "no-referrer";   // Google avatar URLs refuse some referrers
      wrap.append(img);
    }
    const name = document.createElement("span");
    name.textContent = user.name || user.email || "Signed in";
    const out = document.createElement("button");
    out.type = "button";
    out.textContent = "Sign out";
    out.addEventListener("click", () => window.pokenAuth.signOut());
    wrap.append(name, out);
    mount.append(wrap);
  }
}
window.renderAccountControls = renderAccountControls;

window.addEventListener("DOMContentLoaded", () => {
  renderAccountControls(null);
  window.pokenAuth?.onAuthChange(renderAccountControls);
  // Signing out, or changing accounts, leaves nothing of that person's on the setup screen for the next.
  window.pokenAuth?.onAuthChange((user) => {
    const before = accountId;
    lessonAccount ||= user?.id; // a lesson begun signed out becomes that of whoever signs in during it
    accountId = user?.id;
    storeSessionForResume();   // a guest's lesson has an owner from here on
    if (handoverInProgress && ownerGone()) endForSignOut();
    // Another account does not see why the last one's lesson ended, or what it was about.
    if (accountId && ownerGone()) {
      lastError = null;
      setupError.hidden = true;
      debugEvents.length = 0;
      clearDebugPanel();
    }
    updateResumeButton();
    if (!before || before === accountId) return;
    customTopic.value = materialsEl.value = "";
    window.pokenSeedQuestion = null;
    uploadedFiles = [];
    renderFileList();
    updateStartButton();
    clearStoredSession(); // or "Resume last session" gives the next person their notes
    updateResumeButton();
  });
});

function showReflection(data) {
  lastError = null; // the lesson got over it
  // Learn Mode marks the explanations behind any gaps as shaky, so the tree shows what to dig into.
  try { if (!data.failed) window.pokenLearnReflection?.(data, sessionTopic); } catch (e) { console.warn("[Poken] learn reflection hook:", e); }
  // Open questions: save what this session left hanging, and close the one it was started to
  // answer. Both are fire-and-forget — a storage failure must never block the reflection.
  try {
    const lang = getSessionLanguage();
    const topicId = window.pokenLearnTopicId?.(sessionTopic) || resumedLearnTopic;
    window.pokenSaveOpenQuestions?.({ id: topicId, title: sessionTopic, language: lang }, data);
    window.pokenSettleSeedQuestion?.(data);
  } catch (e) { console.warn("[Poken] open questions hook:", e); }
  if (reflectionLoadingScreen) reflectionLoadingScreen.classList.remove("visible");
  sessionScreen.style.display = "none";
  reflectionScreen.style.display = "block";
  window.scrollTo(0, 0);

  // Section headers: the model translates them for a non-English session. Always written, never
  // left as-is — teaching again in another language must not keep the previous session's headers.
  const labels = data.uiLabels || {};
  const L = (key, english) => labels[key] || english;
  const setText = (id, value) => { const el = document.getElementById(id); if (el) el.textContent = value; };
  const titleEl = document.querySelector(".reflection-title");
  if (titleEl) titleEl.textContent = L("title", "Session Reflection");
  setText("reflectionTopicLabel", L("topicLabel", "Topic of Discussion"));
  setText("reflectionSessionLabel", L("sessionLabel", "Session"));
  setText("reflectionGapHint", L("gapHint", "Pick one to go learn it, then come back and teach it again."));
  for (const [cardId, label] of Object.entries({
    reflectionCardVocab: L("vocabulary", "Key Vocabulary"),
    reflectionCardTopics: L("topics", "What You Covered"),
    reflectionCardGap: L("gaps", "Concepts to Revisit"),
  })) {
    const h3 = document.querySelector(`#${cardId} h3`);
    if (!h3) continue;
    const icon = h3.querySelector(".rcard-icon");
    h3.textContent = "";
    if (icon) { h3.appendChild(icon); h3.append(" " + label); } else { h3.textContent = label; }
  }
  teachAgainBtn.textContent = L("teachAgain", "Teach Again");
  const backBtn = document.getElementById("backToLearnBtn");
  if (backBtn) backBtn.textContent = L("backToLearning", "Back to learning");
  changeTopicBtn.textContent = L("changeTopic", "Change topic");

  reflectionSummary.dir = "auto";
  reflectionSummary.textContent = data.summary || "";
  setText("reflectionPokeyLine", data.failed ? "Can we go over that again?" : pokeyReflectionLine((data.gaps || []).length, L));
  setText("reflectionRecapTopic", sessionTopic || "—");
  setText("reflectionRecapDuration", formatTime(sessionDuration) || "0:00");

  function wrapBold(s) {
    return escapeHtml(s).replace(BOLD, (_, before, t) => `${before}<span class="reflection-highlight">${t}</span>`);
  }

  // Key vocabulary — pills
  const vocabEl = document.getElementById("reflectionVocabulary");
  if (vocabEl) {
    vocabEl.replaceChildren();
    (data.keyVocabulary || []).forEach(term => {
      const span = document.createElement("span");
      span.className = "rcard-vocab-tag";
      span.dir = "auto";
      span.textContent = String(term);
      vocabEl.appendChild(span);
    });
    if (!vocabEl.childElementCount) {
      const span = document.createElement("span");
      span.className = "reflection-empty-msg";
      span.textContent = "No terms picked up this session.";
      vocabEl.appendChild(span);
    }
  }

  // What you covered — the session's map, in the order it happened
  const topicsEl = document.getElementById("reflectionTopics");
  if (topicsEl) {
    topicsEl.replaceChildren();
    (data.topicsCovered || []).forEach(text => {
      const li = document.createElement("li");
      li.dir = "auto";
      li.textContent = String(text);
      topicsEl.appendChild(li);
    });
    if (!topicsEl.childElementCount) {
      const li = document.createElement("li");
      li.textContent = data.summary || "Not enough of the session to summarise.";
      topicsEl.appendChild(li);
    }
  }

  // Concepts to revisit — each one hands you back to Learn Mode for that concept
  const gapsList = document.getElementById("reflectionGaps");
  const gapsEmpty = document.getElementById("reflectionGapsEmpty");
  const gapHint = document.getElementById("reflectionGapHint");
  if (gapsList && gapsEmpty) {
    gapsList.replaceChildren();
    gapsEmpty.textContent = data.failed ? "This lesson wasn't assessed, so there is nothing to show here."
      : L("gapsEmpty", "Mastery achieved! You explained every point clearly.");
    const gaps = data.gaps || [];
    gapsEmpty.style.display = gaps.length ? "none" : "block";
    if (gapHint) gapHint.style.display = gaps.length ? "" : "none";
    gaps.forEach((item, i) => {
      const raw = String(item);
      const node = (data.gapNodes || [])[i] || {};
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "rcard-gap-btn";
      btn.dir = "auto";
      btn.innerHTML =
        `<span class="rcard-gap-text">${wrapBold(raw)}</span>` +
        `<span class="rcard-gap-cta">${escapeHtml(labels.revisitCta || "Learn this")} &rarr;</span>`;
      // The full gap sentence goes too: the short label names the concept, the sentence has
      // the wording that actually locates the paragraph it came from.
      btn.addEventListener("click", () => revisitConcept(node.label || raw, node.nodeId || null, raw));
      gapsList.appendChild(btn);
    });
  }
}

// Pokey's one line on the reflection, in the student's voice. Chosen from how many concepts
// there are to revisit, so the same reflection always says the same thing.
function pokeyReflectionLine(gapCount, L) {
  if (gapCount === 0) return L("pokeyNoGaps", "Thanks a lot, teacher! I think I really get it now.");
  if (gapCount <= 2) return L("pokeyFewGaps", "I think I followed most of that — I'll go over a couple of bits again.");
  return L("pokeyManyGaps", "I got confused in places… can we go through those again?");
}

// Closing the loop: a concept from the reflection sends you back into Learn Mode to study it,
// either at the explanation it came from or as a fresh topic.
function revisitConcept(label, nodeId, gapText = "") {
  if (typeof window.pokenLearnRevisit === "function") {
    window.pokenLearnRevisit(label, nodeId, gapText);
    return;
  }
  // Learn Mode unavailable: fall back to setting up a teaching session on that concept.
  if (customTopic) customTopic.value = label;
  disconnect(true);
  reflectionScreen.style.display = "none";
  setupScreen.style.display = "block";
}

let setupTimer = null;
// A lesson that is over keeps its screen up for a moment. Nothing on it may start the camera, mic or a screen share
// then, and a disabled button also ignores click() from the M shortcut.
const lessonControls = [muteBtn, camToggleBtn, wbToggleBtn, screenToggleBtn, wbFullscreenBtn, uploadMaterialBtn, chatSendBtn];
function enableLessonControls(on) {
  for (const el of lessonControls) if (el) el.disabled = !on;
}

function disconnect(keepScreen = false) {
  dropQuestion();
  hideSessionToast();   // a problem of this lesson is not news in the next
  enableLessonControls(false);
  clearTimeout(setupTimer);
  // A session started from Open Questions carries a seed question that is settled when the
  // reflection arrives (showReflection → pokenSettleSeedQuestion, which runs after
  // disconnect(true)). A full disconnect means no reflection is coming, so drop the seed
  // here or it opens the next, unrelated session.
  if (!keepScreen) window.pokenSeedQuestion = null;
  mediaGeneration++;
  // The reflection is not coming: bring back the lesson screen, where the error below is shown.
  if (awaitingReflection && !keepScreen) {
    reflectionLoadingScreen?.classList.remove("visible");
    sessionScreen.style.display = "flex";
  }
  if (ws) {
    ws.onclose = null;
    try { ws.close(); } catch (_) {}
    ws = null;
  }
  if (oldWs) { oldWs.onclose = null; try { oldWs.close(); } catch (_) {} oldWs = null; }
  if (resumeRetryTimer) { clearTimeout(resumeRetryTimer); resumeRetryTimer = null; }
  resetMaterialAnalyses();
  clearSessionDocs();
  handoverInProgress = false;
  handoverQueue = [];
  unheard = [];
  clearTimeout(stableTimer);
  stableTimer = null;
  resumeFailures = 0;
  refusals = 0;
  outageSince = 0;
  shortSessions = 0;
  resumeToken = unfinishedLine = null;
  materialsContext = "";
  clearStoredSession();
  cameraStream?.getTracks().forEach(t => t.stop());
  closeMic();
  stopCamera();
  stopScreenShare();
  screenEnabled = false;
  if (frameInterval) { clearInterval(frameInterval); frameInterval = null; }
  stopTimer();
  stopPlayback();
  stopIdleCheck();
  hideTimeoutModal();
  const setupLoading = document.getElementById("setup-loading");
  if (setupLoading) { setupLoading.classList.remove("visible"); setupLoading.style.display = "none"; }

  audioChunksReceived = 0;
  vadInSpeech = false;
  vadSilenceCount = 0;
  vadPendingCount = 0;
  vadPendingFrames = [];
  resetSpeechDetection();
  micMuted = false;
  muteBtn.innerHTML = '<span class="icon">&#x1F3A4;</span> Mute';
  muteBtn.classList.remove("muted");
  if (coachingFadeTimer) { clearTimeout(coachingFadeTimer); coachingFadeTimer = null; }
  currentTeacherEntry = null;
  currentStudentEntry = null;
  lastTeacherFinalizedAt = 0;
  lastStudentFinalizedAt = 0;
  awaitingReflection = false;
  whiteboardInited = false;
  coachingBody.innerHTML = COACHING_EMPTY_HTML;
  resetWhiteboardView();
  setWbFullscreen(false);
  disableCameraFloating();

  if (!keepScreen) {
    // An error stays on screen long enough to read before returning to setup.
    if (lastError) setStatus(lastError, "error");
    setupTimer = setTimeout(() => {
      showSetup();
      // Setup does not say why otherwise; the toast is inside the hidden lesson screen.
      if (lastError) { setupError.textContent = lastError; setupError.hidden = false; setupError.scrollIntoView?.({ block: "nearest" }); }
    }, lastError ? 4000 : 800);
  }
}

const typedLines = () => [...unheard, ...handoverQueue].filter(f => typeof f === "string" && f.includes('"type":"text_input"'));

/** Far past a timer's due time means the computer slept: that time was not spent trying, and Wi-Fi may still be
 *  coming up, so the outage counts from now. Asked when a timer fires and when a socket closes, as either can come
 *  first on waking. Forgiven once: the same due time never excuses a later wait. */
function forgiveSleep() {
  if (!outageSince || Date.now() - outageDue <= 30_000) return;
  outageSince = Date.now();
  outageDue = Infinity;
}

/** setTimeout for a wait that is part of an outage. */
function outageTimer(fire, ms) {
  outageDue = Date.now() + ms;
  return setTimeout(() => { forgiveSleep(); fire(); }, ms);
}

/** Reconnect with the resume token after a backoff. Idempotent while a retry is pending. */
function scheduleResume(reason) {
  if (resumeRetryTimer) return;
  handoverInProgress = true;
  // Spread out: a class that loses its network together must not come back in step.
  const delay = Math.round(Math.min(1000 * Math.pow(2, Math.max(resumeFailures, shortSessions)), RESUME_MAX_DELAY_MS) * (0.5 + Math.random()));
  debugLog('warn', `Resuming in ${delay}ms: ${reason}`);
  setStatus("Reconnecting…", "");
  resumeRetryTimer = outageTimer(() => {
    resumeRetryTimer = null;
    connect({ resume: true });
  }, delay);
}

// The network is back: try at once, and count the outage from here.
window.addEventListener("online", () => {
  if (!outageSince) return;
  outageSince = Date.now();
  if (ws?.readyState === 0) abandonAttempt?.(); // begun without a network, it may never open
  if (!resumeRetryTimer) return;
  clearTimeout(resumeRetryTimer);
  resumeRetryTimer = null;
  resumeFailures = 0;
  connect({ resume: true });
});

/** Server asked us to move to a fresh function invocation. The old socket stays open until the new one is ready. */
function beginClientHandover(token, reason) {
  if (handoverInProgress) return;
  if (token) resumeToken = token;
  if (awaitingReflection) return; // it comes on this socket; onclose asks again if it doesn't
  if (!resumeToken) return;
  handoverInProgress = true;
  handoverQueue = [];
  resetMaterialAnalyses(true);
  debugLog('warn', `Session handover: ${reason || 'server request'}`);
  setStatus("Reconnecting…", "");
  if (ws) { oldWs = ws; oldWs.onclose = null; oldWs.onerror = null; }
  connect({ resume: true });
}

// Message types still worth applying from a socket that a handover has replaced.
const STALE_SOCKET_OK = new Set(["audio", "transcript", "teacher_transcript", "turn_complete", "emotion", "coaching_tip"]);

/**
 * Open the session socket. `opts.resume` reconnects with the held resume token:
 * in-session (mic already running) nothing on screen is reset; after a tab reload
 * the session screen and hardware start fresh just like a new session.
 */
async function connect(opts = {}) {
  const resuming = !!(opts.resume && resumeToken);
  const sameLesson = resuming && keptForResume;   // given up on this very page: its transcript is still here
  keptForResume = false;
  // In-session handover: the session screen is already up, so nothing on it is reset.
  const freshScreen = !resuming || (sessionScreen.style.display !== "flex" && !awaitingReflection);

  // Every reconnect of a lesson on screen comes through here: a retry, and a planned handover.
  if (!freshScreen && ownerGone()) return endForSignOut();

  if (freshScreen) {
    lessonAccount = accountId;
    lastError = null;
    if (!resuming) { resumedLearnTopic = null; debugEvents.length = 0; chatInput.value = ""; }   // a draft belongs to the lesson it was typed in
    window.pokenLessonStarts?.();   // after a reload too: its questions are still one person's
    awaitingReflection = false;
    // Learn Mode and Open Questions call connect() directly, skipping showSetup(), so re-enable End here.
    stopBtn.disabled = false;
    enableLessonControls(true);
    stopSetupHardware();
    sessionTopic = resuming ? (resumeToken.topic || getSelectedTopic()) : getSelectedTopic();
    sessionLanguage = resuming ? (resumeToken.language || getSessionLanguage()) : getSessionLanguage();
    // What the teacher studied in Learn Mode on this topic goes to the student ahead of any
    // pasted notes, in the same materials_text frame (docs/LEARN_MODE_PLAN.md §3).
    sessionLearnNotes = resuming ? "" : (window.pokenLearnNotes?.(sessionTopic) || "");
    sessionMaterials = [sessionLearnNotes, materialsEl.value.trim()].filter(Boolean).join("\n\n---\n\n");
    cameraEnabled = useCameraEl.checked;
    whiteboardEnabled = useWhiteboardEl.checked;
    screenEnabled = false; // screen share is only ever started mid-session
    if (!resuming) { handoverQueue = []; unheard = []; typedUnanswered = 0; }
    handoverInProgress = resuming; // after a reload too, a failed attempt is retried and typing is queued
  }

  if (freshScreen) {
    showSession(sessionTopic, sameLesson);

    const setupLoading = document.getElementById("setup-loading");
    const setupText = document.getElementById("setupLoadingText");
    if (setupLoading) { setupLoading.classList.add("visible"); setupLoading.style.display = "flex"; }
    if (setupText) setupText.textContent = resuming ? "Resuming your session…" : "Preparing your session…";
    setupFilesDone = 0;
    const setupBar = setupLoading && setupLoading.querySelector(".pk-progress");
    if (setupBar) { setupBar.classList.remove("is-determinate"); setupBar.style.removeProperty("--pk-progress"); }
  } else {
    setStatus("Reconnecting…", "");
  }

  if (!playbackContext) playbackContext = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: RECV_SAMPLE_RATE });
  const generation = mediaGeneration;
  if (playbackContext.state === "suspended") await playbackContext.resume();
  if (generation !== mediaGeneration) return; // the teacher has left

  const protocol = location.protocol === "https:" ? "wss:" : "ws:";
  const url = `${protocol}//${location.host}/ws/live`
    + `?topic=${encodeURIComponent(sessionTopic)}`
    + `&persona=${encodeURIComponent(selectedPersona)}`
    + `&language=${encodeURIComponent(sessionLanguage)}`
    + "&video=1" // always: screen share can be turned on mid-session
    // The key ends the connection this page lost. Not in a handover (it still plays), nor from another tab.
    + (resuming ? `&resume=${(!freshScreen && !oldWs && resumeToken.key) || 1}` : "");

  const sock = new WebSocket(url);
  sock.binaryType = "arraybuffer";
  ws = sock;
  let attemptTimer = null;
  let ready = false, beats = false;   // beats: this server sends pings, so silence means something
  // A reconnect or a lesson that hears nothing is ended here. close() alone can take as long as the network does to
  // report it, so onclose is run at once.
  const abandon = () => {
    if (ws !== sock) return;
    const closed = sock.onclose;
    sock.onopen = sock.onmessage = sock.onclose = null;
    try { sock.close(); } catch (_) {}
    closed?.({ code: 4000, reason: "no answer" });   // none: a handover has begun, and its own connection follows
  };
  const endAttemptIn = ms => { clearTimeout(attemptTimer); attemptTimer = outageTimer(abandon, ms); };
  if (resuming) { abandonAttempt = abandon; endAttemptIn(RESUME_OPEN_MS); }

  sock.onopen = async () => {
    if (ws !== sock) return;
    if (resuming) endAttemptIn(RESUME_READY_MS);
    debugLog('info', resuming ? 'WebSocket reconnected — resuming session' : 'WebSocket connected to server');
    setStatus(resuming ? "Resuming session…" : "Preparing session…", "connected");
    try {
      if (resuming) {
        // The analyzed materials ride along so the new invocation never re-runs vision.
        sock.send(JSON.stringify({ type: "resume", token: resumeToken, materialsContext, unfinished: unfinishedLine }));
      } else if (sessionMaterials) {
        // Pasted notes go over the socket, not the URL (URLs are logged and length-capped).
        // The server reads the first 60,000 characters, and says so when it gets one more.
        // `pasted` is what was typed in the box, without the Learn notes: the server says if it holds a link.
        sock.send(JSON.stringify({ type: "materials_text", text: sessionMaterials.slice(0, 60_001), pasted: materialsEl.value.slice(0, 60_000) }));
      }
      // The explanations behind those notes, so the reflection can point its gaps back at them.
      // Sent again after a reconnect, like the question below: the server keeps neither.
      const learnIndex = window.pokenLearnIndex?.(sessionTopic);
      if (learnIndex?.length) sock.send(JSON.stringify({ type: "learn_index", nodes: learnIndex }));
      // Started from the Open Questions page: the student opens by asking this again.
      // Only the question travels, never the old transcript.
      const seed = window.pokenSeedQuestion;
      if (seed?.question) sock.send(JSON.stringify({ type: "seed_question", question: seed.question }));
      // Files go before ready_to_start so the server can fold them into the system instruction.
      if (!resuming) for (const file of uploadedFiles) sendFile(sock, file);
      // Server now analyzes the materials, creates the Live session and replies session_ready.
      sock.send(JSON.stringify({ type: "ready_to_start" }));
    } catch (e) {
      setStatus("Failed: " + e.message, "error");
    }
  };

  sock.onclose = (ev) => {
    clearTimeout(attemptTimer);
    if (ws !== sock) return; // replaced by a handover — ignore
    debugLog('error', `WebSocket closed (code ${ev.code}${ev.reason ? ': ' + ev.reason : ''})`);
    resetMaterialAnalyses(sessionReady && !!resumeToken);
    // Speech sent into a connection that was already dead is gone, and only the missing transcript shows it.
    // A typed line it had taken is known to the next session, which waits for the teacher to speak first.
    if (sessionReady && !handoverInProgress && !awaitingReflection && (Date.now() - typedUnanswered < 120_000 || (lastSpeechFrameTime - lastWordsHeardAt > 3000
        && Date.now() - lastSpeechFrameTime < 120_000))) {   // a noise long ago is not "just said"
      typedUnanswered = 0;
      showProblem("The connection dropped. Your student may have missed what you just said.");
    }
    if (handoverInProgress) {
      // The replacement socket died before session_ready. The server caps connections per address,
      // so give back the old one's place before trying again.
      if (oldWs) { oldWs.onclose = null; try { oldWs.close(); } catch (_) {} oldWs = null; }
    } else if (sessionReady && resumeToken) {
      if (awaitingReflection) handoverQueue.push(REQUEST_REFLECTION); // the one sent went with this connection
    } else {
      lastError = lastError || (awaitingReflection ? "The connection was lost before your reflection was written." : "The connection to your student was lost. Please start again.");
      disconnect();
      return;
    }
    // The server gave up on a session soon after it was ready. A bare network drop does not count.
    // Each ask for a reflection is a paid model call, and writing it may be what ends the connection. An ask is
    // lost only with a connection that was ready, so a network that stays down uses up none.
    const brief = awaitingReflection ? sessionReady && !handoverInProgress : !!stableTimer && sock.refused;
    clearTimeout(stableTimer);
    stableTimer = null;
    if (brief) shortSessions++;
    if (handoverInProgress || awaitingReflection || brief) {
      resumeFailures++;
      if (sock.refused) refusals++;
    }
    forgiveSleep();
    outageSince ||= Date.now();
    if (Math.max(refusals, shortSessions) >= RESUME_MAX_FAILURES || Date.now() - outageSince >= RESUME_WINDOW_MS) {
      lastError = lastError || (awaitingReflection ? "The connection was lost before your reflection was written." : "Could not reconnect to the session.");
      const held = [resumeToken, materialsContext, window.pokenSeedQuestion, unfinishedLine];
      const typed = typedLines();
      disconnect();
      [resumeToken, materialsContext, window.pokenSeedQuestion, unfinishedLine] = held;
      storeSessionForResume(); // the setup screen offers to resume it
      keptForResume = true;
      handoverQueue = typed;   // sent if they do
      resumeToken = unfinishedLine = null; materialsContext = ""; window.pokenSeedQuestion = null;
    } else {
      scheduleResume(`connection closed (code ${ev.code}), ${resumeFailures} failed attempts`);
    }
  };

  sock.onerror = () => {
    if (ws !== sock) return;
    debugLog('error', 'WebSocket connection error'); // onclose always follows
    if (!handoverInProgress && !(sessionReady && resumeToken)) {
      // The browser hides why a connection was refused; the usual reason is the server's limits.
      lastError = navigator.onLine === false ? "Could not start. You're offline; check your connection and try again."
        : "Could not start. Poken may be busy, so try again in a minute.";
      setStatus(lastError, "error");
    }
  };

  sock.onmessage = async event => {
    const stale = ws !== sock;
    if (stale && oldWs !== sock) return; // a socket we've fully abandoned
    // Silent before the first token, there is nothing to reconnect with: the lesson ends and says so.
    if (!stale && beats && ready) endAttemptIn(SILENCE_MS);

    // Binary audio
    if (event.data instanceof ArrayBuffer) { await playPcm24k(event.data); return; }
    if (event.data instanceof Blob) { await playPcm24k(await event.data.arrayBuffer()); return; }

    try {
      const msg = JSON.parse(event.data);
      if (stale && !STALE_SOCKET_OK.has(msg.type)) return;
      if (msg.type === "ping") {
        beats = true;
        if (ready) endAttemptIn(SILENCE_MS);
        return;
      }

      // Session is ready: server has created the Live session with pre-session materials in context; start mic/camera/timer now
      if (msg.type === "session_ready") {
        debugLog('info', resuming ? 'Session resumed' : 'Gemini Live session ready');
        const setupLoading = document.getElementById("setup-loading");
        if (setupLoading) { setupLoading.classList.remove("visible"); setupLoading.style.display = "none"; }
        sessionReady = ready = true;
        clearTimeout(attemptTimer);
        lastError = null; // a lesson that is back must not blame its next ending on this one
        lastWordsHeardAt = Date.now();
        updateActivity();
        startIdleCheck();
        clearTimeout(stableTimer);
        const dropped = !!outageSince;   // not a planned handover, which waits for a pause
        // Ready is the end of an outage, reflection or not: the next drop is a new one.
        resumeFailures = refusals = outageSince = 0;
        if (!awaitingReflection) stableTimer = setTimeout(() => { stableTimer = null; shortSessions = 0; }, STABLE_SESSION_MS);
        if (!resuming && sessionLearnNotes) {
          showSessionToast("Your student has read your Learn notes on this topic", "success");
          hideSessionToastIn(4000);
        }
        if (resuming) {
          if (oldWs) { oldWs.onclose = null; try { oldWs.close(); } catch (_) {} oldWs = null; }
          handoverInProgress = false;
          // The rest of a reply that was cut off is not coming: the next one gets its own line, below what was typed.
          if (dropped) {
            if (currentStudentEntry) cleanupEntry(currentStudentEntry, false).catch(() => {});
            currentStudentEntry = lastEntryOf.student = null;
          }
          const queued = [...unheard.splice(0), ...handoverQueue];
          handoverQueue = [];
          for (const frame of queued) { noteTyped(frame); try { sock.send(frame); } catch (_) {} }
          if (queued.length) debugLog('info', `Flushed ${queued.length} frames buffered during handover`);
          // The new invocation starts with every media source OFF — resync it.
          try { sock.send(JSON.stringify({ type: "media_state", camera: cameraEnabled, whiteboard: whiteboardEnabled, screen: screenEnabled })); } catch (_) {}
          storeSessionForResume();
          setStatus("Reconnected — keep going.", "connected");
        }
        // A reconnect can finish while the browser is still asking for the mic.
        if (!micProcessor && !awaitingReflection && mediaStarting !== mediaGeneration) {
          // The session clock runs even if the hardware fails — typed teaching still counts.
          if (!timerInterval) startTimer(resuming ? (resumeToken.elapsedMs || 0) : 0);
          const generation = mediaStarting = mediaGeneration;
          (async () => {
            try {
              const stream = cameraEnabled ? await startCamera(true) : null;
              if (!cameraEnabled) stopCamera(); // switched off while the browser was asking
              // No mic is not the end of the lesson: the board, the frames and typing still work.
              if (generation === mediaGeneration) await startMic(stream).catch(e => {
                if (e instanceof LeftScreen) throw e;
                setStatus("Mic failed: " + e.message, "error");
              });
              if (generation !== mediaGeneration) return; // the teacher has left
              if (whiteboardEnabled) {
                initWhiteboard();
              }
              updateMediaLayout();
              startFrameSending();
            } catch (e) {
              if (!(e instanceof LeftScreen)) setStatus("Camera/mic failed: " + e.message, "error");
            } finally {
              if (mediaStarting === generation) mediaStarting = -1;
            }
          })();
        }
      }

      // Mid-session language switch (requested or auto-detected): cleanup, resume and the UI follow.
      if (msg.type === "persona_changed" && msg.persona) {
        selectedPersona = msg.persona;   // the resume URL is built from this, so a handover keeps it
        if (sessionPersonaEl) sessionPersonaEl.value = msg.persona;
        showSessionToast(`Your student is now ${msg.persona}`, "success");
        hideSessionToastIn(3000);
        storeSessionForResume();
      }

      if (msg.type === "language_changed" && msg.language) {
        sessionLanguage = msg.language;
        if (sessionLanguageEl) sessionLanguageEl.value = msg.language;
        showSessionToast(msg.source === "request" ? `Switched to ${msg.language}` : `Detected ${msg.language} — switched`, "success");
        hideSessionToastIn(3000);
        storeSessionForResume();
      }

      // Handover / resume bookkeeping
      if (msg.type === "session_context") { materialsContext = msg.materialsContext || ""; }
      if (msg.type === "typed_ok") { unheard.shift(); typedUnanswered = Date.now(); }
      if (msg.type === "notice" && msg.message) {
        showProblem(msg.message);
        if (msg.refused) markNotSent(msg.refused);
      }
      if (msg.type === "material_processed" && materialAnalysesInFlight > 0) {
        materialAnalysesInFlight--;
        const read = sessionDocs.find(d => d.reading && d.name.slice(0, 200) === msg.filename);
        if (read) read.reading = false;
        if (read && msg.failed) { // the student does not have it, so it is not among the lesson's files
          URL.revokeObjectURL(read.url);
          sessionDocs.splice(sessionDocs.indexOf(read), 1);
          if (viewMaterialBtn) viewMaterialBtn.hidden = !sessionDocs.length;
        }
        if (msg.failed || msg.reason) {
          showProblem(msg.reason || `Couldn't read "${msg.filename}".`);
        } else if (materialAnalysesInFlight === 0) {
          showSessionToast(`Shared "${msg.filename}" with class`, "success");
          hideSessionToastIn(2800);
        }
        if (!msg.failed) {
          const doc = sessionDocs.find((d) => d.name === msg.filename) || sessionDocs[sessionDocs.length - 1];
          openDocViewer(doc);
        }
      }
      if (msg.type === "session_state" && msg.resumeToken) { resumeToken = msg.resumeToken; storeSessionForResume(); }
      if (msg.type === "session_handover") {
        // Gemini could not be reopened soon after the session was ready. That is a refusal, not an ordinary
        // handover: close, so onclose counts it and backs off like any other.
        if (stableTimer && !awaitingReflection && msg.reason?.startsWith("Gemini reopen failed")) {
          resumeToken = msg.resumeToken;
          sock.refused = true;
          sock.close();
        } else beginClientHandover(msg.resumeToken, msg.reason);
      }

      // Status
      if (msg.type === "info") { debugLog('info', msg.message || ''); setStatus(msg.message || "", "connected"); }
      if (msg.type === "error") { sock.refused = true; debugLog('error', msg.message || 'Unknown error'); lastError = msg.message; setStatus(msg.message, "error"); }
      // Server-pushed debug events
      if (msg.type === "debug") { debugLog(msg.level || 'info', msg.message || ''); }

      // Material processing progress (pre-session vision analysis)
      // Files are analysed in parallel, so only the count of 'done' frames is real progress.
      if (msg.type === "material_progress" && msg.total > 0) {
        if (msg.status === "done") setupFilesDone = Math.min(msg.total, setupFilesDone + 1);
        const loadingText = document.querySelector("#setup-loading .setup-loading-text");
        if (loadingText) {
          loadingText.textContent = msg.total === 1
            ? `Analyzing "${msg.filename}"…`
            : `Analyzing ${setupFilesDone} of ${msg.total} files…`;
        }
        // Only switch to a measured bar once a fraction actually exists: several files, at
        // least one finished. A single file is one vision call that reports nothing in
        // between, so the indeterminate sweep stays — it must never snap back to 0%.
        const bar = document.querySelector("#setup-loading .pk-progress");
        if (bar && msg.total > 1 && setupFilesDone > 0) {
          bar.classList.add("is-determinate");
          bar.style.setProperty("--pk-progress", Math.round((setupFilesDone / msg.total) * 100) + "%");
        }
      }

      // Teacher transcript: new teacher turn — close any open student entry first.
      if (msg.type === "teacher_transcript" && msg.text) {
        const before = unfinishedLine && unfinishedLine.line === msg.line ? unfinishedLine.text : "";
        unfinishedLine = { line: msg.line, text: (before + msg.text).slice(-8000) };
        lastWordsHeardAt = Date.now();
        resetIdleTimer();
        if (!currentTeacherEntry) {
          if (lastEntryOf.teacher && Date.now() - lastTeacherFinalizedAt < STALE_CHUNK_WINDOW_MS) {
            // The end of what was just closed (it lands after the pause is noticed): it goes on that line.
            appendToEntry(lastEntryOf.teacher, spaced(lastEntryOf.teacher, msg.text), { live: true });
            lastTeacherFinalizedAt = Date.now(); // the rest follows this piece, not the moment the line was closed
          } else {
            // Close student entry if AI was still mid-response when teacher started speaking
            if (currentStudentEntry) {
              const entry = currentStudentEntry;
              currentStudentEntry = null;
              lastStudentFinalizedAt = Date.now();
              if (entry.rawText.trim()) cleanupEntry(entry, false).catch(() => {});
            }
            currentTeacherEntry = lastEntryOf.teacher = addTranscriptEntry("You", "teacher");
            appendToEntry(currentTeacherEntry, msg.text, { live: true, predict: true });
          }
        } else {
          appendToEntry(currentTeacherEntry, msg.text, { live: true, predict: true });
        }
      }

      // Student transcript: new student turn — close any open teacher entry first.
      // Safety net: if transcript arrives while suppressAudio is stuck on (e.g.,
      // from a stale speech_start when no student audio was playing), clear it.
      // Transcript confirms the model is generating a NEW response.
      if (msg.type === "transcript" && msg.text) {
        typedUnanswered = 0;
        if (suppressAudio && !vadInSpeech) suppressAudio = false;
        const expectedSpeaker = "Student";

        if (!currentStudentEntry) {
          const last = lastEntryOf.student;
          if (last && Date.now() - lastStudentFinalizedAt < STALE_CHUNK_WINDOW_MS) {
            // The end of a closed reply, or a new one right behind it: either way the words are kept, on
            // that line. While nothing has come after it, the line is open again.
            last.rawText += spaced(last, "");
            lastStudentFinalizedAt = Date.now(); // the rest follows this piece, as above
            if (transcriptBody.lastElementChild === last.el) currentStudentEntry = last;
            else appendToEntry(last, msg.text, { live: true });
          } else {
            // Close teacher entry if it was left open
            if (currentTeacherEntry) {
              const entry = currentTeacherEntry;
              currentTeacherEntry = null;
              lastTeacherFinalizedAt = Date.now();
              if (entry.rawText.trim()) cleanupEntry(entry, false).catch(() => {});
            }
            currentStudentEntry = lastEntryOf.student = addTranscriptEntry(expectedSpeaker, "student");
          }
        }
        if (currentStudentEntry) appendToEntry(currentStudentEntry, msg.text, { live: true, predict: true });
      }

      // Solo turn complete
      if (msg.type === "turn_complete") {
        suppressAudio = false;
        const studentEntry = currentStudentEntry;
        if (studentEntry) lastStudentFinalizedAt = Date.now();
        currentStudentEntry = null;
        if (studentEntry && studentEntry.rawText.trim()) {
          cleanupEntry(studentEntry, false).catch(() => {});
        }
        audioChunksReceived = 0;
        setOrbState("listening");
        setStatus(turnStatus(), "connected");
      }

      // Emotion
      if (msg.type === "emotion" && SERVER_EMOTION_STATES.has(msg.state)) {
        setOrbState(msg.state);
      }

      // Audio (solo)
      if (msg.type === "audio" && msg.base64) {
        // In solo mode there's no student_speaking message to clear suppressAudio.
        // If teacher stopped talking (VAD silence) but speech_end hasn't fired yet,
        // clear suppressAudio so the response audio plays immediately.
        if (suppressAudio && !vadInSpeech) suppressAudio = false;
        const binary = atob(msg.base64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        await playPcm24k(bytes.buffer);
      }

      // Coaching tip
      if (msg.type === "coaching_tip" && msg.tip) {
        addCoachingTip(msg.tip);
      }

      // Reflection
      if (msg.type === "reflection" && msg.data) {
        awaitingReflection = false;
        disconnect(true);
        showReflection(msg.data);
      }

      // Vision refresh: server requests a full-page screenshot
      if (msg.type === "request_screenshot") {
        captureAndSendScreenshot();
      }
    } catch (_) {}
  };
}

// ── Controls ─────────────────────────────────────────────────────────────────
// A server that never answers, or a network that swallows everything, would keep a loading screen up for good.
// Giving up on the wait is not giving up on the lesson: what could be resumed still can.
for (const id of ["setupGiveUpBtn", "reflectionGiveUpBtn"]) {
  document.getElementById(id)?.addEventListener("click", () => {
    // A lesson still preparing has no token: what is stored is an earlier one, and nothing typed here is for it.
    storeSessionForResume(); // with the words heard since the last token
    const kept = loadStoredSession(), typed = typedLines(), mine = !!resumeToken;
    disconnect();
    if (!kept) return;
    try { sessionStorage.setItem(STORED_SESSION_KEY, JSON.stringify(kept)); } catch (_) {}
    keptForResume = true;
    if (mine) handoverQueue = typed; // sent if they resume, as after "Could not reconnect"
    else { transcriptBody.innerHTML = ""; transcriptContextHistory.length = 0; }
  });
}

startBtn.addEventListener("click", async () => {
  if (!customTopic?.value.trim()) return;
  playButtonSound("confirm");
  startBtn.disabled = true;
  await connect();
  startBtn.disabled = false;
});

stopBtn.addEventListener("click", () => {
  playButtonSound("end");
  endLesson();
});

document.getElementById("timeoutStayBtn")?.addEventListener("click", () => hideTimeoutModal());

function sendMediaState(state) {
  if (wsOpen()) ws.send(JSON.stringify({ type: "media_state", ...state })); // a handover re-sends it when it ends
}

const MIC_ASKED = "Mic off \u2014 allow the microphone, or type your answer.";
const turnStatus = () => micMuted ? "Mic off \u2014 type your answer."
  : micProcessor ? "Your turn \u2014 speak and pause when done."
  : mediaStarting === mediaGeneration ? MIC_ASKED : "Mic off \u2014 type your answer.";

muteBtn.addEventListener("click", () => {
  // In a lesson with no mic there is nothing to mute: the button tries to open one.
  const retry = sessionReady && !vadInSpeech && !micProcessor && (wsOpen() || handoverInProgress) && mediaStarting !== mediaGeneration;
  micMuted = retry ? false : !micMuted;
  muteBtn.innerHTML = micMuted
    ? '<span class="icon">&#x1F507;</span> Unmute'
    : '<span class="icon">&#x1F3A4;</span> Mute';
  muteBtn.classList.toggle("muted", micMuted);
  if (retry) reopenMic();
  else if (micMuted) {
    if (vadInSpeech) endTeacherTurn(); // or the server waits for the rest of the sentence
    setMicActive(false);
    vadInSpeech = false;
    vadSilenceCount = 0;
    vadPendingCount = 0;
    vadPendingFrames = [];
    resetSpeechDetection();
  } else {
    setMicActive(!!micStream?.getAudioTracks?.().length);
  }
  // Only the turn prompt follows the button: "Reconnecting\u2026" and errors stay.
  if (!retry && /^(Your turn|Mic off)/.test(statusText.said)) setStatus(turnStatus(), "connected");
});

camToggleBtn.addEventListener("click", async () => {
  if (cameraEnabled) {
    cameraEnabled = false;
    stopCamera();
    updateMediaLayout();
    sendMediaState({ camera: false });
  } else {
    try {
      cameraEnabled = true;
      updateMediaLayout(); // the PiP container must be visible before play()
      await startCamera();
      if (!cameraEnabled) return stopCamera(); // switched off again while the browser was asking
      sendMediaState({ camera: true });
    } catch (e) {
      if (e instanceof LeftScreen) return;
      cameraEnabled = false;
      updateMediaLayout();
      setStatus("Camera failed: " + e.message, "error");
    }
  }
});

let panelsBeforeBoard = null;
wbToggleBtn.addEventListener("click", () => {
  whiteboardEnabled = !whiteboardEnabled;
  if (whiteboardEnabled) {
    // In a narrow window the side panels leave the board about 80px, with no tool in reach.
    if (window.innerWidth <= 900) {   // portrait tablets too
      panelsBeforeBoard = [transcriptCollapsed, coachingCollapsed];
      transcriptCollapsed = coachingCollapsed = true; applyPanelWidths();
    }
    if (!whiteboardInited) initWhiteboard();
  } else {
    if (isWbFullscreenActive()) setWbFullscreen(false);
    if (panelsBeforeBoard) { [transcriptCollapsed, coachingCollapsed] = panelsBeforeBoard; panelsBeforeBoard = panelsBeforeFull = null; applyPanelWidths(); }
  }
  updateMediaLayout();
  sendMediaState({ whiteboard: whiteboardEnabled });
});

// iPad browsers cannot share the screen.
if (!navigator.mediaDevices?.getDisplayMedia) screenToggleBtn.style.display = "none";

screenToggleBtn.addEventListener("click", async () => {
  if (screenEnabled) {
    turnOffScreenShare();
    sendMediaState({ screen: false });
  } else {
    try {
      screenEnabled = true;
      updateMediaLayout(); // show the container before the stream starts
      await startScreenShare();
      if (!screenEnabled) return stopScreenShare(); // the lesson ended while the browser was asking
      startFrameSending();
      sendMediaState({ screen: true });
    } catch (e) {
      if (e instanceof LeftScreen) return;
      screenEnabled = false;
      updateMediaLayout();
      if (e.name !== "NotAllowedError") {
        setStatus("Screen share failed: " + e.message, "error");
      }
    }
  }
});

function sendChatMessage() {
  const text = chatInput.value.trim().replace(/\u2028/g, "\n");
  if (!text) return;
  if (!handoverInProgress && !wsOpen()) return;
  hideTimeoutModal();
  // Frames are only sent around speech, so a typed message brings its own picture of the board or screen.
  if (whiteboardEnabled || screenEnabled) captureAndSendScreenshot("video_frame");
  wsSend(JSON.stringify({ type: "text_input", text }));
  const entry = addTranscriptEntry("You (typed)", "teacher");
  entry.rawText = text;
  entry.textEl.textContent = text;
  entry.el.typed = text;
  followTranscript = true;
  transcriptBody.scrollTop = transcriptBody.scrollHeight;
  rememberTranscriptContext(entry.speaker, text);
  chatInput.value = "";
  chatInput.focus(); // after a click on Send, typing must land here, not on the M (mute) shortcut
  setOrbState("thinking");
}

chatSendBtn.addEventListener("click", sendChatMessage);
chatInput.addEventListener("keydown", e => { if (e.key === "Enter" && !e.isComposing && e.keyCode !== 229) sendChatMessage(); }); // an input method's Enter only picks a word
// A one-line box drops the line breaks of pasted code and table rows. It keeps U+2028, which is sent as one.
chatInput.addEventListener("paste", e => { const t = e.clipboardData?.getData("text/plain"); if (/[\r\n]/.test(t) && document.execCommand("insertText", false, t.replace(/\r\n?|\n/g, "\u2028"))) e.preventDefault(); });
// The box cuts a long paste at its maxlength without saying so.
chatInput.addEventListener("input", () => { if (chatInput.value.length >= 7999) { showProblem("Only the first 8,000 characters fit in a message. Upload longer notes as a file."); } });

// Keyboard shortcuts (when not typing)
document.addEventListener("keydown", e => {
  if (e.ctrlKey || e.metaKey || e.altKey) return; // Cmd+M minimises the window
  if (["INPUT", "TEXTAREA", "SELECT"].includes(e.target.tagName)) return;
  if (sessionScreen.style.display !== "flex") return;
  if (e.key === "m" || e.key === "M") { muteBtn.click(); e.preventDefault(); }
});

// ── Reflection screen controls ───────────────────────────────────────────────
teachAgainBtn.addEventListener("click", () => {
  reflectionScreen.style.display = "none";
  showSetup();
});

changeTopicBtn.addEventListener("click", () => {
  reflectionScreen.style.display = "none";
  if (reflectionLoadingScreen) reflectionLoadingScreen.classList.remove("visible");
  // A new topic starts clean ("Teach Again" is the button that keeps these).
  customTopic.value = materialsEl.value = "";
  uploadedFiles = [];
  renderFileList();
  disconnect();  // clean up ws, mic, playback before returning to setup
});

// ── Leaving a session ────────────────────────────────────────────────────────
// The logo and the labelled Back button both leave without a reflection, so nothing will
// settle the seed question; clear it here.

async function leaveSession() {
  if (keptForResume) return;
  // One tap on the logo would otherwise throw away a lesson: no reflection, and nothing to resume.
  // After a reload and Resume the lines are not on screen; the resume token still has them.
  const taught = Array.from(transcriptBody.children).some(e => e.children[0]?.className.includes("teacher"))
    || resumeToken?.logTail?.some(e => e.role === "teacher");
  if (taught) {
    const leave = await window.pokenConfirm({
      title: "Leave this lesson?",
      body: "You won't get a reflection, and you can't resume it. To keep it, stay and press End session.",
      confirmLabel: "Leave", danger: true, focusCancel: true,
    });
    if (!leave) return;
  }
  if (sessionScreen.style.display === "none") return; // it ended meanwhile, and its reflection is on screen
  window.pokenSeedQuestion = null;
  disconnect(true);
  showLanding();
}
sessionHomeBtn?.addEventListener("click", leaveSession);
document.getElementById("sessionBackBtn")?.addEventListener("click", leaveSession);

// ── Vision refresh ──────────────────────────────────────────────────────────
function captureAndSendScreenshot(type = "vision_screenshot") {
  if (!wsOpen()) return;
  const W = 1280, H = 720;
  const shotCanvas = document.createElement("canvas");
  shotCanvas.width = W;
  shotCanvas.height = H;
  const ctx = shotCanvas.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, W, H);

  const sources = [];
  const camEl = cameraPipFeed || cameraFeed;
  if (camEl?.srcObject)                 sources.push({ type: "camera", el: camEl });
  if (screenFeed?.srcObject)            sources.push({ type: "screen", el: screenFeed });
  if (whiteboardEnabled && whiteboardCanvas?.width > 0) sources.push({ type: "whiteboard", el: whiteboardCanvas });

  // Tile so every source gets as many pixels as possible (camera spans the top row of three).
  if (sources.length === 1) {
    try { ctx.drawImage(sources[0].el, 0, 0, W, H); } catch (_) {}
  } else if (sources.length === 2) {
    try { ctx.drawImage(sources[0].el, 0, 0, W / 2, H); } catch (_) {}
    try { ctx.drawImage(sources[1].el, W / 2, 0, W / 2, H); } catch (_) {}
  } else if (sources.length === 3) {
    const camIdx = sources.findIndex(s => s.type === "camera");
    const cam = camIdx >= 0 ? sources.splice(camIdx, 1)[0] : sources.shift();
    try { ctx.drawImage(cam.el, 0, 0, W, H / 2); } catch (_) {}
    try { ctx.drawImage(sources[0].el, 0, H / 2, W / 2, H / 2); } catch (_) {}
    try { ctx.drawImage(sources[1].el, W / 2, H / 2, W / 2, H / 2); } catch (_) {}
  }

  // Label the tiles so the model knows which source is which. The three-source branch has
  // spliced the camera out, so it is labelled with these two-tile positions too.
  if (sources.length === 2) {
    ctx.font = "bold 16px Inter, sans-serif";
    ctx.fillStyle = "rgba(0,0,0,0.6)";
    ctx.strokeStyle = "#fff";
    ctx.lineWidth = 3;
    [[8, 24], [W / 2 + 8, 24]].forEach(([x, y], i) => {
      const label = sources[i].type.charAt(0).toUpperCase() + sources[i].type.slice(1);
      ctx.strokeText(label, x, y);
      ctx.fillText(label, x, y);
    });
  }

  const base64 = shotCanvas.toDataURL("image/jpeg", 0.7).split(",")[1];
  try { ws.send(JSON.stringify({ type, base64 })); } catch (_) {}
}

// learn.js registers its own restorer when it loads, and it loads after this file.
window.addEventListener("DOMContentLoaded", restoreScreenAfterSignIn);
