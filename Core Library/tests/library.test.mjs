// node --test "Core Library/tests/"      GM_SDK=/path/to/plugin-open-platform adds the glasses tests.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, appendFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { message, parse, utf8, nextEpoch } from '../phone/transport/message.js';
import { ClockSync } from '../phone/transport/clock.js';
import { RateControl, LIMITS } from '../phone/transport/rate.js';
import { Outbox } from '../phone/transport/outbox.js';
import { Encoder, dither } from '../phone/compression/video.js';
import { encodeStrip } from '../phone/compression/strip.js';
import { clearBackground, pack4, toLevels } from '../phone/image/still.js';
import { ICONS, svg } from '../phone/ui/icons.js';
import { Meter, Timings } from '../phone/diagnostics/stats.js';
import { compare, roundTrips, runReport, throughput } from '../phone/diagnostics/benchmark.js';
import { Glasses, SDK, home } from './host.mjs';
const native = { skip: SDK ? false : 'set GM_SDK to the SDK folder to run the glasses tests' };
const tick = () => new Promise(r => setImmediate(r));
after(() => Glasses.killAll());

test('messages survive the round trip and rubbish is refused', () => {
  const m = parse(message(7, 65535, 4000000000, Uint8Array.of(1, 2)).bytes);
  assert.deepEqual([m.op, m.epoch, m.sequence, m.size, ...m.body], [7, 65535, 4000000000, 2, 1, 2]);
  for (const bad of [null, new Uint8Array(7), new Uint8Array(8)]) assert.equal(parse(bad), null);
  assert.equal(nextEpoch(65535), 1); assert.equal(new TextDecoder().decode(utf8('aé€', 5)), 'aé');
});

test('the clock is found despite jitter and again after a restart', () => {
  let t = 1000; const c = new ClockSync({ now: () => t }); let remote = 50000;
  const ping = (out, back) => { const id = c.start(); t += out; const r = t + remote; t += back; assert.ok(c.finish(id, r)); };
  for (const [a, b] of [[60, 20], [10, 11], [30, 90]]) ping(a, b);
  assert.ok(Math.abs(c.offset - 50000) <= 1); assert.equal(c.finish(999, 0), false);
  remote = -900; ping(20, 20); assert.ok(Math.abs(c.offset + 900) <= 1); assert.equal(c.samples.length, 1);
});

test('the rate settles near the speed of a simulated link and recovers', () => {
  let t = 0, free = 0, link = 20000, sent = 0; const flying = [], r = new RateControl({ now: () => t });
  const run = ms => { sent = 0; for (const end = t + ms; t < end; t += 1) {
    while (flying.length && flying[0].done <= t) r.finished(flying.shift().s);
    if (t % 33 === 0 && r.ready()) { const n = r.frameBytes(); free = Math.max(free, t) + n / link * 1000; flying.push({ s: r.started(n), done: free + 30 }); sent += n; }
  } return sent / ms * 1000; };
  run(5000); const slow = run(10000); assert.ok(slow > 12000 && slow < 21000, `${slow}`);
  link = 60000; run(20000); const fast = run(10000); assert.ok(fast > slow * 1.5, `${fast} after ${slow}`);
  for (let i = 0; i < 400; i++) { t += 300; r.decrease(0.5); } assert.equal(r.rate, LIMITS.minRate);
  const d = r.delay; r.arrived(-50); assert.ok(r.delay > d);
});

test('the outbox sends one at a time, urgent first, and stops when the link is lost', async () => {
  const log = []; let open, lost = 0; const work = [1, 2];
  const o = new Outbox({ send: b => { log.push(b[0]); return new Promise((ok, no) => { open = { ok, no }; }); }, next: () => work.length ? Uint8Array.of(work.shift()) : null, onLost: () => lost++ });
  o.push(Uint8Array.of(9)); await tick(); assert.deepEqual(log, [9]); open.ok(); await tick(); assert.deepEqual(log, [9]);
  o.connected(); await tick(); o.push(Uint8Array.of(8)); assert.deepEqual(log, [9, 1]); open.ok(); await tick(); assert.deepEqual(log, [9, 1, 8]);
  open.ok(); await tick(); assert.deepEqual(log, [9, 1, 8, 2]); open.no(new Error('gone')); await tick(); assert.equal(lost, 1); assert.equal(o.open, false);
  o.wake(); await tick(); assert.equal(log.length, 4); assert.equal(o.stats.messages, 3); o.close();
  let gone; const silent = new Outbox({ send: () => new Promise(() => {}), timeout: 5, onLost: e => { gone = e; } }); silent.push(Uint8Array.of(1)); await new Promise(r => setTimeout(r, 30)); assert.match(gone.message, /in time/);
});

