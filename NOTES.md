# NOTES — Poken handoff

Poken is a real-time "learn by teaching" app: one Node process on Cloud Run, one Gemini
Live session, one page. This file records the decisions that cost something to reach and the
mistakes already made. Read it before changing anything non-trivial; add to it when you
learn something the next session would otherwise rediscover the hard way.

## Where things run

- **Production:** https://poken.live — Cloud Run service `poken`,
  `us-central1`, in its own GCP project **`poken-app-260919`** (project number 619178789674,
  billing "My Billing Account"). Deploys are manual:
  `gcloud builds submit --config cloudbuild.yaml --project poken-app-260919`
  (builds the image, pushes it, deploys). `scripts/smoke-prod.mjs` defaults to the URL.
- **Deploying — two people deploy by hand, so the last deploy wins, even if its code is
  older.** `builds submit` uploads your *working directory*, not GitHub. So: `git pull` first;
  deploy only from a clean tree whose HEAD is pushed (`git status -sb` shows
  `## main...origin/main` and nothing else); say so in chat before deploying; after, confirm
  with `gcloud run services describe poken --region us-central1 --project poken-app-260919
  --format="value(status.latestReadyRevisionName)"`. On 2026-09-19 two overlapping deploys
  put a stale copy live for ~4 minutes (`poken-00005`) and silently rolled back a fix that was
  already on `main`. To see what any revision actually shipped, its source tarball is kept in
  `gs://poken-app-260919_cloudbuild/source/`.
- **Custom domain `poken.live`** (Namecheap, bought 2026-09-19): two Cloud Run *domain
  mappings* on service `poken`, apex + `www`, both in `us-central1`. Apex is 4 A + 4 AAAA
  records at Google's `216.239.3{2,4,6,8}.21` / `2001:4860:4802:3{2,4,6,8}::15`; `www` is a
  CNAME to `ghs.googlehosted.com`. The `TXT @ google-site-verification=...` record must stay
  — deleting it un-verifies the domain in Search Console and the mappings break. Cert
  provisioning took ~2h, not the ~15 min the docs suggest; `DomainRoutable: True` with
  `CertificateProvisioned: Unknown` just means "waiting", not "broken".
- **Domain mappings are a Preview feature** Google explicitly calls "not production-ready",
  which mattered here because Live sessions hold a WebSocket for up to 60 minutes. Tested
  after setup: `wss://poken.live/ws/live` upgraded in 140ms and held open cleanly, so the
  frontend passes WebSockets fine. If Live sessions ever start dropping on `poken.live` but
  *not* on the `run.app` URL, that's the mapping — the fix is a global external Application
  Load Balancer (~$20/mo), not application code. Check that before debugging the server.
- **Changing the domain means changing Supabase, not Google Cloud.** Nothing in the Cloud Run
  service or `cloudbuild.yaml` names a URL, and the Google OAuth client points at
  `poken.supabase.co/auth/v1/callback`, so it is untouched by a new app domain. What does
  need updating is Supabase → Authentication → URL Configuration: **Site URL** and the
  **Redirect URLs** allow-list (`https://poken.live/**`). `learn-store.js` builds `redirectTo`
  from `location.origin`, so sign-in silently fails on any origin missing from that list.
- **Project setup that was needed (once):** enable `run`, `cloudbuild`, `secretmanager`,
  `containerregistry`, `artifactregistry`; create secret `gemini-api-key`; grant both
  `619178789674-compute@developer.gserviceaccount.com` and
  `619178789674@cloudbuild.gserviceaccount.com` the roles run.admin, iam.serviceAccountUser,
  secretmanager.secretAccessor, storage.admin, artifactregistry.writer. The first
  `builds submit` right after enabling APIs failed with PERMISSION_DENIED even as project
  owner — propagation delay; the retry a minute later succeeded.
- **One process** (`main.ts` → `api/server.ts`): Hono serves `public/` and `/api/*`, and the
  same `http.Server` upgrades `/ws/live` to a WebSocket. Nothing is written to disk.
- **Local dev:** `npm run dev` (tsx watch on :8000). `npm run typecheck` runs strict `tsc`.
- **Env:** `GEMINI_API_KEY` (Secret Manager `gemini-api-key` in prod; `.env` locally,
  gitignored). `SESSION_TIMEOUT_S` (see below). Optional `CLEANUP_MODEL`.
- **Cloud Run flags that matter** (all in `cloudbuild.yaml`): `--timeout=3600` is the hard
  ceiling on one WebSocket connection (the Cloud Run maximum); `--session-affinity` keeps every
  request of a connection on the same instance — WebSockets die without it; `SESSION_TIMEOUT_S`
  is set to the same 3600 so the server can hand the client over before the platform cuts the
  socket. Change one, change both.
