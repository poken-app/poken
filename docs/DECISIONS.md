# Decisions

Append decisions here as they are made (date, decision, why).

- 2026-12-27: **Guests keep using Poken without signing in.** Abuse is limited by website origin, connections and
  request rates instead. A script can fake the origin, so this slows abuse; only a Gemini quota caps the bill.
- 2026-12-27: **Uploads: 5 files a lesson, 12 MB each, 30 MB in total**, because the server has 512 MB. This blocks
  videos over 12 MB. Bigger ones need direct-to-storage uploads.
- 2026-12-27: **30 connections per address, 60 per instance**, and the per-minute rates in `API_LIMITS`
  (`api/server.ts`). These are first guesses: adjust them after watching real use.
- 2026-12-27: **No lesson passes yet.** A guest could get one, so a bot could too. Add them with sign-in or a bot check.
