import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
import { execFileSync } from 'node:child_process';
import { Encoder, dither } from '../../examples/shorts-player/codec.js';
import { mixFeed, tunedFeed, allowed, interests } from '../../examples/shorts-player/mix.js';
import { Taste, Recommender } from '../../examples/shorts-player/recommend.js';
import { looksForeign, inLanguage, commonsLanguages, base } from '../../examples/shorts-player/language.js';
import { fit, GlassesLink } from '../../examples/shorts-player/link.js';
import { CONTROL, DOWN, OPTION, STATE, UP, openMessage, frameMessage, stateMessage, captionMessage, marksMessage, message, parseUp } from '../../examples/shorts-player/protocol.js';
import { ShortsPlayer } from '../../examples/shorts-player/player.js';
import { ICONS } from '../../examples/shorts-player/icons.js';
import { commonsFeed, parseCommons, blueskyFeed, parseBluesky, peertubeFeed, parsePeertubeVideo, parsePexels, linksFeed } from '../../examples/shorts-player/feed.js';
import { Glasses, World, testPicture } from './shorts-player-host.mjs';

afterEach(() => Glasses.killAll());
const controls = list => list.map(parseUp).filter(m => m.op === UP.control).map(m => m.action);
const reports = list => list.map(parseUp).filter(m => m.op === UP.report);
// The picture as it stands on the display, in display pixels, 0 to 15.
function screenPixels(frame, { width, height, scale }) {
  const w = width * scale, h = height * scale, x0 = (600 - w) / 2 & ~3, y0 = (350 - h) >> 1, out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const px = x0 + x, b = frame[(y0 + y) * 300 + (px >> 1)]; out[y * w + x] = px & 1 ? b & 15 : b >> 4; }
  return out;
}
// The enlarged picture keeps 4 more bits until it is dithered.
const BAYER = [15, 143, 47, 175, 207, 79, 239, 111, 63, 191, 31, 159, 255, 127, 223, 95], sixteenths = (v, x, y) => (v * 15 + BAYER[(y & 3) * 4 + (x & 3)] * 16) >> 12;
// What the glasses must draw for a decoded picture: enlarged smoothly or by doubling, then dithered.
function drawn(rec, { width, height, scale }, smooth = true) {
  const w = width * scale, h = height * scale, out = new Uint8Array(w * h), clamp = (v, n) => Math.min(n - 1, Math.max(0, v)), at = (x, y) => rec[clamp(y, height) * width + clamp(x, width)];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const sx = x / scale | 0, sy = y / scale | 0, nx = sx + (x & 1 ? 1 : -1), ny = sy + (y & 1 ? 1 : -1);
out[y * w + x] = scale === 1 || !smooth ? dither(at(sx, sy), x, y)
      : sixteenths(9 * at(sx, sy) + 3 * at(nx, sy) + 3 * at(sx, ny) + at(nx, ny), x, y);
  }
  return out;
}
const send = (g, epoch, seq, f, size, due) => g.message(frameMessage(epoch, seq, { due: due + 0xFFFFF000, ...size, key: f.key, data: f.data }));

test('dither maps exact gray levels to themselves', () => { for (let v = 0; v < 16; v++) for (let i = 0; i < 16; i++) assert.equal(dither(v * 17, i & 3, i >> 2), v); });

for (const old of [false, true]) test(`every C-decoded pixel matches the encoder (${old ? 'older firmware' : 'Host extensions'})`, async () => {
  const g = new Glasses(...(old ? ['old'] : [])); assert.equal(await g.started, 0);
  let epoch = 0;
  for (const size of [{ width: 192, height: 344, scale: 1 }, { width: 96, height: 168, scale: 2 }, { width: 296, height: 168, scale: 2 }, { width: 296, height: 296, scale: 1 }]) {
    const enc = new Encoder(size.width, size.height); await g.message(openMessage(++epoch, { title: 'T', index: 1, total: 2 }));
    for (let i = 0; i < 14; i++) {
      const f = enc.encode(testPicture(size.width, size.height, i / 30, undefined, i > 8 ? 1 : 0), { key: i === 0, targetBytes: i % 3 ? 2500 : 9000 });
      const now = epoch * 2000 + i * 33;
      await send(g, epoch, i, f, size, now); await g.loop(now);
      assert.deepEqual(screenPixels(await g.frame(), size), drawn(enc.rec, size), `${size.width}x${size.height} frame ${i}`);
    }
  }
  const c = await g.counters(); assert.ok(c.heapPeak < 170000, `heap peak ${c.heapPeak}`);
  await g.command('X'); await g.close();
});

test('frames keep to their size, static pictures become sharp and then cost nothing', () => {
  const w = 192, h = 344, enc = new Encoder(w, h), sizes = [], error = (a, b) => { let d = 0; for (let i = 0; i < a.length; i++) d += (a[i] - b[i]) ** 2; return d / a.length; };
  for (let i = 0; i < 40; i++) sizes.push(enc.encode(testPicture(w, h, i / 30), { targetBytes: i ? 900 : 3600 }).data.length);
  assert.ok(sizes.slice(1).reduce((a, b) => a + b) / 39 < 950 && Math.max(...sizes.slice(1)) < 1300, `${sizes}`);
  const px = testPicture(w, h, 2, undefined, 1); let f, first; for (let i = 0; i < 60; i++) { f = enc.encode(px, { targetBytes: 900 }); assert.ok(f.data.length < 1300, `${f.data.length}`); if (i === 2) first = error(px, enc.rec); }
  assert.ok(error(px, enc.rec) < 40 && error(px, enc.rec) < first / 2, `${first} -> ${error(px, enc.rec)}`); assert.ok(f.still && f.data.length === 1);
});

test('small text becomes sharp although one finer step costs more than a frame may', () => {
  const w = 296, h = 168, px = new Uint8Array(w * h).fill(230), enc = new Encoder(w, h); let s = 5, f, d = 0; const rnd = n => (s = Math.imul(s ^ s >>> 13, 0x5bd1e995) + 12345 >>> 0) % n;
  for (let y = 6; y < h - 10; y += 11) for (let x = 6; x < w - 10; x += 7) if (rnd(6)) for (let k = 0; k < 14; k++) px[(y + rnd(8)) * w + x + rnd(5)] = 20;
  for (let i = 0; i < 36; i++) { f = enc.encode(px, { targetBytes: i ? 1200 : 5000 }); if (i) assert.ok(f.data.length < 1600, `${i}: ${f.data.length}`); }
  for (let i = 0; i < px.length; i++) d += (px[i] - enc.rec[i]) ** 2; assert.ok(d / px.length < 60, `${d / px.length}`);
});

test('a cut or changed frame is refused', async () => {
  const size = { width: 96, height: 168, scale: 2 }; let refused = 0;
  for (let k = 0; k < 12; k++) {
    const g = new Glasses(), enc = new Encoder(96, 168); await g.message(openMessage(1, {})); await send(g, 1, 0, enc.encode(testPicture(96, 168, 0), { targetBytes: 3000 }), size, 1000); await g.loop(1000);
    const f = enc.encode(testPicture(96, 168, 0.3), { targetBytes: 1500 }), data = k < 6 ? f.data.slice(0, f.data.length * (k + 2) / 9 | 0) : f.data.slice(); if (k >= 6) data[4 + k * 7] ^= 1 << (k & 7);
    await send(g, 1, 1, { ...f, data }, size, 1040); if (reports(await g.loop(1200)).at(-1).needKey) refused++; await g.command('X'); await g.close();
  }
  assert.ok(refused >= 11, `${refused} of 12`); // the check has 8 bits
});

test('slow glasses get smaller pictures, then fewer', async () => {
  const [quick, slow, slower] = await Promise.all([0, 30, 45].map(decodeMs => simulate({ kBps: 90, decodeMs, seconds: 8 })));
  assert.deepEqual([quick.quality, slow.quality, slower.quality], ['full', 'fast', 'fast']); assert.equal(slower.link.fps, 15);
});

test('glasses that decode too slowly get frames that take less work', async () => {
  const [fast, slow] = await Promise.all([200, 45].map(mips => simulate({ kBps: 90, mips, seconds: 14 })));
  assert.ok(fast.shownFps > 28, `${fast.shownFps}`); assert.ok(slow.shownFps > 23, `${slow.shownFps} fps, capacity ${slow.link.capacity / 1e6}`);
  assert.ok(slow.link.capacity < fast.link.capacity && slow.dropped === 0, `${slow.link.capacity} ${slow.dropped}`);
});

