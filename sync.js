// Accounts + sync through Supabase's REST API, plain fetch. Page only: the service worker never loads this.
self.Cloud = (() => {
  const C = self.CONFIG || {};
  const BASE = String(C.supabaseUrl || '').replace(/\/$/, ''), KEY = C.supabaseKey || '';
  const ready = !!(BASE && KEY);
  const AUTH = 'show-tracker-auth';
  const NOT_SET = "Sync isn't set up.", NO_PW = "Couldn't change the password. Try again.";

  // No session, or the server ended it: the user has to sign in again.
  class SignedOut extends Error { constructor() { super('Sign in again.'); this.name = 'SignedOut'; } }

  // The session lives in localStorage so every tab shares it; it's read fresh on every call.
  function get() {
    try { const s = JSON.parse(localStorage.getItem(AUTH)); return s?.access_token && s.refresh_token && s.user?.id ? s : null; }
    catch { return null; }
  }
  function set(j) {
    try {
      if (!j) return localStorage.removeItem(AUTH);
      localStorage.setItem(AUTH, JSON.stringify({access_token: j.access_token, refresh_token: j.refresh_token,
        expires_at: j.expires_at, user: {id: j.user.id, email: j.user.email}}));
    } catch {}
  }
  const now = () => Date.now() / 1000;
  const fail = r => new Error(`Sync failed (${r.status})`);
  // A 2xx body that can't be read (cut off, timed out) reads as no connection, never as a raw parser error.
  const json = (r, msg = "Can't reach sync.") => r.json().catch(() => { throw new Error(msg); });

  // Every call sends the publishable key as `apikey` (never as Authorization); signed-in calls add the access token.
  const call = (path, {method = 'POST', body, token, prefer} = {}) => fetch(BASE + path, {
    method, cache: 'no-store', signal: AbortSignal.timeout(20000), body: body && JSON.stringify(body),
    headers: {apikey: KEY, 'Content-Type': 'application/json', ...(token && {Authorization: 'Bearer ' + token}), ...(prefer && {Prefer: prefer})}});

  // One refresh at a time, shared by every caller. Refresh tokens rotate, so the new one is stored.
  let refreshing = null;
  function refresh(s) {
    return refreshing ||= (async () => {
      let r;
      try { r = await call('/auth/v1/token?grant_type=refresh_token', {body: {refresh_token: s.refresh_token}}); }
      catch { throw new Error("Can't reach sync."); } // offline: keep the session and try later
      // The stored session may have changed meanwhile: another tab refreshed it (use theirs), or the user signed out or in.
      const mine = () => get()?.refresh_token === s.refresh_token;
      const theirs = () => { const c = get(); if (c?.user.id === s.user.id) return c.access_token; throw new SignedOut(); };
      if (r.status === 400 || r.status === 401 || r.status === 403) { if (!mine()) return theirs(); set(null); throw new SignedOut(); }
      if (!r.ok) throw fail(r);
      const j = await json(r);
      if (!mine()) return theirs();
      set(j);
      return j.access_token;
    })().finally(() => { refreshing = null; });
  }

  // A usable access token: refreshed a minute before it expires, or when the server just refused `bad`.
  async function token(bad) {
    if (!ready) throw new Error(NOT_SET);
    const s = get();
    if (!s) throw new SignedOut();
    return s.access_token !== bad && s.expires_at - 60 > now() ? s.access_token : refresh(s);
  }

  // A signed-in request. A refused token (PostgREST says 401, Supabase Auth 403) gets one refresh and one retry.
  // Both go out only as the user signed in when the call began: another tab may switch accounts meanwhile.
  async function authed(path, opts, bad, uid = get()?.user.id) {
    const t = await token(bad);
    if (get()?.user.id !== uid) throw new SignedOut();
    let r;
    try { r = await call(path, {...opts, token: t}); } catch { throw new Error("Can't reach sync."); }
    return (r.status === 401 || r.status === 403) && !bad ? authed(path, opts, t, uid) : r;
  }

  const user = () => ready && get()?.user || null;

  async function signIn(email, password) {
    if (!ready) throw new Error(NOT_SET);
    let r;
    try { r = await call('/auth/v1/token?grant_type=password', {body: {email, password}}); }
    catch { throw new Error("Can't reach the sign-in server."); }
    if (r.status === 400) throw new Error('Wrong email or password.');
    if (r.status === 429) throw new Error('Too many tries. Wait a few minutes and try again.');
    if (!r.ok) throw new Error("Can't reach the sign-in server.");
    set(await json(r, "Can't reach the sign-in server."));
    return user();
  }

  // Forget the session here first, then tell the server (best effort). An expired access token is refreshed first,
  // or the server would refuse the logout and keep the session; that refreshed session is never stored.
  async function signOut() {
    const s = get();
    set(null);
    if (!s || !ready) return;
    try {
      let t = s.access_token;
      if (s.expires_at - 60 <= now()) {
        const r = await call('/auth/v1/token?grant_type=refresh_token', {body: {refresh_token: s.refresh_token}});
        if (r.ok) t = (await r.json()).access_token;
      }
      await call('/auth/v1/logout?scope=local', {token: t});
    } catch {}
  }

  async function changePassword(password) {
    let r;
    try { r = await authed('/auth/v1/user', {method: 'PUT', body: {password}}); }
    catch (e) { throw e instanceof SignedOut || !ready ? e : new Error(NO_PW); }
    if (r.ok) return;
    const code = (await r.json().catch(() => ({}))).error_code;
    throw new Error(code === 'weak_password' ? 'Use at least 12 characters.' : code === 'same_password' ? "That's already your password." : NO_PW);
  }

  // The caller's row (row-level security returns only theirs), or null before the first push.
  async function pull() {
    const r = await authed('/rest/v1/profiles?select=data,rev', {method: 'GET'});
    if (!r.ok) throw fail(r);
    const [row] = await json(r);
    return row ? {data: row.data, rev: row.rev} : null;
  }

  // rev 0 = first write (insert); otherwise overwrite only the row we last saw. false = another device wrote first.
  async function push(data, rev) {
    const r = rev
      ? await authed(`/rest/v1/profiles?user_id=eq.${get()?.user.id}&rev=eq.${rev}`, {method: 'PATCH', body: {data, rev: rev + 1}, prefer: 'return=representation'})
      : await authed('/rest/v1/profiles', {body: {data, rev: 1}, prefer: 'return=minimal'});
    if (!rev && r.status === 409) return false;
    if (!r.ok) throw fail(r);
    return rev ? (await json(r)).length > 0 : true;
  }

  return {ready, SignedOut, user, signIn, signOut, changePassword, pull, push};
})();
