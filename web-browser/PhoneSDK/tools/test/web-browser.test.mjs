import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { Glasses } from './web-browser-host.mjs';
import * as P from '../../examples/web-browser/protocol.js';
import { encodeStrip } from '../../examples/web-browser/strip.js';
import { GlassesLink } from '../../examples/web-browser/link.js';
import { Network, resolveInput, isPrivateHost } from '../../examples/web-browser/net.js';
import { clean, otherName, settledBase } from '../../examples/web-browser/page.js';
import { dataAfter, youtubePage } from '../../examples/web-browser/sites.js';
import { calmGray } from '../../examples/web-browser/visual.js';
import { Store, migrate, DEFAULTS } from '../../examples/web-browser/store.js';
import { spoken, Voice } from '../../examples/web-browser/voice.js';
const { ACT, KIND, MODE, SET, UP } = P; after(() => Glasses.killAll());
const map = DEFAULTS.map, on = async (...a) => { const g = new Glasses(...a); await g.started; let t = 1000; g.tick = async (ms = 100) => g.step(t += ms); await g.message(P.hello()); await g.message(P.settingsMessage({ flags: SET.rawInput, map })); return g; };
const link1 = (text, n) => ({ kind: KIND.row, text, spans: [[0, text.length, n]] }), para = i => ({ kind: KIND.text, text: `Paragraph ${i} has several words so that it wraps onto a second line on the display of the glasses.`, spans: [] });
const page = async (g, blocks, o = {}) => { await g.message(P.pageMessage(1, { mode: MODE.text, total: blocks.length, ...o })); for (const [i, b] of blocks.entries()) await g.message(P.blockMessage(1, i, b)); await g.tick(); };
const ups = list => list.map(P.parseUp).filter(Boolean), actions = list => ups(list).filter(m => m.op === UP.action);

