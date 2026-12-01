// Run with: node test.mjs
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
globalThis.self = globalThis;
await import('./core.js');
const ST = globalThis.ST;

const ep = (id, over = {}) => ({id, s: 1, n: 1, t: 'Pilot', a: '2020-01-01T00:00:00Z', ...over});
const show = (id, over = {}) => ({id, name: 'Show ' + id, imdb: 'tt123', status: 'Running', net: 'HBO', year: '2020',
  img: 'https://static.tvmaze.com/a.jpg', imgL: 'https://static.tvmaze.com/b.jpg', url: 'https://www.tvmaze.com/shows/' + id,
  eps: [ep(100 + id)], fetched: 5, added: 10, ...over});

// ---- stamp: a new stamp is now, or just past the key's current one when a clock running ahead wrote that
{
  const t0 = Date.now(), ahead = t0 + 864e5;
  for (const prev of [undefined, 0, 5, -5]) { const t = ST.stamp(prev); assert.ok(t >= t0 && t <= Date.now()); }
  assert.equal(ST.stamp(ahead), ahead + 1);    // unwatching a tick stamped in the future still wins
  assert.equal(ST.stamp(-ahead), ahead + 1);   // and so does re-watching after a future unwatch
  assert.ok(Math.abs(ST.merge({watched: {1: ahead}}, {watched: {1: -ST.stamp(ahead)}}).watched[1]) > ahead);
}

// ---- isW + fresh
{
  const S = ST.clean({shows: {1: show(1, {eps: [ep(11), ep(12), ep(13), ep(14)]})}, watched: {11: 1, 12: 5, 13: -5}, notified: {14: 1}});
  assert.equal(ST.isW(S, 11), true);   // v1 value 1 = watched
  assert.equal(ST.isW(S, 12), true);
  assert.equal(ST.isW(S, 13), false);  // negative = unwatched
  assert.equal(ST.isW(S, 99), false);
  assert.deepEqual(ST.fresh(S).map(x => x.e.id), [13]);  // -5 is unwatched; 14 was already notified
}

// ---- clean
{
  const blank = {v: 2, shows: {}, watched: {}, notified: {}, gone: {}, lastCheck: 0, saved: 0, owner: null};
  for (const junk of [null, undefined, 'x', 42, [], {}]) assert.deepEqual(ST.clean(junk), blank);

  const v1 = {v: 1, lastCheck: 7, saved: 8, notified: {9: 1},
    shows: {5: show(5, {img: 'https://evil.example/x.png', eps: [ep(1), ep(2, {s: '<img>'})]})},
    watched: {5: 1, abc: 1}};
  const c = ST.clean(v1);
  assert.equal(c.v, 2);
  assert.equal(c.shows[5].img, null);
  assert.equal(c.shows[5].imgL, 'https://static.tvmaze.com/b.jpg');
  assert.deepEqual(c.shows[5].eps.map(e => e.id), [1]);
  assert.deepEqual(c.watched, {5: 1});
  assert.deepEqual(c.notified, {9: 1});
  assert.deepEqual([c.lastCheck, c.saved, c.owner, c.gone], [7, 8, null, {}]);
  assert.deepEqual(ST.clean(c), c);  // idempotent

  // key and id must be the same positive integer
  assert.deepEqual(Object.keys(ST.clean({shows: {3: show(4), x: show(5), 0: show(0), '-1': show(-1), 6: show(6)}}).shows), ['6']);
  assert.deepEqual(ST.clean({shows: {1: 'x', 2: null, 3: show('3')}}).shows, {});

  // show fields
  const f = ST.clean({shows: {1: {id: 1, name: 'x'.repeat(300), imdb: 'nm1', year: '20x', url: 'javascript:alert(1)', status: 7, net: 'n'.repeat(300),
    fetched: 'now', added: NaN, eps: 'nope'}}}).shows[1];
  assert.deepEqual(f, {id: 1, name: 'x'.repeat(200), imdb: null, status: '', net: 'n'.repeat(200), year: '', img: null, imgL: null, url: '',
    eps: [], fetched: 0, added: 0});
  assert.equal(ST.clean({shows: {1: show(1, {imdb: 'tt0944947'})}}).shows[1].imdb, 'tt0944947');
  assert.equal(ST.clean({shows: {1: show(1, {imdb: ['tt1']})}}).shows[1].imdb, null);
  assert.equal(ST.clean({shows: {1: show(1, {url: 'http://x.test/'})}}).shows[1].url, '');

  // episodes: integer id, s > 0, integer n (0 ok), string t, a = parseable date string or null
  const e = ST.clean({shows: {1: show(1, {eps: [
    ep(1), ep(2, {n: 0}), ep(3, {a: null}), ep(4, {a: 'soon'}), ep(5, {a: 20200101}),
    ep('6'), ep(7, {s: 0}), ep(8, {s: '1'}), ep(9, {n: 1.5}), ep(10, {n: '1'}), ep(11, {t: 5}), null, 'x']})}}).shows[1].eps;
  assert.deepEqual(e.map(x => x.id), [1, 2, 3, 4, 5]);
  assert.deepEqual(e.map(x => x.a), ['2020-01-01T00:00:00Z', '2020-01-01T00:00:00Z', null, null, null]);
  assert.deepEqual(Object.keys(ST.clean({shows: {1: show(1, {eps: [{...ep(1), evil: '<img>'}]})}}).shows[1].eps[0]), ['id', 's', 'n', 't', 'a']);

  // stamp maps
  const m = ST.clean({watched: {1: 5, 2: 0, 3: 'x', 4: -7, 5: Infinity, '1.5': 1, '': 1, __proto__x: 1}, gone: {1: 5, 2: -3, 3: 0, abc: 4}, notified: {1: 1, 2: -1}});
  assert.deepEqual(m.watched, {1: 5, 4: -7});
  assert.deepEqual(m.gone, {1: 5});
  assert.deepEqual(m.notified, {1: 1});

  // owner; an older state's rev field still loads and is dropped
  const o = ST.clean({owner: 'u1', rev: 3});
  assert.deepEqual([o.owner, 'rev' in o], ['u1', false]);
  assert.equal(ST.clean({owner: 5}).owner, null);
}