test('a plain white background goes, a photograph stays', () => {
  const w = 40, h = 30, v = new Float32Array(w * h).fill(0.98); for (let y = 8; y < 22; y++) for (let x = 10; x < 30; x++) v[y * w + x] = 0.3;
  const out = clearBackground(v, w, h); assert.equal(out[0], 0); assert.ok(Math.abs(out[15 * w + 20] - 0.3) < 0.01);
  assert.equal(clearBackground(Float32Array.from(v, (_, i) => 0.1 + 0.2 * (i % w) / w), w, h), null);
  const levels = toLevels(out, w, h); assert.ok(levels.every(l => l <= 15)); const p = pack4(Uint8Array.of(1, 2, 3, 4, 5, 6), 3, 2); assert.deepEqual([...p], [0x12, 0x30, 0x45, 0x60]);
});

test('icons and components are complete', () => {
  for (const name of Object.keys(ICONS)) assert.match(svg(name), /^<svg.*<\/svg>$/);
  const css = f => readFileSync(join(home, 'phone/ui', f), 'utf8'), known = new Set([...css('tokens.css').matchAll(/(--[\w-]+):/g)].map(m => m[1])), used = css('components.css');
  for (const [, name] of used.matchAll(/var\((--[\w-]+)/g)) assert.ok(known.has(name) || used.includes(`${name}:`), name);
  assert.equal(used.split('{').length, used.split('}').length);
});

test('reports name their place, keep other results after a failure, and are not mixed', async () => {
  let t = 0; const now = () => t; const m = new Meter({ now }); for (let i = 0; i < 30; i++) { t += 100; m.add(50); } assert.ok(Math.abs(m.perSecond - 10) < 0.5); assert.ok(Math.abs(m.amountPerSecond - 500) < 25);
  const times = new Timings(3); [1, 2, 3, 4].forEach(x => times.add(x)); assert.equal(times.summary.count, 3);
  const trips = await roundTrips(async () => { t += 20; if (t % 40 === 0) throw new Error('lost'); }, 10, now); assert.equal(trips.sent, 10); assert.equal(trips.answered, 5);
  let got = 0; const r = await throughput({ send: async b => { t += 50; got += b.length; }, finish: async () => got, fill: n => new Uint8Array(n) }, { size: 1000, milliseconds: 1000, now }); assert.equal(r.kBps, 20);
  const a = await runReport({ app: 'x', place: 'simulator', steps: { bad: () => { throw new Error('no'); }, good: () => ({ fps: 20 }) } }); assert.equal(a.results.bad.error, 'no');
  assert.equal(compare(a, { ...a, results: { good: { fps: 25 } } })['good.fps'].percent, 25); assert.throws(() => compare(a, { ...a, place: 'glasses' }), /Not comparable/);
  await assert.rejects(runReport({ app: 'x', place: 'my desk', steps: {} }), TypeError);
});

test('modules are copied with what they need, and changes are noticed', () => {
  const app = mkdtempSync(join(tmpdir(), 'core app ')), run = (...a) => spawnSync(process.execPath, [join(home, 'add.mjs'), ...a], { encoding: 'utf8' });
  try {
    assert.equal(run('phone', app, 'diagnostics/benchmark', 'ui/components').status, 0); for (const f of ['diagnostics/stats.js', 'ui/tokens.css']) assert.ok(existsSync(join(app, 'core', f)), f);
    assert.equal(run('check', app).status, 0); assert.equal(run('phone', app, 'nothing').status, 1); assert.equal(run('glasses', app, 'mc_ui').status, 1);
    appendFileSync(join(app, 'core/diagnostics/stats.js'), '// mine\n'); assert.equal(run('check', app).status, 1); assert.equal(run('update', app).status, 1); assert.match(readFileSync(join(app, 'core/diagnostics/stats.js'), 'utf8'), /mine/);
  } finally { rmSync(app, { recursive: true }); }
});

// Taken over from the apps unchanged, apart from comments and "inline".
test('codecs, picture processing and design tokens still match the apps', () => {
  const S = join(home, '../shorts-player'), W = join(home, '../web-browser'), plain = p => readFileSync(p, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/static inline/g, 'static').trim();
  for (const [ours, theirs] of [['phone/compression/video.js', `${S}/PhoneSDK/examples/shorts-player/codec.js`], ['phone/image/video-picture.js', `${S}/PhoneSDK/examples/shorts-player/picture.js`], ['phone/ui/tokens.css', `${S}/PhoneSDK/examples/shorts-player/tokens.css`],
    ['glasses/mc_video.h', `${S}/GlassSDK/examples/shorts_player/gsv_decode.h`], ['phone/compression/strip.js', `${W}/PhoneSDK/examples/web-browser/strip.js`], ['glasses/mc_strip.h', `${W}/GlassSDK/examples/web_browser/strip_decode.h`]]) assert.equal(plain(join(home, ours)), plain(theirs), ours);
});

const isEdge = (x, y) => x < 15 || x >= 585 || y < 15 || y >= 335;
async function settle(g, from) { for (let t = from; t < from + 600; t += 20) await g.step(t); return from + 600; }

test('glasses: the menu fits, follows the ring and closes', native, async () => {
  const g = new Glasses(); const s = await g.started; assert.equal(s.code, 0); assert.equal(parse(s.up[0]).op, 1);
  let t = await settle(g, 1000); const boxes = await g.screen();
  for (const o of boxes.filter(o => o.kind === 'label')) { assert.ok(o.needW <= o.w && o.needH <= o.h, o.text); assert.ok(o.x >= 0 && o.x + o.w <= 600 && o.y + o.h <= 350, o.text); }
  assert.ok(boxes.some(o => o.border && o.w === 600 && o.h === 350), 'window outline'); const focus = async () => (await g.screen()).find(o => o.border && o.w < 600).y;
  const first = await focus(); await g.wheel(true); await g.wheel(true); t = await settle(g, t); const second = await focus(); assert.ok(second > first && second - first < 70, 'one swipe, one step');
  const up = (await g.button(1)).map(b => parse(b)); assert.ok(up.some(m => m.op === 3 && m.body[0] === 1), 'choice sent');
  await g.command('X'); assert.equal((await g.counters()).blocks, 0); await g.close();
});

test('glasses: a page of strips arrives pixel for pixel, inside the outline', native, async () => {
  const g = new Glasses(); await g.started; let t = await settle(g, 1000); const want = new Uint8Array(600 * 352);
  for (let i = 0; i < want.length; i++) { const x = i % 600, y = i / 600 | 0; want[i] = y % 40 < 20 ? (x * 7 + y * 3 >> 4) % 16 : x % 90 < 4 ? 15 : 0; }
  for (let i = 0; i < 11; i++) { const up = await g.message(message(2, 1, i, encodeStrip(want.subarray(i * 32 * 600, (i + 1) * 32 * 600), 600, 32, 0)).bytes); assert.equal(up.length, 0, `strip ${i}`); }
  t = await settle(g, t); const got = await g.frame(); for (let i = 0; i < got.length; i++) if (!isEdge(i % 600, i / 600 | 0) && got[i] !== want[i]) assert.fail(`pixel ${i % 600},${i / 600 | 0}`);
  assert.equal(got[175 * 600], 10); assert.equal(parse((await g.message(message(2, 1, 0, Uint8Array.of(1, 2, 3)).bytes)).at(-1)).op, 7);
  await g.command('X'); await g.close();
});

test('glasses: decoded video equals the encoder, frame after frame', native, async () => {
  const g = new Glasses(); await g.started; let t = await settle(g, 1000); const w = 160, h = 120, e = new Encoder(w, h);
  for (let n = 0; n < 8; n++) {
    const luma = Uint8Array.from({ length: w * h }, (_, i) => { const x = i % w, y = i / w | 0; return (x - 30 - n * 5) ** 2 + (y - 60) ** 2 < 600 ? 230 : 60 + (x * 3 ^ y) % 50; }), f = e.encode(luma, { targetBytes: 2500 });
    const m = message(3, 1, n, 5 + f.data.length); m.view.setUint16(8, w, true); m.view.setUint16(10, h, true); m.bytes[12] = f.key ? 1 : 0; m.bytes.set(f.data, 13); assert.deepEqual(await g.message(m.bytes), []); t = await settle(g, t);
    const got = await g.frame(), rec = e.rec; for (let y = 0; y < h * 2; y++) for (let x = 0; x < w * 2; x++) assert.equal(got[(y + 55) * 600 + x + 140], dither(rec[(y >> 1) * w + (x >> 1)], x & 3, y & 3), `frame ${n} at ${x},${y}`);
  }
  for (let n = 0; n < 60; n++) { const b = message(3, 1, n, crypto.getRandomValues(new Uint8Array(200))); b.view.setUint16(8, w, true); b.view.setUint16(10, h, true); await g.message(b.bytes); }
  const r = parse((await g.message(message(6, 1, 5).bytes)).at(-1)); assert.equal(r.op, 6); assert.equal(r.size, 36); assert.ok(r.view.getUint32(24, true) >= 8, 'decodes counted'); assert.ok(r.view.getUint32(40, true) > 0, 'memory measured');
  await g.command('X'); assert.equal((await g.counters()).blocks, 0); await g.close();
});

test('glasses: calls stop drawing, and every shortage of memory ends cleanly', native, async () => {
  const g = new Glasses(); await g.started; let t = await settle(g, 1000); await g.message(message(2, 1, 0, encodeStrip(new Uint8Array(600 * 32).fill(9), 600, 32, 0)).bytes); t = await settle(g, t);
  await g.command('C', Buffer.of(1)); const before = (await g.counters()).locks; t = await settle(g, t); assert.equal((await g.counters()).locks, before); await g.command('C', Buffer.of(0)); await settle(g, t); assert.ok((await g.counters()).locks > before);
  await g.command('X'); await g.close();
  for (const limit of [1, 2000, 12000]) { const s = new Glasses(limit); const { code } = await s.started; if (code === 0) { await s.message(message(2, 1, 0, encodeStrip(new Uint8Array(600 * 32), 600, 32, 0)).bytes); await s.command('X'); } assert.equal((await s.counters()).blocks, 0); await s.close(); }
});
