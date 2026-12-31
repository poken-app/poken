// Offline checks for server/guard.ts. Run: node --import tsx scripts/test-guard.ts
import { spawnSync } from 'node:child_process';
import { extractFromBuffer, memoryLimit, mustWait, noRoomFor, pdfTextLayer } from '../server/materials-extract.js';
import assert from 'node:assert/strict';
import dns from 'node:dns';
import fs from 'node:fs';
import http from 'node:http';
import { gzipSync } from 'node:zlib';
import { decodeText, sharedUrls, allow, clientIp, fetchPublicText, htmlToReadableText, isSignIn, readableAddress, linkNotice, linkText, isPublicIp, originAllowed, reserveUpload, clip, takeTurn } from '../server/guard.js';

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
    if (req.url === '/private') return void res.writeHead(302, { location: '/login?next=%2Fprivate' }).end();
    if (req.url === '/loop') return void res.writeHead(302, { location: '/loop' }).end();
    if (req.url === '/hop') return void res.writeHead(302, { location: '/page' }).end();
    if (req.url === '/five') return void res.writeHead(302, { location: '/four' }).end();
    if (req.url === '/four') return void res.writeHead(302, { location: '/three' }).end();
    if (req.url === '/three') return void res.writeHead(302, { location: '/two' }).end();
    if (req.url === '/two') return void res.writeHead(302, { location: '/one' }).end();
    if (req.url === '/one') return void res.writeHead(302, { location: '/page' }).end();
    if (req.url === '/bomb') return void res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' }).end(gzipSync('a'.repeat(50_000_000)));
    if (req.url === '/zstd') return void res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'zstd' }).end('x');
    if (req.url === '/gzip') return void res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' }).end(gzipSync('<p>hi</p>'));
    if (req.url === '/plain') return void res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' }).end('\ufeff#include <stdio.h>\r\nif a<b and c>d:\r\n    x &lt; 5\r\n\r\n\r\n\r\nend\r\n');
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
    assert.equal(await at('/page'), 'hello');
    assert.equal(await at('/hop'), 'hello');
    await assert.rejects(at('/to-metadata'), /blocked address/);
    await assert.rejects(at('/to-private-name'), /blocked address/);
    await assert.rejects(at('/to-file'), /blocked scheme/);
    await assert.rejects(at('/loop'), /too many redirects/);
    await assert.rejects(at('/private'), /sign-in page/);
    assert.equal(await at('/login'), 'hello'); // a sign-in page shared on purpose is still read
    for (const u of ['https://accounts.google.com/v3/signin/identifier', 'https://school.instructure.com/login/canvas', 'https://x.com/users/sign_in', 'https://login.microsoftonline.com/a'])
      assert.ok(isSignIn(new URL(u)), u);
    for (const u of ['https://login.gov/help', 'https://firebase.google.com/docs/auth', 'https://a.org/blog/login-flows', 'https://a.org/authors/kim', 'https://en.wikipedia.org/wiki/Single_sign-on'])
      assert.ok(!isSignIn(new URL(u)), u);
    assert.equal(await at('/gzip'), 'hi'); // some servers compress whatever is asked
    assert.equal((await at('/bomb', { maxBytes: 1000 })).length, 1000);
    await assert.rejects(at('/zstd'), /unusable/);
    assert.equal(await at('/five'), 'hello');
    await assert.rejects(at('/image'), /unusable/);
    assert.equal((await at('/plain')).replace(/\r/g, ''), '#include <stdio.h>\nif a<b and c>d:\n    x &lt; 5\n\nend');
    assert.equal(await at('/not16'), 'caf\u00e9'); // readable, so it cannot be UTF-16
    assert.equal(await at('/gbk'), '光');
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
process.env.ALLOWED_ORIGINS = 'https://new.example/ , https://two.example';
const again = '../server/guard.js?again'; // read afresh, with the setting
const fresh = await import(again);
for (const o of ['https://new.example', 'https://two.example']) assert.equal(fresh.originAllowed(o), true, o);