// ---- pack: same record as before, through the same cleaning
{
  const tv = {id: 82, name: 'GoT', externals: {imdb: 'tt0944947'}, status: 'Ended', webChannel: {name: 'HBO'}, premiered: '2011-04-17',
    image: {medium: 'https://static.tvmaze.com/m.jpg', original: 'https://evil.example/o.jpg'}, url: 'https://www.tvmaze.com/shows/82/got',
    _embedded: {episodes: [
      {id: 3, season: 1, number: 2, name: 'Two', airstamp: '2011-04-24T01:00:00+00:00'},
      {id: 2, season: 1, number: 1, name: 'One', airdate: '2011-04-17'},
      {id: 4, season: 0, number: 1, name: 'Special', airstamp: '2011-01-01T00:00:00+00:00'},
      {id: 5, season: 1, number: null, name: 'Recap', airstamp: '2011-01-01T00:00:00+00:00'},
      {id: 6, season: 1, number: 3, name: null}]}};
  const p = ST.pack(tv);
  assert.equal(typeof p.fetched, 'number');
  assert.deepEqual(p, {id: 82, name: 'GoT', imdb: 'tt0944947', status: 'Ended', net: 'HBO', year: '2011',
    img: 'https://static.tvmaze.com/m.jpg', imgL: null, url: 'https://www.tvmaze.com/shows/82/got', fetched: p.fetched,
    eps: [{id: 2, s: 1, n: 1, t: 'One', a: '2011-04-17T12:00:00Z'}, {id: 3, s: 1, n: 2, t: 'Two', a: '2011-04-24T01:00:00+00:00'},
      {id: 6, s: 1, n: 3, t: '', a: null}]});
  assert.equal(ST.pack({id: 'x', _embedded: {}}), null);
}