test('partial updates submit only the changed area', async () => {
  const g = new Glasses(), size = { width: 192, height: 344, scale: 1 }, enc = new Encoder(192, 344), px = testPicture(192, 344, 0);
  await g.message(openMessage(1, {})); await send(g, 1, 0, enc.encode(px, { targetBytes: 9000 }), size, 1000); await g.loop(1000);
  for (let i = 1; i < 12; i++) { await send(g, 1, i, enc.encode(px, { targetBytes: 9000 }), size, 1000 + i * 100); await g.loop(1000 + i * 100); }
  const before = await g.counters(); const changed = px.slice(); for (let y = 80; y < 88; y++) changed.fill(255, y * 192 + 40, y * 192 + 48);
  await send(g, 1, 12, enc.encode(changed, { targetBytes: 9000 }), size, 2500); await g.loop(2500);
  assert.ok((await g.counters()).dirtyPixels - before.dirtyPixels < 192 * 344 / 2); await g.command('X'); await g.close();
});

test('late frames are decoded but not shown; future frames wait', async () => {
  const g = new Glasses(), size = { width: 96, height: 168, scale: 2 }, enc = new Encoder(96, 168); await g.message(openMessage(1, {}));
  for (let i = 0; i < 6; i++) await send(g, 1, i, enc.encode(testPicture(96, 168, i / 30), { targetBytes: 1500 }), size, 100 + i * 33);
  await g.loop(90); const a = await g.counters(); assert.equal(a.presents, 0);
  await g.step(166); assert.equal((await g.counters()).presents, 1); // the first is clearly late, one picture per call
  await g.loop(1400); const r = reports(await g.loop(2500)).at(-1); assert.deepEqual([r.skipped, r.queueFrames, r.presented], [3, 0, 3]);
  assert.deepEqual(screenPixels(await g.frame(), size), drawn(enc.rec, size)); await g.command('X'); await g.close();
});

test('a lost or damaged frame asks for a key frame and never shows corruption', async () => {
  const g = new Glasses(), size = { width: 192, height: 344, scale: 1 }, enc = new Encoder(192, 344); await g.message(openMessage(1, {}));
  const next = (key = false, t = 0) => enc.encode(testPicture(192, 344, t), { key, targetBytes: 5000 });
  await send(g, 1, 0, next(true), size, 1000); await g.loop(1000); const good = await g.frame();
  next(false, 0.1); await send(g, 1, 2, next(false, 0.2), size, 1033); // sequence 1 is missing
  assert.equal(reports(await g.loop(2100)).at(-1).needKey, true); assert.deepEqual(await g.frame(), good);
  await send(g, 1, 3, next(true, 0.3), size, 2200); assert.equal(reports(await g.loop(3300)).at(-1).needKey, false);
  assert.deepEqual(screenPixels(await g.frame(), size), drawn(enc.rec, size)); await g.command('X'); await g.close();
});

test('malformed input never reads or writes out of bounds', async () => {
  let seed = 7; const rnd = n => (seed = Math.imul(seed ^ seed >>> 13, 0x5bd1e995) + 12345 >>> 0) % n;
  const g = new Glasses(), old = new Glasses('old'), size = { width: 96, height: 168, scale: 2 }, enc = new Encoder(96, 168);
  const key = enc.encode(testPicture(96, 168, 0), { key: true, targetBytes: 2500 }), delta = enc.encode(testPicture(96, 168, 0.2), { targetBytes: 2500 });
  const bodies = [key.data, delta.data];
  for (let i = 0; i < 700; i++) {
    const epoch = i + 1, due = i * 20 + 0xFFFFF000, list = [openMessage(epoch, { title: 'x'.repeat(rnd(140)) }), frameMessage(epoch, 0, { due, ...size, key: true, ...key })];
    const which = rnd(2), body = bodies[which].slice(); for (let k = rnd(5) + 1; k--;) body[rnd(rnd(2) ? body.length : 20)] = rnd(256);
    let m = frameMessage(epoch, 1, { due, ...size, key: which === 0, data: rnd(4) ? body : body.subarray(0, rnd(body.length) + 1) });
    if (rnd(3) === 0) for (let k = 3; k--;) m[1 + rnd(m.length - 1)] = rnd(256);
    if (rnd(5) === 0) m = m.subarray(0, rnd(m.length));
    list.push(m); if (rnd(4) === 0) { const r = Uint8Array.from({ length: rnd(40) + 1 }, () => rnd(256)); r[0] = 1; if (r.length > 1) r[1] = 1 + rnd(6); list.push(r); }
    for (const x of [g, old]) { for (const b of list) await x.message(b); await x.loop(i * 20); }
  }
  for (const x of [g, old]) { await x.command('X'); await x.close(); }
});

test('glasses button, ring and head gestures map to browse controls', async () => {
  const g = new Glasses(); await g.message(openMessage(1, { options: 3 })); await g.loop(1000);
  const c = await g.counters(); assert.equal(c.subscribed, 11); assert.equal(c.imu, 1);
  assert.deepEqual(controls(await g.button(1, 1)), [CONTROL.toggle]); assert.deepEqual(controls(await g.button(1, 2)), [CONTROL.next]); assert.deepEqual(controls(await g.button(1, 7)), [CONTROL.previous]);
  // One ring swipe arrives as several wheel steps and must browse once.
  assert.deepEqual(controls(await g.input(31, { phase: 3, source: 2, axis: 7, value: -1 })), [CONTROL.next]);
  await g.loop(1100); assert.deepEqual(controls(await g.input(31, { phase: 3, source: 2, axis: 7, value: -1 })), []);
  await g.loop(1500); assert.deepEqual(controls(await g.input(31, { phase: 3, source: 2, axis: 7, value: 2 })), [CONTROL.previous]);
  assert.deepEqual(await g.input(30, { phase: 3, source: 2, axis: 2, value: 40 }), []); // air mouse movement
  assert.deepEqual(controls(await g.input(10)), [CONTROL.toggle]); assert.deepEqual(controls(await g.input(10, { phase: 1 })), []);
  for (const [t, key, action] of [[2000, 48, CONTROL.next], [2500, 49, CONTROL.previous], [3000, 1, CONTROL.next], [3500, 0, CONTROL.previous], [4000, 8, CONTROL.next], [4001, 11, CONTROL.volumeUp]]) { await g.loop(t); assert.deepEqual(controls(await g.input(key)), [action], `key ${key}`); }
  await g.loop(5000); assert.deepEqual(controls(await g.up('G', Buffer.from([8]))), [CONTROL.next]);
  await g.message(openMessage(2, { options: 0 })); const d = await g.counters(); assert.deepEqual([d.subscribed, d.imu], [0, 0]);
  await g.loop(6000); assert.deepEqual(controls(await g.button(9, 6)), [CONTROL.next]); // cooked scroll fallback
  assert.deepEqual(controls(await g.button(10, 6)), [CONTROL.exit]); assert.equal((await g.counters()).exits, 1);
  assert.deepEqual(controls(await g.button(1, 1)), []); await g.command('X'); await g.close();
});

test('calls, suspension, disconnection, restart and low memory are safe', async () => {
  const g = new Glasses(), size = { width: 192, height: 344, scale: 1 }, enc = new Encoder(192, 344); await g.message(openMessage(1, {}));
  const push = (i, t) => send(g, 1, i, enc.encode(testPicture(192, 344, i / 30), { targetBytes: 4000 }), size, t);
  await push(0, 1000); await g.loop(1000); await g.command('C', Buffer.from([1])); await g.command('K'); const during = await g.frame();
  await push(1, 1100); await g.loop(1100); assert.deepEqual(await g.frame(), during); // call screen untouched
  await g.command('C', Buffer.from([0])); await g.loop(1200); assert.deepEqual(screenPixels(await g.frame(), size), drawn(enc.rec, size));
  assert.deepEqual(controls(await g.up('S')), [CONTROL.suspend]); await push(2, 1300); await g.loop(1300); assert.deepEqual(controls(await g.up('R')), [CONTROL.resume]);
  await g.up('N', Buffer.from([0])); await g.loop(1400); assert.ok((await g.screen()).some(o => o.text === 'Phone disconnected')); assert.equal((await g.up('N', Buffer.from([1]))).map(parseUp)[0].op, UP.info);
  await g.command('X'); assert.equal((await g.command('O')).find(r => r.kind === 4).data.readInt32LE(), 0); await g.command('X'); await g.close();
  const none = new Glasses(20000); assert.equal(await none.started, -4); await none.close();
  const small = new Glasses(120000); assert.equal(await small.started, 0); await small.message(openMessage(1, {}));
  const e2 = new Encoder(192, 344); await send(small, 1, 0, e2.encode(testPicture(192, 344, 0), { targetBytes: 4000 }), size, 1000);
  assert.equal(reports(await small.loop(1000)).at(-1).needKey, true); // refused, still running
  const s = { width: 96, height: 168, scale: 2 }, e3 = new Encoder(96, 168); await send(small, 1, 1, e3.encode(testPicture(96, 168, 0), { targetBytes: 4000 }), s, 1100); await small.loop(1100);
  assert.deepEqual(screenPixels(await small.frame(), s), drawn(e3.rec, s)); await small.command('X'); await small.close();
});

