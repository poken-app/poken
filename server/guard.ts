/** Abuse limits and outbound-request safety. Counters are per instance: see --max-instances. */
import type { IncomingMessage } from 'node:http';
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import { BlockList, isIP } from 'node:net';
import { pipeline } from 'node:stream';
import zlib from 'node:zlib';
import { raisedMark } from './raised.mjs';

// ── Who is calling ───────────────────────────────────────────────────────────
const ORIGINS = new Set([
  'https://poken.live', 'https://www.poken.live', // both are Cloud Run domain mappings
  'https://poken-7skula3n3a-uc.a.run.app', 'https://poken-619178789674.us-central1.run.app', // the service's own two
  ...(process.env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim().replace(/\/$/, '')).filter(Boolean),
]);
export function originAllowed(origin: string | undefined): boolean {
  if (!origin) return false;
  if (ORIGINS.has(origin)) return true;
  return process.env.NODE_ENV !== 'production' && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
}

/** The caller's address for counting. Uses the last X-Forwarded-For entry: earlier ones are whatever
 *  the caller sent. An IPv6 caller usually owns a whole /64, so the /64 is what gets counted. */
export function clientIp(req: IncomingMessage): string {
  const xff = String(req.headers['x-forwarded-for'] || '').split(',').pop()!.trim();
  const ip = (xff || req.socket.remoteAddress || 'unknown').replace(/^::ffff:(?=\d+\.)/i, '');
  if (isIP(ip) !== 6) return ip;
  const [head, tail] = ip.toLowerCase().split('::').map(s => s.split(':').filter(Boolean));
  const groups = tail ? [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail] : head;
  return groups.slice(0, 4).map(g => g.replace(/^0+(?=.)/, '')).join(':') + '::/64';
}

// ── Fixed-window counter ─────────────────────────────────────────────────────
// ponytail: in memory, per instance; move to Redis or Cloud Armor if max-instances grows.
const hits = new Map<string, { n: number; reset: number }>();
/** Adds `cost` to the key's count for this window. False once the count passes `max`. */
export function allow(key: string, max: number, windowMs = 60_000, cost = 1): boolean {
  const now = Date.now();
  const h = hits.get(key);
  if (h && now < h.reset) return (h.n += cost) <= max;
  if (hits.size > 10_000) for (const [k, v] of hits) if (now >= v.reset) hits.delete(k);
  hits.set(key, { n: cost, reset: now + windowMs });
  return cost <= max;
}

/** The first `max` characters, as a string of its own: a plain slice keeps the whole original in memory. */
/** The first `max` of a string, never ending in half a character: Postgres refuses to save one. */
export const cut = (s: string, max: number) => s.slice(0, max).replace(/[\uD800-\uDBFF]$/, '');

export const clip = (v: unknown, max: number): string => (typeof v === 'string' ? Buffer.from(v.slice(0, max)).toString() : '');

// ── Upload memory ────────────────────────────────────────────────────────────
// Per-visitor limits cannot protect a 512 MB instance from several visitors at once, so every upload
// held in memory also draws on one shared budget: room for a class of 30 with a 3 MB photo each.
// ponytail: first come, first served; a hostile visitor can use up the budget, which blocks uploads, not lessons.
const UPLOAD_BUDGET_BYTES = 100 * 1024 * 1024;
// One address may go past this for a minute, which is a class all sharing at once. After that it gets nothing
// more until it is back under: a dripped piece a minute would otherwise keep a file for as long as its sender likes.
const UPLOAD_SHARE_BYTES = 60 * 1024 * 1024, UPLOAD_OVER_MS = 60_000;
let uploadBytesHeld = 0;
const uploadBytesByIp = new Map<string, number>(); // only addresses that hold something
const uploadOverSince = new Map<string, number>(); // only addresses past their share
/** Has this address been past its share for longer than it may? */
export const overShare = (ip: string) => Date.now() - (uploadOverSince.get(ip) ?? Infinity) > UPLOAD_OVER_MS;
/** Claims `bytes` of upload memory for an address. Returns an idempotent release function, or null when full. */
export function reserveUpload(bytes: number, ip: string): (() => void) | null {
  const mine = uploadBytesByIp.get(ip) ?? 0, past = mine + bytes > UPLOAD_SHARE_BYTES;
  if (uploadBytesHeld + bytes > UPLOAD_BUDGET_BYTES || (past && overShare(ip))) return null;
  if (past && !uploadOverSince.has(ip)) uploadOverSince.set(ip, Date.now());
  uploadBytesHeld += bytes;
  uploadBytesByIp.set(ip, mine + bytes);
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    uploadBytesHeld -= bytes;
    const left = uploadBytesByIp.get(ip)! - bytes;
    if (left) uploadBytesByIp.set(ip, left); else uploadBytesByIp.delete(ip);
    if (left <= UPLOAD_SHARE_BYTES) uploadOverSince.delete(ip);
  };
}