// ---- merge
{
  assert.equal(ST.merge({watched: {1: 100}}, {watched: {1: -200}}).watched[1], -200);
  assert.equal(ST.merge({watched: {1: -200}}, {watched: {1: 100}}).watched[1], -200);
  assert.deepEqual(ST.merge({shows: {1: 5}, watched: {1: 1}}, {shows: {2: -6}, watched: {2: 2}}),
    {v: 2, shows: {1: 5, 2: -6}, watched: {1: 1, 2: 2}});
  // tie keeps a
  assert.equal(ST.merge({watched: {1: 100}}, {watched: {1: -100}}).watched[1], 100);
  assert.equal(ST.merge({watched: {1: -100}}, {watched: {1: 100}}).watched[1], -100);
  assert.equal(ST.merge({shows: {1: 100}}, {shows: {1: -300}}).shows[1], -300);
  // missing docs and bad values
  assert.deepEqual(ST.merge(null, undefined), {v: 2, shows: {}, watched: {}});
  assert.deepEqual(ST.merge({watched: {1: 4}}, null).watched, {1: 4});
  assert.deepEqual(ST.merge({watched: {1: 0, 2: 'x', 3: NaN, 4: null, 5: 7}}, {watched: {1: Infinity, 2: 3}}).watched, {2: 3, 5: 7});
  // inputs untouched
  const a = {shows: {1: 1}, watched: {1: 1}}, b = {shows: {1: -2}, watched: {1: -2}};
  ST.merge(a, b);
  assert.deepEqual([a, b], [{shows: {1: 1}, watched: {1: 1}}, {shows: {1: -2}, watched: {1: -2}}]);
}

// ---- apply + payload
{
  const S = ST.clean({shows: {7: show(7, {added: 30}), 9: show(9, {added: 31})}, watched: {1: 5}});
  const need = ST.apply(S, {shows: {7: -50, 8: 20, 9: 40}, watched: {2: 9}});
  assert.equal(S.shows[7], undefined);
  assert.equal(S.gone[7], 50);
  assert.deepEqual(need, [8]);          // 8 is wanted but unknown; 7 is removed, not fetched
  assert.equal(S.shows[9].added, 40);   // existing record just takes the new time
  assert.equal(S.gone[8], undefined);
  assert.deepEqual(S.watched, {2: 9});
  assert.deepEqual(ST.payload(S).shows, {7: -50, 9: 40});

  // re-add at t=60: apply clears gone, the page fetches the show, payload sends +60
  assert.deepEqual(ST.apply(S, {shows: {7: 60}, watched: {}}), [7]);
  assert.equal(S.gone[7], undefined);
  S.shows[7] = show(7, {added: 60});
  assert.equal(ST.payload(S).shows[7], 60);

  // removal newer than add wins, tie keeps the show
  const T = ST.clean({shows: {7: show(7, {added: 60})}, gone: {7: 70}});
  assert.equal(ST.payload(T).shows[7], -70);
  T.gone[7] = 60;
  assert.equal(ST.payload(T).shows[7], 60);

  // payload shape, watched copied, shows without an added time still sync
  const P = ST.payload(ST.clean({shows: {1: show(1, {added: 0}), 2: show(2, {added: -4})}, watched: {5: -3, 6: 1}}));
  assert.deepEqual(P, {v: 2, shows: {1: 1, 2: 1}, watched: {5: -3, 6: 1}});

  // apply ignores bad doc values and does not alias doc.watched
  const U = ST.clean({shows: {1: show(1)}});
  const doc = {shows: {1: 0, 2: 'x', abc: 5}, watched: {1: 2, 2: 0}};
  assert.deepEqual(ST.apply(U, doc), []);
  assert.deepEqual(U.watched, {1: 2});
  assert.notEqual(U.watched, doc.watched);
  assert.deepEqual(U.shows[1], show(1));

  // show ids must be positive integers (merge and apply)
  assert.deepEqual(ST.merge({shows: {'-3': 5, 0: 5, 4: 5}}, {shows: {'-3': 6, 7: -6}}).shows, {4: 5, 7: -6});
  const V = ST.clean({shows: {1: show(1)}});
  assert.deepEqual(ST.apply(V, {shows: {'-3': 5, 0: 5, 2: 5}, watched: {}}), [2]);
  assert.deepEqual(Object.keys(V.gone), []);
  ST.apply(V, {shows: {'-3': -5, 0: -5}, watched: {}});
  assert.deepEqual([Object.keys(V.gone), Object.keys(V.shows)], [[], ['1']]);

  // apply leaves watched alone when the doc has none
  const W = ST.clean({shows: {1: show(1)}, watched: {1: 5}});
  for (const watched of [undefined, null, 'x', 7, []]) { ST.apply(W, {shows: {}, watched}); assert.deepEqual(W.watched, {1: 5}); }
  ST.apply(W, {shows: {}});
  ST.apply(W, null);
  assert.deepEqual(W.watched, {1: 5});
}

