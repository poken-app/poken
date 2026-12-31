// Runs public/learn.js, learn-store.js and open-questions.js in a stub page against a fake Supabase
// that enforces the migrations' constraints: saved work must survive failures. Offline.
// Run: node scripts/test-learn-save.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const wait = (ms = 20) => new Promise(r => setTimeout(r, ms));

function fakeEl(tag = 'div', id = '') {
  const listeners = {}, classes = new Set(), kids = {};
  const el = {
    tagName: tag.toUpperCase(), id, listeners, children: [], dataset: {}, value: '', checked: false, disabled: false, hidden: false,
    textContent: '', innerHTML: '', className: '', files: [],
    style: { setProperty() {}, removeProperty() {} },
    classList: { add: (...c) => c.forEach(x => classes.add(x)), remove: (...c) => c.forEach(x => classes.delete(x)), contains: c => classes.has(c), toggle: (c, on = !classes.has(c)) => { on ? classes.add(c) : classes.delete(c); return on; } },
    addEventListener: (t, f) => (listeners[t] ||= []).push(f), removeEventListener() {},
    fire: (t, e = {}) => Promise.all((listeners[t] || []).map(f => f({ preventDefault() {}, stopPropagation() {}, target: el, ...e }))),
    click: () => el.fire('click'),
    appendChild: c => (el.children.push(c), c), append: (...c) => el.children.push(...c), prepend() {}, replaceChildren: (...c) => { el.children = c; }, remove() {}, insertAdjacentElement() {},
    querySelector: s => (kids[s] ||= fakeEl('div', s)), querySelectorAll: () => [],
    setAttribute() {}, getAttribute: () => '', focus() {}, scrollIntoView() {}, play: async () => {}, contains: () => false, closest: () => null,
    getBoundingClientRect: () => ({ width: 100, height: 100, left: 0, top: 0 }),
    getContext: () => new Proxy({}, { get: () => () => {}, set: () => true }), toDataURL: () => 'data:image/jpeg;base64,AAAA',
    get lastElementChild() { return (kids.__last ||= fakeEl()); }, get childElementCount() { return el.children.length; }, isConnected: true,
  };
  return el;
}
// Fake Supabase with the migrations' constraints. `net` injects failures and delays.
function db() {
  const t = { learn_topics: [], learn_nodes: [], open_questions: [] }, images = new Map();
  const net = { fail: () => false, delay: () => 0, log: [] };
  let uid = null; const authCbs = new Set();
  const check = (table, r) => {
    if (!uid || r.user_id !== uid) return 'rls';
    if (Object.values(r).some(v => typeof v === 'string' && !v.isWellFormed())) return 'invalid json';   // half an emoji: Postgres refuses the row
    if (table === 'learn_nodes') {
      if (!t.learn_topics.some(x => x.id === r.topic_id && x.user_id === uid)) return 'rls topic';
      if (r.parent_id && !t.learn_nodes.some(p => p.id === r.parent_id && p.topic_id === r.topic_id && p.user_id === uid)) return 'rls parent';
      if ((r.label||'').length > 400 || (r.question||'').length > 1000 || (r.body||'').length > 20000) return 'check';
    }
    if (table === 'open_questions' && r.topic_id && !t.learn_topics.some(x => x.id === r.topic_id)) return 'fk topic';
    if (table === 'learn_topics' && !(r.title.length >= 1 && r.title.length <= 200)) return 'check';
  };
  function q(table) {
    let op = 'select', payload, filters = [], one = false, lim = 1e9;
    const run = async () => {
      const asker = uid;   // the token went out with the request
      const d = net.delay(table, op); if (d) await wait(d);
      net.log.push(`${op} ${table}`);
      if (net.fail(table, op)) return { data: null, error: { message: 'network' } };
      const mine = t[table].filter(r => r.user_id === asker && filters.every(f => f(r)));
      if (op === 'insert') { const r = { id: crypto.randomUUID(), user_id: uid, ...payload }; const e = check(table, r); if (e) return { data: null, error: { message: e, code: e === 'fk topic' ? '23503' : '42501' } }; if (t[table].some(x => x.id === r.id)) return { data: null, error: { message: 'duplicate key', code: '23505' } }; t[table].push(r); if (net.lost?.(table)) return { data: null, error: { message: 'network' } }; return { data: r, error: null }; }
      if (op === 'upsert') { for (const p of [payload].flat()) { const old = t[table].find(x => x.id === p.id); const r = { user_id: uid, ...old, ...p }; const e = check(table, r); if (e) return { data: null, error: { message: e, code: e === 'fk topic' ? '23503' : '42501' } }; old ? Object.assign(old, r) : t[table].push(r); } return { error: null }; }
      if (op === 'delete') { for (const r of mine) { t[table].splice(t[table].indexOf(r), 1); if (table === 'learn_topics') t.learn_nodes = t.learn_nodes.filter(n => n.topic_id !== r.id); } return { error: null }; }
      if (op === 'update') { mine.forEach(r => Object.assign(r, payload)); return { error: null }; }
      const rows = mine.slice(0, lim).map(r => ({ ...r }));
      return { data: one ? rows[0] ?? null : rows, error: null };
    };
    const b = {
      select: () => b, single: () => (one = true, b), maybeSingle: () => (one = true, b), order: () => b, limit: n => (lim = n, b),
      eq: (k, v) => (filters.push(r => r[k] === v), b), is: (k, v) => (filters.push(r => (r[k] ?? null) === v), b),
      not: (k) => (filters.push(r => r[k] != null), b), or: () => b,
      insert: p => (op = 'insert', payload = p, b), upsert: p => (op = 'upsert', payload = p, b), update: p => (op = 'update', payload = p, b), delete: () => (op = 'delete', b),
      then: (a, c) => run().then(a, c),
    };
    return b;
  }
  const sb = {
    from: q,
    auth: { getSession: async () => (net.unreadable ? { data: { session: null }, error: new Error('refresh failed') } : { data: { session: uid ? { user: { id: uid } } : null } }) },
    storage: { from: () => ({ upload: async (p, bytes) => net.fail('storage', 'upload') ? { error: { message: 'network' } } : (images.set(p, bytes), { error: null }), remove: async ps => (ps.forEach(p => images.delete(p)), { error: null }), createSignedUrl: async p => ({ data: { signedUrl: 'https://x/' + p }, error: null }) }) },
  };
  const hooks = [];
  const pokenAuth = {
    client: async () => sb, onAuthReset: f => hooks.push(f), currentUser: async () => uid && { id: uid }, takeReturn: () => null, writeReturn() {},
    signIn: async () => true, signOut: async () => true,
    onAuthChange: cb => { authCbs.add(cb); return () => authCbs.delete(cb); },
  };
  return { t, images, net, pokenAuth, auth(id) { uid = id; hooks.forEach(f => f()); authCbs.forEach(f => f(id ? { id } : null)); }, setUid(id) { uid = id; } };
}

