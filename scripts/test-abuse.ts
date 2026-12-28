// Attacks a local copy of the server with a fake Gemini. Offline: dummy key, loopback only.
// Run: node --import tsx scripts/test-abuse.ts
import assert from 'node:assert/strict';
import http from 'node:http';
import JSZip from 'jszip';
import { WebSocket, WebSocketServer } from 'ws';

const MB = 1024 * 1024;
const say = console.log.bind(console); // the server wraps console.log into its log ring
const watchdog = setTimeout(() => { say('abuse: TIMEOUT'); process.exit(2); }, 60_000);
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
async function until(what: string, ok: () => unknown, ms = 5_000) {
  for (const end = Date.now() + ms; !ok(); await wait(10)) if (Date.now() > end) assert.fail(`timed out waiting for: ${what}`);
}

// ── Fake Gemini ──────────────────────────────────────────────────────────────
let opened = 0, closed = 0, refuseLive = false;
const live: { socket: WebSocket; got: any[] }[] = [];
const prompts: string[] = [];
const gemini = http.createServer((req, res) => {
  let body = '';
  req.on('data', d => { body += d; }).on('end', () => {
    prompts.push(body);
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'fine' }] } }] }));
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
await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
const port = (server.address() as any).port;
const H = `http://127.0.0.1:${port}`, OK = 'http://localhost:8000';

