// Runs public/app.js and learn.js in a stub page against the real server and a fake Gemini. Offline.
// Covers what a lesson must not lose: speech, files, the reflection, and control of the camera and mic.
// Run: node --import tsx scripts/test-page.mjs
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import vm from 'node:vm';
import { WebSocket, WebSocketServer } from 'ws';

const say = console.log.bind(console);
const wait = (ms) => new Promise(r => setTimeout(r, ms));
async function until(what, ok, ms = 8000) { for (const end = Date.now() + ms; !ok(); await wait(10)) if (Date.now() > end) throw new Error('timeout: ' + what); }
setTimeout(() => { say('TIMEOUT'); process.exit(2); }, 120000).unref();   // the whole file takes about a minute on Node 20

const live = [], prompts = [];
const cfg = { openDelay: 150 };
async function startServer() {
  const gemini = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => { body += d; }).on('end', () => {
      prompts.push(body);
      if (cfg.holdReflection && body.includes('topicsCovered')) return cfg.holdReflection.push(res);   // still being written
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: body.includes('topicsCovered') ? '{"summary":"ok"}' : 'fine' }] } }] }));
    });
  });
  new WebSocketServer({ server: gemini, verifyClient: (_i, cb) => setTimeout(() => cb(!cfg.refuse?.()), cfg.openDelay) })
    .on('connection', socket => {
      const e = { socket, got: [] }; live.push(e);
      e.say = (serverContent) => socket.send(JSON.stringify({ serverContent }));
      socket.on('message', d => { const m = JSON.parse(d.toString()); e.got.push(m); if (m.setup) socket.send('{"setupComplete":{}}'); });
    });
  await new Promise(r => gemini.listen(0, '127.0.0.1', r));
  process.env.GOOGLE_GEMINI_BASE_URL = `http://127.0.0.1:${gemini.address().port}`;
  process.env.GEMINI_API_KEY = 'dummy';
  process.env.SESSION_TIMEOUT_S = '53'; // the server asks for a handover 8 s after a page connects
  delete process.env.GOOGLE_API_KEY; delete process.env.NODE_ENV; delete process.env.LOGS_KEY;
  console.log = console.warn = console.error = () => {};
  const server = (await import('../api/server.ts')).default;
  // The server keeps itself alive through any error; here that would hide one thrown by a page script.
  for (const ev of ['uncaughtException', 'unhandledRejection']) { assert.ok(process.listenerCount(ev), `the server does not catch ${ev}`); process.removeAllListeners(ev); process.on(ev, e => { failed++; say(`  FAIL thrown outside a check\n       ${e?.stack ?? e}`); }); }
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  assert.equal(server.requestTimeout, 120_000); // a stalled upload holds its share of the budget until then
  // No LOGS_KEY set: an empty key header must not open the logs.
  assert.equal((await fetch(`http://127.0.0.1:${server.address().port}/api/logs`, { headers: { 'x-poken-logs-key': '' } })).status, 401);
  return server.address().port;
}

// ── Stub DOM ──
function fakeEl(tag = 'div', id = '') {
  const listeners = {}, classes = new Set(), kids = {};
  const el = {
    tagName: tag.toUpperCase(), id, listeners, children: [], dataset: {}, value: '', checked: false, disabled: false, hidden: false,
    textContent: '', innerHTML: '', className: '', files: [],
    style: { setProperty() {}, removeProperty() {} },
    classList: { add: (...c) => c.forEach(x => classes.add(x)), remove: (...c) => c.forEach(x => classes.delete(x)), contains: c => classes.has(c), toggle: (c, on = !classes.has(c)) => { on ? classes.add(c) : classes.delete(c); return on; } },
    addEventListener: (t, f) => (listeners[t] ||= []).push(f), removeEventListener() {},
    fire: (t, e = {}) => Promise.all((listeners[t] || []).map(f => f({ preventDefault() {}, stopPropagation() {}, target: el, ...e }))),
    click: () => (el.disabled ? Promise.resolve() : el.fire('click')),
    appendChild: c => (el.children.push(c), c), append: (...c) => el.children.push(...c), prepend() {}, replaceChildren: (...c) => { el.children = c; }, remove() {}, insertAdjacentElement() {},
    querySelector: s => (kids[s] ||= fakeEl('div', s)), querySelectorAll: () => [],
    setAttribute() {}, getAttribute: () => '', focus() {}, scrollIntoView() {}, play: async () => {}, contains: () => false, closest: () => null,
    getBoundingClientRect: () => ({ width: 100, height: 100, left: 0, top: 0 }),
    getContext: () => new Proxy({}, { get: () => () => {}, set: () => true }), toDataURL: () => 'data:image/jpeg;base64,AAAA',
    get lastElementChild() { return (kids.__last ||= fakeEl()); }, get childElementCount() { return el.children.length; }, isConnected: true,
  };
  return el;
}
function browser(extra = {}) {
  const els = {};
  const doc = fakeEl('document');
  doc.getElementById = id => (els[id] ||= fakeEl('div', id));
  doc.createElement = t => fakeEl(t);
  doc.createTextNode = t => ({ textContent: t });
  doc.querySelector = s => (els[s] ||= fakeEl('div', s));
  doc.body = fakeEl('body'); doc.documentElement = fakeEl('html');
  doc.getElementById('ambientCanvas').parentElement = fakeEl('div'); // the page's canvas always sits in one
  const store = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }; };
  const ctx = {
    document: doc, els, console: { log() {}, info() {}, warn() {}, error: (...a) => say('  [page error]', ...a) },
    location: { protocol: 'http:', host: 'x', search: '', href: 'http://localhost/', pathname: '/', hash: '' },
    sessionStorage: store(), localStorage: store(), navigator: { mediaDevices: {} },
    setTimeout, clearTimeout, setInterval, clearInterval, URL, URLSearchParams, TextDecoder, TextEncoder, crypto, AbortSignal, AbortController, DOMException, atob, btoa, Blob,
    requestAnimationFrame: () => 1, cancelAnimationFrame() {}, fetch: async () => ({ ok: true, json: async () => ({}) }),
    addEventListener() {}, removeEventListener() {}, scrollTo() {}, scrollY: 0, getComputedStyle: () => ({ display: 'none' }), innerWidth: 1200, innerHeight: 800,
    MediaStream: class { constructor() {} }, AudioContext: class { addEventListener() {} state = 'running'; currentTime = 0; destination = {}; resume = async () => {}; suspend = async () => {}; close = async () => {}; createGain = () => ({ gain: { value: 0, setTargetAtTime() {} }, connect() {} }); createScriptProcessor = () => ({ connect() {}, disconnect() {} }); createMediaStreamSource = () => ({ connect() {} }); createAnalyser = () => ({ connect() {}, getByteFrequencyData() {}, frequencyBinCount: 8 }); },
    WebSocket: class { static OPEN = 1; },
    ...extra,
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  const load = f => vm.runInContext(fs.readFileSync(new URL('../public/' + f, import.meta.url), 'utf8'), ctx, { filename: f });
  return { ctx, els, load, run: code => vm.runInContext(code, ctx), el: id => doc.getElementById(id) };
}
/** app.js in the stub page, talking to the real server over a real WebSocket. */
function page(port) {
  const sockets = [], net = { state: 'up' }, on = {};   // 'down' refuses a connection, 'hang' never answers one
  class PageSocket extends WebSocket {
    constructor(url) { super(url.replace('ws://x', `ws://127.0.0.1:${{ up: port, down: 1, hang: silent.address().port }[net.state]}`), { headers: { origin: 'http://localhost:8000' } }); this.sent = []; this.got = []; sockets.push(this); this.on('message', d => this.got.push(JSON.parse(d.toString()))); }
    send(d) { this.sent.push(typeof d === 'string' ? JSON.parse(d) : 'binary'); super.send(d); }
  }
  const b = browser({ WebSocket: PageSocket, addEventListener: (t, f) => (on[t] ||= []).push(f) });
  b.load('app.js');
  b.el('customTopic').value = 'Vaccines';
  b.el('sessionLanguage').value = 'English';
  return { ...b, sockets, net, fire: t => on[t]?.forEach(f => f()) };
}

// ── Checks ───────────────────────────────────────────────────────────────────
const port = await startServer();
const silent = (await import('node:net')).createServer(() => {});
await new Promise(r => silent.listen(0, '127.0.0.1', r));
/** A lesson whose reconnect waits are 10 ms (`wait` for the first), with no spread. */
async function droppable({ first = 10, open = 15_000, ready = 45_000, stable = 60_000 } = {}) {
  let unstable = 0;   // stable timers whose time has not passed yet, cleared or not
  const p = await lesson(p => {
    p.run('Math.random = () => 0.5');
    const real = p.ctx.setTimeout;
    p.ctx.setTimeout = (f, ms) => {
      const t = real(f, ms === 1000 ? first : [2000, 4000, 8000, 10_000].includes(ms) ? 10 : ms === 15_000 ? open : ms === 45_000 ? ready : ms === 60_000 ? stable : ms);
      if (ms === 60_000 && stable !== ms) { unstable++; real(() => unstable--, stable); }
      return t;
    };
  });
  p.stablePassed = () => !unstable;
  p.type('hi'); await until('token', () => p.run('!!resumeToken'));
  return p;
}
/** A page with a lesson running. `before` runs ahead of connect(). */
async function lesson(before = () => {}) {
  cfg.openDelay = 100;
  const p = page(port), n = live.length;
  await before(p);
  await p.run('connect()');
  await until('lesson', () => p.run('sessionReady'));
  await wait(50);
  return Object.assign(p, { gem: live[n], type: text => p.run(`wsSend(JSON.stringify({ type: 'text_input', text: ${JSON.stringify(text)} }))`) });
}
const spinner = p => p.el('reflection-loading-screen').classList.contains('visible');
const got = (p, type) => p.sockets.flatMap(s => s.got).filter(m => m.type === type);
const reflectionPrompt = word => prompts.find(b => b.includes('topicsCovered') && b.includes(word));
const track = () => ({ stopped: false, stop() { this.stopped = true; }, addEventListener() {} });
const streamOf = (video, audio) => ({ getTracks: () => [...video, ...audio], getVideoTracks: () => video, getAudioTracks: () => audio });