test('text pages are laid out inside the display and scroll by the chosen lines', async () => {
  const g = await on(), blocks = [{ kind: KIND.title, text: 'A title', spans: [] }, ...Array.from({ length: 40 }, (_, i) => para(i))]; await page(g, blocks);
  const check = async () => { const s = (await g.screen()).filter(o => o.kind === 'label' && !/^\d/.test(o.text)); for (const o of s) { assert.ok(o.x >= 0 && o.x + o.w <= 600, o.text); assert.ok(o.needW <= o.w && o.needH <= o.h + 2, `${o.text} fits: ${o.needH} in ${o.h}`); } for (let i = 1; i < s.length; i++) assert.ok(s[i].y >= s[i - 1].y + s[i - 1].h, 'no overlap'); return s; };
  const a = await check(); assert.equal(a[0].text, 'A title'); await g.wheel(); await g.tick(); const b = await check(), same = b.find(o => o.text === a[3].text); assert.equal(a[3].y - same.y, 3 * 32);
  for (let i = 0; i < 80; i++) { await g.wheel(); await g.tick(); } const end = await check(); assert.equal(end.at(-1).text, blocks.at(-1).text); assert.ok(end.at(-1).y + end.at(-1).h <= 350 && end.at(-1).y + end.at(-1).h > 300, 'the end stops at the bottom');
  for (let i = 0; i < 90; i++) { await g.wheel(false); await g.tick(); } assert.equal((await check())[0].text, 'A title'); await g.command('X'); await g.close();
});
test('press picks a link, the wheel moves between links, press opens and back leaves', async () => {
  const g = await on(); await page(g, [{ kind: KIND.text, text: 'Go to first or second place.', spans: [[6, 11, 7], [15, 21, 8]] }, ...Array.from({ length: 20 }, (_, i) => para(i))]);
  assert.deepEqual(actions(await g.button(1)), []); await g.tick(); let s = (await g.screen()).find(o => o.text.startsWith('Go to')); assert.deepEqual([s.from, s.to], [6, 11]);
  await g.wheel(); await g.tick(); s = (await g.screen()).find(o => o.text.startsWith('Go to')); assert.deepEqual([s.from, s.to], [15, 21]); assert.deepEqual(actions(await g.button(1)).map(m => [m.action, m.value]), [[ACT.link, 8]]);
  assert.deepEqual(actions(await g.input(5)), [], 'back only leaves the links'); assert.deepEqual(actions(await g.input(5)).map(m => m.action), [ACT.back]); assert.deepEqual(actions(await g.button(2)).map(m => m.action), [ACT.menu]); await g.close();
});
test('a list page starts with the first choice outlined and every choice can be reached', async () => {
  const g = await on(), blocks = [{ kind: KIND.title, text: 'Links', spans: [] }, ...Array.from({ length: 40 }, (_, i) => link1(`Link number ${i}`, i))]; await page(g, blocks, { pick: true }); const seen = [];
  for (let i = 0; i < 40; i++) { const [m] = actions(await g.button(1)); seen.push(m.value); const box = (await g.screen()).find(o => o.kind === 'box' && o.border && o.w > 500 && o.w < 600); assert.ok(box && box.y >= -2 && box.y + box.h <= 352, `choice ${i} is visible`); await g.wheel(); await g.tick(120); }
  assert.deepEqual([...new Set(seen)], Array.from({ length: 40 }, (_, i) => i)); await g.message(P.goMessage(1, 0, 0)); await g.tick(); assert.equal(actions(await g.button(1))[0]?.value, 0, 'a jump keeps a choice highlighted'); await g.close();
});
test('picture pages show exactly the pixels that were sent, and the focus frame', async () => {
  const g = await on(), rows = 960, all = Uint8Array.from({ length: 600 * rows }, (_, i) => (i % 600 >> 5) + (i / 600 >> 4) & 15); await g.message(P.pageMessage(1, { mode: MODE.picture, total: rows }));
  for (let i = 0; i < 14; i++) await g.message(P.stripMessage(1, i, encodeStrip(all, 600, 32, i * 32 * 600))); const same = async top => { await g.tick(); await g.tick(); const f = await g.frame(); let bad = 0; for (let y = 14; y < 336; y++) for (let x = 2; x < 590; x++) if (f[y * 600 + x] !== all[(y + top) * 600 + x]) bad++; return bad; };
  assert.equal(await same(0), 0); const edge = f => { for (const [x, y] of [[300, 0], [300, 349], [0, 175], [599, 175], [4, 4], [595, 345]]) assert.equal(f[y * 600 + x], 10, `outline at ${x},${y}`); for (const i of [0, 599, 349 * 600, 209999]) assert.equal(f[i], 0, 'round corner'); }; edge(await g.frame()); await g.wheel(); const v = ups(await g.tick()).find(m => m.op === UP.view); assert.equal(v.top, 96); assert.equal(await same(96), 0); edge(await g.frame());
  await g.message(P.targetsMessage(1, [{ link: 5, x: 100, y: 200, w: 80, h: 30 }])); await g.button(1); await g.tick(); assert.equal((await g.frame())[(200 - 96 - 3) * 600 + 140], 15); assert.deepEqual(actions(await g.button(1)).map(m => m.value), [5]);
  assert.ok((await g.counters()).heapPeak < 160000, 'memory'); await g.message(P.pageMessage(2, { mode: MODE.text, total: 1 })); await g.tick(); assert.ok((await g.frame()).every(v => v === 0), 'nothing of the picture stays behind text'); await g.command('X'); await g.close();
});
test('damaged and hostile messages are refused without harm', async () => {
  const g = await on(); await page(g, [para(1), para(2)]); let seed = 7; const r = n => (seed = Math.imul(seed, 1103515245) + 12345 >>> 0) % n;
  const good = [P.pageMessage(1, { mode: 1, total: 2 }), P.blockMessage(1, 0, link1('Hello there', 1)), P.panelMessage(1, 'Menu', ['a', 'b']), P.entryMessage(1, 'Ask', 'text'), P.suggestMessage(1, ['one', 'two']), P.targetsMessage(1, [{ link: 1, x: 1, y: 1, w: 9, h: 9 }]), P.stripMessage(1, 0, encodeStrip(new Uint8Array(19200).fill(3), 600, 32)), P.pictureMessage(1, 0, 40, 30, encodeStrip(new Uint8Array(1200).fill(5), 40, 30)), P.goMessage(1, 5, -9), P.settingsMessage({ map })];
  for (let i = 0; i < 2500; i++) { const m = good[r(good.length)].slice(0, 1 + r(400)); for (let k = r(4); k > 0; k--) m[r(m.length)] = r(256); if (m.length > 1) m[0] = 1; await g.message(m); if (i % 9 === 0) await g.tick(20); if (i % 50 === 0) { await g.wheel(!!r(2)); await g.button(1 + r(2)); } }
  await g.command('X'); await g.close();
});
test('typing with the wheel, a Bluetooth keyboard and hidden passwords', async () => {
  const g = await on(); await g.message(P.entryMessage(3, 'Search', '')); await g.tick(); const text = l => ups(l).filter(m => m.op === UP.text).at(-1);
  await g.button(1); await g.tick(); assert.ok((await g.words()).includes('a')); await g.wheel(); await g.tick(); assert.equal(text(await g.button(1)).text, 'b'); await g.tick();
  assert.equal(text(await g.input(52, { source: 1, page: 7, usage: 4, modifiers: 2 })).text, 'bA'); assert.equal(text(await g.input(52, { source: 1, page: 7, usage: 42 })).text, 'b');
  await g.message(P.suggestMessage(3, ['bbc.com'])); await g.tick(); assert.ok((await g.words()).includes('bbc.com')); const done = text(await g.input(52, { source: 1, page: 7, usage: 40 })); assert.deepEqual([done.done, done.text], [1, 'b']);
  await g.message(P.entryMessage(3, 'Password', 'secret', true)); await g.tick(); const w = await g.words(); assert.ok(!w.some(x => x.includes('secret')) && w.includes('******_')); const typed = await g.input(52, { source: 1, page: 7, usage: 5 }); assert.ok(!ups(typed).some(m => m.op === UP.input), 'keys are not logged'); assert.equal(text(await g.input(5)).done, 2); await g.close();
});
test('the head cursor follows turning, ignores sensor drift, and can be recentred', async () => {
  const g = await on(); await page(g, Array.from({ length: 20 }, (_, i) => link1(`Row ${i}`, i))); await g.message(P.settingsMessage({ flags: SET.rawInput | SET.cursor, map: { ...map, triple: 'center' } })); const at = async () => { const o = (await g.screen()).find(o => o.kind === 'box' && o.w === 14); return [o.x + 7, o.y + 7]; };
  await g.motion(0, 0, 90); for (let i = 0; i < 300; i++) await g.tick(16); const still = await at(); assert.ok(Math.abs(still[0] - 300) < 90, `drift moved it to ${still}`); await g.button(7); await g.tick(16);
  await g.motion(0, 0, 3000); for (let i = 0; i < 12; i++) await g.tick(16); assert.ok((await at())[0] > still[0] + 20); await g.motion(0, 0, 90); await g.button(7); await g.tick(16); assert.ok(Math.abs((await at())[0] - 300) < 4);
  const [m] = actions(await g.button(1)); assert.equal(m.action, ACT.link); await g.close();
});
test('phone calls hide the page, and a way out always exists', async () => {
  const g = await on(); await page(g, [para(1)]); await g.command('C', Buffer.from([1])); await g.tick(); assert.deepEqual(actions(await g.button(1)), []); await g.command('C', Buffer.from([0])); await g.tick(); assert.ok((await g.words()).length > 0);
  await g.message(P.settingsMessage({ flags: 0, map: Object.fromEntries(P.INPUTS.map(k => [k, 'none'])) })); assert.deepEqual(actions(await g.button(4)).map(m => m.action), [ACT.exit]); assert.equal((await g.counters()).exits, 1); await g.close();
});
test('old firmware and little memory still give a readable page', async () => {
  const old = await on('old'); await page(old, [para(1)]); assert.ok((await old.words()).some(t => t.startsWith('Paragraph 1'))); await old.message(P.pictureMessage(1, 0, 40, 30, encodeStrip(new Uint8Array(1200), 40, 30))); await old.close();
  const tight = await on(60000); const m = ups(await tight.message(P.pageMessage(2, { mode: MODE.picture, total: 900 }))).find(x => x.op === UP.view); assert.equal(m.mode, MODE.none); await tight.close();
});

