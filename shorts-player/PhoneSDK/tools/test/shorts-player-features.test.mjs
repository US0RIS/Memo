// Picture, framing, captions, recommendations, library, downloads and settings.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Picture } from '../../examples/shorts-player/picture.js';
import { Framing, thumbSize } from '../../examples/shorts-player/framing.js';
import { parseCaptions, pages, cueAt, pickTrack, transcribe, Captions } from '../../examples/shorts-player/captions.js';
import { Taste, Recommender, fingerprint, creatorKey } from '../../examples/shorts-player/recommend.js';
import { Library, LIMIT } from '../../examples/shorts-player/library.js';
import { Offline, mayDownload, network } from '../../examples/shorts-player/offline.js';
import { migrate, DEFAULTS } from '../../examples/shorts-player/settings.js';
import { creatorFeed } from '../../examples/shorts-player/feed.js';

const random = seed => () => (seed = seed * 16807 % 2147483647) / 2147483647;
const image = (w, h, fn) => { const d = new Uint8ClampedArray(w * h * 4); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const c = fn(x, y), i = (y * w + x) * 4; [d[i], d[i + 1], d[i + 2]] = Array.isArray(c) ? c : [c, c, c]; d[i + 3] = 255; } return d; };
const spread = l => { const s = [...l].sort((a, b) => a - b); return s[Math.floor(s.length * 0.95)] - s[Math.floor(s.length * 0.05)]; };
const run = (p, img, n, options, w = 96, h = 160) => { let out; for (let i = 0; i < n; i++) out = p.process(img, w, h, options); return Uint8Array.from(out); };

test('every look keeps order, limits and a flat black', () => {
  const ramp = image(96, 160, (x, y) => y * 255 / 159);
  for (const preset of ['natural', 'contrast', 'sharp', 'auto']) {
    const out = run(new Picture(), ramp, 8, { preset }), rows = Array.from({ length: 16 }, (_, r) => { let s = 0; for (let x = 0; x < 96; x++) s += out[(r * 10 + 5) * 96 + x]; return s / 96; });
    for (let i = 1; i < 16; i++) assert.ok(rows[i] > rows[i - 1] - 6, `${preset} keeps tones in order at ${i}: ${rows.map(Math.round)}`);
    assert.ok(rows[0] < 40 && rows[15] > 215, `${preset} uses the range`); assert.ok(run(new Picture(), image(96, 160, () => 0), 5, { preset }).every(v => v === 0), `${preset}: black stays unlit`);
  }
});

test('dark scenes become visible and high contrast separates more than natural', () => {
  const dark = image(96, 160, (x, y) => 18 + (x >> 4) * 4 + (y >> 5) * 5), was = spread(dark.filter((_, i) => i % 4 === 0)), get = preset => spread(run(new Picture(), dark, 12, { preset }));
  const natural = get('natural'), contrast = get('contrast'); assert.ok(natural > was, `${natural} > ${was}`); assert.ok(contrast > natural * 1.2, `${contrast} > ${natural}`);
});

test('a bright subject on black does not light up the noise around it', () => {
  const r = random(5), img = image(96, 160, (x, y) => (x - 48) ** 2 + (y - 80) ** 2 < 200 ? 200 : 2 + r() * 8);
  for (const preset of ['natural', 'contrast', 'sharp', 'auto']) { const out = run(new Picture(), img, 6, { preset }); let lit = 0, n = 0; for (let y = 0; y < 50; y++) for (let x = 0; x < 96; x++) { n++; if (out[y * 96 + x] > 8) lit++; } assert.ok(lit / n < 0.01, `${preset}: ${(100 * lit / n).toFixed(1)}% lit`); assert.ok(out[80 * 96 + 48] > 190, preset); }
});

test('a still picture with noise settles, and scene cuts are found', () => {
  for (const preset of ['natural', 'contrast', 'sharp', 'auto']) {
    const p = new Picture(), r = random(7), scene = k => image(96, 160, (x, y) => 90 + 60 * Math.sin((x + k * 40) / 17) * Math.cos(y / 23) + (r() - 0.5) * 10); let before, change = 0, plain = 0, last;
    for (let i = 0; i < 30; i++) { const img = scene(0), out = Uint8Array.from(p.process(img, 96, 160, { preset })); if (i > 15) { for (let j = 0; j < out.length; j++) { change += Math.abs(out[j] - before[j]); plain += Math.abs(img[j * 4] - last[j * 4]); } } before = out; last = img; assert.equal(p.cut, i === 0, `${preset} frame ${i}`); }
    assert.ok(change < plain * 1.35, `${preset} flicker ${(change / plain).toFixed(2)}`);
    p.process(image(96, 160, (x, y) => (x + y) % 40 < 20 ? 230 : 20), 96, 160, { preset }); assert.equal(p.cut, true, `${preset} sees the cut`);
  }
});

