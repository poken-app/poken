// Reads one PDF on stdin and prints {"text", "pages", "blank"} as JSON on stdout, then exits.
// Spawned as a plain-node child by pdfTextLayer() in materials-extract.ts, which explains why.
import { once } from 'node:events';
import { Worker } from 'node:worker_threads';
import { PDFParse } from 'pdf-parse';
import { raisedMark } from './raised.mjs';

// The heap flag does not count the buffers pages unpack into, and a 2 KB PDF can unpack to gigabytes.
// Unpacking blocks this thread, so another one watches the memory and ends the process. It also tells the
// server ("rss <bytes>" lines on stderr), which ends it sooner when the two together need too much.
const MAX_RSS_MB = 250;
const watch = new Worker(`const fs = require('fs'); setInterval(() => {
  const rss = process.memoryUsage.rss();
  if (rss > ${MAX_RSS_MB} * 2 ** 20) process.kill(process.pid, 'SIGKILL');
  try { fs.writeSync(2, 'rss ' + rss + '\\n'); } catch {}
}, 5)`, { eval: true });
await once(watch, 'online');
watch.unref(); // after the wait: with nothing else to do, the process would end during it

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const parser = new PDFParse({ data: new Uint8Array(Buffer.concat(chunks)) });
// Raised text: smaller than its neighbour and clearly above its baseline, touching it, on level text.
// raised.mjs decides what that means; a heading's mixed sizes sit on one baseline and are left alone.
function markRaised(content) {
  let base, end = 0, line = '', run = [], before = '';
  const flush = after => {
    // Under half the size is a label set high, not a power.
    if (run.length) run[0].str = (run[0].height < base.height * 0.5 ? ' ' : raisedMark(before, run.map(i => i.str).join('').trim(), after)) + run[0].str;
    run = [];
  };
  const restart = () => { flush(''); base = undefined; line = ''; };
  for (const i of content.items) {
    if (i.str === undefined) continue;
    if (!i.str.trim()) {
      if (i.str) { flush(''); line += ' '; }
      if (i.hasEOL) restart();
      continue;
    }
    const [a, b, c, d, x, y] = i.transform;
    if (b || c || a <= 0 || d <= 0) { restart(); continue; } // rotated or slanted
    const gap = base ? Math.abs(x - end) / base.height : 0;
    const small = !!base && i.height <= base.height * 0.85 && gap < 0.3;
    const rise = small ? (y - base.transform[5]) / base.height : 0;
    if (gap >= 0.15) { flush(''); line += ' '; }
    if (small && gap < 0.15 && rise >= 0.25 && rise < 0.8) {
      if (!run.length) before = line;
      run.push(i);
    } else {
      flush(gap < 0.15 ? i.str : '');
      // A lowered number (H₂O) is not what the next one is raised from, or SO₄²⁻ would lose its charge.
      if (!(small && rise < -0.05)) base = i;
    }
    line = (line + i.str).slice(-40);
    end = x + i.width;
    if (i.hasEOL) restart();
  }
  flush('');
  return content;
}
const getPageText = parser.getPageText.bind(parser);
parser.getPageText = (page, ...rest) => {
  const read = page.getTextContent.bind(page);
  page.getTextContent = async options => markRaised(await read(options));
  return getPageText(page, ...rest);
};
try {
  const r = await parser.getText({ pageJoiner: '' });
  // A page with nothing of its own. Short is not the same: "Thank you", "1 + 1 = 2" and a five-word Chinese
  // slide were read in full. A page number ("3", "3 / 12") and a scanner stamp are all many scans carry.
  const stamp = /scanned (by|with)[^\n]*|camscanner|扫描全能王[^\n]*|\bpage\b|\bof\b/gi;
  const blank = (r?.pages ?? []).filter(p => /^[\s/|–-]*(\d{1,4}[\s/|–-]*){0,2}$/.test(p.text.replace(stamp, '').trim())).map(p => p.num);
  // The server keeps 120,000 characters at most; the cap stops a hostile PDF from filling its memory.
  // Many Chinese PDFs spell 小, 二 and the like with look-alike radical characters. Only those: NFKC
  // over everything would turn CO₂ into CO2 and mc² into mc2.
  const text = (r?.text ?? '').slice(0, 2_000_000).replace(/[\u2F00-\u2FDF\uF900-\uFAFF]/g, c => c.normalize('NFKC'));
  process.stdout.write(JSON.stringify({ text, pages: r?.total ?? 0, blank }));
} finally {
  await parser.destroy().catch(() => {});
}