// ---- absorb: a backup (or another window's copy) folds in; per key the newer add/remove and tick wins
{
  const S = ST.clean({shows: {1: show(1)}, watched: {101: 5}, notified: {7: 1}, gone: {3: 50}});
  ST.absorb(S, ST.clean({shows: {2: show(2), 3: show(3, {added: 20})}, watched: {101: -9, 102: 4}, notified: {8: 1}}));
  assert.deepEqual(Object.keys(S.shows), ['1', '2']);   // 2 copied in; 3 stays removed (removed at 50 beats added at 20)
  assert.deepEqual(S.watched, {101: -9, 102: 4});
  assert.deepEqual(S.notified, {7: 1, 8: 1});
  assert.deepEqual(S.gone, {3: 50});
}

// ---- sameDoc: the sync loop pushes only when the merge added something to the account's doc
{
  assert.equal(ST.sameDoc({shows: {1: 5, 2: -6}, watched: {3: 1}}, {v: 2, watched: {3: 1}, shows: {2: -6, 1: 5}}), true); // key order, v ignored
  assert.equal(ST.sameDoc({shows: {1: 5}, watched: {}}, {shows: {1: -5}, watched: {}}), false);       // sign differs
  assert.equal(ST.sameDoc({shows: {}, watched: {1: 2}}, {shows: {}, watched: {1: 3}}), false);        // time differs
  assert.equal(ST.sameDoc({shows: {1: 5}, watched: {}}, {shows: {1: 5, 2: 1}, watched: {}}), false);  // extra key in b
  assert.equal(ST.sameDoc({shows: {1: 5, 2: 1}, watched: {}}, {shows: {1: 5}, watched: {}}), false);  // extra key in a
  assert.equal(ST.sameDoc({shows: {}, watched: {1: 1}}, {shows: {1: 1}, watched: {}}), false);        // same key, other map
  assert.equal(ST.sameDoc({shows: {}, watched: {5: 1}}, {shows: {}, watched: {5: '1'}}), false);      // no type coercion
  assert.equal(ST.sameDoc(ST.merge(null, null), null), true);                                         // missing = empty
  assert.equal(ST.sameDoc({shows: {}, watched: {}}, {shows: {1: 1}}), false);
  const d = {v: 2, shows: {1: 5, 4: -9}, watched: {7: -3, 8: 2}};
  assert.equal(ST.sameDoc(ST.merge(d, null), d), true);
  assert.equal(ST.sameDoc(ST.merge({watched: {9: 1}}, d), d), false);  // the device had a tick the account lacks
}

// ---- renew: a refetched record lands only on a show that is still there, keeping its current added time
{
  const S = ST.clean({shows: {1: show(1, {added: 77, name: 'Old'})}});
  const p = show(1, {name: 'New'}); delete p.added;  // pack() output has no added
  ST.renew(S, p);
  assert.deepEqual([S.shows[1].name, S.shows[1].added], ['New', 77]);
  S.shows[1].added = 88;                              // a sync changed it while the fetch was out
  ST.renew(S, show(1, {name: 'Newer', added: 5}));
  assert.deepEqual([S.shows[1].name, S.shows[1].added], ['Newer', 88]);
  ST.renew(S, show(2));                               // removed (or never here): stays out
  assert.equal(S.shows[2], undefined);
}

