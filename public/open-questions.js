// ── Open questions ───────────────────────────────────────────────────────────
// Questions a student asked that the teacher left hanging. The reflection detects them
// (api/server.ts, `openQuestions`); this screen is where they come back.
//
// A question closes only when the teacher TEACHES it or dismisses it with the ×. Reading about
// it does not: understanding you have not yet had to explain is not understanding you have
// demonstrated, which is the premise of the app.
//
// Signed out nothing was ever saved, so the landing entry point stays hidden.
(() => {
  const screenEl = document.getElementById("questions-screen");
  const listEl   = document.getElementById("questionsList");
  const linkEl   = document.getElementById("openQuestionsLink");
  const backBtn  = document.getElementById("questionsBackBtn");
  const landing  = document.getElementById("landing-screen");
  if (!screenEl || !listEl || !linkEl) return;

  const store = () => (typeof window.pokenStore?.listOpenQuestions === "function" ? window.pokenStore : null);
  const TEACH_LABEL = "I can answer this now";
  let user = null;
  let rows = [];

  function when(iso) {
    const t = Date.parse(iso || "");
    if (!Number.isFinite(t)) return "";
    const days = Math.floor((Date.now() - t) / 86_400_000);
    if (days <= 0) return "today";
    if (days === 1) return "yesterday";
    if (days < 30) return `${days} days ago`;
    const months = Math.floor(days / 30);
    return months === 1 ? "a month ago" : `${months} months ago`;
  }

  // Grouped by topic title, because that is the one key present whether or not the session
  // was taught off a Learn Mode tree (topic_id is null for a straight-to-teaching session).
  function groupByTopic(list) {
    const groups = new Map();
    for (const q of list) {
      const key = (q.topicTitle || "").trim() || "Untitled topic";
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(q);
    }
    return groups;
  }

  function show() {
    if (landing) landing.style.display = "none";
    screenEl.style.display = "block";
    screenEl.classList.add("fade-in");
    setTimeout(() => screenEl.classList.remove("fade-in"), 300);
    if (rows.length) render(); else listEl.replaceChildren();   // not "Nothing open" before the answer is here
    load();
  }

  function hide() {
    screenEl.style.display = "none";
  }

  function toLanding() {
    hide();
    if (typeof window.pokenShowLanding === "function") window.pokenShowLanding();
    else if (landing) landing.style.display = "flex";
  }

  let loads = 0;
  let more = false;   // the database holds older ones than the list asks for
  const dismissed = new Set();   // a list asked for before the × landed still holds them
  let unread = false;   // the last load failed
  async function load() {
    const s = store(), run = ++loads;
    if (!s || !user) { rows = []; unread = false; render(); return; }
    const list = await s.listOpenQuestions();
    if (run !== loads) return;   // loaded again since, maybe for another account
    rows = (list || []).filter(r => !dismissed.has(r.id)).slice(0, 200);
    more = list?.length > 200;
    unread = !list;
    render();
  }

  function render() {
    listEl.replaceChildren();
    if (user && window.pokenQuestionsPending?.has(user.id)) listEl.append(el("div", "q-empty", "Questions from your last lesson are not saved yet. Keep this tab open and look again in a minute."));
    if (user && window.pokenQuestionsLost?.has(user.id)) listEl.append(el("div", "q-empty", "Questions from a recent lesson couldn't be saved, so they are not here."));
    if (!rows.length) {
      if (unread || !listEl.childElementCount) listEl.append(el("div", "q-empty", unread ? "Couldn't load your questions. Check your connection and try again."
        : "Nothing open. Teach something and see what your students ask."));
      return;
    }
    for (const [topicTitle, items] of groupByTopic(rows)) {
      const block = el("div", "q-topic");
      const head = el("div", "q-topic-head");
      head.append(
        el("span", "q-topic-name", topicTitle),
        el("span", "q-topic-count", items.length === 1 ? "1 question" : `${items.length} questions`),
      );
      block.append(head);

      for (const q of items) block.append(itemEl(q, topicTitle));
      listEl.append(block);
    }
    if (more) listEl.append(el("div", "q-empty", "These are your newest 200 open questions. Close some to see older ones."));
  }

  function itemEl(q, topicTitle) {
    const ago = when(q.createdAt);
    const meta = el("div", "q-meta");
    // The reason tag is shown bare: in live probes the model labelled the same event wrong /
    // unanswered / skipped on different runs, so a sentence explaining it would often be false.
    meta.append(el("span", `q-reason ${q.reason}`, q.reason), el("span", "", ago ? `· ${ago}` : ""));
    const body = el("div", "q-body");
    body.append(el("div", "q-text", q.question), meta);

    // Read about it, or prove you can answer it. Only teaching it (or the ×) closes it.
    const learn = button("q-learn", "Learn about it", () => learnIt(q, learn));
    const teach = button("q-teach", TEACH_LABEL, () => teachIt(q, topicTitle, teach));
    const x = button("q-x", "×", () => closeIt(q));
    x.setAttribute("aria-label", "Close this question");
    x.title = "Close this question";

    const actions = el("div", "q-actions");
    actions.append(learn, teach, x);
    const row = el("div", "q-item");
    row.append(body, actions);
    return row;
  }

  function el(tag, className, text) {
    const e = document.createElement(tag);
    if (className) e.className = className;
    if (text != null) e.textContent = text;
    if (className === "q-text" || className === "q-topic-name") e.dir = "auto";
    return e;
  }

  function button(className, label, onClick) {
    const b = el("button", className, label);
    b.type = "button";
    b.addEventListener("click", onClick);
    return b;
  }

  async function closeIt(q) {
    const s = store();
    dismissed.add(q.id);
    const at = [...listEl.querySelectorAll(".q-x")].indexOf(document.activeElement);
    rows = rows.filter(r => r.id !== q.id);   // at once, before the network answers
    render();
    if (at >= 0) { const left = listEl.querySelectorAll(".q-x"); (left[at] || left[at - 1] || backBtn)?.focus(); }   // the keyboard stays put
    if (s && !(await s.closeOpenQuestion(q.id))) {   // it is still open: show it again, and say why it is back
      dismissed.delete(q.id);
      await load();
      // Closed all the same when only the answer was lost: the list just read does not have it.
      if (!unread && !rows.some(r => r.id === q.id)) return;
      listEl.prepend(el("div", "q-empty", "Couldn't close that question. Check your connection and try again."));
    }
  }

  // Read about it in Learn Mode, at the paragraph most likely to answer it. The question stays open.
  async function learnIt(q, btn) {
    btn.disabled = true;
    const was = btn.textContent;
    btn.textContent = "Opening…";
    try {
      const opening = window.pokenLearnFromQuestion?.({
        topicId: q.topicId, topicTitle: q.topicTitle, question: q.question, language: q.language,
      });
      if (opening) hide();   // Learn is up already; left underneath, this screen outlives a Back
      if (await opening) return;
      screenEl.style.display = "block";
      btn.textContent = "No saved notes";
      setTimeout(() => { btn.textContent = was; btn.disabled = false; }, 2500);
    } catch (err) {
      console.warn("[Poken] learn from question failed:", err);
      btn.textContent = was;
      btn.disabled = false;
    }
  }

  // Straight into a teaching session whose student opens by asking this question. Only the
  // topic name and the question travel — never the previous transcript, which would cost far
  // more tokens than the context is worth.
  async function teachIt(q, topicTitle, btn) {
    btn.disabled = true;
    btn.textContent = "Starting…";
    const customTopic = document.getElementById("customTopic");
    const sessionLang = document.getElementById("sessionLanguage");
    if (customTopic) customTopic.value = topicTitle;
    if (sessionLang && q.language) sessionLang.value = q.language;
    window.pokenSeedQuestion = { id: q.id, question: q.question };
    hide();
    try {
      await window.pokenConnect?.();
    } finally {
      btn.disabled = false;
      btn.textContent = TEACH_LABEL;
    }
  }

  // Called by app.js when a reflection comes back, so a seeded question closes itself once
  // the teacher has actually answered it.
  window.pokenSettleSeedQuestion = async (data) => {
    const seed = window.pokenSeedQuestion;
    window.pokenSeedQuestion = null;
    if (!seed || !data || data.seededAnswered !== true) return;
    const s = store();
    if (s) await s.closeOpenQuestion(seed.id);
    rows = rows.filter(r => r.id !== seed.id);
  };

  // Another account can sign in before the lesson ends; its questions are not theirs.
  let teacher = null;
  window.pokenLessonStarts = () => { teacher = user?.id; };

  // Saves what a reflection found. Called by app.js with the session's topic.
  window.pokenSaveOpenQuestions = async (topic, data) => {
    const s = store();
    const list = Array.isArray(data?.openQuestions) ? data.openQuestions : [];
    if (!s || !user || (teacher && teacher !== user.id) || !list.length || !topic?.title) return 0;
    const uid = user.id;   // the account may change while the list is read
    // A question still open is not saved twice: a seeded one that went unanswered comes back here.
    // Only sentence punctuation is ignored: C++ and C, or x > 0 and x < 0, are different questions.
    const key = (t) => String(t).toLowerCase().replace(/[.,;:?](?=\s|$)|["'“”‘’«»。，、？！；：؟،।…]/gu, " ").replace(/\s+/g, " ").trim();
    const open = await s.listOpenQuestions() || await s.listOpenQuestions() || [];   // a failed read would save every question twice
    const have = new Set(open.filter(q => q.topicTitle === topic.title.trim()).map(q => key(q.question)));
    const withIds = list.filter(q => !have.has(key(q.question)) && have.add(key(q.question)))
      .map(q => ({ id: crypto.randomUUID(), question: q.question, reason: q.reason }));
    return s.saveOpenQuestions(topic, withIds, undefined, uid);
  };

  linkEl.addEventListener("click", show);
  backBtn?.addEventListener("click", toLanding);

  // Only an actual sign-out leaves the screen: the first (signed-out) auth event must not
  // undo a restore that just re-opened it after the Google redirect.
  window.pokenAuth?.onAuthChange((u) => {
    const wasSignedIn = !!user;
    if (user?.id !== u?.id) { loads++; rows = []; listEl.replaceChildren(); }   // they were the last person's
    user = u;
    teacher ||= u?.id;   // a lesson begun signed out is of whoever signs in during it
    linkEl.hidden = !u;
    if (!u) {
      if (wasSignedIn && screenEl.style.display === "block") toLanding();
    } else if (screenEl.style.display === "block") {
      load();
    }
  });

  window.pokenScreens?.register("questions", () => show());
})();
