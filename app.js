(async () => {
const $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const {code, aired, pack} = ST;
const DAY = 864e5;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const rtf = new Intl.RelativeTimeFormat(undefined, {numeric: 'auto'});
const byName = (a, b) => a.name.localeCompare(b.name);
const CHECK = '<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8.5l3 3 7-7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

let S = ST.clean(null), view = 'home', detail = null, filter = 'all', confirmRm = null, busy = null, q = '', results = null;
let installEvt = null, bgSync = false, confirmOut = false, authBusy = null, authErr = null;
const hasShows = () => Object.keys(S.shows).length > 0;
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

// ---------- time ----------
function dayDiff(t) { const a = new Date(t), b = new Date(); a.setHours(0,0,0,0); b.setHours(0,0,0,0); return Math.round((a - b) / DAY); }
function rel(t) { const d = dayDiff(t); return Math.abs(d) <= 45 ? rtf.format(d, 'day') : rtf.format(Math.round(d / 30.4), 'month'); }
function ago(t) { const m = Math.round((t - Date.now()) / 6e4); return Math.abs(m) < 60 ? rtf.format(m, 'minute') : Math.abs(m) < 1440 ? rtf.format(Math.round(m / 60), 'hour') : rtf.format(Math.round(m / 1440), 'day'); }
const fmtDate = a => new Date(a).toLocaleDateString(undefined, {day: 'numeric', month: 'short', year: 'numeric'});

// ---------- derived lists ----------
function toWatch() {
  return Object.values(S.shows).map(sh => {
    const u = sh.eps.filter(e => aired(e) && !ST.isW(S, e.id));
    return u.length ? {sh, first: u[0], count: u.length, latest: Math.max(...u.map(e => Date.parse(e.a)))} : null;
  }).filter(Boolean).sort((a, b) => b.latest - a.latest);
}
const nextDated = sh => sh.eps.find(e => e.a && !aired(e));
function upcoming() {
  return Object.values(S.shows).map(sh => { const e = nextDated(sh); return e ? {sh, e, t: Date.parse(e.a)} : null; })
    .filter(Boolean).sort((a, b) => a.t - b.t);
}
const counts = sh => { const a = sh.eps.filter(e => aired(e)); return {a: a.length, w: a.filter(e => ST.isW(S, e.id)).length}; };
const waitingCount = () => toWatch().reduce((a, x) => a + x.count, 0);
function statusTxt(sh) {
  if (sh.status === 'Ended') return 'Ended';
  const nx = nextDated(sh);
  if (nx) return 'Next ' + new Date(nx.a).toLocaleDateString(undefined, {day: 'numeric', month: 'short'});
  return sh.status === 'Running' ? 'Returning, no date' : sh.status === 'In Development' ? 'In development' : 'Future unclear';
}

// ---------- TVmaze ----------
async function call(path, tries = 3) {
  let r;
  try { r = await fetch('https://api.tvmaze.com' + path); } catch { throw new Error('no connection to TVmaze'); }
  if (r.status === 404) return null;
  if (r.status === 429 && tries > 1) { await sleep(5000); return call(path, tries - 1); }
  if (!r.ok) throw new Error('TVmaze answered ' + r.status);
  return r.json();
}
// TVmaze allows about 20 calls per 10 s: up to 20 start at once, then each waits for the oldest start to age out.
const starts = [];
async function api(path) {
  for (;;) {
    const now = Date.now();
    while (starts.length && now - starts[0] > 10500) starts.shift();
    if (starts.length < 20) break;
    await sleep(starts[0] + 10500 - now);
  }
  starts.push(Date.now());
  return call(path);
}
async function byImdb(tt) { try { return await api('/lookup/shows?imdb=' + encodeURIComponent(tt)); } catch { return null; } }

async function addShow(id, through, added = ST.stamp(S.gone[id])) {
  if (S.shows[id]) return S.shows[id];
  const w = wipes, full = await api('/shows/' + id + '?embed=episodes');
  if (w !== wipes) throw new Error('signed out'); // the list was cleared while this was fetching
  const sh = full && pack(full);
  if (!sh) throw new Error('show not found');
  sh.added = added;
  S.shows[id] = sh; delete S.gone[id];
  for (const e of sh.eps) if (aired(e)) {
    S.notified[e.id] = 1; // never alert about the backlog that existed when the show was added
    if (through === 'all' || (through > 0 && e.s <= through)) S.watched[e.id] = ST.stamp(S.watched[e.id]);
  }
  save();
  return sh;
}
async function refreshShow(sh) {
  const w = wipes, full = await api('/shows/' + sh.id + '?embed=episodes'), p = full && pack(full);
  if (p && w === wipes) ST.renew(S, p); // a list cleared meanwhile (sign-out, other account) gets nothing from this
}
async function refreshAll() {
  if (busy || !hasShows()) return;
  // Skips shows fetched in the last 10 minutes (a new device's first check, a minute after loading them all, costs nothing).
  // ponytail: ended shows re-checked weekly only; use TVmaze /updates/shows if the list grows past ~150
  const list = Object.values(S.shows).filter(sh => Date.now() - sh.fetched > (sh.status === 'Ended' ? 7 * DAY : 10 * 6e4)), w = wipes;
  busy = {done: 0, total: list.length, label: 'Checking for new episodes'}; render();
  let fails = 0;
  const b = busy;
  await Promise.all(list.map(async sh => { if (w !== wipes) return; try { await refreshShow(sh); } catch { fails++; } b.done++; prog(); }));
  if (busy === b) busy = null;
  if (w !== wipes) return render(); // the list was cleared meanwhile: this check's results aren't its
  S.lastCheck = Date.now();
  const f = ST.fresh(S); for (const x of f) S.notified[x.e.id] = 1;
  save(); render(); notify(f);
  if (fails) toast(fails === list.length ? "Couldn't reach TVmaze. Check your connection." : `Couldn't update ${fails} show${fails > 1 ? 's' : ''}; they'll be retried next check.`);
}

// ---------- alerts ----------
const alertsOK = () => 'Notification' in window && Notification.permission === 'granted';
async function swReg() {
  if (!('serviceWorker' in navigator) || !isSecureContext) return null;
  return Promise.race([navigator.serviceWorker.ready, sleep(3000).then(() => null)]).catch(() => null);
}
async function notify(f) {
  if (!f.length || !alertsOK()) return;
  const reg = await swReg();
  for (const body of ST.lines(f)) {
    try { reg ? await reg.showNotification('Show Tracker', {body, icon: 'icon-192.png', badge: 'icon-192.png'}) : new Notification('Show Tracker', {body, icon: 'icon-192.png'}); } catch {}
  }
}
async function setupBg() {
  try {
    const reg = await swReg();
    if (!reg || !('periodicSync' in reg)) return false;
    const st = await navigator.permissions.query({name: 'periodic-background-sync'});
    if (st.state !== 'granted') return false;
    await reg.periodicSync.register('check-episodes', {minInterval: 6 * 3600e3});
    return true;
  } catch { return false; }
}
async function enableAlerts() {
  if (!('Notification' in window)) { toast(isIOS ? 'On iPhone, add the app to your Home Screen first, then turn on alerts from there.' : "This browser can't show notifications."); return; }
  const p = await Notification.requestPermission();
  if (p !== 'granted') { toast('Notifications are blocked. Allow them for this site in your browser settings.'); render(); return; }
  bgSync = await setupBg(); render();
  toast(bgSync ? 'Alerts on, with background checks.' : 'Alerts on. They fire when the app checks, which happens while it is open.');
}
function alertsTxt() {
  if (!('Notification' in window)) return isIOS && !standalone() ? 'Alerts need the Home Screen app' : 'Alerts not supported here';
  if (Notification.permission === 'denied') return 'Alerts blocked in browser settings';
  if (Notification.permission !== 'granted') return '';
  return bgSync ? 'Alerts on · background checks on' : 'Alerts on while the app is open';
}

// ---------- storage ----------
let saveT;
function save() { clearTimeout(saveT); saveT = setTimeout(() => ST.save(S), 300); }
function edited() { save(); syncSoon(); } // the user changed the list (sync's own changes and TVmaze refreshes only save)

// ---------- sync ----------
// The account holds the payload (shows and ticks as ±time). A sync merges it with this device's and pushes the union.
let syncing = null, again = false, syncErr = false, lastSync = 0, syncT = null, wipes = 0;
const fetching = new Set(), missing = new Map(); // missing: shows the last sync listed that this device couldn't load yet (id -> t)
const syncTxt = () => syncing || !lastSync && !syncErr ? 'Syncing…' : syncErr ? "Can't reach sync, saved on this device" : 'Synced ' + ago(lastSync);
// Screen readers hear the status through the one persistent #sr live region, only when the state changes
// (1 syncing, 2 can't reach, 3 synced) while the Account view shows it.
let syncSaid = 1;
function showSync() {
  const el = $('[data-sync]'), k = syncing || !lastSync && !syncErr ? 1 : syncErr ? 2 : 3;
  if (el) el.textContent = syncTxt();
  if (k !== syncSaid) { syncSaid = k; const sr = $('#sr'); if (el && sr) sr.textContent = syncTxt(); } // an old cached page has no #sr
}
function syncSoon() { clearTimeout(syncT); syncT = setTimeout(() => { syncT = null; syncNow(); }, 1000); }
// One sync at a time; a call during one runs it once more afterwards. Resolves true when the device and the account match.
function syncNow() {
  if (!Cloud.ready || !Cloud.user()) return Promise.resolve(false);
  if (syncing) { again = true; return syncing; }
  syncing = (async () => {
    let got;
    try { do { again = false; got = await syncOnce(); } while (got && again); } finally { syncing = null; }
    render();
    if (got) { missing.clear(); for (const [id, t] of got) missing.set(id, t); addMissing(got); }
    return !!got;
  })();
  showSync();
  return syncing;
}
// Pull, merge, apply; push when the account lacks something. Another device writing in between costs a retry (3 at most).
// Returns [[id, t]] of shows the account lists and this device has no record of, or false.
async function syncOnce() {
  try {
    for (let i = 0; i < 3; i++) {
      const u = Cloud.user();
      if (!u) throw new Cloud.SignedOut();
      // Another tab can switch accounts while a call is out: its answer is u's only if u is still the one signed in.
      const still = () => { if (Cloud.user()?.id !== u.id) throw new Cloud.SignedOut(); };
      own(u); // from here this list is u's, even if the account changes while the pull is out
      const remote = await Cloud.pull(); still();
      own(u); // S may have been reloaded from storage meanwhile. S is read only after the await, so no edit is missed.
      const merged = ST.merge(ST.payload(S), remote && remote.data), missing = ST.apply(S, merged), rev = remote ? remote.rev : 0;
      const same = remote && ST.sameDoc(merged, remote.data);
      if (!same && !await Cloud.push(merged, rev)) continue; // another device wrote first: pull again
      still();
      lastSync = Date.now(); syncErr = false;
      return missing.map(id => [id, merged.shows[id]]);
    }
    throw new Error('sync kept colliding');
  } catch (e) {
    if (!(e instanceof Cloud.SignedOut)) syncErr = true;
    else if (Cloud.user()) return syncOnce(); // the account changed mid-sync: start over as the one signed in now
    else toast('Your session ended. Sign in again to sync.');
    return false;
  } finally { save(); }
}
// Fetched together (api() keeps to TVmaze's limit), with a progress bar unless another task holds it.
// A failure is retried next sync, since the account still lists the show.
async function addMissing(list) {
  const w = wipes;
  list = list.filter(([id]) => !fetching.has(id));
  if (!list.length) return;
  const b = busy ? null : busy = {done: 0, total: list.length, label: 'Loading your shows'};
  render();
  await Promise.all(list.map(async ([id, t]) => {
    fetching.add(id);
    try { if (w === wipes) { await addShow(id, 0, t); render(); } } catch {}
    fetching.delete(id);
    if (b) { b.done++; prog(); }
  }));
  if (b && busy === b) { busy = null; render(); }
}
// Start this device from a blank list. Fetches still in flight see `wipes` change and drop their show.
function wipe() { S = ST.clean(null); wipes++; undoFn = null; q = ''; results = null; missing.clear(); ST.save(S); }
// Take a state written to storage by another window or the background check. Another account's list (or a blank one)
// replaces this one and counts as a wipe for whatever is still in flight here. The same account's list is merged in
// like a backup, so an edit still waiting in this window's debounced save survives; that pending save then writes
// the merge. No save here, or two windows would bounce saves back and forth.
function adopt(d) {
  const n = ST.clean(d);
  if (n.owner !== S.owner) { wipes++; undoFn = null; q = ''; results = null; missing.clear(); }
  else ST.absorb(n, S);
  S = n;
}
// This device's list is u's from now on, even if no sync gets through. A list left by another account is dropped, never merged.
function own(u) { if (S.owner && S.owner !== u.id) wipe(); S.owner = u.id; }
async function signIn(email, pw, keep) {
  const u = await Cloud.signIn(email, pw);
  if (!u) throw new Error("Couldn't sign in. Try again.");
  if (!S.owner && !keep) wipe(); // a list made before signing in joins the account only when asked, so a new account starts empty
  own(u); ST.save(S);
  syncNow();
}
async function signOut() {
  let ok = await syncNow();
  while (ok && syncT) { clearTimeout(syncT); syncT = null; ok = await syncNow(); } // an edit made meanwhile goes up first
  if (!ok) {
    if (Cloud.user()) toast("Can't reach sync. Sign out when you're back online so your latest changes aren't lost."); // else: session ended, already said
    confirmOut = false; render(); return;
  }
  const p = Cloud.signOut(); // the session is dropped before its first await, so no sync can start after this
  wipe(); confirmOut = false; render();
  await p;
}

// ---------- edits ----------
// Watched is a signed time (see core.js): +now = watched, -now = unwatched. Never delete a key, or the unwatch can't sync.
// New stamps come from ST.stamp, so they beat the key's current one even if another device's clock runs ahead.
function toggle(ep) { const t = ST.stamp(S.watched[ep]); S.watched[ep] = ST.isW(S, ep) ? -t : t; edited(); render(); }
function upto(id, ep) { const sh = S.shows[id], i = sh.eps.findIndex(e => e.id === ep); sh.eps.slice(0, i + 1).filter(e => aired(e)).forEach(e => S.watched[e.id] = ST.stamp(S.watched[e.id])); edited(); render(); }
function season(id, s, on) { S.shows[id].eps.filter(e => e.s === s && aired(e)).forEach(e => S.watched[e.id] = (on ? 1 : -1) * ST.stamp(S.watched[e.id])); edited(); render(); }
function go(v, id) { view = v; if (id != null) detail = id; confirmRm = null; confirmOut = false; authErr = null; render(); window.scrollTo(0, 0); $('#main h1')?.focus({preventScroll: true}); }
function exportBackup() {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(S)], {type: 'application/json'}));
  a.download = `show-tracker-backup-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
async function restoreBackup(file) {
  try {
    const b = ST.clean(JSON.parse(await file.text())), n = Object.keys(b.shows).length;
    if (!n) throw new Error('not a Show Tracker backup');
    ST.absorb(S, b);
    edited(); go('shows'); toast(`Restored ${n} shows from the backup.`);
  } catch (e) { toast("Couldn't restore: " + e.message); }
}

// ---------- views ----------
const hue = s => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
function posterH(sh, extra = '', big = false, skip = false) { // skip: the name button next to it opens the show
  const src = big ? (sh.imgL || sh.img) : sh.img;
  return `<div class="poster" style="--h:${hue(sh.name)}" data-act="open" data-id="${esc(sh.id)}" role="button" ${skip ? 'tabindex="-1" aria-hidden="true"' : `tabindex="0" aria-label="Open ${esc(sh.name)}"`}>
    <span class="t">${esc(sh.name)}</span>${src ? `<img src="${esc(src)}" alt="" loading="lazy" decoding="async">` : ''}${extra}</div>`;
}
const progH = () => busy ? `<div data-prog><div class="k">${esc(busy.label)} · ${busy.done}/${busy.total}</div><div class="meter"><i style="width:${busy.total ? busy.done / busy.total * 100 : 0}%"></i></div></div>` : '';
function prog() { document.querySelectorAll('[data-prog]').forEach(el => el.outerHTML = progH()); }
const checkedTxt = () => S.lastCheck ? `Checked ${ago(S.lastCheck)}` : 'Not checked yet';
function setupNote() {
  const parts = [];
  if (installEvt) parts.push('<button class="pri" data-act="install">Install app</button>');
  else if (isIOS && !standalone()) parts.push('<span>To install: tap <b>Share</b>, then <b>Add to Home Screen</b>.</span>');
  if ('Notification' in window && Notification.permission === 'default') parts.push('<button data-act="alerts">Turn on alerts</button>');
  return parts.length ? `<div class="note"><span class="k">Get it on your home screen and get told when episodes air.</span><span class="acts">${parts.join('')}</span></div>` : '';
}

function cardH({sh, first, count}, i = 0) {
  const isNew = Date.now() - Date.parse(first.a) < 7 * DAY;
  return `<div class="card" style="--i:${Math.min(i, 8)}">${posterH(sh, isNew ? '<span class="tag">New</span>' : '')}
    <div class="name">${esc(sh.name)}</div>
    <div class="ep">${code(first)}${first.t ? ' · ' + esc(first.t) : ''}<br>Aired ${esc(rel(Date.parse(first.a)))}</div>
    ${count > 1 ? `<div class="more">+${count - 1} more after this</div>` : ''}
    <button class="watch" id="w${esc(sh.id)}" data-act="tick" data-ep="${esc(first.id)}" data-undo="1" aria-label="Mark watched: ${esc(sh.name)} ${esc(code(first))}">${CHECK} Mark watched</button></div>`;
}
function rowH({sh, e, t}) {
  const d = new Date(t), dd = dayDiff(t);
  return `<div class="row"><div class="when"><b>${esc(d.toLocaleDateString(undefined, {weekday: 'short'}))} ${d.getDate()}</b>
    <small>${esc(d.toLocaleDateString(undefined, {month: 'short'}))} · ${esc(d.toLocaleTimeString([], {hour: 'numeric', minute: '2-digit'}))}</small></div>
    ${posterH(sh, '', false, true)}<div><button class="nm name" data-act="open" data-id="${esc(sh.id)}">${esc(sh.name)}</button>
    <div class="ep">${code(e)}${e.t ? ' · ' + esc(e.t) : ''}</div></div>
    <span class="chip${dd <= 0 ? ' now' : ''}">${dd === 0 ? 'Today' : esc(rel(t))}</span></div>`;
}
function homeV() {
  if (!hasShows() && (busy || syncing)) return `<div class="head"><div><h1 tabindex="-1">Loading your shows…</h1></div></div>${progH()}`;
  if (!hasShows()) return `<div class="head"><div><h1 tabindex="-1">No shows yet</h1><p class="sub">Search by name or paste an IMDb link to add your first show.</p></div>
    <button class="pri" data-act="go" data-v="add">Add your first show</button></div>`;
  const tw = toWatch(), up = upcoming(), total = waitingCount();
  const waiting = Object.values(S.shows).filter(sh => sh.status !== 'Ended' && !nextDated(sh)).sort(byName);
  return `<div class="head"><div><h1 tabindex="-1">${total ? `${total} episode${total > 1 ? 's' : ''} ready to watch` : "You're all caught up"}</h1>
    <p class="sub">${esc([checkedTxt(), alertsTxt()].filter(Boolean).join(' · '))}</p></div>
    <button data-act="refresh"${busy ? ' disabled' : ''}>${busy ? 'Checking…' : 'Check now'}</button></div>${progH()}
  ${setupNote()}
  <section><div class="sec"><h2>Ready to watch</h2><span class="k">${tw.length} show${tw.length === 1 ? '' : 's'}</span></div>
    ${tw.length ? `<div class="grid">${tw.map(cardH).join('')}</div>` : '<p class="empty">Nothing waiting. New episodes land here as soon as they air.</p>'}</section>
  <section><div class="sec"><h2>Coming up</h2><span class="k">Your time zone</span></div>
    ${up.length ? up.map(rowH).join('') : '<p class="empty">None of your shows has a date announced yet.</p>'}</section>
  ${waiting.length ? `<section><div class="sec"><h2>Returning, no date yet</h2><span class="k">${waiting.length}</span></div>
    <div class="pills">${waiting.map(sh => `<button class="pill" data-act="open" data-id="${esc(sh.id)}">${esc(sh.name)}</button>`).join('')}</div></section>` : ''}`;
}
function showsV() {
  const all = Object.values(S.shows).sort(byName);
  const f = {all: () => true, behind: sh => { const c = counts(sh); return c.w < c.a; },
    uptodate: sh => { const c = counts(sh); return c.w === c.a && sh.status !== 'Ended'; }, ended: sh => sh.status === 'Ended'};
  const list = all.filter(f[filter]);
  return `<div class="head"><div><h1 tabindex="-1">My shows</h1><p class="sub">${all.length} show${all.length === 1 ? '' : 's'}</p></div>
    <div class="pills">${[['all', 'All'], ['behind', 'Behind'], ['uptodate', 'Up to date'], ['ended', 'Ended']].map(([k, l]) =>
      `<button class="pill" data-act="filter" data-v="${k}" aria-pressed="${filter === k}">${l}</button>`).join('')}</div></div>
  ${list.length ? `<div class="grid">${list.map((sh, i) => { const c = counts(sh); return `<div class="card" style="--i:${Math.min(i, 8)}">
    ${posterH(sh, `<div class="bar"><i style="width:${c.a ? Math.round(c.w / c.a * 100) : 0}%"></i></div>`)}
    <div class="name">${esc(sh.name)}</div><div class="ep">${c.w}/${c.a} watched · ${esc(statusTxt(sh))}</div></div>`; }).join('')}</div>`
    : '<p class="empty">No shows here.</p>'}
  <section><div class="sec"><h2>Backup</h2><span class="k">Move your list between phone and PC</span></div>
    <div class="acts"><button data-act="export">Download backup</button><label class="filebtn">Restore from backup<input type="file" id="restore" aria-label="Restore from backup" accept=".json,application/json"></label></div>
    <p class="sub">${Cloud.user() ? 'Your list syncs to your account. A backup is a copy you keep yourself.'
      : "Each device keeps its own list. Restoring merges the backup into this device's list."}</p></section>
  ${all.length ? `<section><div class="sec"><h2>Start over</h2></div>
    <div class="acts">${confirmRm === 'all' ? `<button class="red" data-act="rm">Remove all ${all.length} shows</button><button data-act="rmno">Keep</button>`
      : `<button data-act="rmask"${busy ? ' disabled' : ''}>Remove all shows</button>`}</div>
    <p class="sub">${Cloud.user() ? 'Removes them on every device signed in to your account.' : 'Removes them from this device.'} Your ticks are kept, so a show you add again remembers what you watched.</p></section>` : ''}`;
}
function seasonH(sh, s) {
  const eps = sh.eps.filter(e => e.s === s), a = eps.filter(e => aired(e)), w = a.filter(e => ST.isW(S, e.id)).length;
  const open = w < a.length || a.length < eps.length;
  return `<details class="season" data-k="${esc(sh.id)}:${s}"${open ? ' open' : ''}><summary><h3>Season ${s}</h3>
    <span class="k">${w}/${a.length} watched${a.length < eps.length ? ` · ${eps.length - a.length} to come` : ''}</span></summary>
    ${a.length ? `<button data-act="season" data-id="${esc(sh.id)}" data-s="${s}" data-on="${w < a.length ? 1 : 0}">${w < a.length ? 'Mark season watched' : 'Unmark season'}</button>` : ''}
    ${eps.map(e => { const on = ST.isW(S, e.id), ai = aired(e); return `<div class="epr${ai ? '' : ' future'}">
      ${ai ? `<button class="tick" data-act="tick" data-ep="${esc(e.id)}" aria-pressed="${on}" aria-label="Watched ${esc(code(e))}">${CHECK}</button>` : '<span></span>'}
      <span class="cond">${code(e)}</span><span>${esc(e.t || 'Title TBA')}</span>
      <span class="d">${e.a ? esc(fmtDate(e.a)) : 'Date TBA'}${ai && !on ? `<button class="link" data-act="upto" data-id="${esc(sh.id)}" data-ep="${esc(e.id)}">Watched up to here</button>` : ''}</span></div>`; }).join('')}</details>`;
}
function detailV() {
  const sh = S.shows[detail]; if (!sh) return homeV();
  const c = counts(sh), nx = nextDated(sh);
  return `<button class="back" data-act="go" data-v="shows">← My shows</button>
  <div class="hero">${posterH(sh, '', true)}<div><h1 tabindex="-1">${esc(sh.name)}</h1>
    <p class="facts">${[sh.year, sh.net, statusTxt(sh)].filter(Boolean).map(esc).join(' · ')}<br>
    ${c.w} of ${c.a} aired episodes watched${nx ? ` · next: ${code(nx)} on ${esc(fmtDate(nx.a))}` : ''}</p>
    <div class="acts">${/^tt\d+$/.test(sh.imdb || '') ? `<a href="https://www.imdb.com/title/${sh.imdb}/" target="_blank" rel="noopener">IMDb</a>` : ''}
    ${/^https:\/\//.test(sh.url) ? `<a href="${esc(sh.url)}" target="_blank" rel="noopener">TVmaze</a>` : ''}
    <button data-act="refresh1"${busy ? ' disabled' : ''}>Refresh</button>
    ${confirmRm === sh.id ? '<button class="red" data-act="rm">Remove show</button><button data-act="rmno">Keep</button>' : '<button data-act="rmask">Remove</button>'}</div></div></div>
  ${[...new Set(sh.eps.map(e => e.s))].map(s => seasonH(sh, s)).join('') || '<p class="empty">No episodes listed yet.</p>'}`;
}
function resH(r) {
  const meta = [(r.premiered || '').slice(0, 4), (r.network || r.webChannel)?.name, r.status, r.externals?.imdb].filter(Boolean).join(' · ');
  const img = ST.okImg(r.image?.medium);
  return `<div class="res"><div class="poster" aria-hidden="true" style="--h:${hue(r.name || '')}"><span class="t">${esc(r.name)}</span>${img ? `<img src="${esc(img)}" alt="" loading="lazy">` : ''}</div>
    <div><div class="name">${esc(r.name)}</div><div class="ep">${esc(meta)}</div></div><div class="acts">
    ${S.shows[r.id] ? `<button data-act="open" data-id="${esc(r.id)}">Open</button>`
      : `<button data-act="add" data-id="${esc(r.id)}" data-t="0">Add, not started</button><button class="pri" data-act="add" data-id="${esc(r.id)}" data-t="all">Add, all seen</button>`}</div></div>`;
}
function addV() {
  return `<div class="head"><div><h1 tabindex="-1">Add a show</h1><p class="sub">Search by name, or paste an IMDb link or ID like tt14688458.</p></div></div>
  <form class="search" id="sf"><input id="q" type="search" value="${esc(q)}" placeholder="Show name or IMDb link" autocomplete="off" aria-label="Show name or IMDb link"><button class="pri">Search</button></form>
  ${results === 'busy' ? '<p class="sub">Searching…</p>' : results === null ? '' : results.length ? results.map(resH).join('') : '<p class="empty">No matches. Try the original title or the IMDb ID.</p>'}`;
}
const errH = f => authErr?.form === f ? `<p class="err" role="alert">${esc(authErr.msg)}</p>` : '';
function accountV() {
  const head = '<div class="head"><div><h1 tabindex="-1">Account</h1>';
  if (!Cloud.ready) return `${head}<p class="sub">Sync isn't set up on this copy of the app.</p></div></div>`;
  const u = Cloud.user();
  if (!u) return `${head}</div></div>
    ${S.owner ? `<div class="note"><span>${confirmOut ? 'Your list stays in your account. This only clears this device.' : 'Your session ended. Sign in again to sync. Your list is still on this device.'}</span>
      <span class="acts">${confirmOut ? '<button class="red" data-act="clr">Remove</button><button data-act="outno">Cancel</button>' : '<button data-act="outask">Remove list from this device</button>'}</span></div>` : ''}
    ${isIOS && !standalone() ? '<p class="note">On iPhone, sign in inside the Home Screen app. It keeps its own storage.</p>' : ''}
    <form class="form" id="signin" method="post">
      <label for="email">Email</label><input id="email" name="email" type="email" autocomplete="username" required>
      <label for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password" required>
      ${!S.owner && hasShows() ? `<label class="keep"><input type="checkbox" id="keep" name="keep"> Add the ${Object.keys(S.shows).length} shows on this device to my account. Unticked, they're cleared from this device.</label>` : ''}
      <button class="pri"${authBusy ? ' disabled' : ''}>${authBusy ? 'Signing in…' : 'Sign in'}</button>${errH('signin')}</form>
    <p class="sub">Accounts are invite-only. <a href="privacy.html">Privacy</a></p>`;
  return `${head}<p class="sub">Signed in as ${esc(u.email)}</p></div></div>
  <section><div class="sec"><h2>Sync</h2></div>
    <p data-sync>${esc(syncTxt())}</p>
    <div class="acts"><button data-act="sync">Sync now</button>${confirmOut ? '' : '<button data-act="outask">Sign out</button>'}</div>
    ${confirmOut ? `<div class="note"><span>Your list leaves this device. It stays in your account.</span>
      <span class="acts"><button class="red" data-act="out">Sign out</button><button data-act="outno">Cancel</button></span></div>` : ''}</section>
  <section><div class="sec"><h2>Change password</h2></div>
    <form class="form" id="pw" method="post"><label for="newpw">New password</label>
      <input id="newpw" name="new-password" type="password" autocomplete="new-password" minlength="12" required>
      <button${authBusy ? ' disabled' : ''}>${authBusy ? 'Saving…' : 'Change password'}</button>${errH('pw')}</form>
    <p class="sub"><a href="privacy.html">Privacy</a></p></section>`;
}
// TVmaze's CC BY-SA attribution: in the side band on PCs, at the end of every view on phones (where the band hides it).
let shown = '';
const CREDIT = 'Episode data and posters: <a href="https://www.tvmaze.com" target="_blank" rel="noopener">TVmaze</a> (CC BY-SA) · <a href="privacy.html">Privacy</a>';
function render() {
  const n = waitingCount(), cur = view === 'detail' ? 'shows' : view;
  // A sync or a check can re-render mid-action: keep what's typed, which seasons are open, and the focus (found again by id, or tag + data-*).
  const typed = [...$('#main').querySelectorAll('input[id]:not([type=file])')].map(i => [i.id, i.value, i.checked]);
  const seen = [...$('#main').querySelectorAll('details[data-k]')].map(x => [x.dataset.k, x.open]);
  const fe = document.activeElement, box = fe?.closest?.('#nav,#foot,#main'), ds = fe?.dataset;
  const sel = box && (fe.id ? '#' + fe.id : fe.matches('h1') ? 'h1' : ds.act ? fe.localName + '[data-act="' + ds.act + '"]' + ['id', 'ep', 's', 'v', 't'].map(k => ds[k] != null ? `[data-${k}="${ds[k]}"]` : '').join('') : '');
  $('#nav').innerHTML = [['home', 'Home', n], ['shows', 'My shows', 0], ['add', 'Add show', 0], ['account', 'Account', 0]].map(([v, l, c]) =>
    `<button data-act="go" data-v="${v}" aria-current="${cur === v}">${l}${c ? `<span class="n" aria-hidden="true">${c}</span><span class="sr-only">, ${c} to watch</span>` : ''}</button>`).join('');
  $('#foot').innerHTML = `${progH()}<div>${esc(checkedTxt())}${alertsTxt() ? '<br>' + esc(alertsTxt()) : ''}</div>
    ${hasShows() ? `<button data-act="refresh"${busy ? ' disabled' : ''}>Check now</button>` : ''}
    ${installEvt ? '<button data-act="install">Install app</button>' : ''}
    <div>${CREDIT}</div>`;
  const key = view + ':' + detail; // a new view plays the card entrance; a redraw of the same one (tick, sync, timer) doesn't
  $('#main').toggleAttribute('data-in', key !== shown); shown = key;
  $('#main').innerHTML = ({add: addV, shows: showsV, detail: detailV, account: accountV}[view] || homeV)() + `<p class="sub credit">${CREDIT}</p>`;
  for (const [id, v, c] of typed) { const i = document.getElementById(id); if (i) { i.value = v; i.checked = c; } }
  for (const [k, o] of seen) { const x = $(`#main details[data-k="${k}"]`); if (x) x.open = o; }
  if (sel) box.querySelector(sel)?.focus({preventScroll: true});
  showSync();
  document.title = n ? `(${n}) Show Tracker` : 'Show Tracker';
  navigator.setAppBadge?.(n)?.catch(() => {});
}
let toastT, undoFn = null;
function toast(msg, undo, ms = 6000) {
  undoFn = undo || null; clearTimeout(toastT);
  $('#toast').innerHTML = `<span>${esc(msg)}</span>${undo ? '<button data-act="undo">Undo</button>' : ''}`;
  toastT = setTimeout(() => { $('#toast').innerHTML = ''; undoFn = null; }, ms);
}