// Reading a file with Gemini briefly needs about 4x its size (base64 copy, request body), so files
// take turns. One file larger than this still goes, alone.
const ANALYSIS_BYTES = 12 * 1024 * 1024; // 30 photos of 3 MB at once: peak 350 MB; 24 here peaks at 470
let analysing = 0;
const waitingTurn: { bytes: number; go: () => void }[] = [];
// Strictly first come, first served, or a stream of small files would keep a large one waiting for ever.
function admitWaiting() {
  while (waitingTurn.length && (analysing === 0 || analysing + waitingTurn[0].bytes <= ANALYSIS_BYTES)) {
    const next = waitingTurn.shift()!;
    analysing += next.bytes;
    next.go();
  }
}
/** Runs `work` once there is memory for it. Rejects without running it when `alive` says the visitor has left. */
export async function takeTurn<T>(bytes: number, alive: () => boolean, work: () => Promise<T>): Promise<T> {
  await new Promise<void>(go => { waitingTurn.push({ bytes, go }); admitWaiting(); });
  try {
    if (!alive()) throw new Error('the visitor left');
    return await work();
  } finally {
    analysing -= bytes;
    admitWaiting();
  }
}

// ── Reading text bytes ───────────────────────────────────────────────────────
const CP1252 = '€\x81‚ƒ„…†‡ˆ‰Š‹Œ\x8dŽ\x8f\x90‘’“”•–—˜™š›œ\x9džŸ'; // bytes 0x80 to 0x9f
/** Text from a file or page that may not be UTF-8: UTF-16 (Notepad, Excel), GBK (Chinese Windows and many
 *  Chinese sites) or Windows-1252. `charset` is what the sender declared, if anything.
 *  ponytail: a guess for two families; other legacy encodings (Cyrillic, Arabic) need a declared charset. */
export function decodeText(buf: Buffer, charset = ''): string {
  // Node 20 reads windows-1252 as Latin-1, which turns curly quotes and dashes into control characters.
  const decode = (label: string) => {
    const decoder = new TextDecoder(label), text = decoder.decode(buf);
    return decoder.encoding === 'windows-1252' ? text.replace(/[\x80-\x9f]/g, c => CP1252[c.charCodeAt(0) - 0x80]) : text;
  };
  if (buf[0] === 0xff && buf[1] === 0xfe) charset = 'utf-16le';
  else if (buf[0] === 0xfe && buf[1] === 0xff) charset = 'utf-16be';
  else if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) charset = 'utf-8';
  if (charset) { try { return decode(charset); } catch { /* unknown label: guess */ } }
  const utf8 = new TextDecoder().decode(buf);
  // A few bad bytes in real UTF-8 (a cut-off page, one stray quote) must not change how the rest is read.
  const bad = utf8.match(/\ufffd/g)?.length ?? 0;
  if (!bad || bad <= (utf8.match(/[^\x00-\x7f\ufffd]/g)?.length ?? 0)) return utf8;
  // Chinese comes in words, so its high bytes run four or more in a row (two characters). Accented Western
  // text reaches two or three: "é é", or a guillemet or degree sign beside a non-breaking space.
  let high = 0, inWords = 0, run = 0;
  for (let i = 0; i <= buf.length; i++) {
    if (buf[i] >= 0x80) { run++; continue; }
    high += run;
    if (run >= 4) inWords += run;
    run = 0;
  }
  return decode(inWords * 2 > high ? 'gb18030' : 'windows-1252');
}