test('a brightening scene never jumps', () => {
  const p = new Picture(); let last = null, most = 0;
  for (let i = 0; i < 60; i++) { const out = p.process(image(64, 96, (x, y) => 40 + i + (x + y) / 4), 64, 96, { preset: 'auto' }), mean = out.reduce((a, b) => a + b) / out.length; if (last !== null) most = Math.max(most, Math.abs(mean - last)); last = mean; }
  assert.ok(most < 14, `largest step ${most}`);
});

test('exposure favours a face in a bright scene', () => {
  const img = image(96, 160, (x, y) => (x - 48) ** 2 + (y - 60) ** 2 < 400 ? 45 + (x + y) % 12 : 215), mean = o => { let s = 0, n = 0; for (let y = 50; y < 70; y++) for (let x = 38; x < 58; x++) { s += o[y * 96 + x]; n++; } return s / n; };
  const without = mean(run(new Picture(), img, 15, { preset: 'auto' })), withFace = mean(run(new Picture(), img, 15, { preset: 'auto', face: { x: 0.29, y: 0.25, w: 0.42, h: 0.25 } }));
  assert.ok(withFace >= without, `${withFace} >= ${without}`);
});

const SKIN = [205, 150, 120];
const personAt = (cx, r) => { const { w, h } = thumbSize(16 / 9), n = random(3); return { w, h, img: image(w, h, (x, y) => ((x / w - cx) * 1.8) ** 2 + (y / h - 0.4) ** 2 < 0.03 ? SKIN.map(c => c + (n() - 0.5) * 24) : [40, 70, 110 + (y & 7)]) }; };
test('smart crop follows a person smoothly and stays inside the picture', () => {
  const f = new Framing(); f.mode = 'smart'; let t = 0, view, last; const steps = [];
  const watch = (cx, seconds, cut) => { for (let i = 0; i < seconds * 30; i++, t += 1 / 30) { if (i % 6 === 0) { const p = personAt(cx); f.look(p.img, p.w, p.h, { cut: cut && i === 0 }); } view = f.crop(16 / 9, t); assert.ok(view.x >= -1e-6 && view.y >= -1e-6 && view.x + view.w <= 1 + 1e-6 && view.y + view.h <= 1 + 1e-6, JSON.stringify(view)); if (last && !(cut && i === 0)) steps.push(Math.abs(view.x - last.x)); last = view; } };
  watch(0.25, 3, true); assert.ok(view.w < 0.95, 'crops'); assert.ok(view.x <= 0.25 && view.x + view.w >= 0.25, `person at the left is visible: ${JSON.stringify(view)}`); const left = view.x;
  watch(0.75, 4, false); assert.ok(view.x > left + 0.05, 'followed to the right'); assert.ok(view.x + view.w > 0.75); assert.ok(Math.max(...steps) < 0.04, `no abrupt movement: ${Math.max(...steps)}`);
});

test('whole picture stays whole, fill is centred, nothing found stays calm', () => {
  const f = new Framing(); assert.deepEqual(f.crop(16 / 9, 0), { x: 0, y: 0, w: 1, h: 1 });
  f.mode = 'fill'; f.reset(); const v = f.crop(16 / 9, 0); assert.ok(v.w < 1 && Math.abs(v.x + v.w / 2 - 0.5) < 1e-6);
  f.mode = 'smart'; f.reset(); const { w, h } = thumbSize(16 / 9); f.look(image(w, h, () => 80), w, h, { cut: true }); const s = f.crop(16 / 9, 0); assert.ok(Math.abs(s.x + s.w / 2 - 0.5) < 0.02, 'no subject: the middle');
});