// ---- phone and glasses together, on a simulated link
async function joined(kBps, run, { mode = MODE.text, total = 600 } = {}) {
  const g = new Glasses(); await g.started; let now = 0, listen, free = 0, lost = false; const events = [], at = (t, f) => { events.push({ t, f, n: events.length }); }, up = l => l.forEach(b => at(now + 25, () => listen({ channel: P.CHANNEL_UP, data: b })));
  const gm = { plugin: { onMessage: f => { listen = f; return () => {}; }, sendMessage: (c, d) => lost ? Promise.reject(new Error('gone')) : new Promise(ok => { free = Math.max(now, free) + (d.length + 20) / kBps; at(free + 25, async () => { up(await g.message(d)); at(now + 25, ok); }); }) } };
  const advance = async ms => { const end = now + ms; for (;;) { events.sort((a, b) => a.t - b.t || a.n - b.n); if (!events.length || events[0].t > end) break; const e = events.shift(); now = Math.max(now, e.t); await e.f(); for (let i = 0; i < 12; i++) await null; await new Promise(setImmediate); } now = end; };
  const loop = async () => { up(await g.step(now)); at(now + 16, loop); }; at(0, loop); const link = new GlassesLink(gm, { now: () => now, later: (f, ms) => { const h = { on: true }; at(now + ms, () => h.on && f()); return h; }, cancel: h => { if (h) h.on = false; }, on: { info: () => link.send(P.settingsMessage({ map, flags: SET.rawInput })) } });
  link.start(); await advance(300); const source = mode === MODE.text ? { mode, total, title: '', block: para } : { mode, total, title: '', strip: i => encodeStrip(new Uint8Array(19200).map((_, k) => (k * 7 + i * 13 >> 5) % 16), 600, 32) }; await run({ g, link, advance, source, now: () => now, drop: v => { lost = v; } }); link.close(); await g.close();
}
test('a new page appears quickly even on a slow link, and scrolling never outruns the text', async () => {
  for (const [rate, limit] of [[10, 700], [30, 350]]) await joined(rate, async ({ g, link, advance, source }) => {
    link.show(source); await advance(limit); assert.ok((await g.words()).some(t => t.startsWith('Paragraph 2 ')), `${rate} KB/s`); await advance(3000);
    for (let i = 0; i < 40; i++) { await g.wheel(); await advance(150); const s = (await g.screen()).filter(o => o.kind === 'label'); assert.ok(s.at(-1).y + s.at(-1).h >= 300, `no gap at step ${i}, ${rate} KB/s`); }
    const sent = link.stats.bytes; await advance(4000); const more = link.stats.bytes; await advance(4000); assert.equal(link.stats.bytes, more, 'a still page costs nothing'); assert.ok(sent > 0);
  });
});
test('late content of an old page never appears, and a reconnect restores the page', async () => {
  await joined(10, async ({ g, link, advance, source, drop }) => {
    link.show({ ...source, block: i => ({ ...para(i), text: `Old ${i}` }) }); await advance(60); link.show({ ...source, block: i => ({ ...para(i), text: `New ${i}` }) }); await advance(1500); let w = await g.words(); assert.ok(w.includes('New 0') && !w.some(t => t.startsWith('Old')));
    drop(true); link.status('x'); await advance(200); assert.equal(link.connected, false); await g.command('X'); await g.command('O'); drop(false); await advance(2500); link.resend(); await advance(2000); w = await g.words(); assert.ok(w.includes('New 0'));
  });
});
test('picture strips around the position are kept ready', async () => {
  await joined(60, async ({ g, link, advance, source }) => { link.show(source); await advance(6000); const n = link.stats.messages; await advance(2000); assert.equal(link.stats.messages, n); assert.ok(link.view.strips >= 12); await g.wheel(); await advance(1500); assert.ok(link.stats.messages > n); }, { mode: MODE.picture, total: 5000 });
});

