// Runnable check for Learn Mode's block parser: node scripts/test-learn-blocks.mjs
// Evaluates the parser straight out of public/learn.js (it lives inside the page's IIFE), so this
// tests the shipped code, not a copy of it.
import fs from 'node:fs';
import assert from 'node:assert/strict';

const src = fs.readFileSync(new URL('../public/learn.js', import.meta.url), 'utf8');
const start = src.indexOf('  const LINE = {');
const end = src.indexOf('  const plainBlocksOf');
assert.ok(start > 0 && end > start, 'parser section not found in learn.js');
const { blocksOf, proseBlocksOf } = new Function(`${src.slice(start, end)}; return { blocksOf, proseBlocksOf };`)();
const kinds = (t) => blocksOf(t).map(b => b.kind);

// 1. Text with no code and no math splits exactly as before, so saved trees keep their anchors.
for (const t of [
  'One paragraph.\n\nAnother with **bold** and *italic*.',
  '### Stages\n\n- first\n- second\n\n1. a\n2. b',
  '| A | B |\n|---|---|\n| 1 | 2 |\n\n> A principle worth pausing on.',
]) assert.deepEqual(blocksOf(t), proseBlocksOf(t));

// 2. A fenced block becomes one code block, keeping its language and any blank lines inside it.
// The note on a cut-off reply is never taken into the formula or code the reply stopped in.
{
  const note = '(This explanation stopped early, so part of it is missing.)';
  assert.ok(fs.readFileSync(new URL('../server/learn.ts', import.meta.url), 'utf8').includes(`'\\n\\n${note}'`), 'the server and the page use the same words');
  const reply = 'Use `$$` here.\n\n$$\nE = mc^2\n$$\n\n~~~~sh\necho $$ ~~~\n~~~~\n\n\\[\nx\n\\]\n\n| a | b |\n|---|---|\n| $$ | 2 |\n\n> one\n> two\n\n- end $x$ \\(y\\)';
  for (let i = 1; i <= reply.length; i++) {
    const cut = blocksOf(reply.slice(0, i) + '\n\n' + note), last = cut.pop();
    assert.deepEqual([last.kind, last.text, cut], ['paragraph', note, blocksOf(reply.slice(0, i))]);
  }
}
// A quoted poem keeps its lines.
assert.equal(blocksOf('> Two roads diverged\n> in a wood')[0].text, 'Two roads diverged\nin a wood');
const code = blocksOf('Here is a loop:\n\n```python\nfor i in range(3):\n\n    print(i)\n```\n\nIt prints three lines.');
assert.deepEqual(code.map(b => b.kind), ['paragraph', 'code', 'paragraph']);
assert.equal(code[1].lang, 'python');
assert.equal(code[1].text, 'for i in range(3):\n\n    print(i)');

// 3. Mid-stream, an unclosed fence shows what has arrived instead of swallowing it.
assert.deepEqual(kinds('Intro.\n\n```js\nconst x ='), ['paragraph', 'code']);

// 4. Display math is its own block, one equation per line.
const m = blocksOf('The rate is:\n\n$$\nv = \\frac{d}{t}\na = \\frac{\\Delta v}{\\Delta t}\n$$\n\nSo speed is distance over time.');
assert.deepEqual(m.map(b => b.kind), ['paragraph', 'math', 'paragraph']);
assert.deepEqual(m[1].lines, ['v = \\frac{d}{t}', 'a = \\frac{\\Delta v}{\\Delta t}']);
assert.equal(m[1].open, false);
assert.deepEqual(kinds('Before \\[E = mc^2\\] after.'), ['paragraph', 'math', 'paragraph']);

// 5. A lone inline symbol stays in its sentence as readable text…
assert.equal(blocksOf('where $x$ is distance, $v_0$ the start and $\\theta$ the angle, $x^2$ too.')[0].text,
  'where x is distance, v₀ the start and θ the angle, x² too.');
// …but a real inline equation is pulled out into its own block.
assert.deepEqual(kinds('Energy is $E = mc^2$ which is large.'), ['paragraph', 'math', 'paragraph']);

// 6. Prices are not math.
assert.deepEqual(blocksOf('It costs $5 and $10 later.'), proseBlocksOf('It costs $5 and $10 later.'));

// 7. Mid-stream, unclosed math is marked open so it shows as source, not a red parse error.
const open = blocksOf('Look:\n\n$$\nx = \\frac{1}{');
assert.equal(open.at(-1).kind, 'math');
assert.equal(open.at(-1).open, true);

