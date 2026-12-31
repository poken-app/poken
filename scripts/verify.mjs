// `npm run verify`: typecheck, syntax checks and every scripts/test-*.{mjs,ts}, several at once.
// A test file still runs whole on its own, as the `Run:` line in it says; VERIFY_PART=2/3 in front runs one part.
// VERIFY_JOBS sets how many run at once, VERIFY_LIMIT_S how long one check (or unsplit step) may take.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Slow files, run in this many parts (one each with VERIFY_WHOLE set, as CI does, so a check that leans on the ones
// before it still meets them). Their check loop must go through part() below.
const PARTS = { 'test-page.mjs': 3, 'test-abuse.ts': 3, 'test-learn-save.mjs': 6 };
const TSX = ['--import', 'tsx'], ENV = '--env-file=scripts/test-env.txt';
const FLAGS = { 'test-abuse.ts': ['--max-old-space-size=256', ...TSX], 'test-page.mjs': TSX, 'test-language.ts': [ENV, ...TSX], 'test-reflection.ts': [ENV, ...TSX] };

/** A test file's checks ([name, fn] pairs, or an object of them): all of them, or the neighbouring slice named by VERIFY_PART. */
export function* part(checks) {
  const all = Array.isArray(checks) ? checks : Object.entries(checks);
  const [i, n] = (process.env.VERIFY_PART ?? '1/1').split('/').map(Number);
  const tell = process.env.VERIFY_PART ? s => process.stdout.write(`\n@verify ${s}\n`) : () => {};
  tell(`plan ${JSON.stringify(all.map(c => c[0]))}`);
  for (let k = Math.floor(all.length * (i - 1) / n); k < Math.floor(all.length * i / n); k++) {
    tell(`start ${k}`);
    yield all[k];
    tell(`done ${k}`);   // not reached if the check throws, exits or breaks the loop
  }
}

const running = new Set();
// The child and anything it started.
function kill(child) {
  if (process.platform === 'win32') spawnSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { stdio: 'ignore' });
  else try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ }
}

function run(job, limit) {
  return new Promise(resolve => {
    const started = Date.now(), env = { ...process.env, VERIFY_PART: job.part };
    if (!job.part) delete env.VERIFY_PART;
    const child = spawn(process.execPath, job.args, { env, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
    running.add(child);
    let out = '', err = '', hung = false, timer;
    const arm = () => { clearTimeout(timer); timer = setTimeout(() => { hung = true; kill(child); }, limit * 1000); };
    arm();
    child.stdout.setEncoding('utf8').on('data', d => { out += d; if (d.includes('@verify ')) arm(); });
    child.stderr.setEncoding('utf8').on('data', d => { err += d; });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      running.delete(child);
      resolve({ ...job, out, err, hung, why: hung ? `no progress for ${limit}s, stopped` : code === 0 ? '' : `exit ${code ?? signal}`, seconds: (Date.now() - started) / 1000 });
    });
  });
}

/** Cuts a job's output at the markers: the plan, the checks that finished, the one that did not, and the text of each. */
function read(out) {
  const bits = out.split(/^@verify (.*)$/m), done = [], chunks = [{ k: null, text: bits[0] }];
  let plan = null, open = null;
  for (let i = 1; i < bits.length; i += 2) {
    const [, verb, rest] = bits[i].match(/^(\w+) (.*)/);
    if (verb === 'plan') plan = JSON.parse(rest);
    else if (verb === 'start') open = Number(rest);
    else { done.push(Number(rest)); open = null; }
    chunks.push({ k: open, text: bits[i + 1] });
  }
  return { plan, done, open, chunks };
}

const tail = (text, n) => text.split('\n').filter(l => l.trim()).slice(-n).join('\n');

function explain(r) {
  const { plan, open, chunks } = read(r.out);
  const failed = chunks.filter(c => /^\s*FAIL /m.test(c.text) || (c.k !== null && c.k === open));
  const text = failed.length
    ? failed.map(c => (c.k === null ? '' : `in check "${plan[c.k]}"${c.k === open ? ' (did not finish)' : ''}:\n`) + tail(c.text, 30)).join('\n')
    : tail(r.out, 40);
  console.log(`\nFAILED ${r.name}: ${r.why}\n${text}\n${tail(r.err, 20)}`);
}

