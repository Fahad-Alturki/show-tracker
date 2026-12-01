// Local stand-in for the Supabase endpoints Show Tracker uses (Auth + the profiles table), plus the repo's static files.
// Test only, never deploy. Run from anywhere: node _dev/mock-supabase.mjs [port=8787]
import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {resolve, sep, extname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID, randomBytes} from 'node:crypto';

// Test-only accounts that exist nowhere but this mock. Passwords are new on every start and printed below.
const USERS = [
  {id: '9b903d62-186d-4770-aa6e-339ae15b519b', email: 'a@test.local', password: randomBytes(15).toString('base64url')},
  {id: 'be02cd7a-53a5-436e-bf5f-13e38ab6522a', email: 'b@test.local', password: randomBytes(15).toString('base64url')},
];
const START_PW = USERS.map(u => u.password);
const KEY = 'sb_publishable_mock';
const CONFIG_JS = `self.CONFIG = {supabaseUrl: location.origin, supabaseKey: '${KEY}'};\n`;

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url))), PORT = +(process.argv[2] || 8787);

const rows = new Map();     // user_id -> {user_id, data, rev, updated_at}
const access = new Map();   // access token -> {uid, sid, exp}
const refresh = new Map();  // live refresh token -> {uid, sid}
const used = new Map();     // rotated refresh token -> {sid, at}, so a reuse says "already used"
let fail = 0, garble = false, ttl = 3600, reuse = 10, delay = 0, delayMethod = '', stats = {signIns: 0, refreshes: 0};

const sec = () => Math.floor(Date.now() / 1000);
const tok = p => p + randomBytes(16).toString('hex');
const pub = u => ({id: u.id, aud: 'authenticated', role: 'authenticated', email: u.email});
function send(res, status, body) {
  res.writeHead(status, {'content-type': 'application/json', 'cache-control': 'no-store'});
  res.end(body === undefined ? '' : JSON.stringify(body));
}
async function json(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  try { return JSON.parse(Buffer.concat(chunks).toString() || 'null'); } catch { return null; }
}
function issue(u, sid = randomUUID(), r = tok('mock-rt-')) {
  const a = tok('mock-at-'), exp = sec() + ttl;
  access.set(a, {uid: u.id, sid, exp});
  refresh.set(r, {uid: u.id, sid});
  return {access_token: a, token_type: 'bearer', expires_in: ttl, expires_at: exp, refresh_token: r, user: pub(u)};
}
// The caller behind a live Bearer access token, or null.
function who(req) {
  const t = /^Bearer (.+)$/.exec(req.headers.authorization || '')?.[1], a = t && access.get(t);
  return a && a.exp > sec() ? a : null;
}
const authErr = (res, status, error_code, msg) => send(res, status, {code: status, error_code, msg});

