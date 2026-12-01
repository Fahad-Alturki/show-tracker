// Shared by the page (index.html) and the service worker (sw.js).
self.ST = (() => {
  const pad = n => String(n).padStart(2, '0');
  const code = e => `S${pad(e.s)}E${pad(e.n)}`;
  const aired = (e, now = Date.now()) => !!e.a && Date.parse(e.a) <= now;
  // Only TVmaze's own image host is used for posters.
  const okImg = u => typeof u === 'string' && /^https:\/\/static\.tvmaze\.com\/[^"'()\s<>]+$/.test(u) ? u : null;

  const isId = n => Number.isSafeInteger(n) && n > 0;
  const num = v => Number.isFinite(v) ? v : 0;
  const str = (v, max) => typeof v === 'string' ? v.slice(0, max) : '';
  const match = (re, v, dflt) => typeof v === 'string' && re.test(v) ? v : dflt;
  const obj = x => x && typeof x === 'object' ? x : {};

  // One show record -> clean record, or null if it can't be a show. Shared by clean() and pack().
  function cleanShow(r) {
    if (!r || typeof r !== 'object' || !isId(r.id)) return null;
    const eps = (Array.isArray(r.eps) ? r.eps : [])
      .filter(e => e && Number.isSafeInteger(e.id) && isId(e.s) && Number.isSafeInteger(e.n) && typeof e.t === 'string')
      .map(e => ({id: e.id, s: e.s, n: e.n, t: e.t, a: typeof e.a === 'string' && !isNaN(Date.parse(e.a)) ? e.a : null}));
    return {id: r.id, name: str(r.name, 200), imdb: match(/^tt\d+$/, r.imdb, null), status: str(r.status, 200), net: str(r.net, 200),
      year: match(/^\d{4}$/, r.year, ''), img: okImg(r.img), imgL: okImg(r.imgL), url: match(/^https:\/\//, r.url, ''),
      eps, fetched: num(r.fetched), added: num(r.added)};
  }

  // TVmaze show (with ?embed=episodes) -> compact record kept on the device (null if it has no usable id).
  function pack(sh) {
    const eps = (sh._embedded?.episodes || []).filter(e => e.season > 0 && e.number != null)
      .map(e => ({id: e.id, s: e.season, n: e.number, t: e.name || '', a: e.airstamp || (e.airdate ? e.airdate + 'T12:00:00Z' : null)}))
      .sort((x, y) => x.s - y.s || x.n - y.n);
    const r = cleanShow({id: sh.id, name: sh.name, imdb: sh.externals?.imdb || null, status: sh.status,
      net: (sh.network || sh.webChannel)?.name || '', year: (sh.premiered || '').slice(0, 4),
      img: sh.image?.medium, imgL: sh.image?.original, url: sh.url || '', eps, fetched: Date.now()});
    if (r) delete r.added; // the page stamps this when the user adds the show
    return r;
  }

  // A refetched record (pack() output) replaces the stored one but keeps its current added time.
  // A show removed while the fetch was out stays removed. Shared by the page and the service worker.
  function renew(S, p) { const cur = S.shows[p.id]; if (cur) S.shows[p.id] = {...p, added: cur.added}; }

  // Watched is a signed time: > 0 watched at t, < 0 unwatched at |t|, so the newer action wins when devices sync.
  const isW = (S, epId) => S.watched[epId] > 0;
  // The time for a new stamp on a key whose current stamp is `prev` (sign applied by the caller): now, or just past `prev`
  // when a device whose clock runs ahead wrote it, so the newest action still wins.
  const stamp = prev => Math.max(Date.now(), Math.abs(prev || 0) + 1);

  // Aired, unwatched episodes nobody was told about yet.
  function fresh(S, now = Date.now()) {
    const out = [];
    for (const sh of Object.values(S.shows)) for (const e of sh.eps)
      if (aired(e, now) && !isW(S, e.id) && !S.notified[e.id]) out.push({sh, e});
    return out;
  }

  // Integer keys -> finite non-zero numbers (positive only when `pos`; keys positive too when `ids`); everything else is dropped.
  function stamps(m, pos, ids) {
    const out = {};
    for (const [k, v] of Object.entries(obj(m)))
      if (Number.isSafeInteger(+k) && String(+k) === k && (!ids || +k > 0) && Number.isFinite(v) && (pos ? v > 0 : v !== 0)) out[k] = v;
    return out;
  }

  // Anything (null, garbage, an old v1 state) -> a full, valid v2 state.
  function clean(x) {
    x = obj(x);
    const shows = {};
    for (const [k, r] of Object.entries(obj(x.shows))) { const s = cleanShow(r); if (s && String(s.id) === k) shows[k] = s; }
    return {v: 2, shows, watched: stamps(x.watched), notified: stamps(x.notified, true), gone: stamps(x.gone, true),
      lastCheck: num(x.lastCheck), saved: num(x.saved), owner: typeof x.owner === 'string' ? x.owner : null};
  }

  // What gets synced: shows as +added (or -removedAt when the removal is newer) and the watched stamps.
  function payload(S) {
    const shows = {};
    for (const [id, sh] of Object.entries(S.shows)) shows[id] = sh.added > 0 ? sh.added : 1; // 1 = "added at time 1", like v1 watched
    for (const [id, t] of Object.entries(S.gone)) if (t > (shows[id] || 0)) shows[id] = -t;
    return {v: 2, shows, watched: {...S.watched}};
  }

  // Two sync docs -> one: per key the entry with the larger |t| wins, a tie keeps a. Missing docs count as empty.
  function merge(a, b) {
    const out = {v: 2, shows: {}, watched: {}};
    for (const k of ['shows', 'watched']) for (const d of [a, b]) for (const [id, t] of Object.entries(stamps(obj(d)[k], false, k === 'shows'))) {
      const c = out[k][id];
      if (c === undefined || Math.abs(t) > Math.abs(c)) out[k][id] = t;
    }
    return out;
  }

  // Two sync docs hold the same entries, in any key order (a missing map counts as empty).
  const sameDoc = (a, b) => ['shows', 'watched'].every(k => {
    const x = obj(obj(a)[k]), y = obj(obj(b)[k]), ks = Object.keys(x);
    return ks.length === Object.keys(y).length && ks.every(i => x[i] === y[i]);
  });

  // Make the local state match a sync doc. Returns ids of shows the doc wants that we have no record of (to fetch).
  function apply(S, doc) {
    const need = [];
    for (const [k, t] of Object.entries(stamps(obj(doc).shows, false, true))) {
      const id = +k;
      if (t > 0) { delete S.gone[id]; if (S.shows[id]) S.shows[id].added = t; else need.push(id); }
      else { delete S.shows[id]; S.gone[id] = -t; }
    }
    const w = obj(doc).watched;
    if (w && typeof w === 'object' && !Array.isArray(w)) S.watched = stamps(w);
    return need;
  }

  // Fold another copy of the list into S (a restored backup, or this account's list saved by another window):
  // records S lacks are copied in, then per key the newer add/remove and tick wins.
  function absorb(S, b) {
    for (const [id, r] of Object.entries(b.shows)) S.shows[id] ||= r;
    Object.assign(S.notified, b.notified);
    apply(S, merge(payload(S), payload(b)));
  }

  const lines = f => f.length <= 3
    ? f.map(x => `${x.sh.name} ${code(x.e)}${x.e.t ? ` "${x.e.t}"` : ''} is out.`)
    : [`${f.length} new episodes: ${[...new Set(f.map(x => x.sh.name))].join(', ')}`];

  // Storage: Cache Storage (readable by the service worker) plus localStorage as a fallback.
  const KEY = () => new URL('state.json', location.href).href;
  async function load() {
    let a = null, b = null;
    try { if (self.caches) { const r = await (await caches.open('show-tracker-data')).match(KEY()); if (r) a = await r.json(); } } catch {}
    try { const l = self.localStorage?.getItem('show-tracker-state'); if (l) b = JSON.parse(l); } catch {}
    return a && b ? (a.saved >= b.saved ? a : b) : a || b;
  }
  async function save(S) {
    S.saved = Date.now();
    const body = JSON.stringify(S);
    try { if (self.caches) await (await caches.open('show-tracker-data')).put(KEY(), new Response(body, {headers: {'content-type': 'application/json'}})); } catch {}
    try { self.localStorage?.setItem('show-tracker-state', body); } catch {}
  }
  return {code, aired, okImg, pack, renew, isW, stamp, fresh, clean, payload, merge, sameDoc, apply, absorb, lines, load, save};
})();