// ---- loading pages
const answer = (body, { status = 200, type = 'text/html' } = {}) => new Response(body, { status, headers: { 'content-type': type } });
test('addresses, searches and private hosts', () => {
  assert.equal(resolveInput('bbc.com/news'), 'https://bbc.com/news'); assert.equal(resolveInput(' HTTP://a.org/x '), 'http://a.org/x'); assert.match(resolveInput('what is 1.5 km'), /bing\.com\/search\?q=what%20is/); assert.match(resolveInput('javascript:alert(1)'), /bing\.com/); assert.match(resolveInput('cats', 'wikipedia'), /wikipedia/); assert.equal(resolveInput('  '), null);
  for (const h of ['localhost', '10.0.0.1', '192.168.1.1', '172.20.0.1', 'printer.local', 'router', '[::1]']) assert.ok(isPrivateHost(h), h); for (const h of ['example.com', '172.40.0.1', '11.0.0.1']) assert.ok(!isPrivateHost(h), h);
});
test('the reader service is used only with consent, never for private addresses, and refusals are reported', async () => {
  const asked = [], net = (reader, reply) => new Network({ settings: () => ({ reader }), fetchImpl: async u => { asked.push(String(u)); if (!String(u).startsWith('https://r.jina.ai/')) throw new TypeError('cors'); return reply(); } }), code = p => p.then(() => 'loaded', e => e.code), long = `<p>${'Real words here. '.repeat(200)}</p>`;
  assert.equal(await code(net(null, () => answer(long)).load('https://a.org/')), 'reader-off'); assert.ok(!asked.some(u => u.includes('jina'))); assert.equal(await code(net(true, () => answer(long)).load('http://192.168.1.1/admin')), 'local'); assert.ok(!asked.some(u => u.includes('jina')));
  assert.equal(await code(net(true, () => answer(long)).load('https://a.org/')), 'loaded'); assert.equal(await code(net(true, () => answer("<h1>You've been blocked by network security.</h1>")).load('https://b.org/')), 'refused'); assert.equal(await code(net(true, () => answer('{}', { status: 403 })).load('https://c.org/')), 'refused'); assert.equal(await code(net(true, () => answer('', { status: 429 })).load('https://d.org/')), 'limit'); assert.equal(await code(net(true, () => answer(long)).load('https://user:pw@a.org/')), 'address'); assert.equal(await code(net(true, () => answer(long)).load('file:///etc/passwd')), 'address');
  const busy = net(true, () => answer(long)); for (let i = 0; i < 19; i++) await busy.load(`https://a.org/${i}`); assert.equal(await code(busy.load('https://a.org/x')), 'limit');
});
test('an answer from the site itself stands and is not asked for again elsewhere', async () => {
  const asked = [], net = new Network({ settings: () => ({ reader: true }), fetchImpl: async u => { asked.push(String(u)); return String(u).endsWith('/gone') ? answer('no', { status: 404 }) : String(u).endsWith('/broken') ? answer('no', { status: 500 }) : answer('<p>x</p>'); } });
  await assert.rejects(net.load('https://a.org/gone'), { code: 'missing' }); await assert.rejects(net.load('https://a.org/broken'), { code: 'failed' }); assert.equal((await net.load('https://a.org/fine')).via, 'direct'); assert.ok(!asked.some(u => u.includes('jina')));
});
test('pages are kept for going back, but not from private tabs', async () => {
  let n = 0; const net = new Network({ settings: () => ({ reader: true }), fetchImpl: async () => { n++; return answer('<p>x</p>'); } }); await net.load('https://a.org/'); assert.equal((await net.load('https://a.org/#part')).cached, true); assert.equal(n, 1); await net.load('https://a.org/', { reload: true }); assert.equal(n, 2); await net.load('https://p.org/', { isPrivate: true }); assert.equal(net.cache.has('https://p.org/'), false);
});
test('stored data survives damage and private choices are respected', async () => {
  const kept = { settings: { zoom: 99999, lines: 'x', map: { long: 'menu' }, reader: 'yes', extra: 1 }, library: { bookmarks: [{ url: 'javascript:x' }, { url: 'https://a.org/', title: 'A' }], history: 'no' } }, s = new Store({ get: async k => kept[k], set: async (k, v) => { kept[k] = structuredClone(v); } }, { delay: 0 }); await s.load();
  assert.equal(s.settings.zoom, 1200); assert.equal(s.settings.lines, 3); assert.equal(s.settings.reader, null); assert.deepEqual(s.bookmarks.map(b => b.url), ['https://a.org/']); assert.deepEqual(s.suggest('a.'), ['a.org']); s.settings.history = false; s.visit('https://b.org/', 'B'); assert.equal(s.history.length, 0); assert.equal(s.toggleBookmark('https://a.org/', ''), false); await s.flush(); assert.deepEqual(kept.library.bookmarks, []); assert.deepEqual(migrate(null).map, { ...DEFAULTS.map });
});
test('dictation turns speech into addresses or searches, and needs a service', async () => {
  assert.equal(spoken('Wikipedia dot org.', true), 'wikipedia.org'); assert.equal(spoken('Weather in Rome.', true), 'Weather in Rome'); assert.equal(spoken('go to bbc dot com slash news', true), 'bbc.com/news'); await assert.rejects(new Voice({}, () => ({ speechUrl: '' })).listen(), /Set up speech/);
  const v = new Voice({ audio: { openRecording: async () => ({ stop: async () => ({}) }) } }, () => ({ speechUrl: 'https://s.test/', speechKey: 'k', speechModel: 'm' }), { toBlob: () => new Blob(['x']), seconds: 0.01, fetchImpl: async (u, o) => { assert.equal(o.headers.Authorization, 'Bearer k'); return answer('{"text":" cats "}'); } }); assert.equal(await v.listen(), 'cats');
});

