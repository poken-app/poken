-- Teach Mode session instrumentation.
--
-- Why this exists: Teach Mode is the core mechanic and until now it persisted nothing but
-- open questions. There was no way to answer "does anyone come back", "how long is a real
-- session", "what does a session cost" or "did the learner catch the planted error" — which
-- are the only numbers that matter for the product, and the only ones an investor asks for.
--
-- Unlike every other table here, rows are written by the SERVER using the service-role key,
-- which bypasses RLS. That is deliberate: these are metrics, so the client must not be able
-- to write or amend them. RLS below therefore grants `select` only, and nothing to `anon`.
--
-- How user_id is established, stated exactly, because a loose summary invites someone to
-- "optimise" it: the server does NOT verify the JWT locally and does NOT read its claims.
-- It hands the token to this project's own `GET /auth/v1/user` and takes the id from the
-- response, and from nothing else the client sends. That is deliberate beyond latency —
-- calling the project's own endpoint with the project's own key structurally pins the token
-- to this project. Local JWKS verification only achieves that if it ALSO checks `iss` and
-- `aud`, and code that omits those will happily accept a token minted from someone else's
-- Supabase project. Do not replace the remote call with local verification.
--
-- NEARLY NO LESSON CONTENT. Speech is never stored, and the scorer runs in-process at end,
-- where it already has the transcript in memory, and persists only derived counts plus the
-- student's own fabricated sentences (see `traps`). Storing the learner's speech would create
-- a standing privacy liability for no analytical gain.
-- But do not read this as "no personal data": `topic` is the learner's own free text, and a
-- `traps` entry quotes a claim about their subject matter, so either can carry specifics from
-- sensitive material. Treat the table as holding personal data when writing a privacy policy
-- or a retention window. Anonymous rows are the hard case: `anon_id` is a localStorage id the
-- server cannot resolve back to a person, so an erasure request can be neither located nor
-- honoured. A time-based retention window is the only workable answer and does not exist yet.
--
-- Additive only (see NOTES.md).