test('captions of real-world shapes are read', () => {
  const vtt = 'WEBVTT FILE\r\n\r\nNOTE made by hand\r\n\r\n1\r\n00:01.000 --> 00:02.500 align:start\r\n<v Ann>Hello &amp; <i>welcome</i>\r\nto this\r\n\r\n2\r\n01:00:03.000 --> 01:00:04.000\r\nLater\r\n';
  assert.deepEqual(parseCaptions(vtt), [{ start: 1, end: 2.5, text: 'Hello & welcome to this' }, { start: 3603, end: 3604, text: 'Later' }]);
  assert.deepEqual(parseCaptions('1\n00:00:01,000 --> 00:00:02,000\nSRT\n'), [{ start: 1, end: 2, text: 'SRT' }]);
  for (const bad of ['', null, '<html>404</html>', 'WEBVTT\n\nx --> y\nz', '00:05.000 --> 00:01.000\nbackwards', '-->']) assert.deepEqual(parseCaptions(bad), []);
  const long = pages([{ start: 0, end: 10, text: 'one two three four five six seven eight nine ten' }], 18); assert.ok(long.length > 2 && long.every(p => p.text.length <= 18)); assert.equal(long.at(-1).end, 10); assert.equal(long.map(p => p.text).join(' '), 'one two three four five six seven eight nine ten');
  assert.ok(pages([{ start: 0, end: 1, text: '字'.repeat(50) }], 20).every(p => p.text.length <= 20));
  const cues = [{ start: 1, end: 2, text: 'a' }, { start: 3, end: 4, text: 'b' }]; assert.deepEqual([0, 1, 2, 3.5, 9].map(t => cueAt(cues, t)?.text), [undefined, 'a', undefined, 'b', undefined]);
  assert.equal(pickTrack([{ url: 'https://a/1', language: 'en', automatic: true }, { url: 'https://a/2', language: 'en-US' }, { url: 'https://a/3', language: 'de' }], 'en').url, 'https://a/2'); assert.equal(pickTrack([{ url: 'http://a', language: 'en' }], 'en'), null);
});

test('caption files fail quietly and the service is only used when set up', async () => {
  const calls = [], reply = (body, status = 200, headers = {}) => new Response(body, { status, headers }), VTT = 'WEBVTT\n\n00:01.000 --> 00:02.000\nHi';
  const fetchImpl = async (url, init) => { calls.push([url, init]); if (url.includes('service')) { assert.equal(init.headers.Authorization, 'Bearer k'); assert.equal(init.body.get('model'), 'm'); assert.equal(init.body.get('language'), 'en'); assert.ok(init.body.get('file').size); return reply(VTT); } if (url.includes('list')) return reply(JSON.stringify({ data: [{ language: { id: 'en' }, captionPath: '/c.vtt' }] })); if (url.includes('/c.vtt')) return reply(VTT); if (url.includes('.mp4')) return reply('video', 200, { 'content-type': 'video/mp4' }); throw new TypeError('blocked by CORS'); };
  const c = new Captions({ fetchImpl }), item = x => ({ id: 'a:1', sources: [{ url: 'https://v/1.mp4' }], ...x });
  assert.equal((await c.load(item({ captionList: 'https://site/list' }))).length, 1); assert.equal(calls.at(-1)[0], 'https://site/c.vtt');
  const n = calls.length; assert.equal(await c.load(item({ id: 'a:2', captions: [{ url: 'https://dead/x', language: 'en' }] })), null); assert.ok(!calls.slice(n).some(([u]) => u.includes('mp4')), 'nothing is uploaded without a service');
  c.service = { url: 'https://service/v1', key: 'k', model: 'm' }; assert.equal((await c.load(item({ id: 'a:3' })))[0].text, 'Hi'); assert.ok((await c.text(item({ id: 'a:4', captionList: 'https://site/list' }))).startsWith('WEBVTT'));
  const before = calls.length; assert.equal(await c.text(item({ id: 'a:5' })), ''); assert.equal(calls.length, before, 'keeping a video never uses the service');
  await assert.rejects(transcribe(item(), { url: 'http://plain.example/v1' }, { fetchImpl }), /https/);
});