test('picture sizes keep the aspect ratio and fit the display', () => {
  for (const q of ['full', 'fast']) for (const a of [9 / 16, 9 / 20, 3 / 4, 1, 4 / 3, 16 / 9, 2.35]) {
    const { width: w, height: h, scale } = fit(a, q); assert.ok(w % 8 === 0 && h % 8 === 0 && w * scale <= 600 && h * scale <= 350 && w * h <= 88064, `${q} ${a}`);
    assert.ok(Math.abs(w / h / a - 1) < 0.09, `${q} ${a} -> ${w}x${h}`);
  }
  assert.deepEqual(fit(9 / 16, 'full'), { width: 192, height: 344, scale: 1 });
});

export async function simulate({ seconds = 12, fps = 30, decodeMs = 0, audioLag = 0, ...model }) {
  const world = new World(model), g = new Glasses(); await g.started; if (decodeMs) { const b = Buffer.alloc(4); b.writeUInt32LE(decodeMs); await g.command('D', b); }
  const link = new GlassesLink(world.attach(g), { now: () => world.time, setTimer: (f, ms) => world.every(ms, f), clearTimer: h => { h.on = false; } });
  link.audioLag = audioLag; await world.advance(1200); link.open({ title: 'sim' }); link.setState(STATE.playing); let n = 0, a, s;
  const frame = () => { const t = n++ / fps; if (link.ready()) { const geometry = link.geometry(9 / 16); link.sendFrame(testPicture(geometry.width, geometry.height, t, undefined, Math.floor(t / 4)), geometry, world.time); } world.at(world.time + 1000 / fps, frame); };
  frame(); await world.advance(3000); a = { ...link.report }; s = { ...link.stats }; model.during?.(world);
  await world.advance(seconds * 1000); const b = link.report, dt = (b.glassMs - a.glassMs >>> 0) / 1000;
  const result = { shownFps: (b.presented - a.presented) / dt, late: b.skipped - a.skipped, dropped: b.dropped - a.dropped, phoneSkips: link.stats.linkSkips - s.linkSkips, kBps: (link.stats.bytes - s.bytes) / seconds / 1000, delay: Math.round(link.delay), keys: link.stats.keys - s.keys, quality: link.quality, link, world };
  link.close(); await g.command('X'); await g.close(); return result;
}
test('simulated link: motion is kept as bandwidth falls', async () => {
  const [fast, slow] = await Promise.all([simulate({ kBps: 90 }), simulate({ kBps: 30 })]);
  const [distant, stalls] = await Promise.all([simulate({ kBps: 60, latency: 60 }), simulate({ kBps: 60, stallEvery: 40, stallMs: 150 })]);
  assert.ok(distant.shownFps > 28, `latency ${distant.shownFps}`); assert.ok(stalls.shownFps > 26 && stalls.link.rate > 25000, `stalls ${stalls.shownFps} at ${stalls.link.rate}`);
  assert.ok(fast.shownFps > 28, `fast ${fast.shownFps}`); assert.ok(slow.shownFps > 24, `slow ${slow.shownFps}`); assert.equal(fast.dropped + slow.dropped, 0);
});
test('a slow audio route delays the picture without overflowing the glasses', async () => {
  const r = await simulate({ kBps: 110, during: () => {}, audioLag: 450 });
  assert.equal(r.link.playout, 450); assert.ok(r.shownFps > 28, `${r.shownFps}`); assert.ok(r.dropped === 0 && r.link.budget <= 49152 * 600 / 450);
});
test('simulated link recovers after an outage', async () => {
  const r = await simulate({ kBps: 60, seconds: 10, during: w => { w.at(w.time + 1000, () => { w.down = true; }); w.at(w.time + 3000, () => { w.down = false; }); } });
  assert.ok(r.shownFps > 20, `${r.shownFps}`); assert.ok(r.keys >= 1);
});

test('a glasses clock that restarts or runs slow does not schedule frames far ahead', () => {
  let now = 0, receive, sent = []; const gm = { plugin: { onMessage: f => { receive = f; return () => {}; }, sendMessage: async (c, b) => { sent.push(b); } } };
  let tick; const link = new GlassesLink(gm, { now: () => now, setTimer: f => { tick = f; return 0; }, clearTimer() {} });
  const answer = (clock, rtt) => { const id = link.pingId, { bytes, view } = message(UP.pong, 0, id, 4); now += rtt; view.setUint32(8, clock, true); receive({ channel: 0x5357, data: bytes }); };
  const info = message(UP.info, 0, 0, 16).bytes; receive({ channel: 0x5357, data: info });
  answer(110000, 4); assert.ok(Math.abs(link.offset - 109998) < 1);
  now = 500; tick(); answer(0, 30); assert.ok(Math.abs(link.offset + 515) < 1, `restart: ${link.offset}`); // slower reply, but the only valid one
  for (let i = 1; i < 60; i++) { now += 500; tick(); if (link.pings.has(link.pingId)) answer(Math.round((now - 515) * 0.95), 6); else receive({ channel: 0x5357, data: info }); }
  assert.ok(Math.abs(link.offset - ((now - 515) * 0.95 - now)) < 130, 'follows a slow clock'); link.close();
});

test('a send refused because the glasses app closed stops the stream at once', async () => {
  let receive, gone = false, sends = 0; const seen = [], sent = [];
  const gm = { plugin: { onMessage: f => { receive = f; return () => {}; }, sendMessage: async (c, b) => { sends++; sent.push(b); if (gone) throw Object.assign(new Error('gone'), { code: gone }); } } };
  let tick, now = 0; const link = new GlassesLink(gm, { now: () => now, setTimer: f => { tick = f; return 0; }, clearTimer() {}, onStatus: s => seen.push(s) });
  const info = () => receive({ channel: 0x5357, data: message(UP.info, 0, 0, 16).bytes });
  info(); assert.deepEqual(seen, ['ready']); await settle(); assert.ok(sent.some(b => b[0] === openMessage(0, {})[0] && b[1] === openMessage(0, {})[1] && b[9] === STATE.idle), 'a reopened phone app clears an old video');
  gone = 'TIMEOUT'; link.setState(STATE.playing); await settle(); assert.equal(link.connected, true, 'a slow send is not a closed app');
  gone = 'DEVICE_DISCONNECTED'; link.setState(STATE.playing); await settle(); assert.deepEqual(seen, ['ready', 'lost']); assert.equal(link.ready(), false);
  const before = sends; now = 500; tick(); assert.equal(sends, before, 'no frames or pings in between'); now = 2500; tick(); await settle(); assert.ok(sends > before, 'keeps looking for the app');
  gone = false; info(); assert.deepEqual(seen, ['ready', 'lost', 'ready']); link.close();
});