function auth(req, res, u, b) {
  const p = u.pathname, grant = u.searchParams.get('grant_type');
  if (req.method === 'POST' && p === '/auth/v1/token' && grant === 'password') {
    const usr = USERS.find(x => x.email === String(b?.email ?? '').trim().toLowerCase() && x.password === b?.password);
    if (!usr) return authErr(res, 400, 'invalid_credentials', 'Invalid login credentials');
    stats.signIns++;
    return send(res, 200, issue(usr));
  }
  if (req.method === 'POST' && p === '/auth/v1/token' && grant === 'refresh_token') {
    stats.refreshes++;
    const rt = b?.refresh_token, s = refresh.get(rt);
    if (s) {
      refresh.delete(rt); used.set(rt, {sid: s.sid, at: Date.now()});
      return send(res, 200, issue(USERS.find(x => x.id === s.uid), s.sid));
    }
    const old = used.get(rt);
    if (!old) return authErr(res, 400, 'refresh_token_not_found', 'Invalid Refresh Token: Refresh Token Not Found');
    // Like Supabase Auth: a rotated token reused within the reuse interval gets the session's live token back;
    // later, the whole session is revoked.
    const live = [...refresh].find(([, v]) => v.sid === old.sid);
    if (live && Date.now() - old.at < reuse * 1000) return send(res, 200, issue(USERS.find(x => x.id === live[1].uid), old.sid, live[0]));
    for (const [k, v] of refresh) if (v.sid === old.sid) refresh.delete(k);
    return authErr(res, 400, 'refresh_token_already_used', 'Invalid Refresh Token: Already Used');
  }
  // Supabase Auth: no Bearer = 401, a bad or expired one = 403 bad_jwt.
  const me = who(req);
  if (!me) return req.headers.authorization ? authErr(res, 403, 'bad_jwt', 'invalid JWT: token is expired') : authErr(res, 401, 'no_authorization', 'This endpoint requires a Bearer token');
  if (req.method === 'POST' && p === '/auth/v1/logout') {
    for (const [k, v] of refresh) if (v.sid === me.sid) refresh.delete(k); // scope=local: this session only
    return send(res, 204);
  }
  if (req.method === 'PUT' && p === '/auth/v1/user') {
    const usr = USERS.find(x => x.id === me.uid), pw = b?.password;
    if (typeof pw !== 'string' || pw.length < 12) return send(res, 422, {code: 422, error_code: 'weak_password', msg: 'Password should be at least 12 characters.', weak_password: {reasons: ['length']}});
    if (pw === usr.password) return authErr(res, 422, 'same_password', 'New password should be different from the old password.');
    usr.password = pw;
    return send(res, 200, pub(usr));
  }
  authErr(res, 404, 'not_found', 'Not found');
}

// The table's constraints. ponytail: size uses JSON.stringify, a bit smaller than Postgres's jsonb::text.
function check(b, insert) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return {code: 'PGRST102', message: 'Empty or invalid json'};
  if ((insert || 'data' in b) && b.data == null) return {code: '23502', message: 'null value in column "data" violates not-null constraint'};
  if ('data' in b && Buffer.byteLength(JSON.stringify(b.data)) > 1e6) return {code: '23514', message: 'new row violates check constraint "profiles_data_check"'};
  if ('rev' in b && !(Number.isInteger(b.rev) && b.rev > 0)) return {code: '23514', message: 'new row violates check constraint "profiles_rev_check"'};
}

function rest(req, res, u, b) {
  if (u.pathname !== '/rest/v1/profiles') return send(res, 404, {code: 'PGRST205', message: 'Could not find the table in the schema cache'});
  const me = who(req);
  if (!me) return send(res, 401, req.headers.authorization ? {code: 'PGRST303', message: 'JWT expired'} : {code: '42501', message: 'permission denied for table profiles'});
  // Row-level security: the caller only ever sees their own row.
  const q = u.searchParams, row = rows.get(me.uid), rep = /return=representation/.test(req.headers.prefer || '');
  const hit = row && ['user_id', 'rev'].every(k => !q.has(k) || q.get(k) === 'eq.' + row[k]);
  if (req.method === 'GET') {
    const cols = (q.get('select') || '*') === '*' ? Object.keys(row || {}) : q.get('select').split(',');
    return send(res, 200, hit ? [Object.fromEntries(cols.map(c => [c, row[c]]))] : []);
  }
  if (req.method === 'POST') {
    const bad = check(b, true);
    if (bad) return send(res, 400, bad);
    if (row) return send(res, 409, {code: '23505', message: 'duplicate key value violates unique constraint "profiles_pkey"'});
    const r = {user_id: me.uid, data: b.data, rev: b.rev ?? 1, updated_at: new Date().toISOString()};
    rows.set(me.uid, r);
    return send(res, 201, rep ? [r] : undefined);
  }
  if (req.method === 'PATCH') {
    const bad = check(b);
    if (bad) return send(res, 400, bad);
    if (hit) Object.assign(row, 'data' in b && {data: b.data}, 'rev' in b && {rev: b.rev}, {updated_at: new Date().toISOString()});
    return rep ? send(res, 200, hit ? [row] : []) : send(res, 204);
  }
  send(res, 405, {code: 'PGRST117', message: 'Unsupported HTTP method'});
}

