// Reads one PDF on stdin and prints {"text", "pages", "blank"} as JSON on stdout, then exits.
// Spawned as a plain-node child by pdfTextLayer() in materials-extract.ts, which explains why.
import { once } from 'node:events';
import { Worker } from 'node:worker_threads';
import { PDFParse } from 'pdf-parse';

// The heap flag does not count the buffers pages unpack into, and a 2 KB PDF can unpack to gigabytes.
// Unpacking blocks this thread, so another one watches the memory and ends the process.
const MAX_RSS_MB = 250;
const watch = new Worker(`setInterval(() => { if (process.memoryUsage.rss() > ${MAX_RSS_MB} * 2 ** 20) process.kill(process.pid, 'SIGKILL'); }, 20)`, { eval: true });
await once(watch, 'online');
watch.unref(); // after the wait: with nothing else to do, the process would end during it

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const parser = new PDFParse({ data: new Uint8Array(Buffer.concat(chunks)) });
// A small raised number is a power: without the mark 10⁻⁷ reads "10-7". Numbers and signs only ("5th" stays),
// level text only, straight after a letter, number or bracket (so not the citation after a full stop).
function markPowers(content) {
  let base, end = 0, raised = false;
  for (const i of content.items) {
    if (!i.str?.trim()) continue;
    const [a, b, c, d, x, y] = i.transform;
    if (b || c || a <= 0 || d <= 0) { base = undefined; raised = false; continue; } // rotated or slanted
    const small = !!base && i.height < base.height * 0.8 && Math.abs(x - end) < base.height * 0.3;
    const rise = small ? (y - base.transform[5]) / base.height : 0;
    const up = rise > 0.2 && rise < 0.7 && /^(?=.)[+\-−–]?\d{0,4}[+\-−–]?$/.test(i.str) && (raised || /[\p{L}\p{N})\]]$/u.test(base.str));
    if (up && !raised) i.str = '^' + i.str;
    raised = up;
    // A lowered number (H₂O) is not what the next one is raised from, or SO₄²⁻ would lose its charge.
    if (!up && !(small && rise < -0.05)) base = i;
    end = x + i.width;
  }
  return content;
}
const getPageText = parser.getPageText.bind(parser);
parser.getPageText = (page, ...rest) => {
  const read = page.getTextContent.bind(page);
  page.getTextContent = async options => markPowers(await read(options));
  return getPageText(page, ...rest);
};
try {
  const r = await parser.getText({ pageJoiner: '' });
  // A page with nothing of its own. Short is not the same: "Thank you", "1 + 1 = 2" and a five-word Chinese
  // slide were read in full. A page number ("3", "3 / 12") and a scanner stamp are all many scans carry.
  const stamp = /scanned (by|with)[^\n]*|camscanner|扫描全能王[^\n]*|\bpage\b|\bof\b/gi;
  const blank = (r?.pages ?? []).filter(p => /^[\s/|–-]*(\d{1,4}[\s/|–-]*){0,2}$/.test(p.text.replace(stamp, '').trim())).map(p => p.num);
  // The server keeps 120,000 characters at most; the cap stops a hostile PDF from filling its memory.
  process.stdout.write(JSON.stringify({ text: (r?.text ?? '').slice(0, 2_000_000), pages: r?.total ?? 0, blank }));
} finally {
  await parser.destroy().catch(() => {});
}