test('the PeerTube feed keeps vertical videos with sound that the site shares', async () => {
  const entry = (host, uuid, more) => ({ url: `https://${host}/videos/watch/${uuid}`, uuid, duration: 20, aspectRatio: 0.5625, nsfw: false, ...more });
  const file = (id, url, more) => ({ resolution: { id }, fileUrl: url, size: 1e6, ...more });
  const video = (uuid, files, more) => ({ uuid, name: `Video &amp; ${uuid}`, duration: 20, url: 'https://x', account: { displayName: 'Ann' }, licence: { id: null, label: 'Unknown' }, files, ...more });
  const data = [entry('a.org', 'wide', { aspectRatio: 1.78 }), entry('a.org', 'good'), entry('a.org', 'adult', { nsfw: true }), entry('a.org', 'long', { duration: 600 }), entry('a.org', 'split'), entry('a.org', 'private'), entry('b.org', 'other'),
    ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(n => entry('down.org', `d${n}`))];
  const videos = { wide: video('wide', [file(720, 'https://a.org/wide.mp4')]), good: video('good', [file(1080, 'https://a.org/1080.mp4'), file(0, 'https://a.org/0.mp4', { hasAudio: false }), file(360, 'https://a.org/360.mp4'), file(144, 'https://a.org/144.mp4')]),
    split: video('split', [], { streamingPlaylists: [{ files: [file(480, 'https://a.org/s.mp4', { hasAudio: false }), file(0, 'https://a.org/s0.mp4', { hasAudio: true, hasVideo: false })] }] }),
    private: video('private', [file(480, 'https://a.org/private.mp4')]), other: video('other', [file(480, 'https://b.org/o.mp4')], { licence: { id: 1, label: 'Attribution' } }) };
  let down = 0; const asked = [];
  const fetchImpl = async (u, o = {}) => {
    asked.push(u); const url = new URL(u), ok = json => ({ ok: true, json: async () => json });
    if (url.host === 'sepiasearch.org') return ok({ total: data.length, data });
    if (url.host === 'down.org') { down++; throw new TypeError('down'); }
    if (o.method === 'HEAD') { if (u.includes('private')) throw new TypeError('CORS'); return ok({}); }
    return ok(videos[url.pathname.split('/').pop()]);
  };
  const feed = peertubeFeed('cat', { fetchImpl }), items = []; for (let i = 0; i < 4; i++) items.push(...await feed.more());
  assert.deepEqual(items.map(x => x.id).sort(), ['good', 'other', 'wide'].map(x => `peertube:${x}`)); assert.equal(items.at(-1).id, 'peertube:wide', 'wide videos come last');
  const good = items.find(x => x.id.endsWith('good')); assert.equal(good.sources[0].url, 'https://a.org/360.mp4'); assert.equal(good.title, 'Video & good'); assert.equal(good.credit, 'Ann · a.org');
  assert.ok(items.some(x => x.credit === 'Ann · b.org · Attribution')); assert.ok(down < 12, `a dead site is given up on (${down} requests)`);
  assert.match(asked[0], /nsfw=false/); assert.match(asked[0], /search=cat/); assert.ok(!asked.some(u => /adult|long/.test(u)));
  // Wide videos of the first page wait for the vertical ones of the second.
  const paged = peertubeFeed('cat', { fetchImpl: async (u, o = {}) => {
    const url = new URL(u), ok = json => ({ ok: true, json: async () => json }); if (o.method === 'HEAD') return ok({});
    if (url.host !== 'sepiasearch.org') { const id = url.pathname.split('/').pop(); return ok(video(id, [file(480, `https://a.org/${id}.mp4`)])); }
    const second = url.searchParams.get('start') === '100';
    return ok({ total: 103, data: second ? ['t1', 't2', 't3'].map(x => entry('a.org', x)) : [entry('a.org', 't0'), ...Array.from({ length: 99 }, (_, i) => entry('a.org', `w${i}`, { aspectRatio: 1.78 }))] });
  } }), order = []; for (let i = 0; i < 3; i++) order.push(...(await paged.more()).map(x => x.id.slice(9)));
  assert.deepEqual(order.slice(0, 4).sort(), ['t0', 't1', 't2', 't3']); assert.ok(order.length > 4 && order.slice(4).every(x => x[0] === 'w'));
  assert.equal(parsePeertubeVideo(video('x', [file(480, 'http://a.org/x.mp4')]), 'https://a.org'), null);
  assert.deepEqual(await peertubeFeed('zz', { fetchImpl: async () => ({ ok: true, json: async () => ({ total: 0, data: [] }) }) }).more(), []);
  await assert.rejects(peertubeFeed('zz', { fetchImpl: async () => ({ ok: false, status: 404 }) }).more(), /404/);
});

test('every video shape gets a picture size the glasses accept', () => {
  for (const quality of ['full', 'fast']) for (let aspect = 0.02; aspect < 30; aspect *= 1.001) {
    const { width, height, scale } = fit(aspect, quality), at = `${quality} ${aspect}`; new Encoder(width, height);
    assert.ok(width * scale <= 600 && height * scale <= 350, at); if (aspect > 0.4 && aspect < 2.4) assert.ok(Math.abs(width / height / aspect - 1) < 0.08, `${at}: ${width}x${height}`);
  }
});

test('the Bluesky feed leaves out labelled posts and finds each author\'s files', async () => {
  const post = (cid, more = {}, { size = 1e6, mimeType = 'video/mp4', width = 9, did = 'did:plc:ann' } = {}) => ({ uri: `at://${did}/app.bsky.feed.post/${cid}`, author: { did, handle: 'ann.example', displayName: 'Ann', labels: [] }, labels: [],
    record: { text: `Hello ${cid} https://x.y/z`, embed: { video: { mimeType, size } } }, embed: { cid, playlist: 'https://v/p.m3u8', aspectRatio: { width, height: 16 } }, ...more });
  const label = val => [{ val }], author = val => ({ author: { did: 'did:plc:ann', handle: 'ann.example', labels: label(val) } }), quoted = post('quoted');
  quoted.embed = { media: quoted.embed }; quoted.record.embed = { media: quoted.record.embed };
  const page = [post('wide', {}, { width: 30 }), post('a'), post('adult', { labels: label('porn') }), post('private', author('!no-unauthenticated')), post('huge', {}, { size: 9e7 }), post('mov', {}, { mimeType: 'video/quicktime' }), { ...post('photo'), embed: { images: [] } }, quoted, post('gone', {}, { did: 'did:plc:gone' })];
  assert.deepEqual(parseBluesky({ posts: page }).map(x => x.id.slice(8)), ['a', 'quoted', 'gone', 'wide']);
  const asked = []; let refuse = false;
  const fetchImpl = async u => {
    asked.push(u); const url = new URL(u), ok = json => ({ ok: true, json: async () => json });
    if (url.host === 'plc.directory') return url.pathname.endsWith('gone') ? { ok: false, status: 404 } : ok({ service: [{ id: '#atproto_pds', serviceEndpoint: 'https://pds.example' }] });
    if (u.includes('searchPostsV2')) return refuse ? { ok: false, status: 403 } : ok({ posts: page, cursor: 'never' });
    if (u.includes('getAuthorFeed')) return url.searchParams.get('actor') === 'nobody.bsky.social' ? { ok: false, status: 400 } : ok({ feed: [{ post: post('mine') }] });
    return ok(url.searchParams.get('cursor') ? { feed: [{ post: post('hot2') }] } : { feed: [{ post: post('hot1') }], cursor: 'c' });
  };
  const all = async feed => { const out = []; for (let i = 0; i < 5; i++) out.push(...await feed.more()); return out; }, ids = list => list.map(x => x.id.slice(8));
  const cat = await all(blueskyFeed('cat', { fetchImpl })); assert.deepEqual(ids(cat), ['a', 'quoted', 'wide']); assert.equal(cat[0].title, 'Hello a'); assert.equal(cat[0].credit, '@ann.example');
  assert.equal(cat[0].sources[0].url, 'https://pds.example/xrpc/com.atproto.sync.getBlob?did=did%3Aplc%3Aann&cid=a'); assert.equal(asked.filter(u => u.endsWith('ann')).length, 1, 'one directory lookup per author'); assert.ok(!asked.some(u => u.includes('never')), 'search is not paged');
  assert.deepEqual(ids(await all(blueskyFeed('', { fetchImpl }))), ['a', 'quoted', 'wide', 'hot1', 'hot2']);
  refuse = true; assert.deepEqual(ids(await all(blueskyFeed('', { fetchImpl }))), ['hot1', 'hot2']); await assert.rejects(blueskyFeed('cat', { fetchImpl }).more(), /403/);
  assert.deepEqual(ids(await all(blueskyFeed('@ann.example', { fetchImpl }))), ['mine']); await assert.rejects(blueskyFeed('@nobody', { fetchImpl }).more(), /no account named @nobody/);
});

