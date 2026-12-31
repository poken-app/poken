/** Extract plain text from PDF, PPTX, DOCX and text files, locally (no model calls). */
import { spawn } from 'node:child_process';
import { posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { decodePieces } from './guard.js';
import { mathText } from './office-math.js';

const MAX_FILE_BYTES = 12 * 1024 * 1024;
const MAX_EXTRACT_CHARS = 120_000;

/** Tidies line breaks and keeps the first MAX_EXTRACT_CHARS, reading no further than it must to know if there is more. */
function truncate(pieces: Iterable<string>): string {
  let out = '', cr = '', breaks = 0;
  for (const piece of pieces) {
    let s = cr + piece;
    cr = s.endsWith('\r') ? '\r' : ''; // its "\n" may open the next piece
    s = '\n'.repeat(breaks) + s.slice(0, s.length - cr.length).replace(/\r\n/g, '\n');
    let end = s.length;
    while (end && s[end - 1] === '\n') end--; // and a run of blank lines may go on in it
    breaks = Math.min(s.length - end, 2);
    s = s.slice(0, end).replace(/\n{3,}/g, '\n\n');
    if (!out) s = s.trimStart();
    const room = MAX_EXTRACT_CHARS - out.length;
    out += s.slice(0, room);
    if (/\S/.test(s.slice(room))) return out + '\n\n[… truncated …]';
  }
  return out.trimEnd();
}

const PDF_WORKER = fileURLToPath(new URL('./pdf-text-worker.mjs', import.meta.url));
const PDF_WORKER_TIMEOUT_MS = 30_000;
// Each child may use up to 256 MB on a hostile file and the instance has 512 MB, so they take turns.
const MAX_PDF_WORKERS = 1;
const PDF_QUEUE_WAIT_MS = 20_000; // then the caller goes to vision, so slow files can't hold up everyone else's
let pdfWorkers = 0;
const pdfQueue: (() => void)[] = [];
function pdfSlot(): Promise<void> {
  if (pdfWorkers < MAX_PDF_WORKERS) { pdfWorkers++; return Promise.resolve(); }
  return new Promise((resolve, reject) => {
    const go = () => { clearTimeout(timer); resolve(); }; // the finisher hands its slot over
    const timer = setTimeout(() => { pdfQueue.splice(pdfQueue.indexOf(go), 1); reject(new Error('PDF reader busy')); }, PDF_QUEUE_WAIT_MS);
    pdfQueue.push(go);
  });
}

/**
 * The PDF's own embedded text and its page count. Rejects if the file won't parse.
 * pdf-parse is never imported into the server: it runs in a plain-node child (pdf-text-worker.mjs).
 * Under tsx, pdfjs used ~510 MB for an 8-page handout and Cloud Run killed the container; plain
 * node needs ~75 MB, freed when the child exits. The heap cap and timeout mean a pathological PDF
 * kills only the child, and the caller falls back to vision.
 */
export async function pdfTextLayer(buf: Buffer, alive: () => boolean = () => true): Promise<{ text: string; pages: number; blank: number[] }> {
  await pdfSlot();
  try {
    if (!alive()) throw new Error('the visitor left');
    // Every PDF has an object in it. pdfjs spends over 250 MB hunting through a 5 MB file that has none.
    if (!buf.includes('obj')) throw new Error('not a PDF');
    // The server's own peaks (a class sharing files) are short: the child starts after one, not on top of it.
    const limit = memoryLimit();
    for (let i = 0; i < 30 && mustWait(process.memoryUsage.rss(), limit); i++) await new Promise(r => setTimeout(r, 100));
    return await runPdfWorker(buf);
  } finally {
    const next = pdfQueue.shift();
    if (next) next(); else pdfWorkers--;
  }
}

const MB = 2 ** 20;
/**
 * The memory this instance has, or 0 where nothing small is set (a laptop, CI), where there is nothing to share out.
 * Cloud Run may report no limit to Node, so K_SERVICE, which it sets, stands for the 512 MB of cloudbuild.yaml.
 */
export function memoryLimit(env: NodeJS.ProcessEnv = process.env, reported = process.constrainedMemory?.() ?? 0): number {
  if (reported > 0 && reported <= 4096 * MB) return reported;
  return env.K_SERVICE ? 512 * MB : 0;
}
/** What the server and the child share, leaving a margin. */
const shared = (limit: number) => limit - 32 * MB;
/** A small child gets the margin too: ending it frees little. */
export const noRoomFor = (server: number, child: number, limit: number) => limit > 0 && server + child > (child < 100 * MB ? limit : shared(limit));
const ORDINARY_PDF = 130 * MB;
/** Only while an ordinary PDF has no room: on Linux the server can stay at 270 MB after a busy spell. */
export const mustWait = (server: number, limit: number) => limit > 0 && server > shared(limit) - ORDINARY_PDF;

function runPdfWorker(buf: Buffer): Promise<{ text: string; pages: number; blank: number[] }> {
  return new Promise((resolve, reject) => {
    // spawn, not fork: nothing of the parent's tsx loader flags is inherited.
    const child = spawn(process.execPath, ['--max-old-space-size=256', PDF_WORKER], {
      stdio: ['pipe', 'pipe', 'pipe'],
      // It parses untrusted files, so it gets none of the server's secrets.
      env: { ...process.env, NODE_OPTIONS: '', GEMINI_API_KEY: '', GOOGLE_API_KEY: '', LOGS_KEY: '' },
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on('data', (d: Buffer) => out.push(d));
    // The server can grow while the child runs, so the sum is watched all along.
    let noRoom = false;
    child.stderr.on('data', (d: Buffer) => {
      const rss = /(?:^|\n)rss (\d+)\n$/.exec(d.toString());
      if (!rss) err.push(d);
      else if (!noRoom && noRoomFor(process.memoryUsage.rss(), Number(rss[1]), memoryLimit())) { noRoom = true; child.kill('SIGKILL'); }
    });
    const timer = setTimeout(() => child.kill('SIGKILL'), PDF_WORKER_TIMEOUT_MS);
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (code !== 0) {
        const why = noRoom ? 'no memory to spare' : Buffer.concat(err).toString().replace(/^rss \d+$/gm, '').trim().split('\n').pop() || '';
        return reject(new Error(`PDF text worker ${signal ? `killed (${signal})` : `exited ${code}`}${why ? `: ${why}` : ''}`));
      }
      try { resolve(JSON.parse(Buffer.concat(out).toString())); } catch (e) { reject(e); }
    });
    child.stdin.on('error', () => { /* the child can exit before reading all of it; 'close' reports why */ });
    child.stdin.end(buf);
  });
}

// A 12 MB zip can unpack to gigabytes. Real decks and documents hold a few MB of XML.
const MAX_UNZIPPED_BYTES = 20 * 1024 * 1024;

/** Text runs (`<a:t>` in slides, `<w:t>` in Word) from the zip entries matching `entry`, in number order. */
async function zipXmlText(buf: Buffer, entry: RegExp, toText: (xml: string) => string): Promise<string> {
  const zip = await JSZip.loadAsync(buf);
  const partNo = (n: string) => parseInt(n.replace(/\D/g, ''), 10) || 0;
  const names = Object.keys(zip.files).filter(n => entry.test(n) && !zip.files[n].dir).sort((a, b) => partNo(a) - partNo(b));
  let unzipped = 0, textChars = 0;
  const parts: string[] = [];
  const unpack = async (name: string) => {
    const chunks: Buffer[] = [];
    // Counted while it unpacks: the sizes written in the zip are whatever its author typed.
    await new Promise<void>((resolve, reject) => {
      const stream = zip.files[name].nodeStream(); // an old-style stream: no async iterator
      stream.on('error', reject).on('end', resolve).on('data', (chunk: Buffer) => {
        if ((unzipped += chunk.length) <= MAX_UNZIPPED_BYTES) return void chunks.push(chunk);
        stream.pause();
        reject(new Error('That file unpacks to too much data.'));
      });
    });
    return Buffer.concat(chunks).toString('utf8');
  };
  const add = async (name: string, label = '') => {
    if (textChars > MAX_EXTRACT_CHARS || !zip.files[name]) return '';
    // A notes page repeats the slide's number as a field.
    const xml = await unpack(name);
    let text = toText(xml.replace(/<a:fld\s[^<>]*>[\s\S]{0,500}?<\/a:fld>/g, f => /^[^>]*type="slidenum"/.test(f) ? '' : f));
    if (text && /<p:sld\s[^<>]*\bshow="(?:0|false)"/.test(xml)) text = `[Hidden slide, not shown in class]\n${text}\n[End of hidden slide]`;
    if (text) parts.push(label + text);
    textChars += text.length;
    return text;
  };
  // Text that sits beside the slide or the document: its speaker notes, SmartArt and footnotes.
  // Speaker notes go last, or long ones push the later slides past the limit.
  const notes: [string, string][] = [], seen = new Set<string>(); // each part once: 15,000 slides can name the same 50
  for (const name of names) {
    // The number tells two slides with one title apart; a hidden slide's marker is not its title.
    const lines = (await add(name)).split('\n');
    const title = (lines[0].startsWith('[Hidden slide') ? lines[1] : lines[0]).slice(0, 60);
    const slide = /slide(\d+)\.xml$/i.exec(name)?.[1];
    const rels = name.replace(/([^/]+)$/, '_rels/$1.rels');
    if (!zip.files[rels]) continue;
    const targets = new Set<string>();
    for (const [, t] of (await unpack(rels)).matchAll(/Target="([^"<>]{0,200}\.xml)"/g)) {
      if (/notesSlide\d+\.xml$|diagrams\/data\d*\.xml$|(foot|end)notes\.xml$/i.test(t)) targets.add(t.startsWith('/') ? t.slice(1) : posix.join(posix.dirname(name), t));
      if (targets.size >= 50) break; // a slide has one notes page and a few drawings
    }
    for (const t of targets) {
      if (seen.has(t)) continue;
      seen.add(t);
      if (/notesSlide\d+\.xml$/i.test(t)) notes.push([t, `Speaker notes${slide ? ` for slide ${slide}` : ''}${title ? `, "${title}"` : ''}: `]);
      else if (/diagrams\/data\d*\.xml$/i.test(t)) await add(t);
      else if (/(foot|end)notes\.xml$/i.test(t)) await add(t, 'Footnotes: ');
    }
  }
  for (const [t, label] of notes) await add(t, label);
  return parts.join('\n');
}