create table public.teach_sessions (
  id            uuid primary key default gen_random_uuid(),

  -- Exactly one of user_id / anon_id is set. Teaching works signed out (public/app.js: auth
  -- "never gates anything"), so anonymous sessions are the common case and dropping them
  -- would undercount the product badly. anon_id is a random id the browser keeps in
  -- localStorage: good enough for crude return-visit counting, and deliberately not a
  -- fingerprint. Cleared storage or a second device reads as a new person, so anonymous
  -- retention is a floor, not a measurement.
  user_id       uuid references auth.users (id) on delete cascade,
  anon_id       text check (char_length(anon_id) between 8 and 64),
  constraint teach_sessions_one_identity check (num_nonnulls(user_id, anon_id) = 1),

  started_at    timestamptz not null default now(),
  ended_at      timestamptz,
  -- Written by a heartbeat DURING the session, so the row is never more than one interval
  -- stale. This exists because `ended_at` is written after the socket closes, and Cloud Run
  -- allocates CPU during request processing — a WebSocket being the request — so a post-close
  -- write can be throttled away. It also recovers the rows a scale-down, crash or OOM would
  -- otherwise leave with no end data at all, which no billing setting can rescue.
  -- Use `coalesce(ended_at, last_seen_at)` as the session end, and
  --   where ended_at is null and last_seen_at < now() - interval '5 minutes'
  -- to count the sessions whose close-out never ran — measured, rather than guessed at.
  last_seen_at  timestamptz,
  -- Wall-clock seconds the learner was actually in the session. Written at teardown, so a
  -- null duration means the row never got its end — which is itself a signal worth keeping
  -- rather than cleaning up.
  duration_s    integer check (duration_s >= 0),

  -- The subject the learner typed. Free text, so it can be sensitive ("revising my chemo
  -- protocol"); capped, never logged to the HTTP-readable ring buffer.
  topic         text check (char_length(topic) <= 200),
  persona       text check (persona in ('eager', 'skeptic', 'confused')),
  language      text check (char_length(language) <= 40),

  -- The cost driver, and the reason it is stored rather than inferred. Gemini Live re-bills
  -- the whole context on every turn, so for fixed total audio the bill scales with the number
  -- of turns, not just their length. Without this column the margin cannot be explained.
  turns         integer check (turns >= 0),
  audio_in_s    integer check (audio_in_s >= 0),
  audio_out_s   integer check (audio_out_s >= 0),
  tokens_in     bigint  check (tokens_in >= 0),
  tokens_out    bigint  check (tokens_out >= 0),
  -- Measured, not modelled. Derived from the token counts at the rates in force.
  cost_usd      numeric(10, 6) check (cost_usd >= 0),

  -- 'timeout' is the 60-minute Cloud Run ceiling; 'handover' is the server moving the client
  -- to a fresh Live session before that ceiling. Distinguishing them matters: a handover is
  -- normal, a timeout means the learner was cut off.
  end_reason    text check (end_reason in ('user_ended', 'timeout', 'handover', 'error', 'disconnect')),

  -- Filled by the transcript scorer after teardown; null means it has not run (or failed).
  -- The 30% wrongness is only a prompt instruction, so nothing knows in-flight which
  -- statements were planted — it has to be judged from the finished transcript.
  scored_at     timestamptz,
  errors_planted integer check (errors_planted >= 0),
  errors_caught  integer check (errors_caught >= 0),
  -- The student's own fabricated sentences and whether the learner corrected each one:
  -- [{ "statement": "...", "concept": "...", "caught": true }]
  -- Written by the AI, not spoken by the learner — but it quotes claims about the learner's
  -- subject matter, so it can still carry specifics from sensitive material. Lower exposure
  -- than storing speech, not zero. It is also what an end-of-session reveal needs, so the
  -- metric and the feature share one source.
  -- Bounded here rather than in the writer: the service role bypasses RLS but not CHECK, so
  -- the database is the one limit application code cannot talk past. 16 KB matches the cap
  -- on learn_nodes.extras.
  traps         jsonb check (octet_length(traps::text) <= 16384),

  constraint teach_sessions_caught_lte_planted
    check (errors_caught is null or errors_planted is null or errors_caught <= errors_planted)
);

-- Retention is the whole point: "sessions for this identity, newest first" has to be fast.
create index teach_sessions_user_started_idx
  on public.teach_sessions (user_id, started_at desc) where user_id is not null;
create index teach_sessions_anon_started_idx
  on public.teach_sessions (anon_id, started_at desc) where anon_id is not null;
-- Cohort and funnel queries scan by day across all identities.
create index teach_sessions_started_at_idx on public.teach_sessions (started_at desc);

-- Row-level security ------------------------------------------------------------
--
-- select only, and only your own rows. The server writes with the service-role key, which
-- bypasses RLS entirely, so no insert/update/delete policy exists on purpose: there is no
-- path by which a browser can create or edit a metric. Anonymous rows are readable by
-- nobody through RLS; they exist for aggregate analysis via the service role.
--
-- Two layers, and the second is the one that survives later carelessness. The withheld grant
-- refuses a client write with 42501 before RLS is consulted; and RLS with no matching
-- permissive policy is default-deny, so even if someone later runs the classic
-- `grant all on all tables in schema public to authenticated` to clear a permissions error,
-- inserts are STILL refused — there is no insert policy for the widened grant to use. A
-- WITH CHECK on a policy that should not exist would be strictly weaker than its absence.
--
-- The select grant is COLUMN-LEVEL, and that is a decision rather than an oversight. A
-- learner may read what they lived through — the topic, how long it ran, how it ended, and
-- which planted errors they caught. They may not read the cost accounting: `cost_usd`,
-- `tokens_in`, `tokens_out`, `turns`, `audio_in_s`, `audio_out_s`. Those are withheld
-- because Gemini's rates are public, so a handful of sessions of differing length would
-- hand anyone with a free account Poken's cost curve and therefore its gross margin. Row
-- scoping would not help: the data is genuinely theirs, the exposure is commercial, not
-- personal. Column grants compose with RLS exactly as table grants do.
-- If a future screen should show a learner their own session cost, widen this deliberately.
--
-- READ THIS BEFORE WRITING A CLIENT QUERY AGAINST THIS TABLE. Column-level grants make
-- PostgreSQL refuse `select *` outright with 42501 — it does not quietly return the readable
-- subset. `public/learn-store.js` uses `.select("*")` twice, so copying the nearest working
-- example here fails in a way that looks like broken RLS and is not. Name your columns.
-- `count(*)` is fine; it needs no column privilege.

alter table public.teach_sessions enable row level security;

revoke all on public.teach_sessions from anon;
revoke all on public.teach_sessions from authenticated;
grant select (
  id, user_id, started_at, ended_at, duration_s,
  topic, persona, language, end_reason,
  scored_at, errors_planted, errors_caught, traps
) on public.teach_sessions to authenticated;

create policy "teach_sessions: owner select" on public.teach_sessions
  for select to authenticated
  using (user_id = (select auth.uid()));