assert.deepEqual(sharedUrls('Read https://en.wikipedia.org/wiki/Osmosis. Or (https://example.com/a),'), ['https://en.wikipedia.org/wiki/Osmosis', 'https://example.com/a']);
assert.deepEqual(sharedUrls('看看https://example.com/a。你觉得呢'), ['https://example.com/a']);
assert.deepEqual(sharedUrls('«https://example.com/été» y ‘https://example.com/b’ https://fr.wikipedia.org/wiki/L’Étranger', 9), ['https://example.com/été', 'https://example.com/b', 'https://fr.wikipedia.org/wiki/L’Étranger']);
assert.deepEqual(sharedUrls('https://en.wikipedia.org/wiki/Mercury_(planet)!'), ['https://en.wikipedia.org/wiki/Mercury_(planet)']);
assert.deepEqual(sharedUrls('https://zh.wikipedia.org/wiki/光合作用?x=1.2'), ['https://zh.wikipedia.org/wiki/光合作用?x=1.2']);

assert.deepEqual(sharedUrls('من https://ex.org/x، ثم **https://ex.org/y** यह https://ex.org/h। और'), ['https://ex.org/x', 'https://ex.org/y']);
assert.deepEqual(sharedUrls('هل https://ex.org/x؟ https://ex.org/h॥'), ['https://ex.org/x', 'https://ex.org/h']);

// A long page says that it was cut, to the student and, once for all links, to the teacher.
{
  assert.equal(linkText('short').cut, false);
  const long = linkText('word '.repeat(2000));
  assert.equal(long.cut, true);
  assert.match(long.text, /only have this first part/);
  assert.equal(linkNotice([], []), '');
  const five = sharedUrls([1, 2, 3, 4, 5].map(i => `http://a.com/${i}`).join(' '), Infinity);
  assert.equal(five.length, 5);
  assert.equal(linkNotice([], [], five.slice(2)), 'Only two links in a message are read, so not http://a.com/3, http://a.com/4 and 1 more.');
  assert.equal(linkNotice(['x'], ['a', 'b']), "Your student couldn't open x. Paste the text or upload the file. Your student only has the first part of a and b.");
}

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