test('the language filter uses labels first and then the wording', () => {
  for (const t of ['Bank pleite - ist mein Geld weg? (Tagesschau)', "Passage d'un TGV en Gare de Labenne", 'Cat a utilisé la psychologie inversée', 'Ensaio do Coral do Rosário para os festejos', 'Fiesta de La Candelaría de Pesé', '彼氏自慢 feat. ハニワ', '김고은 봄이 왔네요', 'Котик играет', 'So geht das mit dem Hund', 'Een kat die niet wil eten', 'Wie funktioniert das für uns?']) assert.ok(looksForeign(t, 'en'), t);
  for (const t of ['', 'catto', 'cat_reflex', 'To die for', 'Dog v.s. Robot', 'Meet Croissant: Source: www.reddit.com/r/das/de/der_und_die', 'The war was on in Berlin', 'Café Paris', 'Beyoncé live', 'A trip to Los Angeles and San Diego', 'Louche effect grapefruit-cello', "I've been waiting to hear from you... 📞", 'Cute Cat Compilation #1', 'VTA light rail arriving at Hamilton station', 'Vettisfossenvideo', 'Sushi 寿司 making at home', 'No es bueno, he said to me as we left']) assert.ok(!looksForeign(t, 'en'), t);
  assert.ok(looksForeign('How to feed your cat', 'de')); assert.ok(!looksForeign('Wie man die Katze füttert', 'de')); assert.ok(!looksForeign('猫の動画', 'ja')); assert.ok(looksForeign('猫の動画', 'zh')); assert.ok(looksForeign('How to feed your cat and dog', 'ja'));
  const item = (languages, title = 'x') => ({ title, languages });
  for (const [i, yes] of [[item(['en-US']), 1], [item(['de']), 0], [item(['de', 'en']), 1], [item(undefined), 1], [item(['zxx'], 'Katze mit dem Ball'), 1], [item(['en'], 'Das ist nicht mein Hund'), 0], [item(['de'], 'Video by Ann'), 0], [item(undefined, 'Video by José de la Cruz'), 1]]) assert.equal(inLanguage(i, 'en'), !!yes, JSON.stringify(i));
  assert.equal(base('nb-NO'), 'no'); assert.deepEqual(commonsLanguages('Cats|Videos in German', { en: 'x' }), ['de']); assert.deepEqual(commonsLanguages('Videos in Japan', { de: 'x', en: 'y', _type: 'lang' }), ['de']); assert.equal(commonsLanguages('Cats', 'plain'), undefined);
  assert.equal(allowed({ language: 'en' })({ title: 'x', credit: '', languages: ['de'] }), false); assert.equal(allowed({})({ title: 'x', credit: '', languages: ['de'] }), true);
});
test('adult labels are respected, and only those become optional', () => {
  const post = (cid, labels = [], authorLabels = []) => ({ uri: `at://x/p/${cid}`, labels: labels.map(val => ({ val })), author: { did: 'did:plc:x', handle: 'x.example', labels: authorLabels.map(val => ({ val })) }, embed: { cid, playlist: 'p', aspectRatio: { width: 9, height: 16 } }, record: { text: cid, embed: { video: { mimeType: 'video/mp4', size: 1e6 } } } });
  const json = { posts: [post('plain'), post('adult', ['porn']), post('graphic', ['graphic-media']), post('spam', ['spam']), post('both', ['porn', '!hide']), post('private', [], ['!no-unauthenticated'])] }, ids = on => parseBluesky(json, on).map(x => [x.id.slice(8), x.sensitive]);
  assert.deepEqual(ids(false), [['plain', false]]); assert.deepEqual(ids(true), [['plain', false], ['adult', true], ['graphic', true]]);
  const v = { uuid: 'u', nsfw: true, name: 'n', url: 'https://a.org/v', duration: 10, account: { name: 'a' }, files: [{ fileUrl: 'https://a.org/x.mp4', resolution: { id: 480 }, size: 1e6 }] };
  assert.equal(parsePeertubeVideo(v, 'https://a.org'), null); assert.equal(parsePeertubeVideo(v, 'https://a.org', true).sensitive, true);
});

const clip = (id, title = id, more = {}) => ({ id, title, credit: `${title} maker`, sources: [{ url: `https://example.org/${id}.mp4`, type: 'video/mp4' }], ...more });
const pages = (...list) => ({ name: 'x', more: async () => { const next = list.shift() ?? []; if (next instanceof Error) throw next; return next; } });
const drain = async (feed, calls = 12) => { const out = []; for (let i = 0; i < calls; i++) out.push(...await feed.more()); return out; };

test('content settings hide sensitive videos and chosen words', () => {
  const hides = (options, ...args) => !allowed(options)(clip('a:1', ...args));
  assert.ok(hides({}, 'cat', { sensitive: true })); assert.ok(hides({}, 'NSFW clip')); assert.ok(hides({}, 'Hot #porn')); assert.ok(hides({}, 'fun 18+')); assert.ok(!hides({}, 'Sussex and Essex')); assert.ok(!hides({}, 'cat'));
  assert.ok(!hides({ safe: false }, 'nsfw', { sensitive: true }));
  const hideWords = 'War, new york,\n c++ , 猫'; for (const t of ['The war.', 'WARS', 'In New York now', 'c++ tips', '黒猫です']) assert.ok(hides({ hideWords }, t), t);
  for (const t of ['warm', 'software', 'new yorker', '']) assert.ok(!hides({ hideWords }, t), t); assert.ok(!hides({ hideWords: ' , ,' }, 'anything'));
  assert.deepEqual(interests(' Cats, cats,,Bikes '), ['cats', 'bikes']);
});

test('my feed takes turns between sources and survives slow and broken ones', async () => {
  const never = { more: () => new Promise(() => {}) };
  const ids = (await drain(mixFeed([pages([clip('a1'), clip('a2')], [clip('a3')]), pages([clip('b1'), clip('b2')]), pages(new Error('down'), new Error('down'))], { grace: 20 }))).map(x => x.id);
  assert.deepEqual(ids.slice(0, 4), ['a1', 'b1', 'a2', 'b2']); assert.deepEqual([...ids].sort(), ['a1', 'a2', 'a3', 'b1', 'b2']);
  const started = performance.now(); assert.equal((await mixFeed([never, pages([clip('a1')])], { grace: 20 }).more())[0].id, 'a1'); assert.ok(performance.now() - started < 500);
  await assert.rejects(mixFeed([pages(new Error('offline'), new Error('offline'))]).more(), /offline/); assert.deepEqual(await mixFeed([pages()]).more(), []);
});

test('personalizing prefers what was watched but keeps showing other things', async () => {
  const taste = new Taste(); for (let i = 0; i < 4; i++) { taste.learn(clip('bluesky:1', 'Kitten plays piano'), 30, 40); taste.learn(clip('commons:2', 'Tractor engine repair'), 1, 40); }
  const liked = clip('x:1', 'My kitten sleeping'), disliked = clip('x:2', 'Tractor parade'), other = clip('x:3', 'Mountain lake');
  assert.ok(taste.score(liked) > taste.score(other)); assert.ok(taste.score(other) > taste.score(disliked));
  const pool = [disliked, other, ...Array.from({ length: 6 }, (_, i) => clip(`y:${i}`, `Kitten number${i}`))], first = new Recommender({ taste }).take(pool, 4);
  assert.ok(/Kitten/.test(first[0].title)); assert.ok(!/Kitten/.test(first[3].title), 'every fourth video is not chosen by taste'); assert.equal(pool.length, 4);
  const again = new Taste(JSON.parse(JSON.stringify(taste))); assert.ok(again.score(liked) > 0.5); assert.ok(new Taste(null).score(liked) === 0);
  for (let i = 0; i < 400; i++) taste.learn(clip(`z:${i}`, `word${i} thing${i}`), 30, 30); assert.ok(taste.weights.size <= 410);
  const all = Array.from({ length: 30 }, (_, i) => clip(`m:${i}`, i % 2 ? `Kitten ${i}` : `Tractor ${i}`)), got = await drain(tunedFeed(pages(all.slice(0, 9), all.slice(9, 20), all.slice(20)), { arrange: new Recommender({ taste: again }), allow: x => x.id !== 'm:3' }));
  assert.equal(got.length, 29, 'nothing is lost or repeated'); assert.equal(new Set(got.map(x => x.id)).size, 29);
});

test('the picture setting trades detail for motion', () => {
  let now = 0; const gm = { plugin: { onMessage: () => () => {}, sendMessage: async () => {} } }, link = new GlassesLink(gm, { now: () => now, setTimer: () => 0, clearTimer() {} });
  const at = (priority, rate) => { link.priority = priority; link.rate = rate; for (let i = 0; i < 4; i++) { now += 6000; link.geometry(0.5625); } return [link.quality, link.fps]; };
  assert.deepEqual(at('smooth', 150000), ['fast', 30]); assert.deepEqual(at('sharp', 12000), ['full', 15]); assert.deepEqual(at('sharp', 120000), ['full', 30]);
  assert.deepEqual(at('sharp', 12000), ['full', 15]); assert.deepEqual(at('auto', 120000), ['full', 30]); assert.deepEqual(at('auto', 20000), ['full', 30]); assert.deepEqual(at('auto', 9000), ['fast', 30]); link.close();
});

test('changed settings replace only the videos still to come', async () => {
  const watched = [], { player } = fakePlayer(); player.onWatched = (x, seconds) => watched.push([x.id, seconds]);
  await player.start(pages([clip('a'), clip('b'), clip('c'), clip('d'), clip('e'), clip('f')])); player.next(); player.video.currentTime = 7;
  await player.refeed(pages([clip('n1'), clip('n2')])); assert.equal(player.item.id, 'b'); assert.deepEqual(player.items.map(x => x.id), ['a', 'b', 'n1', 'n2']);
  player.next(); assert.equal(player.item.id, 'n1'); assert.deepEqual(watched, [['b', 7]]); player.video.currentTime = 5; player.previous(); assert.equal(watched.length, 1, 'going back is not an opinion');
  await player.refeed(pages([clip('z')]), () => false); assert.equal(player.item.id, 'z', 'a video that is now hidden stops'); player.close();
});