async function main() {
  const t0 = Date.now();
  process.chdir(path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));
  const limit = Number(process.env.VERIFY_LIMIT_S) || 120;
  // Checks mostly wait on timers and sockets, so a small machine takes more than one job per core.
  const free = process.platform === 'darwin' ? os.totalmem() / 2 : os.freemem();   // macOS counts only untouched pages as free
  const slots = Number(process.env.VERIFY_JOBS) || Math.max(2, Math.min(os.availableParallelism() * 2, Math.floor(free / 300e6)));

  const files = fs.readdirSync('scripts').filter(f => /^test-.*\.(mjs|ts)$/.test(f)).sort();
  const gone = Object.keys(PARTS).filter(f => !files.includes(f));
  const jobs = files.flatMap(f => {
    const args = [...(FLAGS[f] ?? (f.endsWith('.ts') ? TSX : [])), `scripts/${f}`], n = PARTS[f] && (process.env.VERIFY_WHOLE ? 1 : PARTS[f]);
    return n ? Array.from({ length: n }, (_, i) => ({ name: `${f} part ${i + 1}/${n}`, file: f, part: `${i + 1}/${n}`, args })) : [{ name: f, test: true, args }];
  }).sort((a, b) => !!b.part - !!a.part);   // the long ones first
  jobs.push({ name: 'typecheck', args: ['node_modules/typescript/bin/tsc', '--noEmit'] },
    ...['app', 'learn', 'auth'].map(f => ({ name: `node --check public/${f}.js`, args: ['--check', `public/${f}.js`] })));

  const results = [], queue = [...jobs];
  await Promise.all(Array.from({ length: slots }, async () => {
    while (queue.length) {
      const r = await run(queue.shift(), limit);
      // An unsplit test file that stops early with exit 0 never gets to its closing line.
      if (!r.why && r.test && !r.part && !/(: ok| passed)$/.test(tail(r.out, 1).trim())) r.why = 'exit 0 without its closing "ok" line';
      results.push(r);
      if (r.why) explain(r);
    }
  }));

  let bad = results.filter(r => r.why).length, checks = 0;
  const fail = message => { bad++; console.log(`\nFAILED ${message}`); };
  for (const f of gone) fail(`scripts/${f} is listed in PARTS but is not there`);
  for (const f of Object.keys(PARTS).filter(f => files.includes(f))) {
    const parts = results.filter(r => r.file === f).sort((a, b) => a.name.localeCompare(b.name)), seen = parts.map(r => read(r.out));
    const plan = seen.find(p => p.plan)?.plan;
    if (!plan?.length) { fail(`${f}: it listed no checks; its loop must go through part() in scripts/verify.mjs`); continue; }
    if (seen.some(p => p.plan && JSON.stringify(p.plan) !== JSON.stringify(plan))) fail(`${f}: the parts did not see the same checks`);
    const ran = new Array(plan.length).fill(0);
    for (const p of seen) for (const k of p.done) ran[k]++;
    const not = plan.filter((_, k) => !ran[k]), twice = plan.filter((_, k) => ran[k] > 1);
    if (not.length) fail(`${f}: ${not.length} of ${plan.length} checks did not finish:\n  ${not.slice(0, 10).join('\n  ')}${not.length > 10 ? '\n  ...' : ''}`);
    if (twice.length) fail(`${f}: checks ran more than once:\n  ${twice.join('\n  ')}`);
    checks += plan.length - not.length;
    if (!bad) console.log(`${f}: ${plan.length} checks, parts ${parts.map(r => `${Math.round(r.seconds)}s`).join(' ')}`);
  }
  const took = `${Math.round((Date.now() - t0) / 1000)}s, ${slots} at a time`;
  if (bad) { console.log(`\nverify FAILED: ${bad} problem(s), ${took}`); process.exitCode = 1; }
  else console.log(`verify ok: ${jobs.length} jobs (${files.length} test files), ${checks} checks in the split files each ran once, ${took}`);
}

// By file name: comparing full paths can miss through a symlink, and then nothing would run and it would pass.
if (path.basename(process.argv[1] ?? '') === 'verify.mjs') {
  process.on('exit', () => running.forEach(kill));
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) process.on(signal, () => process.exit(130));
  await main();
}
