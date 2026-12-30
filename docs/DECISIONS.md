# Decisions

Append decisions here as they are made (date, decision, why).

- 2026-12-27: **Guests keep using Poken without signing in.** Abuse is limited by website origin, connections and
  request rates instead. A script can fake the origin, so this slows abuse; only a Gemini quota caps the bill.
- 2026-12-27: **Uploads: 5 files a lesson, 12 MB each, 30 MB in total**, because the server has 512 MB. This blocks
  videos over 12 MB. Bigger ones need direct-to-storage uploads.
- 2026-12-27: **40 connections per address, 60 per instance**, and the per-minute rates in `api/server.ts`. They
  are sized so a class of 30 behind one school address can talk and upload at once. Adjust after watching real use.
  New connections are 120 per address per minute, so a class can lose its network twice and still get back in.
  A page that lost its connection names it when it comes back (`key` in the resume token), and the server ends the old
  one first. Otherwise the dead connections of a class of 30 would hold most of the 40 places for up to a minute.
- 2026-12-27: **No WebSocket message over 1 MB.** Files are sent in pieces, and Learn uploads are the file's own
  bytes. One 17 MB message could use up the server's memory before any other check ran.
- 2026-12-27: **No lesson passes yet.** A guest could get one, so a bot could too. Add them with sign-in or a bot check.
- 2026-12-28: **A Learn topic and its uploaded file never move to another account.** When someone else signs in on the
  same tab, unsaved work of the person before is dropped: losing it is better than showing it to a classmate.
  For the same reason a sign-out clears the setup screen (topic, notes, files, "Resume last session"), so shared
  computers are safe and someone signed out by mistake types their notes again.
- 2026-12-28: **Back and the logo ask before leaving a lesson that was taught.** They still skip the reflection on
  purpose; the question only stops a stray tap from throwing the lesson away.
- 2026-12-28: **A YouTube, Drive, Slides or Sheets link is reported as not opened; a Google document is read as text.**
  Those sites answer with their own menus, and the teacher was told the student had read the page.
- 2026-12-28: **A switch to English needs a sentence of its own.** Terms and phrases inside a Chinese, Arabic or Hindi
  sentence never switch the lesson: a wrong switch hides what the teacher says, a late one costs a sentence.
  Going back to a language the lesson had before takes only ten letters of it.
- 2026-12-28: **"Delete all" deletes the topics on screen, never more.** The list stops at 50. A version that went on to
  the older ones deleted topics of another account and topics started meanwhile, whatever guard was added.
- 2026-12-28: **The desktop-only screen is for devices that never had room for the app.** A tablet made small by split
  screen keeps it, or Mute and End would be hidden while the mic and camera are on.
- 2026-12-28: **No code for pages opened before a deploy.** After a deploy or a rollback, reload open tabs: an old page
  cannot upload in Learn or send files over about 780 KB to the new server.
- 2026-12-28: **A topic deleted in one tab comes back if it is added to in another.** The alternative loses what the
  learner went on writing there, and only their own next question or note brings it back.
- 2026-12-28: **No wait without a way out.** A request to Supabase is given up after 30 s (pictures and files 120 s), and
  "Preparing your session" and the reflection show "Stop waiting" after 30 s. Stopping keeps the lesson for Resume.
- 2026-12-28: **"You taught this" goes only to explanations the lesson was given** (in its notes and in the index of the
  first 60). Which of them were really covered would need a change to the reflection prompt.
- 2026-12-28: **A lesson stored in the browser carries its owner**, checked when it is read. A lesson started signed out
  belongs to whoever signs in first; nobody else is offered its Resume or gets its open questions.
- 2026-12-28: **A Learn topic keeps its ids through a sign-out.** The same person coming back saves over the same rows.
  Nobody else can: the topic has an owner, and it is cleared from the screen when a different account signs in. Giving it
  new ids at sign-out, as before, saved the whole topic twice.
- 2026-12-29: **A tidied transcript line is dropped, and the line as heard stays, when it says something else.** That is:
  a number changes; a negation moves, comes or goes; a question mark or percent sign is lost; a word appears that sounds
  like nothing heard (over 30% of its letters differ; in Chinese, two new characters in a row) or is an opposite made by
  its beginning (irreversible, decrease, असंभव); a word of four letters or more disappears that is no filler; or two
  words change places. What the speaker took back ("three, no, four", "I mean", "sorry", "rather") may be left out.
  Numbers are compared by value: api/numbers.ts reads number words, ordinals, Roman numerals and clock times in the
  lesson languages, so "half past three" may become 3:30 (a lone "one" or "first" may come or go). Rejected: a full
  word-by-word diff (merged words, compounds and Chinese make honest tidy-ups look different, and it is slow on long
  lines); counting lost words of three letters (refused more honest tidy-ups than it caught). It knowingly misses: a
  term swapped for a similar-looking one (mitosis to meiosis) or for one already in the line, one swapped Chinese
  character (氧气 to 氮气), short words ("may", "is" to "was"), a negation that changes place only by punctuation
  (四不是五 to 四，不，是五), "not" swapped for "never", 100 200 to 100200, units. It knowingly refuses, at the cost of
  showing the line as heard: fractions and formulas written as symbols (1/2, x², H2O), "nineteen oh five", two Chinese
  homophones fixed side by side. A chunk "10 people" arriving unspaced after a closed "in 2020." is still shown as
  2020.10: by the text it cannot be told from "3." + "5", and the server sends nothing else to go by.