async function control(req, res, p) {
  if (req.method === 'GET' && p === '/__mock/rows') return send(res, 200, [...rows.values()]);
  if (req.method === 'GET' && p === '/__mock/stats') return send(res, 200, stats);
  if (req.method !== 'POST') return send(res, 405, {});
  const b = await json(req) || {};
  if (p === '/__mock/fail') fail = b.on ? +b.status || 503 : 0;       // {on, status=503}
  else if (p === '/__mock/garble') garble = true;                      // the NEXT /auth/ or /rest/ answer is a 200 with a cut-off body
  else if (p === '/__mock/revoke') refresh.clear();
  else if (p === '/__mock/expire') for (const a of access.values()) a.exp = 0;
  else if (p === '/__mock/ttl') ttl = +(b.seconds ?? 3600);
  else if (p === '/__mock/reuse') reuse = +(b.seconds ?? 10);          // refresh-token reuse interval
  else if (p === '/__mock/delay') { delay = +(b.ms ?? 0); delayMethod = b.method || ''; } // hold the NEXT /rest/ request (of that method) this long, once
  else if (p === '/__mock/reset') {
    rows.clear(); access.clear(); refresh.clear(); used.clear();
    fail = 0; garble = false; ttl = 3600; reuse = 10; delay = 0; stats = {signIns: 0, refreshes: 0};
    USERS.forEach((u, i) => u.password = START_PW[i]);
  } else return send(res, 404, {});
  send(res, 200, {ok: true, fail, ttl, reuse});
}

const TYPES = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2', '.png': 'image/png',
  '.svg': 'image/svg+xml', '.css': 'text/css; charset=utf-8', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8'};
async function file(res, p) {
  if (p === '/config.js') { res.writeHead(200, {'content-type': TYPES['.js'], 'cache-control': 'no-cache'}); return res.end(CONFIG_JS); }
  let rel;
  try { rel = decodeURIComponent(p); } catch { return send(res, 400, {}); }
  if (rel.endsWith('/')) rel += 'index.html';
  const f = resolve(ROOT, '.' + rel);
  // No way out of the repo, and no dotfiles (.git, .superpowers).
  if (!f.startsWith(ROOT + sep) || rel.split(/[\\/]/).some(s => s.startsWith('.'))) return send(res, 404, {});
  try {
    const buf = await readFile(f);
    res.writeHead(200, {'content-type': TYPES[extname(f).toLowerCase()] || 'application/octet-stream', 'content-length': buf.length, 'cache-control': 'no-cache'});
    res.end(buf);
  } catch { send(res, 404, {}); }
}

async function handle(req, res) {
  if (process.env.MOCK_LOG) console.log(req.method, req.url, req.headers['service-worker'] || '');
  try {
    const u = new URL(req.url, 'http://mock'), p = u.pathname;
    if (p.startsWith('/__mock/')) return await control(req, res, p);
    if (p.startsWith('/auth/v1/') || p.startsWith('/rest/v1/')) {
      if (fail) return send(res, fail, {message: 'mock failure'});
      if (req.headers.apikey !== KEY) return send(res, 401, {message: 'No API key found in request'});
      const b = await json(req);
      if (garble) { garble = false; res.writeHead(200, {'content-type': 'application/json'}); return res.end('[{"data":'); }
      if (delay && p.startsWith('/rest/') && (!delayMethod || req.method === delayMethod)) { const ms = delay; delay = 0; await new Promise(r => setTimeout(r, ms)); }
      return p.startsWith('/auth/') ? auth(req, res, u, b) : rest(req, res, u, b);
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, {});
    await file(res, p);
  } catch (e) { send(res, 500, {message: String(e)}); }
}

// Loopback only, never the LAN: one listener per address localhost can resolve to.
let up = 0;
for (const host of ['127.0.0.1', '::1']) http.createServer(handle).listen(PORT, host, () => {
  if (++up < 2) return;
  console.log(`mock supabase listening on http://127.0.0.1:${PORT} and http://localhost:${PORT} (repo ${ROOT})`);
  for (const u of USERS) console.log(`  user ${u.email}  ${u.password}`);
});