// ── Client helpers ───────────────────────────────────────────────────────────
let nextIp = 1;
const freshIp = () => `203.0.113.${nextIp++}`;
type Client = { ws: WebSocket; got: any[]; code?: number; send: (m: object) => void; of: (type: string) => any[] };
function open({ origin = OK as string | undefined, ip = freshIp(), query = 'topic=x' } = {}): Promise<Client | string> {
  return new Promise(resolve => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/live?${query}`, { headers: { 'x-forwarded-for': `6.6.6.6, ${ip}`, ...(origin ? { origin } : {}) } });
    const c: Client = { ws, got: [], send: m => ws.send(JSON.stringify(m)), of: t => c.got.filter(m => m.type === t) };
    ws.on('message', d => c.got.push(JSON.parse(d.toString())));
    ws.on('close', code => { c.code = code; });
    ws.on('open', () => resolve(c));
    ws.on('error', e => resolve(e.message));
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
const post = (path: string, body: string, { origin = OK, ip = freshIp() } = {}) =>
  fetch(H + path, { method: 'POST', body, headers: { origin, 'x-forwarded-for': ip, connection: 'close' } }).then(r => r.status, () => 'reset' as const);
const file = (name: string, bytes: number | Buffer, mimeType = 'text/plain') =>
  ({ type: 'material_file', name, mimeType, base64: (typeof bytes === 'number' ? Buffer.alloc(bytes, 'a') : bytes).toString('base64') });

const checks: [string, () => Promise<void>][] = [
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
  ['2-3. 30 connections per address, and a closed one frees its place', async () => {
    const ip = freshIp();
    const all = await Promise.all(Array.from({ length: 31 }, () => open({ ip })));
    const ok = all.filter((c): c is Client => typeof c !== 'string');
    assert.equal(ok.length, 30);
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
      c.send(file('big.txt', 12.5 * MB)); // a 13 MB file is over the message limit instead: see check 7
      for (let i = 0; i < 2; i++) c.send(file(`ok${i}.txt`, 1000));
    });
    assert.match(c.of('info')[0].message, /big\.txt.*too big/);
    assert.match(JSON.stringify(gem.got[0]), /ok0\.txt.*ok1\.txt/s);
    assert.ok(!JSON.stringify(gem.got[0]).includes('big.txt'));
    for (let i = 2; i < 6; i++) c.send(file(`ok${i}.txt`, 1000));
    await until('four answers', () => c.of('material_processed').length === 4);
    const refused = c.of('material_processed').filter(m => m.failed);
    assert.equal(refused.length, 1);
    assert.match(refused[0].reason, /5 files/);
    c.send({ type: 'text_input', text: 'still here' });
    await until('the lesson to go on', () => JSON.stringify(gem.got).includes('still here'));
    c.ws.close();
    const d = await connect();
    for (let i = 0; i < 3; i++) d.send(file(`t${i}.txt`, 11 * MB));
    await until('total refusal', () => d.of('info').length);
    assert.match(d.of('info')[0].message, /t2\.txt.*30 MB/);
    // d still holds 22 MB (29 MB as base64); the instance-wide budget refuses the third visitor like it.
    const e = await connect(); e.send(file('e0.txt', 11 * MB)); e.send(file('e1.txt', 11 * MB));
    await wait(200);
    const f = await connect(); f.send(file('f.txt', 11 * MB));
    await until('busy', () => f.of('info').length);
    assert.match(f.of('info')[0].message, /busy/);
    d.ws.terminate(); e.ws.terminate();
    await wait(100);
    const g = await connect(); g.send(file('g.txt', 11 * MB)); g.send(file('nothing.txt', 0));
    await until('answer', () => g.of('info').length);
    assert.match(g.of('info')[0].message, /empty/); // g.txt was accepted: leaving gave the memory back
    f.ws.terminate(); g.ws.terminate();
  }],
  ['7. a 17 MB message closes that connection only', async () => {
    const { c } = await lesson();
    const other = await connect();
    c.ws.send('x'.repeat(17 * MB + 1));
    await until('1009', () => c.code);
    assert.equal(c.code, 1009);
    assert.equal(other.ws.readyState, WebSocket.OPEN);
    other.ws.close();
  }],
  ['oversized audio and messages are ignored; normal ones pass', async () => {
    const { c, gem } = await lesson();
    c.ws.send(Buffer.alloc(1 * MB));
    c.send({ type: 'video_frame', base64: 'A'.repeat(3 * MB) });
    c.send({ type: 'text_input', text: 'y'.repeat(9_000) });
    await until('typed text', () => JSON.stringify(gem.got).includes('yyy'));
    c.ws.send(Buffer.alloc(4096, 1));
    await until('audio after the blackout', () => gem.got.some(m => m.realtimeInput?.audio), 4_000);
    assert.ok(gem.got.every(m => JSON.stringify(m).length < 20_000));
    assert.equal(gem.got.find(m => m.realtimeInput?.text?.startsWith('yyy')).realtimeInput.text.length, 8_000);
    c.ws.close();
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
  ['8-9. Gemini routes: origin, size and rate', async () => {
    const paths = { '/api/cleanup-transcript': 65, '/api/learn/explain': 257, '/api/learn/extras': 65, '/api/learn/visual': 65, '/api/learn/material': 12 * 1024 + 1 };
    for (const [path, kb] of Object.entries(paths)) {
      assert.equal(await post(path, '{}', { origin: 'https://evil.example' }), 403, path);
      const small = await post(path, '{}'); assert.ok([400, 200].includes(small as number), path + ' ' + small);
      const big = await post(path, 'x'.repeat(kb * 1024)); assert.ok([413, 'reset'].includes(big), path + ' ' + big);
    }
    const ip = freshIp();
    const burst = await Promise.all(Array.from({ length: 20 }, () => post('/api/learn/visual', '{}', { ip })));
    assert.equal(burst.filter(s => s === 429).length, 5);
    assert.equal(await post('/api/cleanup-transcript', JSON.stringify({ text: 'a'.repeat(8_001) })), 413);
    assert.equal(await post('/api/cleanup-transcript', JSON.stringify({ text: 'a cell', topic: 5, speaker: {}, context: [] })), 200);
    const preflight = await fetch(H + '/api/learn/visual', { method: 'OPTIONS', headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST' } });
    assert.equal(preflight.headers.get('access-control-allow-origin'), null);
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
    c.send(file('zebrafile.pdf', 100, 'application/pdf')); // broken PDF: takes every failure path
    c.send(file('zebrafile.png', 100, 'image/png'));
    await until('files', () => c.of('material_processed').length === 2, 10_000);
    await until('speech to settle', () => c.of('request_screenshot').length === 2);
    await post('/api/learn/material', JSON.stringify({ name: 'zebrafile.txt', mimeType: 'text/plain', base64: Buffer.from('zebracontent').toString('base64') }));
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
  ['Word and slides are read; a zip bomb is refused', async () => {
    const { extractFromBuffer } = await import('../server/materials-extract.js');
    const zip = (entries: Record<string, string>) => {
      const z = new JSZip();
      for (const [n, x] of Object.entries(entries)) z.file(n, x);
      return z.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    };
    const doc = await zip({ 'word/document.xml': '<w:p><w:r><w:t>Cells </w:t></w:r><w:r><w:t xml:space="preserve">&amp; DNA</w:t></w:r></w:p><w:tbl/><w:p><w:t>Second</w:t></w:p>' });
    assert.equal((await extractFromBuffer(doc, '', 'a.docx')).text, 'Cells & DNA\nSecond');
    const deck = await zip({ 'ppt/slides/slide10.xml': '<a:t>ten</a:t>', 'ppt/slides/slide2.xml': '<a:tbl><a:t>two</a:t></a:tbl>', 'ppt/other.xml': '<a:t>no</a:t>' });
    assert.equal((await extractFromBuffer(deck, '', 'a.pptx')).text, 'two\nten');
    const bomb = await zip({ 'ppt/slides/slide1.xml': 'a'.repeat(60 * MB) });
    assert.ok(bomb.length < 1 * MB);
    assert.match((await extractFromBuffer(bomb, '', 'a.pptx')).error!, /too much data/);
    const t = Date.now();
    await extractFromBuffer(await zip({ 'ppt/slides/slide1.xml': '<a:t '.repeat(200_000), 'ppt/slides/slide2.xml': '<a:t>'.repeat(200_000) }), '', 'a.pptx');
    assert.ok(Date.now() - t < 2_000, `hostile slide took ${Date.now() - t} ms`);
  }],
  ['headers and static files', async () => {
    const page = await fetch(H + '/');
    assert.equal(page.status, 200);
    assert.equal(page.headers.get('x-frame-options'), 'DENY');
    assert.match(page.headers.get('content-security-policy-report-only')!, /object-src 'none'/);
    assert.match(page.headers.get('permissions-policy')!, /microphone=\(self\)/);
    assert.equal((await fetch(H + '/vendor/ort/ort.wasm.min.js')).status, 200);
    for (const p of ['/vendor/ort/ort.min.js', '/vendor/ort/ort%2Emin%2Ejs', '/vendor/ort/ort%252Emin.js', '/vendor/ort/a/b', '/%2e%2e/package.json', '/%252e%252e/package.json', '/..%2fpackage.json', '/..%5cpackage.json'])
      assert.equal((await fetch(H + p)).status, 404, p);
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