// 8. & alignment stays one aligned environment so its columns line up.
assert.deepEqual(blocksOf('$$\na &= b + c \\\\\n  &= d\n$$')[0].lines, ['\\begin{aligned}a &= b + c\\\\&= d\\end{aligned}']);

console.log('learn block parser checks done');

// Dollars and backslashes inside inline code are not maths, and a one-line triple backtick opens nothing.
for (const t of ['Use `$HOME` and `$PATH` here.', 'In a shell, `$$` is the process.\n\nNext.', 'Write `\\[` to match.\n\nNext.', '```ls -l```\n\nThen read.'])
  assert.deepEqual(blocksOf(t), proseBlocksOf(t), t);
assert.deepEqual(kinds('`$x` costs \n\n$$\na+b\n$$'), ['paragraph', 'math']);

// Maths in a table cell must not split the table.
const tm = blocksOf('| Shape | Area |\n|---|---|\n| Circle | $\\pi r^2$ |\n| Size | $|x|$ |\n\nEnd.');
assert.deepEqual(tm.map(b => b.kind), ['table', 'paragraph']);
assert.deepEqual(tm[0].rows.map(r => r.map(c => c.text)), [['Shape', 'Area'], ['Circle', '\\pi r^2'], ['Size', '∣x∣']]);

// A line that only starts with a bar is not a table row, so its formula is still drawn.
assert.deepEqual(kinds('|v| = $$\\sqrt{x^2+y^2}$$'), ['paragraph', 'math']);

assert.deepEqual(blocksOf('1. First\n   - sub\n2. Second').map(b => b.start), [undefined, undefined, 2]);