// ---------- events ----------
document.addEventListener('click', async ev => {
  const b = ev.target.closest('[data-act]'); if (!b) return;
  ev.preventDefault();
  const a = b.dataset.act, id = Number(b.dataset.id);
  try {
    if (a === 'go') go(b.dataset.v);
    else if (a === 'open') go('detail', id);
    else if (a === 'tick') { const ep = Number(b.dataset.ep); toggle(ep); if (b.dataset.undo) toast('Marked watched', () => toggle(ep)); }
    else if (a === 'undo') { const f = undoFn; $('#toast').innerHTML = ''; undoFn = null; f?.(); }
    else if (a === 'upto') { // its button goes away: focus the season's next one, or its summary
      const k = b.closest('details').dataset.k; upto(id, Number(b.dataset.ep));
      const d = $(`#main details[data-k="${k}"]`); (d?.querySelector('[data-act=upto]') || d?.querySelector('summary'))?.focus();
    }
    else if (a === 'season') season(id, Number(b.dataset.s), b.dataset.on === '1');
    else if (a === 'filter') { filter = b.dataset.v; render(); }
    else if (a === 'refresh') refreshAll();
    else if (a === 'refresh1') { busy = {done: 0, total: 1, label: 'Refreshing'}; render(); await refreshShow(S.shows[detail]); busy = null; save(); render(); }
    else if (a === 'add') {
      b.disabled = true; b.textContent = 'Adding…';
      const sh = await addShow(id, b.dataset.t === 'all' ? 'all' : 0);
      syncSoon(); navigator.storage?.persist?.().catch(() => {}); go('detail', sh.id);
    }
    else if (a === 'rmask') { confirmRm = view === 'detail' ? detail : 'all'; render(); $('[data-act=rmno]').focus(); }
    else if (a === 'rmno') { confirmRm = null; render(); $('[data-act=rmask]').focus(); }
    else if (a === 'rm') { // one show (detail view) or all of them (My shows, including ones still loading); a removal syncs like any edit
      for (const i of confirmRm === 'all' ? [...Object.keys(S.shows), ...missing.keys()] : [detail]) { S.gone[i] = ST.stamp(S.shows[i]?.added ?? missing.get(i)); delete S.shows[i]; }
      edited(); go('shows');
    }
    else if (a === 'sync') syncNow();
    else if (a === 'outask') { confirmOut = true; render(); $('[data-act=out],[data-act=clr]').focus(); }
    else if (a === 'outno') { confirmOut = false; render(); $('[data-act=outask]').focus(); }
    else if (a === 'out') { b.disabled = true; await signOut(); }
    else if (a === 'clr') { wipe(); confirmOut = false; render(); $('#main h1').focus(); } // a session that ended: clear this device
    else if (a === 'alerts') enableAlerts();
    else if (a === 'install') { const e = installEvt; installEvt = null; await e?.prompt(); render(); }
    else if (a === 'export') exportBackup();
  } catch (e) { busy = null; render(); toast('Something went wrong: ' + e.message); }
});
document.addEventListener('keydown', ev => { if ((ev.key === 'Enter' || ev.key === ' ') && ev.target.matches('[role=button]')) { ev.preventDefault(); ev.target.click(); } });
document.addEventListener('submit', async ev => {
  ev.preventDefault();
  const f = ev.target;
  if (f.id === 'signin' || f.id === 'pw') {
    const d = new FormData(f);
    authBusy = f.id; authErr = null; render();
    try {
      if (f.id === 'signin') { await signIn(d.get('email').trim(), d.get('password'), d.get('keep') === 'on'); authBusy = null; go('home'); return; } // watch the list arrive
      else { await Cloud.changePassword(d.get('new-password')); const i = $('#newpw'); if (i) i.value = ''; toast('Password changed.'); }
    } catch (e) { authErr = {form: f.id, msg: e.message}; } // Cloud's errors are written to be shown as they are
    authBusy = null; render();
    return;
  }
  if (f.id !== 'sf') return;
  q = $('#q').value.trim(); if (!q) return;
  results = 'busy'; render();
  try {
    const tt = q.match(/tt\d{6,10}/);
    results = tt ? [await byImdb(tt[0])].filter(Boolean) : ((await api('/search/shows?q=' + encodeURIComponent(q))) || []).map(r => r.show);
  } catch (e) { results = []; toast('Search failed: ' + e.message); }
  render(); $('#q')?.focus();
});
document.addEventListener('change', ev => { const t = ev.target; if (t.id === 'restore' && t.files[0]) restoreBackup(t.files[0]); });
document.addEventListener('error', e => { if (e.target.tagName === 'IMG') e.target.remove(); }, true); // failed posters
addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvt = e; render(); });
addEventListener('appinstalled', () => { installEvt = null; render(); });
document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState !== 'visible') { if (syncT) { clearTimeout(syncT); syncT = null; syncNow(); } return; } // going away: push now
  if (!busy) {
    const d = await ST.load(); // the background check may have updated the list while the app was away
    if (d && d.saved > S.saved) adopt(d);
    render();
    if (Date.now() - S.lastCheck > 30 * 6e4) refreshAll();
  }
  syncNow();
});