const XML_ENTITIES: Record<string, string> = { '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&amp;': '&' };
const unescapeXml = (s: string) => s.replace(/&(?:lt|gt|quot|apos|amp|#\d{1,7}|#x[\da-f]{1,6});/gi, e => {
  if (e[1] !== '#') return XML_ENTITIES[e] ?? e;
  const code = /x/i.test(e) ? parseInt(e.slice(3), 16) : parseInt(e.slice(2), 10);
  return code <= 0x10ffff ? String.fromCodePoint(code) : '';
});

// `[^<>]*`, not `[^>]*`: the latter is quadratic on a file that repeats an unclosed tag. Matches are
// taken one at a time and stop at the text limit: 20 MB of "<a:t/>" is millions of them. Attributes are
// tested on the matched tag, not in here: a second `[^<>]*` around one is quadratic too.
// Slides (<a:>) and Word (<w:>) share one shape: runs of text in paragraphs. An app starts a new run at
// each bold word or subscript, so runs are joined and only a paragraph or a break ends a line. Equations
// go to mathText whole, and the older copy Office keeps beside newer content is skipped. One pass, no
// splitting: 19 MB of tags would be millions of array entries.
// A table row is one line with its cells apart, empty ones kept, or numbers slide under the wrong heading.
// Superscripts are marked, or 10²³ reads as 1023.
// Insert > Symbol stores a font and a code, not a character: without this \u0394G reads as G.
const SYMBOL_FONT: Record<string, string> = Object.fromEntries([
  ...[...'ΑΒΧΔΕΦΓΗΙϑΚΛΜΝΟΠΘΡΣΤΥςΩΞΨΖ'].map((c, i) => [0x41 + i, c]),
  ...[...'αβχδεφγηιϕκλμνοπθρστυϖωξψζ'].map((c, i) => [0x61 + i, c]),
  [0xa3, '≤'], [0xa5, '∞'], [0xac, '←'], [0xae, '→'], [0xb0, '°'], [0xb1, '±'], [0xb3, '≥'], [0xb4, '×'], [0xb6, '∂'], [0xb8, '÷'],
  [0xb9, '≠'], [0xbb, '≈'], [0xd1, '∇'], [0xd6, '√'], [0xd7, '⋅'], [0xde, '⇒'], [0xe5, '∑'],
  [0x2d, '−'],
  // Space, digits and ordinary punctuation sit where they do in ASCII.
  ...[...' ()+,./0123456789:;<=>?[]{|}'].map(c => [c.charCodeAt(0), c]),
].map(([code, c]) => [`Symbol:${code}`, c]).concat([['Wingdings:223', '←'], ['Wingdings:224', '→'], ['Wingdings:232', '→'], ['Wingdings:240', '⇒']]));
const symbol = (attrs: string) => SYMBOL_FONT[`${/w:font="([^"]*)"/.exec(attrs)?.[1]}:${parseInt(/w:char="([\da-f]+)"/i.exec(attrs)?.[1] ?? '', 16) & 0xff}`] ?? '[symbol]';
const OFFICE = /<(?:a|w|m):t(?:\s[^<>]*)?>([^<]*)<\/(?:a|w|m):t>|<(?:a:fld|(?:a|w):r)(?=[\s>])[^<>]*>|<w:vertAlign w:val="superscript"\s*\/>|<a:rPr(?=\s)[^<>]*>|<(?:a|w):(tab|ptab|br|cr)(?:\s[^<>]*)?\/?>|<\/(?:a|w):p>|<(\/?)(m:oMath|mc:Choice|mc:Fallback|w:moveFrom|w:rPrChange)(?:\s[^<>]*)?>|<w:sym(?=\s)([^<>]*)>|<(\/?)(?:a|w):(tc|tr)(?=[\s>\/])[^<>]*>|<w:gridSpan w:val="(\d{1,2})"/g;
/** Characters Word stores as elements: losing its non-breaking hyphen made "5-10 mg" read "510 mg". */
function asText(xml: string): string {
  xml = xml.replace(/<w:noBreakHyphen\b[^<>]*>/g, '<w:t>-</w:t>')
    // These print the day the file is opened, so there is no date to read, only its place.
    .replace(/<w:(day|month|year)(?:Short|Long)\b[^<>]*>/g, '<w:t>[$1]</w:t>');
  // A reading guide (ruby) is stored before the word it sits over: write the word, then the guide.
  return xml.split('</w:ruby>').map((part, i, parts) => {
    if (i === parts.length - 1) return part;
    const from = part.lastIndexOf('<w:rt>'), to = part.indexOf('</w:rt>', from), base = part.indexOf('<w:rubyBase>', to);
    return from < 0 || to < 0 || base < 0 ? part
      : `${part.slice(0, from)}${part.slice(base)}<w:t>(</w:t>${part.slice(from + 6, to)}<w:t>)</w:t>`;
  }).join('');
}