// Exponents are not bold in coaching tips and reflection gaps.
const app = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const BOLD = new Function('return ' + app.match(/const BOLD = (.*);/)[1])();
assert.equal('why x**2 differs from 2**x'.replace(BOLD, '$1<$2>'), 'why x**2 differs from 2**x');
assert.equal('**The second step** was unclear, 这是**重点**。'.replace(BOLD, '$1<$2>'), '<The second step> was unclear, 这是<重点>。');
assert.equal('Say **x**. Then **pH 7**! **熵**与**焓** **a** **b**'.replace(BOLD, '$1<$2>'), 'Say <x>. Then <pH 7>! <熵>与<焓> <a> <b>');
// Before Safari 16.4 a lookbehind is a syntax error in the whole file.
for (const f of ['app', 'auth', 'open-questions', 'learn-store', 'speech-gate', 'learn'])
  assert.doesNotMatch(fs.readFileSync(new URL(`../public/${f}.js`, import.meta.url), 'utf8'), /\(\?<[!=]/, `${f}.js has a lookbehind`);
const oq = fs.readFileSync(new URL('../public/open-questions.js', import.meta.url), 'utf8');
const key = new Function('return ' + oq.match(/const key = (.*toLowerCase.*);/)[1])();
for (const [a, b] of [['What is C++?', 'What is C?'], ['Is x > 0?', 'Is x < 0?'], ['What is 2+2?', 'What is 2-2?'], ['Why 1.5?', 'Why 15?']]) assert.notEqual(key(a), key(b));
assert.equal(key('Why is the "sky" blue?'), key('why is the sky blue'));
assert.deepEqual(blocksOf('|x| + |y|').map(b => [b.kind, b.text]), [['paragraph', '|x| + |y|']]);
assert.equal(blocksOf('| a | b |\n|---|---|\n| 1 | 2 |')[0].kind, 'table');
// "Learn about it" matches in every lesson language: question words alone are no match, and Chinese has words.
{
  const a = src.indexOf('  const STOPWORDS'), b = src.indexOf('  // Which paragraph is the gap about?');
  const { wordsOf, matchScore } = new Function(`${src.slice(a, b)}; return { wordsOf, matchScore };`)();
  const score = (q, text) => matchScore(new Set(wordsOf(q)), text);
  // "can be" in another language is no match either
  assert.ok(score('Pourquoi les feuilles peuvent-elles être jaunes ?', 'Les factures peuvent être envoyées.') < 10);
  assert.ok(score('¿Por qué las hojas pueden tener color?', 'Los billetes pueden tener varios tamaños.') < 10);
  assert.ok(score('Por que as folhas podem ficar amarelas?', 'Os bilhetes podem chegar tarde.') < 10);
  assert.ok(score('Warum werden die Blätter gelb?', 'Die Münzen werden geliefert.') < 6);
  assert.ok(score('Warum ist der Himmel blau und nicht rot?', 'Das Herz und die Lunge sind nicht klein, und der Magen ist groß.') < 6);
  assert.ok(score('¿Por qué las plantas son verdes?', 'Las ventas son muy altas, por eso las empresas crecen.') < 6);
  assert.ok(score('पौधे हरे क्यों होते हैं?', 'बादल क्यों होते हैं और बारिश कैसे होती है।') < 6);
  assert.ok(score('为什么细胞需要线粒体？', '线粒体为细胞提供能量。') >= 6);
  assert.ok(score('为什么细胞需要线粒体？', '我们可以看到，因为水会蒸发。') < 6);
}

// Code and maths keep their stars and brackets; prose is cleaned as before.
{
  const read = (t) => blocksOf(t).map(b => b.text ?? (b.items || []).map(i => i.text).join('|')).join('/');
  for (const t of ['3 * 4 * 5 = 60', 'x**2 + y**2', 'Call handlers[i](event) now.', 'arr[0] and x[1] = 5.', 'lies in [0, 1].',
    'The first is arr[0], the next arr[1] in Python, and nums[2].', 'Then grid[1][2] is a cell.', 'On the interval [1, 5] it grows.', '[3, 1, 2] is not sorted.', '[3, 1, 2]', '[4]', '在区间[1, 5]上',
    'The answer is [3].', 'θ[1] and θ[2]', 'Take a list. [1, 2] is sorted.', 'Calvin [1] and later.', 'Sort this. [3, 1, 2]', 'It gives this. [5]', '排序前是这样。[3, 1, 2]然后排序。', 'In F# xs.[0] returns the first.', 'f(**kw) calls g(**kw).',
    'f(x) = 2 * x * y', 'Here a*b*c = 6.', 'def f(*args, **kwargs):', 'So 2*(x+1)*3 grows.', 'SELECT * FROM t WHERE a * b > 3'])
    assert.equal(read(t), t);
  assert.equal(read('Use `*args` and `**kwargs`, then `a[1]`.'), 'Use *args and **kwargs, then a[1].');
  for (const [t, want] of [['**A**denosine **T**ri**P**hosphate', 'Adenosine TriPhosphate'], ['de**oxy**ribo**nucleic** acid', 'deoxyribonucleic acid'], ['H**2**O', 'H2O'],
    ['an *important* idea', 'an important idea'], ['这是*重点*内容', '这是重点内容'], ['*one* *two* (*three*)', 'one two (three)'], ['***all*** of it', 'all of it'], ['\\*not so\\*', '*not so*'],
    ['It is known.[2, 3] Later', 'It is known. Later'], ['It is known.[1]', 'It is known.'], ['It holds.[1][2] So', 'It holds. So'], ['**A* search** ranks', 'A* search ranks'], ['**✅ Correct:** yes, *🔥 hot*', 'Correct: yes, hot'], ['**The *E. coli* genome** is', 'The E. coli genome is'],
    ['[the guide](www.example.com/g) [me](mailto:a@b.c) [n](notes.html)', 'the guide me n']]) assert.equal(read(t), want, t);
  for (const t of ['* * *']) assert.equal(blocksOf(`Above.\n\n${t}\n\nBelow.`).length, 2, t);
}

// Only emoji are stripped, a skin tone takes its hand with it, and a line of signs is still no block.
{
  const read = (t) => blocksOf(t).map(b => b.text).join('/');
  for (const t of ['H+ + OH- ↔ H2O', 'Cross ♂ × ♀ flies', 'क्‍ष', '© 2026 ®']) assert.equal(read(t), t);
  for (const e of ['😀', '☝🏽', '✌🏻', '✍🏿', '⛹🏽‍♀️', '🕵🏾', '🏃‍♀', '🧑‍⚕', '🇫🇷', '✔️', '👨‍👩‍👧']) assert.equal(read(`a ${e} b`), 'a b', e);
  for (const t of ['✔', '↔', '♀', '☀', '✔ ♂']) assert.equal(blocksOf(`Above.\n\n${t}\n\nBelow.`).length, 2, t);
}

// The lesson page's bold (coaching tips, reflection gaps) must not eat the stars of f(**kw).
const LESSON_BOLD = eval(fs.readFileSync(new URL("../public/app.js", import.meta.url), "utf8").match(/const BOLD = (\/.*\/g);/)[1]);
assert.equal("f(**kw), g(**kw) is **not** bold".replace(LESSON_BOLD, "$1<$2>"), "f(**kw), g(**kw) is <not> bold");

console.log('learn blocks: ok');   // stays last: verify fails a file that ends without it