test('controls and title stay beside the video when chosen', async () => {
  const g = new Glasses(); let t = 0, epoch = 0;
  const show = async (options, size, state = STATE.playing) => {
    const enc = new Encoder(size.width, size.height); t += 100; await g.loop(t); await g.message(openMessage(++epoch, { title: 'Clip', credit: 'Ann', state, options }));
    for (let i = 0; i < 160; i++) { t += 33; await send(g, epoch, i, enc.encode(testPicture(size.width, size.height, t / 1000), { key: i === 0, targetBytes: 3000 }), size, t); await g.loop(t); }
    return g.screen();
  }, tall = { width: 192, height: 344, scale: 1 }, wide = { width: 296, height: 168, scale: 2 }, texts = s => s.map(o => o.text).filter(Boolean);
  let s = await show(0, tall); assert.deepEqual(texts(s), [], 'clean by default');
  s = await show(OPTION.controls, tall); for (const w of ['Pause', 'Press', 'Next', 'Press twice', 'Exit', 'Hold']) assert.ok(texts(s).includes(w), w); assert.ok(!texts(s).includes('Play') && !texts(s).includes('Clip')); checkLayout(s, 'controls while playing');
  await g.message(stateMessage(epoch, STATE.paused)); await g.loop(t += 20); s = await g.screen(); assert.ok(texts(s).includes('Play') && !texts(s).includes('Pause'));
  s = await show(OPTION.title, tall); assert.ok(texts(s).includes('Clip') && !texts(s).includes('Pause')); checkLayout(s, 'title while playing');
  s = await show(OPTION.title | OPTION.controls, wide); assert.deepEqual(texts(s), [], 'a wide video is not covered');
  await g.command('X'); await g.close();
});

test('the menu beside a paused video works with one button or a ring', async () => {
  const g = new Glasses(); let t = 0; const size = { width: 192, height: 344, scale: 1 }, enc = new Encoder(192, 344), texts = s => s.map(o => o.text).filter(Boolean), focus = s => { const f = s.filter(o => o.border).at(-1); return s.find(o => o.text && o.y >= f.y && o.y < f.y + f.h && o.x >= f.x)?.text; };
  await g.message(openMessage(1, { title: 'Clip', credit: 'Ann', options: OPTION.menu | OPTION.rawInput })); await send(g, 1, 0, enc.encode(testPicture(192, 344, 0), { key: true, targetBytes: 4000 }), size, 0); await g.loop(t += 20);
  assert.deepEqual(controls(await g.button(1, 2)), [CONTROL.next], 'browsing is unchanged while playing');
  await g.message(stateMessage(1, STATE.paused)); await g.loop(t += 20); let s = await g.screen(); for (const w of ['Play', 'Next video', 'Like', 'Save', 'Dislike', 'Not for me', 'Exit', 'Paused', 'Clip']) assert.ok(texts(s).includes(w), w);
  checkLayout(s, 'menu', { video: { x: 204, w: 192 } }); assert.equal(focus(s), 'Play');
  for (const [name, action] of [['Next video', CONTROL.next], ['Like', CONTROL.like], ['Save', CONTROL.save], ['Dislike', CONTROL.dislike], ['Not for me', CONTROL.hide]]) { assert.deepEqual(controls(await g.button(1, 2)), []); await g.loop(t += 20); assert.equal(focus(await g.screen()), name); assert.deepEqual(controls(await g.button(1, 1)), [action], name); }
  await g.message(marksMessage(1, { liked: true, saved: true })); await g.loop(t += 20); s = await g.screen(); assert.ok(texts(s).includes('Liked') && texts(s).includes('Saved'));
  // A ring moves both ways, and wraps around.
  const wheel = async value => { await g.loop(t += 200); assert.deepEqual(controls(await g.input(31, { phase: 3, source: 2, axis: 7, value })), []); await g.loop(t += 20); return focus(await g.screen()); };
  assert.equal(await wheel(-1), 'Exit'); assert.equal(await wheel(-1), 'Play'); assert.equal(await wheel(1), 'Exit'); assert.equal(await wheel(1), 'Not for me');
  await g.message(stateMessage(1, STATE.playing)); await g.loop(t += 20); assert.ok(!texts(await g.screen()).includes('Dislike')); await g.message(stateMessage(1, STATE.paused)); await g.loop(t += 20); assert.equal(focus(await g.screen()), 'Play', 'starts at the safe choice');
  assert.deepEqual(controls(await g.button(1, 1)), [CONTROL.toggle]); assert.deepEqual(controls(await g.button(1, 3)), [CONTROL.exit]); await g.command('X'); await g.close();
});

test('captions appear on time and never cover a tall video', async () => {
  const at = ms => ms + 0xFFFFF000, texts = s => s.map(o => o.text).filter(Boolean), long = 'It is really important to keep identifying two separate things';
  for (const [size, video] of [[{ width: 192, height: 344, scale: 1 }, { x: 204, w: 192 }], [{ width: 296, height: 168, scale: 2 }, null]]) for (const large of [false, true]) {
    const g = new Glasses(), enc = new Encoder(size.width, size.height); let t = 0, seq = 0; const words = large ? long.slice(0, video ? 38 : 60) : long;
    const frames = async n => { for (let i = 0; i < n; i++) { t += 33; await send(g, 1, seq, enc.encode(testPicture(size.width, size.height, t / 1000), { key: seq === 0, targetBytes: 4000 }), size, t); seq++; await g.loop(t); } };
    await g.message(openMessage(1, { title: 'Clip', credit: '', state: STATE.playing })); await frames(110); assert.deepEqual(texts(await g.screen()), []);
    await g.message(captionMessage(1, words, at(t + 200), large)); await g.message(captionMessage(1, 'Second', at(t + 900), large)); await g.message(captionMessage(1, '', at(t + 1500), large)); await g.message(captionMessage(9, 'Wrong video', at(t), large));
    await frames(3); assert.deepEqual(texts(await g.screen()), [], 'not early'); await frames(5); let s = await g.screen(); assert.deepEqual(texts(s), [words]); checkLayout(s, `caption ${large} ${size.width}`, { video });
    await frames(20); assert.deepEqual(texts(await g.screen()), ['Second']); await frames(22); assert.deepEqual(texts(await g.screen()), []); await frames(12);
    assert.deepEqual(screenPixels(await g.frame(), size), drawn(enc.rec, size), 'the whole picture is back'); await g.command('X'); await g.close();
  }
});

test('protocol truncates UTF-8 safely and rejects short messages', () => {
  const m = openMessage(1, { title: 'é'.repeat(100) }); assert.equal(m[14], 120); assert.equal(new TextDecoder('utf-8', { fatal: true }).decode(m.subarray(16, 136)).length, 60);
  assert.equal(parseUp(new Uint8Array(4)), null); assert.equal(parseUp(message(UP.report, 0, 0, 10).bytes), null); assert.equal(stateMessage(1, STATE.playing, 'a')[1], DOWN.state);
});

test('feeds keep only playable portrait videos and retry a busy server', async () => {
  const page = { pageid: 5, index: 1, title: 'File:A.webm', videoinfo: [{ width: 1080, height: 1920, duration: 12, descriptionurl: 'https://x', extmetadata: { Artist: { value: '<a href="x">Ann &amp; Bo</a>' }, LicenseShortName: { value: 'CC BY 4.0' } }, derivatives: [{ transcodekey: '480p.vp9.webm', src: 'https://u/a.webm', type: 'video/webm; codecs="vp9, opus"' }] }] };
  const wide = structuredClone(page); wide.videoinfo[0].width = 4000; const long = structuredClone(page); long.videoinfo[0].duration = 600;
  const json = { query: { pages: { 5: page, 6: wide, 7: long } }, continue: { gsroffset: 30, continue: 'gsroffset||' } };
  const items = parseCommons(json); assert.equal(items.length, 1); assert.equal(items[0].credit, 'Ann & Bo · CC BY 4.0');
  let calls = 0; const urls = [], feed = commonsFeed('cat', { fetchImpl: async u => { urls.push(u); return { ok: true, json: async () => calls++ ? json : { error: { code: 'cirrussearch-too-busy-error', info: 'busy' } } }; } });
  assert.equal((await feed.more()).length, 1); assert.equal(calls, 2); await feed.more(); assert.match(urls.at(-1), /gsroffset=30/);
  assert.equal(parsePexels({ videos: [{ id: 1, url: 'p', duration: 5, user: { name: 'Al' }, video_files: [{ file_type: 'video/mp4', height: 1920, link: 'b' }, { file_type: 'video/mp4', height: 640, link: 'a' }] }] })[0].sources[0].url, 'a');
  await assert.rejects(linksFeed('https://www.tiktok.com/@a/video/1').more(), /only allows its own player/); assert.equal((await linksFeed('https://e.org/a.mp4').more())[0].title, 'a.mp4');
});