test('letters the glasses font lacks become ordinary ones, other languages stay', () => {
  assert.equal(clean('Latin: [saːˈtʊrnʊs]'), "Latin: [sa:'turnus]"); assert.equal(clean('t͡ʃ  ŋ ə'), 'ts n e');
  assert.equal(clean('Laugh 😂 cats ❤️👍🏽!'), 'Laugh cats ❤!');
  for (const t of ['Café Zürich', 'Ελλάδα', 'Привет', '日本語', 'Łódź', '© 2026 ™ 1 # *']) assert.equal(clean(t), t);
});

test('a robot check is reported by every route and never retried by another', async () => {
  const wall = '<html><head><title>nytimes.com</title></head><body><p id="cmsg">Please enable JS and disable any ad blocker</p><script>var dd={}</script></body></html>', asked = [];
  const net = (over = {}, helper = null) => new Network({ helper, settings: () => ({ reader: true, ...over }), fetchImpl: async u => { asked.push(String(u)); if (!/jina|open\.org/.test(u)) throw new TypeError('cors'); return answer(wall); } });
  const at = 'https://www.nytimes.com/2026/12/27/world/story.html';
  await assert.rejects(net().load(at), { code: 'refused' }); asked.length = 0;
  await assert.rejects(net({ helperOn: true }, { load: async url => ({ url, html: wall }) }).load(at), { code: 'refused' }); assert.deepEqual(asked, []);
  await assert.rejects(net().load('https://open.org/'), { code: 'refused' }); assert.ok(!asked.some(u => u.includes('jina')));
  await assert.rejects(new Network({ settings: () => ({}), fetchImpl: async () => answer('<html><head><script>window.awsWafCookieDomainList = [];</script></head><body><div id="challenge-container"></div></body></html>') }).load('https://a.org/'), { code: 'refused' });
  const article = `<p>${'How a site asks you to please enable JS and disable any ad blocker. '.repeat(60)}</p>`; assert.equal((await new Network({ settings: () => ({}), fetchImpl: async () => answer(article) }).load('https://a.org/')).via, 'direct');
});
test('New York Times headlines come from its own feeds, without the reader service', async () => {
  const asked = [], feed = '<rss><channel><title>NYT</title><item><title>Q&amp;A: One</title><link>https://www.nytimes.com/2026/12/27/a.html</link><description>About one</description></item><item><title><![CDATA[Two <b>]]></title><link>https://www.nytimes.com/2026/12/27/b.html</link></item><item><title>Bad</title><link>javascript:alert(1)</link></item></channel></rss>';
  const net = new Network({ settings: () => ({ reader: null }), fetchImpl: async u => { asked.push(String(u)); if (!String(u).startsWith('https://rss.nytimes.com/')) throw new TypeError('cors'); return answer(feed); } });
  const { html, via } = await net.load('https://nyt.com/'); assert.equal(via, 'direct'); assert.match(html, /Q&amp;A: One/); assert.match(html, /Two &lt;b&gt;/); assert.ok(!/javascript:|Bad/.test(html)); assert.match(html, /section\/world/);
  await net.load('https://www.nytimes.com/section/politics'); assert.deepEqual(asked.map(u => u.split('/').at(-1)), ['HomePage.xml', 'Politics.xml']);
  await assert.rejects(net.load('https://www.nytimes.com/section/constructor'), { code: 'reader-off' }); await assert.rejects(net.load('https://www.nytimes.com/2026/12/27/a.html'), { code: 'reader-off' });
});
test('a short address that led to www is resolved there, and to no other site', () => {
  assert.equal(settledBase('https://apple.com/mac/', 'https://www.apple.com/'), 'https://www.apple.com/mac/'); assert.equal(settledBase('https://www.a.org/x', 'https://a.org/y'), 'https://a.org/x');
  for (const stated of [null, '', 'nonsense', 'https://evil.com/', 'https://shop.apple.com/', 'https://www.apple.com.evil.com/']) assert.equal(settledBase('https://apple.com/', stated), 'https://apple.com/');
  for (const u of ['http://10.0.0.1/', 'https://localhost/', 'data:text/css,', 'http://[::1]/']) assert.equal(otherName(u), null);
});
test('ESPN headlines come from its own feeds; a refused article is not fetched another way', async () => {
  const asked = [], feed = '<rss><channel><item><title><![CDATA[A & B win]]></title><description><![CDATA[Late <goal>]]></description><link><![CDATA[https://www.espn.com/nfl/story/_/id/1/a?x=1&y=2]]></link></item></channel></rss>';
  const net = new Network({ settings: () => ({ reader: true }), fetchImpl: async u => { asked.push(String(u)); if (/espn\.com\/espn\/rss/.test(u) && !/jina/.test(u)) return answer(feed); if (!/jina/.test(u)) throw new TypeError('cors'); return answer('<h1>Access Denied</h1>'); } });
  const page = await net.load('https://espn.com/nfl'); assert.equal(page.via, 'direct'); assert.match(page.html, /ESPN: NFL/); assert.match(page.html, /A &amp; B win/); assert.match(page.html, /x=1&amp;y=2/); assert.deepEqual(asked, ['https://www.espn.com/espn/rss/nfl/news']);
  asked.length = 0; await assert.rejects(net.load('https://www.espn.com/nfl/story/_/id/1/a'), { code: 'refused' }); assert.equal(asked.filter(u => u.includes('jina')).length, 1);
});
test('YouTube lists are read from the page data, safely', async () => {
  const id = 'abcdefghijk', data = { a: [{ videoRenderer: { videoId: id, title: { runs: [{ text: 'Cats "}" <script>' }] }, viewCountText: { simpleText: '5 views' } } }, { videoRenderer: { videoId: '"><img x', title: { simpleText: 'Bad' } } }, { lockupViewModel: { contentId: 'ABCDEFGHIJK', contentType: 'LOCKUP_CONTENT_TYPE_VIDEO', metadata: { lockupMetadataViewModel: { title: { content: 'Two' } } } } }, { channelRenderer: { title: { simpleText: 'C' }, x: { canonicalBaseUrl: 'javascript:alert(1)' } } }] };
  const at = 'https://www.youtube.com/results?search_query=%3Cb%3E', html = youtubePage(at, `<script>var ytInitialData = ${JSON.stringify(data)};</script>`);
  assert.match(html, /watch\?v=abcdefghijk">Cats &quot;}&quot; &lt;script&gt;/); assert.match(html, /5 views/); assert.match(html, /watch\?v=ABCDEFGHIJK">Two/); assert.ok(!/<script|javascript:|Bad|<b>/.test(html));
  assert.equal(youtubePage('https://a.org/', 'var ytInitialData = {}'), null); assert.equal(youtubePage(at, 'nothing'), null); assert.equal(youtubePage(at, 'var ytInitialData = {"a": [1'), null); assert.equal(dataAfter('x = {"a":"\\"}"};', 'x =').a, '"}');
  const asked = [], home = await new Network({ settings: () => ({ reader: null }), fetchImpl: async u => { asked.push(u); throw new TypeError('cors'); } }).load('https://youtube.com/'); assert.match(home.html, /name="search_query"/); assert.deepEqual(asked, []);
});
test('bright pictures are turned down, dark ones are left alone', () => {
  const w = 60, h = 40, make = f => Float32Array.from({ length: w * h }, (_, i) => f(i % w, i / w | 0)), mean = a => a.reduce((s, x) => s + x, 0) / a.length, inside = (x, y) => x > 20 && x < 40 && y > 8 && y < 32;
  assert.equal(calmGray(make(() => 0.3), w, h), null);
  const product = calmGray(make((x, y) => inside(x, y) ? 0.5 : 0.97), w, h); assert.equal(product[0], 0); assert.ok(Math.abs(product[20 * w + 30] - 0.5) < 0.01);
  const small = calmGray(make((x, y) => x > 8 && x < 52 && y > 4 && y < 36 ? 0.1 : 0.97), w, h); assert.equal(small[0], 0, 'a white surround is left out of a dark picture too'); assert.equal(calmGray(make((x, y) => y < 12 ? 0.95 : 0.1), w, h), null, 'a sky stays');
  const writing = calmGray(make((x, y) => y % 6 === 3 && x > 5 && x < 55 ? 0.05 : 1), w, h); assert.ok(writing[0] < 0.05); assert.ok(writing[3 * w + 30] > 0.85);
  const photo = calmGray(make((x, y) => 0.6 + 0.3 * ((x * 7 + y * 13) % 10) / 10), w, h); assert.ok(mean(photo) < 0.5); assert.ok(Math.max(...photo) - Math.min(...photo) > 0.2);
});
