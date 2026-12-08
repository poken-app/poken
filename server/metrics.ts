// Teach Mode session instrumentation.
//
// Everything that touches SUPABASE_SERVICE_KEY lives in this file and nowhere else, so the
// blast radius of the service key is one module you can read top to bottom.
//
// Three rules this file exists to keep:
//   1. user_id comes only from a token Supabase itself validated. Never from client input.
//   2. The service key never leaves this module — not in a log line, not in a thrown error,
//      not in a response. Errors are logged as `err.message` only, never the error object:
//      api/server.ts patches console.* into an HTTP-readable ring buffer, and an undici
//      fetch error can carry request context including headers.
//   3. Instrumentation never breaks a lesson. Every call here is best-effort: if Supabase is
//      down, or the key is unset, sessions carry on unmeasured. Metrics are not worth a
//      dropped lesson.
//   4. Best-effort swallows the ERROR, never the OUTCOME. Every write returns whether it
//      landed, and a null return from the scorer means "it failed", distinct from an empty
//      array meaning "nothing was planted". This rule exists because its absence bit three
//      times: a failure caught, logged where nobody reads, and reported upward as success —
//      which makes any retry built on top of it decoration. If you add a write here, return
//      its outcome even though it must not throw.
//
// No SDK: the browser loads @supabase/supabase-js from a CDN, the server has no Supabase
// dependency, and both jobs here (one auth check, a couple of row writes) are a fetch.

import type { GoogleGenAI } from '@google/genai';

const SUPABASE_URL = (process.env.SUPABASE_URL || 'https://poken.supabase.co').replace(/\/$/, '');
// Safe to default: this is the same publishable key the browser ships (public/auth.js).
// It is only the `apikey` header the auth endpoint requires; it grants nothing on its own.
const SUPABASE_PUBLISHABLE_KEY = process.env.SUPABASE_PUBLISHABLE_KEY
  || 'sb_publishable_bv-rl4U4GZVc1j7gb8eTbQ_7BdK0hX8';
// No default, ever. Unset = instrumentation off, which is how local dev and the current
// production deploy keep working untouched.
const SERVICE_KEY = (process.env.SUPABASE_SERVICE_KEY || '').trim();

export const metricsEnabled = !!SERVICE_KEY;

// Gemini Live native-audio rates, USD per 1M tokens, overridable because they change.
// Checked 2026-12-02 against https://ai.google.dev/gemini-api/docs/pricing
const USD_PER_M_AUDIO_IN  = Number(process.env.RATE_AUDIO_IN_USD_PER_M)  || 3;
const USD_PER_M_AUDIO_OUT = Number(process.env.RATE_AUDIO_OUT_USD_PER_M) || 12;

const REST = `${SUPABASE_URL}/rest/v1/teach_sessions`;
const TIMEOUT_MS = 5_000;

export function estimateCostUsd(tokensIn: number, tokensOut: number): number {
  const usd = (tokensIn / 1e6) * USD_PER_M_AUDIO_IN + (tokensOut / 1e6) * USD_PER_M_AUDIO_OUT;
  return Math.round(usd * 1e6) / 1e6;   // numeric(10,6) in the table
}

/** Fetch with a timeout, so a hanging Supabase never holds up a lesson. */
async function timedFetch(url: string, init: RequestInit): Promise<Response> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: ctl.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Resolve a Supabase access token to a user id, or null.
 *
 * Supabase verifies the token (signature, expiry, revocation); we never decode it ourselves
 * and never trust any id the client sends alongside it. A null return means anonymous —
 * it is NOT an error, since teaching works signed out.
 */