// ---- sw.js check(): the page's edits made while it runs survive, and a wiped or switched list gets nothing from it
{
  const aired = '2020-01-01T00:00:00Z';
  const tvEp = (id, n) => ({id, season: 1, number: n, name: 'E' + n, airstamp: aired});
  const tv = (id, name, eps) => ({id, name, status: 'Running', url: 'https://www.tvmaze.com/shows/' + id, _embedded: {episodes: eps}});
  const rec = (id, added, epIds) => ({id, name: 'Old ' + id, status: 'Running', url: '', eps: epIds.map((e, i) => ({id: e, s: 1, n: i + 1, t: 'E', a: aired})), fetched: 1, added});
  const file = f => readFileSync(new URL(f.replace(/\?.*/, ''), import.meta.url), 'utf8'); // core.js?v=2 -> core.js

  // One service worker run in its own context. `during(state)` returns the state the page writes while the check is fetching (or nothing).
  async function run(state, during) {
    const store = new Map(), handlers = {}, shown = [], KEY = 'http://x/state.json';
    const g = {
      Response, URL, location: {href: 'http://x/sw.js'}, setTimeout: f => setTimeout(f, 0),
      caches: {open: async () => ({match: async k => store.has(k) ? new Response(store.get(k)) : undefined,
        put: async (k, r) => { store.set(k, await r.text()); }, addAll: async () => {}}), keys: async () => [], delete: async () => true},
      registration: {showNotification: async (t, o) => { shown.push(o.body); }},
      clients: {}, addEventListener: (t, f) => { handlers[t] = f; },
    };
    g.self = g;
    vm.createContext(g);
    g.importScripts = f => vm.runInContext(file(f), g);
    vm.runInContext(file('sw.js'), g);
    store.set(KEY, JSON.stringify(state));
    let first = true;
    g.fetch = async url => {
      const id = +url.match(/shows\/(\d+)/)[1];
      if (first) { first = false; const s = during(JSON.parse(store.get(KEY))); if (s) store.set(KEY, JSON.stringify(s)); }
      return new Response(JSON.stringify(tv(id, 'New ' + id, id === 1 ? [tvEp(11, 1), tvEp(12, 2), tvEp(14, 3)] : [tvEp(21, 1)])));
    };
    let p; handlers.periodicsync({tag: 'check-episodes', waitUntil: x => { p = x; }}); await p;
    return {S: JSON.parse(store.get(KEY)), shown};
  }
  const base = () => ({v: 2, shows: {1: rec(1, 10, [11, 12]), 2: rec(2, 20, [21])}, watched: {11: 5}, notified: {11: 1, 12: 1, 21: 1},
    gone: {}, lastCheck: 0, saved: 1, owner: 'A'});

  // a) page ticks 12, removes show 2 and a sync changes show 1's added while the check runs
  {
    const {S, shown} = await run(base(), s => { s.watched[12] = 777; delete s.shows[2]; s.gone[2] = 50; s.shows[1].added = 99; s.saved = 2; return s; });
    assert.equal(S.watched[12], 777, 'tick made during the check survives');
    assert.equal(S.shows[2], undefined, 'show removed during the check stays removed');
    assert.equal(S.gone[2], 50);
    assert.equal(S.shows[1].name, 'New 1', 'refreshed record applied');
    assert.equal(S.shows[1].added, 99, 'current added kept');
    assert.equal(S.notified[14], 1, 'new episode marked notified');
    assert.ok(S.lastCheck > 0);
    assert.equal(S.owner, 'A');
    assert.deepEqual(shown, ['New 1 S01E03 "E3" is out.']);
  }
  // b) page signs out (blank list) while the check runs
  {
    const {S, shown} = await run(base(), () => ({v: 2, shows: {}, watched: {}, notified: {}, gone: {}, lastCheck: 0, saved: 3, owner: null}));
    assert.deepEqual([Object.keys(S.shows), S.owner, shown], [[], null, []], 'wiped list stays wiped, no alert');
  }
  // c) page signs in as another account (its own list, with show 1) while the check runs
  {
    const other = {v: 2, shows: {1: rec(1, 5, [11])}, watched: {}, notified: {}, gone: {}, lastCheck: 0, saved: 4, owner: 'B'};
    const {S, shown} = await run(base(), () => other);
    assert.deepEqual(S, other, "another account's list is left exactly as it is");
    assert.deepEqual(shown, []);
  }
  // d) nothing changes meanwhile
  {
    const {S, shown} = await run(base(), () => null);
    assert.deepEqual([S.shows[1].name, S.shows[1].added, S.shows[2].name, S.notified[14], shown.length], ['New 1', 10, 'New 2', 1, 1]);
  }
}

console.log('ok');