// Powers, empty cells and rows survive a web page.
{
  const h = htmlToReadableText;
  assert.equal(h('10<sup>-7</sup> M, 1<sup>st</sup>, Acme<sup>TM</sup>, e<sup>n+1</sup>, said<sup class="r"><a href="#1">[1]</a></sup>.'), '10^-7 M, 1st, Acme' + 'TM, e n+1, said [1].');
  assert.equal(h('<p>A</p><!-- if (a > b) <script> HIDDEN --><p>B</p><!--><p>C</p><script>s = "<!--"</script><p>D</p>'), 'A B C D');
  assert.equal(h('<p>A</p><textarea>type <!-- to start</textarea><p>B</p><script>HIDDEN</script><p>C</p>'), 'A type <!-- to start B C');
  assert.equal(h('e<sup>-x</sup>, 2<sup>n</sup>, A<sup>T</sup>, e<sup>i&pi;</sup>, Na<sup>+</sup>, 1<sup>st</sup>'), 'e -x, 2 n, A T, e i&pi;, Na+, 1st');
  assert.equal(h('x<sup>2</sup > and y<sup><i>&minus;1</i></sup> <sup>open'), 'x^2 and y^\u22121 open');
  // A number is a power only after something that takes one.
  for (const [page, read] of [
    ['<b>10</b><sup>23</sup>, 2<sup>10</sup>, (a+b)<sup>2</sup>, E=mc<sup>2</sup>, 5 km<sup>2</sup>, s<sup>-1</sup>', '10^23, 2^10, (a+b)^2, E=mc^2, 5 km^2, s^-1'],
    ['Ca<sup>2+</sup> SO<sub>4</sub><sup>2-</sup> Na<sup>+</sup>', 'Ca^2+ SO4^2- Na+'],
    ['2019<sup>3</sup>, the word<sup>4</sup>, $4<sup>99</sup>, &pound;4<sup>99</sup>', '2019 3, the word 4, $4 99, &pound;4 99'],
    ['9<sup>00</sup>, 12<sup>50</sup> €', '9 00, 12 50 €'],
    ['1<sup>1</sup>&frasl;2, 2 <sup>3</sup>/8, (<sup>14</sup>C)', '1 1&frasl;2, 2 3/8, (14C)'],
    ['5<sup>th</sup> 2<sup>e</sup> 180<sup>o</sup>C M<sup>lle</sup> Mac<sup>Pro</sup>', '5th 2e 180oC Mlle Mac Pro'],
  ]) assert.equal(h(page), read);
  assert.equal(h('<table><tr><th>Week</th><th>Lab</th><th>Quiz</th></tr>\n<tr><td>2</td> <td></td> <td>yes</td></tr></table>'), 'Week | Lab | Quiz\n2 | | yes');
  for (const c of [...'</>suptdr \n&;#[]|\x00', '<sup>', '</sup', '</sup ', '<sup ', '</td>', '</td ', '</tr ', '&minus;', '<a', '&#', '&#x', '&#1', '&#1;', '<sub', '<sub ', '</sub', '<!', '<nav', '<script ', '</script ']) {
    const t = Date.now();
    h(c.repeat(400_000));
    assert.ok(Date.now() - t < 2_000, JSON.stringify(c));
  }
}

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
// Text is read 64 KB at a time: a character, or a Windows line ending, cut by that edge stays whole.
const edge = 'a'.repeat(65535);
assert.equal(decodeText(Buffer.from(edge + '光b')), edge + '光b');
assert.equal((await extractFromBuffer(Buffer.from(edge + '\r\nb'), 'text/plain', 'a.txt')).text, edge + '\nb');
// An 8 MB text file keeps 120,000 characters, so it must not be built whole first: the server held on to
// hundreds of MB after a few of them. A small heap runs out if it is.
const smallHeap = spawnSync(process.execPath, ['--max-old-space-size=32', '--import', 'tsx', '--input-type=module', '-e',
  "const { extractFromBuffer } = await import('./server/materials-extract.ts'); await extractFromBuffer(Buffer.alloc(8 * 1048576, 0x93), 'text/plain', 'a.txt');"],
  { cwd: new URL('..', import.meta.url) });
assert.equal(smallHeap.status, 0, 'reading 8 MB of text took more than a 32 MB heap');
// A file with no object in it is not a PDF: it is not worth the 250 MB pdfjs spends finding that out.
await assert.rejects(pdfTextLayer(Buffer.alloc(1024, 'x')), /not a PDF/);
// Memory is shared out only where little of it is set: not on a laptop or in CI, however large the process.
const MiB = 2 ** 20;
assert.deepEqual([memoryLimit({}, 0), memoryLimit({}, 2 ** 64), memoryLimit({ K_SERVICE: 'poken' }, 0), memoryLimit({}, 512 * MiB)], [0, 0, 512 * MiB, 512 * MiB]);
// A small reader is ended only when there is truly no room; a large one leaves 32 MiB free.
assert.deepEqual([[400, 99], [420, 99], [300, 181], [300, 179], [900, 250]].map(([server, child]) => noRoomFor(server * MiB, child * MiB, 512 * MiB)), [false, true, true, false, true]);
assert.equal(noRoomFor(900 * MiB, 250 * MiB, 0), false);
// The child waits for a server peak to pass only when there is no room for an ordinary PDF.
assert.deepEqual([300, 400].map(mb => mustWait(mb * MiB, 512 * MiB)), [false, true]);
assert.equal(mustWait(900 * MiB, 0), false);
// A large test process (or laptop) with no memory limit keeps its small reader.
const roomy = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e',
  "const { pdfTextLayer } = await import('./server/materials-extract.ts'); globalThis.held = Buffer.alloc(600 * 1024 * 1024, 1); " +
  "await pdfTextLayer(Buffer.from('%PDF-1.4\\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\\n2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\\ntrailer<</Root 1 0 R>>\\n%%EOF'));"],
  { cwd: new URL('..', import.meta.url), env: { ...process.env, K_SERVICE: '' } });