function officeText(source: string): string {
  const xml = asText(source);
  let out = '', midLine = false;
  const outer: { text: string; cells: number; span: number }[] = []; // the row around each open cell
  let cells = 0; // in this row so far
  let moved = false, oldFormat = false; // Track Changes: a moved paragraph's old place, a run's old format
  let mathFrom = -1, mathEnd = -1, choiceFrom = 0, fallback = false;
  let superRun = false; // a superscript can span runs, so it is marked \x02…\x03 here and written out at the end
  for (const m of xml.matchAll(OFFICE)) {
    if (out.length + (outer[0]?.text.length ?? 0) > MAX_EXTRACT_CHARS) break; // first, so no `continue` below skips it
    const [whole, text, gap, close, tag, sym, endsCell, table, span] = m;
    if (table) {
      if (whole.endsWith('/>')) continue;
      if (table === 'tr') { if (midLine || (endsCell && cells)) out += '\n'; cells = 0; }
      else if (!endsCell) { if (outer.length < 10) { outer.push({ text: out, cells, span: 1 }); out = ''; } } // tables nest a few deep
      else if (outer.length) {
        const row = outer.pop()!;
        out = row.text + (row.cells ? ' | ' : '') + out.split('\n').map(l => l.trim()).filter(Boolean).join(' ') + ' |'.repeat(row.span - 1);
        cells = row.cells + 1;
      }
      midLine = false;
      continue;
    }
    if (span) { if (outer.length) outer[outer.length - 1].span = Number(span) || 1; continue; }
    if (tag && tag !== 'mc:Choice' && whole.endsWith('/>')) continue; // empty: it never closes
    if (tag === 'w:moveFrom') { moved = !close; continue; }
    if (tag === 'w:rPrChange') { oldFormat = !close; continue; }
    if (moved || oldFormat) continue;
    if (tag === 'mc:Fallback') fallback = !close && out.length > choiceFrom; // only if the newer copy gave something
    else if (fallback) continue;
    else if (tag === 'm:oMath') {
      if (!close) {
        if (out.length === mathEnd) out += '\n'; // equations in one display block are on separate lines
        mathFrom = m.index + whole.length;
      }
      else if (mathFrom >= 0) {
        const equation = mathText(xml.slice(mathFrom, m.index), unescapeXml);
        out += equation; midLine ||= !!equation; mathFrom = -1; mathEnd = out.length;
      }
    } else if (mathFrom >= 0) continue;
    else if (tag) { if (!close) choiceFrom = out.length; }
    else if (whole.startsWith('<w:vertAlign') || whole.startsWith('<a:rPr')) superRun ||= /^<w:|\sbaseline="[1-9]/.test(whole);
    else if (/^<(?:a:fld|(?:a|w):r)[\s>]/.test(whole)) superRun = false; // a field is a run too
    else if (text || sym !== undefined) {
      const s = sym === undefined ? unescapeXml(text).replace(/[\x02\x03]/g, '') : symbol(sym);
      out += superRun ? `\x02${s}\x03` : s; midLine = true;
    }
    else if (gap) { if (midLine) out += gap === 'br' || gap === 'cr' ? '\n' : '\t'; }
    else if (text === undefined && midLine) { out += '\n'; midLine = false; }
  }
  while (outer.length) out = outer.pop()!.text + ' ' + out; // stopped, or cut off, inside a table
  if (mathFrom >= 0) out += '[equation]'; // never closed
  out = out.replace(/\x03\x02/g, '').replace(/(\S?)\x02([^\x03]*)\x03(?=(\d?))/g, (_, before, s, digit) =>
    before + (!before || /^(st|nd|rd|th|er|re|TM|SM|[®©™])?$/i.test(s.trim()) ? s : !digit && /^([-−+]?\w+[+\-−]?|[+\-−])$/.test(s) ? `^${s}` : `^(${s})`));
  return out.split('\n').map(p => p.trim()).filter(Boolean).join('\n');
}

