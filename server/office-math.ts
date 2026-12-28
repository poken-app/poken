/**
 * Office equations (OMML, the <m:oMath> in Word and PowerPoint) as one line of plain text.
 * A wrong equation teaches a false formula, so anything not handled here reads "[equation]".
 */
type Piece = { s: string; kind: string };
type Frame = { name: string; pieces: Piece[]; len: number; slots: Record<string, string[]>; rows: string[][]; attr: Record<string, string> };

// Real equations nest a few levels and run to a few hundred characters. The caps keep a hostile file linear.
const MAX_DEPTH = 40, MAX_CHARS = 10_000;
const SLOTS = new Set(['m:e', 'm:num', 'm:den', 'm:sup', 'm:sub', 'm:deg', 'm:lim', 'm:fName']);
const PLAIN = new Set(['m:r', 'm:box', 'm:borderBox', 'm:oMath']);
const SCRIPTS = new Set(['m:sSup', 'm:sSub', 'm:sSubSup', 'm:limLow', 'm:limUpp', 'm:nary']);
const ACCENTS: Record<string, string> = { '\u0302': 'hat', '\u0303': 'tilde', '\u0304': 'bar', '\u0305': 'bar', '\u00af': 'bar', '\u0307': 'dot', '\u0308': 'ddot', '\u20d7': 'vec' };