- **Auth lives in `public/auth.js`, and only there** (2026-09-19, PRs #42/#44/#46). It owns the
  one Supabase client for the whole app and exposes `window.pokenAuth`: `client`, `currentUser`,
  `onAuthChange`, `signIn`, `signOut`, `writeReturn`, `takeReturn`, `onAuthReset`. It loads before
  `app.js` and `learn-store.js` (order matters — see the script tags at the bottom of
  `index.html`). `learn-store.js` keeps its old surface (`signInWithGoogle`, `signOut`,
  `onAuthChange`) as thin delegates so Learn Mode did not have to change; do not read that as
  permission to put auth back there. Nothing in the module throws: every function has a documented
  failure value, because a missing or misconfigured Supabase must still leave teaching and learning
  usable. If you add a screen that needs identity, call `pokenAuth` — do not create a second
  Supabase client, or you get two sessions racing over the same storage key.
- **Sign-in returns you where you started.** Google navigates away and comes back to a cold page,
  so the originating screen is written to `sessionStorage` under `poken_return` before leaving and
  claimed once on return (`writeReturn` / `takeReturn`). It expires after 10 minutes: long enough
  for a slow consent screen, short enough that a tab forgotten overnight does not hijack an
  unrelated later visit. `takeReturn` deletes the record as it reads it, so a replayed or
  bookmarked callback URL cannot re-route a second time. `scripts/test-auth-return.mjs` covers
  this; run it if you touch the callback path.
- **Learn Mode accounts:** anonymous sign-in is **off** on the hosted project — keep it off
  (public repo + publishable key = anyone could mint users). Signed out, a learn tree is
  in-memory only; sign-in is Google, and because that navigates away the tree is stashed in
  `sessionStorage` and rebuilt + saved on return. A page cannot show its own dialog on tab
  close (browsers allow only the generic *Leave site?* box), so the in-page banner is the
  warning. Google OAuth client ID/secret live in the Supabase dashboard, never in the repo.
- **Supabase vanity subdomain:** the project answers on **`poken.supabase.co`** as well as its
  ref domain (free on Pro; `supabase vanity-subdomains ... --experimental`). It exists so
  Google's consent screen says "continue to poken.supabase.co" instead of the project ref.
  `public/learn-store.js` uses it, so the OAuth callback is
  `https://poken.supabase.co/auth/v1/callback` — that exact URI must be in the Google OAuth
  client's authorized redirect URIs, or sign-in fails with `redirect_uri_mismatch`. The ref
  domain keeps working; both are the same project.
- **Supabase** (Learn Mode's knowledge tree; schema applied 2026-09-19): project `Poken`, ref
  `qdaqmtgfikkrtnjsjmnu`, `us-west-2`, in Jerry's Pro org. `supabase/config.toml` is committed;
  link state (`supabase/.temp`) is gitignored, so each machine links once:
  `supabase login` then `supabase link --project-ref qdaqmtgfikkrtnjsjmnu`. No database password
  needed — the CLI uses a temporary login role. **If `supabase login` says "You are now logged
  in" without opening a browser, a stale `SUPABASE_ACCESS_TOKEN` env var is overriding it**
  (the CLI prefers the env var; it silently "logged in" with a dead token). Remove the var, open
  a new terminal, log in again. Migrations must be **additive** (new tables/columns; no renames
  or drops): the app deploys by hand, so the database can be ahead of the running code.

## Two connection limits and how sessions survive them

**1. Cloud Run cuts the request at `--timeout` (60 min).** The server times its own clock from
`SESSION_TIMEOUT_S` (there is no platform deadline API — if this env is missing the default is
3600, and if it is *wrong* handovers fire at the wrong moment, silently). 45s before the limit
it sends `{type:'session_handover', resumeToken}`; the client opens a new socket with
`&resume=1`, sends `{type:'resume', token, materialsContext}` then `ready_to_start`, keeps the
mic hot and queues frames (`wsSend`) until the new `session_ready`. The old socket stays open
until then. Rehearse locally: `SESSION_TIMEOUT_S=150 npm run dev`.

**2. Gemini Live closes its own connection after ~10 minutes (`goAway`).** This is handled
*without* touching the browser socket: `reopenGemini()` closes the Gemini session, holds any
teacher audio in the blackout buffer, and reconnects with the **session-resumption handle** so
the model keeps its full memory and does not greet again (a rejected handle falls back to a
fresh session primed with a `[RESUME]` digest). The same path recovers any mid-lesson Gemini
close. Exercise it on demand with the `debug_reopen` WebSocket message (ignored when
`NODE_ENV=production`); the smoke script does this.

The `[RESUME]` digest block is sent on **every** resume/reopen, handle or not — a handle issued seconds after an exchange can lag Gemini's state and resume a model missing that exchange (the smoke test's secret word was forgotten twice); the redundant reminder costs nothing. The resume token carries the handle, a digest of the lesson, the last 60,000 characters of the log (at most 600 entries), settings
and elapsed time; `session_state` (a fresh token) is pushed after every teacher turn and whenever
Gemini issues a new handle, and mirrored to `sessionStorage` — so unexpected socket closes
reconnect by themselves, and a reloaded tab gets **Resume last session**.
`public/app.js` gives up after 90 s without a connection (`outageSince`), or after three refusals (`refusals`: the
server answered with an error) or three sessions the server gave up on within a minute (`shortSessions`). While a
reflection is awaited, `shortSessions` counts instead the ready connections lost, so it is asked for three times at most. With one
counter for drops and refusals, either Gemini closing every session reconnected forever, or two short Wi-Fi drops ended
a lesson. `resumeFailures` only sets how long to wait. Each attempt ends itself if the socket has not opened in 15 s,
or the lesson is not ready 45 s after that.
A browser cannot see WebSocket pings, so the server also sends `{type:'ping'}` every 10 s, and a page that has had one
drops a lesson socket silent for 25 s. A lesson whose owner has signed out ends instead of reconnecting.
A replaced Gemini session can still deliver messages: only the teacher's words are used from it.
Words typed while no Gemini session could take them (`heldTexts`) travel in the token too, limited again on the way in
because the token is whatever the page sends.
Every Live session also sets `contextWindowCompression: { slidingWindow: {} }` — Gemini's own
fix for the `code 1007` overflow that used to kill sessions around the 10-minute mark. Token
estimates are logged per teacher turn (`[Poken][Tokens]`).

## Design decisions (deliberate)

- **Teacher transcription is Gemini Live's `inputTranscription`**; an ElevenLabs Scribe
  integration was tried and removed (2026-09-19) — its punctuation and segment timing caused
  more transcript bugs than it fixed.
- **Open questions are tuned for recall, and that was measured, not guessed** (2026-09-20).
  The reflection returns `openQuestions`, and the prompt deliberately tells the model that
  completeness matters more than precision: include a question when the teacher ignored it,
  changed the subject, promised to come back, answered it wrongly, half-answered it, or
  brushed past it, and include it when unsure. An earlier version said the opposite ("be
  strict", "an empty array is the correct answer for a session that went well") and suppressed
  the whole feature. **Do not re-tighten this prompt.** It was set from seven live sessions
  teaching the same script badly on purpose: strict wording found 3/2/3/4 questions per run
  and missed real ones; the recall wording finds 4/7/4 and caught every deliberately-dropped
  question in every run. The cost is occasional over-splitting of a multi-question turn, which
  is the trade we chose.
- **The `reason` on an open question is decoration, not a claim.** Across those same runs the
  model labelled one identical event `wrong`, then `unanswered`, then `skipped`, then
  `unanswered` — the teacher gave a flatly wrong answer and the student challenged it, and the
  label was right once in four. So the page shows the bare tag and no sentence: an earlier
  version printed "the answer wasn't right" next to it, which tells the user something false
  about their own session. Detection *that* a question went unresolved is reliable; the *why*
  is not. If you ever need the reason to be trustworthy, cut it to two values
  (answered-wrong / not-answered) rather than trying to prompt the four into behaving.
- **Open questions are rewritten to stand alone, not copied verbatim.** A transcript question
  like "Wait, but I thought they were different things" is meaningless on a page read weeks
  later, so the prompt resolves pronouns and back-references against the session ("What is the
  difference between memory cells and antibodies?"). The constraint that keeps this honest:
  keep the student's meaning exactly, never substitute or sharpen into a question they did not
  ask, never merge two. Question text is also stripped of speech-transcript artefacts in
  `cleanQuestionText` — emphasis asterisks become a space (deleting them fuses
  "actually*cells*" into "actuallycells"), never touching apostrophes, since telling a quote
  from a contraction would break "don't" and "O'Brien".
- **The transcript language filter drops a chunk whole or not at all.** `enforceTranscriptLanguage`
  keeps only characters in the session's script, but it also allows `\p{Script=Common}` — and CJK
  punctuation (`。，？！、`) is Common. So a Chinese reply in an English session had every Han
  character stripped while the punctuation survived, surfacing as `", . ?"` — reported as "the
  Chinese doesn't show up, random symbols show up instead" (fixed 2026-09-20). The guard: if
  filtering removed every letter and number but the raw text had letters, return `''`. Keep that
  invariant if you touch the filter — residual punctuation is worse than no transcript, because it
  looks like corruption rather than a dropped line. Note the asymmetry it exposed: the teacher path
  calls `autoDetectLanguage` before enforcement so a genuine language switch is caught (and replays
  `droppedRaw`), while the student's `outputTranscription` has no such detection by design — the
  student follows the teacher's language, so its drift into another script should be suppressed.
- **Latin-script UI needs explicit CJK font fallbacks.** Inter — the only webfont — covers no CJK
  (its Google Fonts `unicode-range`s are Latin, Greek, Cyrillic and Vietnamese only), and
  `system-ui` is Segoe UI on Windows, which has none either. Chinese therefore rendered only if
  the OS happened to font-link, so `PingFang SC` / `Microsoft YaHei` / `Noto Sans CJK SC` are now
  named explicitly in both stacks in `public/index.html`. They are system faces, so this costs
  zero bytes; do not "fix" it by adding a Noto Sans SC webfont, which is megabytes.
- **The reflection page is a loop, not a report card.** It shows, in order: the session's topic and
  length, key vocabulary, a numbered list of what was covered (`topicsCovered`), and the concepts to
  revisit. Each concept is a button: it carries a short `label` (and, when the session was taught off
  a Learn Mode tree, the `nodeId` it came from), and clicking it hands you to Learn Mode — scrolled to
  that explanation, or starting it as a fresh topic. So a gap goes study → teach again. Removed
  (2026-09-19) as noise: strengths, student questions, next steps, presentation skills, presentation
  mechanics, and the PDF download (with the jsPDF dependency). Section headers are always written from
  `uiLabels` with an English default, so teaching again in another language can't keep stale headers.

- **The student cannot draw.** On-demand diagram generation was removed (2026-09-19): the image
  model added seconds of latency to a request that also fired on phrases that were not requests,
  and the sketch often did not match what the teacher had just explained. Gone: the image model
  and `generateStudentDiagram`, request detection (`isDiagramRequest`, the spaceless fallback),
  `buildDiagramBrief`, `triggerOnDemandDiagram`, `POST /api/diagram/test`, the `student_diagram`
  and `diagram_frame` / `diagram_popup_*` frames, and the annotatable sketch popup in the client.
  The prompt now tells the student to say it cannot draw and describe the picture in words.
  The teacher's own whiteboard is untouched, and Learn Mode's `/visual` diagrams are a separate
  feature that still works.

- **No classroom mode.** Multi-student sessions (mic arbitration, N Live sessions,
  addressed-student locks) were the buggiest subsystem by far; the product is one student. Gone: `classroom`/`students` query params, the `student_speaking` /
  `student_turn_complete` / `student_interrupted` / `teacher_turn` / `classroom_audio` messages,
  student profiles/voices, classroom orbs and the mode tabs.

- **No server-side file store.** Files travel over the WebSocket as `material_file` frames and
  the handover carries the analyzed context, so nothing needs disk or a bucket. Add storage
  only if a feature actually needs files to outlive a session.
- **Cloud Run, not a serverless-function host.** A 5-minute function cap forces a full client
  handover every ~4 minutes; Cloud Run's 60-minute request timeout plus in-place Gemini
  reopens make handovers hourly. Don't move to a host that caps request duration below that.
- **Pasted notes travel as a `materials_text` frame, never in the WebSocket URL.** URLs are
  written to Cloud Run request logs (so the notes would sit in Cloud Logging) and are
  length-capped (URL-encoded non-Latin text grows ~9×, so the session would fail to open). The
  client sends it pre-session, before `ready_to_start`; frames arrive in order, so it is in
  place when materials are assembled. Anything user-authored goes over the socket.
- **Learn Mode's web sources are Wikipedia, not Gemini's Google Search grounding.** The
  grounding terms (ai.google.dev/gemini-api/terms) forbid modifying or interspersing content
  with grounded results, storing them beyond the user's own chat history, "learning from" them
  or using them for another purpose, and tracking interactions with a specific result — Learn
  Mode nests deep-dives inside explanations, hands them to the AI student, and will persist and
  score them. Don't add `googleSearch` to a Learn Mode call. Wikipedia is **backend-only**: the
  learner never sees citations or links, so the prompt's "explain in your own words, never
  copy" rule is what keeps this within CC BY-SA — don't weaken it without adding visible
  credit. Wikipedia requests must send the `User-Agent` in `server/learn.ts` (Wikimedia
  blocks clients without contact info). Details: `docs/LEARN_MODE_PLAN.md`, Phase 3.

## Mid-session language switching

`language` is live state on the connection, not a constant. It changes two ways:

- **Explicit request** — `detectLanguageSwitchRequest()` on every finished teacher utterance and
  typed message: a switch cue ("switch to", "can you speak", "say that in", 用/说/换成…)
  followed by a language name or alias (`chinese`, `中文`, `español`, …) that ends its clause. It reads the
  text without spaces, for Gemini's fragmented ASR ("swi tch to chi nese"). A looser rule switched on
  "explain how the French Revolution started" and "let's switch to Chinese dynasties". When in doubt it says
  no, because the student's own instructions also tell it to switch when asked. It took four tries: add
  phrases of both kinds to `scripts/test-language.ts` before changing it.
- **Auto-detection** — `dominantScript()` over a rolling 80-char window of *raw* teacher
  transcript text, before `enforceTranscriptLanguage` (which would otherwise strip the new
  script entirely). The window matters: Gemini streams CJK **one character per chunk**, so
  per-chunk detection never reaches the 4-letter minimum and the whole utterance was being
  filtered down to punctuation (`",,"`). Han/Devanagari/Arabic at ≥70% switches immediately. Going back to a language
  the lesson had before takes ten letters since the last Latin one (`spokenScript`; else several sentences were lost);
  Latin needs a sentence of its own with four words in a row and ≥12 letters (a term or phrase inside a Chinese sentence is not a switch) and lands on
  English — Spanish/French/German/Portuguese cannot be told apart by script, so they need an
  explicit request. Characters stripped before the switch fired are recovered (`droppedRaw`)
  and relayed, so the teacher's sentence is whole.
- Transcript buffers concatenate Gemini's chunks verbatim (`joinChunk()` is plain `buf + chunk`):
  the chunks are sub-word fragments ("pho", "tos", "yn", "the", "sis"…) and Gemini already puts
  a leading space on a chunk that starts a new word, so inserting spaces mangles words. Merged
  words are repaired by the cleanup pass; diagram/vision detection keeps its spaceless fallback.
- Gemini's input transcription emits **Traditional** characters (陽光, 葉綠素) even in a
  Simplified session. `enforceTranscriptLanguage` now runs `opencc-js`
  (`Converter({ from: 'tw', to: 'cn' })`, built once at module scope) on Simplified Chinese
  sessions, so every consumer — transcript relays, cleanup fallback, session log, resume
  digest — sees Simplified immediately, before the Gemini cleanup pass. Conversion happens
  *after* `dominantScript`/`autoDetectLanguage`, which still see the raw chunk.
- `node scripts/audio-probe.mjs <16k-pcm.wav> [ws-base] [language]` streams real speech
  through the mic path — synthesize test audio with
  `say -v Tingting "…" -o zh.aiff && afconvert -f WAVE -d LEI16@16000 -c 1 zh.aiff zh.wav`.

`switchLanguage()` sends the model a `[SYSTEM]` note (the system instruction also carries
`LANGUAGE_SWITCH_RULE` so it never refuses), emits `language_changed` to the client (which
updates `sessionLanguage` for cleanup calls, the resume token and the select), and pushes a
fresh resume token so a handover keeps the new language. `npx tsx --env-file=.env
scripts/test-language.ts` checks the detectors; `node scripts/switch-probe.mjs` runs the
English → Chinese flow against a local server.

## Speech detection and barge-in (Silero, 2026-12)

The browser decides when the teacher is talking and when the student gets cut off; the server
never interrupts on `speech_start`. Until 2026-12 that was an RMS threshold (0.006, two 128 ms
buffers), which fired on desk slams, taps, whispers and coughs and then *destroyed* the student's
reply. Now:

- `public/speech-gate.js` (`SpeechGate`, pure logic) takes Silero VAD scores per 32 ms frame.
  Student silent: 192 ms of speech opens a turn (whispers and a short "yes" still work).
  Student talking: the sound must also be voiced (pitch 70-400 Hz) and louder than the
  student's own echo in the mic (80th percentile of the last ~3 s + 10 dB, clamped to
  -45..-24 dBFS; -30.5 until there is history) to **pause** the student
  (`AudioContext.suspend()`), and needs ~0.6 s of speech (or ~0.2 s of loud voiced speech) to
  **commit**. Shorter bursts, or 1.5 s without a verdict, resume the student where it stopped,
  and that audio never reaches Gemini. Thresholds are in `DEFAULTS` at the top of the file.
  The echo level only learns from frames that are not the teacher: an onset that had loud
  voiced frames is left out, or every failed cut-in would raise the bar for the next one.
- Silero's score depends on signal-to-noise far more than on level: the same sentence scored
  speech on 75% of frames at 30 dB SNR and 30% at 18 dB, whatever the gain. So quiet speech
  in a noisy room is limited by the noise, not by the AGC.
- `SpeechGate.InputAgc`: Silero scores quiet voices low (at -50 dBFS it found almost nothing),
  so it gets a copy lifted towards -24 dBFS (90th percentile of ~3 s, max +18 dB, never above
  -12 dBFS per frame). Gemini gets the same gain capped at +12 dB. Claps, slams and typing
  still score low after the gain (checked on ESC-50).
- `public/app.js`: `loadSilero()` (runs on page load) / `processSileroChunk()` /
  `onSpeechGateEvent()`. Silero runs through onnxruntime-web; the model is
  `public/vendor/silero_vad_v5.onnx` (MIT, from `@ricky0123/vad-web` 0.0.31) and the runtime
  is served gzipped from `node_modules/onnxruntime-web` at `/vendor/ort/` (three allow-listed
  files, see `api/server.ts`). `ort.env.wasm.wasmPaths` must be an absolute URL or the dynamic
  import fails and Poken falls back to energy.
- The energy detector is still there for `?vad=energy` (A/B tests) and if Silero fails to load.
  While Silero is still loading it may open a turn but never cuts an audible student off.
  Debug panel lines log Silero readiness and each pause / false alarm.
- Tests: `node scripts/test-speech-gate.mjs` (scripted scores). The offline benchmark against
  real Silero on ESC-50 noises lives in the project files (`barge-in-research/`).
- Known gaps: coughs, sneezes and laughs longer than ~0.6 s can still interrupt; a one-word
  "wait" under ~0.4 s can be treated as a false alarm; speaker echo without headphones needs
  real-laptop testing.

## Live-model flakiness (known Google bug)

`gemini-2.5-flash-native-audio` intermittently closes the session mid-reply with
`1007 The audio content type (CONTENT_TYPE_AUDIO) is not supported for this model configuration`
— no audio from us involved; seen 2 of 5 local runs on 2026-09-19, and reported on Google's
forum (Aug 2026) with no root cause. Handling: **every** Gemini close is recovered in place by
`reopenGemini()` (a session that died young drops its handle and rebuilds from the digest),
bounded to 3 reopens per minute before a visible error. Google staff suggest
`gemini-3.1-flash-live-preview`, which is now the default (first audio ~0.9 s vs ~2.3 s; passed the
same language-switch and audio probes). `AUDIO_MODEL=gemini-2.5-flash-native-audio-latest` switches back.

### What the 3.1 live model needs that 2.5 did not

Three differences, all found by probe and all handled in `api/server.ts` — check them first if a
future model swap goes quiet:

1. **`audio:` / `video:`, never `media:`.** The SDK still maps `media:` onto the deprecated
   `mediaChunks` field; 3.1 rejects it and closes with
   `1007 realtime_input.media_chunks is deprecated`. Audio goes in `audio:`, camera and whiteboard
   frames in `video:`.
2. **The teacher's turn needs an explicit end.** 2.5 ends a turn on its own VAD; 3.1 waits for
   `sendRealtimeInput({ audioStreamEnd: true })`. Without it the student hears the teacher but
   never replies, and the transcript stays empty. Sent from `speech_end` alongside the trailing
   silence.
3. **Chinese arrives spaced out** ("光 合 作 用"). `transcriptChunk()` collapses whitespace between
   Han/punctuation pairs and is the single place both the teacher and student transcripts go
   through — fix spacing there, not at the call sites.

## Bugs already fixed (don't reintroduce)

- `/api/cleanup-transcript` (Gemini Flash) occasionally echoed its *entire prompt* back as the
  "cleaned" text for very short inputs ("Change language." → a paragraph of instructions in the
  teacher's bubble). The transcript is now delimited with `<<< >>>`, `cleanupLooksBroken()`
  rejects outputs containing prompt fingerprints or longer than 3× the input (+80), and the
  client applies the same length guard.

- `media.camera = …` referenced an undeclared variable; the ReferenceError was swallowed and
  `[MEDIA]` cues never reached the model. Now `mediaState` is declared in connection scope.
- Audio in the 1.5s post-`onopen` blackout was **discarded**; it is now **buffered and flushed**.
- Teacher transcription was hard-gated on `teacherHasSpoken`, dropping the first utterance;
  chunks are now held (3s window) and flushed when speech is confirmed.
- Typed `text_input` never reached the session log (so reflections/resume tokens ignored
  typed-only sessions). It does now.
- `process.exit(1)` on a missing key would kill the whole process (and every session on the
  instance); it throws instead.

## Limits and private data (2026-12-27)

- `server/guard.ts` holds the shared checks, `API_LIMITS` and the constants beside it hold the numbers, and
  `public/app.js` mirrors the upload limits so people see a reason. Change both together.
- A page on a new domain can load but not teach until its origin is in `guard.ts` or `ALLOWED_ORIGINS`.
- `ai.live.connect()` never settles if Google refuses the connection. Always go through `openLive()`, which
  rejects on an early close, an error or 15 seconds.
- `npm run verify` runs `scripts/test-abuse.ts`, which attacks a local server backed by a fake Gemini, and
  `scripts/test-page.mjs`, which runs the page's own code through reconnects, uploads and leaving. Add a check with
  any new message type or paid route.
- Text kept for a whole lesson goes through `clip()`: a plain `slice` keeps the entire original message in memory.
- Anything sent during a lesson goes through `wsSend()`. A new socket is open before the server can use it, so
  `ws.send` there loses the message. `session_ready` marks the moment it can.
- The server answers every `text_input` with `typed_ok`, except once a handover has begun, and the page sends
  unanswered lines again on the next connection. Any new early return in that message must still answer, or a line
  is sent twice. Lines are numbered (`id`) and the token keeps the last ids taken (`taken`), so one that was taken
  but never answered is answered and ignored when it comes again, with the notice that the student may have missed it.
  An id counts only once its line has gone to the student or is held in the token. A page without ids is read as before.
- Reading files takes turns (`takeTurn()`): 30 people sharing a 3 MB photo at once peaked at 350 MB locally.
- The timed handover waits until nobody is speaking and no answer is owed (at most 20 s), then puts words still being processed in the token. The
  token is all the next connection knows.
- `--max-old-space-size` does not count buffers, so the PDF helper watches its own memory. Real PDFs peaked at
  100 to 146 MB; it stops at 250 MB and the file goes to Gemini vision instead.
- `server/office-math.ts` writes Word and PowerPoint equations as text and answers `[equation]` for anything it is not
  sure of, because a wrong formula gets taught. Test changes with a file saved by real Word, not only made-up XML.
- A socket whose other side has vanished is ended when a ping goes unanswered (25 to 50 s; longer while much is still on its way). A muted student on a slow link is
  silent too while a long answer arrives, so each ping carries how much was sent and the pong confirms it.
- Files fail quietly: the student gets most of the text, and nobody hears about the rest. So a cut file, a PDF page
  without text and a link that can't be opened are each named on screen or in the text the student gets.
- `officeText` checks its text limit first in the loop. At the bottom, a `continue` for table cells skipped it, and a
  40 KB file took 589 MB. Speaker notes come after all the slides, or long ones push the last slides past the limit.
- The Learn page deletes a half-written explanation when it gets an `error`. One that Gemini stopped early is sent as
  text with a note at the end, never as an error.
- Uploaded files are hostile input. A regex that can match the same text in two ways let a file under 1 KB freeze the
  server for 9 seconds, and later an 18 KB one for 31. Time new patterns on 400,000 repeats of each character they use.
- Production runs Node 20, whose `TextDecoder` leaves the curly quotes of Windows text as control characters. Run
  `npm run verify` on Node 20 too; CI does, and it also starts the container with 512 MB.
- An empty `gaps` list means a perfect lesson. A reflection that could not be written, or came back empty or blocked,
  carries `failed: true`, or Learn Mode marks the topic as mastered.
- The language filter on transcripts judges whole runs of letters: DNA, pH, x and Δθ stay in every language, foreign
  words that speech recognition invents go. Names such as Python still go in Chinese, Hindi and Arabic lessons; no rule
  by shape tells them from invented words, because words arrive in pieces.
- The resume token carries the recent lines (`logTail`) and the summary (`digest`) apart. Never put lines in the
  digest: the student was told them once more after every reconnect.
- Nothing else on the Learn page can start while an answer is on its way, so every request there needs a time limit.
- A Learn topic with unsaved work stays on screen after signing out, and is saved only if the same person signs in
  again. It used to land in the next person's account, uploaded file included. `owner` in learn.js keeps track, also
  across the Google page.
- Importing `api/server.ts` in a test installs its handler for uncaught errors, which logs and carries on: a failed
  assertion then exits 0. Remove those listeners after the import, as `test-language.ts` does.
- No lookbehind (`(?<=`, `(?<!`) in public/*.js. Before Safari 16.4 it is a syntax error that takes the whole file
  with it, so the button does nothing and no error shows. `test-learn-blocks.mjs` checks this.
- A PDF can have a text layer that is wrong: Arabic back to front, Hindi with letters missing. `readPdf` counts the
  telltale characters and lets Gemini look at the page instead. None of 88 ordinary PDFs had any.
- Rules about text are easily written for one language only. Chinese has no spaces, so a word count is always 1, and
  rules for Chinese punctuation glued English words together. Try each one in every lesson language.
- Signing out clears a saved Learn topic from the page. Saving it again on the next sign-in reused the same row ids
  and emptied the first copy.
- The content policy is report-only. Before enforcing it, check sign-in, math, voice detection, file previews and
  generated images in Chrome with no violations in the console.

### What a teacher can rely on (2026-12-28)

- 150 files a minute from one address: a class of 30, five files each.
- A linked page may redirect up to 8 times, and a compressed page is read.
- A problem message stays on screen at least 8 s.
- A slow upload may take up to 30 minutes, as long as pieces keep arriving.
- Start waits for a file that is still being read (up to 2 minutes; iCloud fetches it then).
- On `goAway` (at most 8 s) and at the hourly handover (at most 20 s), the sentence being spoken and its answer finish before the session is swapped.
- Words that arrive just after a line closed go on that line.
- A resumed lesson keeps the open question it was started to answer.

### Links, files and the keyboard (2026-12-28)
- `fetchPublicText` returns finished text: HTML cleaned, `text/plain` only tidied. Never pass its result through the
  HTML cleaner again, or `a < b` and `<stdio.h>` disappear.
- `<!--` is a comment only when it is closed. A page that merely mentions it lost everything after it.
- A file's ending decides over the browser's type: Windows calls a .csv an Excel file.
- What is stored for after a sign-in skips anything still being written.
- After an `await`, the account may have changed: take the user id before it and compare after it.
- Each Learn paragraph is a Tab stop, and Enter opens its follow-ups. Redrawing a paragraph must give the focus back.
- `setStatus` writes only when the text changes, because a screen reader reads every write aloud.
- An open question makes the rest of the page `inert`. Every way out has to undo that.

## Mistakes already made (so you don't repeat them)

- **Gemini's `onopen` fires synchronously inside `ai.live.connect()`**, before the awaited
  session binding exists. Anything in `onopen` that touches the session must run in a
  `setTimeout` (the 400ms greeting kick) — `afterOpen()` takes a getter for this reason.
  Reading it synchronously throws a ReferenceError (temporal dead zone).
- **ESM needs explicit `.js` extensions on relative imports** (`'../server/x.js'`). `tsx`
  tolerates the bare form; plain Node does not (`ERR_MODULE_NOT_FOUND`).
- **`pdf-parse` is imported lazily.** Its `pdfjs-dist` can throw `DOMMatrix is not defined` at
  import time when the optional native `@napi-rs/canvas` is absent; it runs only in
  the PDF helper process (vision takes over when that fails), so it must never take the process down.
- **Deleting a CSS/markup range by start/end anchors once took ~100 unrelated lines with it**
  (the toolbar, coaching panel, mic row and timeout-modal styles — shipped unstyled). When
  cutting between anchors, list the selectors in the removed range first and eyeball them;
  in the browser, check a computed style (`getComputedStyle(muteBtn).borderRadius`), not
  just that the page loads.
- A `session_state` token pushed only on teacher turns carried a Gemini handle from *before*
  the model's reply; it is now also pushed whenever Gemini issues a newer handle.
- `preview_start`/the in-app browser can't grant mic/camera; drive the session with
  `text_input` and read `debugEvents` / `.t-entry` from the page instead.

## Verified (2026-09-19)

- Local + production: landing → setup → session; Gemini Live opens; greeting arrives;
  typed teacher message → spoken student reply with transcript; live transcript cleanup;
  resume token with a Gemini handle issued; reflection renders after a handover.
- Cloud Run (2026-09-19, project `poken-app-260919`): `/`, `/app.js`, `/api/topics` 200;
  WebSocket session opens through the Cloud Run proxy, greeting + typed exchange + spoken reply
  + `session_state` tokens; service shows timeout 3600, session affinity on, secret bound.
- Local, same code, `SESSION_TIMEOUT_S=150`: in-place Gemini reopen (`debug_reopen`) keeps the
  socket and the memory; request-timeout handover at 105s resumes with memory.
- Not verified in a browser here: mic/VAD/echo-guard/camera paths (device capture is
  blocked in the tool browser) — only `wsSend` queuing changed on those paths.

## Known limitations / next steps

- `/api/logs` returns 401 unless `LOGS_KEY` is set and the request sends it in an
  `x-poken-logs-key` header (never `?key=`: URLs land in request logs). Never log what a teacher
  says, their topic or file names; log lengths and types. Its ring is per-instance (with `--session-affinity` a
  browser sticks to one instance, so it usually shows the right one); Cloud Logging is authoritative.
- The `[RESUME]` digest fallback loses the model's own memory; handles are the normal path.