// ── Fetching a link a user typed ─────────────────────────────────────────────
// A link ends at a space, a « » quote mark, or Chinese, Arabic (، ؛ ؟ ۔) or Hindi (। ॥) punctuation.
const URL_IN_TEXT = /https?:\/\/[^\s<>"\]\u2018\u201a-\u201f\u00ab\u00bb\u2039\u203a\u2026\u3000-\u303f\uff00-\uff65\u060c\u061b\u061f\u06d4\u0964\u0965]+/gi;

/** The first two links in a typed message, without the punctuation of the sentence around them. */
export function sharedUrls(text: string, max = 2): string[] {
  const count = (s: string, ch: string) => s.split(ch).length;
  return [...new Set((text.match(URL_IN_TEXT) || []).map(url => {
    // A ")" stays when the link opened it, as in /wiki/Mercury_(planet).
    let extra = count(url, ')') - count(url, '('), end = url.length;
    while ('.,;:!?}*\'’'.includes(url[end - 1]) || (url[end - 1] === ')' && extra-- > 0)) end--;
    return url.slice(0, end);
  }))].slice(0, max);
}

const blockedV4 = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) blockedV4.addSubnet(net, bits, 'ipv4');
// IPv6: only global unicast, minus ranges that embed an IPv4 address or are documentation.
const globalV6 = new BlockList(); globalV6.addSubnet('2000::', 3, 'ipv6');
const blockedV6 = new BlockList();
for (const [net, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16]] as const) blockedV6.addSubnet(net, bits, 'ipv6');

export function isPublicIp(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) return !blockedV4.check(ip, 'ipv4');
  if (v === 6) return globalV6.check(ip, 'ipv6') && !blockedV6.check(ip, 'ipv6');
  return false;
}

/** Resolves, refuses if ANY address is private, and hands the checked address to the socket (no second lookup). */
const publicLookup = (host: string, opts: any, cb: any) => {
  dns.lookup(host, { all: true, family: opts?.family || 0 }, (err, addrs) => {
    if (err) return cb(err);
    if (!addrs.length || addrs.some(a => !isPublicIp(a.address))) return cb(new Error('blocked address'));
    return opts?.all ? cb(null, addrs) : cb(null, addrs[0].address, addrs[0].family);
  });
};

// By the address only. The path counts at its start, so a guide at /docs/auth is still a page, and the
// host needs a name in front of its domain, so login.gov is still a site.
export const isSignIn = (u: URL) => /^(accounts|login|signin|sso|auth)\.[^.]+\./i.test(u.hostname)
  || /^\/(?:(?:users?|accounts?)\/)?(?:log-?in|sign[-_]?in|servicelogin|sso|auth)(?:[\/.]|$)/i.test(u.pathname);

// Some pages answer 200 with their own menus and none of what the teacher meant, which would be passed off as
// read. A Google document has a plain-text export; a video, slides and sheets are reported as not opened.
export function readableAddress(u: URL): URL {
  if (/(^|\.)youtube(-nocookie)?\.com\.?$/i.test(u.hostname) || u.hostname === 'drive.google.com') throw new Error('not a text page');
  if (u.hostname !== 'docs.google.com') return u;
  if (/^\/(?:a\/[^/]+\/)?(presentation|spreadsheets)\/(u\/\d+\/)?d\/(?!e\/)/.test(u.pathname)) throw new Error('not a text page');
  const id = /^\/(?:a\/[^/]+\/)?document\/(?:u\/\d+\/)?d\/(?!e\/)([\w-]+)/.exec(u.pathname)?.[1];
  return id ? new URL(`https://docs.google.com/document/d/${id}/export?format=txt`) : u;
}

