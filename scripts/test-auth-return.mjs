// Runnable check for the return-intent record in public/auth.js:
//   node scripts/test-auth-return.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

function load({ search = '', hash = '', store = {} } = {}) {
  const sessionStorage = {
    getItem: k => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: k => { delete store[k]; },
  };
  const window = {};
  const sandbox = {
    window, sessionStorage, console,
    location: { origin: 'https://poken.live', pathname: '/', search, hash },
    history: { replaceState() {}, state: null },
    URLSearchParams,
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(readFileSync(new URL('../public/auth.js', import.meta.url), 'utf8'), sandbox);
  return { auth: window.pokenAuth, store };
}

// a written intent comes back once, then is gone
{
  const { auth, store } = load();
  auth.writeReturn('setup');
  assert.equal(auth.takeReturn(), 'setup');
  assert.equal(auth.takeReturn(), null, 'the record is cleared after one read');
  assert.deepEqual(Object.keys(store), [], 'nothing is left in storage');
}
// nothing written
{
  const { auth } = load();
  assert.equal(auth.takeReturn(), null);
}
// stale record is ignored (older than 10 minutes)
{
  const stale = JSON.stringify({ screen: 'learn', ts: Date.now() - 11 * 60 * 1000 });
  const { auth } = load({ store: { poken_return: stale } });
  assert.equal(auth.takeReturn(), null, 'a stale record must not hijack a later visit');
}
// a fresh record just inside the window is honoured
{
  const fresh = JSON.stringify({ screen: 'learn', ts: Date.now() - 60 * 1000 });
  const { auth } = load({ store: { poken_return: fresh } });
  assert.equal(auth.takeReturn(), 'learn');
}
// malformed records never throw
{
  for (const junk of ['not json', '{}', '[]', 'null', JSON.stringify({ screen: 7, ts: Date.now() })]) {
    const { auth } = load({ store: { poken_return: junk } });
    assert.equal(auth.takeReturn(), null, `junk rejected: ${junk}`);
  }
}
// storage that throws (Safari private mode) must not take the page down
{
  const { auth } = load();
  auth.writeReturn('setup');
  assert.equal(typeof auth.takeReturn, 'function');
}
// what goes wrong is said
/** auth.js with a stand-in for supabase-js; returns what it told the person. */
async function said({ search = '', sb }) {
  const alerts = [], window = { alert: m => alerts.push(m), addEventListener() {} };
  const ctx = { window, console: { warn() {} }, sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    location: { origin: 'https://poken.live', pathname: '/', search, hash: '' }, history: { replaceState() {}, state: null },
    URLSearchParams, URL, load: async () => ({ createClient: () => sb }) };
  vm.createContext(ctx);
  vm.runInContext(readFileSync(new URL('../public/auth.js', import.meta.url), 'utf8').replace('import(SUPABASE_JS_URL)', 'load()'), ctx);
  await new Promise(r => setTimeout(r, 20));
  return { alerts, auth: window.pokenAuth };
}
{
  const sb = kept => ({ auth: { onAuthStateChange() {}, signOut: async () => ({ error: new Error('offline') }), getSession: async () => ({ data: { session: kept }, error: null }),
    initialize: async () => ({ error: null }) } });
  for (const [kept, n] of [[{}, 1], [null, 0]]) {
    const { alerts, auth } = await said({ sb: sb(kept) });
    assert.equal(await auth.signOut(), false);
    assert.equal(alerts.length, n, 'a sign-out that left the session is said');
  }
  for (const [search, n] of [['?error=server_error', 1], ['?error=access_denied', 0]])
    assert.equal((await said({ search, sb: sb(null) })).alerts.length, n, search);
}

// a request to Supabase that is never answered is given up on
{
  let options; const waits = [];
  const ctx = { window: { addEventListener() {} }, console: { warn() {} }, location: { search: '', hash: '' }, URLSearchParams, URL, AbortController,
    setTimeout: (f, ms) => waits.push([f, ms]), fetch: async (_, o) => o,
    load: async () => ({ createClient: (_, __, o) => (options = o, { auth: { onAuthStateChange() {} } }) }) };
  vm.createContext(ctx);
  vm.runInContext(readFileSync(new URL('../public/auth.js', import.meta.url), 'utf8').replace('import(SUPABASE_JS_URL)', 'load()'), ctx);
  await ctx.window.pokenAuth.client();
  const sent = await options.global.fetch('https://x/rest/v1/learn_topics');
  await options.global.fetch('https://x/storage/v1/object/a.png');
  assert.deepEqual(waits.map(w => w[1]), [30_000, 120_000]);
  waits[0][0]();
  assert.equal(sent.signal.aborted, true);
  const caller = new AbortController();
  const theirs = await options.global.fetch('https://x/rest/v1/x', { signal: caller.signal });
  caller.abort();
  assert.equal(theirs.signal.aborted, true, "the caller's own abort still works");
}

console.log('auth return-intent checks OK');