/** True for "(…)" or "[…]" whose first bracket closes at the very end. */
function enclosed(s: string): boolean {
  if (!/^[([{].*[)\]}]$/s.test(s)) return false;
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    if ('([{'.includes(s[i])) depth++;
    else if (')]}'.includes(s[i]) && --depth === 0) return i === s.length - 1;
  }
  return false;
}
/** A part of a formula, in parentheses unless it is one symbol, one number or already bracketed. */
const group = (s: string) => (/^(\d+(\.\d+)?|.\p{M}*['′]*)?$/u.test(s) || enclosed(s) ? s : `(${s})`);
const base = (s: string) => (/^(sin|cos|tan|log|ln|exp|lim|max|min)$/.test(s) ? s : group(s));

function join(pieces: Piece[]): string {
  let out = '';
  pieces.forEach(({ s, kind }, i) => {
    const next = pieces[i + 1]?.s ?? '';
    // "1/2" beside x would read as 1/(2x).
    if (kind === 'm:f' && ((out && !/[=+\-−±×<>≤≥≈,;:→([{ ]$/.test(out)) || (next && !/^[=+\-−±×<>≤≥≈,;:→)\]}]/.test(next)))) s = `(${s})`;
    out += s;
    if (SCRIPTS.has(kind) && /^[\p{L}\p{N}]/u.test(next)) out += ' '; // x_i x_j, not x_ix_j
  });
  return out;
}

/** One finished structure as text, or null when it can't be written faithfully. */
function render({ name, slots, rows, attr }: Frame): string | null {
  const one = (slot: string) => slots[slot]?.[0] ?? '';
  const e = one('m:e'), sub = one('m:sub'), sup = one('m:sup');
  switch (name) {
    case 'm:f': return attr['m:type'] === 'noBar' ? `${one('m:num')} choose ${one('m:den')}` : `${group(one('m:num'))}/${group(one('m:den'))}`;
    case 'm:sSup': return `${base(e)}^${group(sup)}`;
    case 'm:sSub': return `${base(e)}_${group(sub)}`;
    case 'm:sSubSup': return `${base(e)}_${group(sub)}^${group(sup)}`;
    case 'm:limLow': return `${base(e)}_${group(one('m:lim'))}`;
    case 'm:limUpp': return `${base(e)}^${group(one('m:lim'))}`;
    case 'm:rad': {
      const deg = one('m:deg');
      return deg && !/^(1|on|true)$/.test(attr['m:degHide'] ?? '') ? `root[${deg}](${e})` : `√(${e})`;
    }
    case 'm:d': return (attr['m:begChr'] ?? '(') + (slots['m:e'] ?? []).join(attr['m:sepChr'] ?? '|') + (attr['m:endChr'] ?? ')');
    case 'm:nary': return `${attr['m:chr'] ?? '∫'}${sub && `_${group(sub)}`}${sup && `^${group(sup)}`} ${group(e)}`;
    case 'm:func': return `${one('m:fName')}${enclosed(e) ? e : `(${e})`}`;
    case 'm:bar': return `${attr['m:pos'] === 'top' ? 'bar' : 'underline'}(${e})`;
    case 'm:acc': {
      const mark = ACCENTS[attr['m:chr'] ?? '\u0302'];
      return mark ? `${mark}(${e})` : null;
    }
    case 'm:m': return `[${rows.map(r => r.join(', ')).join('; ')}]`;
    default: return null;
  }
}

const frame = (name: string): Frame => ({ name, pieces: [], len: 0, slots: {}, rows: [], attr: {} });

/** The inside of one <m:oMath> as text. `unescape` turns XML entities back into characters. */
export function mathText(xml: string, unescape: (s: string) => string): string {
  const stack = [frame('m:oMath')];
  const fail = '[equation]';
  let inText = false, skip = 0;
  const add = (s: string, kind = '') => {
    const f = stack[stack.length - 1];
    f.pieces.push({ s, kind });
    return (f.len += s.length + 1) <= MAX_CHARS;
  };
  for (const [, close, tag, rest, text] of xml.matchAll(/<(\/?)([\w:.-]+)(?![\w:.-])([^<>]*)>|([^<]+)/g)) {
    if (text !== undefined) {
      if (inText && !skip && !add(unescape(text))) return fail;
      continue;
    }
    const empty = rest.endsWith('/');
    if (tag === 'w:del') { if (!empty) skip += close ? -1 : 1; continue; } // tracked deletions
    if (/^[mwa]:t$/.test(tag)) { inText = !close && !empty; continue; }
    if (tag === 'w:sym') return fail;
    if (/^[wa]:br$/.test(tag) && !close && !skip) { if (!add('\n')) return fail; continue; } // a line break typed inside the equation
    if (!tag.startsWith('m:')) continue; // run formatting and the like
    const value = /m:val="([^"]*)"/.exec(rest)?.[1];
    if (/^m:(chr|begChr|endChr|sepChr|type|pos|degHide)$/.test(tag)) {
      // A setting belongs to the structure around its <…Pr> block.
      for (let i = stack.length - 1; i >= 0; i--) if (!stack[i].name.endsWith('Pr')) { stack[i].attr[tag] = unescape(value ?? ''); break; }
      continue;
    }
    if (!close) {
      if (!empty) {
        if (stack.length > MAX_DEPTH) return fail;
        stack.push(frame(tag));
      }
      continue;
    }
    const done = stack.pop()!;
    if (done.name !== tag || !stack.length) return fail;
    const parent = stack[stack.length - 1];
    if (tag.endsWith('Pr') || parent.name.endsWith('Pr')) continue;
    if (SLOTS.has(tag)) {
      const s = join(done.pieces);
      (parent.slots[tag] ||= []).push(s);
      if ((parent.len += s.length + 1) > MAX_CHARS) return fail;
    } else if (tag === 'm:mr') {
      parent.rows.push(done.slots['m:e'] ?? []);
      if ((parent.len += done.len + 2) > MAX_CHARS) return fail;
    } else if (PLAIN.has(tag)) {
      for (const p of done.pieces.length ? done.pieces : (done.slots['m:e'] ?? []).map(s => ({ s, kind: '' }))) if (!add(p.s, p.kind)) return fail;
    } else {
      const s = render(done);
      if (s === null || !add(s, tag)) return fail;
    }
  }
  return stack.length === 1 ? join(stack[0].pieces) : fail;
}