// Every glasses screen: what it says, and that nothing is cut off, off the
// display, outside the palette or on top of a playing portrait video.
const has = (screen, text) => assert.ok(screen.some(o => o.text === text), `"${text}" in ${JSON.stringify(screen.map(o => o.text).filter(Boolean))}`);
const words = screen => screen.filter(o => o.kind === 'label').map(o => o.text);
function checkLayout(screen, where, { video, mayTruncate = [] } = {}) {
  for (const o of screen) {
    assert.ok(o.x >= 0 && o.y >= 0 && o.x + o.w <= 600 && o.y + o.h <= 350, `${where}: ${o.kind} "${o.text}" leaves the display`);
    assert.ok(o.kind === 'icon' || [0, 1, 4, 10, 15].includes(o.level), `${where}: level ${o.level}`);
    if (o.kind === 'label' && !mayTruncate.includes(o.text)) assert.ok(o.needW <= o.w && o.needH <= o.h, `${where}: "${o.text}" needs ${o.needW}x${o.needH}, has ${o.w}x${o.h}`);
    if (video && o.kind !== 'box') assert.ok(o.x + o.w <= video.x || o.x >= video.x + video.w, `${where}: "${o.text}" covers the video`);
  }
  const text = screen.filter(o => o.kind !== 'box');
  for (const [i, a] of text.entries()) for (const b of text.slice(i + 1)) assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, `${where}: "${a.text || a.icon}" overlaps "${b.text || b.icon}"`);
}
for (const old of [false, true]) test(`glasses screens are complete and tidy (${old ? 'older firmware, no icons' : 'current firmware'})`, async () => {
  const g = new Glasses(...(old ? ['old'] : [])), size = { width: 192, height: 344, scale: 1 }, video = { x: 204, w: 192 }; let t = 0;
  const step = async ms => { t += ms; await g.message(message(DOWN.ping, 0, 1).bytes); await g.loop(t); return g.screen(); };
  await g.loop(0); let s = await g.screen(); has(s, 'Start Source Shorts Player on your phone'); has(s, 'Hold to exit'); checkLayout(s, 'start'); assert.equal(s.some(o => o.kind === 'icon'), !old);
  await g.message(message(DOWN.hello, 0, 0).bytes); s = await step(20); has(s, 'Start a feed on your phone'); checkLayout(s, 'welcome');
  const long = 'An exceptionally long video title that nobody could read on the side of a lens', credit = 'Somebody With A Long Name · CC BY-SA 4.0', cut = { video, mayTruncate: [long, credit] };
  const enc = new Encoder(192, 344); let epoch = 0, seq = 0;
  const openVideo = (state = STATE.loading) => { seq = 0; return g.message(openMessage(++epoch, { title: long, credit, state })); };
  const picture = async key => { t += 33; await send(g, epoch, seq++, enc.encode(testPicture(192, 344, t / 1000), { key, targetBytes: 4000 }), size, t); await g.loop(t); };
  const state = (code, text) => g.message(stateMessage(epoch, code, text));
  await openVideo(); s = await step(20); has(s, 'Loading videos'); checkLayout(s, 'finding');
  await picture(true); await state(STATE.playing); s = await step(20); has(s, long); checkLayout(s, 'just started', cut); assert.ok(!words(s).includes('Loading videos'));
  assert.deepEqual(screenPixels(await g.frame(), size), drawn(enc.rec, size));
  s = await step(3100); assert.deepEqual(words(s), [], 'nothing but the video while playing'); assert.ok(!s.some(o => o.kind === 'icon'));
  await state(STATE.playing, 'First video'); s = await step(20); has(s, 'First video'); checkLayout(s, 'notice', cut); s = await step(1600); assert.deepEqual(words(s), []);
  await state(STATE.buffering); s = await step(100); assert.deepEqual(words(s), [], 'a short stall is not announced'); s = await step(700); assert.deepEqual(words(s), ['Buffering']); checkLayout(s, 'buffering', cut);
  // A press is shown as done only after the phone has answered.
  await state(STATE.playing); await step(20); await g.button(1, 1); s = await step(400); assert.deepEqual(words(s), []); s = await step(1000); assert.deepEqual(words(s), ['Waiting for phone']); checkLayout(s, 'waiting', cut);
  await state(STATE.paused); s = await step(20); for (const w of ['Paused', 'Play', 'Press', 'Next', 'Press twice', 'Exit', 'Hold']) has(s, w); checkLayout(s, 'paused', cut); assert.equal(s.filter(o => o.border).length, 1, 'one focused action');
  await state(STATE.paused, 'First video'); s = await step(20); has(s, 'First video'); has(s, 'Play'); checkLayout(s, 'paused notice', cut);
  // The next video keeps the last picture instead of flashing black.
  const before = await g.frame(); await openVideo(); s = await step(20); has(s, long); assert.deepEqual(await g.frame(), before); s = await step(800); has(s, 'Loading'); checkLayout(s, 'loading', cut);
  for (const [code, text, detail] of [[STATE.idle, 'Start a feed on your phone'], [STATE.empty, 'No videos found'], [STATE.failed, "Can't play videos", 'Check your connection. Press to try again.'], [STATE.end, "You're all caught up"], [STATE.blocked, 'Tap Play on your phone']]) {
    await state(code, detail); s = await step(20); has(s, text); if (detail) has(s, detail); has(s, 'Hold to exit'); checkLayout(s, text); assert.ok((await g.frame()).every(b => b === 0), `${text}: video removed`);
  }
  await state(STATE.playing); await picture(false); s = await step(20); assert.ok(!words(s).includes('Hold to exit'));
  t += 7000; await g.loop(t); s = await g.screen(); has(s, 'Phone not responding'); checkLayout(s, 'silent');
  await g.up('N', Buffer.from([0])); await g.loop(t += 20); s = await g.screen(); has(s, 'Phone disconnected'); checkLayout(s, 'disconnected');
  await g.command('X'); await g.close();
});

test('a wide video is never frozen or cut by its own status', async () => {
  const g = new Glasses(), size = { width: 296, height: 168, scale: 2 }, enc = new Encoder(296, 168); let t = 0, seq = 0;
  const picture = async key => { t += 33; await send(g, 1, seq++, enc.encode(testPicture(296, 168, t / 1000), { key, targetBytes: 6000 }), size, t); await g.loop(t); };
  await g.message(openMessage(1, { title: 'Wide', state: STATE.playing })); await picture(true); assert.deepEqual(words(await g.screen()), []);
  await g.button(1, 1); t += 1500; await g.message(message(DOWN.ping, 0, 1).bytes); await picture(false); assert.deepEqual(words(await g.screen()), []); assert.deepEqual(screenPixels(await g.frame(), size), drawn(enc.rec, size));
  await g.message(stateMessage(1, STATE.paused)); await g.loop(t += 20); const s = await g.screen(); has(s, 'Paused'); has(s, 'Press to play, hold to exit'); checkLayout(s, 'wide pause');
  await g.message(stateMessage(1, STATE.playing)); await picture(false); assert.deepEqual(words(await g.screen()), []); assert.deepEqual(screenPixels(await g.frame(), size), drawn(enc.rec, size));
  await g.message(stateMessage(1, STATE.paused)); await g.loop(t += 20); await g.up('N', Buffer.from([0])); await g.loop(t += 20); has(await g.screen(), 'Phone disconnected'); assert.ok((await g.frame()).every(b => b === 0), 'picture removed under a message');
  await g.command('X'); await g.close();
});

