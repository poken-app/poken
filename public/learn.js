// ── Learn Mode ───────────────────────────────────────────────────────────────
// A knowledge tree: the root is the topic's explanation; every drag-select → "Go deeper"
// (or Ask / Simplify / Show me) spawns a child node rendered right under the block it came
// from. Trees are saved to Supabase through window.pokenStore (public/learn-store.js) when
// it's present; without it, or while Supabase is unreachable, everything still works in
// memory. See docs/LEARN_MODE_PLAN.md.
(() => {
  const screen     = document.getElementById("learn-screen");
  const form       = document.getElementById("learnForm");
  const topicEl    = document.getElementById("learnTopic");
  const langEl     = document.getElementById("learnLanguage");
  const goBtn      = document.getElementById("learnGoBtn");
  const treeEl     = document.getElementById("learnTree");
  const hintEl     = document.getElementById("learnHint");
  const topicsEl   = document.getElementById("learnTopics");
  const topicsBtn  = document.getElementById("learnTopicsBtn");
  const toolbar    = document.getElementById("learnToolbar");
  const deeperBtn  = document.getElementById("learnDeeperBtn");
  const askBtn     = document.getElementById("learnAskBtn");
  const simplifyBtn = document.getElementById("learnSimplifyBtn");
  const visualBtn  = document.getElementById("learnVisualBtn");
  const actionsEl  = document.getElementById("learnToolbarActions");
  const askForm    = document.getElementById("learnAskForm");
  const askInput   = document.getElementById("learnAskInput");
  const teachBtn   = document.getElementById("learnTeachBtn");
  const backBtn    = document.getElementById("learnBackBtn");
  const learnFirst = document.getElementById("learnFirstBtn");
  const landing    = document.getElementById("landing-screen");
  const bannerEl   = document.getElementById("learnSaveBanner");
  const fileInput  = document.getElementById("learnFile");
  const uploadEl   = document.getElementById("learnUploadLabel");
  const uploadText = document.getElementById("learnUploadText");
  const tocEl       = document.getElementById("learnToc");
  const tocList     = document.getElementById("learnTocList");
  const followForm  = document.getElementById("learnFollowup");
  const followInput = document.getElementById("learnFollowupInput");
  const followBtn   = document.getElementById("learnFollowupBtn");
  const topBtn      = document.getElementById("learnTopBtn");

  // Persistence is optional: saving needs window.pokenStore and a signed-in user; otherwise the
  // tree lives in memory only. A store without onAuthChange is treated as absent.
  const store = () => (typeof window.pokenStore?.onAuthChange === "function" ? window.pokenStore : null);
  let user = null;               // { id, email, name, avatarUrl } while signed in
  let bannerDismissed = false;   // per page load
  let leavingForSignIn = false;  // suppress the leave warning during the Google redirect

  // ── Tree ────────────────────────────────────────────────────────────────
  let topicLang = "";          // what it was written in; the list can be changed meanwhile
  let topic = "";
  // node: { id (uuid), seq, createdAt, parentId, kind, label, question, afterBlock, text, el, streaming,
  //         terms?, suggestions?, suggestEl?, imagePath?, imageData? }   label = selection or question
  // imageData = { base64, mimeType } of a diagram drawn on this page, uploaded when signed in.
  let nodes = [];
  let seq = 0;             // creation order ("oldest first" when trimming teaching notes)
  let topicId = null;      // this tree's learn_topics row, once saved
  let topicReady = null;   // Promise<topicId|null>; node saves wait on it
  let draftId;             // this tree's topic id, so a create whose answer was lost does not make a second one
  let owner = null;        // id of the person whose tree this is; it never goes into another account
  let pending = null;      // current selection: { nodeId, blockIdx, text, context }
  let askMode = false;     // toolbar shows the question input; ignore selection changes meanwhile
  let streamingCount = 0;

  const byId = (id) => nodes.find(n => n.id === id);
  const chainOf = (node) => {           // ancestors' labels, root → node (root has none)
    const out = [];
    for (let n = node; n && n.parentId != null; n = byId(n.parentId)) out.unshift({ selection: n.label });
    return out;
  };
  const trailOf = (node) => [topic, ...chainOf(node).map(c => c.selection)];
  // Breadcrumb label: a multi-paragraph selection or a long question would make an unreadable
  // trail. Also keeps labels inside the database's 400-char limit (a question's full text is saved separately).
  // A cut inside an emoji or a maths letter leaves half of it, and the database refuses the whole row.
  const cut = (s, max) => s.slice(0, max).replace(/[\uD800-\uDBFF]$/, "");
  const shorten = (s) => { const f = s.replace(/\s+/g, " "); return f.length > 90 ? `${cut(f, 90).trimEnd()}…` : f; };

  // ── Contents, follow-up box, back to top ────────────────────────────────
  // The contents are rebuilt from the page itself, so they always match what is on screen: every
  // explanation by its label, nested as deep as it sits, and the ### sections inside each one.
  // Coalesced to one rebuild per frame, since a streaming node re-renders on every chunk.
  let tocQueued = false;
  function queueToc() {
    if (tocQueued) return;
    tocQueued = true;
    requestAnimationFrame(() => { tocQueued = false; renderToc(); });
  }
  function renderToc() {
    const items = [];
    for (const el of treeEl.querySelectorAll(".learn-node, .learn-node > h4.learn-block")) {
      const isNode = el.classList.contains("learn-node");
      const nodeEl = isNode ? el : el.parentElement;
      let depth = 0;
      for (let p = nodeEl.parentElement; p && p !== treeEl; p = p.parentElement) if (p.classList.contains("learn-node")) depth++;
      const n = byId(nodeEl.dataset.nodeId);
      if (!n) continue;
      const text = isNode ? (n.parentId == null ? topic : n.label) : el.textContent.trim();
      if (text) items.push({ el, n, isNode, depth: depth + (isNode ? 0 : 1), text });
    }
    tocList.replaceChildren(...items.map(({ el, n, isNode, depth, text }) => {
      const li = document.createElement("li");
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = text;
      b.title = text;
      b.dir = "auto";
      if (isNode) b.className = "toc-node";
      b.style.setProperty("--depth", Math.min(depth, 4));
      b.addEventListener("click", () => {
        revealAncestors(el);
        if (isNode && el.classList.contains("collapsed")) setFolded(n, false);
        el.scrollIntoView({ behavior: "smooth", block: "start" });
      });
      li.append(b);
      return li;
    }));
    // The title alone is nothing to navigate; the list earns its space once there is a second entry.
    tocEl.hidden = items.length < 2;
    followForm.hidden = !nodes.some(n => n.parentId == null && n.text.trim());
  }

  // A question about the topic as a whole, not about a highlight. It hangs under the root's last
  // paragraph, after any deep-dives already there, so follow-ups read top to bottom in the order asked.
  const FOLLOWUP_CONTEXT_CHARS = 5_500;   // the server keeps 6,000 of parentText
  followForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const question = followInput.value.trim();
    const root = nodes.find(n => n.parentId == null);
    if (!question || !root?.text.trim() || streamingCount) return;
    followInput.value = "";
    const node = createNode(root.id, shorten(question), Math.max(0, blocksOf(root.text).length - 1), question, { kind: "ask" });
    node.el.scrollIntoView({ behavior: "smooth", block: "start" });
    explain(node, { topic, language: langEl.value, chain: [], question, parentText: compileNotes(FOLLOWUP_CONTEXT_CHARS) });
  });

  const syncTopBtn = () => { topBtn.hidden = window.scrollY < 600; };
  window.addEventListener("scroll", syncTopBtn, { passive: true });
  topBtn.addEventListener("click", () => window.scrollTo({ top: 0, behavior: "smooth" }));

  // Blocks are chunks separated by blank lines, each a paragraph, a "###" subhead or a list.
  // The prompt allows exactly that plus **bold**; everything else the model may emit anyway
  // (links, code, tables, blockquotes, emoji, [1]-style citations, *emphasis*) is stripped
  // so it never shows or reaches the teaching notes. A chunk with no markdown lines stays one
  // paragraph with the exact text the old paragraph-only splitter produced — saved trees
  // address children by block index, so markdown-free text must split identically.
  const LINE = {
    fence: /^\s*(`{3,}(?=[^`]*$)|~{3,})/,   // ```x``` on one line is not an opening fence
    heading: /^\s*#{1,6}\s+(.*)$/,
    bullet: /^\s*[-*•]\s+(.*)$/,
    numbered: /^\s*\d{1,3}[.)]\s+(.*)$/,
    quote: /^\s*>\s?/,
    tableRule: /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/,
    tableRow: /^\s*\|.*\|\s*$/,
  };
  // Only what shows as emoji goes: ↔ ♂ ✔ are chemistry, genetics and ticks, and Hindi and Persian need the
  // zero-width joiner. A skin tone, a variation selector or a joined sequence makes the whole thing an emoji.
  const PICTURE = "\\p{Extended_Pictographic}[\\u{FE0F}\\u{1F3FB}-\\u{1F3FF}]*";
  const EMOJI = new RegExp(" ?(?:[\\u{1F1E6}-\\u{1F1FF}\\u{1F3FB}-\\u{1F3FF}]|(?![©®])(?:" +
    PICTURE + "(?:\\u{200D}" + PICTURE + ")+|(?=\\p{Emoji_Presentation}|\\p{Extended_Pictographic}[\\u{FE0F}\\u{1F3FB}-\\u{1F3FF}])" + PICTURE + "))+", "gu");
  // A line of nothing but signs stays empty, as before: saved branches hang on block numbers.
  const SIGNS = /[\s\u{1F1E6}-\u{1F1FF}\u{1F3FB}-\u{1F3FF}\u{FE0F}\u{200D}\u{20E3}\p{Extended_Pictographic}]+/gu;

  // Inline pass: plain text plus the ranges of it that were **bold**. Bold is the only inline
  // markup kept; the rest is flattened to its visible text before the bold scan.
  // Stars and brackets that are code or maths, not markup, ride through the clean-up as one private
  // character each, so no offset moves. Only clear shapes: a missed one is cleaned up like prose.
  const mask = (s) => s.replace(/\*/g, "\uE000").replace(/\[/g, "\uE001").replace(/\]/g, "\uE002");
  const unmask = (s) => s.replace(/\uE000/g, "*").replace(/\uE001/g, "[").replace(/\uE002/g, "]");

  function parseInline(raw) {
    const flat = raw
      .replace(/`([^`\n]*)`/g, (_, code) => mask(code))
      .replace(/\\\*/g, "\uE000")   // \* is a star
      // [label](url) → label. handlers[i](event) is a call: glued to a name, and the target is no address.
      .replace(/\[([^\]\n]*)\]\(([^)\n]*)\)/g, (m, label, to, at, all) =>
        /\w$/.test(all.slice(0, at)) && !/[.\/:#]/.test(to) ? mask(m) : label)
      // A citation, but only where it can hardly be anything else: "known.[1] Later". nums[2] is an index, [1, 5]
      // an interval, [3] an answer: losing one makes the sentence wrong, a citation left in is only untidy.
      .replace(/([a-z)]\.)(?:\[\d+(?:\s*,\s*\d+)*\])+(?=\s+[A-Z]|\s*$)/g, "$1")
      // x**2, 3 * 4, 2*3
      .replace(/((?:^|[^A-Za-z*])[A-Za-z]|[\d)\]])\*\*(?=\d+(?![\d*]))/g, (_, a) => `${a}\uE000\uE000`)
      .replace(/\d\*(?=\d)|\d \*(?= \d)/g, (m) => m.slice(0, -1) + "\uE000")
      .replace(new RegExp(`((?:^|[\\s(])\\*{1,3})(?:${EMOJI.source})+ +`, "gu"), "$1")   // **✅ Yes**: the space goes too, or it is not bold
      .replace(EMOJI, "")
      .replace(/^[\s\S]*$/, (line) => line.replace(SIGNS, "") && !/^\s*\*(?:\s+\*)+\s*$/.test(line) ? line : "");   // * * * too
    let text = "";
    const bold = [], italic = [];
    // Longest delimiter first: *** is both, ** bold, * italic. Underscores are deliberately not
    // emphasis — prose rarely means them that way and snake_case identifiers would be mangled.
    // A star with a space inside it, or between two letters, is multiplication or *args, not emphasis.
    // Bold may hold a star (**A* search**), and f(**a) then g(**b) is no bold.
    const re = /\*\*\*([^*\s](?:[^*\n]*?[^*\s])?)\*\*\*|\*\*([^*\s](?:(?:[^*\n]|\*(?!\*))*?[^*\s([{])?)\*\*|(^|[^A-Za-z0-9_)\]*])\*([^*\s](?:[^*\n]*?[^*\s])?)\*(?![A-Za-z0-9_])/g;
    let last = 0, m;
    while ((m = re.exec(flat))) {
      text += flat.slice(last, m.index) + (m[3] ?? "");
      const body = m[1] ?? m[2]?.replace(/(^|[^\w)\]*])\*([^*\s](?:[^*]*?[^*\s])?)\*(?!\w)/g, "$1$2") ?? m[4];
      const range = [text.length, text.length + body.length];
      if (m[1] != null) { bold.push(range); italic.push(range); }
      else if (m[2] != null) bold.push(range);
      else italic.push(range);
      text += body;
      last = m.index + m[0].length;
    }
    text += flat.slice(last);
    const lead = text.length - text.trimStart().length;
    const out = text.trim();
    const remap = (ranges) => ranges
      .map(([s, e]) => [s - lead, e - lead])
      .map(([s, e]) => [Math.max(0, s), Math.min(out.length, e)])
      .filter(([s, e]) => e > s);
    return { text: unmask(out), bold: remap(bold), italic: remap(italic) };
  }

  function proseBlocksOf(text) {
    const blocks = [];
    for (const chunk of text.split(/\n\s*\n/)) {
      let para = [], list = null, quote = [], table = null;
      const flush = () => {
        if (para.length) {
          const inline = parseInline(para.join("\n"));
          if (inline.text) blocks.push({ kind: "paragraph", ...inline });
        }
        if (list?.items.length) blocks.push({ ...list, text: list.items.map(i => i.text).join("\n") });
        if (quote.length) {
          const inline = parseInline(quote.join("\n"));
          if (inline.text) blocks.push({ kind: "quote", ...inline });
        }
        // One row and no |---| line is a sentence such as |x| + |y|, not a table.
      if (table && table.rows.length === 1 && !table.headerDone) blocks.push({ kind: "paragraph", ...parseInline(table.first) });
      else if (table?.rows.length) {
          blocks.push({ ...table, text: table.rows.map(r => r.map(c => c.text).join(" · ")).join("\n") });
        }
        para = []; list = null; quote = []; table = null;
      };
      // Split a | a | b | row into its cells, tolerating a missing leading or trailing pipe.
      const cellsOf = (line) => line.replace(/^\s*\|/, "").replace(/\|\s*$/, "").split("|").map(c => parseInline(c.trim()));
      for (const line of chunk.split("\n")) {
        if (LINE.fence.test(line)) continue;
        // The |---|---| rule line only marks the header, it is not a row of its own.
        if (LINE.tableRule.test(line)) { if (table) table.headerDone = true; continue; }
        let m;
        if ((m = LINE.heading.exec(line))) {
          flush();
          const inline = parseInline(m[1]);
          if (inline.text) blocks.push({ kind: "subhead", ...inline });
        } else if ((m = LINE.bullet.exec(line)) || (m = LINE.numbered.exec(line))) {
          const ordered = !LINE.bullet.test(line);
          if (para.length || quote.length || table || (list && list.ordered !== ordered)) flush();
          // Kept, so a list resumed after sub-bullets or a formula carries on counting.
          const start = ordered ? parseInt(line.trim(), 10) : 1;
          list ??= { kind: "list", ordered, items: [], ...(start > 1 && { start }) };
          const item = parseInline(m[1]);
          if (item.text) list.items.push(item);
        } else if (LINE.quote.test(line)) {
          if (para.length || list || table) flush();
          quote.push(line.replace(LINE.quote, ""));
        } else if (LINE.tableRow.test(line)) {
          if (para.length || list || quote.length) flush();
          table ??= { kind: "table", rows: [], headerDone: false, first: line };
          // Rows before the |---| rule are the header; without a rule the first row is.
          const cells = cellsOf(line);
          if (cells.length) { table.rows.push(cells); if (!table.headerDone) table.header = table.rows.length; }
        } else {
          if (list || quote.length || table) flush();
          para.push(line);
        }
      }
      flush();
    }
    return blocks;
  }
  // ── Code and math ─────────────────────────────────────────────────────────
  // Code fences and display math can hold blank lines, so they are cut out BEFORE the blank-line
  // split in proseBlocksOf and become blocks of their own. The prose between them goes through
  // proseBlocksOf unchanged, so text with neither splits exactly as it always has (saved trees
  // address children by block index). Either may still be open mid-stream: what has arrived shows.
  // The server ends a cut-off reply with this. It is a paragraph of its own, whatever was still open.
  function blocksOf(text) {
    const CUT_NOTE = "\n\n(This explanation stopped early, so part of it is missing.)";
    if (text.endsWith(CUT_NOTE)) return [...blocksOf(text.slice(0, -CUT_NOTE.length)), { kind: "paragraph", ...parseInline(CUT_NOTE.trim()) }];
    const blocks = [];
    let prose = [], code = null;
    const flush = () => { if (prose.length) blocks.push(...proseWithMath(prose.join("\n"))); prose = []; };
    for (const line of text.split(/\r?\n/)) {
      const f = LINE.fence.exec(line);
      if (code) {
        // A fence closes on a line of the same character, at least as long, with nothing after it.
        if (f && line.trim() === f[1] && f[1][0] === code.fence[0] && f[1].length >= code.fence.length) {
          blocks.push(codeBlock(code));
          code = null;
        } else code.lines.push(line);
      } else if (f) {
        flush();
        code = { fence: f[1], lang: line.trim().slice(f[1].length).trim().split(/\s+/)[0], lines: [] };
      } else prose.push(line);
    }
    flush();
    if (code) blocks.push(codeBlock(code));
    return blocks;
  }
  const codeBlock = ({ lang, lines }) => ({ kind: "code", lang, text: lines.join("\n").replace(/\s+$/, "") });

  // $$…$$ and \[…\] are display math wherever the model put them. \(…\) and $…$ are inline: a lone
  // symbol ($x$, $v_0$, $\theta$) stays in its sentence as text, anything bigger is pulled out into
  // a block of its own. The $…$ rule is pandoc's (no space just inside either delimiter, no digit
  // right after the closing one), so "costs $5 and $10" is left alone as prices.
  // Groups: 1–2 $$ body/closer, 3–4 \[ \], 5–6 \( \), 7 inline $. An empty closer means still open.
  const MATH = /\$\$([\s\S]*?)(\$\$|$)|\\\[([\s\S]*?)(\\\]|$)|\\\(([\s\S]*?)(\\\)|$)|\$(?=[^\s$])([^$\n]*?[^\s$\\])\$(?![\d$])/g;
  // The character before an inline $ is checked here: a lookbehind is, before Safari 16.4, a syntax error
  // that takes the whole file with it.
  function* mathIn(s) {
    MATH.lastIndex = 0;
    for (let m; (m = MATH.exec(s));) {
      if (m[7] != null && /[\\$\w]/.test(s[m.index - 1] ?? "")) MATH.lastIndex = m.index + 1;
      else yield m;
    }
  }
  const GREEK = Object.fromEntries(("alpha α beta β gamma γ delta δ epsilon ε theta θ lambda λ mu μ pi π rho ρ sigma σ tau τ " +
    "phi φ omega ω Gamma Γ Delta Δ Theta Θ Lambda Λ Pi Π Sigma Σ Phi Φ Omega Ω").match(/\S+ \S+/g).map(p => p.split(" ")));
  const SUP = "⁰¹²³⁴⁵⁶⁷⁸⁹", SUB = "₀₁₂₃₄₅₆₇₈₉";
  function inlineSymbol(tex) {
    const t = tex.trim();
    if (/^\d+(\.\d+)?$/.test(t)) return t;
    const g = /^\\([A-Za-z]+)$/.exec(t);
    if (g) return GREEK[g[1]] ?? null;
    const m = /^([A-Za-z]{1,2})(?:([_^])\{?(\d{1,2})\}?)?$/.exec(t);
    if (!m) return null;
    return m[1] + (m[2] ? [...m[3]].map(d => (m[2] === "^" ? SUP : SUB)[d]).join("") : "");
  }
  function proseWithMath(text) {
    const out = [];
    let carry = "", last = 0;
    // A dollar or a backslash inside `code` is code (shell, PHP, regex), not maths. Same length, so indexes hold.
    const masked = text.replace(/`[^`\n]*`/g, s => s.replace(/[$\\]/g, "_"));
    for (const m of mathIn(masked)) {
      const inline = m[7] ?? (m[5] != null && m[6] ? m[5] : null);
      const symbol = inline != null ? inlineSymbol(inline) : null;
      const before = carry + text.slice(last, m.index);
      last = m.index + m[0].length;
      // In a table row it stays in its cell, as source: a block of its own would cut the table apart.
      const end = text.indexOf("\n", m.index), line = text.slice(text.lastIndexOf("\n", m.index) + 1, end < 0 ? undefined : end);
      const inRow = !m[0].includes("\n") && LINE.tableRow.test(line);
      if (symbol != null || inRow) { carry = before + (symbol ?? (m[1] ?? m[3] ?? m[5] ?? m[7]).trim().replace(/\|/g, "∣")); continue; }
      carry = "";
      out.push(...proseBlocksOf(before));
      const tex = (m[1] ?? m[3] ?? m[5] ?? m[7]).trim();
      const open = (m[1] != null && !m[2]) || (m[3] != null && !m[4]) || (m[5] != null && !m[6]);
      if (tex) out.push(mathBlock(tex, open));
    }
    out.push(...proseBlocksOf(carry + text.slice(last)));
    return out;
  }
  // One equation per line, so a derivation or a system reads down the page rather than across it.
  // A block using & alignment stays one aligned environment so its columns still line up.
  function mathBlock(tex, open) {
    const rows = tex.split(/\n|\\\\/).map(l => l.trim()).filter(Boolean);
    const lines = /\\begin\{/.test(tex) ? [tex]
      : /(^|[^\\])&/.test(tex) ? [`\\begin{aligned}${rows.join("\\\\")}\\end{aligned}`]
      : rows;
    return { kind: "math", text: tex, lines, open };
  }
  const plainBlocksOf = (text) => blocksOf(text).map(b => b.text);

  const explaining = new Set();   // the explanations still coming in
  function reset() {
    nodes = []; seq = 0; pending = null;   // not streamingCount: a request still running takes itself off
    for (const c of explaining) c.abort();   // their tree is gone, and each word of the rest is paid for
    topicId = null; topicReady = null; draftId = crypto.randomUUID(); owner = user?.id ?? null;
    treeEl.innerHTML = "";
    settle();
    hideToolbar();
    teachBtn.disabled = true;
    updateBanner();
    queueToc();
  }

  // ── Uploaded material ───────────────────────────────────────────────────
  // Slides, a PDF or a photo, read once on the server and kept here as text. It is not part of
  // the saved tree: the explanations it produced are what's worth keeping, not the raw file.
  // maxlength drops the end of a long paste without a word, and a pasted question's end is the question.
  // The forms are novalidate: this only tells, it must not stop the submit button.
  for (const el of [topicEl, askInput, followInput, document.getElementById("customTopic")]) {
    const tell = (e) => {   // pasted or dragged in; spaces in front take room too
      const text = ((e.clipboardData || e.dataTransfer)?.getData("text") || "").replace(/\r\n/g, "\n").trimEnd();
      if (el.value.length - (el.selectionEnd - el.selectionStart) + text.length <= el.maxLength) return;
      setTimeout(() => {   // after the paste has landed
        el.setCustomValidity(`Only the first ${el.maxLength} characters fit. Check the end.`);
        el.reportValidity();
        setTimeout(() => el.setCustomValidity(""), 4000);
      });
    };
    el?.addEventListener("paste", tell);
    el?.addEventListener("drop", tell);
  }

  // For an error page with no sentence of its own.
  const httpSaid = (status) => status >= 400 && status < 500 ? `That didn't work (error ${status}). Try again.` : "The server had a problem. Try again.";

  const MAX_UPLOAD_MB = 8;
  let materialText = "";
  let uploads = 0;          // bumped when a file is dropped, so its late answer is too
  let materialUrl = "";     // blob URL of the picked file, for the side panel
  let mediaMeta = null;     // { name, mimeType } of the file behind materialUrl
  const viewBtn    = document.getElementById("learnViewBtn");
  const mediaEl    = document.getElementById("learnMedia");
  const mediaName  = document.getElementById("learnMediaName");
  const mediaBody  = document.getElementById("learnMediaBody");
  const mediaClose = document.getElementById("learnMediaClose");

  function showMedia(name, mimeType) {
    if (!mediaEl || !materialUrl) return;
    mediaName.textContent = name;
    mediaName.title = name;
    mediaBody.innerHTML = "";
    // A browser downloads Word and slides instead of showing them.
    if (/\.(docx|pptx)$/i.test(name)) mediaBody.textContent = "No preview for this file type. It has been read.";
    else {
      const el = document.createElement(mimeType.startsWith("image/") ? "img" : "iframe");
      if (el.tagName === "IMG") el.alt = name; else el.title = name;
      el.src = materialUrl;
      mediaBody.appendChild(el);
    }
    mediaEl.hidden = false;
    screen.classList.add("with-media");
    if (viewBtn) viewBtn.hidden = true;
  }

  function hideMedia() {
    if (!mediaEl) return;
    mediaEl.hidden = true;
    mediaBody.innerHTML = "";
    screen.classList.remove("with-media");
    if (viewBtn) viewBtn.hidden = !materialUrl;
  }

  mediaClose?.addEventListener("click", hideMedia);
  viewBtn?.addEventListener("click", () => { if (mediaMeta) showMedia(mediaMeta.name, mediaMeta.mimeType); });

  function setUpload(state, label) {
    uploadEl.classList.toggle("busy", state === "busy");
    uploadEl.classList.toggle("has-file", state === "ready");
    uploadText.textContent = label;
    fileInput.disabled = state === "busy";
    goBtn.disabled = state === "busy" || streamingCount > 0;   // or the topic is explained without the file
  }

  function revokeMaterialUrl() {
    if (materialUrl) { try { URL.revokeObjectURL(materialUrl); } catch (_) {} }
    materialUrl = "";
  }

  function clearUpload() {
    uploads++;
    hideMedia();
    revokeMaterialUrl();
    mediaMeta = null;
    if (viewBtn) viewBtn.hidden = true;
    materialText = "";
    fileInput.value = "";
    setUpload("empty", "Upload");
  }

  // Show a failure on the control for a few seconds, then put the label back.
  function failUpload(label, ms) {
    setUpload("empty", label);
    fileInput.value = "";
    // Not while the next file is being read: this also switches Learn back on.
    setTimeout(() => { if (!materialText && !fileInput.disabled) setUpload("empty", "Upload"); }, ms);
  }

  async function onFilePicked() {
    const file = fileInput.files?.[0];
    if (!file) return;
    // Fails fast here; the server check is the one that actually enforces it.
    if (file.size > MAX_UPLOAD_MB * 1024 * 1024) {
      failUpload(`Too big (max ${MAX_UPLOAD_MB} MB)`, 4000);
      return;
    }
    setUpload("busy", "Reading…");
    const mine = ++uploads, began = Date.now();
    if (waiting) delete waiting.upload;   // a file picked meanwhile is the newer one
    try {
      const res = await fetch("/api/learn/material", {
        method: "POST",
        headers: { "Content-Type": file.type || "application/octet-stream", "X-File-Name": encodeURIComponent(file.name) },
        body: file,
        signal: AbortSignal.timeout?.(180_000),   // Learn waits for this, so a stalled upload has to end
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.text) throw new Error(data.error || httpSaid(res.status));
      if (mine !== uploads) return;
      materialText = data.text;
      revokeMaterialUrl();
      materialUrl = URL.createObjectURL(/\.csv$/i.test(file.name) ? new Blob([file], { type: "text/plain;charset=utf-8" }) : file);   // a CSV would download, not show
      mediaMeta = { name: file.name, mimeType: file.type || "" };
      showMedia(mediaMeta.name, mediaMeta.mimeType);
      const short = file.name.length > 22 ? file.name.slice(0, 20) + "…" : file.name;
      // A long file is cut on the server. Said on the control itself: a tooltip is not seen on a touch screen.
      setUpload("ready", `${short}${data.truncated ? " (start only)" : ""} ✕`);
      uploadEl.title = `Using ${data.truncated ? "only the start of " : ""}${file.name} — click to remove`;
      // Nothing to learn about yet: offer the filename as the topic so Learn is one click away.
      if (!topicEl.value.trim()) topicEl.value = file.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim();
    } catch (err) {
      console.warn("[Poken][Learn] upload failed:", err);
      if (mine !== uploads) return;
      // The server's whole sentence: cut at 40 letters it lost "Try again in a minute".
      // The server hangs up on an upload after two minutes: on a slow line that is not "no connection", and the same file fails again.
      failUpload(err.name === "TimeoutError" || (err.name === "TypeError" && Date.now() - began > 100_000) ? "Took too long, try a smaller file" : err.name === "TypeError" ? "No connection, try again" : err.message || "Couldn't read that", 8000);
    }
  }

  fileInput?.addEventListener("change", onFilePicked);
  // Once a file is attached the control becomes its own remove button.
  uploadEl?.addEventListener("click", (e) => {
    if (!materialText) return;              // no file yet: let the label open the picker
    e.preventDefault();
    clearUpload();
  });

  uploadEl?.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); uploadEl.click(); }
  });

  // ── Saving ──────────────────────────────────────────────────────────────
  // Fire-and-forget: a failed save never interrupts learning (the store logs it). It is tried
  // again with the next save, and leaving the page warns while anything is still unsaved.
  const worthSaving = (n) => !!(n.text.trim() || n.imageData || n.imagePath);
  // Per node, so the warning stays honest after a sign-out (what's already saved, stays saved).
  // `stale`: saved once, but a later change to it (a mastery mark, its suggestions) was not.
  const owed = (n) => !n.saved || n.stale;
  const hasUnsavedWork = () => nodes.some(n => worthSaving(n) && owed(n));

  // The learn_nodes `extras` column: glosses and suggestion chips, or null if neither came back.
  const extrasOf = (n) => (n.terms || n.suggestions ? { keyTerms: n.terms || [], suggestions: n.suggestions || [] } : null);

  function startSavedTopic() {
    // Whose it is goes with it: another tab may sign in as somebody else before this one is told, and the database
    // then refuses it instead of filing it in their account.
    const p = store().createTopic({ id: draftId, user_id: owner, title: topic, language: topicLang || langEl.value }).then(id => {
      // Answering after the learner moved on, it must not take over the tree now open.
      if (topicReady === p) { topicId = id; if (!id) topicReady = null; }   // failed: the next save tries again
      return id;
    });
    topicReady = p;
  }

  // Signed in with work that isn't saved (made while signed out, carried across the Google
  // redirect, or finished before sign-in was known): write it all, parents first.
  async function saveAll(auto) {
    // Once: persist() writes every other unsaved node too, so one call each would try each of them N times.
    const first = nodes.find(n => owed(n) && !n.streaming && worthSaving(n));
    if (first) await persist(first, auto);
  }

  // A save that failed is tried again without the learner doing anything, and said until it is in. One timer for
  // the tree; the pauses are spread, so a class that lost the network together does not come back together.
  let problem = "";   // what the banner says while something could not be saved
  let retryTimer = 0, tries = 0, retrying = false;
  function retryIn(ms = [5, 15, 60][Math.min(tries, 2)] * 1000 * (1 + Math.random() / 2)) {
    clearTimeout(retryTimer);
    retryTimer = setTimeout(retry, ms);
  }
  function saveFailed() {
    // A refusal looks like a bad line from here: after enough tries, say that it may never go.
    problem = tries < 4 ? "Not saved yet. Trying again."
      : "Still not saved, and it may not be possible. Keep this tab open and copy anything you need. Trying again.";
    if (!retryTimer) retryIn();
    updateBanner();
  }
  function settle(said = "") {
    clearTimeout(retryTimer);
    retryTimer = 0; tries = 0; problem = said;
    updateBanner();
  }
  async function retry() {
    retryTimer = 0;
    if (!user || !hasUnsavedWork()) return settle();
    if (document.hidden || retrying) return;   // coming back to the tab, or the try that is running, carries on
    retrying = true;
    tries++;
    try { await saveAll(true); } finally { retrying = false; }
  }
  window.addEventListener("online", () => { if (problem) retryIn(Math.random() * 5000); });
  document.addEventListener("visibilitychange", () => { if (!document.hidden && problem && !retryTimer) retryIn(Math.random() * 3000); });

  // Signing out empties this page for the next person, so what is not in yet gets one more try and then a question.
  window.pokenLearnMaySignOut = async () => {
    if (!user || !hasUnsavedWork()) return true;
    await Promise.race([saveAll(true), new Promise(r => setTimeout(r, 3000))]);   // by itself: a deleted topic stays deleted
    return !hasUnsavedWork() || ask({ title: "Sign out without saving?", body: "Your Learn topic isn't saved yet. If someone else signs in here, it is lost.", confirmLabel: "Sign out", focusCancel: true });
  };

  // Signed in, leaving a tree loses whatever never saved: try once more, then ask.
  const atRisk = () => !!user && !streamingCount && hasUnsavedWork();
  let dropQuestion = null;   // one at a time: whatever else is clicked meanwhile gets the same answer
  function mayDrop() {
    return (dropQuestion ||= (async () => {
      const who = user?.id;   // the click, and the answer, are about this person's tree
      // A request that never answers must not leave the click doing nothing.
      let tried = false;
      await Promise.race([saveAll().then(() => { tried = true; }), new Promise(r => setTimeout(r, 3000))]);
      if (screen.style.display !== "block") return false;   // they have gone elsewhere meanwhile
      const ok = !hasUnsavedWork() || await ask({
        title: "Leave without saving?",
        // A slow line is not a failed save: that one may still get there.
        body: tried ? "This topic couldn't be saved. Check your connection. If you leave now, the unsaved part is lost."
          : "This topic is still being saved. If you leave now, part of it may be lost.",
        confirmLabel: "Leave anyway",
        focusCancel: true,   // it follows an Enter or a click by a moment
      });
      return ok && user?.id === who;   // signed out is somebody else too: a guest's topic goes to the next sign-in
    })().finally(() => { dropQuestion = null; }));
  }

  async function persist(node, auto) {
    const s = store();
    if (!s || !user || !byId(node.id) || !worthSaving(node)) return;
    const who = user.id, tree = draftId;
    let failed = false;
    const fresh = !topicReady;
    if (fresh) startSavedTopic();
    const tid = await topicReady;
    // Left before any of it was saved: the topic just made would be listed and open as a blank page.
    if (fresh && tid && tid !== topicId) return s.deleteTopic?.(tid);
    // Earlier failures go first: a branch is refused until its parent is in.
    // Never one still being written, a mastery mark included: the save that ends it carries the mark.
    for (const n of nodes.filter(n => !n.streaming && (n === node || (owed(n) && worthSaving(n))))) {
      if (!tid) { failed = true; break; }                // the topic could not be made
      if (tid !== topicId) return;                       // the tree was switched
      if (n.imageData && !n.imagePath) {
        const path = await s.uploadDiagram(n.id, n.imageData.base64, n.imageData.mimeType);
        if (tid !== topicId) return;   // the tree was switched meanwhile
        n.imagePath = path;
      }
      if (!n.text.trim() && !n.imagePath) { failed ||= !!n.imageData; continue; }   // nothing worth saving (e.g. a failed branch)
      const ok = await s.saveNode({
        id: n.id,
        user_id: owner,
        topic_id: tid,
        parent_id: n.parentId,
        kind: n.kind,
        label: n.label,
        question: n.question,
        after_block: n.afterBlock,
        // Creation time, not first-save time: a quick branch finishes (and saves) before a slow
        // sibling, and loadTree orders by created_at — siblings would come back swapped.
        created_at: n.createdAt,
        mastery: n.mastery,
        // The database takes 20,000 characters. Over that, every save was refused: keep the start, and say so.
        body: n.text.length > 20_000 ? `${cut(n.text, 19_900)}\n\n(This explanation stopped early, so part of it is missing.)` : n.text,
        extras: extrasOf(n),
        image_path: n.imagePath || null,
      });
      if (ok && tid === topicId) { n.saved = true; n.stale = false; }
      failed ||= !ok;
      // Deleted in another tab or on another device and still being added to here: save all that is on screen again.
      // Something new only: a mastery mark on what was already saved must not bring a deleted topic back.
      if (!ok && !n.saved && await s.topicGone?.(tid, owner) && tid === topicId) {
        // A try made by itself must not bring a deleted topic back: only something the learner does may.
        if (auto) return settle("This topic was deleted somewhere else, so this part of it isn't being saved.");
        topicReady = null; topicId = null; draftId = crypto.randomUUID();
        nodes.forEach(x => { x.saved = false; x.imagePath = null; });   // its pictures went with it
        return persist(node);
      }
      // Not when the topic is gone: see above.
      if (!ok && n.saved && tid === topicId && !(await s.topicGone?.(tid, owner))) n.stale = true;
    }
    if (user?.id !== who || draftId !== tree) return;   // another account or another tree by now
    if (!hasUnsavedWork()) settle();
    else if (failed) saveFailed();
    else updateBanner();
  }

  // ── Render ──────────────────────────────────────────────────────────────
  const BLOCK_TAGS = { subhead: "h4", quote: "blockquote", table: "div", math: "div", code: "pre" };

  function crumbHtml(node) {
    const trail = trailOf(node);
    return trail.map((t, i) => i === trail.length - 1 ? `<b>${esc(t)}</b>` : esc(t)).join(" → ");
  }
  const esc = (s) => s.replace(/[&<>"]/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]));

  function renderBlocks(node) {
    // Children hang off specific blocks; keep them attached across re-renders.
    const children = new Map();
    node.el.querySelectorAll(":scope > .learn-node.child").forEach(el => {
      const i = Number(el.dataset.afterBlock);
      children.set(i, [...(children.get(i) || []), el]);
    });
    // Redrawing (a new chunk, late key terms) must not throw the keyboard back to the top of the page.
    const at = document.activeElement?.parentElement === node.el ? document.activeElement.dataset.blockIdx : null;
    node.el.querySelectorAll(":scope > .learn-block, :scope > .learn-node.child").forEach(el => el.remove());
    const usedTerms = new Set();   // gloss each key term once per node, at its first occurrence
    blocksOf(node.text).forEach((block, i) => {
      const tag = BLOCK_TAGS[block.kind] || (block.kind === "list" ? (block.ordered ? "ol" : "ul") : "p");
      const p = document.createElement(tag);
      // Every block, whatever its kind, is a direct child of the node carrying .learn-block:
      // drag-select, block indexing and the collapse rules all key off that. A table can be
      // wider than the column, so its scrolling wrapper is the block. Assigned, not added, so
      // any other class must come after this line.
      p.className = "learn-block";
      if (block.start) p.start = block.start;
      p.dir = block.kind === "math" || block.kind === "code" ? "ltr" : "auto";   // Arabic reads right to left
      if (block.kind === "table") p.classList.add("learn-table-wrap");
      p.dataset.nodeId = node.id;
      p.dataset.blockIdx = i;
      p.said = block.text;   // matched against: the browser's translator rewrites what is on screen
      // By keyboard: Enter selects the whole paragraph and moves on to its follow-ups.
      p.tabIndex = 0;
      p.setAttribute("aria-description", "Press Enter for follow-ups");
      p.onkeydown = (e) => {
        if (e.key !== "Enter" || e.target !== p) return;
        e.preventDefault();
        document.getSelection().selectAllChildren(p);
        setTimeout(() => deeperBtn.focus(), 50);   // the toolbar opens on selectionchange
      };
      if (block.kind === "math") {
        p.classList.add("learn-math");
        p.dataset.latex = block.text;   // what selection and context read, rather than rendered glyphs
        renderMath(p, block);
      } else if (block.kind === "code") {
        p.classList.add("learn-code");
        if (block.lang) p.dataset.lang = block.lang;
        const code = document.createElement("code");
        code.textContent = block.text;
        p.append(code);
      } else if (block.kind === "table") {
        const table = document.createElement("table");
        block.rows.forEach((cells, r) => {
          const tr = document.createElement("tr");
          for (const cell of cells) {
            const td = document.createElement(r < (block.header || 0) ? "th" : "td");
            decorateTerms(td, cell, node.terms, usedTerms);
            tr.append(td, " ");   // cells apart in textContent, which is what a selection reads
          }
          table.append(tr, "\n");
        });
        p.append(table);
      } else if (block.kind === "list") {
        // Newlines between items so textContent (what selection and context read) keeps them apart.
        block.items.forEach((item, j) => {
          if (j) p.append("\n");
          const li = document.createElement("li");
          decorateTerms(li, item, node.terms, usedTerms);
          p.append(li);
        });
      } else {
        decorateTerms(p, block, node.terms, usedTerms);
      }
      node.el.appendChild(p);
      for (const child of children.get(i) || []) node.el.appendChild(child);
    });
    if (node.suggestEl) node.el.appendChild(node.suggestEl);   // suggestions stay last
    if (at != null) node.el.querySelector(`:scope > .learn-block[data-block-idx="${at}"]`)?.focus({ preventScroll: true });
    queueToc();
  }

  // KaTeX builds its own escaped markup from the LaTeX, and with trust off (its default) commands
  // like \href are refused, so model-written LaTeX cannot inject HTML. Each equation is rendered
  // once and reused, because the whole node re-renders on every streamed chunk.
  const mathCache = new Map();
  function renderMath(el, block) {
    for (const tex of block.lines) {
      const eq = document.createElement("div");
      eq.className = "learn-eq";
      if (block.open || !window.katex) {
        eq.classList.add("learn-eq-src");   // still streaming, or KaTeX didn't load: show the source
        eq.textContent = tex;
      } else {
        if (!mathCache.has(tex)) mathCache.set(tex, window.katex.renderToString(tex, { displayMode: true, throwOnError: false }));
        eq.innerHTML = mathCache.get(tex);
      }
      el.append(eq);
    }
  }
  // KaTeX loads deferred so a slow CDN never holds up the app; anything drawn before it arrived
  // (a saved topic restored at page load) is redrawn once it does.
  document.getElementById("katexCss")?.setAttribute("media", "all"); // "print" kept it from blocking first paint
  document.getElementById("katexJs")?.addEventListener("load", () => nodes.forEach(n => n.text && renderBlocks(n)), { once: true });

  // Append text[from, to) to el, wrapping bold ranges in <strong> and italic ranges in <em>.
  // The two sets can overlap (***both***), so cut at every boundary instead of walking one set.
  function appendRich(el, inline, from, to) {
    const { text } = inline;
    const bold = inline.bold || [], italic = inline.italic || [];
    const cuts = new Set([from, to]);
    for (const [s, e] of [...bold, ...italic]) {
      if (s > from && s < to) cuts.add(s);
      if (e > from && e < to) cuts.add(e);
    }
    const points = [...cuts].sort((a, b) => a - b);
    const covers = (ranges, i) => ranges.some(([s, e]) => i >= s && i < e);
    for (let k = 0; k < points.length - 1; k++) {
      const a = points[k], b = points[k + 1];
      if (b <= a) continue;
      let node = document.createTextNode(text.slice(a, b));
      if (covers(italic, a)) { const em = document.createElement("em"); em.append(node); node = em; }
      if (covers(bold, a)) { const st = document.createElement("strong"); st.append(node); node = st; }
      el.append(node);
    }
  }

  // Wrap the first occurrence of each key term in a span that shows its gloss on hover/focus.
  // Text-only DOM (textContent/createElement), so model output is never parsed as HTML.
  // Terms are matched on the plain text, so a term inside a bolded phrase is still glossed.
  function decorateTerms(p, inline, terms, used) {
    const { text } = inline;
    if (!terms?.length) { appendRich(p, inline, 0, text.length); return; }
    const lower = text.toLowerCase();
    const hits = [];
    for (const t of terms) {
      const key = t.term.toLowerCase();
      if (used.has(key)) continue;
      const at = lower.indexOf(key);
      if (at >= 0) hits.push({ at, end: at + key.length, t, key });
    }
    hits.sort((a, b) => a.at - b.at);
    let cursor = 0;
    for (const h of hits) {
      if (h.at < cursor) continue;   // overlaps a term already wrapped
      appendRich(p, inline, cursor, h.at);
      const span = document.createElement("span");
      span.className = "learn-term";
      span.tabIndex = 0;
      span.dataset.gloss = h.t.gloss;
      appendRich(span, inline, h.at, h.end);
      p.append(span);
      cursor = h.end;
      used.add(h.key);
    }
    appendRich(p, inline, cursor, text.length);
  }

  // Key-term glosses + "go deeper" suggestion chips (fresh from the server or from a saved tree).
  function applyExtras(node, { keyTerms = [], suggestions = [] }) {
    node.terms = keyTerms;
    node.suggestions = [...suggestions];
    node.suggestEl = null;
    if (node.suggestions.length) {
      const row = document.createElement("div");
      row.className = "learn-suggest";
      const label = document.createElement("span");
      label.className = "learn-suggest-label";
      label.textContent = "Go deeper:";
      row.append(label);
      for (const s of node.suggestions) {
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = s;
        b.dir = "auto";
        b.addEventListener("click", () => {
          b.remove();
          node.suggestions = node.suggestions.filter(x => x !== s);
          if (!row.querySelector("button")) { row.remove(); node.suggestEl = null; }
          persist(node);   // a used suggestion stays used after reload
          spawn({ nodeId: node.id, blockIdx: blocksOf(node.text).length - 1, text: s }, "deeper", "", node.text).then((child) => {
            if (child.text) return;   // it failed, so it is still there to try
            node.suggestEl?.remove();
            applyExtras(node, { keyTerms: node.terms, suggestions: [...node.suggestions, s] });
            persist(node);
          });
        });
        row.append(b);
      }
      node.suggestEl = row;
    }
    renderBlocks(node);
  }

  // After a node finishes. Optional — on any failure the explanation simply stays as it is.
  async function addExtras(node) {
    try {
      const res = await fetch("/api/learn/extras", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ topic, text: plainBlocksOf(node.text).join("\n\n"), language: langEl.value }),
      });
      if (!res.ok) return;
      const extras = await res.json();
      if (!byId(node.id)) return;   // tree was reset meanwhile
      applyExtras(node, extras);
      // A branch is labelled with its highlight until then; a short title reads better in the
      // contents and the breadcrumb. The root keeps the topic.
      if (node.parentId != null && extras.title) {
        node.label = extras.title;
        node.el.querySelector(":scope > .learn-crumb-row > .learn-crumb").innerHTML = crumbHtml(node);
        queueToc();
      }
      persist(node);
    } catch (_) { /* extras are optional */ }
  }

  // A branch folds away everything below its crumb. Collapsing is per node and survives
  // re-renders because the class lives on node.el, which renderBlocks never replaces.
  function wireFold(node) {
    const btn = node.el.querySelector(":scope > .learn-crumb-row > .learn-fold");
    if (!btn) return;
    btn.addEventListener("click", (e) => {
      e.stopPropagation();   // the crumb row sits inside a node that has its own handlers
      setFolded(node, !node.el.classList.contains("collapsed"));
    });
  }

  function setFolded(node, folded) {
    node.el.classList.toggle("collapsed", folded);
    const btn = node.el.querySelector(":scope > .learn-crumb-row > .learn-fold");
    if (!btn) return;
    btn.innerHTML = folded ? "&#9656;" : "&#9662;";
    btn.setAttribute("aria-expanded", folded ? "false" : "true");
    btn.title = folded ? "Expand" : "Collapse";
  }

  // Opening a saved topic starts folded: you came back to navigate, not to re-read every
  // rabbit hole you opened last time. A fresh tree you are actively building stays open.
  function foldAllBranches() {
    for (const n of nodes) if (n.parentId != null) setFolded(n, true);
  }

  function showFigure(node, src, alt) {
    const fig = document.createElement("figure");
    fig.className = "learn-figure";
    const img = document.createElement("img");
    img.src = src;
    img.alt = alt;
    const cap = document.createElement("figcaption");
    cap.textContent = "AI-generated diagram — check labels against the explanation.";
    fig.append(img, cap);
    node.el.appendChild(fig);
  }

  function createNode(parentId, label, afterBlockIdx, question = "", { id, kind, createdAt, mastery } = {}) {
    const node = {
      id: id || crypto.randomUUID(), seq: seq++, createdAt: createdAt || new Date().toISOString(),
      mastery: mastery || "read",
      parentId, kind: kind || (parentId == null ? "root" : "deeper"),
      label, question, afterBlock: parentId == null ? null : afterBlockIdx,
      text: "", el: document.createElement("div"), streaming: true,
    };
    node.el.className = "learn-node" + (parentId != null ? " child" : "");
    node.el.dataset.nodeId = node.id;
    node.el.dataset.mastery = node.mastery;
    node.el.innerHTML = `<div class="learn-crumb-row">${parentId != null ? `<button type="button" class="learn-fold" aria-expanded="true" title="Collapse">&#9662;</button>` : ""}<div class="learn-crumb" dir="auto">${crumbHtml(node)}</div></div>`
      + (question ? `<p class="learn-question" dir="auto">${esc(question)}</p>` : "")
      + `<div class="learn-thinking" role="status"><span class="learn-spinner"></span><span>Thinking…</span></div>`;
    if (parentId != null) wireFold(node);
    nodes.push(node);
    if (parentId == null) {
      treeEl.appendChild(node.el);
    } else {
      node.el.dataset.afterBlock = afterBlockIdx;
      const parent = byId(parentId);
      const anchor = parent.el.querySelector(`:scope > .learn-block[data-block-idx="${afterBlockIdx}"]`);
      if (!anchor) {
        parent.el.appendChild(node.el);   // saved tree whose paragraph count changed; keep it visible
      } else {
        // Insert after the anchor block and after any children already hanging off it.
        let after = anchor;
        while (after.nextElementSibling && after.nextElementSibling.classList.contains("child")) after = after.nextElementSibling;
        after.insertAdjacentElement("afterend", node.el);
      }
    }
    queueToc();
    return node;
  }

  // ── Streaming ───────────────────────────────────────────────────────────
  function startStreaming(node) {
    node.el.classList.add("streaming");
    streamingCount++;
    setGoBusy(true);
  }

  function endStreaming(node) {
    node.streaming = false;
    node.el.classList.remove("streaming");
    streamingCount--;
    setGoBusy(streamingCount > 0);
  }

  function showError(node, e, fallback) {
    const err = document.createElement("p");
    err.className = "learn-error";
    err.textContent = (e.name === "TimeoutError" ? "This is taking too long. Try again."
      : e instanceof TypeError ? "Couldn't reach the server — check your connection and try again." : e.message) || fallback;
    node.el.appendChild(err);
  }

  async function explain(node, body) {
    startStreaming(node);
    // "Thinking…" until the first words arrive; say more if it's taking long, so a slow
    // connection doesn't look like a hang.
    const thinking = node.el.querySelector(".learn-thinking");
    const slowTimer = setTimeout(() => {
      if (thinking?.isConnected) thinking.lastElementChild.textContent = "Still thinking… this can take a moment on a slow connection.";
    }, 8000);
    const stopThinking = () => { clearTimeout(slowTimer); thinking?.remove(); };
    // A reply that goes quiet is given up on: nothing else on the page can start until it ends.
    const quiet = new AbortController();
    explaining.add(quiet);
    let quietTimer;
    const heard = () => { clearTimeout(quietTimer); quietTimer = setTimeout(() => quiet.abort(new DOMException("", "TimeoutError")), 90_000); };
    try {
      heard();
      const res = await fetch("/api/learn/explain", {
        signal: quiet.signal,
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // The upload rides along on every explanation, root and rabbit hole alike, so going
        // deeper stays anchored to the learner's own slides rather than drifting to the topic.
        body: JSON.stringify(materialText ? { ...body, material: materialText } : body),
      });
      if (!res.ok || !res.body) throw new Error((await res.json().catch(() => ({}))).error || httpSaid(res.status));
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "", finished = false;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        heard();
        buf += dec.decode(value, { stream: true });
        const events = buf.split("\n\n");
        buf = events.pop();
        for (const ev of events) {
          const line = ev.split("\n").find(l => l.startsWith("data:"));
          if (!line) continue;
          const msg = JSON.parse(line.slice(5));
          if (msg.error) throw new Error(msg.error);
          if (msg.done) finished = true;
          if (msg.text) { stopThinking(); node.text += msg.text; renderBlocks(node); }
        }
      }
      if (!node.text) throw new Error("No explanation came back. Try again.");
      if (!finished) throw new Error("The explanation was cut off. Try again.");
      persist(node);
      updateBanner();
      addExtras(node);   // not awaited: the explanation is usable now
    } catch (e) {
      node.text = "";     // a half-written explanation isn't saved, and what isn't saved can't have branches
      renderBlocks(node);
      showError(node, e, "Explanation failed.");
    } finally {
      explaining.delete(quiet);
      clearTimeout(quietTimer);
      stopThinking();
      endStreaming(node);
      teachBtn.disabled = !nodes.some(n => n.text.trim());   // a failed first explanation leaves nothing to teach
    }
  }

  function setGoBusy(busy) {
    goBtn.disabled = busy || fileInput.disabled;
    followBtn.disabled = busy;
    topicsBtn.disabled = busy;   // the list can't be opened until the writing ends
    goBtn.innerHTML = busy ? '<span class="learn-spinner"></span>Learning…' : "Learn";
  }

  // ── Selection → toolbar ─────────────────────────────────────────────────
  function hideToolbar() {
    toolbar.hidden = true; pending = null; askMode = false;
    askForm.hidden = true; actionsEl.hidden = false; askInput.value = "";
  }

  function showToolbarFor(range, { node, blockIdx, text, context }) {
    pending = { nodeId: node.id, blockIdx, text, context };
    const r = range.getBoundingClientRect();
    toolbar.hidden = false;
    const half = toolbar.offsetWidth / 2 + 8;   // centred on the selection, but never off the screen
    toolbar.style.left = `${Math.max(half, Math.min(r.left + r.width / 2, window.innerWidth - half)) + window.scrollX}px`;
    toolbar.style.top  = `${r.top + window.scrollY}px`;
  }

  document.addEventListener("selectionchange", () => {
    if (screen.style.display === "none" || !screen.style.display) return;
    if (askMode) return;   // typing the question moves the selection into the input
    const sel = document.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) { hideToolbar(); return; }
    const range = sel.getRangeAt(0);
    const info = selectionInfo(range);
    if (!info || info.node.streaming || (info.text.length < 2 && !han.test(info.text))) { hideToolbar(); return; }   // 熵 is a word
    showToolbarFor(range, info);
  });

  // The selected text within ONE explanation, possibly across several of its paragraphs.
  // A selection that runs on into a nested explanation is clamped to the one it started in.
  // The branch attaches under the last selected paragraph; all selected paragraphs are context.
  function selectionInfo(range) {
    const blockOf = (n) => (n.nodeType === 1 ? n : n.parentElement)?.closest(".learn-block");
    const anchor = blockOf(range.startContainer) || blockOf(range.endContainer);
    if (!anchor) return null;
    const node = byId(anchor.dataset.nodeId);
    if (!node) return null;
    const blocks = [...node.el.querySelectorAll(":scope > .learn-block")].filter(b => range.intersectsNode(b));
    // Character offset of a DOM boundary within the block's text (terms are nested spans).
    const offsetIn = (b, container, offset) => {
      const r = document.createRange();
      r.selectNodeContents(b);
      r.setEnd(container, offset);
      return r.toString().length;
    };
    // Dragging selects characters, not words: widen a boundary that splits a word ("detec|ts")
    // to the whole word. Not for Han characters — no spaces, so "the word" would be the sentence.
    const inWord = (c) => !!c && /[\p{L}\p{M}\p{N}]/u.test(c) && !/\p{Script=Han}/u.test(c);
    const parts = blocks.map(b => {
      if (b.dataset.latex != null) return b.dataset.latex;   // an equation is taken whole, as LaTeX
      const full = b.textContent;
      let s = b.contains(range.startContainer) ? offsetIn(b, range.startContainer, range.startOffset) : 0;
      let e = b.contains(range.endContainer) ? offsetIn(b, range.endContainer, range.endOffset) : full.length;
      while (s > 0 && inWord(full[s - 1]) && inWord(full[s])) s--;
      while (e < full.length && inWord(full[e]) && inWord(full[e - 1])) e++;
      return full.slice(s, e).replace(/\s+/g, " ").trim();
    });
    const used = blocks.filter((_, i) => parts[i]);
    if (!used.length) return null;
    return {
      node,
      blockIdx: Number(used[used.length - 1].dataset.blockIdx),
      text: parts.filter(Boolean).join("\n\n"),
      context: used.map(b => b.dataset.latex ?? b.textContent).join("\n\n"),
    };
  }

  // Keep the toolbar's own clicks from clearing the selection first (but let the input take focus).
  toolbar.addEventListener("mousedown", e => { if (e.target !== askInput) e.preventDefault(); });

  // Branch off a selection. mode: "deeper" | "ask" (with question) | "simplify" | "visual".
  function spawn({ nodeId, blockIdx, text, context }, mode, question = "", parentTextOverride = "") {
    const parent = byId(nodeId);
    const parentText = parentTextOverride || context || plainBlocksOf(parent.text)[blockIdx] || "";
    const short = shorten(text);
    const label = mode === "ask" ? shorten(question)
      : mode === "simplify" ? `In simpler words: ${short}`
      : mode === "visual" ? `Picture: ${short}`
      : short;
    const node = createNode(nodeId, label, blockIdx, question, { kind: mode });
    node.el.scrollIntoView({ behavior: "smooth", block: "nearest" });
    if (mode === "visual") return draw(node, { topic, selection: text, parentText });
    return explain(node, {
      topic, language: langEl.value, chain: chainOf(node), selection: text, parentText, question,
      mode: mode === "simplify" ? "simplify" : undefined,
    }).then(() => node);
  }

  function branch(mode, question = "") {
    if (!pending) return;
    const sel = pending;
    hideToolbar();
    document.getSelection()?.removeAllRanges();
    // The toolbar's mousedown is prevented so the selection survives the click, which also
    // leaves a double-clicked key term focused, and its :focus gloss tooltip stuck on screen
    // over the new explanation. Drop that focus now that the selection is consumed.
    const active = document.activeElement;
    if (active?.classList?.contains("learn-term")) active.blur();
    spawn(sel, mode, question);
  }

  // "Show me": an image node. Its text stays empty, so it is left out of the teaching notes.
  async function draw(node, body) {
    startStreaming(node);
    const thinking = node.el.querySelector(".learn-thinking");
    if (thinking) thinking.lastElementChild.textContent = "Drawing… images take 10–20 seconds.";
    const quiet = new AbortController();   // reset() gives up on it too: until then nothing else can start
    explaining.add(quiet);
    const late = setTimeout(() => quiet.abort(new DOMException("", "TimeoutError")), 120_000);
    try {
      const res = await fetch("/api/learn/visual", {
        signal: quiet.signal,
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.base64) throw new Error(data.error || httpSaid(res.status));
      showFigure(node, `data:${data.mimeType};base64,${data.base64}`, `Diagram: ${body.selection}`);
      // Save the picture too, so it's there when the tree is reopened. Signed out, the bytes
      // stay on the node so saveAll() can upload them after sign-in.
      node.imageData = { base64: data.base64, mimeType: data.mimeType };
      persist(node);   // not awaited, as for words: a save that hangs must not keep "Learning…" up
      updateBanner();
    } catch (e) {
      showError(node, e, "Image failed.");
    } finally {
      explaining.delete(quiet);
      clearTimeout(late);
      thinking?.remove();
      endStreaming(node);
    }
  }

  deeperBtn.addEventListener("click", () => branch("deeper"));
  simplifyBtn.addEventListener("click", () => branch("simplify"));
  visualBtn.addEventListener("click", () => branch("visual"));

  askBtn.addEventListener("click", () => {
    if (!pending) return;
    askMode = true;   // set before focus: focusing the input moves the selection out of the text
    actionsEl.hidden = true;
    askForm.hidden = false;
    askInput.focus();
  });
  askForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const q = askInput.value.trim();
    if (q) branch("ask", q);
  });
  // Escape anywhere in the toolbar goes back to the paragraph it was opened from.
  toolbar.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || e.isComposing || e.keyCode === 229) return;
    const from = pending && byId(pending.nodeId)?.el.querySelector(`:scope > .learn-block[data-block-idx="${pending.blockIdx}"]`);
    document.getSelection().removeAllRanges();
    hideToolbar();
    from?.focus();
  });
  // Clicking anywhere else abandons the question.
  document.addEventListener("mousedown", (e) => { if (askMode && !toolbar.contains(e.target)) hideToolbar(); });

  // ── Handoff: tree → teaching notes ────────────────────────────────────
  // app.js's connect() asks for notes on the session topic; the tree belongs to its topic,
  // so Teach this, Teach Again and a setup-screen start on the same topic all get it.
  // Budget: materials_text caps at 60k shared with uploaded files (plan §3), so aim for 30k,
  // dropping the deepest, then oldest, branches first. The root explanation always stays.
  const LEARN_NOTES_BUDGET = 30_000;

  function compileNotes(budget = LEARN_NOTES_BUDGET, given) {
    const depth = (n) => { let d = 0; for (let p = n; p.parentId != null; p = byId(p.parentId)) d++; return d; };
    // Document order: each deep-dive right after the paragraph it came from.
    const ordered = [...treeEl.querySelectorAll(".learn-node")]
      .map(el => byId(el.dataset.nodeId))
      .filter(n => n && n.text.trim());
    if (!ordered.length) return "";
    const section = (n) => `## ${trailOf(n).join(" → ")}\n\n${plainBlocksOf(n.text).join("\n\n")}`;
    const sections = new Map(ordered.map(n => [n, section(n)]));
    const keep = new Set(ordered);
    let size = ordered.reduce((s, n) => s + sections.get(n).length + 2, 0);
    const droppable = ordered.filter(n => n.parentId != null).sort((a, b) => depth(b) - depth(a) || a.seq - b.seq);
    while (size > budget && droppable.length) {
      const n = droppable.shift();
      keep.delete(n);
      size -= sections.get(n).length + 2;
    }
    given?.push(...[...keep].map(n => n.id));
    const dropped = ordered.length - keep.size;
    const header = `What the teacher studied in Learn Mode about "${topic}" (${keep.size} explanation${keep.size === 1 ? "" : "s"}`
      + (dropped ? `; ${dropped} deeper one${dropped === 1 ? "" : "s"} left out for length` : "") + "):";
    return `${header}\n\n${ordered.filter(n => keep.has(n)).map(n => sections.get(n)).join("\n\n")}`.slice(0, budget);
  }

  const isThisTopic = (sessionTopic) =>
    !!topic && !!sessionTopic && sessionTopic.trim().toLowerCase() === topic.toLowerCase();

  let sentIds = [];   // the explanations in the notes the last lesson was given; long trees are cut to fit
  window.pokenLearnNotes = (sessionTopic, budget) => {
    sentIds = [];
    return isThisTopic(sessionTopic) ? compileNotes(budget, sentIds) : "";
  };

  // The saved learn_topics row this session was taught off, so an open question can point back
  // at the tree. Null for a straight-to-teaching session, which is why open_questions.topic_id
  // is nullable and topic_title is what the page actually groups by.
  window.pokenLearnTopicId = (sessionTopic) => (isThisTopic(sessionTopic) ? topicId : null);

  // ── The loop: reflection → mastery → dig back in ──────────────────────
  // Sent when a session starts, so the reflection can tag each gap with the explanation it
  // belongs to. Only explanations with text (a diagram can't be "taught").
  window.pokenLearnIndex = (sessionTopic) => (isThisTopic(sessionTopic)
    ? nodes.filter(n => n.text.trim()).sort((a, b) => a.seq - b.seq)
        .map(n => ({ id: n.id, label: n.label || topic })).slice(0, 60)
    : []);

  function setMastery(node, mastery) {
    if (node.mastery === mastery) return;
    node.mastery = mastery;
    node.el.dataset.mastery = mastery;
    persist(node);
  }

  // After a teaching session: what the reflection flagged is shaky, what it didn't is a level
  // better. Only explanations the lesson was given move (see below).
  // Mastery only: the reflection page itself offers the way back, one button per concept.
  window.pokenLearnReflection = (data, sessionTopic) => {
    if (!isThisTopic(sessionTopic)) return;   // the lesson was about something else
    // In the notes, so it could be taught, and in the index, so a gap in it could be reported.
    const indexed = window.pokenLearnIndex(sessionTopic).map(n => n.id);
    const taught = nodes.filter(n => sentIds.includes(n.id) && indexed.includes(n.id));
    if (!taught.length) return;
    const shaky = new Set((data?.gapNodes || []).map(g => g?.nodeId).filter(Boolean));
    for (const node of taught) {
      if (shaky.has(node.id)) setMastery(node, "shaky");
      else setMastery(node, node.mastery === "taught" || node.mastery === "solid" ? "solid" : "taught");
    }
  };

  // Reflection → Learn Mode for one concept: the explanation it came from when we know it,
  // otherwise a fresh topic. Never discards a tree with unsaved work — that one waits for a click.
  window.pokenLearnRevisit = (label, nodeId, gapText = "") => {
    if (nodeId && byId(nodeId)) { digInto(nodeId, label, gapText); return; }
    const t = String(label || "").trim();
    if (!t) return;
    leaveReflection();
    show();
    topicEl.value = t;
    if (hasUnsavedWork()) { topicEl.focus(); return; }
    const lesson = document.getElementById("sessionLanguage")?.value;   // not the language of a tree left open
    if (lesson) langEl.value = lesson;
    form.requestSubmit();
  };

  // ── "Learn this" → the paragraph it is actually about ───────────────────
  const STOPWORDS = new Set(("the a an and or but of in on at to for from with as is are was were be been being " +
    "it its this that these those they them their there here how why what when which who whom whose not no " +
    "can could should would will shall may might do does did done have has had you your we our i " +
    // The other lesson languages, or their "why is it not" words alone pass for a match.
    "que qué por los las una unos unas del como cómo para porque cuando cuándo donde dónde son está están esto esta este pero más muy " +
    "der das und ist sind nicht warum wie wer wann wenn ein eine einen einem einer den dem des sich auch oder aber mit von für auf " +
    "les des une est sont pas pourquoi comment quand qui quoi dans avec pour sur que mais ou ces cette elle ils " +
    "uma umas dos das não são como porquê quando onde com mas mais isso isto essa esse " +
    "werden wird wurde worden kann können könnte muss müssen haben hat diese dieser " +
    "peut peuvent être fait font elles leur leurs puede pueden ser tiene tienen hay pode podem tem têm " +
    "क्या क्यों कैसे कहाँ कौन होता होती होते हैं और नहीं लिए यह वह इस उस करता करती करते " +
    "لماذا كيف ماذا متى أين هذا هذه ذلك التي الذي على إلى عند تكون يكون ليس " +
    "为什么 什么 如何 怎么 怎样 我们 你们 他们 它们 这个 那个 这些 那些 一个 可以 需要 因为 所以 但是 不是 就是").split(" "));

  // Chinese is written without spaces, and most of its words are two characters long.
  const han = /\p{Script=Han}/u;
  const chinese = Intl.Segmenter && new Intl.Segmenter("zh", { granularity: "word" });   // Firefox before 125 has none
  const wordsOf = (s) => String(s || "").toLowerCase().replace(/\*+/g, " ")
    .replace(/\p{Script=Han}+/gu, run => (chinese ? ` ${Array.from(chinese.segment(run), x => x.segment).join(" ")} ` : run))
    .split(/[^\p{L}\p{M}\p{N}]+/u).filter(w => w.length > (han.test(w) ? 1 : 2) && !STOPWORDS.has(w));

  // How many of the wanted (distinct) words the text contains, longer words weighing more —
  // "photolysis" identifies a paragraph, "process" does not.
  function matchScore(want, text) {
    const have = new Set(wordsOf(text));
    let score = 0;
    for (const w of want) if (have.has(w)) score += Math.min(han.test(w) ? w.length * 2 : w.length, 12);
    return score;
  }

  // Which paragraph is the gap about? A node searches that explanation's own paragraphs; no node
  // searches the whole tree, which is what an open question needs. A tie goes to the earlier
  // block, and a weak score to nothing, because a wrong confident highlight is worse than none.
  function bestBlockFor(node, ...phrases) {
    const want = new Set(phrases.flatMap(wordsOf));
    if (!want.size) return null;
    const blocks = node ? node.el.querySelectorAll(":scope > .learn-block") : treeEl.querySelectorAll(".learn-block");
    let best = null, bestScore = 0;
    for (const el of blocks) {
      const score = matchScore(want, el.said ?? el.textContent);
      if (score > bestScore) { best = el; bestScore = score; }
    }
    return bestScore >= 6 ? best : null;
  }

  function clearHighlight() {
    treeEl.querySelectorAll(".learn-hl").forEach(el => el.classList.remove("learn-hl"));
  }

  function highlight(el) {
    revealAncestors(el);
    el.classList.add("learn-hl");
    el.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  // Unfold every collapsed ancestor, or the target sits inside a hidden branch.
  function revealAncestors(el) {
    for (let p = el.parentElement; p && p !== treeEl; p = p.parentElement) {
      if (p.classList?.contains("learn-node") && p.classList.contains("collapsed")) {
        const n = byId(p.dataset.nodeId);
        if (n) setFolded(n, false); else p.classList.remove("collapsed");
      }
    }
  }

  // Open Questions → Learn Mode, at the paragraph most likely to answer the question.
  // Unlike a reflection concept, the tree usually is not loaded yet: an open question carries a
  // saved topic id, so open that topic first and then search all of its explanations.
  window.pokenLearnFromQuestion = async ({ topicId: tid, topicTitle, question, language } = {}) => {
    show();
    clearHighlight();
    const q = String(question || "").trim(), who = user?.id, at = moves;
    // Nothing can be opened while an explanation is being written: wait for it, or the question's topic is skipped.
    while (streamingCount && moves === at && user?.id === who) await new Promise(r => setTimeout(r, 200));
    let ownTopicOpen = false;
    if (tid) {
      // Already open? Don't reload and lose scroll position or unsaved branches.
      if (tid !== topicId && await openTopic(tid) === "stayed") return true;
      if (moves !== at) return true;
      ownTopicOpen = tid === topicId;
      if (ownTopicOpen) {
        const hit = bestBlockFor(null, q);
        if (hit) { highlight(hit); return true; }
      }
    }
    // Its own topic had nothing matching — or it has no topic at all. The answer may still be
    // sitting in something else already studied, so search the saved explanations before
    // falling back to writing a new one.
    if (await openBestSavedMatch(q, at)) return true;
    if (moves !== at || user?.id !== who) return true;   // the question was the last person's
    // Nothing better found: if we already opened the question's own topic, stay there.
    if (ownTopicOpen) return true;

    // Nothing saved is relevant. Offer the topic as a fresh explanation rather than dropping
    // the user on an empty screen.
    const t = String(topicTitle || "").trim();
    if (!t) return false;
    // A lesson started from setup links to no topic, though one of that name may be saved: that one, not a twin.
    const list = await store()?.listTopics?.();
    const same = list?.find(x => x.title.trim().toLowerCase() === t.toLowerCase() && (!language || x.language === language));
    if (moves !== at || user?.id !== who) return true;
    const opened = same && (same.id === topicId || await openTopic(same.id) !== false);
    if (opened && nodes.length) return true;   // an empty one is no answer
    if (user?.id !== who) return true;
    topicEl.value = t;
    // What could not be read may well be saved: writing it now would make a twin of it. Learn is theirs to press.
    if (list === null || (same && !opened)) {
      if (language && !nodes.length) langEl.value = language;
      return true;
    }
    if (hasUnsavedWork()) { topicEl.focus(); return true; }
    if (language) langEl.value = language;   // not before: the tree still on screen has its own
    form.requestSubmit();
    return true;
  };

  // A "### " subhead is the title of the paragraph under it, so score them as one unit. Left
  // apart, a three-word heading like "Light-Dependent Reactions" scores far below a long,
  // loosely related paragraph elsewhere — which is exactly the wrong answer for a question that
  // names the heading almost word for word.
  function scorableChunks(body) {
    const out = [];
    let carry = "";
    for (const chunk of body.split(/\n\s*\n/)) {
      const t = chunk.trim();
      if (!t) continue;
      if (/^#{1,6}\s/.test(t)) { carry = t.replace(/^#{1,6}\s+/, "") + "\n"; continue; }
      out.push(carry + t);
      carry = "";
    }
    if (carry) out.push(carry);
    return out;
  }

  // Search the saved explanations for the one that best answers this question, open its topic
  // and highlight the paragraph. Postgres does the narrowing (ilike on any of the question's
  // distinctive words, and returns at most 60 rows in no set order);
  // the scoring that decides the winner happens here, on the same scale the
  // in-tree matcher uses, so a weak match is rejected rather than opened on a hunch.
  async function openBestSavedMatch(question, at) {
    const s = store();
    const want = wordsOf(question);
    if (!s || !user || !want.length || typeof s.searchNodes !== "function") return false;
    const hits = await s.searchNodes(want);
    if (moves !== at) return true;
    if (!hits.length) return false;
    // Score the best PARAGRAPH in each body, not the body as a whole: a long, loosely related
    // explanation otherwise beats a short one that answers the question outright, just by
    // containing more words. The body is already here, so this costs nothing extra.
    const unique = new Set(want);
    let best = null, bestScore = 0;
    for (const hit of hits) {
      for (const para of scorableChunks(String(hit.body))) {
        const score = matchScore(unique, para);
        if (score > bestScore) { best = hit; bestScore = score; }
      }
    }
    if (!best || bestScore < 10 || !best.topicId) return false;   // a weak match is worse than none
    if (best.topicId !== topicId && await openTopic(best.topicId) === "stayed") return true;
    if (best.topicId !== topicId) return false;                   // the topic was deleted meanwhile
    const target = bestBlockFor(byId(best.id) || null, question);
    if (target) highlight(target);                                // else: right topic open, no one paragraph stood out
    return true;
  }

  // Leave the reflection screen for Learn Mode. disconnect(true) is app.js: it cleans up the
  // socket, mic and audio without navigating.
  function leaveReflection() {
    disconnect(true);
    document.getElementById("reflection-screen").style.display = "none";
    document.getElementById("reflection-loading-screen")?.classList.remove("visible");
  }

  // Reflection screen → Learn Mode, scrolled to the paragraph the concept came from.
  function digInto(nodeId, label = "", gapText = "") {
    leaveReflection();
    show();
    const node = byId(nodeId);
    if (!node) return;
    clearHighlight();
    const target = bestBlockFor(node, label, gapText);
    if (target) { highlight(target); return; }
    // No paragraph clearly matched: flash the whole explanation rather than guess.
    revealAncestors(node.el);
    node.el.scrollIntoView({ behavior: "smooth", block: "center" });
    node.el.classList.add("focus");
    setTimeout(() => node.el.classList.remove("focus"), 2000);
  }

  // ── Saved topics ────────────────────────────────────────────────────────
  const ago = (iso) => {
    const s = (Date.now() - new Date(iso).getTime()) / 1000;
    if (s < 60) return "just now";
    if (s < 3600) return `${Math.floor(s / 60)} min ago`;
    if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
    return new Date(iso).toLocaleDateString();
  };

  // In-app confirm (app.js); falls back to the browser's confirm() if it isn't loaded.
  const ask = (opts) => typeof window.pokenConfirm === "function"
    ? window.pokenConfirm({ danger: true, ...opts })
    : Promise.resolve(confirm(opts.body || opts.title));

  let topicsRun = 0;
  const NOT_DELETED = "Couldn't delete this. Check your connection and try again.";
  async function showTopics(notDeleted = []) {
    const run = ++topicsRun;
    const s = store();
    if (!s || !user) { topicsEl.replaceChildren(); return; }
    let list = await s.listTopics();
    const more = list?.length > 50;
    if (more) list = list.slice(0, 50);
    if (run !== topicsRun) return;               // a newer call owns the list now
    topicsEl.replaceChildren();
    if (nodes.length || (list && !list.length)) return;   // a tree opened meanwhile, or nothing saved yet
    const h = document.createElement("div");
    h.className = "learn-topics-title";
    if (!list) {
      h.textContent = `${notDeleted.length ? "Not everything was deleted. " : ""}Couldn't load your topics. Check your connection and try again.`;
      topicsEl.append(h);
      return;
    }
    const hText = document.createElement("span");
    hText.textContent = "Your topics";
    const clearAll = document.createElement("button");
    clearAll.type = "button";
    clearAll.className = "learn-topics-clear";
    clearAll.textContent = "Delete all";
    clearAll.addEventListener("click", async () => {
      const n = list.length;
      const ok = await ask({
        // The list stops at the newest 50. Only what it shows is deleted: older topics show up next.
        title: !more ? `Delete all ${n} topic${n === 1 ? "" : "s"}?` : `Delete the ${n} topics listed?`,
        body: "Everything you explored in them will be removed. This can't be undone.",
        confirmLabel: "Delete all",
      });
      if (!ok) return;
      moves++;
      clearAll.disabled = true;
      const kept = [];
      for (const t of list) if (!await s.deleteTopic(t.id)) kept.push(t.id);
      showTopics(kept);
    });
    h.append(hText, clearAll);
    topicsEl.append(h);
    if (more) {   // only 50 are listed, and the older ones are not gone
      const note = document.createElement("small");
      note.textContent = "Only your 50 newest topics are listed.";
      topicsEl.append(note);
    }
    for (const t of list) {
      const row = document.createElement("div");
      row.className = "learn-topic";
      const open = document.createElement("button");
      open.type = "button";
      open.className = "learn-topic-open";
      const title = document.createElement("span");
      title.dir = "auto";
      title.textContent = t.title;
      const meta = document.createElement("small");
      meta.textContent = notDeleted.includes(t.id) ? NOT_DELETED : `${t.language} · ${ago(t.updated_at)}`;
      open.append(title, meta);
      open.addEventListener("click", async () => {
        if ((await openTopic(t.id)) === false) meta.textContent = await store().topicGone?.(t.id, user?.id)
          ? "This topic was deleted somewhere else."
          : "Couldn't open this. Check your connection and try again.";
      });
      const del = document.createElement("button");
      del.type = "button";
      del.className = "learn-topic-delete";
      del.title = `Delete "${t.title}"`;
      del.setAttribute("aria-label", `Delete ${t.title}`);
      del.textContent = "×";
      del.addEventListener("click", async () => {
        const ok = await ask({ title: "Delete this topic?", body: `Delete "${t.title}" and everything you explored in it?` });
        if (!ok) return;
        moves++;
        if (await s.deleteTopic(t.id)) showTopics();   // counts again, and the 51st topic moves up
        else if (run === topicsRun) meta.textContent = NOT_DELETED;
        else showTopics([t.id]);                       // the list was drawn again meanwhile
      });
      row.append(open, del);
      topicsEl.append(row);
    }
  }

  // Rebuild a tree exactly as it was: same nesting, glosses, suggestions and diagrams.
  // Rows use the learn_nodes column names, oldest first so a parent renders before its
  // children. `image_data` (not a column) carries an unsaved diagram across the redirect.
  function rebuild(title, language, rows, { saved = false } = {}) {
    reset();
    topicsEl.replaceChildren();
    topic = title; topicLang = language;
    topicEl.value = title;
    langEl.value = language;
    // A parent goes in before its branches whatever the dates say: they come from the clock of whichever
    // computer made each one, and one that is slow dates a branch before the explanation it grew from.
    const byRowId = new Map(rows.map(r => [r.id, r])), ordered = new Set();
    const place = (r) => { if (r && !ordered.has(r)) { place(byRowId.get(r.parent_id)); ordered.add(r); } };
    rows.forEach(place);
    for (const row of ordered) {
      if (row.parent_id && !byId(row.parent_id)) continue;   // orphan (shouldn't happen)
      const node = createNode(row.parent_id, row.label, row.after_block, row.question, { id: row.id, kind: row.kind, createdAt: row.created_at, mastery: row.mastery });
      node.el.querySelector(".learn-thinking")?.remove();
      node.streaming = false;
      node.saved = saved;            // from the database: already saved; from the stash: not yet
      node.text = row.body || "";
      renderBlocks(node);
      if (row.extras) applyExtras(node, row.extras);
      if (row.image_data) {
        node.imageData = row.image_data;
        showFigure(node, `data:${row.image_data.mimeType};base64,${row.image_data.base64}`, `Diagram: ${node.label}`);
      } else if (row.unfinished) {
        showError(node, new Error(row.kind === "visual"
          ? "This picture was still being drawn at sign-in, so it could not be kept. To draw it again, select the same words and choose Show me."
          : "This explanation was still being written at sign-in, so it could not be kept. Ask for it again."));
      } else if (row.lost_picture) {
        showError(node, new Error("This picture was too big to keep through sign-in. To draw it again, select the same words and choose Show me."));
      } else if (row.image_path) {
        node.imagePath = row.image_path;
        store()?.diagramUrl(row.image_path).then(url => {
          if (!byId(node.id)) return;
          if (url) showFigure(node, url, `Diagram: ${node.label}`);
          else showError(node, new Error("This picture couldn't be loaded. Reopen the topic to try again."));
        });
      }
    }
    teachBtn.disabled = !nodes.some(n => n.text.trim());
    window.scrollTo(0, 0);
  }

  let topicAsked = 0;
  // Goes up when the person leaves Learn, starts something else or deletes a topic. An answer that
  // was still on its way then must not take the screen back.
  let moves = 0;
  async function openTopic(id) {
    if (streamingCount) return;
    const s = store(), asked = ++topicAsked, at = moves;
    const data = s && await s.loadTree(id);
    // An explanation started, or another topic was picked, while this one loaded.
    if (streamingCount || asked !== topicAsked || at !== moves) return;
    if (!data) return false;   // it could not be loaded
    // Ask only now that there is something to put in its place.
    if (atRisk() && !(await mayDrop())) return "stayed";
    if (streamingCount || asked !== topicAsked || at !== moves) return;
    rebuild(data.topic.title, data.topic.language, data.nodes, { saved: true });
    topicId = id;
    topicReady = Promise.resolve(id);
    foldAllBranches();   // reopened from My topics: navigate first, read second
    updateBanner();
  }

  // ── Accounts ────────────────────────────────────────────────────────────
  // Signing in leaves the page for Google, which would lose an unsaved tree, so it's stashed
  // in sessionStorage first and rebuilt on return (then saved, now that there's a user).
  const STASH_KEY = "poken_learn_stash";

  // The same picture in fewer characters, redrawn from what the page has decoded. One still loading would come out blank.
  function smaller(node) {
    const img = node.el.querySelector(":scope > .learn-figure > img");
    if (!img?.complete || !img.naturalWidth) return node.imageData;
    try {
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;   // full size: the labels are small print
      const g = canvas.getContext("2d");
      g.fillStyle = "#fff";                // JPEG has no transparency
      g.fillRect(0, 0, canvas.width, canvas.height);
      g.drawImage(img, 0, 0);
      let url = canvas.toDataURL("image/webp", 0.85);
      if (!url.startsWith("data:image/webp")) url = canvas.toDataURL("image/jpeg", 0.85);   // Safari writes no WebP
      const [, mimeType, base64] = /^data:(image\/(?:webp|jpeg));base64,(.+)$/.exec(url) || [];   // types the bucket takes
      return base64 && base64.length < node.imageData.base64.length ? { base64, mimeType } : node.imageData;
    } catch (_) { return node.imageData; }
  }

  function stashTree() {
    if (waiting) return;   // the last one is not on screen yet: there is nothing here to put in its place
    // Only the tree's contents; app.js decides which screen the return from Google opens.
    // One still being made goes empty and marked: its words so far would come back looking finished, and be saved that way.
    const rows = nodes.filter(n => n.streaming || worthSaving(n)).sort((a, b) => a.seq - b.seq).map(n => ({
      id: n.id, parent_id: n.parentId, kind: n.kind, label: n.label, question: n.question,
      after_block: n.afterBlock, body: n.streaming ? "" : n.text, unfinished: n.streaming || undefined, created_at: n.createdAt,
      extras: extrasOf(n), mastery: n.mastery,
      image_data: n.imageData || null, image_path: n.imagePath || null,
    }));
    // The attached file goes along too: every later explanation is anchored to it.
    const upload = materialText ? { text: materialText, label: uploadText.textContent, title: uploadEl.title } : null;
    const stash = { owner, topicId, draftId, topic, language: topicLang || langEl.value, rows, upload };
    const put = () => { try { sessionStorage.setItem(STASH_KEY, JSON.stringify(stash)); return true; } catch (_) { return false; } };
    if (put()) return;
    // Over the ~5 MB quota (diagrams are big). Smaller copies; then the text, and as many pictures as still fit.
    for (const r of rows) if (r.image_path) r.image_data = null;   // already uploaded: it comes back from there
    const pictures = rows.filter(r => r.image_data).map(r => [r, smaller(byId(r.id))]).sort((a, b) => a[1].base64.length - b[1].base64.length);
    const leaveOut = r => { r.image_data = null; r.lost_picture = true; };
    pictures.forEach(([r]) => leaveOut(r));
    if (!put()) {
      stash.upload = null;
      if (!put()) return;   // can't stash; the leave warning was the last line of defence
    }
    for (const [r, data] of pictures) {
      r.image_data = data;
      delete r.lost_picture;
      if (!put()) leaveOut(r);
    }
  }

  function dropStash() {
    waiting = null;
    try { sessionStorage.removeItem(STASH_KEY); } catch (_) {}
  }

  async function signIn() {
    const s = store();
    if (!s) return;
    window.pokenStashForSignIn();
    if (!(await s.signInWithGoogle())) window.pokenStayedAtSignIn();
  }

  // Any sign-in anywhere may navigate away, so the tree has to be stashed first.
  let askedToSignIn = false;
  window.pokenStashForSignIn = () => { stashTree(); leavingForSignIn = askedToSignIn = true; };
  // Didn't leave after all: the tree is still on screen, and closing the tab must warn again.
  window.pokenStayedAtSignIn = () => { leavingForSignIn = false; if (!waiting) dropStash(); };

  // The control itself is rendered by app.js for every [data-poken-account] mount.
  function renderAccount() {
    if (typeof window.renderAccountControls === "function") window.renderAccountControls(user);
  }

  // "Not saved" banner: signed out, with at least one finished explanation or diagram.
  // Signed out, it offers sign-in; signed in, it only says that a save has failed.
  const bannerText = bannerEl.querySelector("span"), bannerSaid = bannerText.textContent;
  function updateBanner() {
    bannerText.textContent = user ? problem : bannerSaid;
    for (const id of ["learnBannerSignIn", "learnBannerClose"]) document.getElementById(id).style.display = user ? "none" : "";
    bannerEl.hidden = !store() || (user ? !problem : bannerDismissed || !hasUnsavedWork());
  }
  document.getElementById("learnBannerSignIn").addEventListener("click", signIn);
  document.getElementById("learnBannerClose").addEventListener("click", () => { bannerDismissed = true; updateBanner(); });

  // Browsers only allow their own generic "Leave site?" dialog here — custom text is ignored.
  window.addEventListener("beforeunload", (e) => {
    if (leavingForSignIn || !hasUnsavedWork()) return;
    e.preventDefault();
    e.returnValue = "";
  });

  // Back from Google's page without signing in, restored as it was: warn about leaving again.
  window.addEventListener("pageshow", (e) => { if (e.persisted) window.pokenStayedAtSignIn(); });

  // Stash again on the way out: a slow sign-in leaves later than the click, and the failure message says to reload.
  window.addEventListener("pagehide", () => { if (askedToSignIn && !user) stashTree(); });

  window.pokenScreens?.register("learn", () => show());

  // Left in storage until it is on screen, which takes the sign-in script: if that fails or hangs, a reload
  // still finds it.
  let waiting = null;
  try { waiting = JSON.parse(sessionStorage.getItem(STASH_KEY)); } catch (_) {}
  const hintSaid = hintEl.textContent;
  if (waiting?.rows?.length || waiting?.topic || waiting?.upload) setTimeout(() => {   // signing in from elsewhere stores an empty one
    if (waiting) hintEl.textContent = "What you had here is kept and comes back once sign-in answers. If nothing happens, check your connection and reload.";
  }, 4000);
  let firstAuthEvent = true;
  store()?.onAuthChange((u) => {
    const wasSignedIn = !!user;
    if (user?.id !== u?.id) { topicAsked++; topicsRun++; topicsEl.replaceChildren(); window.dropQuestion?.(); }   // all were the last person's
    if (wasSignedIn && user?.id !== u?.id) followInput.value = "";   // and so is a question typed but not sent
    user = u;
    renderAccount();
    topicsBtn.hidden = !user;
    if (firstAuthEvent) {
      firstAuthEvent = false;
      const stash = waiting;
      waiting = null;
      if (stash) hintEl.textContent = hintSaid;
      // Back from Google: rebuild the tree that was on screen. Which screen to open is the
      // return intent's job (app.js), so a sign-in started elsewhere doesn't land in Learn Mode.
      if (stash?.rows?.length) { rebuild(stash.topic, stash.language, stash.rows); owner = stash.owner ?? null; topicId = stash.topicId ?? null; topicReady = topicId && Promise.resolve(topicId); draftId = stash.draftId ?? draftId; }
      else if (stash?.topic) { topicEl.value = stash.topic; langEl.value = stash.language; owner = stash.owner ?? null; }   // its first explanation failed or was still being written
      if (stash?.upload) {   // no preview: the file itself did not survive the trip, only its text
        materialText = stash.upload.text;
        setUpload("ready", stash.upload.label);
        uploadEl.title = stash.upload.title;
      }
      if (stash) dropStash();   // on screen now: it must not come up again
    }
    if (user) {
      if (owner && owner !== user.id) { reset(); clearUpload(); topic = ""; topicEl.value = ""; }
      owner = user.id;
    }
    if (user && !wasSignedIn) saveAll();
    if (!user && wasSignedIn) {
      clearUpload();   // their file must not go along with the next person's topic
      settle();
      // A saved tree leaves the screen. One with unsaved work stays, for its owner alone (see above): back in,
      // all of it is saved again, over itself.
      if (!hasUnsavedWork()) { reset(); topic = ""; topicEl.value = ""; }
      else for (const n of nodes) n.saved = false;
    }
    if (!nodes.length && screen.style.display === "block") showTopics();
    updateBanner();
  });

  // ── Start / navigation ──────────────────────────────────────────────────
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const t = cut(topicEl.value.trim(), 200);   // the database's limit; a filename or concept can be longer
    if (!t || streamingCount) return;
    moves++;
    const go = ok => { if (ok && !streamingCount) startTopic(t); };
    // The page has said it is keeping this: a new topic may not throw it away without asking.
    if (waiting?.rows?.length || waiting?.topic || waiting?.upload) ask({
      title: "Drop what is kept?",
      body: `${waiting.topic ? `"${shorten(waiting.topic)}"` : "Your file"} is kept until sign-in answers. If you start a new topic now, it is lost.`,
      confirmLabel: "Start new topic",
      focusCancel: true,
    }).then(go);
    else if (atRisk()) mayDrop().then(go);
    else startTopic(t);
  });
  function startTopic(t) {
    if (waiting) { dropStash(); hintEl.textContent = hintSaid; }   // they started again: the kept one must not come back
    topic = t; topicLang = langEl.value;
    reset();
    topicsEl.replaceChildren();
    hintEl.style.display = "";
    explain(createNode(null, "", 0), { topic, language: langEl.value });
  }

  function show() {
    landing.style.display = "none";
    screen.style.display = "block";
    screen.classList.add("fade-in");
    setTimeout(() => screen.classList.remove("fade-in"), 300);
    window.scrollTo(0, 0);
    // Match the setup screen's language if the user picked one there.
    const sessionLang = document.getElementById("sessionLanguage");
    if (sessionLang?.value && !nodes.length) langEl.value = sessionLang.value;
    if (!nodes.length) showTopics();
    topicEl.focus();
  }
  // Leaving the screen drops the highlight: it marks why you arrived this time, so coming
  // back later must not find the paragraph still yellow.
  function hide() { moves++; hideToolbar(); clearHighlight(); screen.style.display = "none"; }

  // Opening Learn from the landing page always lands on the topics list, never back inside
  // whatever tree happened to still be in memory: the tab is a place to choose from, not a
  // resume button. Signed out there is no list, and what is on screen is the only copy, so it stays.
  learnFirst.addEventListener("click", () => { toTopicsList(); show(); });
  backBtn.addEventListener("click", () => { hide(); landing.style.display = "flex"; });
  // Leave the current tree (it's saved) and pick another.
  function toTopicsList() {
    if (streamingCount || (!user && hasUnsavedWork())) return;   // signed out, this screen is the only copy
    moves++;
    if (atRisk()) mayDrop().then(ok => { if (ok && !streamingCount) clearToList(); });
    else clearToList();
  }
  function clearToList() {
    reset();
    topic = "";
    topicEl.value = "";
    showTopics();
  }
  topicsBtn.addEventListener("click", toTopicsList);
  // A held key is one press: its repeats asked for the same topic again as soon as the answer had landed.
  topicEl.addEventListener("keydown", (e) => { if (e.repeat && e.key === "Enter") e.preventDefault(); });
  topicsBtn.hidden = !user;   // onAuthChange keeps this in sync
  renderAccount();

  // Hand off straight into a teaching session. connect() (app.js) reads the setup
  // fields, so fill them first, and pulls the compiled tree via pokenLearnNotes().
  // The student persona is changeable in-session.
  teachBtn.addEventListener("click", async () => {
    if (!nodes.length || teachBtn.disabled) return;
    const customTopic = document.getElementById("customTopic");
    const sessionLang = document.getElementById("sessionLanguage");
    if (customTopic) customTopic.value = topic;
    if (sessionLang) sessionLang.value = langEl.value;
    window.pokenSeedQuestion = null; // this session is about the topic, not an open question
    teachBtn.disabled = true;
    hide();
    await window.pokenConnect();
    teachBtn.disabled = false;
  });

  // After a teaching session: back into the same tree (it's still in memory), so the
  // gaps the reflection just named can be dug into. Topic carries over if there's no tree.
  document.getElementById("backToLearnBtn")?.addEventListener("click", () => {
    leaveReflection();
    if (!nodes.length) topicEl.value = document.getElementById("customTopic")?.value || "";
    show();
  });
})();