assert.doesNotMatch(String(roomy.stderr), /no memory to spare/);
// The PDF child and a server already holding most of it: the child is ended. In its own process, which is left
// holding the memory, and told it is on Cloud Run.
const full = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e',
  "const { pdfTextLayer } = await import('./server/materials-extract.ts'); globalThis.held = Buffer.alloc(470 * 1024 * 1024, 1); " +
  "const asked = Date.now(); process.on('exit', () => console.error('waited ' + (Date.now() - asked > 2500))); " +
  "await pdfTextLayer(Buffer.from('%PDF-1.4\\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\\n2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\\ntrailer<</Root 1 0 R>>\\n%%EOF'));"],
  { cwd: new URL('..', import.meta.url), env: { ...process.env, K_SERVICE: 'check' } });
assert.match(String(full.stderr), /no memory to spare/);
assert.match(String(full.stderr), /waited true/); // for the server's peak to pass, before starting on top of it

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
// A power in a PDF's text layer keeps its mark; dates, formulas, citations and turned text are left alone.
{
  const { extractFromBuffer } = await import('../server/materials-extract.js');
  const F = (s: number, rise: number, t: string) => `/F ${s} Tf ${rise} Ts (${t}) Tj `;
  const n = (t: string) => F(12, 0, t), up = (t: string) => F(7, 5, t), down = (t: string) => F(7, -2, t);
  const ops = 'BT 72 700 Td ' + n('water is 10') + up('-') + up('7') + n(' M, 5') + up('th') + n(' May, H') + down('2') + n('O, SO') + down('4') + up('2-') + n(' as shown.') + up('3')
    // A browser's own superscript is 0.83 of the text; a year, a price and a fraction are not powers.
    + 'ET BT 72 650 Td ' + n('area 5 km') + F(10, 4, '2') + n(', in 2019') + up('3') + n(', \\0444') + up('99') + n(', 1') + up('1') + n('/2 cup, 2 ') + up('3') + n('/8')
    + 'ET BT 0 1 -1 0 300 300 Tm ' + n('side 10') + up('2') + 'ET';
  const objs = ['<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>',
    '<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Resources<</Font<</F 4 0 R>>>>/Contents 5 0 R>>',
    '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>', `<</Length ${ops.length}>>stream\n${ops}\nendstream`];
  let pdf = '%PDF-1.4\n';
  const at = objs.map((o, i) => { const here = pdf.length; pdf += `${i + 1} 0 obj\n${o}\nendobj\n`; return here; });
  const xref = pdf.length;
  pdf += `xref\n0 6\n0000000000 65535 f \n${at.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<</Size 6/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`;
  const { text } = await extractFromBuffer(Buffer.from(pdf), 'application/pdf', 'p.pdf');
  assert.match(text, /water is 10\^-7 M, 5th May, H2O, SO4\^2- as shown\. 3/);
  assert.match(text, /area 5 km\^2, in 2019 3, \$4 99, 1 1\/2 cup, 2 3\/8/);
  assert.match(text, /side 10\n2/);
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

// Office files: what reaches the student.
{
  const JSZip = (await import('jszip')).default;
  const { extractFromBuffer } = await import('../server/materials-extract.js');
  const read = async (name: string, parts: Record<string, string>) => {
    const z = new JSZip(); for (const [k, v] of Object.entries(parts)) z.file(k, v);
    return (await extractFromBuffer(await z.generateAsync({ type: 'nodebuffer' }), '', name)).text;
  };
  const run = (s: string, pr = '') => `<w:r>${pr ? `<w:rPr>${pr}</w:rPr>` : ''}<w:t xml:space="preserve">${s}</w:t></w:r>`;
  const sup = '<w:vertAlign w:val="superscript"/>';
  const doc = (body: string) => read('a.docx', { 'word/document.xml': `<w:document><w:body>${body}</w:body></w:document>` });
  assert.equal(await doc(`<w:p>${run('10')}${run('23', sup)}${run(' and the 1')}${run('st', sup)}</w:p>`), '10^23 and the 1st');
  assert.equal(await doc(`<w:p>${run('x')}${run('n', sup)}${run('+1', sup)}${run(' 10')}${run('2', sup)}${run('3')}</w:p>`), 'x^(n+1) 10^(2)3');
  // A superscript that Track Changes removed, and runs that once took half a minute.
  assert.equal(await doc(`<w:p>${run('H')}${run('2', `<w:rPrChange w:id="1"><w:rPr>${sup}</w:rPr></w:rPrChange>`)}${run('O')}</w:p>`), 'H2O');
  assert.equal(await doc(`<w:p><w:moveFrom w:id="1">${run('old', '<w:rPrChange w:id="2"><w:rPr/></w:rPrChange>')}</w:moveFrom>${run('new')}</w:p>`), 'new');
  const started = Date.now();
  for (const text of [' '.repeat(110_000), '&#2;'.repeat(110_000)]) await doc(`<w:p>${run('x')}${run(text, sup)}</w:p>`);
  await doc('<a:rPr' + ' baseline="1"'.repeat(100_000));
  await doc('<a:fld ' + ' type="slidenum"'.repeat(100_000));
  await doc('<w:tc>'.repeat(10) + `<w:t>x${' '.repeat(110_000)}x</w:t></w:p>` + '</w:tc>'.repeat(10));
  sharedUrls('http://a.b/' + ')'.repeat(60_000));
  assert.ok(Date.now() - started < 1_500);
  assert.equal(await doc(`<w:p><w:pPr><w:rPr>${sup}</w:rPr></w:pPr>${run('x')}${run('n+1', sup)}</w:p>`), 'x^(n+1)');
  assert.equal(await read('a.pptx', { 'ppt/slides/slide1.xml': '<a:p><a:r><a:t>r</a:t></a:r><a:r><a:rPr baseline="30000"/><a:t>2</a:t></a:r><a:r><a:rPr baseline="-25000"/><a:t>0</a:t></a:r></a:p>' }), 'r^(2)0');
}

// Office files: what reaches the student.
{
  const JSZip = (await import('jszip')).default;
  const { extractFromBuffer } = await import('../server/materials-extract.js');
  const read = async (name: string, parts: Record<string, string>) => {
    const z = new JSZip(); for (const [k, v] of Object.entries(parts)) z.file(k, v);
    return (await extractFromBuffer(await z.generateAsync({ type: 'nodebuffer' }), '', name)).text;
  };
  const run = (s: string, pr = '') => `<w:r>${pr ? `<w:rPr>${pr}</w:rPr>` : ''}<w:t xml:space="preserve">${s}</w:t></w:r>`;
  const sup = '<w:vertAlign w:val="superscript"/>';
  const doc = (body: string) => read('a.docx', { 'word/document.xml': `<w:document><w:body>${body}</w:body></w:document>` });
  assert.equal(await doc(`<w:p><w:r><w:sym w:font="Symbol" w:char="F044"/></w:r>${run('G ')}<w:r><w:sym w:font="Wingdings" w:char="F0E0"/></w:r><w:r><w:sym w:font="Symbol" w:char="F06D"/></w:r><w:r><w:sym w:font="Webdings" w:char="F021"/></w:r></w:p>`), '\u0394G \u2192\u03bc[symbol]');
}

// Office files: what reaches the student.
{
  const JSZip = (await import('jszip')).default;
  const { extractFromBuffer } = await import('../server/materials-extract.js');
  const read = async (name: string, parts: Record<string, string>) => {
    const z = new JSZip(); for (const [k, v] of Object.entries(parts)) z.file(k, v);
    return (await extractFromBuffer(await z.generateAsync({ type: 'nodebuffer' }), '', name)).text;
  };
  const run = (s: string, pr = '') => `<w:r>${pr ? `<w:rPr>${pr}</w:rPr>` : ''}<w:t xml:space="preserve">${s}</w:t></w:r>`;
  const sup = '<w:vertAlign w:val="superscript"/>';
  const doc = (body: string) => read('a.docx', { 'word/document.xml': `<w:document><w:body>${body}</w:body></w:document>` });
  assert.equal(await doc(`<w:p><w:pPr><w:rPr><w:moveFrom w:id="1"/></w:rPr></w:pPr><w:moveFrom w:id="2">${run('Moved.')}</w:moveFrom></w:p><w:p>${run('Middle.')}</w:p><w:p><w:moveTo w:id="3">${run('Moved.')}</w:moveTo></w:p>`), 'Middle.\nMoved.');
}

// Office files: what reaches the student.
{
  const JSZip = (await import('jszip')).default;
  const { extractFromBuffer } = await import('../server/materials-extract.js');
  const read = async (name: string, parts: Record<string, string>) => {
    const z = new JSZip(); for (const [k, v] of Object.entries(parts)) z.file(k, v);
    return (await extractFromBuffer(await z.generateAsync({ type: 'nodebuffer' }), '', name)).text;
  };
  const run = (s: string, pr = '') => `<w:r>${pr ? `<w:rPr>${pr}</w:rPr>` : ''}<w:t xml:space="preserve">${s}</w:t></w:r>`;
  const sup = '<w:vertAlign w:val="superscript"/>';
  const doc = (body: string) => read('a.docx', { 'word/document.xml': `<w:document><w:body>${body}</w:body></w:document>` });
  const p = (t: string) => `<a:p><a:r><a:t>${t}</a:t></a:r></a:p>`;
  assert.equal(await read('a.pptx', {
    'ppt/slides/slide1.xml': p('Title'), 'ppt/slides/slide2.xml': p('Two'),
    'ppt/slides/_rels/slide1.xml.rels': '<Relationship Target="../notesSlides/notesSlide1.xml"/><Relationship Target="/ppt/diagrams/data1.xml"/>',
    'ppt/notesSlides/notesSlide1.xml': p('Say ATP') + '<a:p><a:fld id="x" type="slidenum"><a:t>1</a:t></a:fld></a:p>', 'ppt/diagrams/data1.xml': p('Glycolysis'),
  }), 'Title\nGlycolysis\nTwo\nSpeaker notes for slide 1, "Title": Say ATP');
  assert.equal(await read('a.docx', {
    'word/document.xml': `<w:p>${run('Body')}</w:p>`, 'word/_rels/document.xml.rels': '<Relationship Target="footnotes.xml"/>', 'word/footnotes.xml': `<w:p>${run('RuBisCO')}</w:p>`,
  }), 'Body\nFootnotes: RuBisCO');
}

// Office files: what reaches the student.
{
  const JSZip = (await import('jszip')).default;
  const { extractFromBuffer } = await import('../server/materials-extract.js');
  const read = async (name: string, parts: Record<string, string>) => {
    const z = new JSZip(); for (const [k, v] of Object.entries(parts)) z.file(k, v);
    return (await extractFromBuffer(await z.generateAsync({ type: 'nodebuffer' }), '', name)).text;
  };
  const run = (s: string, pr = '') => `<w:r>${pr ? `<w:rPr>${pr}</w:rPr>` : ''}<w:t xml:space="preserve">${s}</w:t></w:r>`;
  const sup = '<w:vertAlign w:val="superscript"/>';
  const doc = (body: string) => read('a.docx', { 'word/document.xml': `<w:document><w:body>${body}</w:body></w:document>` });
  const cell = (t: string, pr = '') => `<w:tc>${pr}<w:p>${t && run(t)}</w:p></w:tc>`;
  const tr = (...c: string[]) => `<w:tr w:rsidR="1">${c.join('')}</w:tr>`;
  assert.equal(await doc(`<w:p>${run('Before')}</w:p><w:tbl>${tr(cell('Group'), cell('Cured'), cell('Died'))}${tr(cell('A'), cell(''), cell('2'))}${tr(cell('Both', '<w:tcPr><w:gridSpan w:val="2"/></w:tcPr>'), cell('9'))}</w:tbl><w:p>${run('After')}</w:p>`),
    'Before\nGroup | Cured | Died\nA |  | 2\nBoth | | 9\nAfter');
  const a = (t: string) => `<a:tc><a:txBody><a:p>${t && `<a:r><a:t>${t}</a:t></a:r>`}</a:p></a:txBody></a:tc>`;
  assert.equal(await read('a.pptx', { 'ppt/slides/slide1.xml': `<a:tbl><a:tr h="1">${a('A')}${a('')}${a('2')}</a:tr></a:tbl>` }), 'A |  | 2');
}

// Office files: what reaches the student.
{
  const JSZip = (await import('jszip')).default;
  const { extractFromBuffer } = await import('../server/materials-extract.js');
  const read = async (name: string, parts: Record<string, string>) => {
    const z = new JSZip(); for (const [k, v] of Object.entries(parts)) z.file(k, v);
    return (await extractFromBuffer(await z.generateAsync({ type: 'nodebuffer' }), '', name)).text;
  };
  const run = (s: string, pr = '') => `<w:r>${pr ? `<w:rPr>${pr}</w:rPr>` : ''}<w:t xml:space="preserve">${s}</w:t></w:r>`;
  const sup = '<w:vertAlign w:val="superscript"/>';
  const doc = (body: string) => read('a.docx', { 'word/document.xml': `<w:document><w:body>${body}</w:body></w:document>` });
  assert.equal(await read('a.pptx', { 'ppt/slides/slide1.xml': '<p:sld a="b"><a:p><a:r><a:t>One</a:t></a:r></a:p></p:sld>', 'ppt/slides/slide2.xml': '<p:sld show="0"><a:p><a:r><a:t>Old</a:t></a:r></a:p></p:sld>' }),
    'One\n[Hidden slide, not shown in class]\nOld\n[End of hidden slide]');
  assert.equal(await read('a.pptx', { 'ppt/slides/slide3.xml': '<p:sld show="0"><a:p><a:r><a:t>Old</a:t></a:r></a:p></p:sld>',
    'ppt/slides/_rels/slide3.xml.rels': '<Relationship Target="../notesSlides/notesSlide1.xml"/>', 'ppt/notesSlides/notesSlide1.xml': '<a:p><a:r><a:t>No</a:t></a:r></a:p>' }),
    '[Hidden slide, not shown in class]\nOld\n[End of hidden slide]\nSpeaker notes for slide 3, "Old": No');
}
// Characters that Office keeps as elements, not text.
{
  const JSZip = (await import('jszip')).default;
  const { extractFromBuffer } = await import('../server/materials-extract.js');
  const read = async (path: string, xml: string, name: string) => {
    const zip = new JSZip(); zip.file(path, xml);
    return (await extractFromBuffer(await zip.generateAsync({ type: 'nodebuffer' }), '', name)).text;
  };
  const r = (inner: string) => `<w:r>${inner}</w:r>`;
  assert.equal(await read('word/document.xml', '<w:p>' + r('<w:t>Give 5</w:t><w:noBreakHyphen/><w:t>10 mg at </w:t><w:noBreakHyphen/><w:t>20 C, co</w:t><w:softHyphen/><w:t>op</w:t>')
    + r('<w:cr/><w:t>a</w:t><w:ptab w:relativeTo="margin"/><w:t>b on </w:t><w:dayLong/>') + '</w:p>', 'a.docx'), 'Give 5-10 mg at -20 C, coop\na\tb on [day]');
  assert.equal(await read('word/document.xml', '<w:p>' + r(`<w:ruby><w:rubyPr/><w:rt>${r('<w:t>tokyo</w:t>')}</w:rt><w:rubyBase>${r('<w:t>\u6771\u4eac</w:t>')}</w:rubyBase></w:ruby>`) + '</w:p>', 'a.docx'), '\u6771\u4eac(tokyo)');
  assert.equal(await read('ppt/slides/slide1.xml', '<a:p><a:r><a:rPr baseline="30000"/><a:t>2</a:t></a:r><a:br><a:rPr/></a:br><a:fld type="datetime1"><a:rPr/><a:t>7</a:t></a:fld></a:p>', 'a.pptx').then(t => t.split('\n').pop()), '7');
}

// Maths that is not a tag, chemistry, entities, and links with an apostrophe.
assert.equal(htmlToReadableText('<p>if x < 5 and y > 2: 10<sup>23</sup> H<sub>2</sub>O, 1<sup>st</sup>, 5&ndash;10 &#x3b1; &#38;lt;</p>'),
  'if x < 5 and y > 2: 10^23 H2O, 1st, 5\u201310 \u03b1 &lt;');
assert.deepEqual(sharedUrls("see https://en.wikipedia.org/wiki/Newton's_laws, or 'https://example.com/a'."), ["https://en.wikipedia.org/wiki/Newton's_laws", 'https://example.com/a']);
for (const c of ["https://a.com/'", "https://a.com/)", 'http://', "'"]) {
  const t = Date.now();
  sharedUrls(c.repeat(400_000));
  sharedUrls('https://a.com/' + c.repeat(400_000));
  assert.ok(Date.now() - t < 3_000, JSON.stringify(c));
}
// A video or a Google file's own menus must not be passed off as read.
for (const u of ['https://www.youtube.com/watch?v=x', 'https://youtube.com/shorts/x', 'https://www.youtube.com/@channel', 'https://m.youtube.com/playlist?list=x', 'https://www.youtube-nocookie.com/embed/x', 'https://youtube.com./watch?v=x', 'https://drive.google.com/file/d/AB/view', 'https://docs.google.com/a/school.edu/presentation/d/AB/edit', 'https://docs.google.com/presentation/d/AB/edit', 'https://docs.google.com/spreadsheets/u/0/d/AB/edit'])
  assert.throws(() => readableAddress(new URL(u)), u);
assert.equal(readableAddress(new URL('https://docs.google.com/document/d/A-b_1/edit?usp=sharing')).href, 'https://docs.google.com/document/d/A-b_1/export?format=txt');
assert.equal(readableAddress(new URL('https://docs.google.com/a/school.edu/document/u/1/d/AB/edit')).href, 'https://docs.google.com/document/d/AB/export?format=txt');
for (const u of ['https://docs.google.com/document/d/e/2PACX-1/pub', 'https://docs.google.com/presentation/d/e/2PACX-1/pub', 'https://notyoutube.com/watch', 'https://docs.google.com.example.com/document/d/AB/edit', 'https://example.com/watch'])
  assert.equal(readableAddress(new URL(u)).href, u);
// fetching goes through it (refused before anything is sent)
await assert.rejects(fetchPublicText('https://youtube.com/watch?v=x'), /not a text page/);
// Two numbers that must change together: a wrong one silently breaks the handover to a new session.
const deploy = fs.readFileSync(new URL('../cloudbuild.yaml', import.meta.url), 'utf8');
assert.equal(deploy.match(/SESSION_TIMEOUT_S=(\d+)/)![1], deploy.match(/--timeout=(\d+)/)![1]);
console.log('guard: ok');