test('the phone calls a state confirmed only when the glasses report it, and repeats lost messages', async () => {
  const world = new World({ kBps: 60 }), g = new Glasses(); await g.started; const status = [];
  const gm = world.attach(g), link = new GlassesLink(gm, { now: () => world.time, onStatus: s => status.push(s), setTimer: (f, ms) => world.every(ms, f), clearTimer: h => { h.on = false; } });
  await world.advance(600); assert.equal(link.confirmed, false);
  link.open({ title: 'A' }); assert.equal(link.confirmed, false); await world.advance(300); assert.equal(link.confirmed, true); assert.equal(link.showing, false);
  world.down = true; link.setState(STATE.paused); await world.advance(300); assert.equal(link.confirmed, false); // lost on the way
  world.down = false; await world.advance(1500); assert.equal(link.confirmed, true); assert.equal(link.report.state, STATE.paused);
  world.down = true; link.open({ title: 'B' }); await world.advance(100); world.down = false; await world.advance(3500); assert.equal(link.report.epoch, link.epoch); assert.equal(link.confirmed, true);
  // Reopening the app on the glasses restores the video and its state.
  link.setState(STATE.paused); world.down = true; await g.command('X'); await world.advance(4500); assert.equal(status.at(-1), 'lost'); world.down = false; await g.command('O'); await world.advance(2500);
  assert.equal(status.at(-1), 'ready'); assert.equal(link.confirmed, true); assert.ok((await g.screen()).some(o => o.text === 'Ready to watch'));
  // Closed on the glasses: late replies do not count, a restart does, even if its first message is lost.
  link.onControl = a => { if (a === CONTROL.exit) link.exit(); }; world.uplink(await g.button(1, 3)); await world.advance(200); assert.equal(link.connected, false);
  world.down = true; await g.command('X'); await world.advance(2500); await g.command('O'); world.down = false; await world.advance(4000); assert.equal(link.confirmed, true);
  link.close(); await g.command('X'); await g.close();
});

// The player with stand-in video elements and link.
class FakeVideo extends EventTarget {
  paused = true; currentTime = 0; readyState = 4; src = ''; watching = true;
  setAttribute() {} removeAttribute() { this.src = ''; } getAttribute() { return this.src; } canPlayType() { return 'maybe'; } load() {} pause() { this.paused = true; }
  requestVideoFrameCallback() {}
  async play() { if (FakeVideo.refuse) throw Object.assign(new Error('gesture'), { name: 'NotAllowedError' }); this.paused = false; this.dispatchEvent(new Event('playing')); }
}
const settle = () => new Promise(r => setTimeout(r, 5));
function fakePlayer() {
  const sent = [], link = { playout: 200, open: (m, s) => sent.push(['open', m.title, s]), setState: (s, d) => sent.push(['state', s, d]) };
  const player = new ShortsPlayer({ link, videos: [new FakeVideo(), new FakeVideo()], AudioContextImpl: null, canvas: { getContext: () => ({}) } }); return { player, sent };
}
const list = (...ids) => { let done = false; return { name: 'Test', async more() { if (done) return []; done = true; return ids.map(id => ({ id, title: id, credit: '', sources: [{ url: id, type: '' }] })); } }; };
test('the player reports pause, first and last video, and starts again after the end', async t => {
  const { player, sent } = fakePlayer(); t.after(() => player.close());
  await player.start(list('a', 'b')); await settle(); assert.equal(player.code, STATE.playing); assert.equal(player.item.id, 'a');
  player.toggle(); assert.equal(player.code, STATE.paused); player.previous(); assert.deepEqual(sent.at(-1), ['state', STATE.paused, 'First video']); assert.equal(player.wanted, false);
  player.toggle(); await settle(); assert.equal(player.code, STATE.playing); player.next(); await settle(); assert.equal(player.item.id, 'b');
  player.next(); await settle(); assert.equal(player.code, STATE.end); assert.equal(player.wanted, false); const n = sent.length; player.next(); assert.equal(sent.length, n + 1, 'the glasses get an answer');
  player.previous(); await settle(); assert.deepEqual([player.item.id, player.code], ['b', STATE.playing]); player.next(); await settle(); player.toggle(); await settle(); assert.deepEqual([player.item.id, player.code], ['a', STATE.playing]);
});
test('the player explains empty feeds, lost connections and refused sound, and can retry', async t => {
  const { player } = fakePlayer(); t.after(() => { FakeVideo.refuse = false; player.close(); });
  await player.start(list()); assert.equal(player.code, STATE.empty);
  let online = false; const good = list('a', 'b'); await player.start({ name: 'Test', async more() { if (!online) throw new Error('Load failed'); return good.more(); } });
  assert.equal(player.code, STATE.failed); assert.equal(player.reason, 'Load failed'); assert.match(player.detail, /Press to try again/); online = true; player.toggle(); await settle(); assert.equal(player.code, STATE.playing);
  for (let i = 0; i < 4; i++) player.videos.forEach(v => v.dispatchEvent(new Event('error'))); await settle(); assert.equal(player.code, STATE.failed); player.toggle(); await settle(); assert.equal(player.code, STATE.playing);
  FakeVideo.refuse = true; player.show(0); await settle(); assert.equal(player.code, STATE.blocked); FakeVideo.refuse = false; player.toggle(); await settle(); assert.equal(player.code, STATE.playing);
});
test('phone icons share one grid and stroke', () => {
  for (const [name, path] of Object.entries(ICONS)) assert.ok(!/stroke-width|fill=/.test(path), name);
});

test('skipping quickly shows only the last video and gets more ready', async t => {
  const { player, sent } = fakePlayer(); t.after(() => player.close()); while (player.videos.length < 3) { player.videos.push(new FakeVideo()); player.loaded.push(null); }
  await player.start(list(...'abcdefghij')); await settle(); assert.equal(player.depth, 1);
  for (let i = 0; i < 6; i++) player.next(); await settle();
  assert.equal(player.item.id, 'g'); assert.equal(player.code, STATE.playing); assert.equal(player.videos.filter(v => !v.paused).length, 1, 'one video makes sound'); assert.ok(!player.video.paused); assert.equal(player.depth, 2, 'two ahead for someone who skips');
  assert.equal(sent.filter(x => x[0] === 'open').length, 8); player.previous(); await settle(); assert.equal(player.item.id, 'f'); assert.equal(player.videos.filter(v => !v.paused).length, 1);
  player.saver = true; assert.equal(player.depth, 1); player.setSpeed(1.5); assert.ok(player.videos.every(v => v.playbackRate === 1.5)); player.next(); await settle(); assert.equal(player.video.playbackRate, 1.5);
});

test('hiding a video moves on and removes its kind from what follows', async t => {
  const { player, sent } = fakePlayer(); t.after(() => player.close()); await player.start(list('a', 'b', 'c', 'd')); await settle(); player.pause();
  player.notice('Liked'); assert.deepEqual(sent.at(-1), ['state', STATE.paused, 'Liked']); assert.equal(player.wanted, false, 'a notice does not start the video');
  player.skip(x => !'ab'.includes(x.id)); await settle(); assert.equal(player.item.id, 'c'); assert.equal(player.code, STATE.playing); player.skip(x => x.id !== 'd'); assert.equal(player.item.id, 'c'); assert.deepEqual(player.items.map(x => x.id), ['a', 'c']);
  player.skip(() => false); await settle(); assert.notEqual(player.item?.id === 'c' && player.playing, true, 'the hidden video does not stay');
});

// SHORTS_SOAK=minutes makes this longer. Simulated time, not hardware evidence.
test('long sessions with constant skipping and lost connections stay healthy', async () => {
  const minutes = Number(process.env.SHORTS_SOAK ?? 0.7), world = new World({ kBps: 45, stallEvery: 60, stallMs: 120 }), g = new Glasses(); await g.started; const random = (n => () => (n = n * 16807 % 2147483647) / 2147483647)(11);
  const link = new GlassesLink(world.attach(g), { now: () => world.time, setTimer: (f, ms) => world.every(ms, f), clearTimer: h => { h.on = false; } }); await world.advance(1200); let n = 0, opened = 0, heap = 0;
  const open = () => { opened++; link.open({ title: `Video ${opened}`, index: opened, total: 0 }); link.setState(STATE.playing); }; open();
  const frame = () => { const t = n++ / 30; if (link.ready()) { const s = link.geometry([9 / 16, 1, 16 / 9][opened % 3]); link.sendFrame(testPicture(s.width, s.height, t, undefined, opened), s, world.time); if (n % 40 === 0) link.caption(`Caption ${n}`, world.time); } world.at(world.time + 1000 / 30, frame); }; frame();
  while (world.time < minutes * 60000) {
    await world.advance(200 + random() * 5000); const x = random();
    if (x < 0.7) open(); else if (x < 0.8) { link.setState(STATE.paused); await world.advance(1500); link.setState(STATE.playing); } else if (x < 0.9) { world.down = true; await world.advance(300 + random() * 5000); world.down = false; await world.advance(4000); }
    heap = Math.max(heap, (await g.counters()).heap);
  }
  open(); await world.advance(4000); assert.equal(link.report.epoch, link.epoch); assert.equal(link.showing, true, 'the newest video is on the glasses'); assert.ok(heap < 170 * 1024, `heap ${heap}`); assert.ok(link.inflight < 24);
  const a = link.report; await world.advance(3000); assert.ok(link.report.presented - a.presented > 70, `still ${(link.report.presented - a.presented) / 3} fps`); link.close(); await g.command('X'); await g.close();
});