// Clicking back into a window that stayed on screen (a PC beside the phone) doesn't change visibility: catch up on focus.
addEventListener('focus', () => { if (Date.now() - lastSync > 10e3) syncNow(); });

// Another window of the app saved the list (an edit, a sync, a sign-out or sign-in) or changed the session: follow it.
addEventListener('storage', e => {
  if (e.key === 'show-tracker-state') {
    let d = null; try { d = JSON.parse(e.newValue); } catch {}
    if (d && d.saved > S.saved) { adopt(d); render(); }
  } else if (e.key === 'show-tracker-auth') { confirmOut = false; render(); } // a confirm step belongs to the session it was opened in
});

// ---------- start ----------
if ('serviceWorker' in navigator && isSecureContext) navigator.serviceWorker.register('sw.js').catch(() => {});
adopt(await ST.load());
render();
syncNow();
if (alertsOK()) setupBg().then(ok => { bgSync = ok; render(); });
if (hasShows() && Date.now() - S.lastCheck > 30 * 6e4) refreshAll();
setInterval(() => {
  if (document.visibilityState !== 'visible') return;
  if (Date.now() - lastSync > 50e3) syncNow(); // about once a minute while on screen: another device's ticks show up without a reload
  if (busy) return;
  if (hasShows() && Date.now() - S.lastCheck > 30 * 6e4) refreshAll(); else if (view === 'home') render(); else showSync();
}, 60e3);
})().catch(e => { document.getElementById('main').textContent = 'Show Tracker failed to start: ' + e.message; });