const checks = {
  'what is said while reconnecting reaches the student, in order': async () => {
    const p = await lesson();
    p.type('first'); await until('token', () => p.run('!!resumeToken'));
    cfg.openDelay = 600;
    p.run('beginClientHandover(null, "test")');
    p.type('while connecting');
    await until('new socket', () => p.sockets[1]?.readyState === 1); await wait(50);
    p.type('before it is ready');
    await until('both', () => /while connecting.*before it is ready/s.test(JSON.stringify(live.at(-1).got)));
    p.run('disconnect(true)');
  },
  'a reconnect keeps the Learn notes, the open question and long turns': async () => {
    const p = await lesson(p => p.run(`window.pokenLearnIndex = () => [{ id: 'node-1', label: 'Memory cells' }]; window.pokenSeedQuestion = { id: 'q', question: 'What for?' };`));
    p.type('resumekeeps ' + 'words '.repeat(150) + 'LASTWORDS'); p.type('done');
    await until('token', () => got(p, 'session_state').length >= 2);
    p.run('beginClientHandover(null, "test")');
    await until('ready again', () => p.sockets[1]?.got.some(m => m.type === 'session_ready')); await wait(50);
    p.run('endLesson()');
    await until('reflection', () => got(p, 'reflection').length);
    for (const w of ['node-1', 'seededAnswered', 'LASTWORDS']) assert.ok(reflectionPrompt('resumekeeps').includes(w), w);
  },
  'text dropped on the message box is left to the browser': async () => {
    const b = browser(); b.load('app.js'); let stopped = 0;
    const drop = (types, box) => b.el('session-screen').fire('drop', { preventDefault: () => stopped++, stopPropagation: () => {}, target: { closest: () => box }, dataTransfer: { types, files: [] } });
    await drop(['text/plain'], true); assert.equal(stopped, 0);
    await drop(['text/uri-list'], null); await drop(['Files'], true); assert.equal(stopped, 2, 'a link or a file must not replace the lesson');
  },
  'the Start button is not rewritten under a click on a translated page': async () => {
    const b = browser(); b.load('app.js'); b.el('customTopic').value = 'Cells';
    b.run('updateStartButton()'); b.el('startBtn').textContent = '«Start teaching»';   // the translator's
    b.run('updateStartButton()');
    assert.equal(b.el('startBtn').textContent, '«Start teaching»');
  },
  'Mute still changes the status line on a translated page': async () => {
    const b = browser(); b.load('app.js'); b.run("setStatus('Your turn \u2014 speak and pause when done.', 'connected')");
    b.el('statusText').textContent = '«translated»';
    await b.el('muteBtn').fire('click');
    assert.match(b.el('statusText').textContent, /^Mic off/);
  },
  'Learn finds the paragraph a gap is about on a translated page': async () => {
    const b = browser(), c = b.ctx, made = [], rows = [];
    c.pokenStore = { onAuthChange: cb => { c.auth = cb; }, listTopics: async () => [], createTopic: async () => 't1', saveNode: async r => (rows.push(r), true) };
    const make = c.document.createElement; c.document.createElement = t => { const e = make(t); made.push(e); e.querySelectorAll = () => made.filter(m => m.className === 'learn-block'); return e; };
    c.fetch = async url => {
      if (!url.includes('explain')) return { ok: false, json: async () => ({}) };
      const q = [{ value: new TextEncoder().encode('data: {"text":"Chlorophyll absorbs red and blue light."}\n\ndata: {"done":true}\n\n') }, { done: true }];
      return { ok: true, body: { getReader: () => ({ read: async () => q.shift() }) } };
    };
    b.el('learn-screen').style.display = 'block'; b.load('learn.js'); c.auth({ id: 'u' });
    b.el('learnTopic').value = 'Leaves'; b.el('learnForm').fire('submit'); await wait(40);
    const block = made.find(m => m.className === 'learn-block'); block.textContent = '«translated»';
    c.disconnect = () => {};
    b.run(`pokenLearnRevisit('Chlorophyll', '${rows[0].id}', 'Why chlorophyll absorbs red and blue light')`);
    assert.ok(block.classList.contains('learn-hl'));
  },
  'after a reload and Resume, open questions still belong to the Learn topic': async () => {
    const p = await lesson(); let saved;
    p.run("window.pokenLearnTopicId = () => 't9'");
    p.type('hi'); await until('token', () => p.run('!!resumeToken'));
    p.run('outageSince = 1; beginClientHandover(null, "test")');
    await until('new socket', () => p.sockets[1]?.readyState === 1); p.sockets[1].terminate();
    await until('giving up', () => p.run('ws === null'));
    p.run('clearTimeout(setupTimer); window.pokenLearnTopicId = () => null');   // the reload took the tree
    p.ctx.pokenSaveOpenQuestions = t => { saved = t; };
    await p.el('resumeSessionBtn').click();
    p.run('showReflection({ gaps: [] })');
    assert.equal(saved?.id, 't9');
    p.run('disconnect(true)');
  },
  'a small board keeps its toolbar over the status pill, and full screen caps the side panels': async () => {
    const css = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
    const z = rule => Number(css.match(new RegExp(`\\.${rule} \\{[^}]*?z-index: (\\d+)`))[1]);
    assert.ok(z('wb-toolbar') > z('orb-pill'));
    assert.match(css, /wb-overlay-active \.coaching-panel \{[^}]*max-width: 40vw/);
  },
  'open questions still waiting to be saved are not called nothing': async () => {
    const b = browser(), c = b.ctx; let auth, down = true;
    const query = { select: () => query, order: () => query, limit: () => query, is: () => query, upsert: async () => (down ? { error: new Error('network') } : {}), then: ok => ok(down ? { error: new Error('network') } : { data: [] }) };
    c.crypto = { randomUUID: () => 'q1' };
    c.pokenAuth = { client: async () => ({ auth: { getSession: async () => ({ data: { session: { user: { id: 'u' } } } }) }, from: () => query }), onAuthReset() {}, onAuthChange: cb => { auth = cb; } };
    c.setTimeout = (f, ms) => setTimeout(f, ms === 5_000 ? 80 : ms);
    b.load('learn-store.js'); b.load('open-questions.js'); auth({ id: 'u' });
    await c.pokenSaveOpenQuestions({ title: 'Cells' }, { openQuestions: [{ question: 'Why?', reason: 'wrong' }] });
    const said = async () => { await b.el('openQuestionsLink').fire('click'); await wait(10); return b.el('questionsList').children.map(e => e.textContent).join(' '); };
    assert.match(await said(), /not saved yet.*Couldn't load/);
    down = false; await wait(120);
    assert.doesNotMatch(await said(), /not saved/);
  },
  'a question that could not be closed comes back with a sentence': async () => {
   for (const offline of [false, true]) {   // the list may not load either
    let reads = 0;
    const b = browser(), c = b.ctx, made = []; let said = '';
    const make = c.document.createElement; c.document.createElement = t => { const e = make(t); made.push(e); return e; };
    b.el('questionsList').prepend = e => { said = e.textContent; };
    c.pokenAuth = { onAuthChange: cb => { c.auth = cb; } };
    c.pokenStore = { listOpenQuestions: async () => (offline && reads++ ? null : [{ id: 'q1', topicTitle: 'Cells', question: 'Why?' }]), closeOpenQuestion: async () => false };
    b.load('open-questions.js'); c.auth({ id: 'u' });
    await b.el('openQuestionsLink').fire('click'); await wait(5);
    await made.find(e => /q-x/.test(e.className)).fire('click'); await wait(10);
    assert.match(said, /close that question/);
   }
  },
  'a question closed without an answer coming back is not said to be open': async () => {
    const b = browser(), c = b.ctx, made = []; let said = '', closed = false;
    const make = c.document.createElement; c.document.createElement = t => { const e = make(t); made.push(e); return e; };
    b.el('questionsList').prepend = e => { said = e.textContent; };
    c.pokenAuth = { onAuthChange: cb => { c.auth = cb; } };
    c.pokenStore = { listOpenQuestions: async () => (closed ? [] : [{ id: 'q1', topicTitle: 'Cells', question: 'Why?' }]), closeOpenQuestion: async () => !(closed = true) };
    b.load('open-questions.js'); c.auth({ id: 'u' });
    await b.el('openQuestionsLink').fire('click'); await wait(5);
    await made.find(e => /q-x/.test(e.className)).fire('click'); await wait(10);
    assert.equal(said, '');
  },
  'Learn: a topic deleted elsewhere is not blamed on the connection': async () => {
    const b = browser(), c = b.ctx, made = [];
    const make = c.document.createElement; c.document.createElement = t => { const e = make(t); made.push(e); return e; };
    c.pokenStore = { onAuthChange: cb => { c.auth = cb; }, listTopics: async () => [{ id: 't1', title: 'Old', language: 'English', updated_at: new Date().toISOString() }], loadTree: async () => null, topicGone: async () => true };
    b.el('learn-screen').style.display = 'block'; b.load('learn.js'); c.auth({ id: 'u' }); await wait(20);
    b.el('learnTopics').children.find(x => x.className === 'learn-topic').children[0].click(); await wait(30);
    assert.ok(made.some(e => /deleted somewhere else/.test(e.textContent)));
  },
  'offline is not blamed on a busy server': async () => {
    const p = page(port); p.ctx.navigator.onLine = false;
    cfg.openDelay = 3000;
    p.run('pokenConnect()'); await until('socket', () => p.sockets[0]);
    p.run('ws.onerror()');
    assert.match(p.run('lastError'), /offline/);
    p.run('disconnect(true)'); cfg.openDelay = 100;
  },
  'Resume pressed too late says why nothing happens': async () => {
    const b = browser(); b.load('app.js'); b.el('setupError').hidden = true;
    await b.el('resumeSessionBtn').fire('click');
    assert.equal(b.el('setupError').hidden, false);
    assert.match(b.el('setupError').textContent, /resumed/);
  },
  'Learn: an explanation cut from the notes for length is not marked as taught': async () => {
    const b = browser(), c = b.ctx, saved = [], made = [];
    const make = c.document.createElement; c.document.createElement = t => { const e = make(t); made.push(e); return e; };
    c.pokenStore = { onAuthChange: cb => { c.auth = cb; }, listTopics: async () => [], createTopic: async t => t.id, saveNode: async n => (saved.push({ ...n }), true) };
    c.fetch = async () => new Response('data: {"text":"Cells are small."}\n\ndata: {"done":true}\n\n');
    b.load('learn.js'); c.auth({ id: 'u' });
    b.el('learnTopic').value = 'Cells'; await b.el('learnForm').fire('submit'); await wait(30);
    b.el('learnFollowupInput').value = 'more'; await b.el('learnFollowup').fire('submit'); await wait(30);
    b.el('learnTree').querySelectorAll = () => made.filter(e => e.dataset.nodeId && e.dataset.mastery);
    saved.length = 0;
    b.run('pokenLearnNotes("Cells", 10); pokenLearnReflection({ gapNodes: [] }, "Cells")'); await wait(30);
    assert.deepEqual(saved.filter(n => n.mastery === 'taught').map(n => n.kind), ['root']);
    // Past the sixtieth it is in the notes, but no gap could be reported in it.
    for (let i = 0; i < 60; i++) { b.el('learnFollowupInput').value = 'and ' + i; await b.el('learnFollowup').fire('submit'); await wait(3); }
    saved.length = 0;
    b.run('pokenLearnNotes("Cells"); pokenLearnReflection({ gapNodes: [] }, "Cells")'); await wait(30);
    assert.equal(new Set(saved.filter(n => n.mastery !== 'read').map(n => n.id)).size, 60);
  },
  'End or Back pressed after a failed reconnect keeps the Resume': async () => {
    const p = await lesson();
    p.type('hi'); await until('token', () => p.run('!!resumeToken'));
    p.run('outageSince = 1; beginClientHandover(null, "test")');
    await until('new socket', () => p.sockets[1]?.readyState === 1); p.sockets[1].terminate();
    await until('giving up', () => p.run('ws === null'));
    await p.el('stopBtn').click(); await p.el('sessionBackBtn').click();
    assert.ok(p.run('!!loadStoredSession()'));
    // The next lesson can be left again, also while it is not connected yet.
    p.run('playbackContext = { state: "suspended", resume: () => new Promise(() => {}), close() {} }; void connect()');
    await p.el('stopBtn').click();
    assert.ok(!p.run('loadStoredSession()'));
    p.run('disconnect(true)');
  },
  'an error the lesson got over is not shown for a later ending': async () => {
    const p = await lesson();
    p.type('hi'); await until('token', () => p.run('!!resumeToken'));
    p.run('lastError = "Live session ended (code 1007)"; beginClientHandover(null, "test")');
    await until('back', () => p.run('!handoverInProgress'));
    assert.equal(p.run('lastError'), null);
    p.run('disconnect(true)');
  },
  '"Are you still there?" is not asked while the reflection is written': async () => {
    let check;
    const p = await lesson(p => { p.ctx.setInterval = (f, ms) => { if (ms === 5000) check = f; return setInterval(f, ms); }; });
    p.run('awaitingReflection = true; lastActivityTimestamp = 0'); check();
    assert.equal(p.el('timeoutModal').classList.contains('visible'), false);
    p.run('disconnect(true)');
  },
  'Learn about it does not write a second copy of a topic that could not be read': async () => {
   for (const list of [null, [{ id: 't1', title: 'Cells', language: 'French', updated_at: new Date().toISOString() }]]) {
    const b = browser(), c = b.ctx; let asked = 0;
    c.pokenStore = { onAuthChange: cb => { c.auth = cb; }, listTopics: async () => list, loadTree: async () => null, searchNodes: async () => [], createTopic: async t => t.id, saveNode: async () => true };
    c.fetch = async () => { asked++; return new Response('data: {"text":"Cells."}\n\ndata: {"done":true}\n\n'); };
    b.load('learn.js'); c.auth({ id: 'u' });
    b.el('learnForm').requestSubmit = () => b.el('learnForm').fire('submit');
    await c.pokenLearnFromQuestion({ topicId: 't1', topicTitle: 'Cells', question: 'Why?', language: 'French' }); await wait(20);
    assert.equal(asked, 0);
    assert.deepEqual([b.el('learnTopic').value, b.el('learnLanguage').value], ['Cells', 'French']);
   }
  },
  'Learn: a picture still being drawn is given up with its tree, or after two minutes': async () => {
   for (const byTime of [false, true]) {
    const b = browser(), c = b.ctx, made = []; let signal;
    const make = c.document.createElement; c.document.createElement = t => { const e = make(t); made.push(e); return e; };
    c.pokenStore = { onAuthChange: cb => { c.auth = cb; }, listTopics: async () => [], createTopic: async t => t.id, saveNode: async () => true };
    c.fetch = async (url, o) => url.includes('visual') ? new Promise((_, no) => { signal = o.signal; o.signal.addEventListener('abort', () => no(o.signal.reason)); })
      : new Response('data: {"text":"Cells are small."}\n\ndata: {"done":true}\n\n');
    if (byTime) c.setTimeout = (f, ms) => setTimeout(f, ms === 120_000 ? 40 : ms);
    b.load('learn.js'); c.auth({ id: 'u' });
    b.el('learnTopic').value = 'Cells'; await b.el('learnForm').fire('submit'); await wait(30);
    const root = made.find(e => e.dataset.nodeId && e.dataset.mastery);
    const block = { nodeType: 1, dataset: { nodeId: root.dataset.nodeId, blockIdx: '0' }, textContent: 'Cells are small.', closest: () => block, contains: () => false };
    root.querySelectorAll = () => [block];
    c.document.getSelection = () => ({ rangeCount: 1, removeAllRanges() {}, getRangeAt: () => ({ startContainer: block, endContainer: block, intersectsNode: () => true, getBoundingClientRect: () => ({ left: 0, top: 0, width: 1 }) }) });
    b.el('learn-screen').style.display = 'block'; await c.document.fire('selectionchange', {});
    b.el('learnVisualBtn').click(); await wait(10);
    if (!byTime) c.auth(null);
    await wait(byTime ? 100 : 10);
    assert.equal(signal.aborted, true, byTime ? 'it was never given up on' : 'it went on without its tree');
   }
  },
  'a microphone question left unanswered is not called "speak"': async () => {
    const p = await lesson(p => { p.ctx.navigator.mediaDevices.getUserMedia = () => new Promise(() => {}); });
    p.run("setStatus(turnStatus(), 'connected')");
    assert.match(p.el('statusText').textContent, /allow the microphone/);
    p.run('disconnect(true)');
  },
  'a wait that never ends can be left, and the lesson resumed': async () => {
    const p = await lesson();
    p.type('hi'); await until('token', () => p.run('!!resumeToken'));
    p.run('ws.onmessage = null'); await p.el('stopBtn').click();
    await p.el('reflectionGiveUpBtn').click();
    assert.equal(spinner(p), false);
    assert.ok(p.run('!!loadStoredSession()'));
    p.run('clearTimeout(setupTimer)');
  },
  'Resume works again after the wait for it was given up': async () => {
    const b = browser(); b.load('app.js'); b.el('resumeSessionBtn').disabled = true;
    b.run('updateResumeButton()');
    assert.equal(b.el('resumeSessionBtn').disabled, false);
  },
  'the persona picker does not take a change the lesson would drop': async () => {
    const p = page(port); cfg.openDelay = 100;
    await p.run('connect()'); await until('open', () => p.run('wsOpen() && !sessionReady'));
    p.el('sessionPersona').value = 'skeptic'; p.el('sessionPersona').fire('change');
    assert.equal(p.el('sessionPersona').value, p.run('selectedPersona'));
    p.run('disconnect(true)');
  },
  'a line typed while the connection was down outlives a wait that was given up': async () => {
    for (const id of ['setupGiveUpBtn', 'reflectionGiveUpBtn']) {
      const p = await lesson();
      p.type('hi'); await until('token', () => p.run('!!resumeToken'));
      p.run('handoverInProgress = true'); p.type('zebra');
      await p.el(id).click();
      assert.equal(p.run('ws'), null);
      assert.match(p.run('handoverQueue.join()'), /zebra/);
      await p.run('leaveSession()');
      assert.ok(p.run('!!loadStoredSession()'));
      p.run('clearTimeout(setupTimer)');
    }
  },
  'a reconnect asks the saved question only while nothing has been said': async () => {
    const note = async (seed, say) => {
      const p = await lesson(p => { if (seed) p.run(`window.pokenSeedQuestion = { question: 'Why zebra stripes?' }`); });
      await until('token', () => p.run('!!resumeToken') || p.run(`!!(resumeToken = { v: 1, topic: 'x' })`));
      if (say) { p.type('They confuse flies.'); await until('typed', () => /confuse flies/.test(p.run('JSON.stringify(resumeToken)'))); }
      const n = live.length;
      p.run('ws.close()');
      const text = () => live[n]?.got.map(m => m.realtimeInput?.text).find(Boolean);
      await until('the note', text);
      p.run('disconnect(true)');
      return text();
    };
    assert.match(await note(true, false), /ask this question again/);
    assert.match(await note(true, true), /^\[RESUME\]/);
    assert.match(await note(false, false), /^\[RESUME\]/);
  },
  'a persona picked during a handover is kept for the new session': async () => {
    const p = await lesson();
    p.run('sessionReady = false; handoverInProgress = true'); // the new socket is not ready yet
    p.el('sessionPersona').value = 'skeptic'; p.el('sessionPersona').fire('change');
    assert.equal(p.el('sessionPersona').value, 'skeptic');
    assert.match(p.run('handoverQueue.join()'), /set_persona/);
    p.run('disconnect(true)');
  },
  'the status invites speaking once the microphone question is answered': async () => {
    let answer;
    const p = await lesson(p => { p.ctx.navigator.mediaDevices.getUserMedia = () => new Promise(r => { answer = () => r(streamOf([], [track()])); }); });
    await until('the question', () => answer);
    p.run("setStatus(turnStatus(), 'connected')");
    answer();
    await until('the invitation', () => /Your turn/.test(p.el('statusText').textContent));
    p.run('disconnect(true)');
  },
  'the way out of a loading screen shows up only after half a minute': async () => {
    const css = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
    assert.match(css, /\.pk-giveup \{\s*visibility: hidden; animation: pk-giveup 0s 30s forwards;/);
    for (const id of ['setupGiveUpBtn', 'reflectionGiveUpBtn']) assert.ok(css.includes(`class="pk-giveup" id="${id}">Stop waiting</button>`), id);
    assert.match(css, /@keyframes pk-giveup \{ to \{ visibility: visible; \} \}/);
  },
  'Learn: a picture whose save hangs does not keep Learning up': async () => {
    const b = browser(), c = b.ctx, made = [];
    const make = c.document.createElement; c.document.createElement = t => { const e = make(t); made.push(e); return e; };
    c.pokenStore = { onAuthChange: cb => { c.auth = cb; }, listTopics: async () => [], createTopic: async t => t.id, saveNode: async () => true, uploadDiagram: () => new Promise(() => {}) };
    c.fetch = async url => url.includes('visual') ? { ok: true, json: async () => ({ base64: 'aGk=', mimeType: 'image/png' }) }
      : new Response('data: {"text":"Cells are small."}\n\ndata: {"done":true}\n\n');
    b.load('learn.js'); c.auth({ id: 'u' });
    b.el('learnTopic').value = 'Cells'; await b.el('learnForm').fire('submit'); await wait(30);
    const root = made.find(e => e.dataset.nodeId && e.dataset.mastery);
    const block = { nodeType: 1, dataset: { nodeId: root.dataset.nodeId, blockIdx: '0' }, textContent: 'Cells are small.', closest: () => block, contains: () => false };
    root.querySelectorAll = () => [block];
    c.document.getSelection = () => ({ rangeCount: 1, removeAllRanges() {}, getRangeAt: () => ({ startContainer: block, endContainer: block, intersectsNode: () => true, getBoundingClientRect: () => ({ left: 0, top: 0, width: 1 }) }) });
    b.el('learn-screen').style.display = 'block'; await c.document.fire('selectionchange', {});
    b.el('learnVisualBtn').click(); await wait(30);
    assert.equal(b.run('document.getElementById("learnGoBtn").disabled'), false);
  },
  'Learn: nothing is asked about a mark that a retry saved, or one on a topic that is gone': async () => {
    for (const gone of [false, true]) {
      const b = browser(), c = b.ctx, made = []; let answer = true, asked = 0;
      const make = c.document.createElement; c.document.createElement = t => { const e = make(t); made.push(e); e.querySelectorAll = () => made.filter(m => m.className === 'learn-block'); return e; };
      b.el('learnTree').querySelectorAll = () => made.filter(e => e.dataset.nodeId && e.dataset.mastery);
      c.pokenStore = { onAuthChange: cb => { c.auth = cb; }, listTopics: async () => [], createTopic: async () => 't1', saveNode: async () => answer, topicGone: async () => gone };
      c.pokenConfirm = async () => (asked++, false);
      c.fetch = async url => url.includes('explain')
        ? new Response('data: {"text":"Cells divide."}\n\ndata: {"done":true}\n\n') : { ok: false, json: async () => ({}) };
      b.el('learn-screen').style.display = 'block'; b.load('learn.js'); c.auth({ id: 'u' });
      b.el('learnTopic').value = 'Cells'; b.el('learnForm').fire('submit'); await wait(40);
      answer = false;
      b.run('pokenLearnNotes("Cells"); pokenLearnReflection({ gapNodes: [] }, "Cells")'); await wait(30);
      answer = !gone;
      b.el('learnTopicsBtn').fire('click'); await wait(40);
      assert.equal(asked, 0, gone ? 'the topic is gone' : 'the retry saved it');
    }
  },
  'M mutes, but not with Cmd or Ctrl held or in a dropdown': async () => {
    const b = browser(); b.load('app.js'); b.el('session-screen').style.display = 'flex'; b.run('_startupPlayed = true'); // the first key press plays a sound
    const press = e => b.ctx.document.fire('keydown', { key: 'm', target: { tagName: 'BODY' }, ...e });
    await press({ metaKey: true }); await press({ ctrlKey: true }); await press({ target: { tagName: 'SELECT' } });
    assert.equal(b.run('micMuted'), false);
    await press({});
    assert.equal(b.run('micMuted'), true);
  },
  'a voice detector that never finishes loading does not stop the teacher interrupting for good': async () => {
    const p = await lesson();
    const loud = 'activeSources = [{ stop() {} }]; for (let i = 0; i < 3; i++) processEnergyBuffer(new Float32Array(2048).fill(0.2))';
    p.run('sileroLoading = new Promise(() => {}); micStartedAt = Date.now()');
    p.run(loud);
    assert.equal(p.run('vadInSpeech'), false); // a clap while it loads is not speech
    p.run('micStartedAt = Date.now() - 11000');
    p.run(loud);
    assert.equal(p.run('vadInSpeech'), true);
    p.run('disconnect(true)');
  },
  'a steady hum does not hold the fallback detector\'s turn open': async () => {
    const p = await lesson();
    const feed = (level, n) => p.run(`for (let i = 0; i < ${n}; i++) processEnergyBuffer(new Float32Array(2048).fill(${level}))`);
    feed(0.02, 80);
    assert.equal(p.run('vadInSpeech'), false);
    feed(0.2, 3);
    assert.equal(p.run('vadInSpeech'), true); // speech over the hum
    feed(0.02, 20);
    assert.equal(p.run('vadInSpeech'), false);
    p.run('disconnect(true)');
  },
  'closing the tab in mid-lesson asks first, and only then': async () => {
    const on = {}; const b = browser({ addEventListener: (t, f) => { on[t] = f; } }); b.load('app.js');
    const asks = () => { let asked = false; on.beforeunload({ preventDefault: () => { asked = true; } }); return asked; };
    assert.equal(asks(), false);
    b.run('showSession("x"); resumeToken = {}');
    assert.equal(asks(), true);
    b.run('sessionScreen.style.display = "none"');
    assert.equal(asks(), false);
  },
  'in a narrow window the side panels give way, not the board': () => {
    const css = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
    for (const p of ['transcript', 'coaching']) assert.doesNotMatch(css.match(new RegExp(`\\.${p}-panel \\{[^}]*\\}`))[0], /flex-shrink: 0/);
    assert.match(css, /\.session-center-wrap \{[^}]*min-width: min\(300px, 45%\)/);
  },
  'sending a typed line leaves the cursor in the box': async () => {
    const p = await lesson(); let focused = 0;
    p.el('chatInput').focus = () => focused++;
    p.el('chatInput').value = 'hello'; p.run('sendChatMessage()');
    assert.equal(focused, 1);
    p.run('disconnect(true)');
  },
  'muting right after a sentence still finishes the turn': async () => {
    const p = await lesson();
    p.run('beginTeacherTurn(); wsSend(new Int16Array(2048).buffer)');
    p.gem.say({ inputTranscription: { text: 'mutedsentence' } }); await until('heard', () => got(p, 'teacher_transcript').length);
    await p.el('muteBtn').click();
    await until('the turn to be saved', () => JSON.stringify(got(p, 'session_state')).includes('mutedsentence'));
    p.run('disconnect(true)');
  },
  'End while reconnecting still brings the reflection': async () => {
    for (const early of [true, false]) {
      const p = await lesson();
      p.type('taught this'); await until('token', () => p.run('!!resumeToken'));
      cfg.openDelay = 500;
      p.run('beginClientHandover(null, "test")');
      if (!early) await until('new socket', () => p.sockets[1]?.readyState === 1);
      await p.el('stopBtn').click();
      assert.ok(spinner(p));
      await until('reflection', () => got(p, 'reflection').length);
      await wait(20);
      assert.ok(!spinner(p));
    }
  },
  'End in mid-sentence during a reconnect keeps that sentence': async () => {
    const p = await lesson();
    p.type('midsentence lesson'); await until('token', () => p.run('!!resumeToken'));
    p.run('beginTeacherTurn(); wsSend(new Int16Array(2048).buffer); beginClientHandover(null, "test"); wsSend(new Int16Array(2048).buffer)');
    const n = live.length;
    await p.el('stopBtn').click();
    await until('new Gemini session', () => live[n]);
    await until('the audio', () => live[n].got.some(m => m.realtimeInput?.audio)); await wait(500); // Gemini takes a moment
    live[n].say({ inputTranscription: { text: 'finalwords' } });
    await until('reflection', () => got(p, 'reflection').length);
    assert.ok(reflectionPrompt('midsentence').includes('finalwords'));
  },
  'a full reconnect queue drops old audio, never a message': async () => {
    const p = await lesson();
    p.type('queue lesson'); await until('token', () => p.run('!!resumeToken'));
    p.run('beginClientHandover(null, "test")');
    p.type('keepthis');
    p.run('for (let i = 0; i < 1700; i++) wsSend(new Int16Array(512).buffer)'); // 54 s of speech in 32 ms pieces
    assert.equal(p.run('handoverQueue.length'), 1 + Math.floor(1_600_000 / 1024));
    await until('the message', () => JSON.stringify(live.at(-1).got).includes('keepthis'));
    await wait(200);
    assert.equal(p.sockets[1].readyState, 1); // that much audio at once is within the server's limits
    p.run('disconnect(true)');
  },
  'a drop, or a handover, while the reflection is written': async () => {
    const p = await lesson();
    p.type('dropped later'); await until('token', () => p.run('!!resumeToken'));
    await p.el('stopBtn').click(); p.sockets[0].terminate();
    await until('reflection', () => got(p, 'reflection').length); await wait(20);
    assert.ok(!spinner(p));
    const q = await lesson();
    q.type('handed over'); await until('token', () => q.run('!!resumeToken'));
    await q.el('stopBtn').click(); q.run('beginClientHandover(null, "request timeout")');
    await until('reflection', () => got(q, 'reflection').length); await wait(20);
    assert.ok(!spinner(q));
  },
  'a page names the connection it lost, but not one that still plays': async () => {
    const p = await lesson();
    p.type('hi'); await until('token', () => p.run('!!resumeToken'));
    const first = p.run('resumeToken.key'); assert.ok(first);
    p.run('beginClientHandover(null, "test")');
    await until('the handover', () => !p.run('handoverInProgress'));
    assert.match(p.sockets[1].url, /&resume=1$/);
    p.type('again'); await until('its own token', () => p.run('resumeToken.key') !== first);
    const second = p.run('resumeToken.key');
    p.sockets[1].terminate();
    await until('the reconnect', () => p.sockets[2], 4_000);
    assert.ok(p.sockets[2].url.endsWith('&resume=' + second), p.sockets[2].url);
    await until('ready', () => !p.run('handoverInProgress'));
    p.run('disconnect(true)');
  },
  'a connection lost before the lesson is ready says so': async () => {
    const p = await lesson();
    p.run("sessionReady = false; resumeToken = null");
    p.sockets[0].terminate();
    await until('the reason', () => p.run('lastError'), 2_000);
    assert.match(p.run('lastError'), /connection/);
    p.run('clearTimeout(setupTimer)');
  },
  'when the server stays away, the page says so and offers to resume': async () => {
    const p = await lesson();
    p.type('kept'); await until('token', () => p.run('!!resumeToken'));
    p.run('outageSince = 1'); // the network has been down too long already
    await p.el('stopBtn').click();
    p.sockets[0].terminate();
    await until('the spinner to go', () => !spinner(p), 2_000);
    assert.match(p.run('lastError'), /reflection/);
    assert.match(p.run('sessionStorage.getItem("poken_session")'), /kept/);
    assert.equal(p.run('ws'), null);
    p.run('clearTimeout(setupTimer)');
  },
  'failed attempts from an outage that is over do not count against the next one': async () => {
    const p = await lesson();
    p.type('hi'); await until('token', () => p.run('!!resumeToken'));
    p.run('resumeFailures = 5; refusals = RESUME_MAX_FAILURES - 1; outageSince = 1; beginClientHandover(null, "test")');
    await until('reconnected', () => !p.run('handoverInProgress'));
    assert.deepEqual([p.run('resumeFailures'), p.run('refusals'), p.run('outageSince')], [0, 0, 0]);
    p.run('disconnect(true)');
  },
  'giving up on a reconnect keeps what was typed, and the transcript, for "Resume last session"': async () => {
    const p = await lesson();
    p.type('hi'); await until('token', () => p.run('!!resumeToken'));
    cfg.openDelay = 800;
    p.run('outageSince = 1; beginClientHandover(null, "test")');
    p.type('TYPEDANSWER');
    await until('new socket', () => p.sockets[1]?.readyState === 1); p.sockets[1].terminate();
    await until('giving up', () => p.run('ws === null'));
    p.run('clearTimeout(setupTimer); showSetup()'); cfg.openDelay = 100;
    p.el('transcriptBody').innerHTML = 'SAIDBEFORE';
    await p.el('resumeSessionBtn').click();
    await until('the typed answer', () => JSON.stringify(live.at(-1).got).includes('TYPEDANSWER'));
    assert.equal(p.el('transcriptBody').innerHTML, 'SAIDBEFORE');
    p.run('disconnect(true)'); await p.run('connect()');
    assert.equal(p.el('transcriptBody').innerHTML, '');   // another lesson
    p.run('disconnect(true)');
  },
  '"Resume last session" keeps the open question, and leaves the Learn notes out of the notes box': async () => {
    const p = await lesson();
    p.run("sessionMaterials = 'LEARNNOTES'; window.pokenSeedQuestion = { id: 'q1', question: 'WHYWALLS' }");
    p.type('hi'); await until('token', () => p.run('!!resumeToken'));
    p.run('outageSince = 1; beginClientHandover(null, "test")');
    await until('new socket', () => p.sockets[1]?.readyState === 1); p.sockets[1].terminate();
    await until('giving up', () => p.run('ws === null'));
    assert.equal(p.run('window.pokenSeedQuestion'), null); // not carried into some other lesson
    p.run('clearTimeout(setupTimer); sessionScreen.style.display = "none"; var started = 0; window.pokenLessonStarts = () => started++');
    await p.el('resumeSessionBtn').click();
    assert.equal(p.run('started'), 1); // as after a reload, where nothing else says whose questions these are
    assert.equal(p.run('window.pokenSeedQuestion?.id'), 'q1');
    assert.equal(p.run('materialsEl.value'), '');
    await until('the lesson back', () => p.run('sessionReady && !handoverInProgress')); // or the next test gets this session
    await wait(800);
    p.run('disconnect(true)');
  },
  'a file still being read holds back Start, and does not follow into another lesson': async () => {
    const p = await lesson();
    p.run('disconnect(true); customTopic.value = "cells"; uploadedFiles = []');
    p.ctx.slow = { name: 'slow.txt', type: 'text/plain', size: 9 };
    p.run('readFileBase64 = () => new Promise(r => { globalThis.done = () => r("YQ=="); }); URL.createObjectURL = () => "blob:x"');
    const setup = p.run('processFiles([slow])');
    assert.equal(p.run('startBtn.disabled'), true);
    p.run('done()'); await setup;
    assert.equal(p.run('startBtn.disabled'), false);
    const shared = p.run('sendSessionMaterialFile(slow)');
    p.run('disconnect(true); done()'); await shared;
    assert.equal(p.run('sessionDocs.length'), 0);
  },
  'a handover waits for the sentence to end, and for its answer': async () => {
    const p = await lesson();
    p.type('pausetest');
    p.run('beginTeacherTurn(); wsSend(new Int16Array(2048).buffer)');
    await wait(8_000);
    assert.equal(got(p, 'session_handover').length, 0); // still talking
    p.gem.say({ inputTranscription: { text: 'LASTSENTENCE' } });
    p.run('endTeacherTurn()');
    p.gem.say({ outputTranscription: { text: 'LAST' } }); await wait(1_500);
    assert.equal(got(p, 'session_handover').length, 0); // still answering
    p.gem.say({ outputTranscription: { text: 'ANSWER' } }); p.gem.say({ turnComplete: true });
    await until('handover', () => got(p, 'session_handover').length);
    assert.match(JSON.stringify(got(p, 'session_handover')[0].resumeToken.logTail), /LASTSENTENCE.*LASTANSWER/);
    p.run('disconnect(true)');
  },
  'the last piece of a sentence is sent before its end': async () => {
    const p = await lesson(p => p.load('speech-gate.js'));
    p.run('sileroSession = {}; speechGate = new SpeechGate(); inputAgc = new SpeechGate.InputAgc(); var prob = 0; sileroProbability = async () => prob');
    const feed = async (prob, n, amp) => { p.run(`prob = ${prob}`); for (let i = 0; i < n; i++) await p.run(`processSileroChunk(Float32Array.from({ length: 512 }, (_, i) => ${amp} * Math.sin(i / 17)), vadGeneration)`); };
    await feed(0.9, 30, 0.2); await feed(0.01, 80, 0.0001);
    const sent = p.sockets[0].sent;
    assert.ok(sent.includes('binary'));
    assert.ok(sent.findLastIndex(m => m.type === 'speech_end') > sent.lastIndexOf('binary'));
    p.run('disconnect(true)');
  },
  'Enter that only picks a word in an input method sends nothing': async () => {
    const b = browser(); b.load('app.js');
    b.run('var sends = 0; wsOpen = () => true; wsSend = () => sends++');
    b.el('chatInput').value = 'ni hao';
    await b.el('chatInput').fire('keydown', { key: 'Enter', isComposing: true });
    await b.el('chatInput').fire('keydown', { key: 'Enter', keyCode: 229 });
    assert.equal(b.run('sends'), 0);
    await b.el('chatInput').fire('keydown', { key: 'Enter' });
    assert.equal(b.run('sends'), 1);
  },
  'a typed message brings a picture of the open board, and of nothing else': async () => {
    const p = await lesson();
    p.el('whiteboardCanvas').width = 800; // the canvas keeps its size, and an old drawing, while the board is closed
    p.run('var drawn = []; const make = document.createElement; document.createElement = t => Object.assign(make(t), { getContext: () => new Proxy({}, { get: (_, k) => k === "drawImage" ? el => drawn.push(el.id) : () => {}, set: () => true }) })');
    const frames = () => p.sockets[0].sent.filter(m => m.type === 'video_frame').length;
    const type = () => { p.el('chatInput').value = 'look'; p.run('sendChatMessage()'); };
    type();
    assert.equal(frames(), 0);
    p.run('captureAndSendScreenshot()');
    assert.equal(p.run('drawn.length'), 0);
    p.run('whiteboardEnabled = true'); type();
    assert.equal(frames(), 1);
    assert.equal(p.run('drawn.join()'), 'whiteboardCanvas');
    p.run('disconnect(true)');
  },
  'talking answers "Are you still there?", and "Stop sharing" is passed on': async () => {
    const p = await lesson(), track = { stop() {} };
    p.run('showTimeoutModal(); beginTeacherTurn()');
    assert.equal(p.el('timeoutModal').classList.contains('visible'), false);
    assert.equal(p.run('idleCountdownInterval'), null);
    p.ctx.navigator.mediaDevices.getDisplayMedia = async () => ({ getTracks: () => [track], getVideoTracks: () => [track] });
    p.run('screenEnabled = true'); await p.run('startScreenShare()');
    track.onended();
    assert.equal(p.sockets[0].sent.at(-1).screen, false);
    p.run('disconnect(true)');
  },
  'a lesson started from Learn leaves earlier files and notes behind': async () => {
    const p = page(port); cfg.openDelay = 100;
    p.run('uploadedFiles.push({ name: "old.txt", mimeType: "text/plain", base64: "YWFh", size: 3 }); materialsEl.value = "old notes"');
    p.run('pokenConnect()');
    await until('lesson', () => p.run('sessionReady'));
    assert.deepEqual(p.sockets[0].sent.map(m => m.type).filter(t => /material/.test(t)), []);
    p.run('disconnect(true)');
  },
  'a sentence and a file that arrive while Gemini is swapped reach the new session': async () => {
    const p = await lesson();
    await wait(1_700); // past the start-up audio hold
    const n = live.length; cfg.openDelay = 700;
    p.gem.socket.send(JSON.stringify({ goAway: { timeLeft: '5s' } })); await wait(100);
    p.run(`wsSend(JSON.stringify({ type: 'material_file', name: 'notes.txt', mimeType: 'text/plain', base64: btoa('SWAPFILE antibodies') }));
      beginTeacherTurn(); wsSend(new Int16Array(1600).buffer); endTeacherTurn()`);
    const kinds = () => (live[n]?.got || []).map(m => m.realtimeInput?.audioStreamEnd ? 'end' : m.realtimeInput?.audio ? 'audio' : '').filter(Boolean).join(' ');
    await until('the held turn', () => /end/.test(kinds()));
    assert.equal(kinds(), 'audio audio end');
    assert.match(JSON.stringify(live[n].got), /SWAPFILE/);
    p.run('disconnect(true)');
  },
  'starting the landing animation twice leaves nothing running after stop': async () => {
    const frames = new Set(); let n = 0;
    const b = browser({ requestAnimationFrame: () => (frames.add(++n), n), cancelAnimationFrame: i => frames.delete(i) });
    b.load('app.js'); b.el('ambientCanvas').parentElement = b.el('p');
    b.run('var v = new AmbientVisualizer("ambientCanvas"); v.start(); v.start(); v.stop()');
    assert.equal(frames.size, 0);
  },
  'the floating camera first appears bottom right, clear of the board tools': async () => {
    const b = browser(); b.load('app.js');
    b.el('.session-center').getBoundingClientRect = () => ({ width: 800, height: 500 });
    Object.assign(b.el('cameraContainer'), { offsetWidth: 260, offsetHeight: 146 });
    b.run('enableCameraFloating()');
    assert.deepEqual([b.el('cameraContainer').style.left, b.el('cameraContainer').style.top], ['530px', '344px']);
  },
  'a late live cleanup does not replace the final one': async () => {
    const b = browser(), replies = [];
    b.load('app.js');
    b.ctx.fetch = () => new Promise(r => replies.push(text => r({ json: async () => ({ cleaned: text }) })));
    b.run('var e = { id: 1, speaker: "You", rawText: "the cat sat", textEl: document.createElement("p") }; refineLiveTranscript(e); e.rawText = "the cat sat and left"; cleanupEntry(e)');
    replies[1]('The cat sat and left.'); await wait(10); replies[0]('The cat sat.'); await wait(10);
    assert.equal(b.run('e.textEl.textContent'), 'The cat sat and left.');
  },
  'the Learn form can shrink to fit a phone': async () => {
    assert.match(fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8'), /\.learn-form select \{[^}]*flex: 0 1 auto; min-width: 0/);
  },
  'lesson text takes its direction from the words in it': async () => {
    const b = browser(); b.load('app.js');
    assert.equal(b.run('addTranscriptEntry("Student", "student").textEl.dir'), 'auto');
    b.run('addCoachingTip("x")');
    assert.equal(b.el('coachingBody').children.at(-1).dir, 'auto');
    assert.match(fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8'), /id="chatInput" dir="auto"/);
  },
  'a long word cannot widen the Learn page': async () => {
    assert.match(fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8'), /#learn-screen, #questions-screen, #reflection-screen \{ overflow-wrap: anywhere; \}/);
  },
  'Change topic does not carry notes and files to the next topic': async () => {
    const b = browser(); b.load('app.js');
    b.run('uploadedFiles.push({ name: "old.txt", mimeType: "text/plain", base64: "YWFh", size: 3 }); materialsEl.value = "old notes"; customTopic.value = "Old"');
    b.el('changeTopicBtn').fire('click');
    assert.deepEqual([b.run('uploadedFiles.length'), b.run('materialsEl.value'), b.run('customTopic.value')], [0, '', '']);
  },
  'a narrow window gets narrow side panels and a toolbar that wraps': async () => {
    for (const [innerWidth, left, right] of [[1366, '300px', '260px'], [768, '192px', '192px']]) {
      const b = browser({ innerWidth }); b.load('app.js'); b.run('showSession("x")');
      assert.deepEqual([b.el('transcriptPanel').style.width, b.el('coachingPanel').style.width], [left, right]);
    }
    assert.match(fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8'), /\.wb-toolbar \{[^}]*flex-wrap: wrap/);
  },
  'Learn: broken explanations are not kept, other topics are not marked, and signing out mid-answer does not freeze it': async () => {
    const b = browser(), c = b.ctx, streams = [], saved = [], made = [];
    c.pokenStore = { onAuthChange: cb => { c.auth = cb; }, listTopics: async () => [], createTopic: async () => 't1', saveNode: async r => (saved.push({ ...r }), true) };
    const make = c.document.createElement; c.document.createElement = t => { const e = make(t); made.push(e); return e; };
    c.fetch = async url => {
      if (!url.includes('explain')) return { ok: false, json: async () => ({}) };
      const q = []; let wake; const push = v => { q.push(v); wake?.(); };
      streams.push({ send: m => push({ value: new TextEncoder().encode(`data: ${JSON.stringify(m)}\n\n`) }), end: () => push({ done: true }) });
      return { ok: true, body: { getReader: () => ({ read: async () => { while (!q.length) await new Promise(r => { wake = r; }); return q.shift(); } }) } };
    };
    b.el('learn-screen').style.display = 'block'; b.load('learn.js'); c.auth({ id: 'u' });
    const learn = async t => { b.el('learnTopic').value = t; b.el('learnForm').fire('submit'); await wait(20); };
    await learn('Cut off'); streams[0].send({ text: 'Half a sent' }); streams[0].end(); await wait(20);
    assert.equal(saved.length, 0);
    assert.ok(made.some(e => /cut off/.test(e.textContent)));
    await learn('Cells'); streams[1].send({ text: 'Cells divide.' }); streams[1].send({ done: true }); streams[1].end(); await wait(20);
    b.run('pokenLearnReflection({ gapNodes: [] }, "cells")'); await wait(10);
    assert.equal(saved.at(-1).mastery, 'read', 'no lesson was given it');
    b.el('learnTree').querySelectorAll = () => made.filter(e => e.dataset?.nodeId && e.dataset.mastery);   // the notes are read from the page
    b.run('pokenLearnNotes("cells"); pokenLearnReflection({ gapNodes: [] }, "Vaccines")'); await wait(10);
    assert.equal(saved.at(-1).mastery, 'read');
    b.run('pokenLearnReflection({ gapNodes: [] }, "cells")'); await wait(10);
    assert.equal(saved.at(-1).mastery, 'taught');
    await learn('Signed out'); c.auth(null); streams[2].send({ text: 'x' }); streams[2].send({ done: true }); streams[2].end(); await wait(20);
    await learn('Next');
    assert.equal(streams.length, 4);
  },
  'notes that are too long are sent so that the server can tell': async () => {
    const p = await lesson(p => p.run('materialsEl.value = "n".repeat(70_000)'));
    await until('the notice', () => got(p, 'notice').some(m => /your notes/.test(m.message)));
    p.run('disconnect(true)');
  },
  'the answer about one of two files with one name is about that one': async () => {
    const p = await lesson();
    p.ctx.Blob = Blob;
    p.run('readFileBase64 = async (f) => f.b');
    const file = (name, b, type = 'image/png') => Object.assign(new Blob(['x'], { type }), { name, b });
    for (let i = 0; i < 4; i++) { p.ctx.f = file('n' + i + '.png', 'aGk='); await p.run('sendSessionMaterialFile(f)'); }
    await until('four', () => got(p, 'material_processed').length === 4);
    p.ctx.a = file('image.png', 'aGk='); p.ctx.b = file('image.png', 'aG8=', 'image/jpeg');
    await p.run('sendSessionMaterialFile(a)'); await p.run('sendSessionMaterialFile(b)'); // the sixth is refused at once
    await until('both', () => got(p, 'material_processed').length === 6);
    await wait(50);
    assert.equal(p.run('sessionDocs.slice(4).map(d => d.mimeType).join()'), 'image/png'); // the one that was sent
    p.run('disconnect(true)');
  },
  'a refused file stays on screen while the next one is read': async () => {
    const p = await lesson();
    p.ctx.Blob = Blob;
    p.run('readFileBase64 = async () => "aGk="');
    const file = (name, type) => Object.assign(new Blob(['hi'], { type }), { name });
    p.ctx.a = file('budget.xlsx', 'application/vnd.ms-excel'); p.ctx.b = file('notes.txt', 'text/plain');
    p.run('sendSessionMaterialFile(a); sendSessionMaterialFile(b)');
    await until('the answer', () => got(p, 'material_processed').length);
    await wait(50);
    assert.match(p.el('sessionToast').textContent, /can't read "budget\.xlsx"/);
    // Every other problem too: a second one joins it, good news waits, and does not hide it early.
    p.run('showProblem("Not sent."); showProblem("Not sent."); showSessionToast("Switched to Hindi", "success")');
    p.run('sessionToast.classList.add("visible"); showSessionToast("Switched to Hindi", "success"); hideSessionToastIn(20)');
    await wait(60);
    assert.ok(p.run('sessionToast.classList.contains("visible")'));   // the stub keeps classList apart from className
    assert.match(p.el('sessionToast').textContent, /budget\.xlsx.*[^.]\. Not sent\.$/);
    // A file that failed without a reason is said at once, though another is still being read.
    p.run('materialAnalysesInFlight = 2');
    p.sockets[0].emit('message', Buffer.from(JSON.stringify({ type: 'material_processed', filename: 'broken.pdf', failed: true })), false);
    await until('the message', () => /Couldn't read "broken\.pdf"/.test(p.el('sessionToast').textContent));
    // Sending a line goes back to following the transcript, and so does a new lesson.
    p.run("followTranscript = false; transcriptBody.scrollHeight = 900");
    p.el('chatInput').value = 'cells'; p.run('sendChatMessage()');
    assert.ok(p.run('followTranscript && transcriptBody.scrollTop === 900'));
    p.run("followTranscript = false; disconnect(true); connect()");
    assert.ok(p.run('followTranscript'));
    p.run('hideSessionToast(); showSessionToast("Switched to Hindi", "success")');
    assert.equal(p.el('sessionToast').textContent, 'Switched to Hindi');
    p.run('disconnect(true)');
  },
  'a file the student does not have is not listed, and one shared before the lesson is ready is refused': async () => {
    const p = await lesson();
    p.ctx.Blob = Blob;
    p.run('readFileBase64 = async () => "ICA="; URL.createObjectURL = () => "blob:x"; URL.revokeObjectURL = () => {}');
    p.ctx.blank = Object.assign(new Blob(['  '], { type: 'text/plain' }), { name: 'blank.txt' });
    await p.run('sendSessionMaterialFile(blank)');
    await until('the answer', () => got(p, 'material_processed').length); await wait(50);
    assert.equal(p.run('sessionDocs.length'), 0);
    assert.match(p.el('sessionToast').textContent, /Couldn't read "blank\.txt"/);
    p.run('sessionReady = false; hideSessionToast()');
    await p.run('sendSessionMaterialFile(blank)');
    assert.equal(p.run('materialAnalysesInFlight + sessionDocs.length'), 0);
    assert.match(p.el('sessionToast').textContent, /"blank\.txt" was not shared/);
    p.run('disconnect(true)');
  },
  'a line typed as the server hands over, or lost in a drop, goes again; link notices do not wait': async () => {
    for (const how of ['handover', 'drop']) {
      const p = await lesson();
      p.type('hi'); await until('token', () => p.run('!!resumeToken'));
      const type = text => { p.el('chatInput').value = text; p.run('sendChatMessage()'); };
      const n = live.length, sock = p.sockets[0];
      if (how === 'drop') {
        sock.send = () => {}; // on its way when the connection dies
        type('lost in the drop'); sock.terminate();
      } else {
        const handle = sock.onmessage;
        sock.onmessage = e => { // typed after the server built the token, before the page has it
          if (String(e.data).includes('"session_handover"')) { cfg.refuse = null; type('lost in the handover'); }
          return handle(e);
        };
        p.run('clearTimeout(stableTimer); stableTimer = null');
        cfg.refuse = () => true; p.gem.socket.close(); // Gemini cannot be reopened, so the server hands over
      }
      await until(how, () => live.slice(n).some(e => JSON.stringify(e.got).includes('lost in the ' + how)));
      p.run('disconnect(true)');
    }
    const p = await lesson();
    p.type('see http://127.0.0.1/a http://127.0.0.1/b http://127.0.0.1/c');
    await until('the notices', () => got(p, 'notice').length >= 3);
    assert.match(got(p, 'notice')[0].message, /^Only two links/);
    p.run('disconnect(true)');
  },
  'speech that went unanswered when the connection dropped is said': async () => {
    for (const [answered, spoke, unheard] of [[true, 5000, true], [true, 0, false], [false, 0, true]]) {   // the last: typed, taken, not answered
      const p = await lesson();
      p.type('hi'); await until('token', () => p.run('!!resumeToken'));
      if (answered) { p.gem.say({ outputTranscription: { text: 'oh' } }); p.gem.say({ turnComplete: true }); await until('the answer', () => !p.run('typedUnanswered') && got(p, 'transcript').length); }
      p.run(`hideSessionToast(); lastWordsHeardAt = Date.now(); lastSpeechFrameTime = lastWordsHeardAt + ${spoke}`);
      p.sockets[0].terminate();
      await until('the lesson back', () => p.sockets[1]?.got.some(m => m.type === 'session_ready'));
      assert.equal(/missed what you just said/.test(p.el('sessionToast').textContent), unheard);
      if (!spoke && unheard) {   // said once: the next drop has no new line to report
        p.run('hideSessionToast()'); p.el('sessionToast').textContent = ''; await wait(50); p.sockets[1].terminate();
        await until('the lesson back again', () => p.sockets[2]?.got.some(m => m.type === 'session_ready'));
        assert.doesNotMatch(p.el('sessionToast').textContent, /missed what you just said/);
      }
      p.run('disconnect(true)');
    }
  },
  'noise long before a drop is not called lost speech': async () => {
    const p = await lesson();
    p.type('hi'); await until('token', () => p.run('!!resumeToken'));
    p.run('hideSessionToast(); typedUnanswered = lastWordsHeardAt = Date.now() - 600_000; lastSpeechFrameTime = Date.now() - 590_000');
    p.sockets[0].terminate();
    await until('the lesson back', () => p.sockets[1]?.got.some(m => m.type === 'session_ready'));
    assert.doesNotMatch(p.el('sessionToast').textContent, /missed what you just said/);
    p.run('typedUnanswered = Date.now(); disconnect(true); connect()');
    assert.equal(p.run('typedUnanswered'), 0); // the next lesson does not owe the last one's line
    await until('the next lesson', () => p.run('sessionReady'));
    p.run('disconnect(true)');
  },
  'a lesson stored by a guest belongs to whoever then signs in, and to nobody else': async () => {
    let auth;
    const b = browser({ pokenAuth: { onAuthChange: cb => { auth = cb; } }, addEventListener: (t, f) => { if (t === 'DOMContentLoaded') f(); } });
    b.load('app.js');
    auth(null); b.run('resumeToken = { v: 1 }; storeSessionForResume()');
    auth({ id: 'a' });
    assert.equal(JSON.parse(b.run('sessionStorage.getItem(STORED_SESSION_KEY)')).owner, 'a');
  },
  'a file the student had not read when the connection dropped is reported': async () => {
    const p = await lesson();
    p.type('hi'); await until('token', () => p.run('!!resumeToken'));
    p.run('sessionDocs.push({ name: "read.txt", url: "blob:1" }, { name: "slides.txt", url: "blob:2", reading: true }); materialAnalysesInFlight = 1');
    p.sockets[0].terminate();
    await until('the message', () => /slides\.txt/.test(p.el('sessionToast').textContent));
    assert.equal(p.run('sessionDocs.map(d => d.name).join()'), 'read.txt');
    // The timer of an older message must not hide the newer one.
    p.run('problemUntil = 0; var hid = 0; hideSessionToast = () => { hid++; }; showSessionToast("a"); hideSessionToastIn(5); showSessionToast("b")'); await wait(30);
    assert.equal(p.run('hid'), 0);
    p.run('hideSessionToastIn(5)'); await wait(30);
    assert.equal(p.run('hid'), 1);
    p.run('disconnect(true)');
  },
  'camera switched off while it starts stays off, and a reconnect opens one mic': async () => {
    const grants = [], cams = [], mics = [];
    const p = await lesson(p => {
      p.el('useCamera').checked = true;
      p.ctx.navigator.mediaDevices.getUserMedia = () => new Promise(r => grants.push(() => { cams.push(track()); mics.push(track()); r(streamOf([cams.at(-1)], [mics.at(-1)])); }));
    });
    p.type('hi'); await until('token', () => p.run('!!resumeToken'));
    p.sockets[0].terminate();
    await until('ready again', () => p.sockets[1]?.got.some(m => m.type === 'session_ready')); await wait(50);
    assert.equal(grants.length, 1);
    await p.el('camToggleBtn').click();
    grants[0](); await wait(50);
    assert.equal(cams[0].stopped, true);
    p.run('disconnect(true)');
    await wait(20);
    assert.equal(mics[0].stopped, true);
  },
  'Share is offered only where the screen can be shared': async () => {
    for (const [mediaDevices, shown] of [[{}, false], [{ getDisplayMedia() {} }, true]]) {
      const b = browser({ navigator: { mediaDevices } }); b.load('app.js');
      assert.equal(b.el('screenToggleBtn').style.display !== 'none', shown);
    }
  },
  'files: pieces arrive whole, refusals are shown': async () => {
    const p = await lesson(p => p.run(`uploadedFiles.push({ name: 'big.txt', mimeType: 'text/plain', base64: btoa('a'.repeat(12.5 * 1024 * 1024)) }, { name: 'notes.txt', mimeType: 'text/plain', base64: btoa('b'.repeat(1_500_000) + 'x') })`));
    assert.match(JSON.stringify(p.gem.got[0]), /notes\.txt.*bbbb/s);
    await until('notice', () => /big\.txt.*too big/.test(p.run('sessionToast.textContent')));
    assert.equal(p.sockets[0].sent.filter(m => m.name === 'notes.txt').length, 3);
    p.run('disconnect(true)');
  },
  'a mic or camera that is unplugged is replaced or shown as off': async () => {
    const tracks = []; let refuse = false;
    const device = () => { const on = {}; return { stopped: false, stop() { this.stopped = true; }, addEventListener: (t, f) => { on[t] = f; }, unplug: () => on.ended() }; };
    const p = await lesson(p => {
      p.el('useCamera').checked = true;
      p.ctx.navigator.mediaDevices.getUserMedia = async c => {
        if (refuse) throw new Error('no device');
        tracks.push({ cam: c.video ? device() : null, mic: device() });
        const { cam, mic } = tracks.at(-1);
        return streamOf(cam ? [cam] : [], [mic]);
      };
    });
    await until('mic', () => p.run('!!micProcessor'));
    tracks[0].mic.unplug(); await wait(20);
    assert.equal(tracks.length, 2, 'another mic is opened');
    assert.ok(p.run('!!micProcessor'));
    refuse = true; tracks[1].mic.unplug(); await wait(20);
    assert.equal(p.el('micLabel').textContent, 'mic off');
    assert.match(p.el('statusText').textContent, /No mic/);
    refuse = false; await p.el('muteBtn').click(); await wait(20);
    assert.equal(p.run('micMuted'), false);
    assert.ok(p.run('!!micProcessor'), 'Mute retries');
    tracks[0].cam.unplug();
    assert.equal(p.run('cameraEnabled'), false);
    assert.equal(p.sockets[0].sent.at(-1).camera, false);
    p.run('disconnect(true)');
  },
  'the toolbar does nothing once the lesson is over, and works again in the next one': async () => {
    const p = await lesson(); let shared = 0;
    p.ctx.navigator.mediaDevices.getDisplayMedia = async () => { shared++; return streamOf([track()], []); };
    p.run('disconnect()');
    for (const id of ['screenToggleBtn', 'camToggleBtn', 'muteBtn']) await p.el(id).click();
    assert.deepEqual([shared, p.run('screenEnabled || cameraEnabled || micMuted')], [0, false]);
    p.run('clearTimeout(setupTimer)'); await p.run('connect()');
    await p.el('muteBtn').click();
    assert.equal(p.run('micMuted'), true);
    p.run('disconnect(true)');
  },
  'leaving switches off a camera or mic that arrives late': async () => {
    const b = browser(); let grant; const tracks = [];
    b.ctx.navigator.mediaDevices.getUserMedia = () => new Promise(res => { grant = () => { const t = track(); tracks.push(t); res(streamOf([t], [t])); }; });
    b.load('app.js'); b.el('ambientCanvas').parentElement = b.el('p');
    await b.el('getStartedBtn').click(); await wait(350);
    await b.el('setupBackBtn').click(); grant(); await wait(20);
    assert.ok(tracks[0].stopped, 'setup preview');
    let sock; b.ctx.WebSocket = class { static OPEN = 1; readyState = 1; send() {} close() {} constructor() { sock = this; } };
    b.el('customTopic').value = 'x'; b.el('useCamera').checked = false;
    await b.run('connect()'); await sock.onmessage({ data: '{"type":"session_ready"}' }); await wait(10);
    await b.el('sessionBackBtn').click(); grant(); await wait(20);
    assert.ok(tracks[1].stopped, 'lesson mic');
    assert.equal(b.run('frameInterval || micProcessor'), null);
  },
  'Back in a lesson that was taught asks before throwing it away': async () => {
    const p = await lesson();
    p.el('chatInput').value = 'cells are small'; p.run('sendChatMessage()'); await wait(50);
    const asked = [];
    p.ctx.pokenConfirm = async o => { asked.push(o.title); return false; };
    await p.el('sessionBackBtn').click(); await wait(20);
    assert.equal(asked.length, 1);
    assert.ok(p.run('ws'), 'the lesson goes on');
    p.ctx.pokenConfirm = async () => { p.run('showReflection({ summary: "You covered cells." })'); return true; };
    p.run('globalThis.left = 0; showLanding = () => { left++; }');
    await p.el('sessionBackBtn').click(); await wait(20);
    assert.equal(p.run('left'), 0, 'a reflection that came meanwhile stays');
    p.run('disconnect(true)'); p.run('clearTimeout(setupTimer)');
  },
  'a message cut by the box is said to be cut': async () => {
    const p = await lesson();
    p.el('chatInput').value = 'x'.repeat(8000); await p.el('chatInput').fire('input', {});
    assert.match(p.el('sessionToast').textContent, /first 8,000/);
    p.run('disconnect(true)');
  },
  '"Get started" opens the setup once, and not over another screen': async () => {
    const p = page(port); let opened = 0;
    p.ctx.opened = () => opened++; p.run('startSetupHardware = () => opened(); AmbientVisualizer = class { start() {} }');
    p.el('setupError').hidden = false;   // from a lesson that did not start
    p.el('getStartedBtn').fire('click'); p.el('getStartedBtn').fire('click'); await wait(350);
    assert.equal(opened, 1); assert.equal(p.el('setupError').hidden, true);
    p.run('clearInterval(proTipInterval)'); p.el('setup-screen').style.display = 'none'; p.el('landing-screen').style.display = 'flex';
    p.el('getStartedBtn').fire('click'); p.el('landing-screen').style.display = 'none'; await wait(350);   // Learn opened
    assert.equal(p.el('setup-screen').style.display, 'none');
  },
  '"Are you still there?" is drawn over a question that is already open': async () => {
    const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
    const layer = id => +html.match(new RegExp('^    #' + id + ' \\{[^}]*z-index: (\\d+)', 'm'))[1];
    assert.ok(layer('timeoutModal') > layer('pokenConfirm'));
  },
  'a problem is told over the full-screen board too': async () => {
    const p = await lesson();
    p.run('wbCssFullscreen = true; setStatus("No mic.", "error")');
    assert.equal(p.el('sessionToast').textContent, 'No mic.');
    p.run('wbCssFullscreen = false; disconnect(true)');
  },
  'line breaks kept in the chat box are sent as line breaks': async () => {
    const p = await lesson();
    p.el('chatInput').value = 'a\u2028  b'; p.run('sendChatMessage()'); await wait(50);
    assert.ok(p.sockets[0].sent.some(m => m.text === 'a\n  b'));
    p.run('disconnect(true)');
  },
  'turning the camera off leaves the mic on; leaving stops both': async () => {
    const b = browser(), cam = track(), mic = track(); b.load('app.js');
    b.ctx.navigator.mediaDevices.getUserMedia = async c => (assert.ok(c.audio), streamOf([cam], [mic]));
    let sock; b.ctx.WebSocket = class { static OPEN = 1; readyState = 1; send() {} close() {} constructor() { sock = this; } };
    b.el('customTopic').value = 'x'; b.el('useCamera').checked = true;
    await b.run('connect()'); await sock.onmessage({ data: '{"type":"session_ready"}' });
    await until('mic', () => b.run('!!micProcessor'));
    await b.run('camToggleBtn').click();
    assert.ok(cam.stopped); assert.ok(!mic.stopped, 'the mic must survive');
    b.run('disconnect(true)');
    assert.ok(mic.stopped);
  },
  'without a mic the student\'s turn does not ask you to speak, and frames still run': async () => {
    const p = await lesson(p => { p.ctx.navigator.mediaDevices.getUserMedia = async () => { throw new Error('Permission denied'); }; });
    await wait(50);
    p.gem.say({ outputTranscription: { text: 'hi' } }); p.gem.say({ turnComplete: true });
    await until('the turn to end', () => got(p, 'turn_complete').length); await wait(20);
    assert.match(p.el('statusText').textContent, /type/);
    assert.ok(p.el('statusText').textContent.length <= 40, 'fits the header');
    assert.ok(p.run('frameInterval'));
    p.run('disconnect(true)');
  },
  'the lesson clock stops at End': async () => {
    const p = await lesson();
    p.type('timed'); await until('token', () => p.run('!!resumeToken'));
    await p.el('stopBtn').click();
    assert.equal(p.run('timerInterval'), null);
    p.run('disconnect(true)');
  },
  'a muted teacher is not told to speak': async () => {
    const p = await lesson();
    p.run('micProcessor = { disconnect() {} }'); // the stub has no mic of its own
    await p.el('muteBtn').click();
    p.type('hi'); await wait(200);
    p.gem.say({ outputTranscription: { text: 'ok' } }); p.gem.say({ turnComplete: true });
    await until('muted prompt', () => /^Mic off/.test(p.el('statusText').textContent));
    await p.el('muteBtn').click();
    assert.match(p.el('statusText').textContent, /^Your turn/);
    p.run('disconnect(true)');
  },
  'a reflection that failed does not claim mastery': async () => {
    const p = await lesson(); let marked = 0;
    p.ctx.pokenLearnReflection = () => marked++;
    await p.el('stopBtn').click(); // nothing taught
    await until('reflection', () => got(p, 'reflection').length); await wait(20);
    assert.equal(marked, 0);
    assert.doesNotMatch(p.el('reflectionGapsEmpty').textContent + p.el('reflectionPokeyLine').textContent, /Mastery|get it/);
  },
  'questions lost by one account are still reported after another loses some': async () => {
    const b = browser(), c = b.ctx; let user = 'a', reset;
    const query = { upsert: async () => ({ error: new Error('offline') }) };
    c.pokenAuth = { client: async () => ({ auth: { getSession: async () => ({ data: { session: { user: { id: user } } } }) }, from: () => query }), onAuthReset: f => { reset = f; } };
    b.load('learn-store.js');
    const lose = () => c.pokenStore.saveOpenQuestions({ title: 'Cells' }, [{ id: user, question: 'Why?', reason: 'wrong' }], []);
    await lose(); user = 'b'; reset(); await lose();
    assert.deepEqual([...c.pokenQuestionsLost], ['a', 'b']);
  },
  'a reflection with a question left unanswered does not claim mastery': async () => {
    const p = await lesson();
    const shown = data => (p.run(`showReflection(${JSON.stringify(data)})`), p.el('reflectionCardGap').style.display !== 'none');
    const open = { openQuestions: [{ question: 'Why?', reason: 'unanswered' }] };
    assert.equal(shown({ gaps: [], ...open }), false, 'no praise and no lonely heading');
    assert.match(p.el('reflectionPokeyLine').textContent, /followed most of that/);
    assert.equal(shown({ gaps: [], openQuestions: [] }), true, 'drawn again with nothing open');
    assert.match(p.el('reflectionGapsEmpty').textContent, /Mastery/);
    assert.match(p.el('reflectionPokeyLine').textContent, /really get it/);
    assert.equal(shown({ gaps: ['the Sun'], ...open }), true);
    assert.equal(shown({ failed: true, ...open }), true);
    p.run('disconnect(true)');
  },
  'Learn: signing out clears a saved topic and keeps an unsaved one': async () => {
    for (const saves of [true, false]) {
      const b = browser(), c = b.ctx;
      c.pokenStore = { onAuthChange: cb => { c.auth = cb; }, listTopics: async () => [], createTopic: async () => 't1', saveNode: async () => saves };
      let sent = false;
      c.fetch = async url => (url.includes('explain') ? { ok: true, body: { getReader: () => ({ read: async () => (sent ? { done: true } : (sent = true, { value: new TextEncoder().encode('data: {"text":"Cells divide."}\n\ndata: {"done":true}\n\n') })) }) } } : { ok: false, json: async () => ({}) });
      b.el('learn-screen').style.display = 'block'; b.load('learn.js');
      c.auth({ id: 'u' });
      b.el('learnTopic').value = 'T'.repeat(275);
      await b.el('learnForm').fire('submit'); await wait(50);
      assert.equal(b.run('pokenLearnIndex("T".repeat(200)).length'), 1);
      const idOf = () => b.run('pokenLearnIndex("T".repeat(200))[0]?.id'), before = idOf();
      c.auth(null);
      assert.equal(b.run('pokenLearnIndex("T".repeat(200)).length'), saves ? 0 : 1);
      if (!saves) assert.equal(idOf(), before); // the same rows when its owner is back; anyone else's sign-in clears it
    }
  },
  'Learn: a topic left on screen is not saved into the next person\'s account': async () => {
    const kept = new Map();
    for (const [first, next, saved] of [['u', 'u', 1], ['u', 'someone else', 1], [null, 'someone else', 1]]) for (const viaGoogle of [false, true]) {
      const topics = []; kept.clear();
      const page = () => {
        const b = browser(), c = b.ctx; let sent = false;
        c.sessionStorage = { getItem: k => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v), removeItem: k => kept.delete(k) };
        c.pokenStore = { onAuthChange: cb => { c.auth = cb; }, listTopics: async () => [], signInWithGoogle: async () => true, createTopic: async () => { topics.push(c.who); return 't1'; }, saveNode: async () => false };
        c.fetch = async () => ({ ok: true, body: { getReader: () => ({ read: async () => (sent ? { done: true } : (sent = true, { value: new TextEncoder().encode('data: {"text":"Cells divide."}\n\ndata: {"done":true}\n\n') })) }) } });
        b.load('learn.js'); return b;
      };
      const as = async (b, id) => { b.ctx.who = id; b.ctx.auth(id && { id }); await wait(20); };
      let b = page(); await as(b, first);
      b.el('learnTopic').value = 'Cells'; await b.el('learnForm').fire('submit'); await wait(50);
      if (first) await as(b, null);
      if (viaGoogle) { await b.el('learnBannerSignIn').fire('click'); b = page(); }
      await as(b, next);
      assert.equal(topics.length, saved, `${first} then ${next}, through Google: ${viaGoogle}: ${topics}`);
    }
  },
  'Learn: an uploaded file does not go along with the next person\'s topic': async () => {
    for (const late of [false, true]) {
      const b = browser(), c = b.ctx, asked = []; let answer;
      c.pokenStore = { onAuthChange: cb => { c.auth = cb; }, listTopics: async () => [], createTopic: async () => 't1', saveNode: async () => true };
      c.URL = { createObjectURL: () => 'blob:x', revokeObjectURL() {} };
      c.fetch = (url, o) => (url.includes('material') ? new Promise(r => { answer = () => r({ ok: true, json: async () => ({ text: 'A PRIVATE LETTER' }) }); }) : (asked.push(o.body), Promise.resolve({ ok: false, status: 500, json: async () => ({}) })));
      b.load('learn.js'); c.auth({ id: 'u' });
      b.el('learnFile').files = [{ name: 'letter.txt', type: 'text/plain', size: 10 }]; b.el('learnFile').fire('change'); await wait(10);
      if (!late) { answer(); await wait(10); }
      c.auth(null); if (late) { answer(); await wait(10); } c.auth({ id: 'someone else' });
      b.el('learnTopic').value = 'Cells'; await b.el('learnForm').fire('submit'); await wait(20);
      assert.ok(asked.length, 'the topic was asked for');
      assert.ok(!asked.join().includes('PRIVATE'), late ? 'a late answer' : 'a finished upload');
      assert.equal(b.el('learnUploadText').textContent, 'Upload');
    }
  },
  'Learn opens in a browser that cannot split Chinese into words': async () => {
    const b = browser(); b.ctx.Intl = {}; b.load('learn.js');
    assert.equal(b.run('pokenLearnIndex("x").length'), 0);
  },
  'a Google sign-in that cannot start says so': async () => {
    const b = browser(), said = []; b.ctx.alert = m => said.push(m); b.load('auth.js'); // the script cannot be fetched here
    assert.equal(await b.run('pokenAuth.signIn("landing")'), false);
    assert.match(said.join(), /^Couldn't start Google sign-in/);
  },
  'a sign-in script that never answers is given up on, and said so': async () => {
    const said = [], b = browser(); b.ctx.alert = m => said.push(m);
    b.ctx.setTimeout = (fn, ms) => setTimeout(fn, ms === 30000 ? 0 : ms);
    const hung = fs.readFileSync(new URL('../public/auth.js', import.meta.url), 'utf8').replace('import(SUPABASE_JS_URL)', 'new Promise(() => {})');
    b.run(hung);
    assert.equal(await Promise.race([b.run('pokenAuth.signIn("landing")'), wait(100).then(() => 'still waiting')]), false);
    assert.match(said.join(), /^Couldn't start Google sign-in/);
  },
  'after a sign-in that could not start, closing the tab still warns about unsaved work': async () => {
    const on = {}, made = [];
    const b = browser({ addEventListener: (t, f) => { on[t] = f; } }), c = b.ctx;
    c.pokenStore = { onAuthChange: cb => { c.auth = cb; } };
    c.fetch = async () => new Response('data: {"text":"Cells are small."}\n\ndata: {"done":true}\n\n');
    b.load('app.js'); b.load('learn.js'); c.auth(null);
    b.el('learnTopic').value = 'Cells'; await b.el('learnForm').fire('submit'); await wait(30);
    const warns = () => { let asked = false; on.beforeunload({ preventDefault() { asked = true; } }); return asked; };
    assert.ok(warns(), 'an unsaved topic is guarded');
    c.pokenAuth = { signIn: async () => false };
    c.document.querySelectorAll = () => [{ getAttribute: () => 'learn', replaceChildren() {}, append: e => made.push(e) }];
    b.run('renderAccountControls(null)'); await made[0].fire('click'); await wait(5);
    assert.ok(warns(), 'and still is after a failed sign-in');
    assert.equal(c.sessionStorage.getItem('poken_learn_stash'), null);
    await b.el('learnBackBtn').fire('click'); await b.el('learnFirstBtn').fire('click');
    assert.ok(warns(), 'signed out, the front page and back does not wipe it');
    on.pagehide(); // the message says to reload the page
    assert.match(c.sessionStorage.getItem('poken_learn_stash'), /Cells are small/);
  },
  'what was typed and attached on setup is still there after sign-in': async () => {
    const made = [], file = { name: 'a.txt', mimeType: 'text/plain', base64: 'YQ==', size: 1 };
    const b = browser(), c = b.ctx;
    b.load('app.js');
    c.pokenAuth = { signIn: async () => true, takeReturn: () => 'setup' };
    c.document.querySelectorAll = () => [{ getAttribute: () => 'setup', replaceChildren() {}, append: e => made.push(e) }];
    b.el('customTopic').value = 'Tides'; b.el('materials').value = 'MY NOTES'; b.el('sessionLanguage').value = 'French';
    c.file = file;
    b.run('renderAccountControls(null); uploadedFiles = [file]; selectedPersona = "skeptic"');
    await made[0].fire('click'); await wait(5);
    b.run('customTopic.value = materialsEl.value = sessionLanguageEl.value = ""; uploadedFiles = []; selectedPersona = "eager"; startBtn.disabled = true; restoreScreenAfterSignIn()');
    assert.equal(b.run('startBtn.disabled'), false);
    assert.deepEqual(JSON.parse(b.run('JSON.stringify([customTopic.value, materialsEl.value, sessionLanguageEl.value, selectedPersona, uploadedFiles])')),
      ['Tides', 'MY NOTES', 'French', 'skeptic', [file]]);
    assert.equal(c.sessionStorage.getItem('poken_setup_stash'), null);
    c.pokenAuth.signIn = async () => false; // did not leave after all: nothing is kept for later
    await made[0].fire('click'); await wait(5);
    assert.equal(c.sessionStorage.getItem('poken_setup_stash'), null);
  },
  'files too big to keep through sign-in are left out, and said so': async () => {
    const made = [], said = [], b = browser(), c = b.ctx;
    b.load('app.js');
    const set = c.sessionStorage.setItem.bind(c.sessionStorage);
    c.sessionStorage.setItem = (k, v) => { if (v.length > 500) throw new Error('quota'); set(k, v); };
    c.pokenAuth = { signIn: async () => true, takeReturn: () => 'setup' };
    c.document.querySelectorAll = () => [{ getAttribute: () => 'setup', replaceChildren() {}, append: e => made.push(e) }];
    b.el('materials').value = 'MY NOTES'; b.el('fileDropZone').prepend = n => said.push(n.textContent);
    b.run('renderAccountControls(null); uploadedFiles = [{ name: "a.pdf", base64: "A".repeat(999) }]');
    await made[0].fire('click'); await wait(5);
    b.run('materialsEl.value = ""; uploadedFiles = []; restoreScreenAfterSignIn()');
    assert.deepEqual([b.el('materials').value, b.run('uploadedFiles.length')], ['MY NOTES', 0]);
    assert.match(said.join(), /too big to keep/);
  },
  'a CSV that Windows calls an Excel file is accepted': async () => {
    const p = await lesson(), csv = { name: 'Class.CSV', type: 'application/vnd.ms-excel', size: 9 };
    p.ctx.csv = csv; p.run('readFileBase64 = async () => "YQ=="; URL.createObjectURL = b => { globalThis.shown = b.type; return "blob:x"; }; sessionDocs.length = 0');
    await p.run('processFiles([csv])'); assert.deepEqual([...p.run('uploadedFiles.map(f => f.mimeType)')], ['text/csv']);
    p.ctx.Blob = class { constructor(_, o) { this.type = o.type; } };
    await p.run('sendSessionMaterialFile(csv)'); assert.equal(p.run('sessionDocs[0]?.mimeType'), 'text/csv');
    assert.match(p.run('shown'), /^text\/plain/, 'a browser would download a CSV instead of showing it');
    p.run('disconnect(true)');
  },
  'a font or formula host that never answers cannot leave the page blank': () => {
    const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
    const outside = (html.match(/<link[^>]*>/g) || []).filter(l => /rel="stylesheet"/.test(l) && /href="https:/.test(l));
    assert.equal(outside.length, 2);
    for (const l of outside) assert.match(l, /media="print"/);   // a stylesheet for the screen holds back the first paint
    assert.match(html, /<script id="katexJs" async /);   // "defer" holds back DOMContentLoaded, and with it the sign-in controls
  },
  'signing out leaves nothing of that person on the setup screen or in the Ask box': async () => {
    let auth;
    const b = browser({ pokenAuth: { onAuthChange: cb => { auth = cb; } }, addEventListener: (t, f) => { if (t === 'DOMContentLoaded') f(); } });
    b.load('app.js');
    b.el('materials').value = 'typed while signed out';
    auth({ id: 'a' });
    assert.equal(b.el('materials').value, 'typed while signed out', 'signing in clears nothing');
    b.run('customTopic.value = "Cells"; materialsEl.value = "my notes"; uploadedFiles.push({ name: "mine.txt", base64: "YQ==", size: 1 }); sessionStorage.setItem(STORED_SESSION_KEY, "{}"); window.pokenSeedQuestion = { question: "why?" }');
    auth({ id: 'a' }); // a token refresh is the same person
    assert.equal(b.run('materialsEl.value'), 'my notes');
    auth(null);
    assert.equal(b.run('customTopic.value + materialsEl.value + uploadedFiles.length + sessionStorage.getItem(STORED_SESSION_KEY) + window.pokenSeedQuestion'), '0nullnull');
    assert.equal(b.run('startBtn.textContent'), 'Enter a topic'); // not an offer that does nothing
    b.run('lessonAccount = "a"; resumeToken = { v: 1 }; storeSessionForResume()'); // their lesson is still running
    assert.equal(b.run('sessionStorage.getItem(STORED_SESSION_KEY)'), null);
    const l = browser();
    let learnAuth;
    l.ctx.pokenStore = { onAuthChange: cb => { learnAuth = cb; }, listTopics: async () => [] };
    l.load('learn.js');
    learnAuth({ id: 'a' }); l.el('learnFollowupInput').value = 'mine';
    learnAuth({ id: 'b' });
    assert.equal(l.el('learnFollowupInput').value, '');
  },
  'a lesson begun signed out is not stored again once its owner signed in and out': async () => {
    let auth;
    const b = browser({ pokenAuth: { onAuthChange: cb => { auth = cb; } }, addEventListener: (t, f) => { if (t === 'DOMContentLoaded') f(); } });
    b.load('app.js');
    auth(null); auth({ id: 'a' }); auth(null);
    b.run('resumeToken = { v: 1 }; storeSessionForResume()');
    assert.equal(b.run('sessionStorage.getItem(STORED_SESSION_KEY)'), null);
  },
  'another account stops the running explanation, and a question waits for it': async () => {
    let auth, finish, signal, loaded = 0;
    const b = browser(), c = b.ctx;
    c.pokenStore = { onAuthChange: cb => { auth = cb; }, listTopics: async () => [], loadTree: async () => { loaded++; return null; }, searchNodes: async () => [] };
    c.fetch = (url, o) => (signal = o.signal, new Promise((done, fail) => { finish = () => done({ ok: false, status: 500, json: async () => ({}) }); o.signal.addEventListener('abort', () => fail(new Error('stopped'))); }));
    b.load('learn.js');
    auth({ id: 'a' });
    b.el('learnTopic').value = 'Cells'; b.el('learnForm').fire('submit'); await wait(20);
    b.el('learnForm').requestSubmit = () => {};
    const asked = b.run('pokenLearnFromQuestion({ topicId: "t", topicTitle: "Atoms", question: "why?" })'); await wait(250);
    assert.equal(loaded, 0);
    assert.equal(b.el('learnTopicsBtn').disabled, true);
    finish(); await asked; assert.ok(loaded);
    b.el('learnTopic').value = 'Cells'; b.el('learnForm').fire('submit'); await wait(20);
    auth({ id: 'b' });
    assert.ok(signal.aborted);
  },
  'screen share pressed again while the browser asks leaves nothing shared behind': async () => {
    const p = await lesson(), asked = [], stream = () => { const t = track(); return { t, s: streamOf([t], []) }; };
    p.ctx.navigator.mediaDevices.getDisplayMedia = () => new Promise(done => asked.push(done));
    for (let i = 0; i < 3; i++) p.el('screenToggleBtn').click(); // on, off, on
    const made = asked.map(done => { const x = stream(); done(x.s); return x; });
    await wait(50);
    p.run('disconnect(true)');
    assert.equal(made.length, 2);
    assert.ok(made.every(x => x.t.stopped));
  },
  'a held Enter in the topic box is one press': () => {
    const b = browser(); let stopped = 0;
    b.load('learn.js');
    for (const repeat of [false, true, true]) b.el('learnTopic').fire('keydown', { key: 'Enter', repeat, preventDefault: () => stopped++ });
    assert.equal(stopped, 2);
  },
  'a question closed with the × stays closed when an older list arrives': async () => {
    const b = browser(), c = b.ctx, held = [];
    const rows = [{ id: 'q1', topicTitle: 'Cells', question: 'first?' }, { id: 'q2', topicTitle: 'Cells', question: 'second?' }];
    c.pokenAuth = { onAuthChange: cb => { c.auth = cb; } };
    c.pokenStore = { listOpenQuestions: () => new Promise(done => held.push(done)), closeOpenQuestion: async () => true };
    b.load('open-questions.js'); c.auth({ id: 'u' });
    b.el('openQuestionsLink').fire('click'); held[0](rows); await wait(5);
    b.el('openQuestionsLink').fire('click'); // the list is read again, slowly
    const items = () => b.el('questionsList').children[0].children.slice(1);
    await items()[0].children[1].children[2].click();
    held[1](rows); await wait(5);
    assert.equal(items().length, 1);
  },
  'closing the file viewer or a question by keyboard leaves the focus somewhere': async () => {
    const b = browser(), c = b.ctx;
    let focused = '';
    b.load('app.js');
    b.el('docViewer').contains = () => true; b.el('viewMaterialBtn').focus = () => { focused = 'materials'; };
    b.run('closeDocViewer()'); assert.equal(focused, 'materials');
    c.pokenAuth = { onAuthChange: cb => { c.auth = cb; } };
    c.pokenStore = { listOpenQuestions: async () => [{ id: 'q1', topicTitle: 'Cells', question: 'only?' }], closeOpenQuestion: async () => true };
    b.load('open-questions.js'); c.auth({ id: 'u' });
    b.el('openQuestionsLink').fire('click'); await wait(5);
    const x = b.el('questionsList').children[0].children[1].children[1].children[2];
    let was = true;
    b.el('questionsList').querySelectorAll = () => (was ? (was = false, [x]) : []);
    c.document.activeElement = x; b.el('questionsBackBtn').focus = () => { focused = 'back'; };
    await x.click(); assert.equal(focused, 'back');
  },
  'open questions past the two hundredth are said to be there': async () => {
    const b = browser(), c = b.ctx;
    c.pokenAuth = { onAuthChange: cb => { c.auth = cb; } };
    let n = 200;
    c.pokenStore = { listOpenQuestions: async () => Array.from({ length: n }, (_, i) => ({ id: 'q' + i, topicTitle: 'Cells', question: 'why?' })) };
    b.load('open-questions.js'); c.auth({ id: 'u' });
    const shown = async () => { b.el('openQuestionsLink').fire('click'); await wait(5); const [block, note] = b.el('questionsList').children; return [block.children.length - 1, !!note]; };
    assert.deepEqual(await shown(), [200, false]);
    n = 201; assert.deepEqual(await shown(), [200, true]);
  },
  'Learn: a topic is saved in the language it was written in, whatever the list says by then': async () => {
    const b = browser(), c = b.ctx, made = [];
    c.pokenStore = { onAuthChange: cb => { c.auth = cb; }, listTopics: async () => [], createTopic: async t => (made.push(t.language), 't1'), saveNode: async () => true };
    let finish;
    c.fetch = async url => url.includes('explain')
      ? new Response(new ReadableStream({ start(s) { finish = () => { s.enqueue(new TextEncoder().encode('data: {"text":"Cells divide."}\n\ndata: {"done":true}\n\n')); s.close(); }; } }))
      : { ok: false, json: async () => ({}) };
    b.el('learn-screen').style.display = 'block'; b.load('learn.js'); c.auth({ id: 'u' });
    b.el('learnLanguage').value = 'English'; b.el('learnTopic').value = 'Cells'; b.el('learnForm').fire('submit'); await wait(20);
    b.el('learnLanguage').value = 'Spanish'; finish(); await wait(40);
    assert.deepEqual(made, ['English']);
  },
  'setup tips keep rotating after a lesson': async () => {
    const b = browser(); b.load('app.js'); b.el('ambientCanvas').parentElement = b.el('p');
    b.run('showSetup()');
    assert.ok(b.run('proTipInterval'));
    b.run('stopSetupHardware(); ambientViz.stop()');
  },
  'Learn: a save cut off by a sign-out is sent again over itself, one that landed is not': async () => {
    for (const landed of [true, false]) {
    const b = browser(), c = b.ctx, saved = [], held = [];
    c.pokenStore = { onAuthChange: cb => { c.auth = cb; }, listTopics: async () => [], createTopic: async () => 't' + saved.length, saveNode: r => (saved.push({ ...r }), new Promise(done => held.push(done))) };
    c.fetch = async url => url.includes('explain')
      ? new Response('data: {"text":"Cells divide."}\n\ndata: {"done":true}\n\n') : { ok: false, json: async () => ({}) };
    b.el('learn-screen').style.display = 'block'; b.load('learn.js'); c.auth({ id: 'u' });
    b.el('learnTopic').value = 'Cells'; b.el('learnForm').fire('submit'); await wait(40);
    c.auth(null); held.splice(0).forEach(done => done(landed)); await wait(20);
    c.auth({ id: 'u' }); await wait(40);
    assert.deepEqual(saved.map(r => [r.id, r.topic_id]), Array(landed ? 1 : 2).fill([saved[0].id, saved[0].topic_id]));
    held.splice(0).forEach(done => done(true));
    }
  },
  'Learn waits for the chosen file, also when the one before it had just failed': async () => {
    const b = browser(), c = b.ctx, answers = [];
    c.pokenStore = { onAuthChange: cb => { c.auth = cb; }, listTopics: async () => [] };
    c.fetch = () => new Promise(resolve => answers.push(resolve));
    c.URL = { createObjectURL: () => 'blob:x', revokeObjectURL() {} };
    c.setTimeout = (f, ms) => setTimeout(f, ms === 5000 ? 40 : ms); // "Couldn't read that" clears after 5 s
    b.load('learn.js'); c.auth(null);
    const pick = () => { b.el('learnFile').files = [{ name: 'a.pdf', type: 'application/pdf', size: 1000 }]; b.el('learnFile').fire('change'); };
    pick(); assert.equal(b.el('learnGoBtn').disabled, true);
    answers[0]({ ok: false, status: 502, json: async () => ({}) }); await wait(10);
    assert.equal(b.el('learnGoBtn').disabled, false);
    assert.equal(b.el('learnUploadText').textContent, 'The server had a problem. Try again.');
    pick(); await wait(80);
    assert.equal(b.el('learnGoBtn').disabled, true);
    answers[1]({ ok: true, json: async () => ({ text: 'read' }) }); await wait(10);
    assert.equal(b.el('learnGoBtn').disabled, false);
  },
  'Learn: a file that was cut short says so on the page': async () => {
    const b = browser(), c = b.ctx;
    c.pokenStore = { onAuthChange: cb => { c.auth = cb; }, listTopics: async () => [] };
    c.fetch = async () => ({ ok: true, json: async () => ({ text: 'start of the file', truncated: true }) });
    c.URL = { createObjectURL: () => 'blob:x', revokeObjectURL() {} };
    b.load('learn.js'); c.auth(null);
    b.el('learnFile').files = [{ name: 'chapter.pdf', type: 'application/pdf', size: 1000 }];
    await b.el('learnFile').fire('change'); await wait(30);
    assert.match(b.el('learnUploadText').textContent, /start only/);
  },
  'Learn: an explanation that never arrives is given up on, and the next topic starts': async () => {
    const b = browser(), c = b.ctx;
    let asked = 0;
    c.pokenStore = { onAuthChange: cb => { c.auth = cb; }, listTopics: async () => [] };
    c.fetch = (url, init) => (asked++, new Promise((_, no) => init?.signal?.addEventListener('abort', () => no(init.signal.reason))));
    c.setTimeout = (f, ms) => setTimeout(f, ms === 90_000 ? 40 : ms);
    b.load('learn.js'); c.auth(null);
    const go = t => { b.el('learnTopic').value = t; b.el('learnForm').fire('submit'); };
    go('Cells'); await wait(120);
    go('Volcanoes'); await wait(10);
    assert.equal(asked, 2);
  },
  'Learn: a failing save tries each explanation once after sign-in': async () => {
    const b = browser(), c = b.ctx;
    let tries = 0;
    c.pokenStore = { onAuthChange: cb => { c.auth = cb; }, listTopics: async () => [], createTopic: async () => 't1', saveNode: async () => (tries++, false) };
    c.fetch = async url => url.includes('explain')
      ? new Response('data: {"text":"Cells divide."}\n\ndata: {"done":true}\n\n') : { ok: false, json: async () => ({}) };
    
    b.el('learn-screen').style.display = 'block'; b.load('learn.js'); c.auth(null);
    for (const t of ['A', 'B', 'C']) { b.el('learnFollowupInput').value = t; if (t === 'A') { b.el('learnTopic').value = t; b.el('learnForm').fire('submit'); } else b.el('learnFollowup').fire('submit'); await wait(40); }
    c.auth({ id: 'u' }); await wait(60);
    assert.equal(tries, 3);
  },
  'Learn: leaving asks about a mark that failed to save, and does not call a slow save a failed one': async () => {
    const b = browser(), c = b.ctx, asks = [], made = [];
    const make = c.document.createElement; c.document.createElement = t => { const e = make(t); made.push(e); e.querySelectorAll = () => made.filter(m => m.className === 'learn-block'); return e; };
    b.el('learnTree').querySelectorAll = () => made.filter(e => e.dataset.nodeId && e.dataset.mastery);
    let answer = true;
    c.pokenStore = { onAuthChange: cb => { c.auth = cb; }, listTopics: async () => [], createTopic: async () => 't1', saveNode: () => (answer === null ? new Promise(() => {}) : Promise.resolve(answer)) };
    c.pokenConfirm = async o => (asks.push(o.body), false);
    c.fetch = async url => url.includes('explain')
      ? new Response('data: {"text":"Cells divide."}\n\ndata: {"done":true}\n\n') : { ok: false, json: async () => ({}) };
    b.el('learn-screen').style.display = 'block'; b.load('learn.js'); c.auth({ id: 'u' });
    b.el('learnTopic').value = 'Cells'; b.el('learnForm').fire('submit'); await wait(40);
    answer = false;
    b.run('pokenLearnNotes("Cells"); pokenLearnReflection({ gapNodes: [] }, "Cells")'); await wait(30);
    b.el('learnTopicsBtn').fire('click'); await wait(40);
    assert.match(asks[0], /couldn't be saved/);
    answer = null;
    b.el('learnTopicsBtn').fire('click'); await wait(3200);
    assert.match(asks[1], /still being saved/);
  },
  'Learn: an explanation still being written is not stashed as a finished one': async () => {
    const b = browser(), c = b.ctx;
    c.pokenStore = { onAuthChange: cb => { c.auth = cb; }, listTopics: async () => [] };
    c.fetch = async () => new Response(new ReadableStream({ start: s => s.enqueue(new TextEncoder().encode('data: {"text":"HALF"}\n\n')) }));
    b.load('learn.js'); c.auth(null);
    b.el('learnTopic').value = 'Cells'; b.el('learnForm').fire('submit'); await wait(30);
    c.pokenStashForSignIn();
    assert.doesNotMatch(c.sessionStorage.getItem('poken_learn_stash'), /HALF/);
  },
  'Learn: a mastery mark does not bring back a topic deleted elsewhere': async () => {
    const b = browser(), c = b.ctx, topics = new Set();
    let created = 0;
    c.pokenStore = { onAuthChange: cb => { c.auth = cb; }, listTopics: async () => [], createTopic: async t => (created++, topics.add(t.id), t.id),
      saveNode: async n => topics.has(n.topic_id), topicGone: async id => !topics.has(id) };
    c.fetch = async () => new Response('data: {"text":"Cells are small."}\n\ndata: {"done":true}\n\n');
    b.load('learn.js'); c.auth({ id: 'u' });
    b.el('learnTopic').value = 'Cells'; await b.el('learnForm').fire('submit'); await wait(30);
    topics.clear(); b.run('pokenLearnNotes("Cells"); pokenLearnReflection({ gaps: [], gapNodes: [] }, "Cells")'); await wait(30);
    assert.equal(created, 1);
  },
  'Learn: every row says whose it is, so another tab\'s account cannot receive it': async () => {
    const b = browser(), c = b.ctx, rows = [];
    c.pokenStore = { onAuthChange: cb => { c.auth = cb; }, listTopics: async () => [], createTopic: async t => (rows.push(t), t.id), saveNode: async n => (rows.push(n), true) };
    c.fetch = async () => new Response('data: {"text":"Cells are small."}\n\ndata: {"done":true}\n\n');
    b.load('learn.js'); c.auth({ id: 'u' });
    b.el('learnTopic').value = 'Cells'; await b.el('learnForm').fire('submit'); await wait(30);
    assert.deepEqual(rows.map(r => r.user_id), ['u', 'u']);
  },
  'Learn: a topic deleted elsewhere is saved again when it is added to': async () => {
    const b = browser(), c = b.ctx, topics = new Set(), saved = [];
    c.pokenStore = { onAuthChange: cb => { c.auth = cb; }, listTopics: async () => [], createTopic: async t => (topics.add(t.id), t.id),
      saveNode: async n => topics.has(n.topic_id) && (saved.push(n), true), topicGone: async id => !topics.has(id) };
    c.fetch = async () => new Response('data: {"text":"Cells are small."}\n\ndata: {"done":true}\n\n');
    b.load('learn.js'); c.auth({ id: 'u' });
    b.el('learnTopic').value = 'Cells'; await b.el('learnForm').fire('submit'); await wait(30);
    topics.clear(); saved.length = 0;
    b.el('learnFollowupInput').value = 'more'; await b.el('learnFollowup').fire('submit'); await wait(30);
    assert.equal(topics.size, 1);
    assert.deepEqual(saved.map(n => n.kind), ['root', 'ask']);
  },
  'Learn: a topic saved again after being deleted elsewhere does not point at a picture deleted with it': async () => {
    const b = browser(), c = b.ctx, topics = new Set(['t1']), saved = [];
    const row = (id, parent_id, kind, more) => ({ id, parent_id, kind, label: id, question: '', after_block: 0, body: 'Text.', mastery: 'read', ...more });
    c.pokenStore = { onAuthChange: cb => { c.auth = cb; }, listTopics: async () => [{ id: 't1', title: 'Old', language: 'English', updated_at: new Date().toISOString() }],
      loadTree: async () => ({ topic: { title: 'Old', language: 'English' }, nodes: [row('root', null, 'root'), row('pic', 'root', 'visual', { body: '', image_path: 'u/pic.png' })] }),
      diagramUrl: async () => 'blob:pic', createTopic: async t => (topics.add(t.id), t.id),
      saveNode: async n => topics.has(n.topic_id) && (saved.push(n), true), topicGone: async id => !topics.has(id) };
    c.fetch = async () => new Response('data: {"text":"Cells are small."}\n\ndata: {"done":true}\n\n');
    b.el('learn-screen').style.display = 'block'; b.load('learn.js');
    c.auth({ id: 'u' }); await wait(20);
    b.el('learnTopics').children.find(x => x.className === 'learn-topic').children[0].click(); await wait(30);
    topics.clear(); // deleted on another device, its pictures with it
    b.el('learnFollowupInput').value = 'more'; await b.el('learnFollowup').fire('submit'); await wait(30);
    assert.deepEqual(saved.map(n => n.kind), ['root', 'ask']);
    assert.ok(saved.every(n => !n.image_path));
  },
  'Learn: a branch dated before the explanation it grew from is still shown': async () => {
    const b = browser(), c = b.ctx;
    const row = (id, parent_id, kind) => ({ id, parent_id, kind, label: id, question: '', after_block: 0, body: 'Text.', mastery: 'read' });
    c.pokenStore = { onAuthChange: cb => { c.auth = cb; }, listTopics: async () => [{ id: 't1', title: 'Old', language: 'English', updated_at: new Date().toISOString() }],
      loadTree: async () => ({ topic: { title: 'Old', language: 'English' }, nodes: [row('branch', 'root', 'ask'), row('root', null, 'root')] }) };
    b.el('learn-screen').style.display = 'block'; b.load('learn.js');
    c.auth({ id: 'u' }); await wait(20);
    b.el('learnTopics').children.find(x => x.className === 'learn-topic').children[0].click(); await wait(30);
    assert.equal(b.run('pokenLearnIndex("Old").length'), 2);
  },
  'Learn: a topic typed before a sign-out is not written for the guest, nor for who signs in next': async () => {
    for (const saved of [true, false]) {
      const b = browser(), c = b.ctx, rows = []; let release, hold = false;
      c.pokenConfirm = async () => true;
      c.pokenStore = { onAuthChange: cb => { c.auth = cb; }, listTopics: async () => [], createTopic: async t => (rows.push(t.user_id + ': ' + t.title), t.id),
        saveNode: () => (hold ? new Promise(r => { release = () => r(true); }) : Promise.resolve(true)) };
      c.fetch = async () => new Response('data: {"text":"Cells are small."}\n\ndata: {"done":true}\n\n');
      b.el('learn-screen').style.display = 'block'; b.load('learn.js'); c.auth({ id: 'A' });
      b.el('learnTopic').value = 'First'; await b.el('learnForm').fire('submit'); await wait(30);
      hold = true; b.el('learnFollowupInput').value = 'more'; await b.el('learnFollowup').fire('submit'); await wait(30);
      b.el('learnTopic').value = 'PRIVATE of A'; await b.el('learnForm').fire('submit'); await wait(10);
      hold = false;
      if (saved) release();   // the save lands just before the sign-out: no question is asked at all
      c.auth(null); if (!saved) release();
      await wait(60); c.auth({ id: 'B' }); await wait(60);
      assert.deepEqual(rows.filter(r => r.startsWith('B')), [], saved ? 'saved in time' : 'still unsaved');
    }
  },
  'Learn: a saved topic that loads late does not replace a new explanation': async () => {
    const b = browser(), c = b.ctx; let releaseTree, releaseStream, explains = 0;
    c.pokenStore = { onAuthChange: cb => { c.auth = cb; }, listTopics: async () => [{ id: 't1', title: 'Old', language: 'English', updated_at: new Date().toISOString() }],
      loadTree: () => new Promise(r => { releaseTree = () => r({ topic: { title: 'Old', language: 'English' }, nodes: [] }); }), createTopic: async () => 't2', saveNode: async () => true };
    c.fetch = async url => (url.includes('explain') ? (explains++, { ok: true, body: { getReader: () => ({ read: () => new Promise(r => { releaseStream = () => r({ done: true }); }) }) } }) : { ok: false, json: async () => ({}) });
    b.el('learn-screen').style.display = 'block'; b.load('learn.js');
    c.auth({ id: 'u' }); await wait(20);
    b.el('learnTopics').children.find(x => x.className === 'learn-topic').children[0].click();
    b.el('learnTopic').value = 'New';
    await b.el('learnForm').fire('submit'); await wait(20); releaseTree(); await wait(20);
    assert.equal(b.el('learnTopic').value, 'New');
    releaseStream(); await wait(20);
    await b.el('learnForm').fire('submit'); await wait(20);
    assert.equal(explains, 2, 'Learn still works afterwards');
  },
  'open questions are saved again after a failure, and only for the same person': async () => {
    for (const next of ['u', 'someone else', 'nobody, then u']) {
      const b = browser(), c = b.ctx, tried = []; let reset, down = true, id = 'u';
      const from = () => ({ upsert: async rows => { tried.push(...rows.map(r => r.user_id)); return { error: down ? new Error('offline') : null }; } });
      c.pokenAuth = { client: async () => ({ auth: { getSession: async () => ({ data: { session: id ? { user: { id } } : null } }) }, from }), onAuthReset: cb => { reset = cb; }, onAuthChange() {} };
      c.setTimeout = (f, ms) => setTimeout(f, ms === 5_000 ? 30 : ms === 60_000 ? 60 : ms);
      b.load('learn-store.js');
      assert.equal(await c.pokenStore.saveOpenQuestions({ title: 'Cells' }, [{ id: 'q', question: 'Why?', reason: 'wrong' }]), 0);
      down = false; id = next === 'nobody, then u' ? null : next; reset(); await wait(60);
      if (!id) { id = 'u'; reset(); }
      await wait(100);
      assert.deepEqual(tried, next === 'someone else' ? ['u'] : ['u', 'u'], next);
    }
  },
  'Learn: an upload cut off by the server after two minutes is not called no connection': async () => {
    for (const [took, said] of [[121_000, /try a smaller file/], [500, /No connection/]]) {
      const b = browser(), c = b.ctx; let t = 1e12;
      c.Date = class extends Date { static now() { return t; } };
      c.pokenStore = { onAuthChange() {} };
      c.fetch = async () => { t += took; throw new TypeError('Failed to fetch'); };
      b.load('learn.js');
      b.el('learnFile').files = [{ name: 'deck.pdf', type: 'application/pdf', size: 1000 }];
      await b.el('learnFile').fire('change'); await wait(10);
      assert.match(b.el('learnUploadText').textContent, said);
    }
  },
  'a retried save does not repeat a question saved meanwhile': async () => {
    const b = browser(), c = b.ctx, stored = []; let down = true;
    const query = { select: () => query, eq: () => query, is: async () => ({ data: stored.map(question => ({ question })) }),
      upsert: async rows => (down ? { error: new Error('offline') } : (stored.push(...rows.map(r => r.question)), {})) };
    c.pokenAuth = { client: async () => ({ auth: { getSession: async () => ({ data: { session: { user: { id: 'u' } } } }) }, from: () => query }), onAuthReset() {} };
    c.setTimeout = (f, ms) => setTimeout(f, ms === 5_000 ? 30 : ms);
    b.load('learn-store.js');
    await c.pokenStore.saveOpenQuestions({ title: 'Cells' }, [{ id: 'q1', question: 'Why?', reason: 'wrong' }]);
    assert.deepEqual([...c.pokenQuestionsPending], ['u']);
    down = false; await c.pokenStore.saveOpenQuestions({ title: 'Cells' }, [{ id: 'q2', question: 'Why?', reason: 'wrong' }]);
    assert.deepEqual([...c.pokenQuestionsPending], ['u'], 'the first lesson is still waiting');
    await wait(100);
    assert.deepEqual([stored, [...c.pokenQuestionsPending]], [['Why?'], []]);
  },
  'the not-saved notice lasts until each lesson has its answer, for its own account': async () => {
    const b = browser(), c = b.ctx, held = {}; let user = 'a', reset;
    const query = { select: () => query, eq: () => query, is: async () => ({ data: [] }),
      upsert: ([row]) => (held[row.question] ? new Promise(done => { held[row.question] = done; }) : (held[row.question] = true, Promise.resolve({ error: new Error('offline') }))) };
    c.pokenAuth = { client: async () => ({ auth: { getSession: async () => ({ data: { session: { user: { id: user } } } }) }, from: () => query }), onAuthReset: f => { reset = f; } };
    c.setTimeout = (f, ms) => setTimeout(f, ms === 5_000 ? 30 : ms);
    b.load('learn-store.js');
    const lose = question => c.pokenStore.saveOpenQuestions({ title: 'Cells' }, [{ id: question, question, reason: 'wrong' }]);
    await lose('A?'); await wait(100);
    assert.deepEqual([...c.pokenQuestionsPending], ['a'], 'a retry on its way is not a save');
    const answerA = held['A?'];
    user = 'b'; reset(); await lose('B?'); await wait(100);
    answerA({}); await wait(10);
    assert.deepEqual([...c.pokenQuestionsPending], ['b'], 'another lesson saving does not clear this one');
    held['B?']({ error: new Error('offline') }); await wait(10);
    assert.deepEqual([...c.pokenQuestionsPending], ['b'], 'a failed retry keeps the notice');
  },
  'Learn: a tree left while its topic is being made leaves no empty topic behind': async () => {
    const b = browser(), c = b.ctx, topics = new Set(); let made;
    c.pokenStore = { onAuthChange: cb => { c.auth = cb; }, listTopics: async () => [], saveNode: async () => true, deleteTopic: async id => topics.delete(id),
      createTopic: t => new Promise(r => { made = () => { topics.add(t.id); r(t.id); }; }) };
    c.fetch = async () => new Response('data: {"text":"Cells are small."}\n\ndata: {"done":true}\n\n');
    b.load('learn.js'); c.auth({ id: 'u' });
    b.el('learnTopic').value = 'Cells'; await b.el('learnForm').fire('submit'); await wait(30);
    c.auth({ id: 'v' }); made(); await wait(30);
    assert.equal(topics.size, 0);
  },
  'Learn: a question with no saved topic opens the one of the same name, if it is in its language and not empty': async () => {
   for (const [language, body, opens] of [['English', 'Cells divide.', true], ['French', 'Cells divide.', false], ['English', null, false]]) {
    const b = browser(), c = b.ctx, asked = [], opened = [];
    c.pokenStore = { onAuthChange: cb => { c.auth = cb; }, listTopics: async () => [{ id: 't1', title: 'Cells', language: 'English', updated_at: new Date().toISOString() }],
      searchNodes: async () => [], loadTree: async id => (opened.push(id), { topic: { title: 'Cells', language: 'English' }, nodes: body ? [{ id: 'n', parent_id: null, kind: 'root', label: 'Cells', body, question: '', after_block: 0, mastery: 'read' }] : [] }) };
    b.el('learnForm').requestSubmit = () => asked.push('new');
    b.load('learn.js'); c.auth({ id: 'u' });
    await c.pokenLearnFromQuestion({ topicId: null, topicTitle: 'cells ', question: 'Zebra?', language });
    assert.deepEqual(asked, opens ? [] : ['new'], language + body);
    if (opens) assert.deepEqual(opened, ['t1']);
   }
  },
  'open questions are saved even when the sign-in could not be read at first': async () => {
    const b = browser(), c = b.ctx, saved = []; let auth, down = true;
    const query = { select: () => query, order: () => query, limit: () => query, is: () => query, upsert: async rows => { saved.push(...rows.map(r => r.question)); return {}; }, then: ok => ok({ data: [] }) };
    c.crypto = { randomUUID: () => 'q1' };
    c.pokenAuth = { client: async () => ({ auth: { getSession: async () => (down ? { error: new Error('offline') } : { data: { session: { user: { id: 'u' } } } }) }, from: () => query }), onAuthReset() {}, onAuthChange: cb => { auth = cb; } };
    c.setTimeout = (f, ms) => setTimeout(f, ms === 5_000 ? 30 : ms);
    b.load('learn-store.js'); b.load('open-questions.js'); auth({ id: 'u' });
    await c.pokenSaveOpenQuestions({ title: 'Cells' }, { openQuestions: [{ question: 'Why?', reason: 'wrong' }] });
    down = false; await wait(80);
    assert.deepEqual(saved, ['Why?']);
  },
  '"Are you still there?" takes the keyboard and gives it back': async () => {
    const p = await lesson(), at = [];
    for (const id of ['chatInput', 'timeoutStayBtn']) p.el(id).focus = () => at.push(id);
    p.run('document.activeElement = document.getElementById("chatInput"); showTimeoutModal(); hideTimeoutModal();');
    assert.deepEqual(at, ['timeoutStayBtn', 'chatInput']);
    p.run('disconnect(true)');
  },
  'one failed read of the open questions does not save them twice': async () => {
    const b = browser(), c = b.ctx, saved = []; let auth, reads = 0;
    const row = { id: 'q0', topic_id: 't', topic_title: 'Cells', question: 'Why?', reason: 'wrong', created_at: '2026-01-01' };
    const query = { select: () => query, order: () => query, limit: () => query, is: () => query, upsert: async rows => { saved.push(...rows.map(r => r.question)); return {}; }, then: ok => ok(reads++ ? { data: [row] } : { error: new Error('offline') }) };
    c.crypto = { randomUUID: () => 'q1' };
    c.pokenAuth = { client: async () => ({ auth: { getSession: async () => ({ data: { session: { user: { id: 'u' } } } }) }, from: () => query }), onAuthReset() {}, onAuthChange: cb => { auth = cb; } };
    b.load('learn-store.js'); b.load('open-questions.js'); auth({ id: 'u' });
    await c.pokenSaveOpenQuestions({ title: 'Cells' }, { openQuestions: [{ question: 'Why?', reason: 'wrong' }, { question: 'How?', reason: 'wrong' }] });
    assert.deepEqual(saved, ['How?']);
  },
  'open questions are not saved for whoever signs in while they are being compared': async () => {
    const b = browser(), c = b.ctx, saved = [], heard = []; let who; const auth = u => { who = u.id; heard.forEach(f => f(u)); };
    const query = { select: () => query, order: () => query, limit: () => query, is: () => query, upsert: async rows => { saved.push(...rows.map(r => r.question)); return {}; }, then: ok => { auth({ id: 'b' }); ok({ data: [] }); } };
    c.crypto = { randomUUID: () => 'q1' };
    c.pokenAuth = { client: async () => ({ auth: { getSession: async () => ({ data: { session: { user: { id: who } } } }) }, from: () => query }), onAuthReset: f => heard.push(f), onAuthChange: f => heard.push(f) };
    b.load('learn-store.js'); b.load('open-questions.js'); auth({ id: 'a' });
    await c.pokenSaveOpenQuestions({ title: 'Cells' }, { openQuestions: [{ question: 'Why?', reason: 'wrong' }] });
    assert.deepEqual(saved, []);
  },
  'open questions that failed to load are not reported as none': async () => {
    const b = browser(), c = b.ctx; let auth;
    const query = { select: () => query, order: () => query, limit: () => query, is: () => query, then: (ok, no) => Promise.resolve({ error: new Error('offline') }).then(ok, no) };
    c.pokenAuth = { client: async () => ({ auth: { getSession: async () => ({ data: { session: { user: { id: 'u' } } } }) }, from: () => query }), onAuthReset() {}, onAuthChange: cb => { auth = cb; } };
    b.load('learn-store.js'); b.load('open-questions.js');
    auth({ id: 'u' }); await b.el('openQuestionsLink').fire('click'); await wait(30);
    const shown = b.el('questionsList').children.map(e => e.textContent).join(' ');
    assert.match(shown, /Couldn't load/);
  },
  'in a narrow window the board closes the side panels, and gives them back': async () => {
    const p = await lesson();
    p.run('window.innerWidth = 360'); await p.el('wbToggleBtn').fire('click');
    assert.equal(p.run('transcriptCollapsed && coachingCollapsed'), true);
    await p.el('wbToggleBtn').fire('click');
    assert.equal(p.run('transcriptCollapsed || coachingCollapsed'), false);
    p.run('disconnect(true)');
  },
  'large text wraps the Learn box, and the pen colours work from the keyboard': async () => {
    assert.match(fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8'), /\.learn-form \{[^}]*flex-wrap: wrap;/);
    assert.match(fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8'), /wbSwatches\.forEach\(swatch => \{\s*keyboardButton\(swatch\)/);
  },
  'large text does not push a student choice under the next column': async () => {
    assert.match(fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8'), /\.persona-grid \{[^}]*auto-fit/);
  },
  'repeated network drops never end a lesson': async () => {
    const p = await lesson();
    p.type('flaky wifi'); await until('token', () => p.run('!!resumeToken'));
    for (let i = 1; i <= 4; i++) {
      p.sockets.at(-1).terminate();
      await until(`reconnect ${i}`, () => p.sockets.length === i + 1 && p.sockets[i].got.some(m => m.type === 'session_ready'));
      await wait(50);
    }
    p.run('disconnect(true)');
  },
  'a Gemini that closes a session and then refuses the reopen, over and over, is given up on': async () => {
    const p = await lesson();
    p.type('outage lesson'); await until('token', () => p.run('!!resumeToken'));
    const from = live.length;
    let done = false, refuse = false;
    cfg.refuse = () => { const r = refuse; refuse = false; return r; };
    const killer = setInterval(() => { for (const e of live.slice(from - 1)) if (e.got.length && e.socket.readyState === 1) { refuse = true; e.socket.close(1011, 'outage'); } }, 30);
    try {
      await until('the page to stop', () => p.run('ws') === null, 20_000);
      done = true;
    } finally { clearInterval(killer); delete cfg.refuse; if (!done) p.run('disconnect(true)'); }
    assert.ok(live.length - from < 5, `${live.length - from} more Gemini sessions`);
    p.run('clearTimeout(setupTimer)');
  },
  'a linked page is still with the student in the next Gemini session, once': async () => {
    const get = http.get;
    const site = http.createServer((_q, r) => { r.setHeader('content-type', 'text/plain'); r.end('the page says 5-10 mg/L'); });
    await new Promise(r => site.listen(0, '127.0.0.1', r));
    http.get = (u, o, cb) => (u.hostname === 'page.test' ? get.call(http, `http://127.0.0.1:${site.address().port}/`, cb) : get.call(http, u, o, cb));
    try {
      const p = await lesson();
      p.type('read http://page.test/a'); await until('the page', () => p.run('materialsContext').includes('the page says'));
      p.type('again http://page.test/a'); await wait(200);
      assert.equal(p.run('materialsContext').split('the page says').length, 2);
      p.run('disconnect(true)'); p.run('clearTimeout(setupTimer)');
    } finally { http.get = get; site.close(); }
  },
  'a Gemini that accepts and then closes every session is given up on': async () => {
    const p = await lesson();
    p.type('quota lesson'); await until('token', () => p.run('!!resumeToken'));
    const from = live.length;
    let done = false;
    // Close each session as soon as it has been set up.
    const killer = setInterval(() => { for (const e of live.slice(from - 1)) if (e.got.length && e.socket.readyState === 1) e.socket.close(1011, 'quota'); }, 30);
    try {
      await until('the page to stop', () => p.run('ws') === null, 20_000);
      done = true;
    } finally { clearInterval(killer); if (!done) p.run('disconnect(true)'); }
    assert.ok(live.length - from < 20, `${live.length - from} Gemini sessions`);
    p.run('clearTimeout(setupTimer)');
  },
  'keyboard: a confirm question keeps Tab to itself, hidden things take no focus, Escape closes the viewer': async () => {
    const p = page(port), behind = p.el('session-screen'), idle = p.el('timeoutModal');
    p.ctx.document.body.children.push(behind, idle, p.el('pokenConfirm'));
    const answer = p.ctx.pokenConfirm();
    assert.deepEqual([behind.inert, !!idle.inert, !!p.el('pokenConfirm').inert], [true, false, false]);
    await p.el('pokenConfirmCancel').click(); await answer;
    assert.equal(behind.inert, false, 'the page works again');
    p.run("applyPanelWidth(document.getElementById('transcriptPanel'), null, null, true, 300)");
    assert.equal(p.el('transcriptPanel').inert, true);
    p.el('docViewer').hidden = false;
    // one at a time: another keydown listener starts a tone, and the stub has no audio
    for (const f of p.ctx.document.listeners.keydown) try { f({ key: 'Escape', preventDefault() {}, stopPropagation() {} }); } catch {}
    assert.equal(p.el('docViewer').hidden, true);
    const said = {};
    p.ctx.swatch = { classList: { toggle() {} }, setAttribute: (k, v) => { said[k] = v; } };
    p.run("wbSwatches.push(swatch); selectWbColor('#000', swatch, 'transparent')");
    assert.equal(said['aria-pressed'], true);
    const modal = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8').match(/<div id="timeoutModal"[^>]*>/)[0];
    assert.ok(!modal.includes('aria-live'), 'the countdown is not read out every second');
  },
  'words: the viewer makes no claim about reading, and setup still says why a lesson did not start': async () => {
    const p = page(port);
    p.run("openDocViewer({ name: 'a.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', url: 'blob:x' })");
    assert.equal(p.run('docViewerBody.textContent'), 'No preview for this file type.');
    p.run('showSetup = () => {}');   // the stub cannot draw the setup screen
    const real = p.ctx.setTimeout;
    p.ctx.setTimeout = (f, ms) => real(f, ms === 4000 ? 0 : ms);   // the four seconds the error stays on the lesson screen
    p.run("lastError = 'Could not start.'; disconnect()");
    await wait(50);
    // The toast is inside the lesson screen, which is hidden by now.
    assert.deepEqual([p.run('setupError.textContent'), p.run('setupError.hidden')], ['Could not start.', false]);
    const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
    const at = html.indexOf('id="setupError"');
    assert.ok(at > html.indexOf('id="setup-screen"') && at < html.indexOf('id="session-screen"'), 'on the setup screen');
    p.run('clearTimeout(setupTimer); clearInterval(proTipInterval)');
  },
  'tablet: the board gets the width when upright, and a tablet made small keeps the app': async () => {
    const p = page(port);
    p.ctx.innerWidth = 820; p.ctx.window.innerWidth = 820;
    await p.el('wbToggleBtn').click();
    assert.deepEqual(p.run('[transcriptCollapsed, coachingCollapsed]').join(), 'true,true');
    const had = () => p.run('document.body.classList.contains("had-room")');
    p.run('document.body.classList.remove("had-room")');
    p.ctx.getComputedStyle = () => ({ display: 'flex' }); p.run('noteRoom()'); assert.equal(had(), false);   // a phone
    p.ctx.getComputedStyle = () => ({ display: 'none' }); p.run('noteRoom()'); assert.equal(had(), true);
    p.ctx.getComputedStyle = () => ({ display: 'flex' }); p.run('noteRoom()'); assert.equal(had(), true);    // made small
    const css = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
    const gate = css.slice(css.indexOf('@media (pointer: coarse) and (max-width: 600px), (pointer: coarse) and (max-height: 500px)')).split('#mobile-block .pk-blob')[0];
    assert.equal(gate.match(/body:not\(\.had-room\) >/g)?.length, 2);
    assert.match(css, /#landing-screen \{[^}]*justify-content: center; justify-content: safe center; overflow: hidden auto/);   // a short page with large text
  },
  'full-screen board: a question is seen and takes the focus, and the panels go back as they were': async () => {
    const p = page(port), stay = p.el('timeoutStayBtn');
    let focused = 0;
    p.ctx.document.fullscreenElement = p.el('session-screen');
    p.ctx.document.exitFullscreen = async () => { p.ctx.document.fullscreenElement = null; };
    stay.focus = () => { if (!p.ctx.document.fullscreenElement) focused++; };   // under the board it cannot
    p.run('showTimeoutModal()'); await wait(20);
    assert.equal(p.ctx.document.fullscreenElement, null, 'the board is left');
    assert.ok(focused, 'and the button takes the focus');
    p.run('hideTimeoutModal(); transcriptCollapsed = coachingCollapsed = true; wbCssFullscreen = true; syncWbFullscreenUi(); wbCssFullscreen = false; syncWbFullscreenUi()');
    assert.equal(p.run('[transcriptCollapsed, coachingCollapsed]').join(), 'true,true');
  },
  'the file viewer comes back on screen when the window gets narrower': async () => {
    const p = page(port);
    const v = p.el('docViewer');
    Object.assign(v, { hidden: false, offsetWidth: 420, offsetHeight: 520 });
    Object.assign(v.style, { left: '736px', top: '72px' });
    p.ctx.innerWidth = 820; p.ctx.innerHeight = 1180;
    p.run('keepDocViewerOnScreen()');
    assert.equal(v.style.left + ' ' + v.style.top, '384px 72px');
  },
  'a lesson that ends under "Leave this lesson?" takes the question with it': async () => {
    const p = await lesson();
    p.el('chatInput').value = 'cells are small'; p.run('sendChatMessage()'); await wait(50);
    const open = () => p.run("document.getElementById('pokenConfirm').classList.contains('visible')");
    p.el('sessionBackBtn').click(); await wait(20);
    assert.equal(open(), true);
    p.run('disconnect(true)'); await wait(20);
    assert.equal(open(), false);
    // Asked while a failed lesson waits to go back to the setup.
    p.el('sessionBackBtn').click(); await wait(20);
    assert.equal(open(), true);
    p.run('ambientViz = { start() {}, stop() {} }; showSetup(); stopSetupHardware()'); await wait(20);
    assert.equal(open(), false);
  },
  'a resumed lesson, with nothing on screen yet, still asks before Back throws it away': async () => {
    const p = await lesson();
    p.run("resumeToken = { v: 1, logTail: [{ role: 'teacher', text: 'cells are small' }] }");
    p.el('sessionBackBtn').click(); await wait(20);
    assert.equal(p.run("document.getElementById('pokenConfirm').classList.contains('visible')"), true);
    p.run('disconnect(true)'); await wait(20);
  },
  'composing with an input method and scrolling count as being there': async () => {
    const on = {}, b = browser({ addEventListener: (t, f) => (on[t] ||= []).push(f) });
    b.load('app.js');
    for (const t of ['input', 'wheel']) {
      b.run('lastActivityTimestamp = 0'); (on[t] || []).forEach(f => f({}));
      assert.ok(b.run('lastActivityTimestamp') > 0, t);
    }
  },
  'the debug log is laid out after the setup screen, not over it': async () => {
    const css = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8').match(/^    #debugPanel \{[^}]*\}/m)[0];
    assert.doesNotMatch(css, /position: (fixed|absolute)/);
  },
  'a chat draft stays in the lesson it was typed in': async () => {
    const p = await lesson();
    p.el('chatInput').value = 'never sent';
    p.run('disconnect(true); connect()'); await wait(50);
    assert.equal(p.el('chatInput').value, '');
    p.run('disconnect(true)');
  },
  'an Escape that only cancels an input method closes neither the file viewer nor a question': async () => {
    const p = await lesson(); p.run('_startupPlayed = true');   // the first key press plays a sound
    const esc = extra => p.ctx.document.fire('keydown', { key: 'Escape', target: { tagName: 'INPUT' }, ...extra });
    p.el('docViewer').hidden = false;
    const answer = p.ctx.pokenConfirm(); let answered = false; answer.then(() => { answered = true; });
    await esc({ isComposing: true }); await esc({ keyCode: 229 }); await wait(20);
    assert.deepEqual([p.el('docViewer').hidden, answered], [false, false]);
    await esc({}); await wait(20);
    assert.equal(answered, true);
    p.run('disconnect(true)');
  },
  'the file viewer stops above the lesson buttons on a laptop, and a notice is drawn over it': async () => {
    const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
    const rule = sel => html.match(new RegExp('^    \\.' + sel + ' \\{[^}]*\\}', 'm'))[0];
    assert.match(rule('doc-viewer'), /height: min\(520px, calc\(100vh - 180px\)\)/);
    assert.ok(+rule('session-toast').match(/z-index: (\d+)/)[1] > +rule('doc-viewer').match(/z-index: (\d+)/)[1]);
  },
  'a teacher rereading the transcript is left there, and one at the end keeps following': async () => {
    const p = page(port), body = p.el('transcriptBody'), say = () => p.run("appendToEntry(addTranscriptEntry('Student', 'student'), 'why?', {})");
    Object.assign(body, { scrollHeight: 1000, clientHeight: 400, scrollTop: 100 }); body.fire('scroll');
    say(); assert.equal(body.scrollTop, 100);
    body.scrollTop = 600; body.fire('scroll');
    body.clientHeight = 200;   // the board opens: no scroll, and the end is further away
    say(); assert.equal(body.scrollTop, 1000);
    // Only the teacher scrolls it: not the browser, when the panel changes size.
    const css = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8').match(/^    \.transcript-body \{[^}]*\}/m)[0];
    assert.match(css, /overflow-anchor: none/); assert.doesNotMatch(css, /scroll-behavior/);
  },
  'a refusal outlives a dropped connection, not its lesson, and a long name wraps': async () => {
    const p = await lesson();
    const shown = () => p.run('sessionToast.textContent');
    p.run("showProblem('budget was refused.'); materialAnalysesInFlight = 1; sessionDocs.push({ name: 'pic.png', url: 'blob:x', reading: true }); resetMaterialAnalyses(true)");
    assert.match(shown(), /budget was refused\..*pic\.png/);
    p.run("sessionToast.classList.add('visible'); disconnect(true)");   // the stub keeps classList apart from className
    assert.equal(p.run("sessionToast.classList.contains('visible')"), false);
    const css = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8').match(/^    \.session-toast \{[^}]*\}/m)[0];
    assert.match(css, /overflow-wrap: anywhere/);
  },
  'words that arrive just after a line closed are kept on it, and tidying does not undo them': async () => {
    const p = await lesson(), body = p.el('transcriptBody');
    body.children.length = 0;
    Object.defineProperty(body, 'lastElementChild', { get: () => body.children.at(-1) });
    const feed = m => p.run(`ws.onmessage({ data: ${JSON.stringify(JSON.stringify(m))} })`);
    const lines = () => body.children.map(e => e.children[1].textContent);
    let answer; p.run('requestTranscriptCleanup = () => new Promise(r => { globalThis.tidy = r; })');
    await feed({ type: 'transcript', text: 'Is it green?' }); await feed({ type: 'turn_complete' });
    await feed({ type: 'transcript', text: 'WAIT, why?' });
    p.run("tidy('Is it green?')"); await wait(10);
    assert.deepEqual(lines(), ['Is it green? WAIT, why?']);
    await feed({ type: 'turn_complete' }); await wait(700);
    await feed({ type: 'teacher_transcript', text: 'Leaves use light ' });
    p.run('lastTeacherFinalizedAt = Date.now(); currentTeacherEntry = null');   // the pause was noticed
    await feed({ type: 'teacher_transcript', text: 'and water.' });
    assert.equal(lines()[1], 'Leaves use light and water.');
    await wait(700);   // typed while speaking: the end of the speech is not put on the typed line
    await feed({ type: 'teacher_transcript', text: 'And also ' }); p.el('chatInput').value = '6 CO2'; p.run('sendChatMessage()');
    await feed({ type: 'transcript', text: 'Oh!' }); await feed({ type: 'teacher_transcript', text: 'air.' });
    assert.deepEqual(lines().slice(2), ['And also air.', '6 CO2', 'Oh!']);
    // The next lesson: the pause is noticed before any of the first words have come back.
    body.children.length = 0; p.run('lastTeacherFinalizedAt = 0; currentTeacherEntry = null; endTeacherTurn()');
    await feed({ type: 'teacher_transcript', text: 'Hello.' });
    assert.deepEqual(lines(), ['Hello.']);
    p.run('disconnect(true)');
  },
  'late words of a reply reopen its line only while nothing has come after it': async () => {
    const p = await lesson(), body = p.el('transcriptBody');
    Object.defineProperty(body, 'lastElementChild', { get: () => body.children.at(-1) });
    const feed = m => p.run(`ws.onmessage({ data: ${JSON.stringify(JSON.stringify(m))} })`);
    const lines = () => body.children.map(e => e.children[1].textContent);
    const student = text => feed({ type: 'transcript', text }), over = () => feed({ type: 'turn_complete' });
    p.run('requestTranscriptCleanup = async (e, t) => t');
    body.children.length = 0;
    await student('One '); await over(); await student('two '); await wait(700); await student('three.');
    assert.equal(lines().length, 1); // reopened
    await over(); await wait(700); await over(); await student('New.');
    assert.equal(lines().length, 2); // an empty turn does not bring the old line back
    await over(); await feed({ type: 'teacher_transcript', text: 'Me.' }); await student('Late.'); await wait(700); await student('Next.');
    assert.equal(lines().length, 4);
    p.run('disconnect(true)');
  },
  'a file that never finishes reading, or finishes too late, goes nowhere': async () => {
    const p = await lesson();
    p.ctx.FileReader = class { readAsDataURL() {} abort() { this.onabort(); } };
    const timer = p.ctx.setTimeout; p.ctx.setTimeout = (f, ms) => (ms === 120_000 ? timer(f, 0) : timer(f, ms));
    assert.equal(await Promise.race([p.run('readFileBase64({})'), wait(500).then(() => 'still reading')]), '');
    p.run('var release; readFileBase64 = () => new Promise(r => { release = r; }); uploadedFiles = []');
    const picked = p.run("processFiles([{ name: 'old.txt', size: 2, type: 'text/plain' }])");
    p.run('uploadedFiles = []'); p.run('release("aGk=")'); await picked;
    assert.equal(p.run('uploadedFiles.length'), 0); // the new topic does not get it
    const sent = p.run("sendSessionMaterialFile({ name: 'late.txt', size: 2, type: 'text/plain' })");
    p.run('disconnect(true); sessionToast.textContent = ""; problemUntil = 0'); p.run('release("aGk=")'); await sent;
    assert.equal(p.run('sessionToast.textContent'), '');
  },
  'a typed line the server did not take is marked in the transcript': async () => {
    const p = await lesson(), body = p.el('transcriptBody');
    body.children.length = 0;
    for (const t of ['one', 'two', 'two']) { p.el('chatInput').value = t; p.run('sendChatMessage()'); }
    for (const line of body.children) for (const c of line.children) c.textContent = `«${c.textContent}»`;   // the browser's translator
    p.run(`ws.onmessage({ data: ${JSON.stringify(JSON.stringify({ type: 'notice', message: 'That message was not sent.', refused: 'two' }))} })`); await wait(20);
    assert.deepEqual(body.children.slice(0, 3).map(e => e.children[0].textContent), ['«You (typed)»', '«You (typed)»', 'You (typed, not sent)']);
    p.run('disconnect(true)');
    assert.equal(fs.readFileSync(new URL('../api/server.ts', import.meta.url), 'utf8').match(/was not sent\.[^\n]*refused: clip\((parsed|msg)\.text/g).length, 2);
  },
  async 'pieces of a sentence that trail after the next speaker starts stay on one line'() {
    const p = await lesson();
    const hear = text => p.gem.say({ inputTranscription: { text } });
    const answer = text => p.gem.say({ outputTranscription: { text } });
    const lines = who => p.el('transcriptBody').children.filter(e => e.children[0].textContent === who).map(e => e.children[1].textContent);
    p.run('ws.send(new Uint8Array(640))'); await wait(100);
    hear('What is'); await wait(150); answer(' Well'); await wait(400); hear(' pho'); await wait(400); hear('tosynthesis'); await wait(100);
    assert.deepEqual(lines('You'), ['What is photosynthesis'], JSON.stringify([got(p, 'teacher_transcript'), p.el('transcriptBody').children.map(e => e.children.map(c => c.textContent))]));
    await wait(700); hear(' And'); await wait(400); answer(' chloro'); await wait(400); answer('phyll'); await wait(100);
    assert.match(lines('Student')[0], /chlorophyll/);
    p.run('disconnect()');
  },
  'a lesson stored for Resume is offered to its owner, not to another account that arrived with the page': async () => {
   for (const [who, shown] of [['A', 'block'], ['B', 'none']]) {
    const on = []; const b = browser({ addEventListener: (t, f) => { if (t === 'DOMContentLoaded') on.push(f); } }); const c = b.ctx;
    c.pokenAuth = { onAuthChange: cb => { c.auth = cb; } };
    c.sessionStorage.setItem('poken_session', JSON.stringify({ token: { v: 1 }, owner: 'A', settings: { topic: 'Cells' }, savedAt: Date.now() }));
    b.load('app.js'); on.forEach(f => f());
    c.auth({ id: who }); assert.equal(b.el('resumeSessionBtn').style.display, shown);
    assert.equal(!!b.run('loadStoredSession()'), who === 'A');
   }
  },
  'a lesson begun signed out is not saved for the second account to sign in during it': async () => {
    const b = browser(); const c = b.ctx; let saved = 0;
    c.pokenStore = { listOpenQuestions: async () => [], saveOpenQuestions: async () => ++saved };
    c.pokenAuth = { onAuthChange: cb => { c.auth = cb; } };
    b.load('open-questions.js');
    c.auth(null); c.pokenLessonStarts(); c.auth({ id: 'A' }); c.auth({ id: 'B' });
    await c.pokenSaveOpenQuestions({ title: 'Cells' }, { openQuestions: [{ question: 'Why?' }] });
    assert.equal(saved, 0);
  },
  'notes typed in setup survive signing in from another screen': async () => {
    const open = (store) => { const on = {}; const b = browser({ addEventListener: (t, f) => (on[t] ||= []).push(f) }); if (store) b.ctx.sessionStorage = store; b.load('app.js'); return { b, fire: (t) => (on[t] || []).forEach(f => f({})) }; };
    const first = open();
    first.b.el('materials').value = 'my notes';
    first.b.ctx.sessionStorage.setItem('poken_return', '{}'); first.fire('pagehide');
    for (const [screen, notes] of [[null, ''], ['landing', 'my notes']]) {   // null: back after more than ten minutes
      const back = open(first.b.ctx.sessionStorage); back.b.ctx.window.pokenAuth = { takeReturn: () => screen, onAuthChange() {} }; back.fire('DOMContentLoaded');
      assert.equal(back.b.el('materials').value, notes);
    }
  },
  'a connection that goes silent without closing is noticed, and the line typed into it arrives': async () => {
    const real = globalThis.setInterval;
    globalThis.setInterval = (f, ms) => real(f, ms === 10_000 ? 50 : ms);   // the server's ping
    let p;
    try {
      p = await lesson(p => {
        const later = p.ctx.setTimeout; p.ctx.setTimeout = (f, ms) => later(f, ms === 25_000 ? 400 : ms);
      });
    } finally { globalThis.setInterval = real; }
    p.type('hi'); await until('token', () => p.run('!!resumeToken'));
    await wait(600);   // longer than the silence allowed: the pings keep it
    assert.equal(p.sockets.length, 1);
    p.sockets[0].onmessage = null;   // nothing more arrives, and no close event
    p.type('TYPEDINTOSILENCE');
    await until('a new connection', () => p.sockets.length > 1 && !p.run('handoverInProgress'));
    await until('the typed line', () => JSON.stringify(live.at(-1).got).includes('TYPEDINTOSILENCE'));
    p.run('disconnect(true)');
  },
  'a handover whose new connection hangs is given its own end and tried again': async () => {
    const p = await droppable({ open: 100 });
    p.net.state = 'hang'; p.run('beginClientHandover(null, "test")');
    await until('a second try', () => p.sockets.length > 2);
    p.net.state = 'up';
    await until('the lesson back', () => !p.run('handoverInProgress'));
    p.run('disconnect(true)');
  },
  'End pressed while the network is down gets the reflection once it is back': async () => {
    const p = await droppable();
    p.net.state = 'down'; p.sockets[0].terminate();
    await until('a few tries', () => p.sockets.length > 5);
    await p.el('stopBtn').click();
    await until('a few more', () => p.sockets.length > 8);
    p.net.state = 'up';
    await until('the reflection', () => got(p, 'reflection').length);
    p.run('disconnect(true)');
  },
  'signing out during a drop ends the lesson rather than reconnect it, and the network coming back does nothing': async () => {
    for (const whileRetrying of [true, false]) {
      let auth;
      const p = page(port); cfg.openDelay = 100;
      p.ctx.pokenAuth = { onAuthChange: f => { auth = f; } };
      p.fire('DOMContentLoaded');
      auth({ id: 'a' });
      await p.run('connect()'); await until('lesson', () => p.run('sessionReady'));
      p.run(`wsSend(JSON.stringify({ type: 'text_input', text: 'hi' }))`); await until('token', () => p.run('!!resumeToken'));
      p.net.state = 'down';
      if (whileRetrying) { p.sockets[0].terminate(); await until('retrying', () => p.run('handoverInProgress')); auth(null); }
      else { auth(null); p.sockets[0].terminate(); await until('ended', () => p.run('ws === null')); }
      assert.equal(p.run('ws'), null);
      assert.equal(p.run('resumeToken || resumeRetryTimer || loadStoredSession()'), null);
      p.net.state = 'up'; auth({ id: 'b' }); p.fire('online');
      await wait(100);
      assert.equal(p.sockets.length, 1);
      p.run('clearTimeout(setupTimer)');
    }
  },
  'a second drop long after the first still gets the reflection': async () => {
    const p = await droppable();
    let skew = 0; p.ctx.skew = () => skew;
    p.run('{ const real = Date.now; Date.now = () => real() + skew(); }');
    p.net.state = 'down'; p.sockets[0].terminate();
    await until('retrying', () => p.sockets.length > 2);
    p.run('awaitingReflection = true');   // End was pressed, and the reflection is still being written
    p.net.state = 'up';
    await until('the lesson back', () => !p.run('handoverInProgress'));
    assert.deepEqual([p.run('outageSince'), p.run('resumeFailures'), p.run('refusals')], [0, 0, 0]);
    skew = 100_000;
    const n = p.sockets.length; p.sockets.at(-1).terminate();
    await until('another try', () => p.sockets.length > n);
    assert.equal(p.run('lastError'), null);
    p.run('disconnect(true)');
  },
  'a planned handover does not reconnect the lesson of an owner who has signed out': async () => {
    let auth;
    const p = page(port); cfg.openDelay = 100;
    p.ctx.pokenAuth = { onAuthChange: f => { auth = f; } };
    p.fire('DOMContentLoaded'); auth({ id: 'a' });
    await p.run('connect()'); await until('lesson', () => p.run('sessionReady'));
    p.run(`wsSend(JSON.stringify({ type: 'text_input', text: 'hi' }))`); await until('token', () => p.run('!!resumeToken'));
    auth(null);
    p.run('beginClientHandover(null, "test")');
    await wait(100);
    assert.equal(p.sockets.length, 1);
    assert.equal(p.run('ws || resumeToken'), null);
    p.run('clearTimeout(setupTimer)');
  },
  'a reflection is asked for three times at most, and a network that stays down uses up none': async () => {
    for (const [word, drops] of [['LOSTTHRICE', 3], ['LOSTTWICE', 2]]) {
      const p = await droppable({ stable: 1500 });
      let skew = 0; p.ctx.skew = () => skew;
      p.run('{ const real = Date.now; Date.now = () => real() + skew(); }');
      p.type(word); await until('token', () => p.run(`JSON.stringify(resumeToken.logTail).includes('${word}')`));
      const asked = () => prompts.filter(b => b.includes('topicsCovered') && b.includes(word)).length;
      cfg.holdReflection = [];
      try {
        await p.el('stopBtn').click();
        for (let ask = 1; ask <= drops; ask++) {
          await until(`ask ${ask}`, () => asked() === ask && !p.run('handoverInProgress'));
          skew += 120_000;
          p.net.state = 'down'; const n = p.sockets.length; p.sockets.at(-1).terminate();
          if (ask === 3) break;
          await until('the stable time to pass', p.stablePassed);   // however far apart the asks are
          await until('tries with no network', () => p.sockets.length > n + 5);
          if (ask === drops) delete cfg.holdReflection;   // this one gets written
          p.net.state = 'up';
        }
        if (drops === 3) {
          await until('giving up', () => p.run('ws === null'));
          assert.match(p.run('lastError'), /reflection/);
          assert.ok(p.run('loadStoredSession()?.token'));
          await wait(200);
        } else await until('the reflection', () => got(p, 'reflection').length);
        assert.equal(asked(), 3);
      } finally { delete cfg.holdReflection; }
      p.run('clearTimeout(setupTimer); disconnect(true)');
    }
  },
  'silence is noticed from the moment the lesson is ready, after a reconnect too': async () => {
    const p = await lesson(p => {   // the server's own pings stay 10 s apart here
      const later = p.ctx.setTimeout; p.ctx.setTimeout = (f, ms) => later(f, ms === 25_000 ? 400 : ms);
    });
    p.type('hi'); await until('token', () => p.run('!!resumeToken'));
    for (const n of [1, 2]) {
      p.sockets.at(-1).onmessage = null;
      await until(`reconnect ${n}`, () => p.sockets.length === n + 1 && !p.run('handoverInProgress'), 4_000);
    }
    p.run('disconnect(true)');
  },
  'time a laptop spent asleep does not count against the outage': async () => {
    const p = await droppable({ first: 300 });
    let skew = 0; p.ctx.skew = () => skew;
    p.run('{ const real = Date.now; Date.now = () => real() + skew(); }');
    p.net.state = 'down'; p.sockets[0].terminate();
    await until('waiting', () => p.run('!!resumeRetryTimer'));
    skew = 120_000;   // asleep, and the timer fires on waking
    await until('more tries', () => p.sockets.length > 4);
    p.net.state = 'up';
    await until('the lesson back', () => !p.run('handoverInProgress'));
    p.run('disconnect(true)');
  },
  'the answer after a drop starts its own line, and one after a planned handover does not': async () => {
    for (const [how, finished] of [['drop', false], ['drop', true], ['handover', false]]) {
      const p = await droppable();
      const say = text => live.at(-1).say({ outputTranscription: { text } });
      const line = () => p.run('lastEntryOf.student?.rawText');
      say('So plants make food by '); await until('the half reply', () => /food by/.test(line()));
      if (finished) { live.at(-1).say({ turnComplete: true }); await until('closed', () => p.run('!currentStudentEntry')); }
      if (how === 'drop') p.sockets[0].terminate(); else p.run('beginClientHandover(null, "test")');
      await until('the lesson back', () => p.sockets.length === 2 && !p.run('handoverInProgress'));
      say('Osmosis is water moving.'); await until('the answer', () => /Osmosis/.test(line()));
      assert.equal(/food by/.test(line()), how === 'handover', `${how}: ${line()}`);
      p.run('disconnect(true)');
    }
  },
  'sleeping while a reconnect is being tried does not give the lesson up': async () => {
    const p = await droppable({ open: 300 });
    let skew = 0; p.ctx.skew = () => skew;
    p.run('{ const real = Date.now; Date.now = () => real() + skew(); }');
    p.net.state = 'hang'; p.sockets[0].terminate();
    await until('a try in flight', () => p.sockets.length === 2);
    skew = 3_600_000;   // asleep, and the try's timer fires on waking
    p.net.state = 'up';
    await until('the lesson back', () => !p.run('handoverInProgress'));
    assert.equal(p.run('lastError'), null);
    p.run('disconnect(true)');
  },
  'a lesson that is over leaves no ping timer on the server': async () => {
    const set = globalThis.setInterval, clear = globalThis.clearInterval, beats = new Set();
    try {
      globalThis.clearInterval = t => { beats.delete(t); clear(t); };
      for (const how of ['leave', 'End']) {
        const p = await lesson(() => { globalThis.setInterval = (f, ms) => { const t = set(f, ms); if (ms === 10_000) beats.add(t); return t; }; });
        globalThis.setInterval = set;
        assert.equal(beats.size, 1);
        p.type('hi'); await until('token', () => p.run('!!resumeToken'));
        if (how === 'leave') p.run('disconnect(true)'); else await p.el('stopBtn').click();
        await until(`the timer to be cleared after ${how}`, () => !beats.size, 3_000);
      }
    } finally { globalThis.setInterval = set; globalThis.clearInterval = clear; }
  },
  'refusals of a lesson that was given up are not counted against the next': async () => {
    const p = await droppable();
    cfg.refuse = () => true;
    try {
      p.sockets[0].terminate();
      await until('giving up', () => p.run('ws === null'));
      p.run('clearTimeout(setupTimer); showSetup()');
      const n = p.sockets.length;
      await p.el('resumeSessionBtn').click();
      await until('giving up again', () => p.run('ws === null'));
      assert.equal(p.sockets.length - n, 3);
    } finally { cfg.refuse = undefined; }
    p.run('clearTimeout(setupTimer)');
  },
  'a lesson that goes silent before its first exchange ends and says so': async () => {
    const p = await lesson(p => { const later = p.ctx.setTimeout; p.ctx.setTimeout = (f, ms) => later(f, ms === 25_000 ? 300 : ms); });
    assert.equal(p.run('resumeToken'), null);
    p.sockets[0].onmessage = null;
    await until('the end', () => p.run('ws === null'), 3_000);
    assert.match(p.run('lastError'), /start again/);
    p.run('clearTimeout(setupTimer)');
  },
  'the next account does not see the notice or the log of a lesson ended by a sign-out': async () => {
    for (const soon of [false, true]) {   // signing in after the setup screen is back, and before
      let auth;
      const p = page(port); cfg.openDelay = 100;
      p.ctx.pokenAuth = { onAuthChange: f => { auth = f; } };
      const later = p.ctx.setTimeout; p.ctx.setTimeout = (f, ms) => later(f, ms === 4000 ? 100 : ms);
      p.fire('DOMContentLoaded'); auth({ id: 'a' });
      await p.run('connect()'); await until('lesson', () => p.run('sessionReady'));
      p.run(`wsSend(JSON.stringify({ type: 'text_input', text: 'hi' }))`); await until('token', () => p.run('!!resumeToken'));
      p.net.state = 'down'; p.sockets[0].terminate();
      await until('retrying', () => p.run('handoverInProgress'));
      auth(null);
      if (!soon) {
        await wait(200);
        assert.equal(p.el('setupError').hidden, false);   // the one who signed out is told
      }
      auth({ id: 'b' });
      await wait(200);
      assert.equal(p.el('setupError').hidden, true);
      assert.equal(p.run('debugEvents.length'), 0);
      assert.equal(p.el('debugPanel').style.display, 'none');
    }
  },
  'a network drop much longer than three tries heals by itself, and keeps the line typed during it': async () => {
    const p = await droppable();
    p.net.state = 'down'; p.sockets[0].terminate();
    await until('seven failed tries', () => p.sockets.length > 7);
    assert.equal(p.run('sessionScreen.style.display'), 'flex');
    p.type('TYPEDWHILEDOWN');
    p.net.state = 'up';
    await until('the lesson back', () => !p.run('handoverInProgress'));
    await until('the typed line', () => JSON.stringify(live.at(-1).got).includes('TYPEDWHILEDOWN'));
    p.run('disconnect(true)');
  },
  'a server that refuses the lesson is asked three times, not for as long as a network is': async () => {
    const p = await droppable();
    cfg.refuse = () => true;
    try {
      p.sockets[0].terminate();
      await until('giving up', () => p.run('ws === null'));
      assert.equal(p.sockets.length, 1 + 3);
      assert.ok(p.run('loadStoredSession()?.token'));
    } finally { cfg.refuse = undefined; }
    p.run('clearTimeout(setupTimer)');
  },
  'a reconnect that is never answered is ended and tried again': async () => {
    const p = await droppable({ open: 100 });
    p.net.state = 'hang'; p.sockets[0].terminate();
    await until('a second try', () => p.sockets.length > 2);
    p.net.state = 'up';
    await until('the lesson back', () => !p.run('handoverInProgress'));
    p.run('disconnect(true)');
  },
  'the network coming back is tried at once, even on top of a try that hangs': async () => {
    for (const state of ['down', 'hang']) {
      const p = await droppable({ first: state === 'down' ? 600_000 : 10 });
      p.net.state = state; p.sockets[0].terminate();
      await until('waiting', () => p.run(state === 'down' ? '!!resumeRetryTimer' : 'ws.readyState === 0 && handoverInProgress') && p.sockets.length === (state === 'down' ? 1 : 2));
      p.net.state = 'up'; p.fire('online');
      await until('the lesson back', () => !p.run('handoverInProgress'), 3_000);
      p.run('disconnect(true)');
    }
  },
  'the waits between tries differ from one laptop to the next': async () => {
    const p = page(port), waits = [];
    p.ctx.setTimeout = (f, ms) => { waits.push(ms); return 0; };
    for (const r of [0, 1]) p.run(`Math.random = () => ${r}; scheduleResume('t'); resumeRetryTimer = null; resumeFailures = 9; scheduleResume('t'); resumeRetryTimer = null; resumeFailures = 0`);
    assert.deepEqual(waits, [500, 5000, 1500, 15_000]);
  },
  'a line typed while another lesson was preparing is not sent into the one resumed': async () => {
    const p = await droppable();
    p.run('outageSince = 1'); p.net.state = 'down'; p.sockets[0].terminate();
    await until('giving up', () => p.run('ws === null'));
    p.run('clearTimeout(setupTimer); showSetup()');
    p.net.state = 'hang';
    await p.run('connect()');   // another lesson, which never gets ready
    p.type('FORTHESECONDLESSON');
    p.el('transcriptBody').innerHTML = 'SECONDLESSON';
    p.el('setupGiveUpBtn').fire('click');
    p.run('clearTimeout(setupTimer); showSetup()'); p.net.state = 'up';
    await p.el('resumeSessionBtn').click();
    await until('resumed', () => p.run('sessionReady'));
    assert.doesNotMatch(JSON.stringify(p.sockets.at(-1).sent), /FORTHESECONDLESSON/);
    assert.equal(p.el('transcriptBody').innerHTML, '');
    p.run('disconnect(true)');
  },
  'waking up is forgiven whether the socket or the timer speaks first, and only once': async () => {
    for (const first of ['error', 'timer']) {
      const p = await droppable({ open: first === 'timer' ? 300 : 15_000 });
      let skew = 0; p.ctx.skew = () => skew;
      p.run('{ const real = Date.now; Date.now = () => real() + skew(); }');
      p.net.state = 'hang'; p.sockets[0].terminate();
      await until('a try in flight', () => p.sockets.length === 2);
      skew = 3_600_000;   // asleep
      if (first === 'error') p.sockets[1].terminate();
      await until('another try', () => p.sockets.length > 2);
      assert.equal(p.run('lastError'), null);
      p.run('outageSince = 1');   // now a real outage, with no sleep: nothing excuses it
      p.sockets.at(-1).terminate();
      await until('giving up', () => p.run('ws === null'));
      p.run('clearTimeout(setupTimer)');
    }
  },
  // Last: the connections to Gemini it holds back arrive late.
  'a reconnect that opens but is never ready is ended and tried again': async () => {
    const p = await droppable({ ready: 300 });
    cfg.openDelay = 4000;   // the server accepts the page, and waits for Gemini
    try {
      p.sockets[0].terminate();
      await until('a try that opened', () => p.sockets[1]?.readyState === 1);
      await until('another try', () => p.sockets.length > 2, 2_000);
    } finally { cfg.openDelay = 100; }
    await until('the lesson back', () => !p.run('handoverInProgress'), 3_000);
    p.run('disconnect(true)');
  },
};

let failed = 0;
for (const [name, run] of Object.entries(checks)) {
  try { await run(); say(`  ok   ${name}`); }
  catch (e) { failed++; say(`  FAIL ${name}\n       ${String(e?.message ?? e).split('\n').slice(0, 5).join('\n       ')}`); }
}
say(failed ? `page: ${failed} failed` : 'page: ok');
process.exit(failed ? 1 : 0);
