/** Extract plain text from PDF, PPTX, DOCX and text files, locally (no model calls). */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { decodeText } from './guard.js';
import { mathText } from './office-math.js';

const MAX_FILE_BYTES = 12 * 1024 * 1024;
const MAX_EXTRACT_CHARS = 120_000;

function truncate(s: string): string {
  const t = s.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (t.length <= MAX_EXTRACT_CHARS) return t;
  return t.slice(0, MAX_EXTRACT_CHARS) + '\n\n[… truncated …]';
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
    return await runPdfWorker(buf);
  } finally {
    const next = pdfQueue.shift();
    if (next) next(); else pdfWorkers--;
  }
}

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
    child.stderr.on('data', (d: Buffer) => err.push(d));
    const timer = setTimeout(() => child.kill('SIGKILL'), PDF_WORKER_TIMEOUT_MS);
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (code !== 0) {
        const why = Buffer.concat(err).toString().trim().split('\n').pop() || '';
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
  for (const name of names) {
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
    parts.push(toText(Buffer.concat(chunks).toString('utf8')));
    if ((textChars += parts[parts.length - 1].length) > MAX_EXTRACT_CHARS) break;
  }
  return parts.filter(Boolean).join('\n');
}

const XML_ENTITIES: Record<string, string> = { '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&amp;': '&' };
const unescapeXml = (s: string) => s.replace(/&(?:lt|gt|quot|apos|amp|#\d{1,7}|#x[\da-f]{1,6});/gi, e => {
  if (e[1] !== '#') return XML_ENTITIES[e] ?? e;
  const code = /x/i.test(e) ? parseInt(e.slice(3), 16) : parseInt(e.slice(2), 10);
  return code <= 0x10ffff ? String.fromCodePoint(code) : '';
});

// `[^<>]*`, not `[^>]*`: the latter is quadratic on a file that repeats an unclosed tag. Matches are
// taken one at a time and stop at the text limit: 20 MB of "<a:t/>" is millions of them.
// Slides (<a:>) and Word (<w:>) share one shape: runs of text in paragraphs. An app starts a new run at
// each bold word or subscript, so runs are joined and only a paragraph or a break ends a line. Equations
// go to mathText whole, and the older copy Office keeps beside newer content is skipped. One pass, no
// splitting: 19 MB of tags would be millions of array entries.
const OFFICE = /<(?:a|w|m):t(?:\s[^<>]*)?>([^<]*)<\/(?:a|w|m):t>|<(?:a|w):(tab|br)(?:\s[^<>]*)?\/?>|<\/(?:a|w):p>|<(\/?)(m:oMath|mc:Choice|mc:Fallback)(?:\s[^<>]*)?>/g;
function officeText(xml: string): string {
  let out = '', midLine = false;
  let mathFrom = -1, mathEnd = -1, choiceFrom = 0, fallback = false;
  for (const m of xml.matchAll(OFFICE)) {
    const [whole, text, gap, close, tag] = m;
    if ((tag === 'm:oMath' || tag === 'mc:Fallback') && whole.endsWith('/>')) continue; // empty: it never closes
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
    else if (text) { out += unescapeXml(text); midLine = true; }
    else if (gap) { if (midLine) out += gap === 'br' ? '\n' : '\t'; }
    else if (text === undefined && midLine) { out += '\n'; midLine = false; }
    if (out.length > MAX_EXTRACT_CHARS) break;
  }
  if (mathFrom >= 0) out += '[equation]'; // never closed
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
    return { text: truncate(decodeText(buf)) };
  }

  if (mime === 'application/pdf' || lower.endsWith('.pdf')) {
    try {
      return { text: truncate((await pdfTextLayer(buf, alive)).text) };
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
      return { text: truncate(text) };
    } catch (e) {
      // The zip library's own words mean nothing to a person. Learn shows the first 40 characters.
      const tooBig = e instanceof Error && /too much data/.test(e.message);
      return { text: '', error: tooBig ? (e as Error).message : 'Locked, damaged or old-format file.' };
    }
  }

  return {
    text: '',
    error: `Unsupported type (${mime || 'unknown'}). Use PDF, PPTX, DOCX, TXT, or MD — or paste text.`,
  };
}