const clip = (n, x = {}) => ({ id: `commons:${n}`, title: `Clip ${n}`, credit: 'Ann · CC0', duration: 20, sources: [{ url: `https://v/${n}` }], ...x });
test('recommendations follow what was said, stay varied and explain themselves', () => {
  const taste = new Taste(), by = (n, who, title, x) => clip(n, { creator: { key: `commons:${who}`, name: who }, title, ...x });
  taste.react(by('l1', 'Bea', 'Mountain railway journey'), 'like'); taste.react(by('l2', 'Cy', 'Loud prank compilation'), 'dislike');
  assert.ok(taste.score(by('x', 'Bea', 'Railway bridge')) > 1); assert.ok(taste.score(by('y', 'Cy', 'Another prank')) < -1);
  const pool = [by(0, 'Cy', 'New prank'), ...Array.from({ length: 8 }, (_, i) => by(i + 1, 'Bea', `Railway number${i}`)), ...Array.from({ length: 8 }, (_, i) => by(i + 20, `P${i}`, `Subject${i} thing${i}`))];
  const got = new Recommender({ taste }).take(pool, 10); assert.equal(creatorKey(got[0]), 'commons:Bea'); assert.match(got[0].why, /Bea|railway/);
  assert.ok(new Set(got.map(creatorKey)).size >= 4, 'not one person after another'); assert.ok(got.every(x => x.why)); assert.ok(!got.slice(0, 3).some(x => /prank/.test(x.title)));
  const r = new Recommender({ now: () => Date.parse('2026-12-26') }); assert.equal(r.take([clip(1, { published: '2020-01-01' }), clip(2, { title: 'Quite other', published: '2026-12-25' })], 1)[0].id, 'commons:2', 'newer first when nothing else is known');
  const same = [clip(5, { title: 'Sunrise over Lisbon harbour' }), clip(6, { id: 'bluesky:9', title: 'sunrise over LISBON harbour!' })]; assert.equal(fingerprint(same[0]), fingerprint(same[1])); assert.equal(new Recommender().take(same, 2).length, 1, 'the same video once');
  assert.ok(new Recommender({ seen: x => x.id === 'commons:7' ? 4 : 0 }).take([clip(7, { title: 'Alpha' }), clip(8, { title: 'Beta' })], 1)[0].id === 'commons:8');
});

test('the library survives damaged data, limits and restarts', () => {
  for (const bad of [null, 5, 'x', [], { liked: 3, saved: [null, { id: 1 }, { id: 'a', title: 'a', credit: 'a', sources: [{}] }], history: [{ at: 1 }], follows: [], blocked: 'no', feeds: [{}] }]) { const l = new Library(bad); assert.deepEqual([l.data.liked, l.data.saved, l.data.history, l.data.follows, l.data.feeds], [[], [], [], {}, []]); l.like(clip(1)); }
  let now = 1000, saved; const l = new Library(null, { onChange: d => { saved = JSON.parse(JSON.stringify(d)); }, now: () => now });
  assert.equal(l.like(clip(1)), true); assert.equal(l.like(clip(1)), false); l.save(clip(2)); l.watched(clip(3), 5, 20); now += 10; assert.equal(l.watched(clip(3), 2, 20), true); assert.deepEqual([l.data.history.length, l.data.history[0].part, l.data.history[0].times], [1, 0.25, 2]);
  assert.ok(l.seen(clip(3)) > 0 && l.seen(clip(4)) === 0); l.follow(clip(5)); assert.ok(l.follows(clip(6)), 'same credit, same person'); l.block(clip(5)); assert.ok(!l.follows(clip(5)) && !l.allows(clip(6))); l.unblock(creatorKey(clip(5))); l.hide(clip(6)); assert.ok(l.allows(clip(5)) && !l.allows(clip(6)));
  const f = l.addFeed({ name: '  Trains ', source: 'mix', topic: 'trains', sources: ['mixCommons'] }); assert.equal(f.name, 'Trains'); for (let i = 0; i < 400; i++) l.watched(clip(`h${i}`), 1, 2); assert.equal(l.data.history.length, LIMIT.history);
  const again = new Library(saved); assert.deepEqual(again.data, JSON.parse(JSON.stringify(l.data)));
});

