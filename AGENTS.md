Poken: "learn by teaching" web app; the user teaches AI students powered by Gemini Live.

verify: npm run verify   (typecheck, `node --check` on public/{app,learn,auth}.js, 4 offline script tests; no network or secrets)
run: npm run dev   (tsx watch on :8000; needs GEMINI_API_KEY in .env)
deploy: by hand, never from an agent: gcloud builds submit --config cloudbuild.yaml --project poken-app-260919

## Gotchas
- Read NOTES.md before non-trivial changes; it records decisions and past mistakes.
- api/server.ts throws at import unless GEMINI_API_KEY is non-empty; offline tests use scripts/test-env.txt (placeholder key).
- Not in verify: supabase/tests/*.sql (need a database), scripts/smoke-prod.mjs and *-probe.mjs (live services).
- Cloud Run `--timeout=3600` and `SESSION_TIMEOUT_S=3600` must change together; a wrong value silently breaks session handover.
- Do not re-tighten the open-questions reflection prompt: it is tuned for recall, measured (NOTES.md).
- All auth goes through `window.pokenAuth` in public/auth.js. Never create a second Supabase client.
- Script load order in index.html matters (auth.js before app.js and learn-store.js).
- Supabase migrations must be additive (no renames or drops): the DB can be ahead of the deployed code.
- Supabase anonymous sign-in must stay off (public repo, publishable key).
- Deploys overlap-race: check `latestReadyRevisionName` before and after; two overlapping deploys once rolled back a fix.
- Changing the app domain means changing Supabase Site URL and Redirect URLs, not Google Cloud.
- Never put Google OAuth secrets or API keys in the repo.

## Rules
- Before editing a file over 800 lines, split out the part you are changing into its own module (behaviour unchanged, verify passes), then make the change.
- Record standing decisions in docs/DECISIONS.md when they are made.
- Never deploy and never call live Gemini or Supabase from an agent session.