export async function extractFromBuffer(
  buf: Buffer,
  mime: string,
  filename: string,
  alive?: () => boolean,
): Promise<{ text: string; error?: string }> {
  const lower = filename.toLowerCase();
  if (buf.length > MAX_FILE_BYTES) {
    return { text: '', error: 'File too large (max 12 MB).' };
  }

  if (mime.startsWith('text/') || /\.(txt|md|csv)$/.test(lower)) {
    return { text: truncate(decodePieces(buf)) };
  }

  if (mime === 'application/pdf' || lower.endsWith('.pdf')) {
    try {
      return { text: truncate([(await pdfTextLayer(buf, alive)).text]) };
    } catch (e) {
      return { text: '', error: e instanceof Error ? e.message : 'PDF parse failed.' };
    }
  }

  // PPTX and DOCX are zips of XML: one ppt/slides/slideN.xml per slide, one word/document.xml.
  const isSlides = mime === 'application/vnd.openxmlformats-officedocument.presentationml.presentation' || lower.endsWith('.pptx');
  const isWord = mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' || lower.endsWith('.docx');
  if (isSlides || isWord) {
    try {
      const text = isSlides
        ? await zipXmlText(buf, /^ppt\/slides\/slide\d+\.xml$/i, officeText)
        : await zipXmlText(buf, /^word\/document\.xml$/i, officeText);
      if (!text) return { text: '', error: `No text found in ${isSlides ? 'slides' : 'the document'} (may be image-only).` };
      return { text: truncate([text]) };
    } catch (e) {
      // The zip library's own words mean nothing to a person. Learn shows the whole sentence.
      const tooBig = e instanceof Error && /too much data/.test(e.message);
      return { text: '', error: tooBig ? (e as Error).message : 'Locked, damaged or old-format file.' };
    }
  }

  return {
    text: '',
    error: `Unsupported type (${mime || 'unknown'}). Use PDF, PPTX, DOCX, TXT, or MD — or paste text.`,
  };
}