const memory = () => { const info = new Map(), data = new Map(); return { info, data, list: async () => [...info.values()].map(x => ({ ...x })), read: async id => data.get(id), write: async (i, b) => { if (data.full && b) throw Object.assign(new Error(), { name: 'QuotaExceededError' }); info.set(i.id, i); if (b) data.set(i.id, b); }, remove: async id => { info.delete(id); data.delete(id); } }; };
test('downloads respect permission, space and broken connections', async () => {
  assert.equal(mayDownload(clip(1)).ok, false); assert.equal(mayDownload(clip(1, { download: true })).ok, true); assert.match(mayDownload(clip(1, { id: 'bluesky:1' })).reason, /Bluesky/);
  assert.deepEqual([undefined, { type: 'wifi' }, { type: 'cellular' }].map(x => network(x ?? {})), ['unknown', 'wifi', 'cellular']);
  let now = 0, mode = 'ok'; const db = memory(), body = n => new Uint8Array(n).fill(7);
  const o = new Offline({ database: db, now: () => ++now, limit: 250, fetchImpl: async (url, { signal }) => { signal.throwIfAborted(); if (mode === 'offline') throw new TypeError('x'); if (mode === '403') return new Response('', { status: 403 }); if (mode === 'short') return new Response(body(50), { headers: { 'content-length': '100' } }); if (mode === 'big') return new Response(body(400)); return new Response(body(100), { headers: { 'content-length': '100', 'content-type': 'video/mp4' } }); } });
  const get = n => o.download(clip(n, { download: true }), { captionText: 'WEBVTT' });
  await get(1); await get(2); assert.equal(o.used, 200); assert.equal(o.entries[0].item.credit, 'Ann · CC0', 'credit is kept');
  const created = URL.createObjectURL; URL.createObjectURL = () => 'blob:x'; const played = await o.feed('commons:1').more(); URL.createObjectURL = created; assert.deepEqual([played[0].id, played[0].local, played[0].captionText], ['commons:1', true, 'WEBVTT']);
  o.touch('commons:1'); await o.refresh(); await get(3); assert.deepEqual(o.entries.map(e => e.id).sort(), ['commons:1', 'commons:3'], 'the least recently played one made room');
  for (const [m, text] of [['offline', /connection/], ['403', /403/], ['short', /incomplete/], ['big', /limit/]]) { mode = m; await assert.rejects(get(4), text); assert.equal(o.state(clip(4)), 'failed'); assert.equal(o.active.size, 0); }
  mode = 'ok'; db.data.full = true; await assert.rejects(get(5), /space/); db.data.full = false; await assert.rejects(o.download(clip(6)), /not allowed/);
  const p = get(7); while (!o.active.size) await Promise.resolve(); o.cancel('commons:7'); await p; assert.ok(!o.has('commons:7')); await o.setLimit(100); assert.ok(o.used <= 100); await o.clear(); assert.equal(o.used, 0);
  const none = new Offline({ database: { list: async () => { throw new Error('blocked'); } } }); await none.ready; assert.equal(none.available, false); await assert.rejects(none.download(clip(1, { download: true })), /does not let/);
});

test('settings of the first version are kept and wrong values are repaired', () => {
  const old = migrate({ source: 'bluesky', topic: 'cats', offset: 60, safe: false, picture: 'sharp', sideControls: true }); assert.deepEqual([old.source, old.topic, old.offset, old.safe, old.picture, old.sideControls, old.look, old.framing, old.welcomed], ['bluesky', 'cats', 60, false, 'sharp', true, 'auto', 'fit', true]);
  assert.deepEqual(migrate(null), DEFAULTS); assert.equal(migrate(undefined).safe, true); const bad = migrate({ version: 2, speed: 1.5, look: 'x', safe: 'no', offsets: { a: 'b', commons: 40 }, offset: 9999, topic: null }); assert.deepEqual([bad.speed, bad.look, bad.safe, bad.offsets, bad.offset, bad.topic, bad.welcomed], ['1.5', 'auto', true, { commons: 40 }, 400, '', false]);
  migrate(null).offsets.x = 1; assert.deepEqual(DEFAULTS.offsets, {}, 'defaults are never changed');
});

test('a followed person has a feed of their own', async () => {
  const urls = [], fetchImpl = async url => { urls.push(String(url)); return new Response(JSON.stringify({ total: 0, data: [], feed: [], query: { pages: [] } })); };
  assert.deepEqual(await creatorFeed('peertube:ann@tube.example', 'Ann', { fetchImpl }).more(), []); assert.match(urls[0], /^https:\/\/tube\.example\/api\/v1\/accounts\/ann\/videos\?/);
  assert.deepEqual(await creatorFeed('peertube:ann@evil/../x', 'Ann', { fetchImpl }).more(), []); assert.equal(urls.length, 1, 'no request to a malformed address'); assert.equal(creatorFeed('pexels:3', 'Al'), null);
  await creatorFeed('bluesky:did:plc:abc', '@a', { fetchImpl }).more(); assert.match(decodeURIComponent(urls.at(-1)), /did:plc:abc/);
});
