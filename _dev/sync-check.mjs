// Checks the repo's sync.js against mock-supabase.mjs (started here on :8799). Run from anywhere: node _dev/sync-check.mjs
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {once} from 'node:events';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';

const PORT = 8799, BASE = `http://127.0.0.1:${PORT}`, AUTH = 'show-tracker-auth';
const mock = spawn(process.execPath, [fileURLToPath(new URL('mock-supabase.mjs', import.meta.url)), String(PORT)], {stdio: ['ignore', 'pipe', 'inherit']});
let out = '';
await new Promise((ok, no) => { mock.stdout.on('data', d => { out += d; if (/listening[\s\S]*b@test/.test(out)) ok(); }); mock.on('exit', no); });
const [A, B] = [...out.matchAll(/user (\S+)\s+(\S+)/g)].map(m => ({email: m[1], password: m[2]}));

// Browser shims: self, a Map-backed localStorage, CONFIG (read when sync.js loads).
globalThis.self = globalThis;
const store = new Map();
Object.defineProperty(globalThis, 'localStorage', {configurable: true, value: {
  getItem: k => store.has(k) ? store.get(k) : null, setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k)}});
const src = readFileSync(new URL('../sync.js', import.meta.url), 'utf8');
const load = cfg => { globalThis.CONFIG = cfg; vm.runInThisContext(src); return globalThis.Cloud; };

const ctl = (p, body = {}) => fetch(`${BASE}/__mock/${p}`, {method: 'POST', body: JSON.stringify(body)}).then(r => r.json());
const refreshes = async () => (await (await fetch(`${BASE}/__mock/stats`)).json()).refreshes;
const owners = async () => (await (await fetch(`${BASE}/__mock/rows`)).json()).map(r => r.user_id);
const sleep = ms => new Promise(r => setTimeout(r, ms));

