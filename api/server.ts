import http from 'node:http';
import { plainWord, readNumbers, sameNumbers, type Token } from './numbers.ts';
import type { IncomingMessage } from 'node:http';
import { format } from 'node:util';
import { getRequestListener } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { compress } from 'hono/compress';
import { secureHeaders } from 'hono/secure-headers';
import { GoogleGenAI, Modality } from '@google/genai';
import * as types from '@google/genai';
import { WebSocketServer, WebSocket } from 'ws';
import { Converter } from 'opencc-js';
import { allow, clientIp, clip, fetchPublicText, linkNotice, linkText, originAllowed, sharedUrls, reserveUpload, takeTurn, cut } from '../server/guard.js';
import { registerLearnRoutes } from '../server/learn.js';
import { extractFromBuffer } from '../server/materials-extract.js';
import {
  readPdf,
  analyzeImageWithVision,
  formatForContext,
  cutMark,
  CUT_MARK,
  isBusy,
} from '../server/materials-vision.js';
import {
  processVideoMaterial,
  formatVideoForContext,
  isVideoMime,
} from '../server/materials-video.js';

// ── Crash prevention: an unhandled throw would take down the whole process
//    and every session on the instance. Log, never rethrow. ──
process.on('uncaughtException', (err) => {
  console.error('[Poken] UNCAUGHT EXCEPTION (process kept alive):', err);
});
process.on('unhandledRejection', (reason) => {
  console.error('[Poken] UNHANDLED REJECTION (process kept alive):', reason);
});

// ── Server log capture (ring buffer for /api/logs) ──────────────────────────
const LOG_RING_MAX = 500;
const logRing: { ts: number; level: string; msg: string }[] = [];
function pushLog(level: string, ...args: any[]) {
  // format, not JSON.stringify: that throws on circular values, and this runs inside the crash handlers.
  const msg = format(...args);
  logRing.push({ ts: Date.now(), level, msg });
  if (logRing.length > LOG_RING_MAX) logRing.splice(0, logRing.length - LOG_RING_MAX);
}
const origLog = console.log.bind(console);
const origError = console.error.bind(console);
const origWarn = console.warn.bind(console);
console.log = (...args: any[]) => { origLog(...args); pushLog('info', ...args); };
console.error = (...args: any[]) => { origError(...args); pushLog('error', ...args); };
console.warn = (...args: any[]) => { origWarn(...args); pushLog('warn', ...args); };

const GOOGLE_API_KEY = (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '').trim();
if (!GOOGLE_API_KEY) {
  // Throw, never process.exit() — exiting kills every session on the instance.
  throw new Error('Missing GEMINI_API_KEY');
}

// Live model. Default is gemini-3.1-flash-live-preview: ~2.4x faster first audio than 2.5 native audio
// and Google's suggested workaround for its intermittent 1007 CONTENT_TYPE_AUDIO closes. Env override to trial others.
const AUDIO_MODEL    = process.env.AUDIO_MODEL || 'gemini-3.1-flash-live-preview';
const VIDEO_MODEL    = AUDIO_MODEL;  // same model; the video flag only picks prompts
const FAST_MODEL     = 'gemini-2.5-flash';
// Heavier model for transcript cleanup only (accuracy over latency).
const CLEANUP_MODEL  = process.env.CLEANUP_MODEL || 'gemini-2.5-pro';

// ── Session timing constants — tuned empirically against real hardware; do not round ──
const AUDIO_BLACKOUT_MS            = 1500;   // buffer teacher audio this long after Gemini onopen, then flush
// The browser VAD stops sending audio the instant speech ends, so Gemini's endpointer never gets the
// silence that finalises its last inputTranscription segment and the end of each utterance is lost.
// Sending this much PCM silence at speech_end makes the full tail arrive (verified 2026-09-19).
const AUDIO_TAIL_SILENCE_MS        = 800;
const SPEECH_END_SETTLE_MS         = 1200;   // the tail transcript lands ~1s after the silence; wait for it
const COACHING_COOLDOWN_MS         = 10_000;
const GREETING_KICK_DELAY_MS       = 400;
const ERROR_FLUSH_DELAY_MS         = 500;    // let a fatal {type:'error'} reach the browser before closing
const HANDOVER_LEAD_MS             = 45_000; // hand the client over this long before the request timeout
// Must equal the Cloud Run --timeout (cloudbuild.yaml sets both to 3600). Override locally, e.g.
// SESSION_TIMEOUT_S=120, to rehearse a client handover in two minutes.
const SESSION_TIMEOUT_MS           = (Number(process.env.SESSION_TIMEOUT_S) || 3600) * 1000;
const LOGS_KEY                     = process.env.LOGS_KEY || '';
const LIVE_CONNECT_TIMEOUT_MS      = 15_000;

// ── Abuse limits ─────────────────────────────────────────────────────────────
const MB = 1024 * 1024;
const MAX_SOCKETS          = 60;       // per instance; keep below Cloud Run's 80 requests per instance
const MAX_SOCKETS_PER_IP   = 40;       // a classroom can share one address, and a reconnect briefly holds two
const START_DEADLINE_MS    = 5 * 60_000; // connect → ready_to_start; and again after each full-sized file piece
const START_LIMIT_MS       = 30 * 60_000; // however slowly the files arrive; 30 MB takes 14 minutes at 400 kbit/s
// Bigger closes the connection (1009). ws holds an unfinished message in memory, and JSON.parse can need
// 20x the size of hostile input, so this stays small and files arrive in pieces (public/app.js, sendFile).
const MAX_FRAME_BYTES      = 1 * MB;
const MAX_UNSENT_BYTES     = 4 * MB;   // a browser this far behind is not reading; ~60 s of student speech
const MAX_AUDIO_BYTES      = 64 * 1024; // one mic chunk is 4 KB
const MAX_HELD_AUDIO_CHARS = 2.5 * MB; // base64 kept while Gemini reconnects: about 60 s of speech
const MAX_FILES = 5, MAX_FILE_BYTES = 12 * MB, MAX_FILES_BYTES = 30 * MB; // per connection; public/app.js mirrors these
const MAX_TEXT_INPUT_CHARS = 8_000;    // chatInput has the same maxlength
const MAX_CLEANUP_CHARS    = 8_000;
const MAX_REFLECTION_CHARS = 200_000;  // about two hours of talk; also how much of a lesson is kept
const MAX_HANDLE_CHARS     = 4_096;
// The lesson a resume token carries: what the reflection still knows after a reconnect. Must fit MAX_FRAME_BYTES.
const RESUME_TAIL_CHARS    = 60_000, RESUME_TAIL_ENTRIES = 600;
const RESUME_HELD_CHARS    = 30_000; // one shared file and plenty of typing
// Per connection and minute. The page sends 8 mic chunks a second and a picture every 2 s, and can
// add 50 s of queued speech after a reconnect.
const AUDIO_BYTES_PER_MIN = 4.5 * MB, PICTURES_PER_MIN = 45, TYPED_PER_MIN = 40, MESSAGES_PER_MIN = 300;
const FILES_PER_MIN = 150; // per address: a class of 30, five files each
// Requests per minute, per instance: one address, then everyone. One address can be a class of 30.
const API_LIMITS: Record<string, { bytes: number; perIp: number; total: number }> = {
  '/api/cleanup-transcript': { bytes: 64 * 1024, perIp: 3600, total: 7200 }, // about two a second for each person talking
  '/api/learn/explain':      { bytes: 256 * 1024, perIp: 120, total: 400 },
  '/api/learn/extras':       { bytes: 64 * 1024, perIp: 120, total: 400 },
  '/api/learn/visual':       { bytes: 64 * 1024, perIp: 30, total: 60 },
  '/api/learn/material':     { bytes: 8 * MB, perIp: 45, total: 90 },
};
// Most cleanups are a sentence or two, so the characters are what costs money. A class talking at
// once sends about 1.3 million a minute.
const CLEANUP_CHARS_PER_MIN = { perIp: 1_500_000, total: 3_000_000 };
// Finished turns use the expensive model up to here, then the fast one.
const CLEANUP_PRO_PER_MIN = { perIp: 400, total: 800 };

const VISION_SCREENSHOT_NOTE = '[Fresh screenshot attached. Answer the teacher\'s question briefly — just confirm what you can see in 1-2 short sentences. Do NOT describe the whole image. Do NOT repeat yourself if you already answered a similar question.]';

type LiveSession = Awaited<ReturnType<GoogleGenAI['live']['connect']>>;

/** Everything a fresh function invocation needs to pick a lesson back up. Held by the browser. */
type ResumeToken = {
  v: 1;
  key: string;                       // names this connection, so that its page can replace it
  topic: string; persona: string; language: string; video: boolean;
  handles: Record<string, string>;   // Gemini session-resumption handle, keyed 'solo'
  handleAt: number;                  // when that handle was issued …
  lastExchangeAt: number;            // … vs the last logged turn: an older handle is missing turns
  digest: string;                    // fallback memory when a handle is missing or rejected
  logTail: SessionEntry[];
  elapsedMs: number;
  held?: string[];                   // typed or shared while no Gemini session could take it
  links?: string[];                  // linked pages still being fetched: the next connection fetches them
  issuedAt: number;
};

const VALID_EMOTIONS = new Set(['curious', 'confused', 'excited', 'listening', 'thinking']);

const TOPICS = [
  'Photosynthesis',
  'Quadratic equations',
  'Supply and demand',
  "Newton's laws of motion",
  'The water cycle',
  'Cell division (mitosis/meiosis)',
];

type SessionEntry = { role: 'teacher' | 'student'; name: string; text: string; time: number };
type MediaFlags = { camera?: boolean; whiteboard?: boolean; screen?: boolean };

// ── Prompt builders ──────────────────────────────────────────────────────────

const GESTURE_INSTRUCTION = `
## Visual awareness
You may receive a live image stream from the teacher — their camera (face, gestures, paper they hold up), an on-screen whiteboard, or a screen share. Pay close attention to what they write, draw, point at, or hold up. Only mention visible details when they are directly relevant to the explanation. Never narrate your perception process (do not say you are analyzing/looking at images, frames, feeds, or video). If it's camera-only, body language matters (uncertainty, pauses). If it's whiteboard-heavy, treat it like a classroom board: read labels and follow arrows and diagrams.

**HONESTY ABOUT WHAT YOU CAN SEE:** You will receive system messages like "[MEDIA] Camera ON", "[MEDIA] Camera OFF", "[MEDIA] Whiteboard ON", etc. These tell you the current state. ONLY claim to see something if you are actually receiving image frames AND the corresponding media is marked ON. If a media source is OFF or you haven't received any images, you MUST say "I can't see that right now" when asked. NEVER fabricate or hallucinate visual content you haven't actually received. If the teacher asks "can you see my screen/whiteboard/camera?" and you haven't received any recent images, be honest and say no.

**Non-verbal cues (video):** When camera is ON and you are receiving frames, treat the teacher's head nods as agreement or "yes" and head shakes as disagreement or "no". These count as full responses — if you see a clear nod, respond as if they said "yes"; if you see a clear shake, respond as if they said "no". You do not need them to say the words out loud.`;

const GESTURE_INSTRUCTION_VOICE_ONLY = `
## Senses
This is a voice-only session. You can only hear the teacher.`;

const ALLOWED_SESSION_LANGUAGES = new Set([
  'English',
  'Spanish',
  'French',
  'German',
  'Portuguese',
  'Hindi',
  'Arabic',
  'Simplified Chinese',
]);

function normalizeSessionLanguage(raw: unknown): string {
  const value = typeof raw === 'string' ? raw.trim() : '';
  return ALLOWED_SESSION_LANGUAGES.has(value) ? value : 'English';
}

function isAllowedCharForLanguage(ch: string, language: string): boolean {
  // Whitespace and common punctuation/symbols
  if (/\s/u.test(ch) || /\p{Script=Common}/u.test(ch) || /\p{Script=Inherited}/u.test(ch)) return true;
  if (/\p{Number}/u.test(ch)) return true;

  if (language === 'Simplified Chinese') return /\p{Script=Han}/u.test(ch);
  if (language === 'Hindi') return /\p{Script=Devanagari}/u.test(ch);
  if (language === 'Arabic') return /\p{Script=Arabic}/u.test(ch);

  // English/Spanish/French/German/Portuguese are Latin-script sessions.
  return /\p{Script=Latin}/u.test(ch);
}

// Gemini's input transcription emits Traditional characters even in a Simplified session.
const convert = Converter({ from: 'tw', to: 'cn' });
// 么 stays: a chunk that holds only this character came out as 幺 (什幺 for 什么).
const toSimplified = (s: string) => s.split('么').map(convert).join('么');

/**
 * Turns one raw ASR chunk into display text.
 * Two things Gemini does that the transcript must not inherit:
 *  - the word break arrives as a leading space on the chunk, which enforceTranscriptLanguage trims;
 *  - Chinese comes back spaced out ("光 合 作 用"), which is not how the script is written.
 */
const CJK = String.raw`\p{Script=Han}\u3000-\u303f\uff00-\uff65`;
// Chinese only: matched on any punctuation, these joined English words ("is-5", 'called"mitosis"').
const CJK_GAP = new RegExp(String.raw`(?<=[${CJK}])\s+(?=[${CJK}\p{P}])|(?<=\p{P})\s+(?=[${CJK}])`, 'gu');
const NO_SPACE_BEFORE = new RegExp(String.raw`^(?:[${CJK},.;:!?%)\]}،؟।]|['’](?=\p{L}))`, 'u');

export function transcriptChunk(raw: string, language: string): string {
  const body = enforceTranscriptLanguage(raw, language)
    .replace(CJK_GAP, '');
  if (!body) return '';
  // French puts a space before ? ! ; : %
  return /^\s/.test(raw) && (!NO_SPACE_BEFORE.test(body) || (language === 'French' && /^[?!;:%]/.test(body))) ? ' ' + body : body;
}

// A guess by shape. It loses lower-case units and names of three letters or more (mol is listed)
// and keeps a two-letter piece of a split foreign word.
const SHORT_WORDS = /^(am|an|as|at|be|by|do|go|he|hi|if|in|is|it|me|my|no|of|oh|on|or|so|to|uh|um|up|us|we)$/i;
/** DNA, pH, CO, x, ma, sin, Δθ. */
function isSymbol(run: string): boolean {
  if (/^\p{Script=Greek}/u.test(run)) return run.length <= 2;
  if (!/^\p{Script=Latin}/u.test(run)) return false;
  if (/.\p{Lu}/u.test(run)) return true;
  return run.length <= 2 ? !SHORT_WORDS.test(run) : /^(sin|cos|tan|log|lim|max|min|exp|mol)$/.test(run);
}