function page(d, { explain, stash } = {}) {
  const els = {}, listeners = {}, gates = [], bodies = [];
  const doc = fakeEl('document');
  doc.getElementById = id => (els[id] ||= fakeEl('div', id));
  doc.createElement = t => fakeEl(t);
  doc.createTextNode = t => ({ textContent: t });
  doc.body = fakeEl('body');
  const store = new Map(stash ? [["poken_learn_stash", stash]] : []);
  const sse = objs => new TextEncoder().encode(objs.map(o => `data: ${JSON.stringify(o)}\n\n`).join(''));
  const fetch = async (url, o) => {
    if (url === '/api/learn/explain') {
      let n = 0, done; const body = JSON.parse(o.body); bodies.push(body); const gate = new Promise(r => done = r); gates.push(done);
      if (explain !== 'manual') done(`About ${body.selection || body.topic}.`);
      return { ok: true, body: { getReader: () => ({ read: async () => n++ ? { done: true } : { value: sse([{ text: await gate }, { done: true }]), done: false } }) } };
    }
    return { ok: true, json: async () => (url === '/api/learn/extras' ? {} : url === '/api/learn/material' ? { text: 'SLIDES' } : { base64: 'AAAA', mimeType: 'image/png' }) };
  };
  const ctx = {
    document: doc, console: { log() {}, info() {}, warn() {}, error: console.error }, fetch, pokenAuth: d.pokenAuth, pokenConfirm: async () => true, alert() {},
    sessionStorage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) },
    // A save left owed is tried again for as long as the page is open: that must not keep this script running.
    setTimeout: (f, ms) => { const t = setTimeout(f, ms); if (ms >= 5000) t.unref(); return t; }, clearTimeout, setInterval, clearInterval, TextDecoder, TextEncoder, AbortSignal, AbortController, DOMException, URL, URLSearchParams, crypto, atob, btoa,
    requestAnimationFrame: () => 1, scrollTo() {}, scrollY: 0,
    addEventListener: (t, f) => (listeners[t] ||= []).push(f),
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  const load = f => vm.runInContext(fs.readFileSync(new URL('../public/' + f, import.meta.url), 'utf8'), ctx, { filename: f });
  load('learn-store.js'); load('learn.js');
  doc.getElementById('learn-screen').style.display = 'block';   // the learner is on Learn
  const el = id => doc.getElementById(id);
  const learn = async (topic) => { el('learnTopic').value = topic; el('learnLanguage').value = 'English'; await el('learnForm').fire('submit'); await wait(); };
  const followup = async q => { el('learnFollowupInput').value = q; await el('learnFollowup').fire('submit'); await wait(); };
  const fire = (t, e) => (listeners[t] || []).forEach(f => f({ preventDefault() {}, ...e }));
  const leaveWarns = () => { let w = false; fire('beforeunload', { preventDefault() { w = true; } }); return w; };
  return { ctx, el, load, bodies, gates, learn, followup, fire, leaveWarns };
}

const labels = d => d.t.learn_nodes.map(n => n.label);
const signedIn = async (opts) => { const d = db(), p = page(d, opts); d.auth('A'); await wait(); return { d, p }; };
const once = (d, table, op, times = 1) => { let k = 0; d.net.fail = (t, o) => t === table && o === op && k++ < times; };

