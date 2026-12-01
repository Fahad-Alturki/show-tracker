// Show Tracker service worker: offline shell, background episode checks, notification clicks.
importScripts('core.js?v=2');
const SHELL = 'st-shell-v2';
// The scripts carry the same ?v= as index.html: bump both on a release, so a cached old copy is never mixed with new files.
const FILES = ['./', './index.html', './privacy.html', './core.js?v=2', './config.js?v=2', './sync.js?v=2', './app.js?v=2', './manifest.webmanifest',
  './icon-192.png', './icon-512.png', './icon-maskable-512.png', './apple-touch-icon.png',
  './fonts/barlow-condensed-700.woff2', './fonts/inter-latin.woff2'];

// cache: 'reload' skips the HTTP cache (GitHub Pages sends max-age=600), so the precache holds this release's files.
self.addEventListener('install', e => e.waitUntil(caches.open(SHELL).then(c => c.addAll(FILES.map(f => new Request(f, {cache: 'reload'})))).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith('st-shell-') && k !== SHELL) await caches.delete(k);
  await self.clients.claim();
})()));

// Network first so updates show up right away; the cached copy is used offline.
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  e.respondWith(fetch(e.request).then(r => {
    if (r.ok) { const copy = r.clone(); caches.open(SHELL).then(c => c.put(e.request, copy)); }
    return r;
  }).catch(() => caches.match(e.request).then(r => r || caches.match('./index.html'))));
});

// Chrome on Android and installed apps on Chrome/Edge desktop: runs every few hours, as the browser allows.
self.addEventListener('periodicsync', e => { if (e.tag === 'check-episodes') e.waitUntil(check()); });

async function check() {
  const start = ST.clean(await ST.load()), got = [];
  if (!Object.keys(start.shows).length) return;
  for (const sh of Object.values(start.shows)) {
    if (sh.status === 'Ended') continue;
    try {
      const r = await fetch('https://api.tvmaze.com/shows/' + sh.id + '?embed=episodes');
      if (r.ok) { const p = ST.pack(await r.json()); if (p) got.push(p); }
    } catch { /* try again next time */ }
    await new Promise(r => setTimeout(r, 600)); // TVmaze allows ~20 calls per 10 s
  }
  // The page may have changed the list meanwhile (ticks, removals, sign-out, another account):
  // only this check's own results go onto the list as it is now, and only if it is still the same account's.
  const S = ST.clean(await ST.load());
  if (S.owner !== start.owner || !Object.keys(S.shows).length) return;
  for (const p of got) ST.renew(S, p);
  const f = ST.fresh(S);
  for (const x of f) S.notified[x.e.id] = 1;
  S.lastCheck = Date.now();
  await ST.save(S);
  for (const body of ST.lines(f)) await self.registration.showNotification('Show Tracker', {body, icon: 'icon-192.png', badge: 'icon-192.png'});
}

self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({type: 'window', includeUncontrolled: true})
    .then(ws => ws.length ? ws[0].focus() : self.clients.openWindow('./')));
});
