/** Abuse limits and outbound-request safety. Counters are per instance: see --max-instances. */
import type { IncomingMessage } from 'node:http';
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import { BlockList, isIP } from 'node:net';

// ── Who is calling ───────────────────────────────────────────────────────────
const ORIGINS = new Set([
  'https://poken.live', 'https://www.poken.live', // both are Cloud Run domain mappings
  'https://poken-7skula3n3a-uc.a.run.app', 'https://poken-619178789674.us-central1.run.app', // the service's own two
  ...(process.env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean),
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
export const clip = (v: unknown, max: number): string => (typeof v === 'string' ? Buffer.from(v.slice(0, max)).toString() : '');

// ── Upload memory ────────────────────────────────────────────────────────────
// Per-visitor limits cannot protect a 512 MB instance from several visitors at once, so every upload
// held in memory also draws on one shared budget: room for a class of 30 with a 3 MB photo each.
// ponytail: first come, first served; a hostile visitor can use up the budget, which blocks uploads, not lessons.
const UPLOAD_BUDGET_BYTES = 100 * 1024 * 1024;
let uploadBytesHeld = 0;
/** Claims `bytes` of upload memory. Returns an idempotent release function, or null when full. */
export function reserveUpload(bytes: number): (() => void) | null {
  if (uploadBytesHeld + bytes > UPLOAD_BUDGET_BYTES) return null;
  uploadBytesHeld += bytes;
  let held = true;
  return () => { if (held) { held = false; uploadBytesHeld -= bytes; } };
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

// ── Fetching a link a user typed ─────────────────────────────────────────────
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

/** GET a public http(s) page as text. Throws on anything private, non-text, compressed or non-200. */
export async function fetchPublicText(raw: string, { maxBytes = 2_000_000, timeoutMs = 8_000, maxHops = 3 } = {}): Promise<string> {
  const signal = AbortSignal.timeout(timeoutMs); // one deadline for every hop and the body
  let url = new URL(raw);
  for (let hop = 0; hop <= maxHops; hop++) {
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('blocked scheme');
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
      url = new URL(res.headers.location, url);
      continue;
    }
    // Some servers compress whatever we ask for; those bytes would reach the student as gibberish.
    const encoded = !/^(identity)?$/i.test(String(res.headers['content-encoding'] || ''));
    if (status !== 200 || encoded || !/text\/(html|plain)/i.test(String(res.headers['content-type'] || ''))) {
      res.destroy();
      throw new Error('unusable response');
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of res) {
      chunks.push(chunk as Buffer);
      if ((size += chunk.length) >= maxBytes) break; // leaving the loop destroys the stream
    }
    return Buffer.concat(chunks).subarray(0, maxBytes).toString('utf8');
  }
  throw new Error('too many redirects');
}

/** Page HTML to plain text. Every pattern stops at the next `<` or runs to the end once, so hostile
 *  input ("<<<<…", "<script<script…") costs linear time instead of blocking the event loop. */
export function htmlToReadableText(html: string): string {
  return html
    .replace(/<(script|style)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, ' ')
    .replace(/<[^<>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#39;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/&amp;/gi, '&') // last, so "&amp;lt;" stays the text "&lt;"
    .replace(/\s+/g, ' ')
    .trim();
}