const checks = {
  'a tree opened before a lesson elsewhere does not save over its mark': async () => {
    const { d, p } = await signedIn(); await p.learn('Vaccines');
    const save = p.ctx.pokenStore.saveNode, row = { ...d.t.learn_nodes[0] };
    d.t.learn_nodes[0].mastery = 'shaky';   // the lesson, on another device
    assert.equal(await save({ ...row, mastery: 'read' }), true);
    assert.equal(d.t.learn_nodes[0].mastery, 'shaky');
  },
  'a topic whose create answer was lost is not made a second time after the sign-in trip': async () => {
    const { d, p } = await signedIn(); d.net.lost = t => t === 'learn_topics'; await p.learn('Cells'); d.net.lost = null;
    p.ctx.pokenStashForSignIn();
    const kept = p.ctx.sessionStorage.getItem('poken_learn_stash');
    page(d, { stash: kept }); d.auth('A'); await wait(50);
    assert.equal(d.t.learn_topics.length, 1);
    assert.deepEqual(d.t.learn_nodes.map(n => n.topic_id), [d.t.learn_topics[0].id]);
    // Someone else coming back to it starts from a fresh id.
    const other = page(d, { stash: kept }); d.auth('B'); await wait(); await other.learn('Rocks');
    assert.deepEqual(d.t.learn_topics.map(t => t.title), ['Cells', 'Rocks']);
    assert.notEqual(d.t.learn_topics[1].id, d.t.learn_topics[0].id);
  },
  'signed out with something unsaved, the same person back in has one topic, not two': async () => {
    const { d, p } = await signedIn(); await p.learn('Vaccines');
    once(d, 'learn_nodes', 'upsert'); await p.followup('Why?');
    d.auth(null); await wait();
    p.ctx.pokenStashForSignIn();   // and by way of Google, which loads the page afresh
    page(d, { stash: p.ctx.sessionStorage.getItem('poken_learn_stash') }); d.auth('A'); await wait(50);
    assert.equal(d.t.learn_topics.length, 1);
    assert.deepEqual(d.t.learn_nodes.map(r => r.body), ['About Vaccines.', 'About Vaccines.']);
  },
  'a saved picture survives signing out with something unsaved, and coming back through Google': async () => {
    const { d, p: first } = await signedIn(); await first.learn('Vaccines'); const { id } = d.t.learn_topics[0];
    d.t.learn_nodes[0].image_path = 'A/x.png'; d.images.set('A/x.png', 1);
    const p = page(d); d.auth('A'); await wait();
    await p.ctx.pokenLearnFromQuestion({ topicId: id, question: 'x' }); await wait(250);
    once(d, 'learn_nodes', 'upsert'); await p.followup('Why?');
    d.auth(null); await wait(); p.ctx.pokenStashForSignIn();
    page(d, { stash: p.ctx.sessionStorage.getItem('poken_learn_stash') }); d.auth('A'); await wait(50);
    assert.deepEqual(d.t.learn_topics.map(t => t.id), [id]);
    assert.deepEqual(d.t.learn_nodes.map(n => n.image_path ?? null), ['A/x.png', null]);
  },
  'a mastery mark does not store an explanation still being written': async () => {
    const { d, p } = await signedIn(); await p.learn('Vaccines');
    let n = 0, end; p.ctx.fetch = async () => ({ ok: true, body: { getReader: () => ({ read: () => (n++ ? new Promise(r => end = r) : Promise.resolve({ done: false, value: new TextEncoder().encode('data: {"text":"Half an"}\n\n') })) }) } });
    await p.followup('Why?');
    p.el('learnTree').querySelectorAll = () => p.ctx.pokenLearnIndex('Vaccines').map(n => ({ dataset: { nodeId: n.id } }));
    assert.match(p.ctx.pokenLearnNotes('Vaccines', 9999), /Half an/); p.ctx.pokenLearnReflection({}, 'Vaccines'); await wait();
    end({ done: true }); await wait();
    assert.deepEqual(d.t.learn_nodes.map(r => r.body), ['About Vaccines.']);
  },
  'a topic that could not be created is created by the next save': async () => {
    const { d, p } = await signedIn(); once(d, 'learn_topics', 'insert');
    await p.learn('Vaccines');
    assert.equal(p.leaveWarns(), true, 'warns while unsaved');
    await p.followup('Why?');
    assert.deepEqual([d.t.learn_topics.length, labels(d)], [1, ['', 'Why?']]);
    assert.equal(p.leaveWarns(), false);
  },
  'a topic whose create answer was lost is not created twice': async () => {
    const { d, p } = await signedIn(); let k = 0; d.net.lost = t => t === 'learn_topics' && !k++;
    await p.learn('Vaccines'); await p.followup('Why?');
    assert.deepEqual([d.t.learn_topics.length, labels(d)], [1, ['', 'Why?']]);
  },
  'a label cut inside an emoji still saves': async () => {
    const { d, p } = await signedIn(); await p.learn('Vaccines');
    await p.followup('a'.repeat(89) + '😀 why?');
    assert.equal(d.t.learn_nodes.length, 2);
  },
  'leaving warns while an explanation failed to save': async () => {
    const { d, p } = await signedIn(); d.net.fail = (t, o) => t === 'learn_nodes' && o === 'upsert';
    await p.learn('Vaccines');
    assert.equal(p.leaveWarns(), true);
  },
  'a root that failed to save goes in ahead of its branch': async () => {
    const { d, p } = await signedIn(); once(d, 'learn_nodes', 'upsert');
    await p.learn('Vaccines'); await p.followup('Why?');
    assert.deepEqual(labels(d), ['', 'Why?']);
  },
  'sign-in that arrives mid-explanation still saves it': async () => {
    const d = db(), p = page(d, { explain: 'manual' });
    await p.learn('Vaccines'); d.auth('A'); await wait(); p.gates[0]('Immunity.'); await wait(50);
    assert.equal(d.t.learn_nodes[0]?.body, 'Immunity.');
  },
  'a slow create for an abandoned topic leaves the open one alone': async () => {
    const { d, p } = await signedIn(); await p.learn('Old'); const old = d.t.learn_topics[0].id;
    let k = 0; d.net.delay = (t, o) => (o === 'insert' && !k++ ? 150 : 0);
    await p.el('learnTopicsBtn').click(); await p.learn('Slow');
    await p.el('learnTopicsBtn').click(); await p.ctx.pokenLearnFromQuestion({ topicId: old, question: 'x' }); await wait(250);
    assert.equal(p.ctx.pokenLearnTopicId('Old'), old);
  },
  'a question typed across a sign-out in another tab is still asked': async () => {
    const { d, p } = await signedIn(); d.net.fail = (t, o) => o === 'insert';
    await p.learn('Vaccines');
    const node = p.el('learnTree').children[0];
    const block = { dataset: { nodeId: node.dataset.nodeId, blockIdx: '0' }, textContent: 'About Vaccines.', nodeType: 1, closest: () => block, contains: () => true };
    node.querySelectorAll = () => [block]; p.el('learn-screen').style.display = 'block';
    p.ctx.document.getSelection = () => ({ isCollapsed: false, rangeCount: 1, removeAllRanges() {}, getRangeAt: () => ({ startContainer: block, endContainer: block, startOffset: 0, endOffset: 5, intersectsNode: () => true, getBoundingClientRect: () => ({ left: 0, top: 0, width: 0 }) }) });
    p.ctx.document.createRange = () => { let n = 0; return { selectNodeContents() {}, setEnd(c, o) { n = o; }, toString: () => 'x'.repeat(n) }; };
    await p.ctx.document.fire('selectionchange'); await p.el('learnAskBtn').click(); p.el('learnAskInput').value = 'why?';
    d.auth(null); await wait();
    await p.el('learnAskForm').fire('submit'); await wait();
    assert.equal(p.gates.length, 2);
  },
  'a page restored after leaving for Google warns about unsaved work again': async () => {
    const d = db(), p = page(d); d.auth(null); await wait(); await p.learn('Vaccines');
    await p.el('learnBannerSignIn').click(); await wait(); p.fire('pageshow', { persisted: true });
    assert.equal(p.leaveWarns(), true);
  },
  'a question still open is not saved again': async () => {
    const { d, p } = await signedIn(); p.load('open-questions.js'); d.auth('A'); await wait();
    const topic = { id: null, title: 'Vaccines' }, q = (question) => ({ openQuestions: [{ question, reason: 'skipped' }] });
    await p.ctx.pokenSaveOpenQuestions(topic, q('Why boosters?'));
    await p.ctx.pokenSaveOpenQuestions(topic, q('why boosters'));
    await p.ctx.pokenSaveOpenQuestions(topic, q('Why two doses?'));
    assert.equal(d.t.open_questions.length, 2);
  },
  'questions from a lesson go to nobody who signed in during it, and a guest who signs in keeps theirs': async () => {
    const { d, p } = await signedIn(); p.load('open-questions.js'); d.auth('A'); await wait();
    const save = () => p.ctx.pokenSaveOpenQuestions({ id: null, title: 'Vaccines' }, { openQuestions: [{ question: 'Why?', reason: 'wrong' }] });
    p.ctx.pokenLessonStarts(); d.auth(null); d.auth('B'); await wait();
    assert.equal(await save(), 0);
    d.auth(null); await wait(); p.ctx.pokenLessonStarts(); d.auth('B'); await wait();
    assert.equal(await save(), 1);
  },
  'a question on screen goes when another account signs in': async () => {
    const { d, p } = await signedIn(); let dropped = 0; p.ctx.dropQuestion = () => { dropped++; };
    d.auth('A'); await wait(); assert.equal(dropped, 0, 'the same account');
    d.auth('B'); await wait(); assert.equal(dropped, 1);
  },
  'questions from a lesson whose topic was deleted are still kept': async () => {
    const { d, p } = await signedIn(); p.load('open-questions.js'); d.auth('A'); await wait();
    assert.equal(await p.ctx.pokenSaveOpenQuestions({ id: 'gone', title: 'Vaccines' }, { openQuestions: [{ question: 'Why?', reason: 'wrong' }] }), 1);
  },
  'an answer with Windows line endings keeps its headings and lists': async () => {
    const d = db(), p = page(d, { explain: 'manual' });
    await p.learn('Cells'); d.auth('A'); await wait(); p.gates[0]('## Head\r\n\r\n- one\r\n- two'); await wait(50);
    const tags = p.el('learnTree').children[0].children.filter(c => c.className === 'learn-block').map(c => c.tagName);
    assert.deepEqual(tags.slice(-2), ['H4', 'UL']);   // the stub page keeps earlier renders
  },
  'generated text takes its direction from its own language': async () => {
    const { p } = await signedIn(); await p.learn('اللقاحات');
    const block = p.el('learnTree').children[0].children.find(c => c.className === 'learn-block');
    assert.equal(block.dir, 'auto');
  },
  'a delete that was done but never answered is not called failed': async () => {
    const { d, p } = await signedIn(); await p.learn('Vaccines'); const { id } = d.t.learn_topics[0];
    d.net.delay = (t, o) => (t === 'learn_topics' && o === 'delete' ? (d.t.learn_topics.length = 0) : 0);
    d.net.fail = (t, o) => t === 'learn_topics' && o === 'delete';
    assert.equal(await p.ctx.pokenStore.deleteTopic(id), true);
  },
  'a topic delete that fails keeps its pictures, one that works removes them': async () => {
    const { d, p } = await signedIn(); await p.learn('Vaccines'); const { id } = d.t.learn_topics[0];
    d.t.learn_nodes[0].image_path = 'A/x.png'; d.images.set('A/x.png', 1); once(d, 'learn_topics', 'delete');
    assert.equal(await p.ctx.pokenStore.deleteTopic(id), false);
    assert.equal(d.images.has('A/x.png'), true);
    assert.equal(await p.ctx.pokenStore.deleteTopic(id), true);
    assert.equal(d.images.has('A/x.png'), false);
  },
  'a saved topic that cannot be loaded says so': async () => {
    const { d, p } = await signedIn(); await p.learn('Vaccines'); await p.el('learnTopicsBtn').click(); await wait();
    const open = p.el('learnTopics').children.at(-1).children[0]; d.net.fail = () => true;
    await open.click(); await wait();
    assert.match(open.children[1].textContent, /Couldn't open/);
  },
  'a saved topic that loads late does not take the screen from a newer one': async () => {
    for (const late of [p => p.el('learnTopics').children.at(-1).children[0].click(), p => p.ctx.pokenLearnFromQuestion({ topicId: 'saved', question: 'why?' })]) {
      const { d, p } = await signedIn(); d.t.learn_topics.push({ id: 'saved', user_id: 'A', title: 'Old', language: 'English' });
      await p.el('learnTopicsBtn').click(); await wait();
      let release; const load = p.ctx.pokenStore.loadTree;
      p.ctx.pokenStore.loadTree = async id => { await new Promise(r => (release = r)); return load(id); };
      const opening = late(p); await wait();
      await p.learn('Vaccines'); release(); await opening; await wait();
      assert.equal(p.el('learnTopic').value, 'Vaccines');
    }
    // Leaving Learn while it loads counts too.
    const { d, p } = await signedIn(); d.t.learn_topics.push({ id: 'saved', user_id: 'A', title: 'Old', language: 'English' });
    await p.el('learnTopicsBtn').click(); await wait();
    let release; const load = p.ctx.pokenStore.loadTree;
    p.ctx.pokenStore.loadTree = async id => { await new Promise(r => (release = r)); return load(id); };
    const opening = p.el('learnTopics').children.at(-1).children[0].click(); await wait();
    await p.el('learnBackBtn').click(); release(); await opening; await wait();
    assert.equal(p.el('learn-screen').style.display, 'none');
    assert.notEqual(p.el('learnTopic').value, 'Old');
  },
  'leaving Learn while the best saved answer loads writes nothing new': async () => {
    const { d, p } = await signedIn(); d.t.learn_topics.push({ id: 'saved', user_id: 'A', title: 'Old', language: 'English' });
    p.ctx.pokenStore.searchNodes = async () => [{ id: 'n', topicId: 'saved', body: 'chlorophyll leaves absorb light strongly' }];
    let release; const load = p.ctx.pokenStore.loadTree;
    p.ctx.pokenStore.loadTree = async id => { await new Promise(r => (release = r)); return load(id); };
    const asking = p.ctx.pokenLearnFromQuestion({ topicTitle: 'Light', question: 'Why do chlorophyll leaves absorb light?' }); await wait();
    await p.el('learnBackBtn').click(); release(); await asking; await wait(250);
    assert.deepEqual(d.t.learn_topics.map(t => t.title), ['Old']);
  },
  'Open questions gives way to Learn at once, and comes back if Learn has nothing': async () => {
    const { d, p } = await signedIn(); p.load('open-questions.js'); d.auth('A'); await wait();
    d.t.open_questions.push({ id: 'q', user_id: 'A', topic_title: 'Diary', question: 'Why?', reason: 'wrong', language: 'English' });
    p.el('openQuestionsLink').fire('click'); await wait(20);
    const find = e => (e.className === 'q-learn' ? e : (e.children || []).map(find).find(Boolean));
    let answer; p.ctx.pokenLearnFromQuestion = () => new Promise(r => { answer = r; });
    const done = find(p.el('questionsList')).click();
    assert.equal(p.el('questions-screen').style.display, 'none');
    answer(false); await done; await wait();
    assert.equal(p.el('questions-screen').style.display, 'block');
  },
  'a tree carried across sign-in keeps the language it was written in': async () => {
    const { d, p } = await signedIn(); d.t.learn_topics.push({ id: 'saved', user_id: 'A', title: 'Vie', language: 'French' });
    d.t.learn_nodes.push({ id: 'n', user_id: 'A', topic_id: 'saved', body: 'Les cellules.' });
    await p.ctx.pokenLearnFromQuestion({ topicId: 'saved', question: 'x' }); await wait(250);
    p.el('learnLanguage').value = 'German';   // the list, changed for the next topic
    p.ctx.pokenStashForSignIn();
    assert.equal(JSON.parse(p.ctx.sessionStorage.getItem('poken_learn_stash')).language, 'French');
  },
  'the attached file is still attached after sign-in': async () => {
    const away = page(db()); await wait();
    away.ctx.URL = { createObjectURL: () => 'blob:x', revokeObjectURL() {} };   // the made-up file is not a real Blob
    away.el('learnFile').files = [{ name: 'a.png', size: 1, type: 'image/png' }];
    await away.el('learnFile').fire('change'); await wait();
    await away.learn('Cells');
    away.ctx.pokenStashForSignIn();
    const d = db(), back = page(d, { stash: away.ctx.sessionStorage.getItem('poken_learn_stash') });
    d.auth('A'); await wait();
    assert.match(away.el('learnUploadText').textContent, /a\.png/);
    for (const at of [['learnUploadText', 'textContent'], ['learnUploadLabel', 'title']]) assert.equal(back.el(at[0])[at[1]], away.el(at[0])[at[1]]);
    await back.learn('Mitosis');
    assert.equal(back.bodies.at(-1).material, 'SLIDES');
    // No room for the file's text: the tree still goes, without it.
    const set = away.ctx.sessionStorage.setItem;
    away.ctx.sessionStorage.setItem = (k, v) => { if (v.includes('SLIDES')) throw new Error('quota'); set(k, v); };
    away.ctx.sessionStorage.removeItem('poken_learn_stash');
    away.ctx.pokenStashForSignIn();
    assert.equal(JSON.parse(away.ctx.sessionStorage.getItem('poken_learn_stash')).rows.length, 1);
  },
  'a concept from a lesson is explained in the lesson language, not that of a tree left open': async () => {
    const { p } = await signedIn(); await p.learn('Volcanoes'); await wait();
    p.el('sessionLanguage').value = 'French';
    p.ctx.disconnect = () => {};
    p.el('learnForm').requestSubmit = () => p.el('learnForm').fire('submit');
    p.ctx.pokenLearnRevisit('Les marees', null); await wait();
    assert.equal(p.bodies.at(-1).language, 'French');
  },
  'work that will not save is not dropped without asking': async () => {
    for (const leave of [p => p.learn('Other'), p => p.el('learnTopicsBtn').click(), p => p.ctx.pokenLearnFromQuestion({ topicId: 'saved', question: 'why?' })]) {
      const { d, p } = await signedIn(); d.t.learn_topics.push({ id: 'saved', user_id: 'A', title: 'Old', language: 'English' });
      d.net.fail = (t, o) => o === 'insert';
      let asked = 0, answer = false; p.ctx.pokenConfirm = async () => (asked++, answer);
      await p.learn('Vaccines'); await leave(p); await wait();
      assert.deepEqual([asked, p.ctx.pokenLearnIndex('Vaccines').length], [1, 1]);
      answer = true; await leave(p); await wait();
      assert.equal(p.ctx.pokenLearnIndex('Vaccines').length, 0);
    }
  },
  'once the save works again, moving on asks nothing': async () => {
    const { d, p } = await signedIn(); once(d, 'learn_topics', 'insert');
    let asked = 0; p.ctx.pokenConfirm = async () => (asked++, false);
    await p.learn('Vaccines'); await p.learn('Other'); await wait();
    assert.deepEqual([asked, d.t.learn_topics.map(t => t.title)], [0, ['Vaccines', 'Other']]);
  },
  'a save that hangs does not swallow the click, and nothing happens once the learner has gone': async () => {
    const { d, p } = await signedIn(); d.net.delay = (t, o) => (o === 'insert' ? 60_000 : 0);
    let asked = 0; p.ctx.pokenConfirm = async () => (asked++, false);
    await p.learn('Vaccines'); await p.learn('Other'); await p.learn('Third'); await wait(3300);
    assert.equal(asked, 1);
    await p.learn('Other'); p.el('learn-screen').style.display = 'none'; await wait(3300);
    assert.deepEqual([asked, p.ctx.pokenLearnIndex('Vaccines').length], [1, 1]);
  },
  'staying, asked from an open question, is asked once': async () => {
    const { d, p } = await signedIn();
    d.t.learn_topics.push({ id: 'saved', user_id: 'A', title: 'Old', language: 'English' });
    d.t.learn_nodes.push({ id: 'n', user_id: 'A', topic_id: 'saved', body: 'Chlorophyll leaves absorb light.' });
    d.net.fail = (t, o) => o === 'insert';
    let asked = 0; p.ctx.pokenConfirm = async () => (asked++, false);
    await p.learn('Vaccines'); await p.ctx.pokenLearnFromQuestion({ topicId: 'saved', question: 'Why do chlorophyll leaves absorb light?' }); await wait();
    assert.equal(asked, 1);
  },
  'a question is explained in its own language': async () => {
    const { p } = await signedIn(); const form = p.el('learnForm'); form.requestSubmit = () => form.fire('submit');
    p.el('learnLanguage').value = 'English';
    await p.ctx.pokenLearnFromQuestion({ topicTitle: 'الخلية', question: 'ما هي الخلية؟', language: 'Arabic' }); await wait();
    assert.equal(p.el('learnLanguage').value, 'Arabic');
    const q = await signedIn(); q.d.net.fail = (t, o) => o === 'insert';
    await q.p.learn('Vaccines'); await q.p.ctx.pokenLearnFromQuestion({ topicTitle: 'الخلية', question: 'ما هي؟', language: 'Arabic' }); await wait();
    assert.equal(q.p.el('learnLanguage').value, 'English'); // the unsaved English topic is still open
  },
  '"leave without saving" answered after the account changed starts nothing': async () => {
    const { d, p } = await signedIn(); d.net.fail = (t, o) => o === 'insert';
    await p.learn('Vaccines');
    p.ctx.pokenConfirm = async () => { d.auth(null); await wait(); d.net.fail = () => false; d.auth('B'); await wait(); return true; };
    await p.learn('Typed by A'); await wait(400);
    assert.deepEqual(d.t.learn_topics.map(t => t.title), []);
  },
  'a topic typed just before the account changed is not started for the next person': async () => {
    const { d, p } = await signedIn(); d.net.fail = (t, o) => o === 'insert';
    await p.learn('Vaccines');
    p.ctx.pokenConfirm = async () => true;
    const typed = p.learn('Typed by A'); d.auth(null); d.net.fail = () => false; d.auth('B');   // while the save is still tried
    await typed; await wait(400);
    assert.ok(!d.t.learn_topics.some(t => t.title === 'Typed by A'));
  },
  '"Delete all" deletes what is listed, says so, and nothing else': async () => {
    for (const [count, question] of [[3, 'Delete all 3 topics?'], [70, 'Delete the 50 topics listed?']]) {
      const { d, p } = await signedIn();
      for (let i = 0; i < count; i++) d.t.learn_topics.push({ id: 'a' + i, user_id: 'A', title: 'T' + i });
      await p.el('learnTopicsBtn').click(); await wait(50);
      const all = e => [e, ...(e.children || []).flatMap(all)], clear = all(p.el('learnTopics')).find(e => e.className === 'learn-topics-clear');
      p.ctx.pokenConfirm = async o => {   // meanwhile a topic is started in another tab, and another account has its own
        assert.equal(o.title, question);
        d.t.learn_topics.push({ id: 'new', user_id: 'A', title: 'New' }, { id: 'b', user_id: 'B', title: 'Mine' });
        return true;
      };
      await clear.fire('click'); await wait(400);
      assert.deepEqual(d.t.learn_topics.map(t => t.id), [...Array.from({ length: Math.max(count - 50, 0) }, (_, i) => 'a' + (i + 50)), 'new', 'b']);
    }
  },
  'deleting one topic leaves a list that counts right': async () => {
    const { d, p } = await signedIn(); p.ctx.pokenConfirm = async () => true;
    for (let i = 0; i < 51; i++) d.t.learn_topics.push({ id: 'a' + i, user_id: 'A', title: 'T' + i });
    await p.el('learnTopicsBtn').click(); await wait(50);
    const all = e => [e, ...(e.children || []).flatMap(all)], rows = () => all(p.el('learnTopics')).filter(e => e.className === 'learn-topic-delete');
    assert.equal(rows().length, 50);
    await rows()[0].fire('click'); await wait(50);
    assert.deepEqual([rows().length, rows().at(-1).title], [50, 'Delete "T50"']);
    d.t.learn_topics.length = 1; await rows()[0].fire('click'); await wait(50);
    assert.equal(p.el('learnTopics').children.length, 0); // no heading over nothing
  },
  'what was still loading for one person is not shown to the next, nor saved as theirs': async () => {
    const all = e => [e, ...(e.children || []).flatMap(all)], text = e => all(e).map(c => c.textContent).join(' ');
    for (const next of ['B', null]) {
      const { d, p } = await signedIn(); p.load('open-questions.js'); d.auth('A'); await wait();
      d.t.learn_topics.push({ id: 'a', user_id: 'A', title: 'Diary', language: 'English' });
      d.t.learn_nodes.push({ id: 'n', user_id: 'A', topic_id: 'a', parent_id: null, title: 'Diary', body: 'PRIVATE words.', after_block: null });
      d.t.open_questions.push({ id: 'q', user_id: 'A', topic_title: 'Diary', question: 'PRIVATE question?', reason: 'unsure', language: 'English' });
      // a saved topic
      await p.el('learnTopicsBtn').click(); await wait(20);
      d.net.delay = (t, o) => (o === 'select' ? 80 : 0);
      const row = all(p.el('learnTopics')).find(e => e.className === 'learn-topic-open'); assert.ok(row);
      const opening = row.fire('click'); await wait(20); d.auth(next); await opening; await wait(20);
      assert.doesNotMatch(text(p.el('learnTree')), /PRIVATE/);
      // the lists already on screen
      d.auth('A'); await wait(200); p.el('learnTopicsBtn').click(); p.el('openQuestionsLink').fire('click'); await wait(200);
      assert.match(text(p.el('learnTopics')) + text(p.el('questionsList')), /Diary.*PRIVATE/);
      d.auth(next); assert.doesNotMatch(text(p.el('learnTopics')) + text(p.el('questionsList')), /Diary|PRIVATE/); await wait(200);
      // the open questions
      d.auth('A'); await wait(200); p.el('openQuestionsLink').fire('click'); await wait(20); d.auth(next); await wait(200);
      assert.doesNotMatch(text(p.el('questionsList')), /PRIVATE/);
      // a list still on its way while another screen is open
      d.auth('A'); await wait(200); p.el('learnTopicsBtn').click(); await wait(20);
      p.el('learn-screen').style.display = 'none'; d.auth(next); await wait(200);
      assert.doesNotMatch(text(p.el('learnTopics')), /Diary/);
      p.el('learn-screen').style.display = 'block';
      d.auth('A'); await wait(200); p.el('openQuestionsLink').fire('click'); await wait(20);
      p.el('questions-screen').style.display = 'none'; d.auth(next); await wait(200);
      assert.doesNotMatch(text(p.el('questionsList')), /PRIVATE/);
      // "Learn about it"
      d.auth('A'); await wait(200);
      const learning = p.ctx.pokenLearnFromQuestion({ topicTitle: 'As question', question: 'What did they write there?', language: 'English' });
      await wait(20); d.auth(next); await learning; await wait(100);
      assert.ok(!d.t.learn_topics.some(t => t.title === 'As question'), 'not saved for ' + next);
      assert.ok(!p.el('learnTopic').value, 'not offered to ' + next);
    }
  },
  'a paste too long for its box says so': async () => {
    const { p } = await signedIn(), said = [];
    const el = p.el('learnTopic'); el.value = 'ab'; el.selectionStart = el.selectionEnd = 2; el.maxLength = 200;
    el.setCustomValidity = m => said.push(m); el.reportValidity = () => said.push('shown');
    const paste = n => el.fire('paste', { clipboardData: { getData: () => 'x'.repeat(n) } });
    paste(198); await wait(20); assert.equal(said.length, 0);
    paste(199); await wait(20); assert.deepEqual(said, ['Only the first 200 characters fit. Check the end.', 'shown']);
    said.length = 0; el.fire('paste', { clipboardData: { getData: () => ' '.repeat(40) + 'x'.repeat(190) } }); await wait(20);
    assert.equal(said.length, 2, 'spaces in front take room');
    said.length = 0; el.fire('drop', { dataTransfer: { getData: () => 'x'.repeat(300) } }); await wait(20);
    assert.equal(said.length, 2, 'dragged in');
    const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
    assert.ok(html.match(/<form [^>]*>/g).every(f => f.includes('novalidate')), 'the button still works');
  },
  'the open questions say there are none only once that is known': async () => {
    const { d, p } = await signedIn(); p.load('open-questions.js'); d.auth('A'); await wait();
    d.net.delay = () => 60; p.el('openQuestionsLink').fire('click'); await wait(20);
    assert.equal(p.el('questionsList').children.length, 0);
    await wait(100); assert.match(p.el('questionsList').children[0].textContent, /Nothing open/);
  },
  'a topic deleted in another tab is saved again when it is added to, and never into another account': async () => {
    for (const now of ['A', 'B']) {
      const { d, p } = await signedIn(); await p.learn('Volcanoes'); await wait(60);
      d.t.learn_topics.length = d.t.learn_nodes.length = 0; d.setUid(now);   // B: signed in from the other tab, this one not told yet
      p.el('learnFollowupInput').value = 'more'; await p.el('learnFollowup').fire('submit'); await wait(60);
      assert.deepEqual(d.t.learn_topics.map(t => t.user_id), now === 'A' ? ['A'] : [], now);
      assert.equal(d.t.learn_nodes.length, now === 'A' ? 2 : 0);
    }
  },
  'a topic that could not be deleted says so, after "Delete all" and in a list drawn again meanwhile too': async () => {
    const all = e => [e, ...(e.children || []).flatMap(all)], text = e => all(e).map(c => c.textContent).join(' ');
    for (const [button, again] of [['learn-topics-clear', false], ['learn-topic-delete', true]]) {
      const { d, p } = await signedIn(); p.ctx.pokenConfirm = async () => true;
      d.t.learn_topics.push({ id: 'a', user_id: 'A', title: 'Diary', language: 'English' });
      await p.el('learnTopicsBtn').click(); await wait(20);
      d.net.fail = (t, o) => o === 'delete'; d.net.delay = (t, o) => o === 'delete' ? 60 : 0;
      const pressed = all(p.el('learnTopics')).find(e => e.className === button).fire('click'); await wait(10);
      if (again) await p.el('learnTopicsBtn').click();
      await pressed; await wait(150);
      assert.match(text(p.el('learnTopics')), /Diary.*Couldn't delete this/, button);
      if (again) continue;
      await p.el('learnTopicsBtn').click(); await wait(20); if (!p.el('learnTopics').children.length) { await p.el('learnTopicsBtn').click(); await wait(20); }
      d.net.fail = () => true;   // the list cannot be read again either
      await all(p.el('learnTopics')).find(e => e.className === button).fire('click'); await wait(150);
      assert.match(text(p.el('learnTopics')), /Not everything was deleted.*Couldn't load/);
    }
  },
  'a list that fails to load says so, and what could not be deleted or closed stays': async () => {
    const all = e => [e, ...(e.children || []).flatMap(all)], text = e => all(e).map(c => c.textContent).join(' ');
    const { d, p } = await signedIn(); p.load('open-questions.js'); d.auth('A'); await wait(); p.ctx.pokenConfirm = async () => true;
    d.t.learn_topics.push({ id: 'a', user_id: 'A', title: 'Diary', language: 'English' });
    d.t.open_questions.push({ id: 'q', user_id: 'A', topic_title: 'Diary', question: 'Still open?', reason: 'unsure', language: 'English' });
    await p.el('learnTopicsBtn').click(); await wait(20);
    p.el('openQuestionsLink').fire('click'); await wait(20);
    d.net.fail = (t, o) => o === 'delete' || o === 'update';
    await all(p.el('learnTopics')).find(e => e.className === 'learn-topic-delete').fire('click'); await wait(20);
    assert.match(text(p.el('learnTopics')), /Diary.*Couldn't delete this/);
    await all(p.el('questionsList')).find(e => /Close this question/.test(e.title)).fire('click'); await wait(20);
    assert.match(text(p.el('questionsList')), /Still open\?/);
    for (const broken of [{ fail: () => true }, { fail: () => false, unreadable: true }]) {
      Object.assign(d.net, broken); d.auth('A'); await wait(20);   // the store reads the session again
      p.el('learnTopics').replaceChildren(); p.el('questionsList').replaceChildren();
      await p.el('learnTopicsBtn').click(); p.el('openQuestionsLink').fire('click'); await wait(20);
      assert.match(text(p.el('learnTopics')), /Couldn't load your topics/);
      assert.match(text(p.el('questionsList')), /Couldn't load your questions/);
    }
  },
  'why an upload was refused is shown whole': async () => {
    const { p } = await signedIn(), said = 'Too busy to read that just now. Try again in a minute.';
    p.ctx.fetch = async () => ({ ok: false, status: 503, json: async () => ({ error: said }) });
    p.el('learnFile').files = [{ name: 'a.png', size: 1, type: 'image/png' }];
    await p.el('learnFile').fire('change'); await wait();
    assert.equal(p.el('learnUploadText').textContent, said);
  },
  'questions that could not be saved after every try are said to be missing': async () => {
    const { d, p } = await signedIn(); p.load('open-questions.js'); d.auth('A'); await wait();
    d.net.fail = (t, o) => t === 'open_questions' && o !== 'select';
    // One lost request does not cost a question its topic; a deleted topic does.
    let lost = 1; const ask = (id, topic) => p.ctx.pokenStore.saveOpenQuestions({ id: topic, title: 'Plants' }, [{ id, question: 'Why?', reason: 'skipped' }], [1]);
    d.t.learn_topics.push({ id: 'plants', user_id: 'A', title: 'Plants' }); const fail = d.net.fail; d.net.fail = () => lost-- > 0;
    await ask('linked', 'plants'); await wait(40); await ask('unlinked', 'deleted'); await wait(40); d.net.fail = fail;
    assert.deepEqual(d.t.open_questions.filter(q => /linked/.test(q.id)).map(q => q.topic_id), ['plants', null]);
    d.t.open_questions = d.t.open_questions.filter(q => !/linked/.test(q.id));
    await p.ctx.pokenStore.saveOpenQuestions({ title: 'Plants' }, [{ id: 'q', question: 'Why?', reason: 'skipped' }], [1]); await wait(40);
    p.el('openQuestionsLink').fire('click'); await wait(200);
    const all = e => [e, ...(e.children || []).flatMap(all)];
    assert.match(all(p.el('questionsList')).map(e => e.textContent).join(' '), /couldn't be saved/);
  },
  'an explanation longer than the database takes is still saved': async () => {
    const d = db(), p = page(d, { explain: 'manual' }); d.auth('A'); await wait();
    await p.learn('Everything'); p.gates[0]('word '.repeat(4400)); await wait();
    assert.equal(d.t.learn_nodes.length, 1);
    assert.match(d.t.learn_nodes[0].body, /part of it is missing\.\)$/);
    assert.equal(p.leaveWarns(), false);
  },
  'fifty topics are all of them, and only a fifty-first says the list stops': async () => {
    for (const [n, stops] of [[50, false], [51, true]]) {
      const { d, p } = await signedIn();
      for (let i = 0; i < n; i++) d.t.learn_topics.push({ id: 't' + i, user_id: 'A', title: 'T' + i, language: 'English', updated_at: '2026-01-01' });
      await p.el('learnTopicsBtn').click(); await wait();
      const all = e => [e, ...(e.children || []).flatMap(all)];
      assert.equal(/50 newest/.test(all(p.el('learnTopics')).map(e => e.textContent).join(' ')), stops, `${n} topics`);
    }
  },
  'a suggestion whose explanation fails is still there to try': async () => {
    const { d, p } = await signedIn(), real = p.ctx.fetch;
    let down = false;
    p.ctx.fetch = async (url, o) => (url === '/api/learn/extras' ? { ok: true, json: async () => ({ suggestions: ['Mitosis'] }) }
      : down ? { ok: false, status: 429, json: async () => ({ error: 'Too many requests.' }) } : real(url, o));
    await p.learn('Cells');
    const all = e => [e, ...(e.children || []).flatMap(all)];
    const rows = () => all(p.el('learnTree')).filter(e => e.className === 'learn-suggest');
    const first = rows().at(-1);
    down = true;
    first.children.find(e => e.textContent === 'Mitosis').fire('click'); await wait();
    assert.notEqual(rows().at(-1), first, 'the suggestion is offered again');
    assert.equal(rows().at(-1).children.filter(e => e.textContent === 'Mitosis').length, 1);
    assert.deepEqual([...d.t.learn_nodes.find(n => !n.parent_id).extras.suggestions], ['Mitosis'], 'and saved as unused');
  },
  'what is kept through sign-in stays until it is on screen, and never comes up twice': async () => {
    const d = db(), away = page(d); d.auth(null); await wait(); await away.learn('Cells');
    away.ctx.pokenStashForSignIn();
    const KEY = 'poken_learn_stash', kept = away.ctx.sessionStorage.getItem(KEY), there = p => p.ctx.sessionStorage.getItem(KEY);
    // The sign-in script hangs: nothing puts it on screen, and nothing done meanwhile may lose it.
    const stuck = page(db(), { stash: kept }); await wait();
    stuck.ctx.pokenStashForSignIn(); stuck.fire('pagehide'); stuck.ctx.pokenStayedAtSignIn(); stuck.fire('pageshow', { persisted: true });
    stuck.el('learnBackBtn').fire('click'); stuck.el('learnFirstBtn').fire('click'); await wait();
    assert.equal(there(stuck), kept);
    // Signed in from the first page with nothing in Learn: nothing is said to be kept.
    const none = page(db()); await wait(); none.ctx.pokenStashForSignIn();
    const empty = page(db(), { stash: there(none) });
    await wait(4100);
    assert.match(stuck.el('learnHint').textContent, /is kept/);
    assert.doesNotMatch(empty.el('learnHint').textContent || '', /is kept/);
    // Reloaded with the script working.
    const d2 = db(), back = page(d2, { stash: there(stuck) }); d2.auth(null); await wait();
    assert.equal(back.ctx.pokenLearnIndex('Cells').length, 1);
    assert.equal(there(back), null);
    // They start something else while it hangs: the kept one is over, also when sign-in answers late.
    // Asked first: saying no keeps it and starts nothing.
    const no = page(db(), { stash: kept }); let asked = 0; no.ctx.pokenConfirm = async () => (asked++, false); await no.learn('Atoms');
    assert.deepEqual([asked, there(no), no.bodies.length], [1, kept, 0]);
    const d3 = db(), other = page(d3, { stash: kept }); await other.learn('Atoms');
    assert.equal(there(other), null);
    d3.auth(null); await wait();
    assert.equal(other.ctx.pokenLearnIndex('Atoms').length, 1);
  },
  'pictures over the storage limit are made smaller, then kept as many as fit, and the rest are said': async () => {
    const KEY = 'poken_learn_stash', big = 'A'.repeat(1_900_000);
    const rows = [{ id: 'root', parent_id: null, kind: 'root', label: '', body: 'Cells.' }, ...[1, 2, 3].map(i =>
      ({ id: 'p' + i, parent_id: 'root', kind: 'visual', label: 'Picture: ' + i, after_block: 0, body: '', image_data: { base64: big, mimeType: 'image/png' } }))];
    for (const decoded of [false, true]) {
      const open = async stash => {
        const d = db(), p = page(d, { stash }), made = [], make = p.ctx.document.createElement;
        p.ctx.document.createElement = t => {
          const e = make(t); made.push(e);
          if (t === 'canvas') Object.assign(e, { getContext: () => ({ fillRect() {}, drawImage() {} }), toDataURL: () => 'data:image/webp;base64,c21hbGw=' });
          return e;
        };
        d.auth(null); await wait();
        return { p, made };
      };
      const { p, made } = await open(JSON.stringify({ owner: null, topic: 'Cells', language: 'English', rows }));
      // What the page has decoded, as a browser would by now.
      for (const e of made) if (e.dataset.nodeId && e.dataset.mastery) Object.assign(e.querySelector(':scope > .learn-figure > img'), { complete: decoded, naturalWidth: 100, naturalHeight: 100 });
      let kept = null;
      p.ctx.sessionStorage.setItem = (k, v) => { if (v.length > 5_200_000) throw new Error('QuotaExceededError'); kept = v; };
      p.ctx.pokenStashForSignIn();
      const pictures = JSON.parse(kept).rows.slice(1);
      assert.deepEqual(pictures.map(r => r.image_data?.mimeType ?? 'lost'), decoded ? ['image/webp', 'image/webp', 'image/webp'] : ['image/png', 'image/png', 'lost']);
      const back = await open(kept);
      assert.equal(back.made.filter(e => /too big to keep/.test(e.textContent)).length, decoded ? 0 : 1);
    }
    // One already uploaded is not lost, however full the storage: it comes back from its path.
    const d = db(), p = page(d, { stash: JSON.stringify({ owner: null, topic: 'Cells', language: 'English', rows }) });
    d.auth('A'); await wait(100);   // signing in uploads them: each now has its data and its path
    let kept = null;
    p.ctx.sessionStorage.setItem = (k, v) => { if (v.length > 5_200_000) throw new Error('QuotaExceededError'); kept = v; };
    p.ctx.pokenStashForSignIn();
    assert.deepEqual(JSON.parse(kept).rows.slice(1).map(r => [r.image_data, r.lost_picture, !!r.image_path]), Array(3).fill([null, undefined, true]));
  },
  'what was still being made at sign-in comes back as a note, not as nothing': async () => {
    const d = db(), p = page(d, { explain: 'manual' }); d.auth(null); await wait();
    await p.learn('Cells'); p.ctx.pokenStashForSignIn();   // the answer has not come yet
    const rows = JSON.parse(p.ctx.sessionStorage.getItem('poken_learn_stash')).rows;
    assert.deepEqual(rows.map(r => [r.body, r.unfinished]), [['', true]]);
    const d2 = db(), back = page(d2, { stash: JSON.stringify({ owner: null, topic: 'Cells', language: 'English',
      rows: [...rows, { ...rows[0], id: 'pic', parent_id: rows[0].id, kind: 'visual', after_block: 0 }] }) });
    const made = [], make = back.ctx.document.createElement;
    back.ctx.document.createElement = t => { const e = make(t); made.push(e); return e; };
    d2.auth('A'); await wait(50);
    for (const said of [/explanation was still being written/, /picture was still being drawn/]) assert.ok(made.some(e => said.test(e.textContent)), `${said}`);
    assert.equal(back.el('learnTeachBtn').disabled, true);
    assert.equal(d2.t.learn_nodes.length, 0);   // nothing empty is saved
  },
  'a topic whose first explanation failed is still typed in after sign-in': async () => {
    const d = db(), p = page(d); d.auth(null); await wait();
    p.ctx.fetch = async () => ({ ok: false, status: 429, json: async () => ({ error: 'Too many requests.' }) });
    await p.learn('Cells'); p.ctx.pokenStashForSignIn();
    assert.equal(p.el('learnTeachBtn').disabled, true);   // nothing came, so nothing to teach
    const kept = p.ctx.sessionStorage.getItem('poken_learn_stash'), back = page(d, { stash: kept });
    d.auth('A'); await wait();
    assert.equal(back.el('learnTopic').value, 'Cells');
  },
  'a branch that failed is not carried through sign-in as an empty box': async () => {
    const d = db(), p = page(d); d.auth(null); await wait();
    await p.learn('Cells');
    p.ctx.fetch = async () => ({ ok: false, status: 429, json: async () => ({ error: 'Too many requests.' }) });
    await p.followup('why?');
    p.ctx.pokenStashForSignIn();
    assert.equal(JSON.parse(p.ctx.sessionStorage.getItem('poken_learn_stash')).rows.length, 1);
  },
  'the question about unsaved work does not put the focus on leaving': async () => {
    const { d, p } = await signedIn(); d.net.fail = (t, o) => o === 'insert';
    let opts; p.ctx.pokenConfirm = async (o) => (opts = o, false);
    await p.learn('Vaccines'); await p.learn('Other'); await wait();
    assert.equal(opts.focusCancel, true);
  },

  'a save that failed is tried again by itself and said until it is in, never into a tree or account left behind': async () => {
    const start = async () => {
      const { d, p } = await signedIn(), due = new Map(); let n = 0;
      p.ctx.setTimeout = (f, ms) => f.name === 'retry' ? (due.set(++n, [ms, f]), n) : setTimeout(f, ms);
      p.ctx.clearTimeout = t => due.delete(t) || clearTimeout(t);
      const retries = () => [...due];
      const fire = async () => { const [[id, [, f]]] = retries(); due.delete(id); await f(); await wait(); };
      const pause = () => retries()[0]?.[1][0] / 1000, banner = () => p.el('learnSaveBanner');
      const said = () => banner().hidden ? '' : p.el('learnSaveBanner').querySelector('span').textContent;
      let down = true; d.net.fail = (t, o) => down && t === 'learn_nodes' && o === 'upsert';
      await p.learn('Vaccines'); await wait();
      return { d, p, fire, pause, said, retries, up: () => { down = false; } };
    };
    const a = await start();
    assert.equal(a.said(), 'Not saved yet. Trying again.');
    for (const id of ['learnBannerSignIn', 'learnBannerClose']) assert.equal(a.p.el(id).style.display, 'none', id);   // signed in already
    for (const [from, to] of [[5, 7.5], [15, 22.5], [60, 90], [60, 90]]) {
      assert.equal(a.retries().length, 1);   // one timer, however many saves failed
      assert.ok(a.pause() >= from && a.pause() <= to, `${a.pause()} s`);
      await a.fire();
    }
    assert.match(a.said(), /may not be possible/);
    a.p.fire('online'); assert.ok(a.pause() <= 5);
    a.p.ctx.document.hidden = true; await a.fire(); assert.equal(a.retries().length, 0);
    a.p.ctx.document.hidden = false; a.up(); a.p.ctx.document.fire('visibilitychange'); await a.fire();
    assert.deepEqual([a.d.t.learn_nodes.length, a.said(), a.retries().length], [1, '', 0]);

    // Deleted somewhere else meanwhile: not brought back by a try nobody asked for.
    const gone = await start();
    gone.d.t.learn_topics.length = 0; gone.up(); await gone.fire();
    assert.equal(gone.d.t.learn_topics.length, 0);
    assert.match(gone.said(), /deleted somewhere else/);
    assert.equal(gone.retries().length, 0);

    // Nor by the try that signing out makes, noticed already or not.
    for (const noticed of [true, false]) {
      const g = await start(); g.d.t.learn_topics.length = 0; g.up(); g.p.ctx.pokenConfirm = async () => false;
      if (noticed) await g.fire();
      assert.equal(await g.p.ctx.pokenLearnMaySignOut(), false);
      assert.equal(g.d.t.learn_topics.length, 0);
    }

    // The topic itself cannot be made, or only a picture fails: said and tried again all the same.
    const PNG = { base64: 'AAAA', mimeType: 'image/png' };
    for (const [fails, stash] of [[(t, o) => t === 'learn_topics' && o === 'insert'], [t => t === 'storage',
      JSON.stringify({ owner: null, topic: 'Cells', language: 'English', rows: [{ id: 'root', parent_id: null, kind: 'root', label: '', body: 'Cells.' },
        { id: 'pic', parent_id: 'root', kind: 'visual', label: 'Picture', after_block: 0, body: '', image_data: PNG }] })]]) {
      const d = db(), p = page(d, { stash }); d.net.fail = fails; d.auth('A'); await wait();
      if (!stash) await p.learn('Cells');
      await wait();
      assert.equal(p.el('learnSaveBanner').hidden, false, stash ? 'picture' : 'topic');
      assert.match(p.el('learnSaveBanner').querySelector('span').textContent, /Trying again/);
    }

    // Sign out does not wait for a save that never answers, and no second try starts beside one still running.
    const hung = await start(); let tries = 0, asked2 = 0;
    hung.p.ctx.pokenStore.saveNode = () => (tries++, new Promise(() => {}));
    hung.fire(); await wait();
    hung.p.fire('online'); hung.fire(); await wait();
    assert.equal(tries, 1);
    hung.p.ctx.pokenConfirm = async () => (asked2++, false);
    assert.equal(await Promise.race([hung.p.ctx.pokenLearnMaySignOut(), wait(4000).then(() => 'still waiting')]), false);
    assert.equal(asked2, 1);

    // A picture known only by its path (brought back through sign-in) is still owed when its row fails.
    const d4 = db(); let refuse = true; d4.net.fail = (t, o) => refuse && t === 'learn_nodes' && o === 'upsert';
    const pic = page(d4, { stash: JSON.stringify({ owner: null, topic: 'Cells', language: 'English', rows: [
      { id: 'pic', parent_id: null, kind: 'visual', label: 'Picture', body: '', image_path: 'A/pic.png' }] }) });
    d4.auth('A'); await wait(50);
    assert.equal(pic.leaveWarns(), true);
    assert.equal(pic.el('learnSaveBanner').hidden, false);

    // A save of the tree they left fails late: nothing is said about the one now open.
    const late = await signedIn(), answers = [];
    late.p.ctx.pokenStore.saveNode = () => new Promise(r => answers.push(r));
    await late.p.learn('Vaccines'); await wait(); const old = answers.length;
    await late.p.learn('Atoms'); await wait(3200);   // asked about the unsaved one after 3 s, and told to leave it
    answers[0](false); await wait();
    assert.ok(old && answers.length > old);
    assert.equal(late.p.el('learnSaveBanner').hidden, true);

    for (const leave of [s => s.p.learn('Atoms'), s => s.d.auth('B'), s => s.d.auth(null)]) {
      const s = await start();
      s.up(); await leave(s); await wait();
      assert.equal(s.retries().length, 0);
      assert.doesNotMatch(s.said(), /Trying again/);
    }

    const out = await start(); let asked = 0; out.p.ctx.pokenConfirm = async () => (asked++, false);
    assert.equal(await out.p.ctx.pokenLearnMaySignOut(), false);
    out.up(); assert.equal(await out.p.ctx.pokenLearnMaySignOut(), true);
    assert.equal(asked, 1);
  },
  'a mastery mark that failed to save goes with the next save': async () => {
    const d = db(), p = page(d); d.auth('A'); await wait();
    await p.learn('Photosynthesis'); await wait();
    const [{ id }] = p.ctx.pokenLearnIndex('Photosynthesis');
    p.el('learnTree').querySelectorAll = () => [{ dataset: { nodeId: id } }]; p.ctx.pokenLearnNotes('Photosynthesis');   // the lesson was given it
    let down = true; d.net.fail = (table, op) => down && table === 'learn_nodes' && op === 'upsert';
    p.ctx.pokenLearnReflection({ gapNodes: [{ nodeId: id }] }, 'Photosynthesis'); await wait(); down = false;
    await p.followup('why green'); await wait();
    assert.equal(d.t.learn_nodes.find(n => n.id === id).mastery, 'shaky');
  },
};

for (const [name, check] of Object.entries(checks)) { await check(); console.log('ok -', name); }
