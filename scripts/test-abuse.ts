// Attacks a local copy of the server with a fake Gemini. Offline: dummy key, loopback only.
// Run: node --max-old-space-size=256 --import tsx scripts/test-abuse.ts
// The small heap is part of the test: several of these attacks used to end in "out of memory".
import assert from 'node:assert/strict';
import dns from 'node:dns';
import http from 'node:http';
import { deflateSync } from 'node:zlib';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import JSZip from 'jszip';
import { WebSocket, WebSocketServer } from 'ws';

const MB = 1024 * 1024;
const say = console.log.bind(console); // the server wraps console.log into its log ring
const watchdog = setTimeout(() => { say('abuse: TIMEOUT'); process.exit(2); }, 300_000); // a full run takes about 50 s here, and near 150 s on a very busy machine
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
async function until(what: string, ok: () => unknown, ms = 5_000) {
  for (const end = Date.now() + ms; !ok(); await wait(10)) if (Date.now() > end) assert.fail(`timed out waiting for: ${what}`);
}

// ── Fake Gemini ──────────────────────────────────────────────────────────────
let fileReply = 'fine';
let httpReply: (() => string | null) | undefined; // a whole Gemini reply; null = quota full
let opened = 0, closed = 0, refuseLive = false, streamed = 0;
const live: { socket: WebSocket; got: any[] }[] = [];
const prompts: string[] = [];
const gemini = http.createServer((req, res) => {
  let body = '';
  req.on('data', d => { body += d; }).on('end', () => {
    prompts.push(body);
    if (req.url!.includes('alt=sse')) {
      res.setHeader('content-type', 'text/event-stream');
      let n = 0;
      const cut = body.includes('CUTME') ? ',"finishReason":"RECITATION"' : '';
      const t = setInterval(() => {
        streamed++;
        const end = cut || (n === 39 && !body.includes('DROPME') ? ',"finishReason":"STOP"' : '');
        res.write(`data: {"candidates":[{"content":{"parts":[{"text":"word "}]}${end}}]}\n\n`);
        if (cut || body.includes('DROPME') || ++n === 40) res.end();
      }, 25);
      return void res.on('close', () => clearInterval(t));
    }
    res.setHeader('content-type', 'application/json');
    if (httpReply) { const r = httpReply(); if (r === '') return void req.socket.destroy(); if (r === null) res.statusCode = 429; return void res.end(r ?? '{"error":{"code":429,"message":"quota"}}'); }
    res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: fileReply }] } }] }));
  });
});
new WebSocketServer({ server: gemini, verifyClient: (_i: any, cb: any) => setTimeout(() => (refuseLive ? cb(false, 429) : cb(true)), 150) })
  .on('connection', socket => {
    opened++;
    const entry = { socket, got: [] as any[] };
    live.push(entry);
    socket.on('close', () => closed++);
    socket.on('message', d => { const m = JSON.parse(d.toString()); entry.got.push(m); if (m.setup) socket.send('{"setupComplete":{}}'); });
  });
await new Promise<void>(r => gemini.listen(0, '127.0.0.1', r));
process.env.GOOGLE_GEMINI_BASE_URL = `http://127.0.0.1:${(gemini.address() as any).port}`;
process.env.GEMINI_API_KEY = 'dummy';
process.env.LOGS_KEY = 'test-logs-key';
delete process.env.GOOGLE_API_KEY;
delete process.env.NODE_ENV;
console.log = console.warn = console.error = () => {}; // quiet; the server's wrappers still fill the ring

const server = (await import('../api/server.js')).default;
const { pdfTextLayer } = await import('../server/materials-extract.js');
const { readPdf, isBusy } = await import('../server/materials-vision.js');
await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
const port = (server.address() as any).port;
const H = `http://127.0.0.1:${port}`, OK = 'http://localhost:8000';