export async function verifyUserId(accessToken: string | undefined): Promise<string | null> {
  if (!accessToken || typeof accessToken !== 'string' || accessToken.length > 4096) return null;
  try {
    const res = await timedFetch(`${SUPABASE_URL}/auth/v1/user`, {
      headers: { apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) {
      // 401 means an expired or bogus token, and "treat as anonymous" is the right answer.
      // Anything else means we could not tell — and this session is about to be recorded
      // against a device id instead of its real account, which understates signed-in
      // retention and inflates the anonymous cohort. Same pattern as rule 4: the fallback is
      // defensible, being silent about it is not. Grep for this line before trusting a
      // cohort split; if it appears, the split is wrong for that window.
      if (res.status !== 401) {
        console.warn('[Poken][Metrics] token check unavailable, recording as anonymous:', res.status);
      }
      return null;
    }
    const user = await res.json() as { id?: string };
    return typeof user?.id === 'string' ? user.id : null;
  } catch (e: any) {
    console.warn('[Poken][Metrics] token check failed:', e?.message);
    return null;
  }
}

export type SessionStart = {
  userId: string | null;
  anonId: string | null;
  topic: string;
  persona: string;
  language: string;
};

/** Everything about a session that is known continuously, i.e. everything but why it ended. */
export type SessionProgress = {
  durationS: number;
  turns: number;
  audioInS: number;
  audioOutS: number;
  tokensIn: number;
  tokensOut: number;
};

export type SessionEnd = SessionProgress & {
  endReason: 'user_ended' | 'timeout' | 'handover' | 'error' | 'disconnect';
};

/** Insert the session row. Returns its id, or null if instrumentation is off or the write failed. */
export async function startSession(s: SessionStart): Promise<string | null> {
  if (!metricsEnabled) return null;
  // The table's check constraint allows exactly one identity. Prefer the verified user id;
  // fall back to the device id only when there is no signed-in user.
  const identity = s.userId
    ? { user_id: s.userId, anon_id: null }
    : { user_id: null, anon_id: s.anonId || null };
  if (!identity.user_id && !identity.anon_id) return null;   // nothing to attribute it to

  try {
    const res = await timedFetch(REST, {
      method: 'POST',
      headers: {
        apikey: SERVICE_KEY,
        Authorization: `Bearer ${SERVICE_KEY}`,
        'Content-Type': 'application/json',
        Prefer: 'return=representation',
      },
      body: JSON.stringify([{
        ...identity,
        topic:    s.topic?.slice(0, 200) || null,
        persona:  ['eager', 'skeptic', 'confused'].includes(s.persona) ? s.persona : null,
        language: s.language?.slice(0, 40) || null,
      }]),
    });
    if (!res.ok) {
      console.warn('[Poken][Metrics] session insert rejected:', res.status);
      return null;
    }
    const rows = await res.json() as { id?: string }[];
    return rows?.[0]?.id ?? null;
  } catch (e: any) {
    console.warn('[Poken][Metrics] session insert failed:', e?.message);
    return null;
  }
}

/**
 * Returns whether the write actually landed.
 *
 * Rule 3 above says instrumentation must never break a lesson, and that is why nothing here
 * throws. But a best-effort write that cannot tell its caller whether it worked makes any
 * retry built on top of it decoration: this function used to compute `res.ok`, log it, and
 * return void, so a refused PATCH — a grant change, a CHECK violation, a transient 5xx —
 * was reported upward as success. Swallow the error, never the outcome.
 */
async function patch(id: string, body: Record<string, unknown>): Promise<boolean> {
  if (!metricsEnabled || !id) return false;
  try {
    const res = await timedFetch(`${REST}?id=eq.${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: {
        apikey: SERVICE_KEY,
        Authorization: `Bearer ${SERVICE_KEY}`,
        'Content-Type': 'application/json',
        Prefer: 'return=minimal',
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) console.warn('[Poken][Metrics] patch rejected:', res.status);
    return res.ok;
  } catch (e: any) {
    console.warn('[Poken][Metrics] patch failed:', e?.message);
    return false;
  }
}

function progressBody(s: SessionProgress) {
  return {
    duration_s:   Math.max(0, Math.round(s.durationS)),
    turns:        Math.max(0, s.turns),
    audio_in_s:   Math.max(0, Math.round(s.audioInS)),
    audio_out_s:  Math.max(0, Math.round(s.audioOutS)),
    tokens_in:    Math.max(0, Math.round(s.tokensIn)),
    tokens_out:   Math.max(0, Math.round(s.tokensOut)),
    cost_usd:     estimateCostUsd(s.tokensIn, s.tokensOut),
    last_seen_at: new Date().toISOString(),
  };
}

/**
 * Update the row mid-session, while the socket is open and CPU is therefore allocated.
 *
 * This is what makes the data trustworthy. `finishSession` runs after the socket closes, and
 * Cloud Run allocates CPU during request processing — a WebSocket being the request — so a
 * post-close write can simply be throttled away, most often when the instance is otherwise
 * idle. A heartbeat also covers what no billing setting can: sessions lost to a scale-down,
 * a crash, or an OOM, which would otherwise leave a row with no end data at all.
 */
export function heartbeat(id: string | null, s: SessionProgress): Promise<boolean> {
  if (!id) return Promise.resolve(false);
  return patch(id, progressBody(s));
}

/** Close the row out at teardown. Only `end_reason` and `ended_at` are new information. */
export function finishSession(id: string | null, s: SessionEnd): Promise<boolean> {
  if (!id) return Promise.resolve(false);
  return patch(id, {
    ...progressBody(s),
    ended_at:   new Date().toISOString(),
    end_reason: s.endReason,
  });
}

// ── The transcript scorer ────────────────────────────────────────────────────
//
// The ~30% wrongness is only a prompt instruction (MISTAKE_INSTRUCTION in api/server.ts), so
// nothing knows in-flight which statements were planted. It has to be judged afterwards from
// the finished transcript. That is also what the end-of-session reveal needs, so one pass
// serves the metric and the feature.

export type Trap = { statement: string; concept: string; caught: boolean };

const SCORER_MODEL = process.env.SCORER_MODEL || 'gemini-2.5-flash';

const SCORER_PROMPT = `You are grading a "learn by teaching" session. The human is the TEACHER.
The STUDENT is an AI instructed to state confident errors in roughly 30% of its summarising
turns, so the teacher has to catch and correct them.

Find every statement the STUDENT made that is factually wrong about the subject matter. For
each one decide whether the TEACHER corrected it in a later turn.

Rules:
- Judge only the STUDENT's claims about the subject. Ignore its questions, hedges, and
  anything it said about itself or the session.
- "caught" is true only if the teacher actually contradicted or fixed the specific error. The
  teacher moving on, agreeing, or building on the error counts as NOT caught.
- If the student corrected itself before the teacher said anything, that is NOT caught.
- Quote the student's wrong statement verbatim, trimmed to one sentence.
- "concept" is a short noun phrase for what the error was about, e.g. "enzyme saturation".
- An empty list is a valid answer. Do not invent errors to fill it.`;

/**
 * Score a finished transcript. Best-effort: returns null on any failure, and the row then
 * keeps scored_at null, which is how you tell "no errors planted" from "never scored".
 */
export async function scoreTranscript(
  ai: GoogleGenAI,
  transcript: { role: 'teacher' | 'student'; text: string }[],
): Promise<Trap[] | null> {
  // Too short to have a gradeable exchange — not a failure, just nothing to say.
  if (transcript.length < 4) return [];

  const text = transcript
    .map(t => `${t.role === 'teacher' ? 'TEACHER' : 'STUDENT'}: ${t.text}`)
    .join('\n')
    .slice(-24_000);   // tail: the end of a lesson is where corrections land

  try {
    const res = await ai.models.generateContent({
      model: SCORER_MODEL,
      contents: `${SCORER_PROMPT}\n\n---\nTRANSCRIPT:\n${text}`,
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: 'object',
          properties: {
            traps: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  statement: { type: 'string' },
                  concept:   { type: 'string' },
                  caught:    { type: 'boolean' },
                },
                required: ['statement', 'concept', 'caught'],
              },
            },
          },
          required: ['traps'],
        },
      },
    });
    const parsed = JSON.parse(res.text ?? '{}') as { traps?: Trap[] };
    if (!Array.isArray(parsed.traps)) return null;
    // These bounds exist to stay under the 16 KB CHECK on teach_sessions.traps: exceeding it
    // fails the whole patch and silently loses the score. Worst case here is ~25 * 400 bytes
    // plus JSON overhead, comfortably inside it. 25 is already generous — a ten-minute
    // session runs about twenty turns, of which roughly a third carry a planted error.
    return parsed.traps.slice(0, 25).map(t => ({
      statement: String(t.statement ?? '').slice(0, 300),
      concept:   String(t.concept ?? '').slice(0, 80),
      caught:    !!t.caught,
    }));
  } catch (e: any) {
    console.warn('[Poken][Metrics] scoring failed:', e?.message);
    return null;
  }
}

/**
 * Write the scorer's verdict. Returns whether it landed, so a caller that set a
 * "already scored" flag can clear it again — otherwise a refused write leaves `scored_at`
 * null, which reads identically to "no errors were planted".
 * Safe to call with null traps; it then writes nothing and reports false.
 */
export function saveScore(id: string | null, traps: Trap[] | null): Promise<boolean> {
  if (!id || traps === null) return Promise.resolve(false);
  return patch(id, {
    scored_at:      new Date().toISOString(),
    errors_planted: traps.length,
    errors_caught:  traps.filter(t => t.caught).length,
    traps,
  });
}
