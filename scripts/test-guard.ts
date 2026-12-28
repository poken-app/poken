// Offline checks for server/guard.ts. Run: node --import tsx scripts/test-guard.ts
import assert from 'node:assert/strict';
import dns from 'node:dns';
import http from 'node:http';
import { gzipSync } from 'node:zlib';
import { decodeText, sharedUrls, allow, clientIp, fetchPublicText, htmlToReadableText, isPublicIp, originAllowed, reserveUpload, clip, takeTurn } from '../server/guard.js';

for (const ip of ['127.0.0.1', '10.1.2.3', '169.254.169.254', '172.31.0.1', '192.168.1.1', '100.64.0.1', '0.0.0.0', '::1', '::', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', '64:ff9b::a00:1', '2002:7f00:1::', 'nope'])
  assert.equal(isPublicIp(ip), false, ip);
for (const ip of ['8.8.8.8', '172.32.0.1', '2606:4700:4700::1111']) assert.equal(isPublicIp(ip), true, ip);

// The URL parser turns every one of these into a private host.
for (const u of ['http://127.0.0.1/', 'http://localhost/', 'http://2130706433/', 'http://0x7f.1/', 'http://[::1]/', 'http://[::ffff:127.0.0.1]/', 'http://169.254.169.254/', 'file:///etc/passwd', 'http://example.com:8080/', 'http://u:p@example.com/'])
  await assert.rejects(fetchPublicText(u), /blocked/, u);

// Redirects and bodies: a fake "public" host whose connections are steered to a local server.
{
  const server = http.createServer((req, res) => {
    if (req.url === '/to-metadata') return void res.writeHead(302, { location: 'http://169.254.169.254/' }).end();
    if (req.url === '/to-private-name') return void res.writeHead(302, { location: 'http://private.test/' }).end();
    if (req.url === '/to-file') return void res.writeHead(302, { location: 'file:///etc/passwd' }).end();
    if (req.url === '/loop') return void res.writeHead(302, { location: '/loop' }).end();
    if (req.url === '/hop') return void res.writeHead(302, { location: '/page' }).end();
    if (req.url === '/gzip') return void res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' }).end(gzipSync('<p>hi</p>'));
    if (req.url === '/image') return void res.writeHead(200, { 'content-type': 'image/png' }).end('x');
    if (req.url === '/not16') return void res.writeHead(200, { 'content-type': 'text/html' }).end('<meta charset="utf-16">caf\u00e9');
    if (req.url === '/gbk') return void res.writeHead(200, { 'content-type': 'text/html' }).end(Buffer.concat([Buffer.from('<meta charset="gbk">'), Buffer.from('b9e2', 'hex')]));
    res.writeHead(200, { 'content-type': 'text/html' });
    if (req.url === '/slow') return void res.write('<p>first'); // never ends
    if (req.url === '/huge') { const go = () => { while (res.write('a'.repeat(64_000))); res.once('drain', go); }; return go(); }
    res.end('<p>hello</p>');
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as any).port;
  const realLookup = dns.lookup, realGet = http.get;
  (dns as any).lookup = (host: string, _o: any, cb: any) => cb(null, [{ address: host === 'private.test' ? '10.0.0.5' : '93.184.216.34', family: 4 }]);
  // Runs the real lookup hook first, so a refused address still refuses; then connects locally.
  (http as any).get = (url: URL, opts: any, cb: any) => realGet(url, {
    ...opts, port,
    lookup: (h: string, o: any, done: any) => opts.lookup(h, o, (e: any) => e ? done(e) : o?.all ? done(null, [{ address: '127.0.0.1', family: 4 }]) : done(null, '127.0.0.1', 4)),
  }, cb);
  try {
    const at = (p: string, o = {}) => fetchPublicText('http://public.test' + p, o);
    assert.equal(await at('/page'), '<p>hello</p>');
    assert.equal(await at('/hop'), '<p>hello</p>');
    await assert.rejects(at('/to-metadata'), /blocked address/);
    await assert.rejects(at('/to-private-name'), /blocked address/);
    await assert.rejects(at('/to-file'), /blocked scheme/);
    await assert.rejects(at('/loop'), /too many redirects/);
    await assert.rejects(at('/gzip'), /unusable/);
    await assert.rejects(at('/image'), /unusable/);
    assert.equal(await at('/not16'), '<meta charset="utf-16">caf\u00e9'); // readable, so it cannot be UTF-16
    assert.equal(await at('/gbk'), '<meta charset="gbk">光');
    assert.equal((await at('/huge', { maxBytes: 100_000 })).length, 100_000);
    const t = Date.now();
    await assert.rejects(at('/slow', { timeoutMs: 300 }));
    assert.ok(Date.now() - t < 2_000, 'the deadline covers the body');
  } finally {
    (dns as any).lookup = realLookup; (http as any).get = realGet;
    server.closeAllConnections(); server.close();
  }
}

assert.equal(htmlToReadableText('<style>a{}</style><h1>Cells&nbsp;&amp; DNA</h1><script>x("</p>")</script><p>a&lt;b &amp;lt;</p>'), 'Cells & DNA a<b &lt;');
// Menus go, and a page is never lost with them.
for (const [page, text] of [
  ['<nav class="a">Menu</nav><p>Cells</p>', 'Cells'], ['<main><h1>Mitosis</h1><nav>Skip</nav><p>Phases</p></main>', 'Mitosis Phases'],
  ['<nav-bar></nav-bar><div>Cells</div>', 'Cells'], ['<script>a="<nav>"</script>Cells<script>b="</nav>"</script>', 'Cells'], ['İİİİ<nav>Menu</nav> Cells', 'İİİİ Cells'], ['<nav><p>Cells</p>', 'Cells'], ['<nav>Menu</nav><div>Cells</div></nav>', 'Cells'],
]) assert.equal(htmlToReadableText(page), text);
for (const evil of ['<', '<script', '<style ', '<a ']) {
  const t = Date.now();
  htmlToReadableText(evil.repeat(2_000_000 / evil.length));
  assert.ok(Date.now() - t < 1_000, `"${evil}" repeated took ${Date.now() - t} ms`);
}

for (const o of ['https://poken.live', 'https://www.poken.live', 'https://poken-7skula3n3a-uc.a.run.app', 'https://poken-619178789674.us-central1.run.app', 'http://localhost:8000']) assert.equal(originAllowed(o), true, o);
for (const o of [undefined, 'null', 'https://evil.example', 'https://poken.live.evil.example', 'http://poken.live']) assert.equal(originAllowed(o), false, String(o));

assert.deepEqual(sharedUrls('Read https://en.wikipedia.org/wiki/Osmosis. Or (https://example.com/a),'), ['https://en.wikipedia.org/wiki/Osmosis', 'https://example.com/a']);
assert.deepEqual(sharedUrls('看看https://example.com/a。你觉得呢'), ['https://example.com/a']);
assert.deepEqual(sharedUrls('https://en.wikipedia.org/wiki/Mercury_(planet)!'), ['https://en.wikipedia.org/wiki/Mercury_(planet)']);
assert.deepEqual(sharedUrls('https://zh.wikipedia.org/wiki/光合作用?x=1.2'), ['https://zh.wikipedia.org/wiki/光合作用?x=1.2']);

assert.deepEqual(sharedUrls('من https://ex.org/x، ثم **https://ex.org/y** यह https://ex.org/h। और'), ['https://ex.org/x', 'https://ex.org/y']);
assert.deepEqual(sharedUrls('هل https://ex.org/x؟ https://ex.org/h॥'), ['https://ex.org/x', 'https://ex.org/h']);

const ipOf = (xff?: string, remoteAddress = '1.1.1.1') => clientIp({ headers: xff ? { 'x-forwarded-for': xff } : {}, socket: { remoteAddress } } as any);
assert.equal(ipOf('6.6.6.6, 9.9.9.9'), '9.9.9.9');
assert.equal(ipOf(), '1.1.1.1');
assert.equal(ipOf(undefined, '::ffff:1.2.3.4'), '1.2.3.4');
// One IPv6 household is one caller, however its addresses are written.
for (const a of ['2001:db8:1:2:aaaa::1', '2001:0db8:0001:0002:bbbb:0:0:9', '2001:DB8:1:2::']) assert.equal(ipOf(a), '2001:db8:1:2::/64', a);
assert.equal(ipOf('::1'), '0:0:0:0::/64');
assert.notEqual(ipOf('2001:db8:1:3::1'), ipOf('2001:db8:1:2::1'));

assert.deepEqual([1, 2, 3].map(() => allow('k', 2, 50)), [true, true, false]);
await new Promise(r => setTimeout(r, 60));
assert.equal(allow('k', 2, 50), true);
assert.deepEqual([60, 30, 20].map(n => allow('chars', 100, 1_000, n)), [true, true, false]);

// Files and pages that are not UTF-8.
assert.equal(decodeText(Buffer.from('\ufeffKrebs cycle', 'utf16le')), 'Krebs cycle');
assert.equal(decodeText(Buffer.from('b9e2bacfd7f7d3c32c41', 'hex')), '光合作用,A');
assert.equal(decodeText(Buffer.from('caf\xe9 \x93na\xefve\x94, \xe9t\xe9', 'latin1')), 'café “naïve”, été');
for (const western of ['Il dit \xab\xa0oui\xa0\xbb, puis \xab\xa0non\xa0\xbb.', 'Cr\xe9\xe9 en 1990, agr\xe9\xe9 ensuite.', 'Water boils at 100\xa0\xb0C and freezes at 0\xa0\xb0C.'])
  assert.equal(decodeText(Buffer.from(western, 'latin1')), western);
assert.equal(decodeText(Buffer.from('d0d4b1f02cc4d00a', 'hex')), '性别,男\n'); // a short Chinese CSV
assert.equal(decodeText(Buffer.from('光合作用 café')), '光合作用 café');
assert.equal(decodeText(Buffer.from('光合作用').subarray(0, 11)), '光合作\ufffd'); // cut mid-character: still UTF-8
assert.equal(decodeText(Buffer.from('b9e2', 'hex'), 'gbk'), '光');
assert.equal(decodeText(Buffer.from('plain'), 'no-such-charset'), 'plain');

const MB = 1024 * 1024;
const a = reserveUpload(60 * MB)!, b = reserveUpload(30 * MB)!;
assert.equal(reserveUpload(20 * MB), null);
a(); a(); // releasing twice must not free anyone else's share
assert.equal(reserveUpload(75 * MB), null);
b();
reserveUpload(100 * MB)!();

// Files are read a few at a time, a big one still gets its turn, and a visitor who left costs nothing.
{
  let now = 0, most = 0, ran = 0;
  const read = (mb: number, alive = () => true) => takeTurn(mb * MB, alive, async () => { ran++; now += mb; most = Math.max(most, now); await new Promise(r => setTimeout(r, 10)); now -= mb; });
  const all = await Promise.allSettled([read(10), read(10), read(30), ...Array.from({ length: 10 }, () => read(3)), read(10, () => false)]);
  assert.equal(most, 30);
  assert.equal(ran, 13);
  assert.equal(all.at(-1)!.status, 'rejected');
}
// A scanned PDF's description reaches the student whole.
{
  const { readPdf, formatForContext } = await import('../server/materials-vision.js');
  const reply = '## TEXT CONTENT\nLab 3\n\n## VISUAL ELEMENTS\n- **[Table] Table 1 (Page 2):**\n  | 5 | 50 |\n- **[Chart] Rate (Michaelis) (Page 3):** Vmax = 60.';
  const ai: any = { models: { generateContent: async () => ({ text: reply }) } };
  const out = formatForContext(await readPdf(ai, Buffer.from('not a pdf'), 's.pdf'));
  assert.ok(out.includes('| 5 | 50 |') && out.includes('Vmax = 60'));
}
// A stream of small files cannot keep a large one waiting.
{
  let done = false, going = true;
  const nap = () => new Promise(r => setTimeout(r, 20));
  const small = [0, 1, 2, 3].map(async () => { while (going) await takeTurn(2 * MB, () => true, nap); });
  await nap();
  const large = takeTurn(9 * MB, () => true, async () => { done = true; });
  await new Promise(r => setTimeout(r, 200));
  assert.ok(done);
  going = false;
  await Promise.all([large, ...small]);
}
assert.equal(clip('héllo', 3), 'hél');
assert.equal(clip({ toString: 1 }, 3), '');
console.log('guard: ok');
