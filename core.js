// Shared by the page (index.html) and the service worker (sw.js).
self.ST = (() => {
  const pad = n => String(n).padStart(2, '0');
  const code = e => `S${pad(e.s)}E${pad(e.n)}`;
  const aired = (e, now = Date.now()) => !!e.a && Date.parse(e.a) <= now;
  // Only TVmaze's own image host is used for posters.
  const okImg = u => typeof u === 'string' && /^https:\/\/static\.tvmaze\.com\/[^"'()\s<>]+$/.test(u) ? u : null;

  // TVmaze show (with ?embed=episodes) -> compact record kept on the device.
  function pack(sh) {
    const eps = (sh._embedded?.episodes || []).filter(e => e.season > 0 && e.number != null)
      .map(e => ({id: e.id, s: e.season, n: e.number, t: e.name || '', a: e.airstamp || (e.airdate ? e.airdate + 'T12:00:00Z' : null)}))
      .sort((x, y) => x.s - y.s || x.n - y.n);
    return {id: sh.id, name: sh.name, imdb: sh.externals?.imdb || null, status: sh.status,
      net: (sh.network || sh.webChannel)?.name || '', year: (sh.premiered || '').slice(0, 4),
      img: okImg(sh.image?.medium), imgL: okImg(sh.image?.original), url: sh.url || '', eps, fetched: Date.now()};
  }

  // Aired, unwatched episodes nobody was told about yet.
  function fresh(S, now = Date.now()) {
    const out = [];
    for (const sh of Object.values(S.shows)) for (const e of sh.eps)
      if (aired(e, now) && !S.watched[e.id] && !S.notified[e.id]) out.push({sh, e});
    return out;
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
  return {pad, code, aired, okImg, pack, fresh, lines, load, save};
})();