// ── Client helpers ───────────────────────────────────────────────────────────
let nextIp = 1;
const freshIp = () => `203.0.113.${nextIp++}`;
type Client = { ws: WebSocket; got: any[]; code?: number; send: (m: object) => void; of: (type: string) => any[] };
// With the machine busy, Windows now and then times out a loopback connect. Nothing reached the server, so ask again:
// these flakes all came from that. Any other failure is the server's and is reported.
const neverConnected = (e: any) => e?.syscall === 'connect';
function open({ origin = OK as string | undefined, ip = freshIp(), query = 'topic=x' } = {}, tries = 3): Promise<Client | string> {
  return new Promise(resolve => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/live?${query}`, { headers: { 'x-forwarded-for': `6.6.6.6, ${ip}`, ...(origin ? { origin } : {}) } });
    const c: Client = { ws, got: [], send: m => ws.send(JSON.stringify(m)), of: t => c.got.filter(m => m.type === t) };
    ws.on('message', d => c.got.push(JSON.parse(d.toString())));
    ws.on('close', code => { c.code = code; });
    ws.on('open', () => resolve(c));
    ws.on('error', e => resolve(neverConnected(e) && tries > 1 ? open({ origin, ip, query }, tries - 1) : e.message));
  });
}
async function connect(opts = {}): Promise<Client> {
  const c = await open(opts);
  assert.ok(typeof c !== 'string', `refused: ${c}`);
  return c;
}
async function lesson(opts = {}, before: (c: Client) => void = () => {}) {
  const c = await connect(opts), n = live.length;
  before(c);
  c.send({ type: 'ready_to_start' });
  await until('session_ready', () => c.of('session_ready').length);
  await until('Gemini setup', () => live[n]?.got.length);
  await wait(20); // the server binds the session just after onopen
  return { c, gem: live[n] };
}
const post = (path: string, body: string, { origin = OK, ip = freshIp(), headers = {} } = {}, tries = 3): Promise<number | 'reset'> =>
  fetch(H + path, { method: 'POST', body, headers: { origin, 'x-forwarded-for': ip, connection: 'close', ...headers } })
    .then(r => r.status, e => (neverConnected(e.cause) && tries > 1 ? post(path, body, { origin, ip, headers }, tries - 1) : 'reset'));
/** Sends a file in pieces, as public/app.js does. */
function share(c: Client, name: string, bytes: number | Buffer, mimeType = 'text/plain') {
  const all = typeof bytes === 'number' ? Buffer.alloc(bytes, 'a') : bytes, piece = 525_000;
  for (let i = 0; i === 0 || i < all.length; i += piece) c.send({ type: 'material_file', name, mimeType, base64: all.subarray(i, i + piece).toString('base64'), last: i + piece >= all.length });
}
/** Resolves once the server has read everything sent so far: it answers a ping in order. */
const received = (all: Client[]) => Promise.all(all.map(c => new Promise(r => { c.ws.once('pong', r); c.ws.ping(); })));
const notice = async (c: Client, what: string) => { await until(`the notice about ${what}`, () => c.of('notice').length); return c.of('notice')[0].message as string; };

const checks: [string, () => Promise<void>][] = [
  ['leaving Learn during the source lookup does not start an explanation', async () => {
    const realFetch = globalThis.fetch;
    let looking = false;
    globalThis.fetch = (async (u: any, o: any) => {
      if (!String(u).includes('wikipedia.org')) return realFetch(u, o);
      looking = true; await wait(300); return new Response('{}');
    }) as any;
    try {
      const before = prompts.length;
      const r = http.request(H + '/api/learn/explain', { method: 'POST', headers: { origin: OK, 'x-forwarded-for': freshIp(), 'content-type': 'application/json' } });
      r.on('error', () => {});
      r.end('{"topic":"walkaway"}');
      await until('the lookup', () => looking);
      r.destroy();
      await wait(800);
      assert.equal(prompts.length, before);
    } finally { globalThis.fetch = realFetch; }
  }],
  ['1. only our own pages can connect', async () => {
    for (const origin of [undefined, 'null', 'https://evil.example', 'https://poken.live.evil.example']) {
      const r = await new Promise<string>(resolve => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/live`, origin ? { origin } : {});
        ws.on('open', () => resolve('accepted')).on('error', e => resolve(e.message));
      });
      assert.match(r, /403/, String(origin));
    }
    for (const origin of ['https://poken.live', 'https://www.poken.live']) (await connect({ origin })).ws.close();
    assert.equal(opened, 0);
  }],
  ['a full class can lose its network twice in a minute and still come back', async () => {
    const ip = freshIp();
    for (let round = 0; round < 3; round++) {
      const all = await Promise.all(Array.from({ length: 40 }, () => open({ ip })));
      assert.equal(all.filter(c => typeof c === 'string').length, 0, `round ${round}`);
      for (const c of all as Client[]) c.ws.close();
      await until('slots to close', () => (all as Client[]).every(c => c.code));
      await wait(100);
    }
  }],
  ['2-3. 40 connections per address, and a closed one frees its place', async () => {
    const ip = freshIp();
    const all = await Promise.all(Array.from({ length: 41 }, () => open({ ip })));
    const ok = all.filter((c): c is Client => typeof c !== 'string');
    assert.equal(ok.length, 40);
    assert.match(String(all.find(c => typeof c === 'string')), /429/);
    (await connect()).ws.terminate(); // someone else is unaffected
    ok[0].ws.close();
    await until('slot to close', () => ok[0].code);
    await wait(30);
    ok[0] = await connect({ ip });
    ok.forEach(c => c.ws.terminate());
    await wait(50);
  }],
  ['60 connections per instance', async () => {
    const all = await Promise.all(Array.from({ length: 61 }, (_, i) => open({ ip: `198.51.100.${i % 6}` })));
    assert.equal(all.filter(c => typeof c !== 'string').length, 60);
    for (const c of all) if (typeof c !== 'string') c.ws.terminate();
    await wait(50);
  }],
  ['4. twenty starts open one Gemini session', async () => {
    const was = { opened, closed };
    const { c } = await lesson({}, c => { for (let i = 0; i < 19; i++) c.send({ type: 'ready_to_start' }); });
    await wait(300);
    assert.equal(opened - was.opened, 1);
    c.ws.close();
    await until('Gemini session to close', () => closed - was.closed === 1);
  }],
  ['5. leaving while Gemini connects leaks nothing', async () => {
    const was = { opened, closed };
    const c = await connect();
    c.send({ type: 'ready_to_start' });
    await wait(50);
    c.ws.terminate();
    await until('the late session to open and close', () => opened - was.opened === 1 && closed - was.closed === 1);
  }],
  ['a refused Gemini connection ends with an error, not a hang', async () => {
    refuseLive = true;
    try {
      const c = await connect();
      c.send({ type: 'ready_to_start' });
      await until('error', () => c.of('error').length);
      assert.match(c.of('error')[0].message, /Failed to connect.*429/);
      await until('close', () => c.code);
    } finally { refuseLive = false; }
  }],
  ['6. upload limits, before and during a lesson', async () => {
    const { c, gem } = await lesson({}, c => {
      share(c, 'big.txt', 12.5 * MB);
      for (let i = 0; i < 2; i++) share(c, `ok${i}.txt`, 1000);
      share(c, 'nothing.txt', 0);
    });
    assert.match(await notice(c, 'a big file'), /big\.txt.*too big.*nothing\.txt.*empty/);
    assert.match(JSON.stringify(gem.got[0]), /ok0\.txt.*ok1\.txt/s);
    assert.ok(!JSON.stringify(gem.got[0]).includes('big.txt'));
    for (let i = 2; i < 6; i++) share(c, `ok${i}.txt`, 1000);
    await until('four answers', () => c.of('material_processed').length === 4);
    const refused = c.of('material_processed').filter(m => m.failed);
    assert.equal(refused.length, 1);
    assert.match(refused[0].reason, /5 files/);
    c.send({ type: 'text_input', text: 'still here' });
    await until('the lesson to go on', () => JSON.stringify(gem.got).includes('still here'));
    c.ws.close();
    const { c: d } = await lesson({}, d => { for (let i = 0; i < 3; i++) share(d, `t${i}.txt`, 11 * MB); });
    assert.match(await notice(d, '30 MB in total'), /t2\.txt.*30 MB/);
    d.ws.close();
    // Files nobody has started a lesson with stay held; the instance-wide budget of 100 MB refuses the next one.
    const holders = await Promise.all([1, 2, 3, 4].map(() => connect()));
    for (const h of holders) { share(h, 'h0.txt', 11.9 * MB); share(h, 'h1.txt', 11.9 * MB); }
    await received(holders);
    const { c: f } = await lesson({}, f => share(f, 'f.txt', 11 * MB));
    assert.match(await notice(f, 'a busy server'), /f\.txt.*busy/);
    assert.ok([503, 'reset'].includes(await post('/api/learn/material', 'x'.repeat(6 * MB)))); // refused before it is read
    holders.forEach(h => h.ws.terminate());
    await wait(100);
    const { c: g, gem: gg } = await lesson({}, g => share(g, 'g.txt', 11 * MB)); // leaving gave the memory back
    assert.match(JSON.stringify(gg.got[0]), /g\.txt/);
    f.ws.terminate(); g.ws.terminate();
  }],
  ['odd file messages cannot use up the upload memory', async () => {
    const c = await connect();
    for (let i = 0; i < 40; i++) c.send({ type: 'material_file', name: { toString: 1 }, mimeType: { toString: 1 }, base64: 'A'.repeat(700_000), last: false });
    await wait(300);
    c.ws.terminate(); // leaves in the middle of a file
    await wait(100);
    const holders = await Promise.all([1, 2, 3, 4].map(() => connect()));
    for (const h of holders) { share(h, 'h0.txt', 11.9 * MB); share(h, 'h1.txt', 11.9 * MB); }
    await received(holders);
    holders.forEach(h => h.ws.terminate());
    await wait(100);
    assert.equal(await post('/api/learn/material', 'hello', { headers: { 'content-type': 'text/plain' } }), 200);
  }],
  ['uploads of unstated length count against the memory limit too', async () => {
    const reqs = Array.from({ length: 13 }, () => {
      const r = http.request(H + '/api/learn/material', { method: 'POST', headers: { origin: OK, 'x-forwarded-for': freshIp(), 'content-type': 'text/plain' } });
      r.on('error', () => {}); r.write('x'.repeat(1000)); // chunked, never ended
      return { r, status: new Promise<number>(done => r.on('response', a => done(a.statusCode!))) };
    });
    assert.equal(await Promise.race(reqs.map(q => q.status)), 503);
    reqs.forEach(q => q.r.destroy());
    await wait(100);
    assert.equal(await post('/api/learn/material', 'hello', { headers: { 'content-type': 'text/plain', 'x-file-name': '%E0%A4%A' } }), 200);
    // A name too long to keep whole keeps its ending: without a type from the browser, that names the kind.
    assert.equal(await post('/api/learn/material', 'a,b', { headers: { 'content-type': 'application/octet-stream', 'x-file-name': 'x'.repeat(250) + '.csv' } }), 200);
  }],
  ['PDFs from someone who left cost nothing', async () => {
    const before = prompts.length, bad = Buffer.from('%PDF-1.4 broken');
    const all = await Promise.all(Array.from({ length: 8 }, () => connect()));
    for (const c of all) { for (let i = 0; i < 5; i++) share(c, `p${i}.pdf`, bad, 'application/pdf'); c.send({ type: 'ready_to_start' }); }
    await wait(100);
    all.forEach(c => c.ws.terminate());
    const t = Date.now();
    assert.equal(await post('/api/learn/material', 'hello', { headers: { 'content-type': 'application/pdf' } }), 200); // the next PDF
    assert.ok(Date.now() - t < 5_000, `waited ${Date.now() - t} ms`);
    assert.ok(prompts.length - before <= 4, `${prompts.length - before} Gemini calls`);
  }],
  ['a PDF whose own text is garbled is read by looking at it, and radicals become characters', async () => {
    // One line of text; the font's ToUnicode map decides what each letter comes out as.
    const pdf = (to: string) => {
      const cmap = `begincmap 1 begincodespacerange <00> <FF> endcodespacerange 1 beginbfchar <41> <${to}> endbfchar endcmap`;
      const page = `BT /F 1 Tf 50 700 Td (${'A'.repeat(300)}) Tj ET`;
      const objs = ['<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>',
        '<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 800]/Contents 4 0 R/Resources<</Font<</F 5 0 R>>>>>>',
        `<</Length ${page.length}>>\nstream\n${page}\nendstream`,
        '<</Type/Font/Subtype/Type1/BaseFont/Helvetica/ToUnicode 6 0 R>>', `<</Length ${cmap.length}>>\nstream\n${cmap}\nendstream`];
      let out = '%PDF-1.7\n', xref = 'xref\n0 7\n0000000000 65535 f \n';
      objs.forEach((o, i) => { xref += String(out.length).padStart(10, '0') + ' 00000 n \n'; out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
      return Buffer.from(`${out}${xref}trailer<</Size 7/Root 1 0 R>>\nstartxref\n${out.length}\n%%EOF`, 'latin1');
    };
    const ai: any = { models: { generateContent: async () => ({ text: 'seen by vision' }) } };
    assert.match((await readPdf(ai, pdf('5C0F'), 'a.pdf')).text, /小小小/);
    assert.match((await readPdf(ai, pdf('2F29'), 'a.pdf')).text, /小小小/);
    assert.match(JSON.stringify(await readPdf(ai, pdf('FE95'), 'a.pdf')), /seen by vision/);
    ai.models.generateContent = async () => ({ text: 'page one', candidates: [{ finishReason: 'MAX_TOKENS' }] });
    assert.match((await readPdf(ai, pdf('FE95'), 'a.pdf')).text, /page one[^]*too long to read in full/);
    ai.models.generateContent = async () => { throw new Error('503'); };
    assert.match((await readPdf(ai, pdf('FE95'), 'a.pdf')).text, /^\[This file's text came out damaged[^]*\uFE95/, 'vision failed: the text, with a warning');
  }],
  ['an explanation Gemini cut short is kept and says so', async () => {
    const res = await fetch(H + '/api/learn/explain', { method: 'POST', headers: { origin: OK, 'x-forwarded-for': freshIp() }, body: JSON.stringify({ topic: 'CUTME' }) });
    const body = await res.text();
    assert.match(body, /word[\s\S]*stopped early[\s\S]*"done":true/);
  }],
  ['an explanation that ends without saying it finished is marked too', async () => {
    const res = await fetch(H + '/api/learn/explain', { method: 'POST', headers: { origin: OK, 'x-forwarded-for': freshIp() }, body: JSON.stringify({ topic: 'DROPME' }) });
    assert.match(await res.text(), /word[\s\S]*stopped early[\s\S]*"done":true/);
  }],
  ['an explanation nobody is reading stops being generated', async () => {
    const leave = new AbortController(), was = streamed;
    const res = await fetch(H + '/api/learn/explain', { method: 'POST', signal: leave.signal, headers: { origin: OK, 'x-forwarded-for': freshIp() }, body: JSON.stringify({ topic: 'cells', chain: [{ selection: 'a' }], selection: 'a', mode: 'simplify' }) });
    await res.body!.getReader().read();
    leave.abort();
    await wait(1_500);
    assert.ok(streamed - was < 15, `${streamed - was} of 40 pieces were generated`);
  }],
  ['a flood of pictures, typing or audio is cut off', async () => {
    const { c, gem } = await lesson();
    for (let i = 0; i < 100; i++) c.send({ type: 'video_frame', base64: 'AAAA' });
    for (let i = 0; i < 60; i++) c.send({ type: 'text_input', text: 'typed' + i });
    for (let i = 0; i < 6_000; i++) c.ws.send(Buffer.alloc(2));
    assert.match(await notice(c, 'typing too fast'), /not sent/);
    await wait(1_800); // past the blackout
    const n = (k: string) => gem.got.filter(m => m.realtimeInput?.[k]).length;
    assert.equal(n('video'), 45);
    assert.equal(gem.got.filter(m => /^typed/.test(m.realtimeInput?.text)).length, 40);
    assert.ok(n('audio') <= 4_608, String(n('audio')));
    for (let i = 0; i < 300; i++) c.send({ type: 'media_state', camera: true });
    await until('close', () => c.code);
    assert.equal(c.code, 1008);
  }],
  ['a browser that stops reading is dropped', async () => {
    const was = closed, { c, gem } = await lesson();
    (c.ws as any)._socket.pause();
    const audio = JSON.stringify({ serverContent: { modelTurn: { parts: [{ inlineData: { data: 'A'.repeat(1 * MB) } }] } } });
    for (let i = 0; i < 40; i++) gem.socket.send(audio);
    await until('the lesson to end', () => closed > was);
    c.ws.terminate();
  }],
  ['what is typed while Gemini reconnects arrives after the resume note', async () => {
    const { c, gem } = await lesson(), n = live.length;
    await until('the greeting', () => gem.got.some(m => m.realtimeInput?.text));
    gem.socket.send(JSON.stringify({ goAway: { timeLeft: '10s' } }));
    await until('the swap', () => c.of('debug').some(d => /Reopening/.test(d.message)));
    c.send({ type: 'text_input', text: 'TYPEDMIDSWAP' });
    const texts = () => (live[n]?.got ?? []).map(m => m.realtimeInput?.text).filter(Boolean) as string[];
    await until('both', () => texts().length >= 2);
    assert.match(texts()[0], /^\[RESUME\]/);
    assert.equal(texts()[1], 'TYPEDMIDSWAP');
    c.ws.terminate();
  }],
  ['what is typed before the lesson is ready still reaches the student', async () => {
    const { c, gem } = await lesson({}, c => { for (let i = 0; i < 21; i++) c.send({ type: 'text_input', text: 'TYPEDEARLY' + i }); });
    await until('them', () => gem.got.some(m => m.realtimeInput?.text === 'TYPEDEARLY19'));
    assert.match(await notice(c, 'one too many'), /not sent/);
    assert.ok(!gem.got.some(m => m.realtimeInput?.text === 'TYPEDEARLY20'));
    await until('every early line answered, or the page sends it again', () => c.of('typed_ok').length === 21);
    c.ws.terminate();
  }],
  ['the token the page holds includes the last reply', async () => {
    const { c, gem } = await lesson();
    gem.socket.send(JSON.stringify({ serverContent: { outputTranscription: { text: 'LASTREPLY' } } }));
    gem.socket.send(JSON.stringify({ serverContent: { turnComplete: true } }));
    await until('a token with it', () => JSON.stringify(c.of('session_state').at(-1) ?? '').includes('LASTREPLY'));
    c.ws.terminate();
  }],
  ['the last sentence before End is in the reflection', async () => {
    const { c, gem } = await lesson();
    c.send({ type: 'speech_start' });
    c.ws.send(Buffer.alloc(4096, 1));
    gem.socket.send(JSON.stringify({ serverContent: { inputTranscription: { text: 'memory cells last' } } }));
    await until('transcript', () => c.of('teacher_transcript').length);
    c.send({ type: 'request_reflection' });
    gem.socket.send(JSON.stringify({ serverContent: { outputTranscription: { text: 'oh I see' } } }));
    gem.socket.send(JSON.stringify({ serverContent: { inputTranscription: { text: ' for decades' } } }));
    await until('reflection', () => c.of('reflection').length);
    assert.match(prompts.findLast(p => p.includes('topicsCovered'))!, /memory cells last for decades.*oh I see/s);
    c.ws.close();
  }],
  ['words transcribed after the settle wait still reach the lesson log', async () => {
    const { c, gem } = await lesson();
    c.send({ type: 'speech_start' });
    c.ws.send(Buffer.alloc(4096, 1));
    c.send({ type: 'speech_end' });
    await wait(1500);
    gem.socket.send(JSON.stringify({ serverContent: { inputTranscription: { text: 'LATEWORDS' } } }));
    await until('a token with them', () => JSON.stringify(c.of('session_state').at(-1) ?? '').includes('LATEWORDS'));
    c.ws.terminate();
  }],
  ['a reply that stops part-way is not passed off as the whole file or the whole sentence', async () => {
    const was = fileReply, part = () => JSON.stringify({ candidates: [{ content: { parts: [{ text: 'the first half' }] }, finishReason: 'RECITATION' }] });
    httpReply = part;
    const to = (path: string, body: any, type: string) => fetch(H + path, { method: 'POST', body, headers: { origin: OK, 'x-forwarded-for': freshIp(), 'content-type': type, 'x-file-name': 'a.png', connection: 'close' } });
    const file: any = await (await to('/api/learn/material', new Uint8Array([1, 2, 3]), 'image/png')).json();
    assert.equal(file.truncated, true);
    assert.match(file.text, /the first half[^]*missing here/);
    const { c } = await lesson();
    share(c, 'photo.png', Buffer.from('pixels'), 'image/png');
    await until('the notice', () => c.of('material_processed').length);
    assert.match(c.of('material_processed')[0].reason, /photo\.png.*first part/);
    c.ws.terminate();
    httpReply = () => part().replace('the first half', ''); // stopped before the first word: nothing was read
    assert.equal((await to('/api/learn/material', new Uint8Array([1, 2, 3]), 'image/png')).status, 422);
    httpReply = part;
    const tidied: any = await (await to('/api/cleanup-transcript', JSON.stringify({ text: 'the first half and the second', topic: 'x' }), 'application/json')).json();
    assert.equal(tidied.cleaned, 'the first half and the second');
    httpReply = () => null;
    const busy = await to('/api/learn/material', new Uint8Array([1, 2, 3]), 'image/png');
    assert.equal(busy.status, 503);
    const { c: z } = await lesson();
    share(z, 'a.png', Buffer.from([1, 2, 3]), 'image/png'); await until('processed', () => z.of('material_processed').length);
    assert.match(z.of('material_processed')[0].reason, /again in a minute/);
    z.ws.close();
    // Shared before the lesson started: the same words.
    const { c: y } = await lesson({}, c => share(c, 'early.png', Buffer.from([1, 2, 3]), 'image/png'));
    assert.match(await notice(y, 'a busy Gemini'), /again in a minute/);
    y.ws.close();
    assert.ok(isBusy({ status: 500 }) && !isBusy({ status: 400 }));
    httpReply = () => ''; // no answer at all: the connection drops
    assert.equal((await to('/api/learn/material', new Uint8Array([1, 2, 3]), 'image/png')).status, 503);
    httpReply = undefined; fileReply = was;
  }],
  ['the teacher is told when notes or a file are too long to read in full', async () => {
    const piece = (name: string) => ({ type: 'material_file', name, mimeType: 'text/plain', base64: Buffer.from('x'.repeat(40_000)).toString('base64') });
    const { c } = await lesson({}, c => { c.send({ type: 'materials_text', text: 'n'.repeat(60_001) }); c.send(piece('A.txt')); });
    await until('the notice', () => c.of('notice').some(n => /your notes, "A.txt"/.test(n.message)));
    c.send(piece('B.txt'));
    await until('the answer', () => c.of('material_processed').some(m => m.filename === 'B.txt' && /first part/.test(m.reason)));
    c.ws.terminate();
  }],
  ['figures from a scanned document are asked for by their labels', async () => {
    for (const [text, asked] of [['## VISUAL ELEMENTS\n- **[Table] Table 1**', true], ['no figures here', false]] as const) {
      const { c, gem } = await lesson({}, c => c.send({ type: 'materials_text', text }));
      assert.equal(JSON.stringify(gem.got[0].setup.systemInstruction).includes('use the exact labels'), asked);
      c.ws.terminate();
    }
  }],
  ['7. a message over 1 MB closes that connection only', async () => {
    const { c } = await lesson();
    const other = await connect();
    c.ws.send('{}'.repeat(1 * MB));
    await until('1009', () => c.code);
    assert.equal(c.code, 1009);
    assert.equal(other.ws.readyState, WebSocket.OPEN);
    other.ws.close();
  }],
  ['a goAway just after the teacher speaks still lets the student answer', async () => {
    const { c, gem } = await lesson(), n = live.length;
    await until('the greeting', () => gem.got.some(m => m.realtimeInput?.text));
    c.send({ type: 'text_input', text: 'LASTQUESTION' });
    await until('the line', () => gem.got.some(m => m.realtimeInput?.text === 'LASTQUESTION'));
    gem.socket.send(JSON.stringify({ goAway: { timeLeft: '50s' } }));
    await wait(200);
    gem.socket.send(JSON.stringify({ serverContent: { outputTranscription: { text: 'The answer.' } } }));
    gem.socket.send(JSON.stringify({ serverContent: { turnComplete: true } }));
    await until('the answer', () => c.of('transcript').some(t => /answer/.test(t.text)));
    await until('the new session', () => live[n]?.got.length);
    c.ws.terminate();
  }],
  ['a goAway before the words have settled still lets the student answer', async () => {
    const { c, gem } = await lesson(), n = live.length;
    await until('the greeting', () => gem.got.some(m => m.realtimeInput?.text));
    c.send({ type: 'speech_start' });
    c.send({ type: 'speech_end' });
    await until('the end of the turn', () => gem.got.some(m => m.realtimeInput?.audioStreamEnd));
    gem.socket.send(JSON.stringify({ goAway: { timeLeft: '50s' } }));
    await wait(100);
    gem.socket.send(JSON.stringify({ serverContent: { outputTranscription: { text: 'The answer.' } } }));
    gem.socket.send(JSON.stringify({ serverContent: { turnComplete: true } }));
    await until('the answer', () => c.of('transcript').some(t => /answer/.test(t.text)));
    await until('the new session', () => live[n]?.got.length);
    c.ws.terminate();
  }],
  ['a transcript slower than the pause is logged as one line', async () => {
    const { c, gem } = await lesson();
    const hear = (text: string) => gem.socket.send(JSON.stringify({ serverContent: { inputTranscription: { text } } }));
    await wait(1600); // past the opening, when audio is held back
    c.send({ type: 'speech_start' });
    c.send({ type: 'speech_end' });
    await wait(900); hear('What is pho');
    await wait(600); hear('tosynthesis');
    await wait(1500);
    assert.match(JSON.stringify(c.of('session_state').at(-1)?.resumeToken), /What is photosynthesis/);
    c.ws.terminate();
  }],
  ['a goAway while the teacher is still talking, or cuts in, waits for the answer', async () => {
    const { c, gem } = await lesson(), n = live.length;
    const fromGemini = (m: object) => gem.socket.send(JSON.stringify(m));
    await until('the greeting', () => gem.got.some(m => m.realtimeInput?.text));
    c.send({ type: 'speech_start' });
    await wait(100);
    fromGemini({ goAway: { timeLeft: '50s' } });
    fromGemini({ serverContent: { interrupted: true } }); // the teacher cut in
    fromGemini({ serverContent: { turnComplete: true } });
    await wait(400); // a new Gemini session takes 150 ms here
    assert.equal(live.length, n, 'swapped in the middle of a sentence');
    c.send({ type: 'speech_end' });
    await wait(100);
    fromGemini({ goAway: { timeLeft: '50s' } }); // before the last words are in
    await wait(400); // a new Gemini session takes 150 ms here
    assert.equal(live.length, n, 'swapped before the sentence was in');
    c.send({ type: 'text_input', text: 'OWEDLINE' });
    await until('the line', () => gem.got.some(m => m.realtimeInput?.text === 'OWEDLINE'));
    await wait(1300); // the settle timer is over
    fromGemini({ serverContent: { interrupted: true } });
    fromGemini({ serverContent: { turnComplete: true } }); // the end of the reply that was cut off
    await wait(400); // a new Gemini session takes 150 ms here
    assert.equal(live.length, n, 'swapped before the owed reply');
    fromGemini({ serverContent: { turnComplete: true } });
    await until('the new session', () => live[n]?.got.length);
    c.ws.terminate();
  }],
  ['a goAway waits for a spoken question or a reply under way, but not for ever', async () => {
    const { c, gem } = await lesson(), n = live.length;
    const fromGemini = (m: object) => gem.socket.send(JSON.stringify(m));
    const goAway = () => fromGemini({ goAway: { timeLeft: '50s' } });
    await until('the greeting', () => gem.got.some(m => m.realtimeInput?.text));
    fromGemini({ serverContent: { outputTranscription: { text: 'Hi ' } } });
    goAway();
    await wait(400);
    assert.equal(live.length, n, 'swapped in the middle of a reply');
    fromGemini({ serverContent: { turnComplete: true } });
    await until('the swap after the reply', () => live[n]?.got.length);
    const next = live[n], say = (m: object) => next.socket.send(JSON.stringify(m));
    await wait(1700); // past the blackout of the new session
    c.send({ type: 'speech_start' });
    say({ serverContent: { inputTranscription: { text: 'why do cells divide' } } });
    await wait(100);
    c.send({ type: 'speech_end' });
    await wait(1400);
    say({ goAway: { timeLeft: '50s' } });
    await wait(400);
    assert.equal(live.length, n + 1, 'swapped before the spoken question was answered');
    await until('the swap when no reply comes', () => live[n + 1]?.got.length, 9_000);
    // Once a reply is complete nothing is owed: the next goAway swaps at once.
    const last = live[n + 1];
    await wait(600);
    c.send({ type: 'text_input', text: 'PAIDLINE' });
    await until('the line', () => last.got.some(m => m.realtimeInput?.text === 'PAIDLINE'));
    last.socket.send(JSON.stringify({ serverContent: { turnComplete: true } }));
    await wait(100);
    last.socket.send(JSON.stringify({ goAway: { timeLeft: '50s' } }));
    await until('the swap with nothing owed', () => live[n + 2]?.got.length, 2_000);
    c.ws.terminate();
  }],
  ['a goAway wait ends with its session: a close in between swaps once', async () => {
    const { c, gem } = await lesson(), n = live.length;
    await until('the greeting', () => gem.got.some(m => m.realtimeInput?.text));
    c.send({ type: 'text_input', text: 'OWED' }); // still owed after the reopen
    await until('the line', () => gem.got.some(m => m.realtimeInput?.text === 'OWED'));
    gem.socket.send(JSON.stringify({ goAway: { timeLeft: '50s' } }));
    await wait(100);
    gem.socket.close(1011);
    await until('the new session', () => live[n]?.got.length);
    await wait(600);
    live[n].socket.send(JSON.stringify({ serverContent: { turnComplete: true } }));
    await wait(800);
    assert.equal(live.length, n + 1);
    c.ws.terminate();
  }],
  ['a screenshot dropped during a Gemini swap is not announced', async () => {
    const { c, gem } = await lesson(), n = live.length;
    gem.socket.send(JSON.stringify({ goAway: { timeLeft: '10s' } }));
    await until('the swap', () => c.of('debug').some(d => /Reopening/.test(d.message)));
    c.send({ type: 'vision_screenshot', base64: 'AAAA' });
    await until('the resume note', () => live[n]?.got.some(m => m.realtimeInput?.text?.startsWith('[RESUME]')));
    await wait(100);
    assert.ok(!live[n].got.some(m => m.realtimeInput?.text?.includes('screenshot')));
    c.ws.terminate();
  }],
  ['a file shared during the lesson reaches a later fresh session', async () => {
    const { c, gem } = await lesson(), n = live.length;
    share(c, 'handout.txt', Buffer.from('HANDOUTFACT about cells'));
    await until('it to be read', () => c.of('material_processed').length);
    gem.socket.send(JSON.stringify({ goAway: { timeLeft: '10s' } }));
    await until('the new session', () => live[n]?.got.length);
    assert.ok(JSON.stringify(live[n].got[0].setup.systemInstruction).includes('HANDOUTFACT'));
    assert.ok(c.of('session_context').at(-1).materialsContext.includes('HANDOUTFACT'));
    c.ws.terminate();
  }],
  ['long files shared when the context is already full are still kept', async () => {
    const { c } = await lesson();
    for (const n of [1, 2, 3, 4, 5]) {
      share(c, `notes${n}.txt`, Buffer.from(`FILE-${n} ` + 'a'.repeat(20_000)));
      await until('it to be read', () => c.of('material_processed').length === n);
    }
    const kept = c.of('session_context').at(-1).materialsContext;
    assert.deepEqual(kept.match(/FILE-\d/g), ['FILE-4', 'FILE-5'], 'the newest files make way for older ones');
    assert.ok(kept.length <= 60_000);
    c.ws.terminate();
  }],
  ['linked pages make room for a new file before the notes do', async () => {
    const page = (n: number) => `\n\n---\n[The teacher shared a link: https://x.y/${n}]\nPage context:\n${'p'.repeat(6_000)}`;
    const { c } = await lesson({}, d => d.send({ type: 'resume', token: { v: 1 }, materialsContext: 'NOTESTART ' + 'n'.repeat(40_000) + page(1) + page(2) + page(3) }));
    share(c, 'late.txt', Buffer.from('LATEFILE ' + 'f'.repeat(15_000)));
    await until('it to be read', () => c.of('material_processed').length);
    const kept = c.of('session_context').at(-1).materialsContext;
    assert.ok(kept.startsWith('NOTESTART') && kept.includes('LATEFILE'), 'notes and file are both there');
    c.ws.terminate();
  }],
  ['a connection that went silent gives up its place and its Gemini session', async () => {
    const real = globalThis.setInterval;
    // The server pings every 25 s; only those timers are shortened.
    globalThis.setInterval = ((f: () => void, ms: number) => real(f, ms === 25_000 ? 150 : ms)) as typeof setInterval;
    try {
      const gone = (await lesson()).c, quiet = (await lesson()).c, slow = (await lesson()).c, idle = (await lesson()).c;
      const was = closed;
      (gone.ws as any)._socket.pause(); // reads nothing and says nothing: no pong, no close
      for (const c of [quiet, slow]) (c.ws as any).pong = () => {}; // alive, but its pongs never arrive
      const talk = real(() => quiet.send({ type: 'media_state' }), 50);
      // A message still arriving: the header of a 1,000-byte text frame, then a byte at a time.
      (slow.ws as any)._socket.write(Buffer.from([0x81, 0xfe, 0x03, 0xe8, 0, 0, 0, 0]));
      const drip = real(() => (slow.ws as any)._socket.write('a'), 50);
      await wait(700);
      clearInterval(talk); clearInterval(drip);
      assert.equal(closed - was, 1, 'only the silent one lost its Gemini session');
      assert.deepEqual([quiet, slow, idle].map(c => c.code), [undefined, undefined, undefined]);
      for (const c of [gone, quiet, slow, idle]) c.ws.terminate();
    } finally { globalThis.setInterval = real; }
  }],
  ['a Chinese sentence gets a coaching tip, though it has no spaces', async () => {
    const { c } = await lesson();
    const n = () => prompts.filter(p => p.includes('Write ONE coaching tip')).length;
    const before = n();
    c.send({ type: 'text_input', text: '光合作用是植物利用光能把二氧化碳和水变成有机物并且放出氧气的过程。' });
    await until('a coaching call', () => n() > before);
    c.ws.close();
  }],
  ['a typed lesson is summarised for a fresh session, like a spoken one', async () => {
    const { c } = await lesson();
    for (let i = 0; i < 10; i++) c.send({ type: 'text_input', text: `TYPEDLINE${i} about cells` });
    await until('the summary request', () => prompts.some(p => p.includes('summarize what has been covered') && p.includes('TYPEDLINE0')));
    c.ws.terminate();
  }],
  ['a page that lost its connection gets its own place back at a full address', async () => {
    const ip = freshIp();
    const { c } = await lesson({ ip });
    c.send({ type: 'text_input', text: 'hi' });
    await until('the token', () => c.of('session_state').length);
    const { key } = c.of('session_state').at(-1).resumeToken;
    const others = await Promise.all(Array.from({ length: 39 }, () => connect({ ip })));
    for (const resume of ['1', '', crypto.randomUUID()]) assert.match(String(await open({ ip, query: 'topic=x&resume=' + resume })), /429/);
    const back = await connect({ ip, query: 'topic=x&resume=' + key });
    await until('the old connection to end', () => c.code !== undefined);
    assert.ok(others.every(o => o.code === undefined), 'nobody else is cut off');
    assert.match(String(await open({ ip, query: 'topic=x&resume=' + key })), /429/); // a key works once, and the count is right
    for (const o of [back, ...others]) o.ws.close();
  }],
  ['a reconnect tells the student each line once', async () => {
    let { c } = await lesson();
    c.send({ type: 'text_input', text: 'ONLYFACT about water' });
    await until('the token', () => c.of('session_state').length);
    for (let i = 0; i < 2; i++) {
      const token = c.of('session_state').at(-1).resumeToken, n = live.length;
      c.ws.terminate();
      c = await connect();
      c.send({ type: 'resume', token: { ...token, handles: {} } });
      c.send({ type: 'ready_to_start' });
      await until('the resume note', () => live[n]?.got.length >= 2);
      assert.equal(live[n].got.map(m => m.realtimeInput?.text ?? '').find(t => t.startsWith('[RESUME]'))!.split('ONLYFACT').length - 1, 1);
      c.send({ type: 'set_persona', persona: 'skeptic' }); // pushes a fresh token
      await until('the next token', () => c.of('session_state').length);
    }
    c.ws.terminate();
  }],
  ['one address cannot make the server fetch links without limit', async () => {
    const real = dns.lookup;
    let looked = 0;
    dns.lookup = ((host: string, o: any, cb: any) => (host.endsWith('.ratelimit.example') ? (looked++, cb(new Error('no such host'))) : (real as any)(host, o, cb))) as any;
    try {
      const { c } = await lesson();
      for (let i = 0; i < 20; i++) c.send({ type: 'text_input', text: `http://a${i}.ratelimit.example and http://b${i}.ratelimit.example` });
      await until('an answer for every message', () => c.of('notice').length >= 20, 15_000);
      assert.equal(looked, 30);
      c.ws.close();
    } finally { dns.lookup = real; }
  }],
  ['a resumed lesson without a Gemini handle still gets the materials', async () => {
    const { gem, c } = await lesson({}, c => c.send({ type: 'resume', token: { v: 1 }, materialsContext: 'NOTESWORD about osmosis' }));
    assert.match(JSON.stringify(gem.got[0].setup), /NOTESWORD/);
    c.ws.close();
  }],
  ['asking for the reflection twice writes it once', async () => {
    const { c } = await lesson();
    c.send({ type: 'text_input', text: 'Osmosis moves water.' });
    c.send({ type: 'request_reflection' }); c.send({ type: 'request_reflection' });
    await until('a reflection', () => c.of('reflection').length);
    await wait(300);
    assert.equal(c.of('reflection').length, 1);
    c.ws.close();
  }],
  ['Learn says when only the start of a long file was kept', async () => {
    const res = await fetch(H + '/api/learn/material', { method: 'POST', body: 'a'.repeat(30_000), headers: { origin: OK, 'x-forwarded-for': freshIp(), 'content-type': 'text/plain', 'x-file-name': 'long.txt', connection: 'close' } });
    const out = await res.json() as any;
    assert.deepEqual([out.truncated, out.chars], [true, 24_000]);
  }],
  ['a file read during a lesson gives its upload memory back', async () => {
    // 12 files of 11 MB are more than the 100 MB all visitors share.
    for (let n = 0; n < 6; n++) {
      const { c } = await lesson();
      for (const i of [0, 1]) share(c, `big${n}-${i}.txt`, 11 * MB);
      await until('both files', () => c.of('material_processed').length === 2, 10_000);
      assert.deepEqual(c.of('material_processed').filter(m => m.failed), []);
      c.ws.close();
    }
  }],
  ['a connection that never starts is closed, a started lesson is not', async () => {
    const real = globalThis.setTimeout;
    globalThis.setTimeout = ((f: any, ms?: number, ...a: any[]) => real(f, ms === 300_000 ? 300 : ms, ...a)) as any;
    try {
      const { c } = await lesson();
      const idle = await connect();
      await until('the idle one is closed', () => idle.code === 1008);
      assert.equal(c.code, undefined);
      c.ws.close();
      const slow = await connect(); // each full piece of a file starts the wait again
      for (let i = 0; i < 5; i++) {
        slow.ws.send(JSON.stringify({ type: 'material_file', name: 'a.txt', base64: 'A'.repeat(140_000), last: false }));
        await new Promise(r => real(r, 150));
      }
      assert.equal(slow.code, undefined);
      await until('it is closed once the pieces stop', () => slow.code === 1008);
      // Neither small pieces nor a start that is 31 minutes old keep it open.
      const clock = Date.now;
      for (const [size, late] of [[40_000, 0], [140_000, 31 * 60_000]]) {
        const held = await connect();
        Date.now = () => clock() + late;
        for (let i = 0; i < 6 && held.code === undefined; i++) {
          held.ws.send(JSON.stringify({ type: 'material_file', name: 'a.txt', base64: 'A'.repeat(size), last: false }));
          await new Promise(r => real(r, 150));
        }
        Date.now = clock;
        assert.equal(held.code, 1008, `${size} bytes, ${late} ms after the start`);
      }
    } finally { globalThis.setTimeout = real; }
  }],
  ['the student is told of a new persona, and what is switched on', async () => {
    const { c, gem } = await lesson();
    c.send({ type: 'set_persona', persona: 'skeptic' });
    c.send({ type: 'media_state', camera: true, whiteboard: false });
    await until('both notes', () => /changed which student you are.*Camera ON\. \[MEDIA\] Whiteboard OFF/.test(JSON.stringify(gem.got)));
    c.ws.close();
  }],
  ['asking aloud for another language switches the lesson', async () => {
    const { c, gem } = await lesson();
    c.send({ type: 'speech_start' });
    gem.socket.send(JSON.stringify({ serverContent: { inputTranscription: { text: 'Please switch to Chinese.' } } }));
    await wait(50);
    c.send({ type: 'speech_end' });
    await until('the switch', () => c.of('language_changed').length);
    assert.equal(c.of('language_changed')[0].language, 'Simplified Chinese');
    c.ws.close();
  }],
  ['a short spoken request for English is heard word by word in a Chinese lesson', async () => {
    const { c, gem } = await lesson({ query: 'topic=x&language=Simplified%20Chinese' });
    c.send({ type: 'speech_start' });
    for (const text of ['Please', ' speak', ' English.']) gem.socket.send(JSON.stringify({ serverContent: { inputTranscription: { text } } }));
    await wait(50);
    c.send({ type: 'speech_end' });
    await until('the switch', () => c.of('language_changed').length);
    assert.equal(c.of('language_changed')[0].language, 'English');
    c.ws.close();
  }],
  ['one sentence goes back to the language of the lesson, but does not start a new one', async () => {
    const say = (gem: any, text: string) => gem.socket.send(JSON.stringify({ serverContent: { inputTranscription: { text } } }));
    const english = 'So plants use the light to make their food, and that is why they need it. ', chinese = '植物需要阳光才能生长。';
    const { c, gem } = await lesson({ query: 'topic=x&language=Simplified%20Chinese' });
    c.send({ type: 'speech_start' });
    say(gem, english); await until('English', () => c.of('language_changed').length === 1);
    say(gem, english); for (const ch of chinese) say(gem, ch);
    await until('Chinese again', () => c.of('language_changed')[1]?.language === 'Simplified Chinese');
    await until('the whole sentence', () => c.of('teacher_transcript').map(m => m.text).join('').endsWith(chinese));
    c.ws.close();
    const { c: e, gem: g } = await lesson();
    e.send({ type: 'speech_start' });
    say(g, english); say(g, chinese); say(g, english);
    await until('both', () => e.of('teacher_transcript').length >= 2);
    assert.equal(e.of('language_changed').length, 0);
    e.ws.close();
    const { c: z, gem: h } = await lesson({ query: 'topic=x&language=Simplified%20Chinese' });
    z.send({ type: 'speech_start' });
    say(h, '这叫'); say(h, ' photosynthesis'); say(h, '。好的');
    await until('the term', () => z.of('teacher_transcript').some(m => m.text.includes('好的')));
    assert.equal(z.of('language_changed').length, 0); // a term is not a switch to English
    z.ws.close();
  }],
  ['speech that switches the lesson keeps every word in the order spoken, however the chunks are cut', async () => {
    const chinese = '水在100度沸腾，不是90度，这个很重要，大家要记住它。';
    for (const chunks of [['水在', '100度', '沸腾，', '不是', '90度，', '这个很重要，', '大家要记住它。'], ['水在1', ...chinese.slice(3).match(/.{1,3}/g)!]]) {
      const { c, gem } = await lesson({ query: 'topic=x&language=Spanish' });
      c.send({ type: 'speech_start' });
      for (const text of chunks) gem.socket.send(JSON.stringify({ serverContent: { inputTranscription: { text } } }));
      const shown = () => c.of('teacher_transcript').map(m => m.text).join('');
      await until(`the whole sentence, got ${chunks[0]}`, () => shown().endsWith('它。'));
      assert.equal(shown(), chinese);
      c.ws.close();
    }
    // Without a switch the number said after a foreign word still comes out, at the end of the turn.
    const { c, gem } = await lesson();
    c.send({ type: 'speech_start' });
    for (const text of ['The number is', ' 水', ' 100']) gem.socket.send(JSON.stringify({ serverContent: { inputTranscription: { text } } }));
    await wait(50);
    c.send({ type: 'speech_end' });
    await until('the number', () => c.of('teacher_transcript').map(m => m.text).join('') === 'The number is 100');
    c.ws.close();
  }],
  ['a Latin word cut across chunks is removed whole or kept whole, and the last one comes out at the end of the turn', async () => {
    const { c, gem } = await lesson({ query: 'topic=x&language=Hindi' });
    const say = (serverContent: object) => gem.socket.send(JSON.stringify({ serverContent }));
    const of = (type: string) => c.of(type).map(m => m.text).join('');
    c.send({ type: 'speech_start' });
    for (const text of ['हम Py', 'thon में D', 'N', 'A पढ़ते हैं D', 'NA']) say({ inputTranscription: { text } });
    for (const text of ['ठीक Py', 'thon और p', 'H']) say({ outputTranscription: { text } });
    say({ interrupted: true });
    say({ turnComplete: true });
    await wait(50);
    c.send({ type: 'speech_end' });
    await until('the last word', () => of('teacher_transcript').endsWith('DNA'));
    assert.equal(of('teacher_transcript'), 'हम में DNA पढ़ते हैं DNA');
    assert.equal(of('transcript'), 'ठीक और pH');
    c.ws.close();
  }],
  ['a held-back word stays on its side of a reply and of a typed line, and is not lost to a reflection or a reopened session', async () => {
    const hindi = { query: 'topic=x&language=Hindi' };
    const say = (gem: any, serverContent: object) => gem.socket.send(JSON.stringify({ serverContent }));
    const hear = (gem: any, text: string) => say(gem, { inputTranscription: { text } });
    const reply = (gem: any, text: string) => say(gem, { outputTranscription: { text } });
    const start = (c: any) => { c.send({ type: 'speech_start' }); c.ws.send(Buffer.alloc(320)); }; // words are shown only once there is audio
    const lines = (c: any) => c.got.filter((m: any) => /transcript$/.test(m.type)).map((m: any) => `${m.type[0]}:${m.text.trim()}`).join('|');
    for (const next of [(c: any, gem: any) => reply(gem, 'अच्छा '), (c: any) => c.send({ type: 'text_input', text: 'आगे' })]) {
      const { c, gem } = await lesson(hindi);
      start(c);
      hear(gem, 'यह है DNA');
      await until('the first words', () => lines(c));
      c.send({ type: 'speech_end' });
      await wait(100);
      next(c, gem);
      await until('the term', () => lines(c).includes('DNA'), 500);
      assert.ok(lines(c).startsWith('t:यह है|t:DNA'), lines(c));
      c.ws.close();
    }
    const { c, gem } = await lesson(hindi);
    start(c);
    hear(gem, 'यह है DNA'); reply(gem, 'ठीक pH');
    await until('both begun', () => c.of('transcript').length && c.of('teacher_transcript').length);
    c.send({ type: 'request_reflection' });
    await until('both ended', () => lines(c).includes('DNA') && lines(c).includes('pH'));
    c.ws.close();
    const { c: d, gem: g } = await lesson(hindi);
    reply(g, 'ठीक pH');
    await until('the reply', () => d.of('transcript').length);
    const sessions = live.length;
    g.socket.close();
    await until('its last word', () => lines(d).includes('pH'));
    await until('the new session', () => live.length > sessions); // or the next lesson takes it for its own
    d.ws.close();
    // In English: numbers held behind a foreign word, with no space of their own.
    const { c: e, gem: h } = await lesson();
    start(e);
    for (const text of ['The number is', '水100']) hear(h, text);
    await until('the first words', () => lines(e));
    e.send({ type: 'request_reflection' });
    await until('the number', () => e.of('teacher_transcript').map((m: any) => m.text).join('') === 'The number is 100');
    e.ws.close();
  }],
  ['nothing of the student reaches the page ahead of what is still held of the line the teacher spoke', async () => {
    const audio = { modelTurn: { parts: [{ inlineData: { data: 'AAAA' } }] } }, words = { outputTranscription: { text: 'अच्छा ' } };
    const signs: [string, object[]][] = [['audio first', [audio, words]], ['words first', [words]], ['the end alone', [{ turnComplete: true }]],
      ['a word of the line after the audio', [audio, { inputTranscription: { text: ' pH' } }, words]]];
    for (const [name, reply] of signs) {
      const { c, gem } = await lesson({ query: 'topic=x&language=Hindi' });
      const say = (serverContent: object) => gem.socket.send(JSON.stringify({ serverContent }));
      c.send({ type: 'speech_start' });
      c.ws.send(Buffer.alloc(320));
      say({ inputTranscription: { text: 'यह है DNA' } });
      await until('the first words', () => c.of('teacher_transcript').length);
      c.send({ type: 'speech_end' });
      await wait(100);
      for (const part of reply) say(part);
      const late = name.startsWith('a word') ? 'pH' : 'DNA';
      await until(name, () => c.of('teacher_transcript').some(m => m.text.includes(late)) && c.got.some(m => /^(transcript|turn_complete)$/.test(m.type)), 600);
      const order = c.got.filter(m => /^(teacher_transcript|transcript|audio|turn_complete)$/.test(m.type)).map(m => ({ teacher_transcript: 'T', transcript: 's', audio: 'a', turn_complete: 'e' } as any)[m.type]).join('');
      assert.ok(!/[se].*T/.test(order), `${name}: ${order}`);
      c.ws.close();
    }
    // A number held behind a foreign word, and a session that is reopened in the middle of a reply.
    const { c, gem } = await lesson();
    const say = (serverContent: object) => gem.socket.send(JSON.stringify({ serverContent }));
    c.send({ type: 'speech_start' });
    c.ws.send(Buffer.alloc(320));
    for (const text of ['The number is', ' 水', ' 100']) say({ inputTranscription: { text } });
    c.send({ type: 'speech_end' });
    say(audio);
    say({ outputTranscription: { text: 'Good ' } });
    await until('the number', () => c.of('teacher_transcript').map(m => m.text).join('') === 'The number is 100', 600);
    say({ inputTranscription: { text: ' 水 200' } });
    await wait(50);
    const sessions = live.length;
    gem.socket.close();
    await until('the second number', () => c.of('teacher_transcript').some(m => m.text.includes('200')), 600);
    await until('the new session', () => live.length > sessions); // or the next lesson takes it for its own
    const types = c.got.map(m => m.type);
    assert.ok(types.lastIndexOf('teacher_transcript') < types.indexOf('turn_complete'));
    c.ws.close();
    await until('the new session', () => live.length > sessions + 1).catch(() => {});
    // The reply's first audio, then the rest of the line: held words still come with the switch, a half word stays hidden.
    for (const [query, first, ended, late, want] of [
      ['topic=x', ['水在'], true, '100度沸腾，很重要', '水在100度沸腾，很重要'],
      ['topic=x&language=Hindi', ['हम', ' Py'], false, 'thon में', 'हम में'],
    ] as const) {
      const { c: d, gem: g } = await lesson({ query });
      const tell = (serverContent: object) => g.socket.send(JSON.stringify({ serverContent }));
      const shown = () => d.of('teacher_transcript').map(m => m.text).join('').replace(/\s/g, '');
      d.send({ type: 'speech_start' });
      d.ws.send(Buffer.alloc(320));
      for (const text of first) tell({ inputTranscription: { text } });
      await wait(100);
      if (ended) d.send({ type: 'speech_end' });
      await wait(100);
      tell(audio);
      tell({ outputTranscription: { text: 'Good ' } });
      tell({ inputTranscription: { text: late } });
      const line = want.replace(/\s/g, '');
      await until(`the whole line, not ${shown()}`, () => shown().length >= line.length);
      assert.equal([...shown()].sort().join(''), [...line].sort().join(''));
      d.ws.close();
    }
  }],
  ['oversized audio is ignored; normal messages pass', async () => {
    const { c, gem } = await lesson();
    c.ws.send(Buffer.alloc(0.9 * MB));
    c.send({ type: 'text_input', text: 'y'.repeat(9_000) });
    await until('typed text', () => JSON.stringify(gem.got).includes('yyy'));
    c.ws.send(Buffer.alloc(4096, 1));
    await until('audio after the blackout', () => gem.got.some(m => m.realtimeInput?.audio), 4_000);
    assert.ok(gem.got.every(m => JSON.stringify(m).length < 20_000));
    assert.equal(gem.got.find(m => m.realtimeInput?.text?.startsWith('yyy')).realtimeInput.text.length, 8_000);
    c.ws.close();
  }],
  ['a reply cut off by a Gemini close is its own finished turn', async () => {
    const { c, gem } = await lesson(), n = live.length;
    gem.socket.send(JSON.stringify({ serverContent: { outputTranscription: { text: 'cut off mid' } } }));
    await until('the words', () => c.of('transcript').length);
    gem.socket.close(1007, 'x');
    await until('the new session', () => live[n]?.got.length);
    await until('turn_complete', () => c.of('turn_complete').length);
    live[n].socket.send(JSON.stringify({ serverContent: { outputTranscription: { text: 'next reply' } } }));
    live[n].socket.send(JSON.stringify({ serverContent: { turnComplete: true } }));
    await until('the second', () => c.of('turn_complete').length === 2);
    c.send({ type: 'text_input', text: 'ok' });
    await until('the log', () => c.of('session_state').at(-1)?.resumeToken.logTail.some((e: any) => e.text === 'ok'));
    assert.deepEqual(c.of('session_state').at(-1).resumeToken.logTail.map((e: any) => e.text), ['cut off mid', 'next reply', 'ok']);
    c.ws.terminate();
  }],
  ['a reply being spoken when goAway comes is finished first', async () => {
    const { c, gem } = await lesson(), n = live.length;
    const say = (serverContent: object) => gem.socket.send(JSON.stringify({ serverContent }));
    say({ outputTranscription: { text: 'half a' } });
    await until('the words', () => c.of('transcript').length);
    gem.socket.send(JSON.stringify({ goAway: { timeLeft: '10s' } }));
    await wait(300);
    assert.equal(live.length, n);
    say({ outputTranscription: { text: ' sentence' } });
    say({ turnComplete: true });
    await until('the new session', () => live[n]?.got.length);
    assert.deepEqual(c.of('transcript').map((m: any) => m.text), ['half a', ' sentence']);
    c.ws.terminate();
  }],
  ['a line typed as the last reply ends is answered before a goAway swap', async () => {
    const { c, gem } = await lesson(), n = live.length;
    const say = (serverContent: object) => gem.socket.send(JSON.stringify({ serverContent }));
    await until('the greeting', () => gem.got.some(m => m.realtimeInput?.text));
    say({ outputTranscription: { text: 'the last reply' } });
    await until('the words', () => c.of('transcript').length);
    c.send({ type: 'text_input', text: 'LATELINE' });
    await until('the line', () => gem.got.some(m => m.realtimeInput?.text === 'LATELINE'));
    gem.socket.send(JSON.stringify({ goAway: { timeLeft: '50s' } }));
    say({ turnComplete: true }); // the last reply's, already on its way
    await wait(500); // a new Gemini session takes 150 ms here
    assert.equal(live.length, n, 'swapped before the typed line was answered');
    say({ turnComplete: true });
    await until('the new session', () => live[n]?.got.length);
    c.ws.terminate();
  }],
  ['a replaced Gemini session cannot add to the next reply', async () => {
    const { c, gem } = await lesson(), n = live.length;
    const say = (s: typeof gem, serverContent: object) => s.socket.send(JSON.stringify({ serverContent }));
    gem.socket.send(JSON.stringify({ goAway: { timeLeft: '10s' } }));
    say(gem, { outputTranscription: { text: 'LATEWORDS' } }); // already on its way
    await until('the new session', () => live[n]?.got.length);
    await wait(50);
    say(live[n], { outputTranscription: { text: 'fresh reply' } });
    say(live[n], { turnComplete: true });
    await until('the reply', () => c.of('turn_complete').length);
    assert.deepEqual(c.of('transcript').map((m: any) => m.text), ['fresh reply']);
    c.ws.terminate();
  }],
  ['malformed messages never end a lesson', async () => {
    const { c, gem } = await lesson({ query: 'topic=x&persona=constructor' });
    assert.match(JSON.stringify(gem.got[0]), /enthusiastic and eager/);
    for (const bad of ['null', '5', '"x"', '[]', '{', '{"type":"material_file"}', '{"type":"set_persona","persona":"__proto__"}', '{"type":"speech_end","media":7}']) c.ws.send(bad);
    c.send({ type: 'text_input', text: 'alive' });
    await until('lesson to go on', () => JSON.stringify(gem.got).includes('alive'));
    assert.equal(c.of('persona_changed').length, 0);
    c.ws.close();
  }],
  ['a reconnect keeps the start of the lesson for the reflection', async () => {
    const { c, gem } = await lesson();
    c.send({ type: 'text_input', text: 'FIRSTFACT about cells' + ' and more'.repeat(700) + ' LONGFACT' });
    for (let i = 1; i <= 35; i++) {
      c.send({ type: 'text_input', text: `point ${i}` });
      gem.socket.send(JSON.stringify({ serverContent: { outputTranscription: { text: `reply ${i}` } } }));
      gem.socket.send(JSON.stringify({ serverContent: { turnComplete: true } }));
    }
    // Typing pushes a token, so type until one holds every reply.
    await until('the replies', () => c.of('transcript').length === 35);
    c.send({ type: 'text_input', text: 'last point' });
    await until('the log', () => JSON.stringify(c.of('session_state').at(-1))?.includes('last point'));
    const token = c.of('session_state').at(-1).resumeToken;
    c.ws.terminate();
    const d = (await lesson({}, d => d.send({ type: 'resume', token }))).c;
    d.send({ type: 'request_reflection' });
    d.send({ type: 'text_input', text: 'and one more' });
    await until('the reflection', () => d.of('reflection').length);
    assert.ok(prompts.some(p => p.includes('topicsCovered') && p.includes('FIRSTFACT') && p.includes('LONGFACT')));
    d.ws.terminate();
  }],
  ['a link does not push notes that fill the space out', async () => {
    const full = 'NOTESTART ' + 'n'.repeat(59_980);
    const { c, gem } = await lesson({}, d => d.send({ type: 'resume', token: { v: 1 }, materialsContext: full }));
    const real = http.get; // the page the link leads to, without leaving this computer
    http.get = ((u: any, o: any, cb: any) => u.host !== 'full.example' ? (real as any)(u, o, cb)
      : (queueMicrotask(() => cb(Object.assign(Readable.from([Buffer.from('LINKPAGE words')]), { statusCode: 200, headers: { 'content-type': 'text/plain' } }))), new EventEmitter())) as any;
    try {
      c.send({ type: 'text_input', text: 'read http://full.example/a please' });
      await until('the student to get the page', () => JSON.stringify(gem.got).includes('LINKPAGE'));
    } finally { http.get = real; }
    for (const m of c.of('session_context')) assert.ok(m.materialsContext.length <= 60_000, `${m.materialsContext.length}`);
    c.ws.terminate();
  }],
  ['a page still being fetched when the connection drops is fetched by the next one', async () => {
    const real = dns.lookup, asked: any[] = [];
    dns.lookup = ((host: string, o: any, cb: any) => (host === 'slow.example' ? asked.push(cb) : (real as any)(host, o, cb))) as any;
    try {
      const { c } = await lesson();
      c.send({ type: 'text_input', text: 'read http://slow.example/a please' });
      await until('the fetch', () => asked.length === 1 && c.of('session_state').length);
      const token = c.of('session_state').at(-1).resumeToken;
      assert.deepEqual(token.links, ['http://slow.example/a']);
      c.ws.terminate();
      const d = (await lesson({}, d => d.send({ type: 'resume', token }))).c;
      await until('the second fetch', () => asked.length === 2);
      d.send({ type: 'text_input', text: 'hello' });
      await until('a token that still has it', () => d.of('session_state').at(-1)?.resumeToken.links.length === 1);
      asked[1](new Error('no such host'));
      await until('the teacher is told', () => d.of('notice').some(n => n.message.includes('slow.example')));
      await until('a token without it', () => d.of('session_state').at(-1).resumeToken.links.length === 0);
      asked[0](new Error('no such host'));
      d.ws.terminate();
    } finally { dns.lookup = real; }
  }],
  ['text held for a Gemini that never opens reaches the next connection once', async () => {
    const { c, gem } = await lesson(), n = live.length;
    await until('the greeting', () => gem.got.some(m => m.realtimeInput?.text));
    refuseLive = true;
    gem.socket.send(JSON.stringify({ goAway: { timeLeft: '10s' } }));
    await until('the swap', () => c.of('debug').some(d => /Reopening/.test(d.message)));
    c.send({ type: 'text_input', text: 'HELDQUESTION' });
    await until('the handover', () => c.of('session_handover').length);
    const token = c.of('session_handover')[0].resumeToken;
    refuseLive = false;
    c.ws.terminate();
    const { c: d, gem: next } = await lesson({}, d => d.send({ type: 'resume', token }));
    const texts = () => next.got.map(m => m.realtimeInput?.text).filter(Boolean) as string[];
    await until('the question', () => texts().includes('HELDQUESTION'));
    assert.match(texts()[0], /^\[RESUME\]/);
    assert.equal(texts().filter(t => t === 'HELDQUESTION').length, 1);
    await until('a token without it', () => d.of('session_state').at(-1)?.resumeToken.held.length === 0);
    d.ws.terminate();
    assert.equal(live.length, n + 1);
  }],
  ['a Gemini swap before anyone has spoken still asks the open question', async () => {
    const { c, gem } = await lesson({}, c => c.send({ type: 'seed_question', question: 'WHYWALLS?' })), n = live.length;
    gem.socket.send(JSON.stringify({ goAway: { timeLeft: '10s' } }));
    await until('the question', () => live[n]?.got.some(m => m.realtimeInput?.text?.includes('WHYWALLS?')));
    c.ws.terminate();
  }],
  ['a forged resume token cannot send Gemini more held text than a real one', async () => {
    const token = { v: 1, held: Array.from({ length: 33 }, (_, i) => `FORGED${i} ` + 'a'.repeat(30_000)) };
    const { c, gem } = await lesson({}, c => c.send({ type: 'resume', token }));
    const texts = () => gem.got.map(m => m.realtimeInput?.text).filter(t => t?.startsWith('FORGED')) as string[];
    await until('the held text', () => texts().length);
    await wait(100);
    assert.ok(texts().every(t => t.length <= 8_000), 'per message');
    assert.ok(texts().join('').length <= 30_000, `${texts().join('').length} characters`);
    c.ws.terminate();
  }],
  ['resume data is trimmed and accepted once', async () => {
    const token = (word: string, handle: unknown) => ({ type: 'resume', token: { v: 1, handles: { solo: handle, evil: 'h' }, digest: '', logTail: [{ role: 'teacher', name: 'n'.repeat(500), text: word + 'z'.repeat(9_000) }] } });
    const { c, gem } = await lesson({}, c => { c.send(token('first', 'handle-1')); c.send(token('second', 'handle-2')); });
    assert.equal(gem.got[0].setup.sessionResumption.handle, 'handle-1');
    c.send({ type: 'text_input', text: 'hi' });
    await until('session_state', () => c.of('session_state').length);
    const log = c.of('session_state')[0].resumeToken.logTail;
    assert.equal(log.length, 2);
    assert.match(log[0].text, /^first/);
    c.ws.close();
    const long = await lesson({}, c => c.send(token('x', 'h'.repeat(5_000))));
    assert.equal(long.gem.got[0].setup.sessionResumption.handle, undefined);
    long.c.ws.close();
  }],
  ['the rest of a resume token is not kept in memory', async () => {
    const token = '{"v":1,"x":[' + '{},'.repeat(330_000) + '{}]}'; // 1 MB of text, about 20 MB once parsed
    const all = await Promise.all(Array.from({ length: 20 }, () => connect({ ip: '198.51.100.77' })));
    for (const c of all) { c.ws.send(`{"type":"resume","token":${token}}`); await wait(20); }
    assert.equal(await fetch(H + '/').then(r => r.status), 200);
    for (const c of all) c.ws.close();
    await wait(100);
  }],
  ['what the page says about its camera cannot fill a prompt', async () => {
    const { c, gem } = await lesson(), was = prompts.length;
    c.send({ type: 'speech_start' });
    gem.socket.send(JSON.stringify({ serverContent: { inputTranscription: { text: 'memory cells remember an invader for many years so the body answers faster' } } }));
    await until('transcript', () => c.of('teacher_transcript').length);
    c.send({ type: 'speech_end', media: { camera: 'A'.repeat(500_000) } });
    await until('coaching', () => c.of('coaching_tip').length);
    assert.ok(prompts.slice(was).every(p => p.length < 50_000));
    c.ws.close();
  }],
  ['a PDF is read, and a small one that unpacks to 600 MB is stopped early', async () => {
    const pdf = (page: Buffer, blanks = 0) => {
      const stream = deflateSync(deflateSync(page));
      const objs = ['<</Type/Catalog/Pages 2 0 R>>', `<</Type/Pages/Kids[3 0 R${Array.from({ length: blanks }, (_, i) => ` ${6 + i} 0 R`).join('')}]/Count ${1 + blanks}>>`,
        '<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 800]/Contents 4 0 R/Resources<</Font<</F 5 0 R>>>>>>',
        `<</Length ${stream.length}/Filter[/FlateDecode/FlateDecode]>>\nstream\n${stream.toString('latin1')}\nendstream`,
        '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>', ...Array(blanks).fill('<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 800]>>')];
      let out = '%PDF-1.7\n', xref = `xref\n0 ${6 + blanks}\n0000000000 65535 f \n`;
      objs.forEach((o, i) => { xref += String(out.length).padStart(10, '0') + ' 00000 n \n'; out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
      return Buffer.from(`${out}${xref}trailer<</Size ${6 + blanks}/Root 1 0 R>>\nstartxref\n${out.length}\n%%EOF`, 'latin1');
    };
    const read = await pdfTextLayer(pdf(Buffer.from('BT /F 12 Tf 50 700 Td (Cells divide) Tj ET')));
    assert.match(read.text, /Cells divide/);
    assert.equal(read.pages, 1);
    // A typed cover on scanned pages: the text is used, and the pages nobody could read are named.
    const typed = Buffer.from(`BT /F 1 Tf 50 700 Td (${'Cells divide. '.repeat(80)}) Tj ET`);
    assert.match((await readPdf({} as any, pdf(typed, 4), 'a.pdf')).text, /^\[Pages with little or no readable text, perhaps scans or pictures: 2, 3, 4, 5\]\n\nCells/);
    assert.match((await readPdf({} as any, pdf(typed), 'a.pdf')).text, /^Cells/);
    // Windows reports a killed process as "exited 1".
    await assert.rejects(pdfTextLayer(pdf(Buffer.alloc(600 * MB, 0x20))), /PDF text worker (killed|exited 1$)/);
  }],
  ['8-9. Gemini routes: origin, size and rate', async () => {
    for (const [path, body] of [['/api/learn/explain', { topic: 't', language: 9 }], ['/api/learn/extras', { topic: 't', text: 'x', language: {} }], ['/api/cleanup-transcript', { text: 'hi', language: 9 }]] as const)
      assert.notEqual(await post(path, JSON.stringify(body)), 500, path);
    const paths = { '/api/cleanup-transcript': 65, '/api/learn/explain': 257, '/api/learn/extras': 65, '/api/learn/visual': 65, '/api/learn/material': 8 * 1024 + 1 };
    for (const [path, kb] of Object.entries(paths)) {
      assert.equal(await post(path, '{}', { origin: 'https://evil.example' }), 403, path);
      const small = await post(path, '{}'); assert.ok([400, 200].includes(small as number), path + ' ' + small);
      const big = await post(path, 'x'.repeat(kb * 1024)); assert.ok([413, 'reset'].includes(big), path + ' ' + big);
    }
    const ip = freshIp();
    const burst = await Promise.all(Array.from({ length: 35 }, () => post('/api/learn/visual', '{}', { ip })));
    assert.equal(burst.filter(s => s === 429).length, 5);
    // Cleanup is limited by characters: a class of 30 talking at once passes, a script sending the longest text does not.
    const said = JSON.stringify({ text: 'a'.repeat(8_000), mode: 'final' });
    const long = [];
    for (let i = 0; i < 10; i++) long.push(...await Promise.all(Array.from({ length: 20 }, () => post('/api/cleanup-transcript', said, { ip }))));
    assert.equal(long.filter(s => s === 200).length, 187); // 1.5 million characters
    assert.equal(await post('/api/cleanup-transcript', JSON.stringify({ text: 'a'.repeat(8_001) })), 413);
    assert.equal(await post('/api/cleanup-transcript', JSON.stringify({ text: 'a cell', topic: 5, speaker: {}, context: [] })), 200);
    assert.equal(await post('/api/cleanup-transcript', JSON.stringify({ text: 'a cell', topic: { toString: 1 }, speaker: { toString: 1 }, context: { toString: 1 } })), 200);
    const preflight = await fetch(H + '/api/learn/visual', { method: 'OPTIONS', headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST' } });
    assert.equal(preflight.headers.get('access-control-allow-origin'), null);
  }],
  ['the reopen test hook does nothing in production', async () => {
    const { c } = await lesson(), n = live.length;
    process.env.NODE_ENV = 'production';
    try {
      c.send({ type: 'debug_reopen' });
      await wait(400);
      assert.equal(live.length, n, 'a new Gemini session was opened');
    } finally { delete process.env.NODE_ENV; }
    c.ws.terminate();
  }],
  ['10. a link to a private address is never fetched', async () => {
    let hit = 0;
    const internal = http.createServer((_q, r) => { hit++; r.end('secret'); });
    await new Promise<void>(r => internal.listen(0, '127.0.0.1', r));
    const { c, gem } = await lesson();
    c.send({ type: 'text_input', text: `look at http://127.0.0.1:${(internal.address() as any).port}/ and http://localhost/` });
    c.send({ type: 'text_input', text: 'moving on' });
    await until('lesson to go on', () => JSON.stringify(gem.got).includes('moving on'));
    await wait(200);
    assert.equal(hit, 0);
    assert.ok(!JSON.stringify(gem.got).includes('Page context'));
    internal.close(); c.ws.close();
  }],
  ['12-13. logs need the header key and hold nothing the teacher said', async () => {
    const { c, gem } = await lesson({ query: 'topic=zebratopic&persona=zebrapersona' });
    c.ws.send(Buffer.alloc(4096, 1));
    gem.socket.send(JSON.stringify({ serverContent: { inputTranscription: { text: 'zebraspeech can you see this' } } }));
    await until('transcript', () => c.of('teacher_transcript').length);
    c.send({ type: 'speech_end' });
    c.send({ type: 'text_input', text: 'zebratyped do you see it' });
    share(c, 'zebrafile.pdf', 100, 'application/pdf'); // broken PDF: takes every failure path
    share(c, 'zebrafile.png', 100, 'image/png');
    await until('files', () => c.of('material_processed').length === 2, 10_000);
    await until('speech to settle', () => c.of('request_screenshot').length === 2);
    await post('/api/learn/material', 'zebracontent', { headers: { 'content-type': 'text/plain', 'x-file-name': 'zebrafile.txt' } });
    c.ws.close();
    const get = (path: string, headers = {}) => fetch(H + path, { headers });
    assert.equal((await get('/api/logs')).status, 401);
    assert.equal((await get('/api/logs?key=')).status, 401);
    assert.equal((await get('/api/logs?key=test-logs-key')).status, 401);
    const logs = await (await get('/api/logs', { 'x-poken-logs-key': 'test-logs-key' })).text();
    assert.match(logs, /Teacher said \d+ chars/);
    assert.doesNotMatch(logs, /zebra/);
  }],
  ['a circular value cannot break the logger', async () => {
    const loop: any = new Error('boom'); loop.self = loop; loop.req = { socket: loop };
    console.error('crash handler', loop);
  }],
  ['a file Gemini could not read is reported as failed, not attached', async () => {
    fileReply = '';
    const headers = { 'content-type': 'image/png', 'x-file-name': 'scan.png' };
    assert.equal(await post('/api/learn/material', 'pixels', { headers }), 422);
    assert.equal(await post('/api/learn/material', 'not a pdf', { headers: { 'content-type': 'application/pdf' } }), 422);
    const { c } = await lesson({}, c => share(c, 'before.png', Buffer.from('pixels'), 'image/png'));
    assert.match(await notice(c, 'the unread file'), /before\.png/);
    share(c, 'during.png', Buffer.from('pixels'), 'image/png');
    await until('material_processed', () => c.of('material_processed').length);
    assert.equal(c.of('material_processed')[0].failed, true);
    const { processVideoMaterial } = await import('../server/materials-video.js');
    const fakeFiles = (text: string) => ({ files: { upload: async () => ({ uri: 'u', name: 'files/v' }), get: async () => ({ state: 'ACTIVE' }) }, models: { generateContent: async () => ({ text }) } }) as any;
    await assert.rejects(processVideoMaterial(fakeFiles(''), Buffer.from('v'), 'clip.mp4', 'video/mp4'), /no text/);
    // Every chapter line is kept, however the model wrote it.
    const odd = '## TRANSCRIPTION\nhello\n\n## KEY MOMENTS:\n* 1:02:03 - the end';
    const { formatVideoForContext } = await import('../server/materials-video.js');
    assert.ok(formatVideoForContext(await processVideoMaterial(fakeFiles(odd), Buffer.from('v'), 'clip.mp4', 'video/mp4')).endsWith(odd));
    fileReply = 'fine';
    c.ws.close();
  }],
  ['one dropped request while a video processes is retried', async () => {
    const { waitForFileActive } = await import('../server/materials-vision.js');
    let polls = 0;
    await waitForFileActive({ files: { get: async () => { if (++polls === 1) throw new TypeError('fetch failed'); return { state: 'ACTIVE' }; } } } as any, 'files/v');
    assert.equal(polls, 2);
    await assert.rejects(waitForFileActive({ files: { get: async () => ({ state: 'FAILED' }) } } as any, 'files/v'), /processing failed/);
  }],
  ['Word and slides are read; a zip bomb is refused', async () => {
    const { extractFromBuffer } = await import('../server/materials-extract.js');
    const zip = (entries: Record<string, string>) => {
      const z = new JSZip();
      for (const [n, x] of Object.entries(entries)) z.file(n, x);
      return z.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    };
    const doc = await zip({ 'word/document.xml': '<w:p><w:r><w:t>Cells </w:t></w:r><w:r><w:t xml:space="preserve">&amp; DNA</w:t></w:r></w:p><w:tbl/><w:p><w:tabs><w:tab w:val="left"/></w:tabs><w:t>Second</w:t><w:tab/><w:t>It&#8217;s</w:t><w:br/><w:t>&#x4E2D;</w:t></w:p>' });
    assert.equal((await extractFromBuffer(doc, '', 'a.docx')).text, 'Cells & DNA\nSecond\tIt’s\n中');
    const deck = await zip({ 'ppt/slides/slide10.xml': '<a:t>ten</a:t>', 'ppt/slides/slide2.xml': '<a:tbl><a:t>two</a:t></a:tbl>', 'ppt/other.xml': '<a:t>no</a:t>' });
    assert.equal((await extractFromBuffer(deck, '', 'a.pptx')).text, 'two\nten');
    // Office equations: a wrong one is worse than none, so brackets must survive and unknown shapes say so.
    const r = (t: string) => `<m:r><m:rPr><m:sty m:val="p"/></m:rPr><m:t>${t}</m:t></m:r>`;
    const el = (name: string, ...kids: string[]) => `<m:${name}>${kids.join('')}</m:${name}>`;
    const e = (...k: string[]) => el('e', ...k), sup = (b: string, x: string) => el('sSup', e(b), el('sup', x)), frac = (a: string, b: string) => el('f', el('num', a), el('den', b));
    const paren = (x: string) => el('d', '<m:dPr><m:ctrlPr/></m:dPr>', e(x));
    const cases: [string, string][] = [
      [sup(paren(r('a+b')), r('2')), '(a+b)^2'],
      [frac(r('a+b'), r('c+d')), '(a+b)/(c+d)'],
      [el('rad', '<m:radPr><m:degHide m:val="1"/></m:radPr>', '<m:deg/>', e(r('x'))) + r('+1'), '√(x)+1'],
      [el('rad', el('deg', r('3')), e(r('x'))), 'root[3](x)'],
      [sup(r('x'), r('n+1')), 'x^(n+1)'],
      [r('E=m') + sup(r('c'), r('2')), 'E=mc^2'],
      [frac(r('1'), r('2')) + r('x'), '(1/2)x'],
      [r('y=') + frac(r('1'), frac(r('a'), r('b'))), 'y=1/(a/b)'],
      [el('sSub', e(r('x')), el('sub', r('i'))) + el('sSub', e(r('x')), el('sub', r('j'))), 'x_i x_j'],
      [el('sSubSup', e(r('x')), el('sub', r('i')), el('sup', r('2'))), 'x_i^2'],
      [el('nary', '<m:naryPr><m:chr m:val="∑"/></m:naryPr>', el('sub', r('i=1')), el('sup', r('n')), e(sup(r('i'), r('2')))), '∑_(i=1)^n (i^2)'],
      [el('func', el('fName', sup(r('sin'), r('2'))), e(r('x'))), 'sin^2(x)'],
      [el('acc', '<m:accPr><m:chr m:val="\u20d7"/></m:accPr>', e(r('v'))) + el('bar', '<m:barPr><m:pos m:val="top"/></m:barPr>', e(r('z'))), 'vec(v)bar(z)'],
      [paren(el('m', el('mr', e(r('1')), e(r('0'))), el('mr', e(r('0')), e(r('a&lt;b'))))), '([1, 0; 0, a<b])'],
      [el('d', '<m:dPr><m:begChr m:val="|"/><m:endChr m:val="|"/></m:dPr>', e(r('x'))), '|x|'],
      [r('a') + el('eqArr', e(r('b'))), '[equation]'],
      [sup(el('groupChr', e(r('x'))), r('2')), '[equation]'],
      ['<m:d>'.repeat(5_000) + r('x') + '</m:d>'.repeat(5_000), '[equation]'],
      ['<m:r><m:t>x</m:t>', '[equation]'],
      [r('x=1') + '<w:del><m:r><w:br/></m:r></w:del>' + r('+2'), 'x=1+2'], // a line break that was deleted with tracked changes
      [r('x=1') + '<m:r><w:br/></m:r>' + r('y=2'), 'x=1\ny=2'],
    ];
    for (const [omml, want] of cases) {
      const word = await zip({ 'word/document.xml': `<w:p><w:r><w:t xml:space="preserve">So </w:t></w:r><m:oMathPara><m:oMath>${omml}</m:oMath></m:oMathPara></w:p>` });
      assert.equal((await extractFromBuffer(word, '', 'a.docx')).text, `So ${want}`);
      const slide = await zip({ 'ppt/slides/slide1.xml': `<a:p><mc:AlternateContent><mc:Choice Requires="a14"><a14:m><m:oMathPara><m:oMath>${omml}</m:oMath></m:oMathPara></a14:m></mc:Choice><mc:Fallback><a:r><a:t>old copy</a:t></a:r></mc:Fallback></mc:AlternateContent></a:p>` });
      assert.equal((await extractFromBuffer(slide, '', 'a.pptx')).text, want);
    }
    const two = await zip({ 'word/document.xml': `<w:p><m:oMathPara><m:oMath><m:r><m:t>a=1</m:t></m:r></m:oMath><m:oMath><m:r><m:t>2b=3</m:t></m:r></m:oMath></m:oMathPara></w:p>` });
    assert.equal((await extractFromBuffer(two, '', 'a.docx')).text, 'a=1\n2b=3');
    const long = await zip({ 'word/document.xml': `<m:oMath><m:${'a'.repeat(200_000)}</m:oMath>` }), started = Date.now();
    await extractFromBuffer(long, '', 'a.docx');
    assert.ok(Date.now() - started < 1_000, 'a tag that never ends took too long'); // it once took 9 s, with the server frozen
    // .NET tools write empty tags with a space. They hold nothing, so they must not hide what follows.
    for (const empty of ['<m:oMath />', '<mc:Choice Requires="a14"><w:t>B</w:t></mc:Choice><mc:Fallback />']) {
      const { text } = await extractFromBuffer(await zip({ 'word/document.xml': `<w:p><w:t>A</w:t>${empty}<w:t>C</w:t></w:p>` }), '', 'a.docx');
      assert.ok(/^AB?C$/.test(text), `${empty} gave ${text}`);
    }
    // Hostile sizes finish (the watchdog would end the run otherwise).
    for (const part of ['<m:oMath>', '<m:oMath><m:r><m:t>x</m:t></m:r></m:oMath>', '<mc:Fallback>']) await extractFromBuffer(await zip({ 'word/document.xml': part.repeat(19 * MB / part.length) }), '', 'a.docx');
    const runs = '<a:p><a:r><a:t>Water is H</a:t></a:r><a:r><a:rPr baseline="-25000"/><a:t>2</a:t></a:r><a:r><a:t>O.</a:t></a:r><a:br><a:rPr/></a:br><a:r><a:t>Next</a:t></a:r></a:p><a:p><a:r><a:t>Last</a:t></a:r></a:p>';
    assert.equal((await extractFromBuffer(await zip({ 'ppt/slides/slide1.xml': runs }), '', 'a.pptx')).text, 'Water is H2O.\nNext\nLast');
    assert.equal((await extractFromBuffer(Buffer.from('d0cf11e0a1b11ae1', 'hex'), '', 'locked.docx')).error, 'Locked, damaged or old-format file.');
    const bomb = await zip({ 'ppt/slides/slide1.xml': 'a'.repeat(60 * MB) });
    assert.ok(bomb.length < 1 * MB);
    assert.match((await extractFromBuffer(bomb, '', 'a.pptx')).error!, /too much data/);
    // Each limit in materials-extract has an input that shows when it is gone.
    const slides = (one: string, two = '') => zip({ 'ppt/slides/slide1.xml': one, ...(two && { 'ppt/slides/slide2.xml': two }) });
    // Enough text already: the next slide is not unpacked, so its size cannot get the whole deck refused.
    assert.equal((await extractFromBuffer(await slides(`<a:t>${'word '.repeat(30_000)}</a:t>`, 'a'.repeat(30 * MB)), '', 'a.pptx')).error, undefined);
    assert.equal((await extractFromBuffer(await zip({ 'word/document.xml': '<w:tbl><w:tr><w:tc><w:gridSpan w:val="999999999"/><w:t>a</w:t></w:tc></w:tr></w:tbl>' }), '', 'a.docx')).error, undefined);
    assert.match((await extractFromBuffer(Buffer.alloc(12 * MB + 1), '', 'a.txt')).error!, /too large/);
    const cpu = (since?: NodeJS.CpuUsage) => { const u = process.cpuUsage(since); return (u.user + u.system) / 1000; }; // CPU time: a busy machine does not add to it
    const t = process.cpuUsage();
    await extractFromBuffer(await zip({ 'word/document.xml': '<w:tc><w:gridSpan w:val="99"/></w:tc>'.repeat(500_000) }), '', 'a.docx'); // 100 MB of empty cells
    // 40 KB zipped, over a million links to other parts: listing them all took more memory than the server has.
    await extractFromBuffer(await zip({ 'word/document.xml': '<w:t>x</w:t>', 'word/_rels/document.xml.rels': 'Target="a.xml"'.repeat(1_300_000) }), '', 'a.docx');
    await extractFromBuffer(await zip({ 'ppt/slides/slide1.xml': '<a:t '.repeat(200_000), 'ppt/slides/slide2.xml': '<a:t>'.repeat(200_000) }), '', 'a.pptx');
    await extractFromBuffer(await slides('<a:fld >'.repeat(100_000)), '', 'a.pptx'); // fields that never end
    assert.ok(cpu(t) < 3_000, `hostile slide took ${cpu(t)} ms of CPU`);
    // Millions of tiny runs: used to run the server out of memory from a 39 KB file.
    for (const [part, name] of [['<a:t></a:t>', 'a.pptx'], ['<a:t>b</a:t>', 'a.pptx'], ['<w:t>b</w:t></w:p>', 'a.docx'], ['</w:p>', 'a.docx']]) {
      const t = process.cpuUsage();
      const { text } = await extractFromBuffer(await zip({ [name === 'a.pptx' ? 'ppt/slides/slide1.xml' : 'word/document.xml']: part.repeat(19 * MB / part.length) }), '', name);
      assert.ok(text.length < 130_000);
      assert.ok(cpu(t) < 6_000, `${part} took ${cpu(t)} ms of CPU`);
    }
  }],
  ['headers and static files', async () => {
    const page = await fetch(H + '/');
    assert.equal(page.status, 200);
    assert.equal(page.headers.get('x-frame-options'), 'DENY');
    assert.match(page.headers.get('content-security-policy-report-only')!, /object-src 'none'/);
    assert.match(page.headers.get('permissions-policy')!, /microphone=\(self\)/);
    assert.equal((await fetch(H + '/vendor/ort/ort.wasm.min.js')).status, 200);
    // Uncompressed, the buttons showed for seconds on a slow line before anything answered them.
    assert.equal((await fetch(H + '/app.js', { headers: { 'accept-encoding': 'gzip' } })).headers.get('content-encoding'), 'gzip');
    for (const p of ['/vendor/ort/ort.min.js', '/vendor/ort/ort%2Emin%2Ejs', '/vendor/ort/ort%252Emin.js', '/vendor/ort/a/b', '/%2e%2e/package.json', '/%252e%252e/package.json', '/..%2fpackage.json', '/..%5cpackage.json'])
      assert.equal((await fetch(H + p)).status, 404, p);
  }],
  ['a link pasted into the notes is reported as not opened', async () => {
    const { c } = await lesson({}, c => c.send({ type: 'materials_text', text: 'see http://10.0.0.1/a', pasted: 'see http://10.0.0.1/a' }));
    assert.match(await notice(c, 'the link'), /hasn't opened http:\/\/10\.0\.0\.1\/a in your notes.*chat/);
    c.ws.close();
  }],
  ['a link that cannot be read is reported to the teacher', async () => {
    const { c } = await lesson();
    c.send({ type: 'text_input', text: 'read http://10.0.0.1/notes and http://10.0.0.2/more' });
    await until('both links', () => c.of('notice').length >= 2);
    assert.match(c.of('notice').map((m: any) => m.message).join(' '), /couldn't open.*10\.0\.0\.1.*couldn't open.*10\.0\.0\.2/);
    c.ws.close();
  }],
  ['a line typed after a reply\'s audio began, before its words, still gets its answer', async () => {
    const { c, gem } = await lesson(), n = live.length;
    const fromGemini = (m: object) => gem.socket.send(JSON.stringify(m));
    await until('the greeting', () => gem.got.some(m => m.realtimeInput?.text));
    fromGemini({ serverContent: { turnComplete: true } });
    fromGemini({ serverContent: { modelTurn: { parts: [{ inlineData: { data: 'AAAA' } }] } } });
    await until('the audio', () => c.of('audio').length);
    c.send({ type: 'text_input', text: 'MIDREPLY' });
    await until('the line', () => gem.got.some(m => m.realtimeInput?.text === 'MIDREPLY'));
    fromGemini({ goAway: { timeLeft: '50s' } });
    fromGemini({ serverContent: { turnComplete: true } }); // the reply before the line
    await wait(600);
    assert.equal(live.length, n, 'swapped before the typed line was answered');
    fromGemini({ serverContent: { turnComplete: true } });
    await until('the swap', () => live.length > n);
    c.ws.terminate();
  }],
  ['a reply lost with its session does not make the next swap wait', async () => {
    const { c, gem } = await lesson(), n = live.length;
    await until('the greeting', () => gem.got.some(m => m.realtimeInput?.text));
    gem.socket.send(JSON.stringify({ serverContent: { outputTranscription: { text: 'half a' } } }));
    await until('its words', () => c.of('transcript').length);
    c.send({ type: 'text_input', text: 'MIDREPLY' });
    await until('the line', () => gem.got.some(m => m.realtimeInput?.text === 'MIDREPLY'));
    gem.socket.close(); // Gemini drops the session in the middle of the reply
    await until('the next session', () => live[n]?.got.some(m => m.realtimeInput?.text), 8_000);
    await wait(100);
    const fromNext = (m: object) => live[n].socket.send(JSON.stringify(m));
    fromNext({ serverContent: { turnComplete: true } });
    await wait(100);
    fromNext({ goAway: { timeLeft: '50s' } });
    await until('a swap at once', () => live.length > n + 1, 3_000);
    c.ws.terminate();
  }],
  ['a line typed before the reply to the one before has begun still gets its answer', async () => {
    const { c, gem } = await lesson(), n = live.length;
    const fromGemini = (m: object) => gem.socket.send(JSON.stringify(m));
    await until('the greeting', () => gem.got.some(m => m.realtimeInput?.text));
    fromGemini({ serverContent: { turnComplete: true } });
    for (const text of ['FIRSTLINE', 'SECONDLINE']) c.send({ type: 'text_input', text });
    await until('both lines', () => gem.got.some(m => m.realtimeInput?.text === 'SECONDLINE'));
    fromGemini({ goAway: { timeLeft: '50s' } });
    fromGemini({ serverContent: { turnComplete: true } }); // the answer to the first
    await wait(600);
    assert.equal(live.length, n, 'swapped before the second line was answered');
    fromGemini({ serverContent: { turnComplete: true } });
    await until('the swap', () => live.length > n);
    c.ws.terminate();
  }],
  ['a reconnect before the student has asked the saved question asks it', async () => {
    const c = await connect(), n = live.length;
    c.send({ type: 'resume', token: { v: 1, key: 'x', handles: { solo: 'h' }, logTail: [], held: [], links: [] }, materialsContext: '' });
    c.send({ type: 'seed_question', question: 'why do SEEDQ divide' });
    c.send({ type: 'ready_to_start' });
    await until('the first note', () => live[n]?.got.some(m => m.realtimeInput?.text));
    assert.match(live[n].got.find(m => m.realtimeInput?.text).realtimeInput.text, /SEEDQ/);
    c.ws.terminate();
  }],
];

let failed = 0;
for (const [name, run] of checks) {
  try { await run(); say(`  ok   ${name}`); }
  catch (e: any) { failed++; say(`  FAIL ${name}\n       ${String(e?.message ?? e).split('\n').slice(0, 6).join('\n       ')}`); }
}
clearTimeout(watchdog);
say(failed ? `abuse: ${failed} of ${checks.length} failed` : 'abuse: ok');
process.exit(failed ? 1 : 0);