/** GET a public http(s) page as text. Throws on anything private, non-text or non-200. */
export async function fetchPublicText(raw: string, { maxBytes = 2_000_000, timeoutMs = 8_000, maxHops = 8 } = {}): Promise<string> {
  const signal = AbortSignal.timeout(timeoutMs); // one deadline for every hop and the body
  let url = new URL(raw);
  for (let hop = 0; hop <= maxHops; hop++) {
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('blocked scheme');
    url = readableAddress(url);
    if (url.port || url.username || url.password) throw new Error('blocked url'); // default ports only
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (isIP(host) && !isPublicIp(host)) throw new Error('blocked address'); // literals never reach lookup()
    const res = await new Promise<IncomingMessage>((resolve, reject) => {
      (url.protocol === 'https:' ? https : http).get(url, {
        lookup: publicLookup as any, signal, agent: false,
        headers: { 'User-Agent': 'Poken/1.0 (session-link-reader)', 'Accept-Encoding': 'identity' },
      }, resolve).on('error', reject);
    });
    res.on('error', () => {}); // destroy() below may surface an abort
    const status = res.statusCode || 0;
    if (status >= 300 && status < 400 && res.headers.location) {
      res.destroy();
      const next = new URL(res.headers.location, url);
      // A private page sends us to its sign-in page, which answers 200 and would pass for the document.
      if (isSignIn(next) && !isSignIn(url)) throw new Error('sign-in page');
      url = next;
      continue;
    }
    // Some servers compress whatever we ask for; those bytes would reach the student as gibberish.
    const encoding = String(res.headers['content-encoding'] || 'identity').toLowerCase();
    const unzip = { gzip: zlib.createGunzip, br: zlib.createBrotliDecompress }[encoding as 'gzip' | 'br'];
    if (status !== 200 || (encoding !== 'identity' && typeof unzip !== 'function') || !/text\/(html|plain)/i.test(String(res.headers['content-type'] || ''))) {
      res.destroy();
      throw new Error('unusable response');
    }
    const chunks: Buffer[] = [];
    let size = 0;
    // The size limit below counts what comes out, so a small file that unpacks to gigabytes stops at it too.
    for await (const chunk of unzip ? pipeline(res, unzip(), () => {}) : res) {
      chunks.push(chunk as Buffer);
      if ((size += chunk.length) >= maxBytes) break; // leaving the loop destroys the stream
    }
    const body = Buffer.concat(chunks).subarray(0, maxBytes);
    const charset = /charset=["']?([\w-]+)/i.exec(String(res.headers['content-type']))?.[1]
      || /<meta[^<>]+charset=["']?(?!utf-16)([\w-]+)/i.exec(body.subarray(0, 4096).toString('latin1'))?.[1]; // a tag we can read is not UTF-16
    const text = decodeText(body, charset);
    // In plain text "a < b" and <stdio.h> are not tags, and line breaks count.
    return /text\/plain/i.test(String(res.headers['content-type'])) ? text.replace(/\n\s*\n/g, '\n\n').trim() : htmlToReadableText(text);
  }
  throw new Error('too many redirects');
}

/** What of a linked page goes to the student, saying so when that is not all of it. */
export function linkText(all: string, max = 6000) {
  return all.length > max ? { text: `${clip(all, max)}\n\n[The page goes on. You only have this first part of it.]`, cut: true } : { text: all, cut: false };
}

/** One notice for all the links in a message: the client shows one at a time. */
export function linkNotice(unread: string[], long: string[], skipped: string[] = []): string {
  const more = skipped.length > 2 ? ` and ${skipped.length - 2} more` : '';
  return [
    unread.length ? `Your student couldn't open ${unread.join(' or ')}. Paste the text or upload the file.` : '',
    long.length ? `Your student only has the first part of ${long.join(' and ')}.` : '',
    skipped.length ? `Only two links in a message are read, so not ${skipped.slice(0, 2).map(u => clip(u, 60)).join(', ')}${more}.` : '',
  ].filter(Boolean).join(' ');
}

// Raised text on a page, judged by raised.mjs as a PDF's is. Formatting tags around it are dropped, so that
// "<b>10</b><sup>-7</sup>" still touches. Split rather than match: unclosed tags then cost no more than any other.
const INLINE_TAG = /<\/?(?:a|b|i|u|em|strong|span|var|font|code|abbr|sub)(?=[\s/>])[^<>]*>/gi;
function markRaised(html: string): string {
  const parts = html.split(/<\/sup(?=[\s>])/i);
  const rest = (i: number) => i ? parts[i].slice(parts[i].indexOf('>') + 1) : parts[i]; // drop what the split left of "</sup >"
  return parts.map((_, i) => {
    const part = rest(i);
    if (i === parts.length - 1) return part;
    let open = -1;
    for (const m of part.matchAll(/<sup(?=[\s>])/gi)) open = m.index;
    const inner = open < 0 ? -1 : part.indexOf('>', open) + 1;
    if (inner <= 0) return part;
    const run = part.slice(inner).replace(/<[^<>]*>/g, '').replace(/&minus;|&#8722;|&#x2212;/gi, '\u2212');
    const from = Math.max(0, open - 200);
    const before = part.slice(from, open).replace(INLINE_TAG, '');
    const seen = before.replace(/&pound;/gi, '\u00a3').replace(/&euro;/gi, '\u20ac').replace(/&yen;/gi, '\u00a5');
    const after = rest(i + 1).slice(0, 200).replace(/<[^<>]*>/g, '');
    const mark = /^\s/.test(run) ? ' ' : raisedMark(seen, run.trim(), after);
    return part.slice(0, from) + before + mark + run.trim();
  }).join('');
}

/** Page HTML to plain text. Every pattern stops at the next `<` or runs to the end once, so hostile
 *  input ("<<<<…", "<script<script…") costs linear time instead of blocking the event loop. */
export function htmlToReadableText(html: string): string {
  return markRaised(html)
    // Whichever opens first: a tag inside a comment is no tag, and a comment sign inside a script no comment.
    // One that never closes is more likely text or an attribute than a comment: only its scripts go.
    .replace(/<!--(?:-?>|[\s\S]*?(?:--!?>|$))|<(script|style)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, m =>
      m.startsWith('<!--') && !/--!?>$/.test(m.slice(-4)) ? m.replace(/<(script|style)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, ' ') : ' ')
    // A long menu used to be all that fit. Only a closed <nav> goes: from its last opening tag to its end.
    .split(/<\/nav\s*>/i).map((part, i, parts) => {
      const open = i < parts.length - 1 ? Math.max(part.lastIndexOf('<nav'), part.lastIndexOf('<NAV')) : -1;
      return open >= 0 && /[\s>]/.test(part[open + 4] ?? '') ? part.slice(0, open) : part;
    }).join(' ')
    // Cells and rows as the Office reader writes them: an empty cell must not move the next into its column.
    .replace(/\x00/g, ' ')
    .replace(/<\/t[dh]\s*>\s*(?=<t[dh][\s>\/])/gi, ' | ')
    .replace(/<\/tr\s*>/gi, '\x00')
    // H<sub>2</sub>O is one word, and only "<" before a tag name is a tag: "x < 5 and y > 2" is maths.
    .replace(/<\/?sub(?=[\s>\/])[^<>]*>/gi, '')
    .replace(/<[a-z\/!?][^<>]*>/gi, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&ndash;/g, '\u2013').replace(/&mdash;/g, '\u2014').replace(/&minus;/g, '\u2212').replace(/&times;/g, '\u00d7')
    .replace(/&#(x[\da-f]{1,6}|\d{1,7});/gi, (e, n) => {
      const code = Number(n[0] === 'x' || n[0] === 'X' ? '0' + n : n);
      if (code === 38) return '&amp;'; // "&" is unescaped once, last
      return code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : e;
    })
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#39;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/&amp;/gi, '&') // last, so "&amp;lt;" stays the text "&lt;"
    .replace(/\s+/g, ' ')
    .replace(/ ?\x00 ?/g, '\n')
    .trim();
}