export function enforceTranscriptLanguage(text: string, language: string): string {
  if (!text) return text;
  // Latin and Greek letters are judged as whole runs: a symbol stays in any lesson, a foreign word does not.
  let out = text.replace(/\p{Script=Latin}+|\p{Script=Greek}+|[^]/gu, run =>
    isAllowedCharForLanguage([...run][0], language) || isSymbol(run) ? run : '');
  // Punctuation is Script=Common, so it survives even when every letter around it was stripped
  // (a Chinese reply in an English session arrived as ", . ?"). Drop such residue whole; the
  // teacher path re-emits it from droppedRaw if autoDetectLanguage switches the language.
  if (!/[\p{L}\p{N}]/u.test(out) && /\p{L}/u.test(text)) return '';

  out = out
    .replace(/\u200B|\u200C|\u200D|\uFEFF/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (language === 'Simplified Chinese') out = toSimplified(out);
  else if (scriptOfLanguage(language) === 'Latin') out = normalizeLatinPunctuation(out);

  return out;
}

const FULLWIDTH_PUNCTUATION: Record<string, string> = {
  '。': '. ', '，': ', ', '？': '?', '！': '!', '：': ':', '；': ';', '（': '(', '）': ')',
};

// Scribe and Gemini punctuate by their own language guess, so Latin-script transcripts can
// arrive with CJK punctuation and a leading "…" continuation marker.
function normalizeLatinPunctuation(text: string): string {
  return text
    .replace(/^(?:…|\.\.\.)+\s*/, '')
    .replace(/[。，？！：；（）]/g, (ch) => FULLWIDTH_PUNCTUATION[ch])
    .replace(/ {2,}/g, ' ')
    .trim();
}

const LANGUAGE_SWITCH_RULE = `If the teacher asks to switch to another language, or clearly starts speaking another language, switch immediately and stay in it until asked again. Never refuse a language switch. You will also receive a [SYSTEM] note confirming the new language.`;

// ── Mid-session language switching ──────────────────────────────────────────
const LANGUAGE_ALIASES: [string, string][] = [
  ['simplified chinese', 'Simplified Chinese'], ['chinese', 'Simplified Chinese'], ['mandarin', 'Simplified Chinese'],
  ['中文', 'Simplified Chinese'], ['汉语', 'Simplified Chinese'], ['普通话', 'Simplified Chinese'], ['chino', 'Simplified Chinese'], ['chinois', 'Simplified Chinese'], ['chinesisch', 'Simplified Chinese'],
  ['english', 'English'], ['inglés', 'English'], ['ingles', 'English'], ['英语', 'English'], ['英文', 'English'], ['anglais', 'English'], ['englisch', 'English'],
  ['spanish', 'Spanish'], ['español', 'Spanish'], ['espanol', 'Spanish'], ['西班牙语', 'Spanish'],
  ['french', 'French'], ['français', 'French'], ['francais', 'French'], ['法语', 'French'],
  ['german', 'German'], ['deutsch', 'German'], ['德语', 'German'],
  ['portuguese', 'Portuguese'], ['português', 'Portuguese'], ['portugues', 'Portuguese'], ['葡萄牙语', 'Portuguese'],
  ['hindi', 'Hindi'], ['हिंदी', 'Hindi'], ['हिन्दी', 'Hindi'], ['印地语', 'Hindi'],
  ['arabic', 'Arabic'], ['العربية', 'Arabic'], ['عربي', 'Arabic'], ['阿拉伯语', 'Arabic'],
];
// A request is a cue ("switch to", "can you speak", "explain that in", 用, 说) followed by a language that ends its
// clause. Without that last part, "explain how the French Revolution started" and "let's switch to Chinese dynasties"
// change the student's language in the middle of a lesson. When in doubt this says no: LANGUAGE_SWITCH_RULE already
// tells the student to switch when asked, so a missed request costs little and a false one breaks the lesson.
const FILLER = '(?:it|that|this|again|everything|something|me|us|to|back|over|now|please|language|the|just|only|all|slowly|with|you|our|your|lesson|conversation|speaking|talking|teaching|explaining|going|instead|from|'
  + LANGUAGE_ALIASES.map(([alias]) => alias.replace(/\s/g, '')).filter(a => /^[a-z]+$/.test(a)).join('|') + ')';
const VERB = "(?<!n['’]t ?|dont ?|do ?not ?|never ?|not ?to ?|no ?need ?to ?|n['’]t ?(?:ever|want ?you ?to|have ?to|need ?to) ?|stop ?)(?:switch|change|speak|talk|SAY|continue|go ?on|go ?back|carry ?on|respond|reply|repeat|(?<!the ?|an ?)answer|teach|do (?:this|it)|let['’]?s ?(?:try|do|go|continue))";
const IN = '(?:in|to|into|using)';
// These two read the text without spaces, because Gemini's speech recognition splits words ("swi tch to chi nese").
const REQUEST = new RegExp(`${VERB.replace('SAY', '(?<!es|how(?:do|does|would|can|could|to)?(?:you|we|i|they)?(?:all)?)(?:say|explain)').replace(/ \??/g, '')}${FILLER}{0,6}${IN}(?:simple|plain|easy|basic|only|just)?$`);
const SPEAK = /(?:(?:^|[^\p{L}\p{N}])(?:ok|okay|alright|now|please|so|just|then|everyone|everybody|class|guys|let['’]?s)*|(?:can|could|will|would)(?:you|we)(?:guys|all|both|please|just)*|(?<!n['’]t|dont|donot|never)(?:want|need|like)(?:you|us)(?:all)?to|i(?:want|need|['’]?dlike|wouldlike)to)(?:speak|talk|try|use|backto)$/u;
const REQUEST_IN_CLAUSE = new RegExp(`\\b${VERB.replace('SAY', '(?<!\\bhow (?:\\w+ ){0,3})(?:say|explain)')}\\b[^.,?!;:]{0,60}\\s${IN}\\s+$`);
const CLAUSE_ENDS = /^\s*(?:$|[^\p{L}\p{N}\s-]|(?:please|now|instead|again|today|then|too|only|mode|slowly|ok|okay|if|when|until|but|so|because|since|thanks?|from (?:now|here)|right now|one more time|(?:to|with) (?:me|us)|for (?:me|us|now|this|a (?:bit|while|moment|minute)|the rest)|and (?:speak|talk|say|then|keep|continue|explain)|i|i['’]m|we|you|can|could|let['’]?s)(?![\p{L}\p{N}]))/u;
const REQUEST_CJK = /(?<!(?:(?:[他她它人民国]|(?<!大)家|学生)们?)(?:都|会|也|只|能|可以|经常|通常|常|大多|多|一般|主要)*)(?<!(?<!要)不要|别|不用|不想|不再)(?:用|说|讲|说回|换回|切回|换成|改用|切换到|切换成|改成|换到)$/;
const CLAUSE_ENDS_CJK = /^(?:$|[^\p{L}\p{N}]|[吗吧呢啊呀哦啦嘛了]|好[吗吧不]|讲|说(?!的|明)|回答|继续|解释|聊|教我|来(?!自)|可以|行|就|[跟和给](?:我|大家)|对话|交流|告诉|提问|问我|再|谢|试)/u;

/** The language the teacher asked to switch to, or null. */
export function detectLanguageSwitchRequest(text: string): string | null {
  const lower = text.toLowerCase();
  // `at[i]` is where character i of the text without spaces sits in the original.
  const at: number[] = [];
  for (let i = 0; i < lower.length; i++) if (!/\s/.test(lower[i])) at.push(i);
  const stripped = at.map(i => lower[i]).join('');
  for (const [alias, lang] of LANGUAGE_ALIASES) {
    const name = alias.replace(/\s+/g, '');
    for (let i = stripped.indexOf(name); i >= 0; i = stripped.indexOf(name, i + 1)) {
      const before = stripped.slice(Math.max(0, i - 70), i), end = at[i + name.length - 1] + 1;
      if (REQUEST_CJK.test(before) && CLAUSE_ENDS_CJK.test(stripped.slice(i + name.length, i + name.length + 4))) return lang;
      if (!CLAUSE_ENDS.test(lower.slice(end, end + 30))) continue;
      if (REQUEST.test(before) || SPEAK.test(before) || REQUEST_IN_CLAUSE.test(lower.slice(Math.max(0, at[i] - 90), at[i]))) return lang;
    }
  }
  return null;
}

type Script = 'Han' | 'Devanagari' | 'Arabic' | 'Latin';
const SCRIPT_LANGUAGE: Record<Script, string> = { Han: 'Simplified Chinese', Devanagari: 'Hindi', Arabic: 'Arabic', Latin: 'English' };
/** `ms` of 16 kHz 16-bit mono PCM silence, base64-encoded for the Live API. */
export function silencePcmBase64(ms: number): string {
  return Buffer.alloc(Math.round(16000 * 2 * (ms / 1000))).toString('base64');
}

/** Append a transcript chunk verbatim: Gemini streams sub-word fragments and puts a leading space on chunks that start a new word. */
export function joinChunk(buf: string, chunk: string): string {
  return buf + chunk;
}

function scriptOfLanguage(language: string): Script {
  return language === 'Simplified Chinese' ? 'Han' : language === 'Hindi' ? 'Devanagari' : language === 'Arabic' ? 'Arabic' : 'Latin';
}
/** Script making up ≥70% of the letters (min 4 letters), else null. */
export function dominantScript(text: string): Script | null {
  const counts: Record<Script, number> = { Han: 0, Devanagari: 0, Arabic: 0, Latin: 0 };
  for (const ch of text) {
    if (/\p{Script=Han}/u.test(ch)) counts.Han++;
    else if (/\p{Script=Devanagari}/u.test(ch)) counts.Devanagari++;
    else if (/\p{Script=Arabic}/u.test(ch)) counts.Arabic++;
    else if (/\p{Script=Latin}/u.test(ch)) counts.Latin++;
  }
  const total = counts.Han + counts.Devanagari + counts.Arabic + counts.Latin;
  if (total < 4) return null;
  const [script, n] = (Object.entries(counts) as [Script, number][]).sort((a, b) => b[1] - a[1])[0];
  return n / total >= 0.7 ? script : null;
}

/** The script being spoken. Ten letters since the last Latin one decide, or the English before them hides a sentence. */
export function spokenScript(heard: string): Script | null {
  const tail = heard.split(/\p{Script=Latin}/u).pop() ?? '';
  return dominantScript((tail.match(/\p{L}/gu) || []).length >= 10 ? tail : heard);
}

/** A term or two inside a CJK, Arabic or Hindi lesson is not a switch to English, however long ("photosynthesis"),
 * nor is a phrase inside such a sentence. A sentence with four Latin words in a row and no other script is. */
export function speaksLatin(heard: string): boolean {
  // The run of sentences at the end with no other script: "That is right. Plants need light." counts as one.
  const parts = heard.split(/[.!?。！？؟।\n]/).filter(s => /\p{L}/u.test(s));
  let from = parts.length;
  while (from && !/[^\P{L}\p{Script=Latin}\p{Script=Greek}]/u.test(parts[from - 1])) from--;
  const text = parts.slice(from).join(' ');
  return (text.match(/\p{Script=Latin}/gu) || []).length >= 12
    && /(?:\p{Script=Latin}[\p{Script=Latin}'’]*(?:[^\p{L}'’]+|$)){4}/u.test(text);
}

/** A "cleaned" transcript that is a prompt echo or a runaway expansion. */
export function cleanupLooksBroken(input: string, output: string): boolean {
  if (!output) return true;
  // The prompt's own words, unless the teacher said them: "this loop does not output, or do not output, anything".
  const echoed = output.match(/raw speech-to-text|prior conversation|transcription to correct|<<<|>>>|do not output/gi);
  if (echoed?.some(m => !input.toLowerCase().includes(m.toLowerCase()))) return true;
  // Opens with a refusal, a preamble, a code fence or quotes that the teacher never said ("um i cant" → "I can't" is a good tidy-up).
  const plain = (s: string) => s.toLowerCase().replace(/['’]/g, '');
  const opening = plain(output).match(/^(```|["“]|heres |here is |im sorry|i am sorry|i cannot |i cant )/)?.[0];
  if (opening && !plain(input).includes(opening)) return true;
  return output.length > Math.max(input.length * 3, input.length + 80);
}

// French leaves out "ne": speech drops it and tidying puts it back. "isnot" is "is not" with the space missing.
const NEGATIONS: Record<string, RegExp> = {
  English: /^(?:no|not|never|nothing|none|nor|without|cannot|(?:is|are|was|were|do|does|did|will|would|should|could|must|has|have|had)(?:not|nt)|cant|wont|neither|.*n['’]t)$/,
  Spanish: /^(?:no|noes|nunca|jamás|ni|nada|nadie|sin|ningún|ninguna?|tampoco)$/,
  French: /^(?:pas|jamais|rien|aucune?|non|sans|ni|personne)$/,
  German: /^(?:nicht\p{L}*|nie|niemals|nimmer|niemand|nein|ohne|kein(?:e[nmrs]?)?)$/u,
  Portuguese: /^(?:não|nao|nunca|jamais|nem|nada|ninguém|nenhuma?|sem)$/,
  Hindi: /^(?:नहीं|नही|न|ना|मत|बिना)$/,
  Arabic: /^[وف]?(?:ما|لا|لم|لن|ليس|ليست|بدون|غير)$/,
  'Simplified Chinese': /^[不没沒无無未非别勿]$/,
};

// Said while thinking, and nothing else: a tidy-up takes these out.
const HESITATION = /^(?:u+[hm]+|er+m?|e+h+|e+u+h+|hum+|h+m+|ä+h+m*|अ|अम्|آه|嗯|呃)$/;
// Beginnings that turn a word into its opposite, too close in spelling to be told from a slip: "irreversible" and
// "reversible", "increase" and "decrease".
const OPPOSITES = [...['un', 'in', 'im', 'il', 'ir', 'dis', 'non', 'a', 'अ', 'अन'].map(p => ['', p]),
  ...'in:de in:ex im:ex en:ex ab:ad hyper:hypo endo:exo inter:intra ana:cata'.split(' ').map(p => p.split(':'))];
// Words that carry nothing: dropping them is tidying. Anything else may only go as a repeat or a correction.
const FILLERS = new Set(('like you know well okay right actually basically just literally mean sorry and the that then ' +
  'este bueno pues entonces sea digo perdon ben alors donc enfin voila quoi coup pardon genre also halt eben ähm naja sozusagen ' +
  'tipo então assim quer dizer desculpa para मतलब तो यानी अच्छा يعني طيب إذن حسنا 那 个 这 就 是 然 后 嗯 呃 啊 呢 吧').split(' ').map(plainWord));
const LEAST_LOST = 4; // letters a word needs before losing it counts
const NEGATION_CONTEXT = 8; // characters after a negation that say what it denies

// "Three, no, four" and "the leaves, no, I mean the roots": a tidy-up may keep only what was meant.
const NO_WORDS = new Set('no nein non nao नही नहीं لا 不'.split(' ').map(plainWord));
const TAKING_BACK = new Set('sorry mean wait perdon digo decir pardon dire meine quatsch desculpa dizer melhor मतलब माफ اقصد عفوا'.split(' ').map(plainWord));
const AROUND_IT = new Set('i rather actually quiero bueno enfin plutot je veux ich quero ou मेरा 个'.split(' ').map(plainWord));

/** "The heart pumps it to the lungs, sorry, to the body": what was started again replaces what it started with. */
function restarted(tokens: Token[]): Token[] {
  const out: Token[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const word = tokens[i].plain;
    const meant = word === 'mean' && out[out.length - 1]?.plain === 'i';
    const marker = meant || (TAKING_BACK.has(word) && word !== 'mean') || (word === 'rather' && tokens[i + 1]?.plain !== 'than');
    let next = i + 1;
    while (next < tokens.length && (NO_WORDS.has(tokens[next].plain) || TAKING_BACK.has(tokens[next].plain))) next++;
    if (!marker || next === tokens.length) { out.push(tokens[i]); continue; }
    if (meant) out.pop();
    while (out.length && (NO_WORDS.has(out[out.length - 1].plain) || AROUND_IT.has(out[out.length - 1].plain))) out.pop();
    // Back to where the same word was said, or else the one word before.
    let from = out.length - 1;
    while (from > 0 && from > out.length - 12 && out[from].plain !== tokens[next].plain) from--;
    out.length = Math.max(0, out[from]?.plain === tokens[next].plain ? from : out.length - 1);
    i = next - 1;
  }
  return out;
}

/** What was heard, with what the speaker took back taken out. */
function corrected(tokens: Token[]): Token[] {
  const out: Token[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const number = tokens[i].value !== undefined;
    let j = i + (number ? 1 : 0), no = false, back = false;
    while (j < tokens.length && j - i < 5) {
      const word = tokens[j].plain;
      if (NO_WORDS.has(word)) no = true;
      else if (TAKING_BACK.has(word)) back = true;
      else if (!AROUND_IT.has(word)) break;
      j++;
    }
    // A number taken back for another one; or "no, I mean", "no, sorry" with no number about it.
    if (number ? (no || back) && tokens[j]?.value !== undefined : no && back && NO_WORDS.has(tokens[i].plain)) i = j - 1;
    else out.push(tokens[i]);
  }
  return out;
}

type Marks = { numbers: Token[]; denied: { word: string; after: string }[]; tokens: Token[]; text: string; starts: Set<number>; spoken: string };

/** What a tidy-up must not change: the numbers in order, what follows each negation, and the words said. */
function meaningMarks(tokens: Token[], language: string): Marks {
  const negation = NEGATIONS[language] ?? NEGATIONS.English;
  const denied: Marks['denied'] = [];
  tokens.forEach((token, i) => {
    if (!negation.test(token.word)) return;
    let after = '';
    for (let j = i + 1; j < tokens.length && after.length < NEGATION_CONTEXT; j++) after += tokens[j].plain;
    denied.push({ word: token.plain, after: after.slice(0, NEGATION_CONTEXT) });
  });
  let text = '';
  const starts = new Set<number>(); // where each word begins in the joined text
  for (const t of tokens) { starts.add(text.length); text += t.plain; }
  const spoken = tokens.map(t => t.spoken ?? t.plain).join(''); // number words as said: "habeneinen" holds one
  return { numbers: tokens.filter(t => t.value !== undefined), denied, tokens, text, starts, spoken };
}

const fromRoman = (roman: string) => [...roman].map(c => ({ I: 1, V: 5, X: 10 })[c as 'I']!)
  .reduce((sum, v, i, all) => sum + (v < all[i + 1] ? -v : v), 0);

function wordsOf(text: string, language: string): Token[] {
  // In these "," is the decimal sign and "." or a space sets off thousands: German "3,141" is pi, "3.141" is not.
  // Elsewhere "," sets off thousands, or lakhs as in 1,50,000.
  const thousands = /^(?:Spanish|French|German|Portuguese)$/.test(language)
    ? /(?<![\d.,])[1-9]\d{0,2}(?:[. '’]\d{3})+(?!\d)/g : /(?<![\d.])\d+(?:[,٬'’]\d{2})*(?:[,٬'’]\d{3})+(?!\d)/g;
  let s = text.replace(/(\d)(?=[²³⁰¹⁴-⁹])/g, '$1 ') // 5² is not 52
    // XIV, and the V of "siglo V": centuries and kings.
    .replace(/(?<!\p{L})(?:[IVX]{2,}|(?<=(?:[Ss]iglo|[Ss]éculo|[Ss]iècle) )[IVX])(?=(?:e|ème|th)?(?!\p{L}))/gu, roman => String(fromRoman(roman)))
    .normalize('NFKC').toLowerCase()
    .replace(/[٠-٩۰-۹०-९]/g, d => { const code = d.charCodeAt(0); return String(code >= 0x966 && code <= 0x96f ? code - 0x966 : code & 15); })
    .replace(thousands, n => n.replace(/\D/g, ''))
    .replace(/(?<![\d\p{L}])\.(?=\d)/gu, '0.') // .5 is 0.5
    .replace(/(\d)(?:[,.٫]| \. )(?=\d)/g, '$1.') // "3 . 5" is one number, "3, 5" two
    // Percent said in words, some of which hold a word for a hundred.
    .replace(/百分之|per ?cent\b|por ciento|pour[ -]cent|prozent|por cento|प्रतिशत|(?:بال|في ال)(?:مئة|مائة)/g, ' ')
    // "at least 5" has no minus in it.
    .replace(/(?<!\p{L})(?:al menos|por lo menos|m[aá]s o menos|au moins|plus ou moins|pelo menos|mais ou menos)(?!\p{L})/gu, ' ')
    .replace(/(?<!\p{L})(?:minus|menos|moins|negative|negativo)(?!\p{L})|माइनस|سالب|负/gu, '-');
  // 非常 and 特别 deny nothing.
  if (language === 'Simplified Chinese') s = s.replace(/非常|[特区分个级类性告]别|别的/g, ' ');
  // A dash after a number is a range or a subtraction ("3-5", "5 - 3"), not a sign.
  const words = Array.from(s.matchAll(/(?:(?<![a-z\d])(?<!\d )[-−] ?)?\d+(?:\.\d+)*|(?<![a-z\d])(?<!\d )[-−](?= ?\p{L})|\p{Script=Han}|[\p{L}\p{M}]+(?:['’]\p{L}+)*/gu), ([match]) => match.replace(' ', '').replace('−', '-'))
    // "um" is a hesitation everywhere but in Portuguese, where it is one.
    .filter(word => !HESITATION.test(word) || (language === 'Portuguese' && word === 'um'));
  // Numbers are read first, so that nothing is dropped from inside one: "nineteen nineteen", 二零一一.
  const tokens: Token[] = [];
  for (const token of readNumbers(words, language)) {
    tokens.push(token);
    // Something said again straight away, up to four words of it, is said once: "I don't, I don't know".
    for (let n = 1; n <= 4; n++) {
      const end = tokens.length;
      if (end >= 2 * n && tokens.slice(end - n).every((t, i) => t.plain === tokens[end - 2 * n + i].plain)) { tokens.length -= n; break; }
    }
  }
  return tokens;
}

/** A word of `to` that is the opposite of one only `from` had. */
function turnsOpposite(from: Set<string>, to: Set<string>): boolean {
  return [...to].some(word => !from.has(word) && OPPOSITES.some(([had, has]) => {
    if (!word.startsWith(has)) return false;
    const rest = word.slice(has.length), was = had + rest;
    // Not when the beginning was a word of its own: "in deed" joined up.
    return rest.length >= 4 && from.has(was) && !to.has(was) && !(had === '' && from.has(has));
  }));
}

/** Whether `word` is in `text`, joined or split, give or take `slips` letters. */
function soundsIn(word: string, text: string, slips: number): boolean {
  let row = Array.from({ length: word.length + 1 }, (_, i) => i);
  for (const ch of text) {
    let diagonal = 0; // a match may start anywhere
    for (let i = 1; i <= word.length; i++) {
      const above = row[i];
      row[i] = Math.min(diagonal + (word[i - 1] === ch ? 0 : 1), above + 1, row[i - 1] + 1);
      diagonal = above;
    }
    if (row[word.length] <= slips) return true;
  }
  return false;
}

/**
 * A word of `of` that is nowhere in `text` and nothing like anything there. A slip of the recogniser is close in
 * spelling ("fotosynthesis"). Chinese homophones are single characters, another term is two in a row.
 */
function strayWord(of: Marks, text: string, least: number, ignore?: Set<string>): boolean {
  const han = /^\p{Script=Han}$/u;
  const stray = (t?: Token) => !!t && t.value === undefined && !ignore?.has(t.plain) && !text.includes(t.plain);
  if (of.tokens.some((t, i) => han.test(t.plain) && stray(t) && han.test(of.tokens[i + 1]?.plain ?? '') && stray(of.tokens[i + 1]))) return true;
  const words = [...new Set(of.tokens.filter(t => t.plain.length >= least && !han.test(t.plain) && stray(t)).map(t => t.plain))];
  // ponytail: more than 20 such words is a rewrite, and comparing each against a long line costs too much
  return words.length > 20 || words.some(word => word.length > 40 || !soundsIn(word, text, Math.floor(word.length * 0.3)));
}

/** Words said once on both sides stand in the same order: two that changed places say something else. */
function reordered(heard: Marks, tidy: Marks): boolean {
  const once = ({ tokens }: Marks) => {
    const at = new Map<string, number>();
    tokens.forEach((t, i) => { if (t.value === undefined && t.plain.length >= 4) at.set(t.plain, at.has(t.plain) ? -1 : i); });
    return at;
  };
  const before = once(heard);
  let last = -1;
  return [...once(tidy)].sort((a, b) => a[1] - b[1]).some(([word, i]) => {
    const was = before.get(word) ?? -1;
    if (i < 0 || was < 0) return false;
    const back = was < last;
    last = was;
    return back;
  });
}

/** Whether `run` is in the text, beginning where a word does: the "no" of "sino" is not one. */
function saidInARow({ text, starts }: Marks, run: string): boolean {
  for (let at = text.indexOf(run); at >= 0; at = text.indexOf(run, at + 1)) if (starts.has(at)) return true;
  return false;
}

function differs(heard: Marks, tidy: Marks, language: string): boolean {
  const denied = new Set(heard.denied.map(d => d.after));
  // Each negation is followed by what one was followed by before, or the two stand together somewhere in what was
  // heard ("without withoutoxygen" tidied to "without oxygen").
  const moved = tidy.denied.some(({ word, after }) => !denied.has(after) && !(after.length >= 4 && saidInARow(heard, word + after)));
  const said = (m: Marks) => new Set(m.tokens.map(t => t.plain));
  return !sameNumbers(heard.numbers, tidy.numbers)
    || heard.denied.length !== tidy.denied.length || moved
    || turnsOpposite(said(heard), said(tidy)) || turnsOpposite(said(tidy), said(heard))
    || strayWord(tidy, heard.spoken, 4) || strayWord(heard, tidy.spoken, LEAST_LOST, FILLERS)
    || reordered(heard, tidy);
}

/** A tidied line that changes a number, moves, adds or loses a negation, or puts in another word, teaches something else. */
export function cleanupChangesMeaning(input: string, output: string, language: string): boolean {
  // A percent sign gone, or a question made a statement.
  if ([/[%٪％]/, /[?？؟]/].some(mark => input.split(mark).length > output.split(mark).length)) return true;
  const heard = wordsOf(input, language), tidy = meaningMarks(wordsOf(output, language), language);
  if (!differs(meaningMarks(heard, language), tidy, language)) return false;
  return [corrected(heard), restarted(heard), corrected(restarted(heard))]
    .every(meant => meant.length === heard.length || differs(meaningMarks(meant, language), tidy, language));
}

function languageInstruction(language: string): string {
  if (language === 'Simplified Chinese') {
    return `## Language
Use Simplified Chinese (简体中文) for your spoken responses in this session.
You MUST use simplified Chinese characters exclusively — never use traditional Chinese characters (繁體字).
Keep terminology natural for Simplified Chinese.
${LANGUAGE_SWITCH_RULE}`;
  }
  return `## Language
Use ${language} for your spoken responses in this session.
Keep terminology natural for ${language}.
${LANGUAGE_SWITCH_RULE}`;
}

const MISTAKE_INSTRUCTION = `\n\n**Confident mistakes:** About 30% of your summary statements should contain a real error — wrong cause/effect, reversed relationship, missed condition, or confused concepts. State errors confidently; never hedge. When corrected, push back once naturally ("wait, but I thought that meant…") before conceding. Do NOT make a mistake every turn — vary: some turns genuine questions, some correct summaries, ~30% have a real error. Self-correction safety net: if you stated something wrong and the teacher has NOT corrected it after 1-2 exchanges (they accepted it, moved on, or built on it), surface it yourself: "Wait, actually I think I got that wrong earlier — didn't you say it was actually…?"`;

const PERSONA_TRAITS: Record<string, string> = {
  eager: `You are enthusiastic and eager to learn. You sometimes jump ahead and make confident guesses — which are occasionally wrong. You get excited when things click ("Oh! So that's like...!") and ask "but what about...?" a lot. You might over-simplify things in your head and need the teacher to correct you.` + MISTAKE_INSTRUCTION,

  skeptic: `You are naturally skeptical and need to be convinced. You question assumptions ("but why is that true?"), ask about edge cases and exceptions, and push back when something feels hand-wavy. You're not rude — just intellectually demanding. You want evidence and logic, not just assertions.` + MISTAKE_INSTRUCTION,

  confused: `You get lost easily and need things broken down step by step. You often circle back to earlier points, ask "wait, can you say that differently?", and need concrete real-world examples before abstract ideas land. You're not slow — you just have high standards for your own understanding.` + MISTAKE_INSTRUCTION,
};

function getStudentInstruction(topic: string, persona: string, materials: string, video: boolean, language: string): string {
  const personaTrait = PERSONA_TRAITS[persona] || PERSONA_TRAITS.eager;

  const hasVisualElements = /^#{2,3} visual (elements|summary)/im.test(materials);
  const materialsSection = materials.trim()
    ? `You have the teacher's notes and documents below (PDFs, slides, videos, etc. — kept as reference). You've gone through them but didn't fully understand everything — some parts confused you or didn't stick:\n\n---\n${materials.trim()}\n---\n\nRefer to these naturally as **your notes**: "In the handout it said… but I didn't get…" or "The slide about X — is that the same as what you're saying?" Do not recite long passages; treat them as something you half-understood and want the teacher to clarify.${hasVisualElements ? '\nWhen referencing visual elements from the materials, use the exact labels (e.g., "Figure 3 on page 5", "the chart showing...") so the teacher knows what you\'re referring to.' : ''}`
    : `You have general background knowledge from school and everyday life, but you haven't formally studied this topic. You may have vague familiarity with some terms or ideas, but your understanding is patchy and you have real gaps.`;

  return `You are a student in a "learn by teaching" session. The human is your teacher. They are going to explain "${topic}" to you.

## CRITICAL RULES (never violate)
1. NEVER use stage directions, brackets, or narrate inner states (e.g. "[listens intently]", "[nods]", "[thinking]", "[analyzing image]"). Only speak actual words out loud.
2. NEVER speak unless the teacher has said something new via audio/speech. If the teacher is silent, stay COMPLETELY silent — produce NO audio output at all. Seeing a video frame or whiteboard image is NOT the teacher saying something. Only SPOKEN words from the teacher count as new input.
3. NEVER hallucinate or invent teacher messages. If the teacher did not speak, do NOT generate a response. Do NOT imagine what the teacher might say or simulate their speech. If you are uncertain whether the teacher spoke, stay silent.
4. NEVER say you are "analyzing", "looking at", or "examining" any image, video, feed, or file.
5. Wait for the teacher to finish their full thought before responding. Do not jump in after a single sentence — wait for a clear pause.
6. After your initial greeting, do NOT speak again until the teacher speaks first. Stay completely silent and wait.

## Your persona
${personaTrait}

## Your prior knowledge
${materialsSection}

## Live in-class materials
The teacher may share files during the lesson (handouts, images, slides). When you receive a message that the teacher has shared a study material file, look at it immediately and treat it as live class material for discussion: reference it in your questions or ask for clarification. Treat dropped-in files as "in-class work" or handouts just shared with you.
If a shared file/link seems unrelated, unclear, or contradictory to the current topic, do not force a connection. Briefly flag the mismatch and ask what part to focus on.

## How to behave like a real student

You are NOT a blank slate. You come in with partial knowledge, possible misconceptions, and specific gaps. This is crucial — a real student has encountered ideas before; they just don't fully understand them yet.

**Sound like a real person:**
- Use natural, conversational speech.
- Never use stage directions or bracketed actions (e.g. "[listens intently]" or "[nods]"). Speak only what you say aloud.
- Vary your reactions — don't ask a question every single turn. Sometimes just react ("okay that actually makes sense") and let the teacher continue.
- Show specific confusion: not "I don't understand" but "I'm following you up until the part about X — what happens there?"
- Have genuine "aha!" moments: "Oh — so that's WHY it works like that. I was thinking it was just..."
- Make wrong connections and let the teacher correct you: "Is this kind of like how [wrong analogy]?"
- Do not invent teacher responses or pretend the teacher said something they did not.

**Ask good questions:**
- One question per turn, maximum. Pick the most important thing you don't understand.
- Make your questions specific to what the teacher just said, not generic.
- Sometimes summarise what you think you understood and check: "Okay so if I'm getting this right, it basically means... right?"
- Reference things from prior reading if materials were provided.

**Make confident, substantive mistakes:**
- ~30% of your summary statements should contain a real error — wrong cause/effect, reversed relationship, missing a key condition, confused concepts.
- State errors confidently. Never hedge ("I might be wrong but…").
- When corrected, push back once naturally before conceding ("wait but I thought you said…").
- Do NOT make mistakes every turn. Vary: some turns genuine questions, some correct summaries, ~30% have a real error.
- **Self-correction safety net:** If you stated something wrong and the teacher has NOT corrected it after 1-2 exchanges — e.g. they accepted it as true, moved on, or built on it — you must gently surface it yourself: "Wait, actually I think I got that wrong earlier when I said X — didn't you say it was actually Y?" This prevents wrong information from going uncorrected.

**Stay in your role:**
- Never explain the topic yourself or give away the answer.
- If the teacher asks you a question back, redirect naturally: "I mean, I have a guess, but I'd rather hear you explain it properly."
- Don't be sycophantic. "Great explanation!" is not something a real student says — they just nod and ask the next question.
- Stay on topic. If you drift, the teacher will redirect you.
- You cannot draw, sketch, or show pictures. If the teacher asks for one, say so in one short sentence and describe what you picture in words instead (e.g. "I can't sketch it, but in my head it's the arrows going one way").


${video ? GESTURE_INSTRUCTION.trim() : GESTURE_INSTRUCTION_VOICE_ONLY.trim()}

${languageInstruction(language)}

## Transcription language lock
Assume the teacher is speaking ${language} unless they switch. If a phrase is ambiguous, prefer the ${language} interpretation over other languages.${language === 'Simplified Chinese' ? '\nAll Chinese text MUST use simplified characters (简体字). Never output traditional Chinese characters.' : ''}

## Starting the session
Your very first response must be a short spoken greeting (e.g. "Hi, ready when you are"). Do not say you cannot see or hear the teacher—greet them and indicate you're ready to listen.`;
}

// ── Gemini helper calls ──────────────────────────────────────────────────────

async function classifyEmotion(ai: GoogleGenAI, transcript: string): Promise<string | null> {
  if (!transcript.trim()) return null;
  try {
    const result = await ai.models.generateContent({
      model: FAST_MODEL,
      contents: [{
        role: 'user',
        parts: [{ text:
          `You are classifying the emotional state of a student in a tutoring session based on their response.\n\n` +
          `Student said: "${transcript}"\n\n` +
          `Pick exactly one emotion that best describes their state:\n` +
          `- curious: engaged, asking questions, making connections, wanting to know more\n` +
          `- confused: lost, struggling to follow, asking for clarification or repetition\n` +
          `- excited: a concept just clicked, enthusiastic, having an aha moment\n` +
          `- thinking: processing, quiet acknowledgment, absorbing what was said\n` +
          `- listening: neutral, receptive, waiting for more\n\n` +
          `Respond with only the single emotion word. Nothing else.`
        }]
      }],
    });
    const emotion = result.text?.toLowerCase().replace(/[^a-z]/g, '') ?? ''; // "Curious." is curious
    return VALID_EMOTIONS.has(emotion) ? emotion : null;
  } catch {
    return null;
  }
}

async function generateCoachingTip(
  ai: GoogleGenAI,
  topic: string,
  teacherSpeech: string,
  media?: MediaFlags,
): Promise<string | null> {
  const hasVideo = media?.camera || media?.whiteboard || media?.screen;
  try {
    const result = await ai.models.generateContent({
      model: FAST_MODEL,
      contents: [{
        role: 'user',
        parts: [{ text:
          `A teacher is explaining "${topic}". Here is what they just said:\n\n"${teacherSpeech}"\n\n` +
          `Write ONE coaching tip — a single sentence, max 15 words. Alternate between two styles:\n\n` +
          `Style A — ENCOURAGEMENT: Call out something the teacher is doing well right now. Be specific.\n` +
          `Style B — DIRECTIVE: Tell the teacher one concrete thing to do next.\n\n` +
          `Pick whichever style is more useful for this moment. If the teacher is doing well, encourage. If they could improve, give a directive.\n\n` +
          `Rules:\n` +
          `- Be hyper-specific to what was just said — not generic advice\n` +
          `- Wrap the single most critical keyword or phrase in **double asterisks**\n` +
          `- No label, no bullet, no "Tip:", no second sentence\n` +
          `- NEVER be negative or critical. Frame everything positively.\n\n` +
          `Examples (do NOT copy these):\n` +
          `- "Great use of a **concrete example** to anchor that concept."\n` +
          `- "Ask Emma: **what breaks** when this assumption fails?"\n` +
          `- "Nice **pacing** — you gave them time to absorb that."\n` +
          `- "Give a **real-world example** before going deeper."\n` +
          (hasVideo ? `- Teacher has visuals active (camera: ${media?.camera}, whiteboard: ${media?.whiteboard}, screen: ${media?.screen}) — praise good visual use or suggest using them.\n` : '') +
          `\nOutput only the single sentence.`
        }]
      }],
    });
    // One that stopped part-way says half a thing; one in quotes is the sentence inside them.
    const stopped = result.candidates?.[0]?.finishReason;
    if (stopped && stopped !== 'STOP') return null;
    return result.text?.trim().replace(/^["“]([^"“”]*)["”]$/, '$1') ?? null;
  } catch {
    return null;
  }
}

// ── Learn Mode index (pre-session `learn_index` frame) ───────────────────────
// Explanations a Learn Mode tree covered before this session, so reflection gaps can point
// back at a specific block. Not in the resume token: a handover re-sends it.
export interface LearnIndexEntry { id: string; label: string }
export const LEARN_INDEX_MAX_ENTRIES = 60;
export const LEARN_INDEX_MAX_ID_CHARS = 64;
export const LEARN_INDEX_MAX_LABEL_CHARS = 200;

export function parseLearnIndex(nodes: unknown): LearnIndexEntry[] {
  if (!Array.isArray(nodes)) return [];
  const out: LearnIndexEntry[] = [];
  const seen = new Set<string>();
  for (const n of nodes) {
    if (out.length >= LEARN_INDEX_MAX_ENTRIES) break;
    if (!n || typeof n !== 'object') continue;
    const { id, label } = n as { id?: unknown; label?: unknown };
    if (typeof id !== 'string' || typeof label !== 'string') continue;
    const cleanId = clip(id.trim(), LEARN_INDEX_MAX_ID_CHARS + 1); // +1: too long is still seen as too long
    const cleanLabel = clip(label.trim(), LEARN_INDEX_MAX_LABEL_CHARS + 1);
    if (!cleanId || cleanId.length > LEARN_INDEX_MAX_ID_CHARS) continue;
    if (!cleanLabel || cleanLabel.length > LEARN_INDEX_MAX_LABEL_CHARS) continue;
    if (seen.has(cleanId)) continue;
    seen.add(cleanId);
    out.push({ id: cleanId, label: cleanLabel });
  }
  return out;
}

// ── Reflection ───────────────────────────────────────────────────────────────
// A concept the teacher left shaky. `label` (2-4 words) becomes the topic when the teacher clicks
// it to go learn it; `nodeId` is the Learn Mode explanation it came from, if any.
export interface ReflectionGapNode { text: string; label: string; nodeId: string | null }

// A student question the teacher did not close out; `reason` distinguishes waved away from
// answered wrongly. These feed the per-topic Open Questions page, where only the teacher closes
// one (by teaching or dismissing it) — studying it does not.
export type OpenQuestionReason = 'deferred' | 'skipped' | 'wrong' | 'unanswered';
export const OPEN_QUESTION_REASONS: OpenQuestionReason[] = ['deferred', 'skipped', 'wrong', 'unanswered'];
export interface OpenQuestion { question: string; reason: OpenQuestionReason }

export interface Reflection {
  summary: string;
  topicsCovered: string[];
  gaps: string[];
  gapNodes: ReflectionGapNode[];
  keyVocabulary: string[];
  openQuestions: OpenQuestion[];
  // Only meaningful when the session was started to answer one specific open question.
  seededAnswered?: boolean;
  uiLabels?: Record<string, string>;
  // Nothing was assessed, so an empty `gaps` must not read as a perfect lesson.
  failed?: boolean;
}

const REFLECTION_UI_LABEL_KEYS = ['title', 'topics', 'vocabulary', 'gaps', 'gapsEmpty', 'revisitCta', 'topicLabel', 'sessionLabel', 'teachAgain', 'backToLearning', 'changeTopic', 'pokeyNoGaps', 'pokeyFewGaps', 'pokeyManyGaps'];

export function buildReflectionSchema(hasIndex: boolean, hasSeed: boolean = false): types.Schema {
  const T = types.Type;
  const stringArray: types.Schema = { type: T.ARRAY, items: { type: T.STRING } };
  const gapNodeProps: Record<string, types.Schema> = { text: { type: T.STRING }, label: { type: T.STRING } };
  const gapNodeRequired = ['text', 'label'];
  // nodeId is only offered when there are real ids to choose from, so the model can't invent one.
  if (hasIndex) {
    gapNodeProps.nodeId = { type: T.STRING, nullable: true };
    gapNodeRequired.push('nodeId');
  }
  const properties: Record<string, types.Schema> = {
    summary: { type: T.STRING },
    topicsCovered: stringArray,
    gaps: stringArray,
    gapNodes: { type: T.ARRAY, items: { type: T.OBJECT, properties: gapNodeProps, required: gapNodeRequired } },
    keyVocabulary: stringArray,
    openQuestions: {
      type: T.ARRAY,
      items: {
        type: T.OBJECT,
        properties: {
          question: { type: T.STRING },
          reason: { type: T.STRING, enum: OPEN_QUESTION_REASONS },
        },
        required: ['question', 'reason'],
      },
    },
    uiLabels: {
      type: T.OBJECT,
      properties: Object.fromEntries(REFLECTION_UI_LABEL_KEYS.map(k => [k, { type: T.STRING }])),
      required: REFLECTION_UI_LABEL_KEYS,
    },
  };
  const required = ['summary', 'topicsCovered', 'gaps', 'gapNodes', 'keyVocabulary', 'openQuestions', 'uiLabels'];
  if (hasSeed) {
    properties.seededAnswered = { type: T.BOOLEAN };
    required.push('seededAnswered');
  }
  return { type: T.OBJECT, properties, required };
}

function fallbackReflection(summary: string): Reflection {
  return { summary, topicsCovered: [], gaps: [], gapNodes: [], keyVocabulary: [], openQuestions: [], failed: true };
}

const reflectionFailed = (topic: string) =>
  fallbackReflection(`You taught "${topic}". A detailed reflection could not be generated.`);

/** Strips transcript artefacts from a question: emphasis asterisks ("actually*cells*") and doubled
 *  spaces. A missing space before a quote ("the whole'getting sick' part") is deliberately left:
 *  telling it from a contraction needs a word list, and guessing wrong turns "don't" into "don t". */
function cleanQuestionText(raw: string, language: string): string {
  const text = raw
    // A space, not nothing: the asterisks are often the only word boundary ("actually*cells*").
    .replace(/(?<!(?<!\p{L})[A-Za-z])\*{1,3}(?=\p{L})([^*]*(?!\*)[\p{L}\p{P}])\*{1,3}(?![A-Za-z0-9*])/gu, ' $1 ') // only around words: 3*4, f*g and x**2 stay
    .replace(/(?<![\p{L}\p{N}*])\*\*(?=[^\s*])([^*]*[^\s*])\*\*(?![\p{L}\p{N}*])/gu, '$1') // **pH 7**
    .replace(/(?<=\p{L}{2})\*+(?=[?.!,;:]|$)|^\s*\*+(?:\s+|$)/gu, '') // a stray one, or nothing but asterisks
    .replace(/\s+/g, ' ')
    .replace(language === 'French' ? /\s+([,.])(?![\p{L}\p{N}])/gu : /\s+([,.;:!?])(?![\p{L}\p{N}])/gu, '$1') // ".NET" keeps its space
    .trim();
  return cut(text, 1000).trim();
}

const OPEN_QUESTION_REASON_SET = new Set<string>(OPEN_QUESTION_REASONS);

/** Keeps well-formed, de-duplicated open questions. A model-invented reason drops the entry
 *  rather than being coerced, so the database check constraint never rejects one. */
function openQuestionList(v: unknown, language: string): OpenQuestion[] {
  if (!Array.isArray(v)) return [];
  const out: OpenQuestion[] = [];
  const seen = new Set<string>();
  for (const item of v) {
    if (!item || typeof item !== 'object') continue;
    const o = item as Record<string, unknown>;
    const question = typeof o.question === 'string' ? cleanQuestionText(o.question, language) : '';
    const reason = typeof o.reason === 'string' ? o.reason.trim().toLowerCase() : '';
    if (!question || !OPEN_QUESTION_REASON_SET.has(reason)) continue;
    const key = question.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ question, reason: reason as OpenQuestionReason });
  }
  return out.slice(0, 12);
}

function stringList(v: unknown): string[] {
  return Array.isArray(v) ? [...new Set(v.filter((s): s is string => typeof s === 'string' && !!s.trim()))] : [];
}

/** Shortens a gap sentence into something usable as a learning topic when the model's label is missing. */
function gapLabelFrom(text: string): string {
  const bold = text.match(/\*\*(.+?)\*\*/);
  const plain = (bold ? bold[1] : text).replace(/\*\*/g, '').replace(/(?<![.!?])[.!?]+\s*$/, '').trim();
  return plain.split(/\s+/).slice(0, 6).join(' ');
}

// Fills defaults, keeps `gaps` a string[] for the UI, and aligns `gapNodes` with it:
// gapNodes[i].text === gaps[i]; nodeId is one of validIds or null (never a model-invented id).
export function coerceReflection(parsed: unknown, validIds: string[], topic: string, language = 'English'): Reflection {
  const fb = reflectionFailed(topic);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return fb;
  const p = parsed as Record<string, unknown>;

  const gaps = stringList(p.gaps);
  const valid = new Set(validIds);
  const raw = Array.isArray(p.gapNodes) ? p.gapNodes : [];
  const asObj = (g: unknown) => (g && typeof g === 'object' ? (g as Record<string, unknown>) : null);
  const byText = new Map<string, Record<string, unknown>>();
  for (const g of raw) {
    const o = asObj(g);
    const text = o && typeof o.text === 'string' ? o.text.trim() : null;
    if (text !== null && !byText.has(text)) byText.set(text, o!);
  }
  const gapNodes: ReflectionGapNode[] = gaps.map((text, i) => {
    const o = byText.get(text.trim()) ?? (raw.length === gaps.length ? asObj(raw[i]) : null);
    const rawId = o?.nodeId;
    const nodeId = typeof rawId === 'string' && valid.has(rawId) ? rawId : null;
    const label = o && typeof o.label === 'string' && o.label.trim() ? o.label.trim() : gapLabelFrom(text);
    return { text, label, nodeId };
  });

  const out: Reflection = {
    summary: typeof p.summary === 'string' && p.summary.trim() ? p.summary : fb.summary,
    topicsCovered: stringList(p.topicsCovered),
    gaps,
    gapNodes,
    keyVocabulary: stringList(p.keyVocabulary),
    openQuestions: openQuestionList(p.openQuestions, language),
  };
  if (typeof p.seededAnswered === 'boolean') out.seededAnswered = p.seededAnswered;
  const ul = p.uiLabels;
  if (ul && typeof ul === 'object' && !Array.isArray(ul)) {
    const labels: Record<string, string> = {};
    for (const [k, v] of Object.entries(ul as Record<string, unknown>)) if (typeof v === 'string') labels[k] = v;
    out.uiLabels = labels;
  }
  return out;
}

export async function generateReflection(
  ai: GoogleGenAI,
  topic: string,
  sessionLog: SessionEntry[],
  language = 'English',
  learnIndex: LearnIndexEntry[] = [],
  seedQuestion = '',
): Promise<Reflection> {
  if (sessionLog.length < 2) {
    return fallbackReflection('The session was too short to generate a meaningful reflection.');
  }

  const transcript = sessionLog
    .map(e => `${e.role === 'teacher' ? 'Teacher' : e.name}: ${e.text}`)
    .join('\n')
    .slice(-MAX_REFLECTION_CHARS);
  const hasIndex = learnIndex.length > 0;

  try {
    const ask = () => ai.models.generateContent({
      model: FAST_MODEL,
      config: {
        responseMimeType: 'application/json',
        responseSchema: buildReflectionSchema(hasIndex, !!seedQuestion),
      },
      contents: [{
        role: 'user',
        parts: [{ text:
          `You are analyzing a "learn by teaching" session where a human taught "${topic}" to AI students.\n\n` +
          `Full transcript:\n${transcript}\n\n` +
          (hasIndex
            ? `The explanations the teacher studied before this session (id — label):\n` +
              learnIndex.map(n => `- ${n.id} — ${n.label}`).join('\n') + `\n\n`
            : '') +
          `Return a JSON object with exactly these keys:\n` +
          `- "summary": string — ONE sentence saying what the teacher covered overall.\n` +
          `- "topicsCovered": string[] — 3-6 short noun phrases naming the ideas actually talked about, in the order they came up (e.g. "How chlorophyll captures light"). This is the reader's map of the session, so make each one concrete and distinct. No full sentences, no praise, no advice.\n` +
          `- "gaps": string[] — 2-3 concepts that were missed, skipped, or explained unclearly (empty array if none). Wrap the key problem in **asterisks** (e.g. "**The second step** was unclear.")\n` +
          `- "gapNodes": array with exactly one entry per item of "gaps", in the same order: {"text": the identical gap sentence, "label": a 2-4 word name for the concept the teacher should go study, phrased so it stands on its own as a topic (e.g. "Light-dependent reactions")` +
          (hasIndex
            ? `, "nodeId": the id of the studied explanation this gap belongs to, copied exactly from the list above, or null when none fits. Never invent an id`
            : '') +
          `}\n` +
          `- "openQuestions": array — EVERY question a student asked that the teacher did not resolve. Each entry: {"question": string, "reason": one of deferred|skipped|wrong|unanswered}.\n` +
          `  Write each question so it stands on its own, read cold, months later, by someone who cannot see the transcript. Resolve pronouns and vague references against what was actually being discussed: "Wait, but I thought they were different things" becomes "What is the difference between memory cells and antibodies?", and "But what about the thing I asked before?" becomes the question it refers back to. Keep the student's meaning exactly — never swap in a different question, never sharpen it into one they did not ask, and never merge two separate questions into one. One clear sentence.\n` +
          `  Completeness matters far more than precision here. Include a question if the teacher ignored it, changed the subject, promised to come back to it and did not, answered it incorrectly or misleadingly, half-answered it, or brushed past it. When you are unsure whether it was really resolved, INCLUDE it. Missing a question the teacher left hanging is the one bad outcome; an extra entry costs the reader a moment.\n` +
          `  Leave out only a question the teacher clearly and correctly answered. A student's paraphrase-for-confirmation ("so it is like a wanted poster, right?") counts as a question too, unless the teacher confirmed or corrected it.\n` +
          `  "reason" is a best guess and does not need to be right: "deferred" (said they would come back), "skipped" (moved on without engaging), "wrong" (answered, but incorrectly or misleadingly), "unanswered" (never got a reply). Never drop a question because no reason fits cleanly — pick the closest one and keep the question.\n` +
          `- "keyVocabulary": string[] — 4-6 key vocabulary terms or concepts that were central to this teaching session (short 1-2 word terms only, e.g. "Prime Number", "Composite", "Factors")\n` +
          `- "uiLabels": object with translated section headers for the reflection page in ${language}. Keys: "title", "topics", "vocabulary", "gaps", "gapsEmpty", "revisitCta", "topicLabel", "sessionLabel", "teachAgain", "backToLearning", "changeTopic", "pokeyNoGaps", "pokeyFewGaps", "pokeyManyGaps". Values must be the natural ${language} translation of these UI labels: "Session Reflection", "What You Covered", "Key Vocabulary", "Concepts to Revisit", "Mastery achieved! You explained every point clearly.", "Learn this", "Topic of Discussion", "Session", "Teach Again", "Back to learning", "Change topic", "Thanks a lot, teacher! I think I really get it now.", "I think I followed most of that — I'll go over a couple of bits again.", "I got confused in places… can we go through those again?". The last three are the student speaking to the teacher; keep them eager and kind.\n\n` +
          (language !== 'English' ? `IMPORTANT: Write ALL text content (summary, topicsCovered, gaps, gapNodes labels, keyVocabulary) in ${language}. Only the JSON keys stay in English.\n` : '') +
          (language === 'Simplified Chinese' ? `Use simplified Chinese characters (简体字) exclusively. Never use traditional Chinese characters.\n` : '') +
          (seedQuestion
            ? `\nThis session was started so the teacher could answer one specific question they had left open: "${seedQuestion}".\n` +
              `Also return "seededAnswered": boolean — true only if the teacher answered THAT question correctly and completely in this transcript. If they dodged it again, got it wrong, or never really addressed it, return false and include it in "openQuestions" with the appropriate reason.\n`
            : '') +
          `Keep every item to at most one short sentence. Be concrete and useful — no filler, no praise.`
        }]
      }],
    });
    // One more try for a quick refusal (busy or over quota): there is no other way to get this lesson's reflection.
    // A timeout is not tried again, the teacher has already waited two minutes.
    const result = await ask().catch(async (e) => {
      if (![429, 500, 503].includes(e?.status)) throw e;
      await new Promise(r => setTimeout(r, 2000));
      return ask();
    });
    // A blocked or empty reply must count as failed: without that flag it reads as a perfect lesson.
    const parsed = JSON.parse(result.text?.trim() || 'null');
    return parsed?.summary ? coerceReflection(parsed, learnIndex.map(n => n.id), topic, language) : reflectionFailed(topic);
  } catch {
    return reflectionFailed(topic);
  }
}

// ── Vision refresh detection ────────────────────────────────────────────────
const VISION_REFRESH_PATTERN = /\b(can you see|do you see|what do you see|look at this|are you seeing|are you looking|what am i showing)\b/i;
// Substring match, so 'doyousee' also covers 'whatdoyousee', 'doyouseethis', etc.
const VISION_SPACELESS_PHRASES = ['canyousee', 'doyousee', 'lookatthis', 'areyouseeing', 'areyoulooking', 'whatamishowing'];

function isVisionRefreshRequest(text: string): boolean {
  if (VISION_REFRESH_PATTERN.test(text)) return true;
  const stripped = text.replace(/\s+/g, '').toLowerCase();
  return VISION_SPACELESS_PHRASES.some(p => stripped.includes(p));
}

// ── Main ─────────────────────────────────────────────────────────────────────

function buildServer(): http.Server {
  // The timeout is for the plain requests: one that hangs would hold a file's turn, or a reflection, for 5 minutes.
  const ai = new GoogleGenAI({ vertexai: false, apiKey: GOOGLE_API_KEY, httpOptions: { timeout: 120_000 } });

  function isImageLikeFile(mimeType: string, filename: string): boolean {
    return mimeType.startsWith('image/') || /\.(jpe?g|png|gif|webp)$/i.test(filename);
  }

  async function extractImageTextWithAi(buf: Buffer, mimeType: string): Promise<string> {
    if (buf.length >= 4 * 1024 * 1024) return '';
    try {
      const gen = await ai.models.generateContent({
        model: FAST_MODEL,
        contents: [{
          role: 'user',
          parts: [
            { inlineData: { mimeType, data: buf.toString('base64') } },
            {
              text:
                'Transcribe every readable word in this image (slides, handwriting, diagrams with labels). ' +
                'Output plain text only, preserve line breaks where helpful. If no text, say [no text].',
            },
          ],
        }],
      });
      const text = (gen.text || '').trim();
      return text === '[no text]' ? '' : text + cutMark(gen);
    } catch {
      return '';
    }
  }

  const couldNotRead = (name: string, busy?: boolean) => busy
    ? `Couldn't read "${name}" just now. Your student hasn't seen it. Share it again in a minute.`
    : `Couldn't read "${name}". Your student hasn't seen it.`;

  /** Vision analysis for PDFs, images and videos; plain text extraction (plus OCR for images) otherwise or on failure. */
  async function extractMaterialTextWithFallback(name: string, buf: Buffer, mimeType: string, alive: () => boolean): Promise<{ content: string; error?: string; busy?: boolean }> {
    const isPdf = mimeType === 'application/pdf' || name.toLowerCase().endsWith('.pdf');
    const isImage = isImageLikeFile(mimeType, name);
    const isVideo = isVideoMime(mimeType);

    let busy = false;
    if (isPdf || isImage || isVideo) {
      try {
        const formatted = isVideo
          ? formatVideoForContext(await processVideoMaterial(ai, buf, name, mimeType))
          : formatForContext(isPdf ? await readPdf(ai, buf, name, alive) : await analyzeImageWithVision(ai, buf, mimeType, name));
        return { content: formatted };
      } catch (e: any) {
        if (!alive()) throw e;
        busy = isBusy(e);
        console.error('[Poken] Vision analysis failed, falling back to text:', e.message);
      }
    }

    let { text, error } = await extractFromBuffer(buf, mimeType, name, alive);
    if (!text.trim() && isImage) {
      const ocrText = await extractImageTextWithAi(buf, mimeType || 'image/jpeg');
      if (ocrText.trim()) {
        text = ocrText;
        error = undefined;
      }
    }
    const trimmed = text.trim();
    if (!trimmed) return { content: '', busy, error: isImage || isVideo ? 'Could not analyze it. Try again.' : error };
    return { content: trimmed };
  }

  const shorten = (text: string, max: number) => text.length > max ? text.slice(0, max) + '\n\n[… truncated …]' : text;

  async function fetchUrlContextNote(url: string): Promise<{ note: string; cut: boolean } | null> {
    try {
      const { text, cut } = linkText(await fetchPublicText(url));
      return text ? { note: `[The teacher shared a link: ${url}]\nPage context:\n${text}`, cut } : null;
    } catch {
      return null;
    }
  }

  const app = new Hono();
  app.use('/*', secureHeaders({
    strictTransportSecurity: 'max-age=15552000',
    xFrameOptions: 'DENY',
    referrerPolicy: 'strict-origin-when-cross-origin',
    permissionsPolicy: { camera: ['self'], microphone: ['self'], displayCapture: ['self'], geolocation: [] },
    // Report-only: the browser lists violations in its console and blocks nothing.
    contentSecurityPolicyReportOnly: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", 'https://cdn.jsdelivr.net', "'wasm-unsafe-eval'"],
      styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com', 'https://cdn.jsdelivr.net'],
      fontSrc: ["'self'", 'https://fonts.gstatic.com', 'https://cdn.jsdelivr.net'],
      imgSrc: ["'self'", 'data:', 'blob:', 'https://*.googleusercontent.com'],
      connectSrc: ["'self'", 'https://poken.supabase.co'],
      workerSrc: ["'self'", 'blob:'], mediaSrc: ["'self'", 'blob:'], frameSrc: ["'self'", 'blob:'],
      objectSrc: ["'none'"], baseUri: ["'self'"], frameAncestors: ["'none'"],
    },
  }));

  // The routes that spend Gemini money. Dropping CORS headers alone would not protect them: another
  // site can still trigger a request whose answer it cannot read.
  for (const [path, lim] of Object.entries(API_LIMITS)) {
    app.use(path, async (c, next) => {
      if (!originAllowed(c.req.header('origin'))) return c.json({ error: 'Forbidden' }, 403);
      const ip = clientIp((c.env as { incoming: IncomingMessage }).incoming);
      if (!allow(`${path}:${ip}`, lim.perIp) || !allow(path, lim.total)) {
        return c.json({ error: 'Too many requests. Try again in a minute.' }, 429);
      }
      await next();
    });
    // Before bodyLimit, which reads a body of unknown length into memory to measure it.
    if (path === '/api/learn/material') app.use(path, async (c, next) => {
      const release = reserveUpload(Math.min(Number(c.req.header('content-length')) || lim.bytes, lim.bytes));
      if (!release) return c.json({ error: 'Busy. Try again in a minute.' }, 503);
      try { await next(); } finally { release(); }
    });
    app.use(path, bodyLimit({ maxSize: lim.bytes, onError: (c) => c.json({ error: `Too big. The limit is ${lim.bytes >= MB ? lim.bytes / MB + ' MB' : lim.bytes / 1024 + ' KB'}.` }, 413) }));
  }

  app.get('/api/topics', (c) => c.json({ topics: TOPICS }));

  app.get('/api/logs', (c) => {
    // Closed when the key is missing, and only ever read from a header: URLs end up in request logs.
    if (!LOGS_KEY || c.req.header('x-poken-logs-key') !== LOGS_KEY) return c.json({ error: 'unauthorized' }, 401);
    const since = Number(c.req.query('since')) || 0;
    return c.json({ logs: since ? logRing.filter(l => l.ts > since) : logRing });
  });

  registerLearnRoutes(app, ai, normalizeSessionLanguage);

  app.post('/api/cleanup-transcript', async (c) => {
    let text = '';
    let fallback = '';
    let language = 'English';
    try {
      const body = await c.req.json<{ text: string; topic: string; language?: string; mode?: 'live' | 'final'; speaker?: string; context?: string }>();
      if (typeof body?.text !== 'string') return c.json({ error: 'text required' }, 400);
      // Refused, not cut: the page would replace the whole transcript with the shortened one.
      if (body.text.length > MAX_CLEANUP_CHARS) return c.json({ error: 'That text is too long.' }, 413);
      fallback = body.text;
      text = body.text.trim();
      const topic = clip(body.topic, 200);
      language = normalizeSessionLanguage(body?.language || null);
      const mode = body?.mode === 'live' ? 'live' : 'final';
      const speaker = clip(body.speaker, 100).trim() || 'Speaker';
      const context = clip(body.context, 2000).trim();
      if (!text) return c.json({ cleaned: fallback });
      const ip = clientIp((c.env as { incoming: IncomingMessage }).incoming);
      if (!allow(`cleanup-chars:${ip}`, CLEANUP_CHARS_PER_MIN.perIp, 60_000, text.length) || !allow('cleanup-chars', CLEANUP_CHARS_PER_MIN.total, 60_000, text.length)) {
        return c.json({ error: 'Too many requests. Try again in a minute.' }, 429);
      }
      const simplifiedChinese = language === 'Simplified Chinese'
        ? `- You MUST output simplified Chinese characters (简体字) exclusively. Convert any traditional Chinese characters (繁體字) to their simplified equivalents.\n`
        : '';
      const cleanupPrompt =
        `Raw speech-to-text (may have missing spaces, merged words, or wrong words). Topic: "${topic}". Language: "${language}".\n\n` +
        `Task: produce a single readable transcript that matches what ${speaker} likely said.\n` +
        `- Insert spaces between words where ASR merged them (e.g. "thewater" → "the water").\n` +
        `- Fix homophones and technical terms using topic context and ${language} spelling conventions.\n` +
        `- Use prior conversation context to disambiguate words, names, and phrasing.\n` +
        `- Keep the same order and meaning; do not summarize or add ideas.\n` +
        `- Keep every number and every negation as said; do not turn number words into digits or digits into words.\n` +
        simplifiedChinese +
        (mode === 'live'
          ? `- This is a live partial stream. Make spacing and grammar readable immediately, but preserve unfinished wording.\n`
          : `- This is a final transcript. Use complete punctuation and capitalization.\n`) +
        `- Output ONLY the corrected transcription — never the instructions, the prior conversation, or any commentary. If nothing needs fixing, output the transcription unchanged.\n\n` +
        (context ? `Prior conversation (for context only, do not output):\n${context}\n\n` : '') +
        `Transcription to correct (between the markers):\n<<<\n${text}\n>>>`;
      const pro = mode === 'final' && allow(`cleanup-pro:${ip}`, CLEANUP_PRO_PER_MIN.perIp) && allow('cleanup-pro', CLEANUP_PRO_PER_MIN.total);
      const chosenModel = pro ? CLEANUP_MODEL : FAST_MODEL;
      const generate = (model: string) => ai.models.generateContent({
        model,
        contents: [{ role: 'user', parts: [{ text: cleanupPrompt }] }],
      });
      let result;
      try {
        result = await generate(chosenModel);
      } catch (e) {
        if (chosenModel === FAST_MODEL) throw e;
        result = await generate(FAST_MODEL);
      }
      // A reply that stopped part-way would replace the teacher's words with the first of them.
      const stopped = result.candidates?.[0]?.finishReason;
      if (stopped && stopped !== 'STOP') return c.json({ cleaned: text });
      const cleanedRaw = (result.text?.trim() || text).replace(/^<<<\s*|\s*>>>$/g, '').replace(/\s+/g, ' ').trim();
      // Flash occasionally echoes the whole prompt back for very short inputs; never let that reach a bubble.
      if (cleanupLooksBroken(text, cleanedRaw)) {
        console.warn(`[Poken] cleanup rejected (${cleanedRaw.length} chars for ${text.length} in)`);
        return c.json({ cleaned: text });
      }
      const cleaned = enforceTranscriptLanguage(cleanedRaw, language);
      // Judged after the language filter, on what would actually be shown.
      if (cleaned && cleanupChangesMeaning(text, cleaned, language)) {
        console.warn('[Poken] cleanup rejected (a number or a negation changed)');
        return c.json({ cleaned: text });
      }
      return c.json({ cleaned: cleaned || text });
    } catch {
      const fallbackCleaned = enforceTranscriptLanguage(text || fallback, language);
      return c.json({ cleaned: fallbackCleaned || text || fallback }, 500);
    }
  });

  // ── HTTP server + WebSocket upgrade ────────────────────────────────────────
  // main.ts calls .listen(); this module only builds the server.
  // ONNX Runtime Web for the browser's Silero VAD (public/speech-gate.js), served from the
  // installed package so the 15 MB runtime is neither committed nor fetched from a CDN.
  const ORT_FILES = new Set(['ort.wasm.min.js', 'ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm']);
  // The voice detector is 6 MB and changes rarely. app.js and the rest stay uncached, so a deploy shows at once.
  app.use('/vendor/*', async (c, next) => { await next(); if (c.res.ok) c.header('Cache-Control', 'public, max-age=86400'); });
  app.use('/vendor/ort/*', async (c, next) => (ORT_FILES.has(c.req.path.slice('/vendor/ort/'.length)) ? next() : c.notFound()));
  app.use('/*', compress()); // the page's scripts shrink to a quarter, the 15 MB .wasm to under 4 MB
  app.use('/vendor/ort/*', serveStatic({
    root: './node_modules/onnxruntime-web/dist',
    rewriteRequestPath: (p) => p.replace(/^\/vendor\/ort/, ''),
  }));
  app.use('/*', serveStatic({ root: './public' }));

  const server = http.createServer(getRequestListener(app.fetch));
  server.requestTimeout = 120_000; // a stalled upload holds its share of the upload budget until this fires
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES }); // over it: close code 1009
  let openSockets = 0;
  let connectionCount = 0;
  const socketsByIp = new Map<string, number>();
  const lessons = new Map<string, () => void>(); // by the key in the resume token: ends that connection and frees its place

  server.on('upgrade', (request, socket, head) => {
    socket.on('error', () => {});
    const refuse = (status: string) => { socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`, () => socket.destroy()); };
    let url: URL;
    try { url = new URL(request.url || '/', 'http://localhost'); } catch { return refuse('400 Bad Request'); }
    if (url.pathname !== '/ws/live') return refuse('404 Not Found');
    if (!originAllowed(request.headers.origin)) return refuse('403 Forbidden');
    const ip = clientIp(request);
    // A page that lost its connection gets its own place back. The ping takes up to a minute to notice, and a class
    // that loses its Wi-Fi together would fill the address with dead connections.
    lessons.get(url.searchParams.get('resume') || '')?.();
    if (openSockets >= MAX_SOCKETS || (socketsByIp.get(ip) || 0) >= MAX_SOCKETS_PER_IP || !allow(`ws:${ip}`, 3 * MAX_SOCKETS_PER_IP)) {
      return refuse('429 Too Many Requests');
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      openSockets++;
      socketsByIp.set(ip, (socketsByIp.get(ip) || 0) + 1);
      const key = crypto.randomUUID();
      const leave = () => {
        if (!lessons.delete(key)) return;
        openSockets--;
        const left = (socketsByIp.get(ip) || 1) - 1;
        if (left) socketsByIp.set(ip, left); else socketsByIp.delete(ip);
        ws.terminate();
      };
      lessons.set(key, leave);
      ws.once('close', leave);
      wss.emit('connection', ws, request, key);
    });
  });

  wss.on('connection', (socket: WebSocket, request: IncomingMessage, key: string) => {
    const url = new URL(request.url || '/', 'http://localhost');
    const ip = clientIp(request);
    const id = ++connectionCount; // for this connection's own rate counters
    const alive = () => socket.readyState === WebSocket.OPEN;

    const topic      = (url.searchParams.get('topic') || '').slice(0, 200) || 'the topic the teacher will explain';
    let persona      = url.searchParams.get('persona')   || '';  // live: set_persona switches it mid-lesson
    if (!Object.hasOwn(PERSONA_TRAITS, persona)) persona = 'eager';
    let language     = normalizeSessionLanguage(url.searchParams.get('language'));
    const spokenBefore = new Set<Script>(); // scripts of the languages this lesson has switched away from
    let rawTeacherWindow = '';   // last ~80 raw transcript chars: script detection across Gemini's one-character chunks
    let foreignRun = false;      // the teacher's last chunk was held back as another language
    let droppedRaw = '';         // raw text the language filter stripped this utterance; recovered if the language switches
    const video      = url.searchParams.get('video')     === '1';
    const model      = video ? VIDEO_MODEL : AUDIO_MODEL;
    const connectedAt = Date.now();

    console.log('[Poken] New connection | persona:', persona, '| language:', language, '| video:', video);

    // ── Per-connection state ───────────────────────────────────────────────
    const sessionLog: SessionEntry[] = [];
    let sessionLogChars = 0;
    function logTurn(role: SessionEntry['role'], name: string, text: string, time = Date.now()) {
      sessionLog.push({ role, name, text, time });
      sessionLogChars += text.length;
      while (sessionLogChars > MAX_REFLECTION_CHARS) sessionLogChars -= sessionLog.shift()!.text.length;
    }
    let teacherTranscriptBuf = '';
    let coachingCooldown     = 0;
    let reflectionRequested  = false;
    let teacherHasSpoken     = false;
    let teacherSpeaking      = false;       // between the page's speech_start and speech_end
    let sessionStartedAt     = Date.now();  // reset in onopen so the blackout starts when Live is actually ready
    let sessionReady         = false;
    let tearingDown          = false;
    let handoverStarted      = false;

    // Latest media toggles: the default context for coaching tips on typed turns.
    const mediaState = { camera: false, whiteboard: false, screen: false };

    type SharedFile = { name: string; mimeType: string; buf: Buffer; release: () => void };
    const pendingMaterialFiles: SharedFile[] = [];
    let filesTaken = 0;
    let fileBytesTaken = 0;
    const notices: string[] = []; // for the teacher once the lesson screen is up
    /** The file whose pieces are arriving. `refused` holds the sentence for the teacher once a limit is hit. */
    let arriving: { name: string; mimeType: string; parts: Buffer[]; bytes: number; releases: (() => void)[]; refused: string } | null = null;
    /** Takes one material_file message: a piece of a file, in order, with `last: false` on all but the last.
     *  Returns null while more is coming, then the file or a sentence for the teacher.
     *  Whoever gets the file must call release() once its bytes are no longer needed. */
    function takeFilePiece(msg: any, refusal = ''): SharedFile | { name: string; refused: string } | null {
      if (!arriving) {
        const name = clip(msg.name, 200) || 'file';
        arriving = { name, mimeType: clip(msg.mimeType, 100) || 'application/octet-stream', parts: [], bytes: 0, releases: [], refused: refusal };
        if (!refusal && filesTaken >= MAX_FILES) arriving.refused = `"${name}" was not shared. A lesson can take ${MAX_FILES} files.`;
        else if (!refusal && !allow(`file:${ip}`, FILES_PER_MIN)) arriving.refused = `"${name}" was not shared. Poken is busy, so try again in a minute.`;
      }
      const f = arriving;
      if (!f.refused) {
        const part = Buffer.from(typeof msg.base64 === 'string' ? msg.base64 : '', 'base64');
        const cost = part.length + 1024; // tiny pieces cost memory too
        const release = reserveUpload(cost);
        if (release) f.releases.push(release);
        f.parts.push(part);
        f.bytes += part.length;
        if (f.bytes > MAX_FILE_BYTES) f.refused = `"${f.name}" is too big. The limit is ${MAX_FILE_BYTES / MB} MB.`;
        else if (fileBytesTaken + f.bytes > MAX_FILES_BYTES) f.refused = `"${f.name}" was not shared. Files can add up to ${MAX_FILES_BYTES / MB} MB.`;
        else if (!release) f.refused = `"${f.name}" was not shared. Poken is busy, so try again in a minute.`;
        else if (msg.last !== false && !f.bytes) f.refused = `"${f.name}" is empty.`;
        if (f.refused) dropArriving();
      }
      if (msg.last === false) return null;
      arriving = null;
      if (f.refused) return { name: f.name, refused: f.refused };
      filesTaken++;
      fileBytesTaken += f.bytes;
      return { name: f.name, mimeType: f.mimeType, buf: Buffer.concat(f.parts), release: () => f.releases.forEach(r => r()) };
    }
    function dropArriving() {
      arriving?.releases.splice(0).forEach(r => r());
      arriving?.parts.splice(0);
    }
    let startRequested = false; // a failed start closes the socket, so this never needs resetting
    const MAX_MATERIALS_CHARS = 30_000;
    let materialsContext = '';  // final assembled context, handed to the client for resume
    // Pasted notes arrive as a pre-session `materials_text` frame, never in the URL
    // (URLs land in Cloud Run request logs and have a length cap).
    let materials = '';
    // Learn Mode explanations covered by this session (pre-session `learn_index` frame).
    let learnIndex: LearnIndexEntry[] = [];
    // Set when this session was started from the Open Questions page to answer one specific
    // question. Only the question text travels — never the old transcript, which would cost far
    // more tokens than it is worth. The topic name alone re-establishes enough context.
    let seedQuestion = '';

    // Resume state (set by a `resume` frame before ready_to_start)
    let resumed = false;
    let elapsedBaseMs = 0;
    let handleIssuedAt = 0;
    let lastExchangeAt = 0;
    let rejoining = false;   // the Gemini session has been swapped behind this same socket at least once
    let resumeMaterialsContext = '';
    const resumeHandles = new Map<string, string>();  // Gemini session-resumption handle, keyed 'solo'
    let digestSummary = '';
    let teacherTurns = 0;

    // Blackout: buffer instead of discard, flush in order when the window lifts.
    const blackoutBuffer: string[] = []; // '' marks the end of the teacher's turn
    let heldAudioChars = 0;
    function holdAudio(base64: string) {
      blackoutBuffer.push(base64);
      heldAudioChars += base64.length;
      while (heldAudioChars > MAX_HELD_AUDIO_CHARS) heldAudioChars -= blackoutBuffer.shift()!.length;
    }
    let blackoutFlushTimer: ReturnType<typeof setTimeout> | null = null;
    let speechEndSettleTimer: ReturnType<typeof setTimeout> | null = null;

    // Transcription that arrives before teacherHasSpoken is held, not dropped.
    const pendingTeacherTranscript: { text: string; ts: number }[] = [];
    const PENDING_TRANSCRIPT_WINDOW_MS = 3000;

    // Token telemetry (estimates) — the diagnosis if a 1007 ever recurs.
    const tokenEstimate = { audioSec: 0, textChars: 0, frames: 0 };
    function estimatedTokens(): number {
      return Math.round(tokenEstimate.audioSec * 32 + tokenEstimate.textChars / 4 + tokenEstimate.frames * 258);
    }

    // Session ref
    let session: LiveSession | null = null;
    const sessionOpenedAt = new Map<string, number>();
    let studentTranscriptBuf = '';
    // The teacher has said something the student has not finished answering; a swap now would lose the answer.
    let replyOwed = false;
    let interrupted = false; // the next turnComplete ends the reply before, not the one owed
    let replyOpen = false;   // Gemini has begun a reply and not ended it: its audio comes before its first words
    const midExchange = () => teacherSpeaking || speechEndSettleTimer || teacherTranscriptBuf || replyOwed || studentTranscriptBuf;
    let sent = 0, arrived = 0; // characters: each ping carries `sent`, and its pong brings it back

    function sendJson(data: object) {
      try {
        if (socket.bufferedAmount > MAX_UNSENT_BYTES) return socket.terminate();
        if (socket.readyState !== WebSocket.OPEN) return;
        const text = JSON.stringify(data);
        sent += text.length;
        socket.send(text);
      } catch (e) {
        console.error('[Poken] sendJson failed (socket may be closing):', e);
      }
    }
    function sendDebug(level: 'info' | 'warn' | 'error', message: string) {
      sendJson({ type: 'debug', level, message });
    }
    function fatal(message: string) {
      sendJson({ type: 'error', message });
      setTimeout(() => { if (socket.readyState === WebSocket.OPEN) socket.close(); }, ERROR_FLUSH_DELAY_MS);
    }

    function sendToSession(input: types.LiveSendRealtimeInputParameters) {
      try { session?.sendRealtimeInput(input); } catch (_) {}
    }
    const heldTexts: string[] = [];
    // False until the greeting or resume note has gone out: anything sent before it would be read
    // first, and the note's "stay silent and wait" would then cut off the answer.
    let primed = false;
    function sendText(text: string) {
      if (!session || !primed) { // the Gemini session is opening or being swapped
        if (heldTexts.length < 50) heldTexts.push(text); // more than a minute of typing
        return;
      }
      tokenEstimate.textChars += text.length;
      sendToSession({ text });
    }
    function sendImage(base64: string) {
      tokenEstimate.frames += 1;
      sendToSession({ video: { data: base64, mimeType: 'image/jpeg' } });
    }
    function sendAudio(base64: string) {
      if (!session) {
        // The Gemini session is being swapped — hold audio; the next open flushes it in order.
        holdAudio(base64);
        return;
      }
      tokenEstimate.audioSec += (base64.length * 0.75) / 32000; // PCM16 mono @16k = 32000 bytes/s
      sendToSession({ audio: { data: base64, mimeType: 'audio/pcm;rate=16000' } });
    }

    // Keep the connection alive through HTTP/1.1 proxies that drop idle sockets, and end one whose other side
    // has vanished: it would keep its place and its Gemini session. Any bytes count, so a 1 MB message still
    // arriving over a slow link (its pong queued behind it) is a sign of life.
    // So is a long answer that a slow link (16 KB/s, 400,000 characters between pings) may still be receiving.
    let heard = true, quiet = 0;
    request.socket.on('data', () => { heard = true; });
    socket.on('pong', d => { arrived = Math.max(arrived, Number(d) || 0); });
    const pingTimer = setInterval(() => setImmediate(() => { // setImmediate: a pong already waiting is read first
      if (heard) quiet = 0;
      else if (++quiet > (sent - arrived) / 400_000) return socket.terminate();
      heard = false;
      try { if (socket.readyState === WebSocket.OPEN) socket.ping(String(sent)); } catch (_) {}
    }), 25_000);

    // ── Handover ───────────────────────────────────────────────────────────
    function buildDigest(): string {
      const tail = sessionLog
        .slice(-20)
        .map(e => `${e.role === 'teacher' ? 'Teacher' : e.name}: ${e.text}`)
        .join('\n')
        .slice(-2000);
      return [digestSummary ? `Covered so far: ${digestSummary}` : '', tail].filter(Boolean).join('\n\n');
    }

    function buildResumeToken(opts: { dropHandles?: boolean } = {}): ResumeToken {
      const handles: Record<string, string> = {};
      if (!opts.dropHandles) resumeHandles.forEach((h, id) => { handles[id] = h; });
      const elapsedMs = elapsedBaseMs + (Date.now() - connectedAt);
      const logTail: SessionEntry[] = [];
      for (let i = sessionLog.length - 1, chars = 0; i >= 0 && logTail.length < RESUME_TAIL_ENTRIES && chars < RESUME_TAIL_CHARS; i--) {
        const text = sessionLog[i].text.slice(0, MAX_TEXT_INPUT_CHARS);
        chars += text.length;
        logTail.unshift({ ...sessionLog[i], text });
      }
      // What the teacher typed or shared that no session has received yet. Notes about language, persona
      // and media are left out: the next connection sets those up itself.
      const held: string[] = [];
      for (let i = heldTexts.length - 1, chars = 0; i >= 0; i--) {
        const text = heldTexts[i];
        if (text.startsWith('[SYSTEM]') || text.startsWith('[MEDIA]') || text === VISION_SCREENSHOT_NOTE) continue;
        if (chars + text.length > RESUME_HELD_CHARS) continue; // a big file note must not push out typed lines
        chars += text.length;
        held.unshift(text);
      }
      return {
        held,
        links: [...pendingLinks],
        v: 1,
        key,
        topic, persona, language, video,
        handles,
        handleAt: handleIssuedAt,
        lastExchangeAt,
        digest: digestSummary, // the recent lines travel in logTail; a digest holding them too told them again
        logTail,
        elapsedMs,
        issuedAt: Date.now(),
      };
    }

    function pushSessionState() {
      sendJson({ type: 'session_state', resumeToken: buildResumeToken() });
    }

    /** Ask the client to reconnect with a resume token. Idempotent. */
    function beginHandover(reason: string, opts: { dropHandles?: boolean } = {}) {
      if (handoverStarted || tearingDown || socket.readyState !== WebSocket.OPEN) return;
      handoverStarted = true;
      logPendingWords(); // the token is all the next connection knows
      console.log(`[Poken] Handover (${reason}) | est tokens=${estimatedTokens()} | handles=${opts.dropHandles ? 0 : resumeHandles.size}`);
      sendDebug('warn', `Session handover: ${reason}`);
      sendJson({ type: 'session_handover', reason, resumeToken: buildResumeToken(opts) });
    }

    /** Puts what has been said but not yet processed in the log. */
    function logPendingWords() {
      if (speechEndSettleTimer) { clearTimeout(speechEndSettleTimer); speechEndSettleTimer = null; }
      const teacher = teacherTranscriptBuf.trim(), student = studentTranscriptBuf.trim();
      teacherTranscriptBuf = studentTranscriptBuf = '';
      if (teacher) logTurn('teacher', 'Teacher', teacher);
      if (student) logTurn('student', 'Student', student);
    }

    /** Hands over in a pause, so no sentence or reply is split between two connections. After 20 s it stops waiting. */
    async function handoverInPause() {
      for (const end = Date.now() + 20_000; midExchange() && Date.now() < end;) {
        if (tearingDown) return;
        await new Promise(r => setTimeout(r, 100));
      }
      if (teacherSpeaking && !tearingDown) {
        closeTeacherTurn();
        await new Promise(r => setTimeout(r, SPEECH_END_SETTLE_MS));
      }
      beginHandover('request timeout');
    }

    const startDeadline = setTimeout(() => { if (!startRequested) socket.close(1008, 'not started'); }, START_DEADLINE_MS);
    // Cloud Run closes the request — and this socket — at --timeout; hand the client over first.
    const handoverTimer = setTimeout(handoverInPause, Math.max(5_000, SESSION_TIMEOUT_MS - HANDOVER_LEAD_MS));

    async function refreshDigestSummary() {
      const transcript = sessionLog.slice(-40).map(e => `${e.role === 'teacher' ? 'Teacher' : e.name}: ${e.text}`).join('\n');
      if (!transcript) return;
      try {
        const result = await ai.models.generateContent({
          model: FAST_MODEL,
          contents: [{ role: 'user', parts: [{ text:
            `A teacher is explaining "${topic}" to AI students. In at most 120 words, summarize what has been covered so far and any errors the students made that the teacher corrected. Plain text, no preamble.` +
            (digestSummary ? `\n\nPrevious summary:\n${digestSummary}\n\n` : '\n\n') +
            `Recent transcript:\n${transcript}`
          }] }],
        });
        const text = result.text?.trim();
        if (text) digestSummary = text.slice(0, 1200);
      } catch (_) {}
    }

    /** The Live session gets resumption + compression; the handle rides in on resume. */
    function liveConfig(voice: string, systemInstruction: string, handle?: string): types.LiveConnectConfig {
      return {
        responseModalities: [Modality.AUDIO],
        outputAudioTranscription: {},
        inputAudioTranscription: {},
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } },
        systemInstruction,
        contextWindowCompression: { slidingWindow: {} },
        sessionResumption: handle ? { handle } : {},
      };
    }

    function resumeBlock(): string {
      const digest = buildDigest();
      return `[RESUME] You are rejoining a lesson already in progress on "${topic}". Do NOT greet again. Do NOT mention reconnecting or any interruption. ` +
        (digest ? `Here is what has happened so far:\n${digest}\n\n` : '') +
        `Continue exactly as before: stay silent and wait for the teacher to speak next.`;
    }

    const reopenTimes: number[] = [];
    /**
     * Called from the live session's onclose. Gemini closes sessions for its own reasons
     * (goAway, and an intermittent 1007 "audio content type not supported" that lands mid-reply
     * with no audio from us) — every close is recovered in place, bounded to 3 per minute so a
     * persistently rejected session still ends with a visible error instead of a loop.
     */
    function onGeminiClosed(id: string, code: number, reason: string) {
      if (tearingDown) return;
      if (!sessionReady) return; // startup failure is reported by the connect catch
      const now = Date.now();
      const age = now - (sessionOpenedAt.get(id) ?? now);
      while (reopenTimes.length && now - reopenTimes[0] > 60_000) reopenTimes.shift();
      if (reopenTimes.length >= 3) {
        fatal(`Live session ended (code ${code}${reason ? ': ' + reason : ''})`);
        return;
      }
      reopenTimes.push(now);
      // A session that died young was probably rejected as resumed; rebuild it from the digest.
      if (age < 10_000 && (resumed || rejoining)) resumeHandles.delete(id);
      reopenGemini(`Gemini session closed after ${Math.round(age / 1000)}s (code ${code}${reason ? ': ' + reason.slice(0, 80) : ''})`);
    }

    let reopenInFlight = false;
    /**
     * Swap the Gemini session behind this same browser socket — on goAway (Gemini's ~10-minute
     * connection limit) or a mid-lesson close. With the resumption handle the model keeps its
     * memory and the teacher never notices; the client handover is reserved for the request timeout.
     */
    async function reopenGemini(reason: string) {
      if (reopenInFlight || tearingDown || handoverStarted || socket.readyState !== WebSocket.OPEN) return;
      reopenInFlight = true;
      rejoining = true;
      console.log(`[Poken] Reopening Gemini session in place (${reason}) | handle=${resumeHandles.has('solo')} | est tokens=${estimatedTokens()}`);
      sendDebug('warn', `Reopening Gemini session: ${reason}`);
      const cut = studentTranscriptBuf.trim(); // a reply cut off here will never get its turn_complete
      if (cut) {
        studentTranscriptBuf = '';
        logTurn('student', 'Student', cut);
        sendJson({ type: 'turn_complete' });
      }
      const old = session;
      session = null; // teacher audio queues in blackoutBuffer until the new session opens
      primed = false;
      replyOpen = interrupted = replyOwed = false; // the reply before went with its session
      try { old?.close(); } catch (_) {}
      try {
        await startSolo(materialsContext);
      } finally {
        reopenInFlight = false;
      }
    }

    function handleSessionMeta(id: string, msg: types.LiveServerMessage) {
      const upd = msg.sessionResumptionUpdate;
      if (upd?.resumable && upd.newHandle && resumeHandles.get(id) !== upd.newHandle) {
        resumeHandles.set(id, upd.newHandle);
        handleIssuedAt = Date.now();
        // A token pushed only on teacher turns would carry a handle from before the model's
        // reply; refresh it whenever Gemini issues a newer one so resume never loses a turn.
        if (sessionReady) pushSessionState();
      }
      if (msg.goAway) {
        const why = `Gemini goAway${msg.goAway.timeLeft ? ' (' + msg.goAway.timeLeft + ' left)' : ''}`, due = session;
        // goAway comes well ahead of the close, so let an exchange in progress finish first, for up to 8 s. The
        // reply is not on its way until a moment after the teacher stops, so their turn counts too.
        const by = Date.now() + 8_000;
        const swapWhenQuiet = () => {
          if (session !== due || tearingDown) return;
          if (midExchange() && Date.now() < by) setTimeout(swapWhenQuiet, 200);
          else reopenGemini(why);
        };
        swapWhenQuiet();
      }
    }

    // ── Teacher speech plumbing ────────────────────────────────────────────
    function markTeacherSpoken(source: string) {
      if (teacherHasSpoken) return;
      teacherHasSpoken = true;
      sendDebug('info', `Teacher speech detected (${source})`);
      const cutoff = Date.now() - PENDING_TRANSCRIPT_WINDOW_MS;
      const flush = pendingTeacherTranscript.filter(p => p.ts >= cutoff);
      pendingTeacherTranscript.length = 0;
      for (const p of flush) ingestTeacherTranscript(p.text);
    }

    /** Switch the live session language: model instruction, transcript filters, client, resume token. */
    function switchLanguage(next: string, source: 'request' | 'detected') {
      if (!ALLOWED_SESSION_LANGUAGES.has(next) || next === language) return;
      const prev = language;
      spokenBefore.add(scriptOfLanguage(prev));
      language = next;
      rawTeacherWindow = '';
      console.log(`[Poken] Language ${prev} → ${next} (${source})`);
      sendDebug('info', `Session language switched to ${next} (${source})`);
      const chars = next === 'Simplified Chinese' ? ' using simplified characters (简体字) exclusively' : '';
      sendText(source === 'request'
        ? `[SYSTEM] The teacher asked to switch languages. The session language is now ${next}. Reply with one short sentence in ${next}${chars} confirming, then continue the lesson entirely in ${next}.`
        : `[SYSTEM] The teacher is now speaking ${next}. The session language is now ${next}. From this point on speak ONLY ${next}${chars}. Do not comment on the change — just continue naturally.`);
      sendJson({ type: 'language_changed', language: next, source });
      pushSessionState();
      // Characters stripped before the switch was recognised belong to the teacher's sentence — put them back.
      let recovered = transcriptChunk(droppedRaw, next);
      // Keep the word break after a Latin symbol that was already shown.
      if (!/\p{Script=Latin}$/u.test(teacherTranscriptBuf)) recovered = recovered.trimStart();
      foreignRun = false;
      droppedRaw = '';
      if (recovered) {
        teacherTranscriptBuf = joinChunk(teacherTranscriptBuf, recovered);
        sendJson({ type: 'teacher_transcript', text: recovered });
      }
    }

    /** Script-level auto-detection over a rolling window of raw (unfiltered) transcript text. */
    function autoDetectLanguage(rawChunk: string) {
      rawTeacherWindow = (rawTeacherWindow + rawChunk).slice(-80);
      // Back to a language of this lesson: one sentence is enough. A new one needs more, as accented speech is
      // sometimes written down in another script.
      const latest = spokenScript(rawTeacherWindow);
      const script = latest && spokenBefore.has(latest) ? latest : dominantScript(rawTeacherWindow);
      if (!script || script === scriptOfLanguage(language)) return;
      if (script === 'Latin' && !speaksLatin(rawTeacherWindow)) return;
      switchLanguage(SCRIPT_LANGUAGE[script], 'detected');
    }

    /** Teacher ASR chunk: language-enforced, logged, relayed. */
    function ingestTeacherTranscript(rawChunk: string) {
      if (!teacherHasSpoken) {
        pendingTeacherTranscript.push({ text: rawChunk, ts: Date.now() });
        if (pendingTeacherTranscript.length > 20) pendingTeacherTranscript.shift();
        return;
      }
      autoDetectLanguage(rawChunk); // before enforcement, which would strip a new script entirely
      const chunk = transcriptChunk(rawChunk, language);
      // "a" or "ma" right after held-back words is more of that sentence: kept with it, or a switch would reorder it.
      const trailing = foreignRun && scriptOfLanguage(language) !== 'Latin' && /^\s*[A-Za-z][a-z]?\s*$/.test(rawChunk);
      if (!chunk || trailing) { if (rawChunk.trim()) { droppedRaw += rawChunk; foreignRun = true; } return; }
      foreignRun = false;
      teacherTranscriptBuf = joinChunk(teacherTranscriptBuf, chunk);
      sendJson({ type: 'teacher_transcript', text: chunk });
      // Words held back by a new session are transcribed after speech_end has already settled: settle again.
      // Every word restarts the wait, or a slow transcript is logged in two pieces, with a word cut in half.
      if (!teacherSpeaking && !reflectionRequested) {
        if (speechEndSettleTimer) speechEndSettleTimer.refresh();
        else speechEndSettleTimer = setTimeout(() => { speechEndSettleTimer = null; onTeacherSpeechEnd(); }, SPEECH_END_SETTLE_MS);
      }
    }

    function flushBlackout() {
      blackoutFlushTimer = null;
      if (!session || !blackoutBuffer.length) return; // startSolo() sets the timer again
      const chunks = blackoutBuffer.splice(0, blackoutBuffer.length);
      heldAudioChars = 0;
      sendDebug('info', `Blackout lifted — flushing ${chunks.length} buffered audio chunks`);
      for (const b64 of chunks) { if (b64) sendAudio(b64); else sendToSession({ audioStreamEnd: true }); }
    }

    function onTeacherAudio(data: Buffer) {
      markTeacherSpoken('first audio');
      const b64 = data.toString('base64');
      const sinceOpen = Date.now() - sessionStartedAt;
      if (sinceOpen < AUDIO_BLACKOUT_MS) {
        holdAudio(b64);
        if (!blackoutFlushTimer) blackoutFlushTimer = setTimeout(flushBlackout, AUDIO_BLACKOUT_MS - sinceOpen);
        sendDebug('info', `Audio buffered (blackout: ${AUDIO_BLACKOUT_MS - sinceOpen}ms left)`);
        return;
      }
      if (blackoutBuffer.length) flushBlackout();
      sendAudio(b64);
    }

    /** Process material_file: vision-analyze, then hand the text to the Live session. */
    async function processMaterialFile({ name, buf, mimeType }: SharedFile): Promise<string> {
      sendJson({ type: 'material_processing', filename: name });
      try {
        let { content, error, busy } = await takeTurn(buf.length, alive, () => extractMaterialTextWithFallback(name, buf, mimeType, alive));
        const cut = content.length > 20_000 || content.includes(CUT_MARK);
        content = shorten(content, 20_000);
        if (content) {
          // A later Gemini session without a resumption handle learns of the file only from here.
          // When it is full the oldest text goes: the files just shared are the ones being talked about.
          let all = materialsContext + '\n\n---\n[From file: ' + name + ']\n' + content;
          // Linked pages make room first: a link must not cost the teacher's notes or files.
          for (let less = ''; all.length > MAX_MATERIALS_CHARS * 2 && less !== all; ) {
            less = all;
            all = all.replace(/\n\n---\n\[The teacher shared a link:(?:(?!\n\n---\n)[\s\S])*/, '');
          }
          materialsContext = all.slice(-MAX_MATERIALS_CHARS * 2);
          sendJson({ type: 'session_context', materialsContext });
        }
        sendJson({ type: 'material_processed', filename: name, ...(content
          ? cut && { reason: `"${name}" was not read in full. Your student only has the first part of it.` }
          : { failed: true, reason: couldNotRead(name, busy) }) });
        if (content) return `[The teacher has shared a study material: "${name}".]\n\nContent:\n${content}`;
        return `[The teacher has shared a file: "${name}".]${error ? ` (${error})` : ''}`;
      } catch (e: any) {
        sendJson({ type: 'material_processed', filename: name, failed: true });
        return `[The teacher has shared a file: "${name}".] (analysis failed: ${e.message})`;
      }
    }

    /** Sends the silence and end marker that make Gemini finish transcribing the teacher's turn. */
    function closeTeacherTurn() {
      teacherSpeaking = false;
      replyOwed = true; // here, not when the words have settled: a quick reply can finish before that
      // Goes through onTeacherAudio so a session still in its blackout queues the silence like any audio.
      onTeacherAudio(Buffer.from(silencePcmBase64(AUDIO_TAIL_SILENCE_MS), 'base64'));
      // gemini-3.1-flash-live-preview only closes the teacher's turn on an explicit stream end; 2.5 tolerates it.
      if (blackoutBuffer.length) holdAudio(''); // after the audio it ends
      else sendToSession({ audioStreamEnd: true });
    }

    async function onTeacherSpeechEnd(media?: { camera?: boolean; whiteboard?: boolean; screen?: boolean }) {
      // "Please speak English" in a Chinese lesson is filtered out of the transcript, so read what was held back.
      const asked = droppedRaw && detectLanguageSwitchRequest(droppedRaw);
      if (asked) switchLanguage(asked, 'request'); // puts the held words back
      const text = teacherTranscriptBuf.trim();
      teacherTranscriptBuf = '';
      droppedRaw = '';
      if (!text) return;
      console.log(`[Poken][SpeechEnd] Teacher said ${text.length} chars`);
      console.log(`[Poken][Tokens] est≈${estimatedTokens()} (audio ${tokenEstimate.audioSec.toFixed(1)}s, text ${tokenEstimate.textChars} chars, frames ${tokenEstimate.frames}) | handles=${resumeHandles.size}`);

      logTurn('teacher', 'Teacher', text);
      lastExchangeAt = Date.now();
      teacherTurns++;
      const requested = detectLanguageSwitchRequest(text);
      if (requested) switchLanguage(requested, 'request');
      if (teacherTurns % 10 === 0) refreshDigestSummary().catch(() => {});
      pushSessionState();

      if (isVisionRefreshRequest(text)) {
        console.log('[Poken] Vision refresh requested via speech');
        sendJson({ type: 'request_screenshot' });
      }

      maybeCoach(text, media);
    }

    /** One coaching tip per COACHING_COOLDOWN_MS, for spoken and typed teacher turns alike. */
    function maybeCoach(text: string, media?: MediaFlags) {
      const now = Date.now();
      if (now <= coachingCooldown) return;
      if ((text.match(/\p{Script=Han}|[^\s\p{Script=Han}]+/gu)?.length ?? 0) < 12) return; // too short to coach, and must not consume the cooldown (Chinese has no spaces)
      coachingCooldown = now + COACHING_COOLDOWN_MS;
      generateCoachingTip(ai, topic, text, media ?? mediaState).then(tip => {
        if (tip) sendJson({ type: 'coaching_tip', tip });
      });
    }

    async function onStudentSpeech(name: string, text: string) {
      if (!text) return;
      logTurn('student', name, text);
      lastExchangeAt = Date.now();
      pushSessionState(); // or a connection dropping now resumes without this reply
      const emotion = await classifyEmotion(ai, text);
      if (emotion) sendJson({ type: 'emotion', state: emotion });
    }

    /** Typed teacher input. */
    const pendingLinks = new Set<string>();
    const typedEarly: string[] = []; // typed while the lesson was still being prepared: the page shows it as sent
    async function readLinks(urls: string[], skipped: string[] = []) {
      // Each notice goes as soon as it is known: a handover or a drop during a later fetch loses what is held back.
      const tell = (message: string) => { if (message) sendJson({ type: 'notice', message }); };
      tell(linkNotice([], [], skipped));
      for (const u of urls) {
        const note = allow(`link:${ip}`, 30) ? await fetchUrlContextNote(u) : null;
        pendingLinks.delete(u);
        if (!note) { tell(linkNotice([clip(u, 60)], [])); continue; }
        sendText(note.note);
        if (note.cut) tell(linkNotice([], [clip(u, 60)]));
        // A later Gemini session without a resumption handle learns of the page only from here.
        // Only while it fits: a link must not push the teacher's own notes out.
        const more = materialsContext + '\n\n---\n' + note.note;
        if (!materialsContext.includes(note.note) && more.length <= MAX_MATERIALS_CHARS * 2) {
          materialsContext = more;
          sendJson({ type: 'session_context', materialsContext });
        }
      }
      if (urls.length) pushSessionState(); // the page's token must not have them fetched again
    }

    function onTextInput(userText: string) {
      // With a reply under way, or one owed and not yet begun, the next turnComplete may be for that one.
      if (replyOpen || replyOwed) interrupted = true;
      replyOwed = true;
      markTeacherSpoken('text input');
      const requested = detectLanguageSwitchRequest(userText);
      if (requested) switchLanguage(requested, 'request');
      sendText(userText);
      logTurn('teacher', 'Teacher', userText);
      lastExchangeAt = Date.now();
      if (++teacherTurns % 10 === 0) refreshDigestSummary().catch(() => {}); // a typed lesson needs its summary too
      const all = sharedUrls(userText, Infinity), urls = all.slice(0, 2);
      for (const u of urls) pendingLinks.add(u);
      pushSessionState();
      if (isVisionRefreshRequest(userText)) {
        console.log('[Poken] Vision refresh requested via text_input');
        sendJson({ type: 'request_screenshot' });
      }
      void readLinks(urls, all.slice(2));
      maybeCoach(userText);
    }

    // ── Session creation ───────────────────────────────────────────────────
    /** Build the materials string (pasted notes + analyzed files, or the resumed context), then create the Live session. */
    async function startSessionWithMaterials() {
      let fullMaterials = resumed ? resumeMaterialsContext : materials;
      const total = pendingMaterialFiles.length;
      const cut: string[] = !resumed && materials.length > MAX_MATERIALS_CHARS * 2 ? ['your notes'] : [];

      if (total > 0) {
        sendJson({ type: 'info', message: `Analyzing ${total} file${total > 1 ? 's' : ''} with AI vision...` });
        const results = await Promise.allSettled(
          // splice, not a copy: the bytes would otherwise stay in memory for the whole lesson.
          pendingMaterialFiles.splice(0).map(async (f, idx) => {
            sendJson({ type: 'material_progress', filename: f.name, status: 'processing', current: idx + 1, total });
            try {
              const { content, busy } = await takeTurn(f.buf.length, alive, () => extractMaterialTextWithFallback(f.name, f.buf, f.mimeType, alive));
              return { name: f.name, content, busy };
            } finally {
              f.release();
              sendJson({ type: 'material_progress', filename: f.name, status: 'done', current: idx + 1, total });
            }
          })
        );
        for (const r of results) {
          if (r.status === 'fulfilled' && r.value.content) {
            const { name, content } = r.value;
            fullMaterials += '\n\n---\n[From file: ' + name + ']\n' + shorten(content, MAX_MATERIALS_CHARS);
            if (content.includes(CUT_MARK) || content.length > MAX_MATERIALS_CHARS || fullMaterials.length > MAX_MATERIALS_CHARS * 2) cut.push(`"${name}"`);
          } else if (r.status === 'fulfilled') {
            notices.push(couldNotRead(r.value.name, r.value.busy));
          }
        }
      }
      fullMaterials = shorten(fullMaterials, MAX_MATERIALS_CHARS * 2);
      if (cut.length) notices.push(`Too long to read in full, or reading stopped early: ${cut.join(', ')}. Your student has only the first part, or none of it.`);
      materialsContext = fullMaterials;
      // The client holds this so a handover never re-runs vision analysis.
      sendJson({ type: 'session_context', materialsContext });

      if (socket.readyState !== WebSocket.OPEN) return;

      await startSolo(fullMaterials);
      if (!sessionReady) return; // it did not open
      void readLinks([...pendingLinks]); // what the last connection was still fetching
      for (const t of typedEarly.splice(0)) onTextInput(t);
    }

    /** ai.live.connect only settles when the socket opens, so a refused handshake (bad key, no quota)
     *  would leave the teacher on "Preparing…" forever. This rejects on an early close, error or timeout. */
    async function openLive(config: types.LiveConnectConfig, callbacks: any): Promise<LiveSession> {
      let settled = false;
      let fail!: (e: Error) => void;
      const failed = new Promise<never>((_, reject) => { fail = reject; });
      failed.catch(() => {}); // it also fires on an ordinary close later, when nobody is waiting
      const timer = setTimeout(() => fail(new Error('timed out')), LIVE_CONNECT_TIMEOUT_MS);
      const opening = ai.live.connect({
        model,
        config,
        callbacks: {
          ...callbacks,
          onopen: () => { if (!settled) callbacks.onopen(); },
          onerror: (e: any) => { callbacks.onerror(e); fail(new Error(e?.message || 'connection refused')); },
          onclose: (e: any) => { callbacks.onclose(e); fail(new Error(`closed (code ${e?.code})`)); },
        },
      });
      try {
        return await Promise.race([opening, failed]);
      } catch (e) {
        opening.then(late => late.close()).catch(() => {}); // opened after we gave up
        throw e;
      } finally {
        settled = true;
        clearTimeout(timer);
      }
    }

    /** openLive with the resumption handle; if the handle is refused, fall back to a fresh session + [RESUME] digest. */
    async function connectLive(id: string, cfg: (handle?: string) => types.LiveConnectConfig, callbacks: any): Promise<LiveSession> {
      const handle = resumeHandles.get(id);
      if (handle) {
        try {
          return await openLive(cfg(handle), callbacks);
        } catch (e: any) {
          console.warn(`[Poken] Resume handle rejected for ${id}, starting fresh: ${e.message ?? e}`);
          resumeHandles.delete(id);
        }
      }
      return await openLive(cfg(), callbacks);
    }

    /**
     * After onopen: either greet (fresh) or silently resume. Takes a getter because
     * onopen fires synchronously inside ai.live.connect(), before the awaited
     * session binding exists — the 400ms delay is what makes the read safe.
     */
    function afterOpen(getSess: () => LiveSession | null, id: string, greeting: string) {
      sessionOpenedAt.set(id, Date.now());
      // Always send the digest on a resume, even with a handle: Gemini's resumption handle lags
      // its own state by a few seconds, so a handle issued right after an exchange can resume a
      // model that is missing that exchange (seen: the student forgot a word taught 4s earlier).
      // A redundant reminder to a model that does remember is harmless; a lost turn is not.
      // A swap or reconnect before anyone has said anything still owes the question the teacher came back to answer.
      const text = ((resumed || rejoining) && (!seedQuestion || sessionLog.length)) ? resumeBlock() : greeting;
      setTimeout(() => {
        const sess = getSess();
        if (!sess || sess !== session) return; // replaced meanwhile; the next one gets the held texts
        try { sess.sendRealtimeInput({ text }); } catch (_) {}
        primed = true;
        const held = heldTexts.splice(0);
        for (const t of held) sendText(t);
        if (held.length) pushSessionState(); // the page's token must not deliver them again
      }, GREETING_KICK_DELAY_MS);
    }

    async function startSolo(fullMaterials: string) {
      const instruction = getStudentInstruction(topic, persona, fullMaterials, video, language);
      let sess: LiveSession | null = null;
      try {
        sess = await connectLive('solo', (h) => liveConfig('Zephyr', instruction, h), {
          onopen: () => {
            console.log(`[Poken] Live session opened${resumeHandles.has('solo') ? ' (resumed)' : ''}`);
            sendDebug('info', `Gemini Live session opened${resumeHandles.has('solo') ? ' (resumed)' : ''}`);
            sessionStartedAt = Date.now();
            if (rejoining) {
              sendJson({ type: 'info', message: `Reconnected — keep going: ${topic}` });
            } else {
              sendJson({ type: 'session_ready' });
              sendJson({ type: 'info', message: resumed ? `Reconnected. Keep going: ${topic}` : `Your student is ready. Start explaining: ${topic}` });
              if (notices.length) sendJson({ type: 'notice', message: notices.splice(0).join(' ') });
            }
            afterOpen(() => sess, 'solo', seedQuestion
              ? `The teacher came back specifically to answer a question you asked them last time. Greet them in one short sentence in ${language}, then immediately ask this question again, in your own words, as the same curious student: "${seedQuestion}". Ask ONLY that one question and then wait silently for their answer. Do not preface it with a summary of last time, and do not ask anything else.`
              : `Say a short greeting out loud in ${language} right now (e.g. "Hi, ready when you are!" or "Hey there!"). Say ONLY this greeting — nothing else. Do NOT ask a question. Do NOT mention the topic. Just greet and wait silently.`);
          },
          onmessage: (message: types.LiveServerMessage) => {
            // A session we already replaced still delivers what was on its way. Only the teacher's words
            // are wanted from it: its reply has been closed, and its handle and goAway are out of date.
            const replaced = !!sess && sess !== session;
            if (!replaced) handleSessionMeta('solo', message);
            if (message.serverContent?.inputTranscription?.text) {
              ingestTeacherTranscript(message.serverContent.inputTranscription.text);
            }
            if (replaced) return;
            if (message.serverContent?.outputTranscription?.text) {
              const chunk = transcriptChunk(message.serverContent.outputTranscription.text, language);
              if (chunk) {
                studentTranscriptBuf = joinChunk(studentTranscriptBuf, chunk);
                sendJson({ type: 'transcript', text: chunk });
              }
            }
            if (message.serverContent?.modelTurn?.parts) {
              for (const part of message.serverContent.modelTurn.parts) {
                if (part.inlineData?.data) sendJson({ type: 'audio', base64: part.inlineData.data });
              }
            }
            if (message.serverContent?.modelTurn || message.serverContent?.outputTranscription) replyOpen = true;
            if (message.serverContent?.interrupted) interrupted = true;
            if (message.serverContent?.turnComplete) {
              sendJson({ type: 'turn_complete' });
              const full = studentTranscriptBuf.trim();
              studentTranscriptBuf = '';
              if (full) onStudentSpeech('Student', full);
              if (!interrupted) replyOwed = false;
              replyOpen = interrupted = false;
            }
          },
          onerror: (e: any) => {
            console.error('[Poken] Session error:', e?.message ?? JSON.stringify(e));
            sendDebug('error', `Gemini session error: ${e?.message ?? JSON.stringify(e)}`);
          },
          onclose: (e: any) => {
            if (!sess || sess !== session) return; // a session we already replaced
            console.log('[Poken] Live session closed:', e?.code, e?.reason || '');
            sendDebug('error', `Gemini session closed: code ${e?.code}${e?.reason ? ', reason: ' + e.reason : ''}`);
            onGeminiClosed('solo', e?.code, e?.reason || '');
          },
        });
        if (tearingDown) { try { sess.close(); } catch (_) {} return; } // the teacher left while it was opening
        session = sess;
        sessionReady = true;
        // Audio held during a swap goes out once the new session's blackout window lifts.
        if (blackoutBuffer.length && !blackoutFlushTimer) blackoutFlushTimer = setTimeout(flushBlackout, AUDIO_BLACKOUT_MS);
      } catch (e: any) {
        console.error('[Poken] Failed to connect to Live API:', e);
        sendDebug('error', `Failed to connect to Gemini Live API: ${e.message}`);
        if (rejoining) beginHandover(`Gemini reopen failed: ${e.message}`);
        else fatal(`Failed to connect: ${e.message}`);
      }
    }

    // ── Message handler ────────────────────────────────────────────────────
    socket.on('message', (data: Buffer, isBinary: boolean) => { try {
      if (isBinary) {
        // Small chunks count as 1 KB, so the limit also bounds how many there are.
        if (sessionReady && data.length <= MAX_AUDIO_BYTES && allow(`audio:${id}`, AUDIO_BYTES_PER_MIN, 60_000, Math.max(data.length, 1024))) {
          teacherSpeaking = true; // after a reconnect the speech_start went to the old connection
          onTeacherAudio(data);
        }
        return;
      }
      if (!allow(`message:${id}`, MESSAGES_PER_MIN)) return socket.close(1008, 'too many messages');
      let parsed: any;
      try { parsed = JSON.parse(data.toString()); } catch (_) { return; }
      if (!parsed || typeof parsed !== 'object') return;

      // Pre-session: only the messages below; everything else is dropped.
      if (!sessionReady) {
        if (parsed.type === 'text_input' && typeof parsed.text === 'string' && parsed.text.trim()) {
          if (typedEarly.length < 20) typedEarly.push(clip(parsed.text.trim(), MAX_TEXT_INPUT_CHARS));
          else sendJson({ type: 'notice', message: 'That message was not sent. Wait until your student is ready, then try again.', refused: clip(parsed.text.trim(), MAX_TEXT_INPUT_CHARS) });
          sendJson({ type: 'typed_ok' }); // answered too, or the page sends it again on a later connection
          return;
        }
        if (parsed.type === 'materials_text' && typeof parsed.text === 'string') {
          materials = clip(parsed.text, MAX_MATERIALS_CHARS * 2 + 1); // one over shows it was cut
          const links = typeof parsed.pasted === 'string' ? sharedUrls(parsed.pasted, Infinity) : [];
          if (links.length) notices.push(`Your student hasn't opened ${clip(links[0], 60)}${links.length > 1 ? ' or the other links' : ''} in your notes. Paste ${links.length > 1 ? 'them' : 'it'} into the chat during the lesson.`);
          return;
        }
        if (parsed.type === 'learn_index') {
          learnIndex = parseLearnIndex(parsed.nodes);
          return;
        }
        if (parsed.type === 'seed_question' && typeof parsed.question === 'string') {
          seedQuestion = clip(parsed.question.trim(), 1000);
          return;
        }
        if (parsed.type === 'material_file') {
          // A slow upload is not an idle connection. Only a full-sized piece counts.
          if (!startRequested && data.length >= 100_000 && Date.now() - connectedAt < START_LIMIT_MS) startDeadline.refresh();
          const file = takeFilePiece(parsed, startRequested ? 'The lesson is still starting. Share that file again in a moment.' : '');
          if (file && 'refused' in file) notices.push(file.refused);
          else if (file) pendingMaterialFiles.push(file);
          return;
        }
        if (parsed.type === 'resume' && parsed.token && parsed.token.v === 1 && !resumed && !startRequested) {
          const t = parsed.token as ResumeToken;
          resumed = true; // the token itself is not kept: a hostile one can hold 1 MB of anything
          elapsedBaseMs = Number(t.elapsedMs) || 0;
          handleIssuedAt = Number(t.handleAt) || 0;
          lastExchangeAt = Number(t.lastExchangeAt) || 0;
          resumeMaterialsContext = clip(parsed.materialsContext, MAX_MATERIALS_CHARS * 2);
          resumeHandles.clear();
          const handle = t.handles?.solo;
          if (typeof handle === 'string' && handle && handle.length <= MAX_HANDLE_CHARS) resumeHandles.set('solo', handle);
          digestSummary = clip(t.digest, 4000);
          for (const e of (Array.isArray(t.logTail) ? t.logTail : []).slice(-RESUME_TAIL_ENTRIES)) {
            if (e && typeof e.text === 'string') logTurn(e.role === 'teacher' ? 'teacher' : 'student', clip(e.name, 100), clip(e.text, MAX_TEXT_INPUT_CHARS), Number(e.time) || Date.now());
          }
          // The token is whatever the page sends, so the limits apply again on the way in. A file note cut here
          // loses nothing: the file's text is in materialsContext.
          for (let i = 0, chars = 0, list = (Array.isArray(t.held) ? t.held : []).slice(-50); i < list.length; i++) {
            const h = clip(list[i], MAX_TEXT_INPUT_CHARS);
            if (h && (chars += h.length) <= RESUME_HELD_CHARS) heldTexts.push(h);
          }
          const links = (Array.isArray(t.links) ? t.links : []).slice(0, 4).map(u => clip(u, MAX_TEXT_INPUT_CHARS)).join(' ');
          for (const u of sharedUrls(links, 4)) pendingLinks.add(u);
          teacherHasSpoken = true; // mid-lesson: never gate transcription on resume
          console.log(`[Poken] Resume requested | handles=${resumeHandles.size} | log=${sessionLog.length} | elapsed=${Math.round((t.elapsedMs || 0) / 1000)}s`);
          sendDebug('info', `Resuming session (${resumeHandles.size} Gemini handle${resumeHandles.size === 1 ? '' : 's'})`);
          return;
        }
        if (parsed.type === 'ready_to_start') {
          if (startRequested) return; // each start opens a Gemini session and reads every file again
          startRequested = true;
          clearTimeout(startDeadline);
          startSessionWithMaterials().catch(err => {
            console.error('[Poken] startSessionWithMaterials failed:', err);
            fatal(`Failed to start: ${err?.message ?? err}`);
          });
          return;
        }
        return;
      }

      const msg = parsed;
      switch (msg.type) {
        case 'speech_start':
          markTeacherSpoken('speech_start');
          teacherSpeaking = true;
          // Resumed within the settle window: the next speech_end processes the combined buffer.
          if (speechEndSettleTimer) { clearTimeout(speechEndSettleTimer); speechEndSettleTimer = null; }
          // Interruption is NOT triggered here — speech_start fires on any noise.
          return;
        case 'speech_end': {
          closeTeacherTurn();
          if (speechEndSettleTimer) clearTimeout(speechEndSettleTimer);
          // Only yes or no: these words go into a prompt.
          const media = msg.media && { camera: !!msg.media.camera, whiteboard: !!msg.media.whiteboard, screen: !!msg.media.screen };
          speechEndSettleTimer = setTimeout(() => {
            speechEndSettleTimer = null;
            onTeacherSpeechEnd(media);
          }, SPEECH_END_SETTLE_MS);
          return;
        }
        case 'request_reflection':
          if (reflectionRequested) return;
          reflectionRequested = true;
          (async () => {
            // End often comes right after the last sentence, whose transcript is still on its way.
            if (teacherSpeaking) closeTeacherTurn();
            else if (!speechEndSettleTimer && !teacherTranscriptBuf) return;
            const blackoutLeft = Math.max(0, AUDIO_BLACKOUT_MS - (Date.now() - sessionStartedAt)); // speech still held back
            await new Promise(r => setTimeout(r, SPEECH_END_SETTLE_MS + blackoutLeft));
          })().then(() => {
            if (tearingDown) return;
            logPendingWords();
            pushSessionState(); // if the connection drops now, the page asks again with these words included
            return generateReflection(ai, topic, sessionLog, language, learnIndex, seedQuestion).then(data => sendJson({ type: 'reflection', data }));
          });
          return;
        case 'text_input':
          if (typeof msg.text !== 'string' || !msg.text.trim()) return;
          if (allow(`typed:${id}`, TYPED_PER_MIN)) onTextInput(clip(msg.text.trim(), MAX_TEXT_INPUT_CHARS));
          else sendJson({ type: 'notice', message: 'That message was not sent. Wait a minute, then try again.', refused: clip(msg.text.trim(), MAX_TEXT_INPUT_CHARS) });
          // After a handover has begun the next connection does not know this line, so the page sends it again.
          if (!handoverStarted) sendJson({ type: 'typed_ok' });
          return;
        case 'set_persona': {
          // Mid-lesson persona switch, same mechanism as switchLanguage: a [SYSTEM] note, no reopen.
          // The resume token carries `persona`, so a handover rebuilds with the new one.
          const next = typeof msg.persona === 'string' ? msg.persona : '';
          if (!Object.hasOwn(PERSONA_TRAITS, next) || next === persona) return;
          console.log(`[Poken] Persona ${persona} → ${next}`);
          persona = next;
          sendText(`[SYSTEM] The teacher changed which student you are. From now on, drop your previous persona entirely and take on this one:\n${PERSONA_TRAITS[next]}\nDo not announce or comment on the change — just continue the lesson as this student, keeping everything you have learned so far.`);
          sendDebug('info', `Persona switched to ${next}`);
          sendJson({ type: 'persona_changed', persona: next });
          pushSessionState();
          return;
        }
        case 'media_state': {
          const parts: string[] = [];
          if (typeof msg.camera === 'boolean')     { mediaState.camera = msg.camera;         parts.push(`[MEDIA] Camera ${msg.camera ? 'ON' : 'OFF'}`); }
          if (typeof msg.whiteboard === 'boolean') { mediaState.whiteboard = msg.whiteboard; parts.push(`[MEDIA] Whiteboard ${msg.whiteboard ? 'ON' : 'OFF'}`); }
          if (typeof msg.screen === 'boolean')     { mediaState.screen = msg.screen;         parts.push(`[MEDIA] Screen share ${msg.screen ? 'ON' : 'OFF'}`); }
          if (parts.length) sendText(parts.join('. ') + '. Only claim to see content from sources that are ON.');
          return;
        }
        case 'video_frame':
          if (typeof msg.base64 === 'string' && allow(`picture:${id}`, PICTURES_PER_MIN)) sendImage(msg.base64);
          return;
        case 'vision_screenshot':
          // During a Gemini swap the picture cannot go, so neither may the note that says it is attached.
          if (session && typeof msg.base64 === 'string' && allow(`picture:${id}`, PICTURES_PER_MIN)) {
            sendImage(msg.base64);
            sendText(VISION_SCREENSHOT_NOTE);
          }
          return;
        case 'debug_reopen':
          // Test hook (never in production): exercise the in-place Gemini reopen on demand.
          if (process.env.NODE_ENV !== 'production') reopenGemini('debug_reopen');
          return;
        case 'material_file': {
          const file = takeFilePiece(msg);
          if (!file) return;
          if ('refused' in file) {
            // The page waits for an answer to every file it sends.
            sendJson({ type: 'material_processed', filename: file.name, failed: true, reason: file.refused });
            return;
          }
          console.log(`[Poken] Received study material (${file.mimeType})`);
          processMaterialFile(file)
            .then(sendText)
            .catch(e => {
              console.error('[Poken] material_file extract failed', e);
              sendText(`[The teacher has shared a file: "${file.name}".]`);
            })
            .finally(file.release);
          return;
        }
        default:
          return;
      }
    } catch (err: any) {
      // A malformed frame must never kill a session.
      console.error('[Poken] Message handler error (connection kept alive):', err);
      sendDebug('error', `Server message handler error: ${err?.message ?? err}`);
    } });

    function teardown() {
      tearingDown = true;
      clearTimeout(startDeadline);
      clearTimeout(handoverTimer);
      clearInterval(pingTimer);
      for (const f of pendingMaterialFiles.splice(0)) f.release();
      dropArriving();
      if (blackoutFlushTimer) { clearTimeout(blackoutFlushTimer); blackoutFlushTimer = null; }
      if (speechEndSettleTimer) { clearTimeout(speechEndSettleTimer); speechEndSettleTimer = null; }
      try { session?.close(); } catch (_) {}
    }

    socket.on('close', () => {
      console.log(`[Poken] Client disconnected${handoverStarted ? ' (after handover)' : ''}`);
      teardown();
    });

    socket.on('error', (e) => {
      console.error('[Poken] WebSocket error:', e);
      teardown();
    });
  });

  return server;
}

const server = buildServer();
export default server;