try {
  // Not set up
  const off = load({supabaseUrl: '', supabaseKey: ''});
  assert.equal(off.ready, false);
  assert.equal(off.user(), null);
  await assert.rejects(off.pull(), {message: "Sync isn't set up."});
  await assert.rejects(off.signIn(A.email, A.password), {message: "Sync isn't set up."});

  const cfg = {supabaseUrl: BASE + '/', supabaseKey: 'sb_publishable_mock'}; // trailing slash is stripped
  const Cloud = load(cfg);
  const expired = j => { const o = JSON.parse(j); o.expires_at = 0; return JSON.stringify(o); };
  const out_ = e => e instanceof Cloud.SignedOut;
  assert.equal(Cloud.ready, true);
  assert.equal(Cloud.user(), null);
  await assert.rejects(Cloud.pull(), out_);

  // Sign in
  await assert.rejects(Cloud.signIn(A.email, 'not the password'), {message: 'Wrong email or password.'});
  const ua = await Cloud.signIn(A.email, A.password);
  assert.equal(ua.email, A.email);
  assert.deepEqual(Cloud.user(), ua);
  const sess = JSON.parse(store.get(AUTH));
  assert.deepEqual(Object.keys(sess).sort(), ['access_token', 'expires_at', 'refresh_token', 'user']);
  assert.deepEqual(Object.keys(sess.user).sort(), ['email', 'id']);

  // Rev semantics
  const d = {v: 2, shows: {1: 5}, watched: {}}, d2 = {v: 2, shows: {1: 5, 2: 6}, watched: {}}, d3 = {v: 2, shows: {3: 7}, watched: {}};
  assert.equal(await Cloud.pull(), null);
  assert.equal(await Cloud.push(d, 0), true);
  assert.equal(await Cloud.push(d, 0), false);           // row exists (409)
  assert.deepEqual(await Cloud.pull(), {data: d, rev: 1});
  assert.equal(await Cloud.push(d2, 1), true);
  assert.equal(await Cloud.push(d3, 1), false);          // stale rev
  assert.deepEqual(await Cloud.pull(), {data: d2, rev: 2});

  // Server refuses a token the client thought was fine: one refresh, one retry
  let n = await refreshes();
  await ctl('expire');
  assert.deepEqual(await Cloud.pull(), {data: d2, rev: 2});
  assert.equal(await refreshes(), n + 1);
  assert.notEqual(JSON.parse(store.get(AUTH)).refresh_token, sess.refresh_token); // rotated

  // Concurrent calls share one refresh: after a server-side expiry...
  await ctl('expire'); n = await refreshes();
  for (const x of await Promise.all([Cloud.pull(), Cloud.pull(), Cloud.pull()])) assert.equal(x.rev, 2);
  assert.equal(await refreshes(), n + 1);
  // ...and when the client sees the token near its expiry (30 s token < 60 s margin)
  await ctl('ttl', {seconds: 30}); await ctl('expire'); await Cloud.pull();
  n = await refreshes();
  await Promise.all([Cloud.pull(), Cloud.pull(), Cloud.push(d2, 5)]);
  assert.equal(await refreshes(), n + 1);

  // Another tab signs out while this one refreshes: the session doesn't come back
  const p = Cloud.pull();
  store.delete(AUTH);
  await assert.rejects(p, out_);
  assert.equal(Cloud.user(), null);
  await ctl('ttl', {seconds: 3600});

  // Two tabs (two copies of sync.js over one localStorage) refresh the same session together: both keep working
  const tab2 = load(cfg);
  await Cloud.signIn(A.email, A.password);
  await ctl('expire'); n = await refreshes();
  const [x1, x2] = await Promise.all([Cloud.pull(), tab2.pull()]);
  assert.deepEqual([x1.rev, x2.rev], [2, 2]);
  assert.equal(await refreshes(), n + 2); // the second one reused the rotated token within the reuse interval
  assert.equal(Cloud.user().email, A.email);
  assert.equal(tab2.user().email, A.email);

  // The other tab already rotated, and this tab's refresh is refused (outside the reuse interval): use theirs, don't clear
  await ctl('reuse', {seconds: 0});
  const s0 = store.get(AUTH);
  store.set(AUTH, expired(s0)); await tab2.pull(); // tab 2 rotates the token
  const s1 = store.get(AUTH);
  assert.notEqual(JSON.parse(s1).refresh_token, JSON.parse(s0).refresh_token);
  store.set(AUTH, expired(s0));                    // this tab read the old session...
  const p1 = Cloud.pull();                         // ...and refreshes it: 400 already used
  store.set(AUTH, s1);                             // tab 2's session lands meanwhile
  assert.equal((await p1).rev, 2);
  assert.equal(store.get(AUTH), s1);
  await ctl('reuse', {seconds: 10});

  // A different user signs in on another tab mid-refresh: this call is signed out, their session is left alone
  await tab2.signIn(B.email, B.password);
  const sB = store.get(AUTH);
  await Cloud.signIn(A.email, A.password);
  store.set(AUTH, expired(store.get(AUTH)));
  const p2 = Cloud.pull();
  store.set(AUTH, sB);
  await assert.rejects(p2, out_);
  assert.equal(store.get(AUTH), sB);
  assert.equal(Cloud.user().email, B.email);

  // Another tab switches accounts while a call is out: it never goes out, nor is retried, as the other user
  await Cloud.signIn(A.email, A.password); const sA = store.get(AUTH);
  await ctl('expire');                                     // A's token is refused from now on; B's, issued next, is fresh
  await tab2.signIn(B.email, B.password); const sB2 = store.get(AUTH);
  store.set(AUTH, sA);
  const p3 = Cloud.push(d3, 0); store.set(AUTH, sB2);      // A's first push (an insert); the switch lands before it goes out
  await assert.rejects(p3, out_);
  store.set(AUTH, sA); await ctl('delay', {ms: 300});
  const p4 = Cloud.push(d3, 0);                            // goes out as A and is refused...
  await sleep(100); store.set(AUTH, sB2);                  // ...while the switch lands: the retry must not use B's token
  await assert.rejects(p4, out_);
  assert.deepEqual(await owners(), [ua.id]);               // B still has no row
  assert.equal(store.get(AUTH), sB2);

  // Revoked refresh token: concurrent calls share one refused refresh, all signed out, session cleared
  await Cloud.signIn(A.email, A.password);
  await ctl('revoke'); await ctl('expire'); n = await refreshes();
  const rs = await Promise.allSettled([Cloud.pull(), Cloud.pull(), Cloud.pull()]);
  assert.ok(rs.every(r => r.status === 'rejected' && out_(r.reason)));
  assert.equal(await refreshes(), n + 1);
  assert.equal(Cloud.user(), null);
  assert.equal(store.has(AUTH), false);

  // Server down (503): normal error, session kept, also when the refresh itself fails
  await Cloud.signIn(A.email, A.password);
  await ctl('fail', {on: true});
  await assert.rejects(Cloud.pull(), e => !out_(e) && e.message === 'Sync failed (503)');
  const s = JSON.parse(store.get(AUTH)); s.expires_at = 0; store.set(AUTH, JSON.stringify(s)); // client sees it expired
  await assert.rejects(Cloud.pull(), e => !out_(e) && e.message === 'Sync failed (503)');   // the refresh got the 503
  assert.equal(JSON.parse(store.get(AUTH)).refresh_token, s.refresh_token);
  assert.equal(Cloud.user().email, A.email);
  await ctl('fail', {on: true, status: 429});
  await assert.rejects(Cloud.signIn(A.email, A.password), {message: 'Too many tries. Wait a few minutes and try again.'});
  await ctl('fail', {on: false});
  assert.deepEqual(await Cloud.pull(), {data: d2, rev: 2}); // catches up

  // A 2xx answer whose body can't be read (cut off, timed out) reads as no connection, never as a parser error; session kept
  await ctl('garble'); await assert.rejects(Cloud.pull(), {message: "Can't reach sync."});
  await ctl('garble'); await assert.rejects(Cloud.push(d2, 2), {message: "Can't reach sync."});
  await ctl('garble'); await assert.rejects(Cloud.signIn(A.email, A.password), {message: "Can't reach the sign-in server."});
  const s2 = JSON.parse(store.get(AUTH)); s2.expires_at = 0; store.set(AUTH, JSON.stringify(s2));
  await ctl('garble'); await assert.rejects(Cloud.pull(), {message: "Can't reach sync."});  // the refresh's answer
  assert.equal(JSON.parse(store.get(AUTH)).refresh_token, s2.refresh_token);
  assert.deepEqual(await Cloud.pull(), {data: d2, rev: 2});

  // Change password
  await assert.rejects(Cloud.changePassword('short'), {message: 'Use at least 12 characters.'});
  await assert.rejects(Cloud.changePassword(A.password), {message: "That's already your password."});
  const pw2 = A.password + '-2';
  await Cloud.changePassword(pw2);
  await assert.rejects(Cloud.signIn(A.email, A.password), {message: 'Wrong email or password.'});
  assert.equal(Cloud.user().email, A.email); // a failed sign-in leaves the session alone

  // Sign out with an expired access token: this device forgets the session at once, and the server's session is revoked too
  const sOut = JSON.parse(store.get(AUTH));
  await ctl('expire'); sOut.expires_at = 0; store.set(AUTH, JSON.stringify(sOut));
  const po = Cloud.signOut();
  assert.equal(store.has(AUTH), false);
  await po;
  assert.equal(store.has(AUTH), false);                    // the session refreshed for the logout isn't stored
  const old = await fetch(`${BASE}/auth/v1/token?grant_type=refresh_token`, {method: 'POST', headers: {apikey: cfg.supabaseKey}, body: JSON.stringify({refresh_token: sOut.refresh_token})});
  assert.equal(old.status, 400);

  // Another user never sees A's row
  assert.equal(Cloud.user(), null);
  assert.equal(store.has(AUTH), false);
  await assert.rejects(Cloud.pull(), out_);
  await Cloud.signIn(B.email, B.password);
  assert.equal(await Cloud.pull(), null);
  assert.equal(await Cloud.push(d3, 0), true);
  assert.equal(await Cloud.push(d, 2), false);
  const rows = await (await fetch(`${BASE}/__mock/rows`)).json();
  assert.deepEqual(rows.map(r => [r.user_id === ua.id, r.rev]), [[true, 2], [false, 1]]);

  // Network gone
  mock.kill(); await once(mock, 'exit');
  await assert.rejects(Cloud.pull(), {message: "Can't reach sync."});
  await assert.rejects(Cloud.signIn(A.email, pw2), {message: "Can't reach the sign-in server."});
  assert.equal(Cloud.user().email, B.email);
  console.log('ok');
} finally {
  mock.kill();
}
