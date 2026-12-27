// Browser Studio + the actual glasses C plugin, joined by a rate-limited link.
// Evidence about software behaviour only, never about Bluetooth or glasses speed.
// Usage: node verify-shorts-player-browser.mjs [features|sync|mix|commons|bluesky|peertube|links] [KB/s] [output directory]
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Glasses } from './test/shorts-player-host.mjs';
const [source = 'sync', rate = '60', out] = process.argv.slice(2), kBps = Number(rate), latency = 25;
const name = process.env.PLAYWRIGHT_MODULE ?? 'playwright', { chromium } = await import(name.startsWith('/') ? pathToFileURL(name) : name);
const root = fileURLToPath(new URL('../', import.meta.url)), port = 20000 + process.pid % 20000;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const server = spawn(process.execPath, [`${root}tools/run-browser-studio.mjs`, '--plugin', process.env.SHORTS_PLUGIN ?? `${root}examples/shorts-player`, '--port', String(port)], { stdio: ['ignore', 'pipe', 'inherit'] });
const glasses = new Glasses(); let stopped = false, browser, ticker, page, linkFree = 0; const errors = [];
try {
  await new Promise((resolve, reject) => { server.stdout.once('data', resolve); server.once('exit', c => reject(new Error(`server ${c}`))); });
  assert.equal(await glasses.started, 0);
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_EXECUTABLE, args: ['--autoplay-policy=user-gesture-required'] });
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, locale: 'en-US' });
  page.on('pageerror', e => errors.push(e.message)); page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  const start = performance.now(), deliver = list => { if (list.length) setTimeout(() => page.evaluate(a => a.forEach(b => globalThis.shortsRuntime?.emitPluginMessage(0x5357, Uint8Array.from(b))), list.map(b => [...b])).catch(() => {}), latency); };
  await page.exposeFunction('__glasses', async base64 => {
    const data = Buffer.from(base64, 'base64'), now = performance.now(); linkFree = Math.max(now, linkFree) + data.length * 1.02 / kBps;
    await sleep(linkFree - now + latency); if (!stopped) deliver(await glasses.message(data)); await sleep(latency);
  });
  await page.route('**/studio.js', async route => {
    const response = await route.fetch(); let body = await response.text();
    body = body.replace('function subscribeRuntime() {', 'function subscribeRuntime() { globalThis.shortsRuntime=runtime; runtime.pluginMessageHandler=({data})=>{let s="";for(const b of data)s+=String.fromCharCode(b);return globalThis.__glasses(btoa(s));};');
    await route.fulfill({ response, body });
  });
  // Failing hosts: one never answers, one forbids cross-origin reads.
  const clip = readFileSync(`${root}examples/shorts-player/media/sync-test.webm`), type = { 'content-type': 'video/webm' };
  await page.route('https://clips.test/**', route => { const u = route.request().url(); if (u.includes('hang')) return; return route.fulfill({ body: clip, headers: { ...type, 'access-control-allow-origin': u.includes('blocked') ? 'https://other.test' : '*' } }); });
  let busy = false; ticker = setInterval(async () => { if (busy) return; busy = true; try { deliver(await glasses.step(performance.now() - start)); } catch { /* closing */ } busy = false; }, 16);
  await page.goto(`http://127.0.0.1:${port}`); await page.locator('dialog').waitFor();
  for (const box of await page.locator('dialog input').all()) await box.check(); await page.locator('dialog button').first().click();
  const frame = page.frameLocator('#plugin-frame'); await frame.locator('#link.ready').waitFor({ timeout: 10000 });
  await page.evaluate(() => { const f = document.querySelector('#plugin-frame'); f.style.width = '390px'; f.style.height = '844px'; });
  const read = fn => page.evaluate(`(${fn})(document.querySelector('#plugin-frame').contentWindow.shorts)`);
  const shots = async label => { if (!out) return; mkdirSync(out, { recursive: true }); await page.locator('#plugin-frame').screenshot({ path: `${out}/${label}-phone.png` }); };
  // First launch: the introduction, once.
  await frame.locator('#guide').waitFor(); for (let i = 0; i < 4; i++) { await shots(`guide-${i}`); await frame.locator('#guide-next').click(); } assert.equal(await frame.locator('#guide').isVisible(), false);
  await shots('home'); assert.equal(await frame.locator('#controls').isVisible(), false);
  const fits = async where => { const wide = await frame.locator('body').evaluate(b => [...b.querySelectorAll('*')].filter(e => e.offsetParent && e.getBoundingClientRect().right > innerWidth + 1).map(e => e.id || e.className)); assert.deepEqual(wide, [], `${where} fits the width`); };
  await fits('home');
  if (source === 'features') {
    // Liking, saving, captions, framing, speed, downloads and offline playback
    // through the real screens, on videos served by this check.
    const click = id => frame.locator(`#${id}`).click(), words = async () => (await glasses.screen()).map(o => o.text).filter(Boolean), press = n => glasses.button(1, n).then(deliver);
    const item = (n, more = '') => `{id:'commons:t${n}',title:'Test ${n}',credit:'Maker · CC0',creator:{key:'commons:Maker${n % 2}',name:'Maker ${n % 2}'},download:${n !== 2},page:'https://clips.test/p',duration:12,sources:[{url:'https://clips.test/good.webm?${n}',type:'video/webm'}]${more}}`;
    const cues = "WEBVTT\\n\\n00:00.000 --> 00:11.000\\nCaptions beside the video", list = `[${[1, 2, 3, 4, 5, 6, 7, 8].map(n => item(n, n === 1 ? `,captionText:'${cues}'` : '')).join(',')}]`;
    await click('open-feed'); await frame.locator('[value=links]').check(); await frame.locator('#links').fill('https://clips.test/good.webm'); await frame.locator('#feed .primary').click();
    const wait = async (what, fn, ms = 9000) => { for (const end = performance.now() + ms; performance.now() < end; await sleep(80)) if (await fn()) return; throw new Error(`Timed out: ${what}; ${JSON.stringify(await words())}`); };
    const seen = text => wait(`"${text}" on the glasses`, async () => (await words()).includes(text)), phone = (what, fn) => wait(what, () => read(fn));
    await phone('first video', 's=>s.player.playing'); await read(`s=>{let d=0;return s.player.start({name:'t',async more(){return d++?[]:${list}}})}`); await phone('test feed', "s=>s.player.item?.id==='commons:t1'&&s.link.showing");
    await seen('Captions beside the video'); const save = async label => { if (!out) return; mkdirSync(out, { recursive: true }); const fb = await glasses.frame(), gray = Buffer.alloc(210000); for (let i = 0; i < gray.length; i++) gray[i] = (i & 1 ? fb[i >> 1] & 15 : fb[i >> 1] >> 4) * 17; writeFileSync(`${out}/${label}.pgm`, Buffer.concat([Buffer.from('P5 600 350 255\n'), gray])); await shots(label); };
    await save('captions'); await press(1); await seen('Not for me'); assert.ok(!(await words()).includes('Captions beside the video')); await save('menu');
    await press(2); await sleep(150); await press(2); await sleep(150); await press(1); await phone('liked', "s=>s.library.data.liked[0]?.id==='commons:t1'"); await seen('Liked'); assert.equal(await frame.locator('#like').getAttribute('aria-pressed'), 'true');
    await press(2); await sleep(150); await press(1); await phone('saved', "s=>s.library.data.saved[0]?.id==='commons:t1'"); await seen('Saved'); assert.equal(await read('s=>s.player.wanted'), false, 'still paused'); await save('menu-done');
    await click('open-more'); await shots('more'); await fits('more'); await click('more-download'); await frame.locator('#more-note').filter({ hasText: 'Wi-Fi' }).waitFor(); await click('more-download'); await phone('downloaded', "s=>s.offline.has('commons:t1')"); await frame.locator('#download-label').filter({ hasText: 'Downloaded' }).waitFor();
    await click('more-follow'); await frame.locator('#more-screen [data-close]').click();
    // "Not for me" removes it and moves on.
    await press(2); await sleep(150); await press(2); await sleep(150); await press(1); await phone('moved on', "s=>s.player.item?.id==='commons:t2'&&s.player.playing"); assert.equal(await read("s=>s.library.data.hidden[0]"), 'commons:t1');
    await click('open-more'); assert.ok(await frame.locator('#more-download').isDisabled(), 'no permission, no download'); await click('more-block'); await phone('blocked person gone', "s=>s.player.item?.creator.key==='commons:Maker1'&&!s.player.items.slice(s.player.index).some(x=>x.creator.key==='commons:Maker0')");
    // Smart crop and speed while it plays.
    await click('open-settings'); await frame.locator('[data-open=picture-settings]').click(); await frame.locator('[name=framing][value=fill]').check(); await frame.locator('[name=framing][value=smart]').check(); await frame.locator('#picture-settings [data-close]').click();
    await frame.locator('[data-open=playback-settings]').click(); await frame.locator('#speed').selectOption('1.5'); await frame.locator('#playback-settings [data-close]').click(); await frame.locator('#settings-screen [data-close]').click();
    const t0 = await read('s=>[s.player.video.currentTime,performance.now()]'); await sleep(2500); const t1 = await read('s=>[s.player.video.currentTime,performance.now()]'), speed = (t1[0] - t0[0]) * 1000 / (t1[1] - t0[1]); assert.ok(speed > 1.3 && speed < 1.7, `speed ${speed}`);
    // Impatient browsing: exactly one video plays, and the glasses show it.
    await read(`s=>{let d=0;return s.player.start({name:'t',async more(){return d++<4?${list}.map(x=>({...x,id:x.id+'-'+d,creator:{key:'commons:x'+x.id+d,name:'x'}})):[]}})}`); for (let i = 0; i < 25; i++) { await read(`s=>s.player.${i % 5 === 4 ? 'previous' : 'next'}()`); await sleep(40); }
    await phone('settled', 's=>s.player.playing&&s.link.showing'); assert.equal(await read('s=>s.player.videos.filter(v=>!v.paused).length'), 1);
    // Restart without any network for videos: the download still plays.
    await sleep(600); await page.route('https://clips.test/**', route => route.abort()); await page.locator('#plugin-frame').evaluate(f => f.contentWindow.location.reload()); await frame.locator('#link.ready').waitFor({ timeout: 10000 });
    await click('open-library'); await shots('library'); await fits('library'); assert.equal(await frame.locator('#library-list .item').count(), 1, 'saved video is remembered'); await frame.locator('[data-tab=history]').click(); assert.ok(await frame.locator('#library-list .item').count() > 1); await shots('history');
    await frame.locator('[data-tab=offline]').click(); await shots('offline'); await frame.locator('#library-list .item button').first().click(); await phone('plays offline', "s=>s.player.item?.local&&s.player.playing&&s.link.showing"); await seen('Captions beside the video');
    await click('open-settings'); await frame.locator('[data-open=feed-settings]').click(); await frame.locator('[data-open=people-screen]').click(); await shots('people'); assert.equal(await frame.locator('#blocked-list .item').count(), 1);
    assert.deepEqual(errors.filter(e => !/favicon|404|clips\.test|ERR_FAILED/.test(e)), []); console.log('browser check passed features'); throw Object.assign(new Error('done'), { done: true });
  }
  if (source === 'sync') {
    await frame.locator('#open-settings').click(); await shots('settings'); await fits('settings');
    for (const id of ['feed-settings', 'picture-settings', 'glasses-settings', 'playback-settings', 'privacy-settings']) { await frame.locator(`[data-open=${id}]`).click(); await shots(id); await fits(id); await frame.locator(`#${id} [data-close]`).click(); }
    await frame.locator('#open-advanced').click(); await shots('advanced'); await fits('advanced');
    await frame.locator('#sync').click(); await sleep(500); await frame.locator('#advanced-screen [data-close]').click(); await frame.locator('#settings-screen [data-close]').click();
  } else {
    await frame.locator('#open-feed').click(); await shots('feeds'); await fits('feeds');
    if (source === 'links') {
      await frame.locator('[value=links]').check(); await frame.locator('#feed .primary').click(); assert.equal(await frame.locator('#feed-error').textContent(), 'Add at least one video link'); await shots('feed-error');
      await frame.locator('#links').fill(process.env.SHORTS_LINKS ?? 'https://clips.test/hang.webm https://clips.test/blocked.webm https://clips.test/good.webm');
    }
    if (['mix', 'commons', 'bluesky', 'peertube'].includes(source)) { await frame.locator(`[name=source][value=${source}]`).check(); assert.ok(await frame.locator('#topic').isVisible()); }
    await frame.locator('#feed .primary').click();
    assert.equal(await frame.locator('#feed-screen').isVisible(), false);
  }
  const until = async (what, fn, ms = 25000) => { for (const end = performance.now() + ms; performance.now() < end; await sleep(100)) if (await read(fn)) return; throw new Error(`Timed out: ${what}; ${JSON.stringify(await read('s=>({status:s.player.status,index:s.player.index,items:s.player.items.length,message:document.querySelector("#plugin-frame").contentDocument.querySelector("#message").textContent})'))}`); };
  await until('frames shown', 's=>s.link.report?.presented+(s.link.stats.unchanged??0)>20');
  const shot = async label => {
    if (!out) return; mkdirSync(out, { recursive: true });
    const fb = await glasses.frame(), gray = Buffer.alloc(210000); for (let i = 0; i < gray.length; i++) gray[i] = (i & 1 ? fb[i >> 1] & 15 : fb[i >> 1] >> 4) * 17;
    writeFileSync(`${out}/${label}.pgm`, Buffer.concat([Buffer.from('P5 600 350 255\n'), gray])); await page.locator('#plugin-frame').screenshot({ path: `${out}/${label}-phone.png` });
  };
  // Unchanged pictures are not sent again, but they are what the video shows.
  const snap = () => read('s=>({r:s.link.report&&{...s.link.report,presented:s.link.report.presented+(s.link.stats.unchanged??0)},s:{...s.link.stats},p:{...s.player.stats},item:s.player.item?.title,index:s.player.index,delay:s.link.delay,rate:s.link.rate,audioDelay:s.player.audioDelay,quality:s.link.quality,audio:s.player.audio?.state,next:s.player.videos[Math.max(0,s.player.loaded.findIndex(x=>x&&x.item===s.player.items[s.player.index+1]))].readyState})');
  if (source === 'links' && !process.env.SHORTS_LINKS) assert.equal((await read('s=>s.player.index')), 2, 'failing videos are skipped');
  await sleep(1500); const a = await snap(); await sleep(8000); const b = await snap(), dt = ((b.r.glassMs - a.r.glassMs) >>> 0) / 1000; await shot('playing'); assert.equal(await frame.locator('#link-title').textContent(), 'Playing on your glasses');
  console.log(JSON.stringify({ where: 'Mac Chrome + native C plugin + modelled link', source, linkKBps: kBps, shownFps: +((b.r.presented - a.r.presented) / dt).toFixed(1), lateOnGlasses: b.r.skipped - a.r.skipped, lost: b.r.dropped - a.r.dropped, phoneSkips: b.s.linkSkips - a.s.linkSkips, sentKBps: +((b.s.bytes - a.s.bytes) / dt / 1000).toFixed(1), encodeMs: +((b.s.encodeMs - a.s.encodeMs) / (b.s.sent - a.s.sent)).toFixed(2), captureMs: +((b.p.captureMs - a.p.captureMs) / (b.p.frames - a.p.frames)).toFixed(2), delayMs: b.delay, audioDelayMs: b.audioDelay, audio: b.audio, quality: b.quality, stalls: b.p.stalls, item: b.item }));
  assert.ok(b.r.presented > a.r.presented + 40, 'video keeps moving'); assert.equal(b.audio, 'running');
  // Pause and resume from the glasses button, then browse from the ring.
  deliver(await glasses.button(1, 1)); await until('pause', 's=>!s.player.playing&&s.link.confirmed'); await sleep(1700); await shot('paused'); assert.equal(await frame.locator('#message').textContent(), 'Paused'); assert.equal(await frame.locator('#toggle').getAttribute('aria-label'), 'Play');
  const still = (await snap()).r.presented; await sleep(1200); assert.equal((await snap()).r.presented, still); deliver(await glasses.button(1, 1)); await until('resume', 's=>s.player.playing');
  if (source === 'commons') {
    const swipe = value => glasses.input(31, { phase: 3, source: 2, axis: 7, value }).then(deliver), latencies = []; let index = (await snap()).index;
    for (let i = 0; i < 4; i++) {
      await sleep(3000); const before = await snap(), t = performance.now(); await swipe(-1); await until('next video', `s=>s.player.index>${index}&&s.link.report.epoch===s.link.epoch&&s.link.report.presented+(s.link.stats.unchanged??0)>${before.r.presented + 2}&&s.player.playing`);
      latencies.push({ ms: Math.round(performance.now() - t), prefetched: before.next >= 3 }); index = (await snap()).index;
    }
    console.log('swipe to moving picture', JSON.stringify(latencies)); await shot('next'); await sleep(500); await swipe(1); await until('previous video', `s=>s.player.index<${index}`);
  }
  await frame.locator('#pocket').click(); assert.ok(await frame.locator('#cover').isVisible()); const c = await snap(); await sleep(1500); assert.ok((await snap()).r.presented > c.r.presented + 15, 'plays under the pocket cover');
  await frame.locator('#cover').click({ delay: 1200 }); assert.equal(await frame.locator('#cover').isVisible(), false);
  if (source === 'sync') {
    // Settings and a closed glasses app, while a video plays.
    await frame.locator('#open-settings').click(); const d = await snap(); await sleep(1500); assert.ok((await snap()).r.presented > d.r.presented + 15, 'plays under the settings screen'); await frame.locator('#settings-screen [data-close]').click();
    deliver(await glasses.button(1, 3)); stopped = true; await glasses.command('X'); await until('exit', "s=>!s.player.wanted&&!s.link.connected"); await sleep(300); assert.equal(await frame.locator('#link-title').textContent(), 'Closed on your glasses'); assert.equal(await frame.locator('#toggle').isDisabled(), true); await shots('closed');
    await sleep(2500); await glasses.command('O'); stopped = false; await until('reopened', 's=>s.link.confirmed'); await sleep(300); assert.equal(await frame.locator('#toggle').isDisabled(), false);
    await frame.locator('#toggle').click(); await until('plays again', "s=>s.player.playing&&s.link.showing");
  }
  if (source === 'mix') {
    // Every group on the settings page, operated while a video plays.
    const click = id => frame.locator(`#${id}`).click(), on = id => frame.locator(`#${id}`).isChecked(), words = async () => (await glasses.screen()).map(o => o.text).filter(Boolean);
    const box = await read('s=>({w:s.player.video.videoWidth,h:s.player.video.videoHeight})'); await click('open-settings'); await frame.locator('[data-open=feed-settings]').click(); await fits('feed settings');
    for (const [i, id] of ['mixBluesky', 'safe'].entries()) { await frame.locator(`#${id}`).scrollIntoViewIfNeeded(); await shots(`settings-${i}`); }
    assert.equal(await frame.locator('#mixPexels').isDisabled(), true, 'Pexels needs a key');
    await click('mixBluesky'); await click('mixPeertube'); await click('mixCommons'); assert.equal(await on('mixCommons'), true, 'one source always stays'); assert.ok(await frame.locator('#sources-note').isVisible()); await shots('settings-one-source');
    await click('safe'); assert.equal(await on('safe'), true, 'showing sensitive videos needs a second step'); assert.ok(await frame.locator('#adult').isVisible()); await shots('settings-adult'); await fits('adult notice');
    assert.equal(await on('oneLanguage'), true); assert.match(await frame.locator('#language-hint').textContent(), /^Shows English,/);
    await click('adult-no'); assert.equal(await frame.locator('#adult').isVisible(), false); assert.equal(await on('safe'), true); await click('safe'); await click('adult-yes'); assert.equal(await on('safe'), false); await click('safe'); assert.equal(await on('safe'), true);
    await frame.locator('#interests').fill('cats, trains'); await frame.locator('#hideWords').fill('zebra'); await click('oneLanguage'); await click('oneLanguage'); await frame.locator('#feed-settings [data-close]').click();
    await frame.locator('[data-open=picture-settings]').click(); await frame.locator('[name=picture][value=sharp]').check(); await frame.locator('[name=look][value=contrast]').check(); await frame.locator('#picture-settings [data-close]').click();
    await frame.locator('[data-open=glasses-settings]').click(); await click('sideControls'); await click('sideTitle'); await frame.locator('#glasses-settings [data-close]').click(); assert.equal(await read('s=>s.player.picture.preset'), 'contrast');
    assert.equal(await read('s=>s.link.priority'), 'sharp'); await sleep(1500); const e = await snap(), seen = await words(); assert.ok(e.r.presented > b.r.presented + 15, 'plays while settings change');
    const roomy = box.w / box.h < 0.6; if (roomy) assert.ok(seen.includes('Pause') && seen.includes('Next'), `controls beside the video: ${seen}`); await shot('always-controls'); console.log('beside the video', JSON.stringify(box), JSON.stringify(seen));
    const index = (await snap()).index; await frame.locator('#settings-screen [data-close]').click(); await until('new videos', `s=>s.player.items.length>${index + 1}`);
    assert.deepEqual(await read(`s=>[...new Set(s.player.items.slice(${index + 1}).map(x=>x.id.split(':')[0]))]`), ['commons'], 'later videos come from the chosen source only'); assert.equal((await snap()).index, index, 'the current video keeps playing');
    await click('next'); await until('next from the new feed', `s=>s.player.index>${index}&&s.player.playing&&s.link.showing`);
    const learned = await read("s=>s.gm.storage.get('taste')"); assert.ok(Object.keys(learned.value ?? {}).length > 0, 'learns from what was watched');
    await page.locator('#plugin-frame').evaluate(f => f.contentWindow.location.reload()); await frame.locator('#link.ready').waitFor({ timeout: 10000 }); assert.equal(await frame.locator('#guide').isVisible(), false, 'the introduction appears once'); await click('open-settings'); await frame.locator('[data-open=feed-settings]').click();
    assert.deepEqual([await on('mixBluesky'), await on('mixCommons'), await on('sideControls'), await on('safe'), await frame.locator('[name=picture][value=sharp]').isChecked(), await frame.locator('#interests').inputValue(), await frame.locator('#hideWords').inputValue()], [false, true, true, true, true, 'cats, trains', 'zebra'], 'settings survive a restart');
    await click('forget'); await sleep(300); assert.deepEqual((await read("s=>s.gm.storage.get('taste')")).value, {}, 'forgets on request');
  }
  if (process.env.SHORTS_BENCHMARK) {
    await frame.locator('#open-settings').click(); await frame.locator('#open-advanced').click(); await frame.locator('#place').selectOption('simulator'); await frame.locator('#bench').click();
    await frame.locator('#result').waitFor({ timeout: 90000 }); const result = JSON.parse(await frame.locator('#result').inputValue()); console.log(JSON.stringify(result));
    assert.ok(!JSON.stringify(result).includes('"error"'), 'every benchmark step finished'); assert.equal(result.place, 'simulator');
  }
  // The PeerTube feed tries each site first; refusals and dead sites are expected there.
  if (source === 'peertube') {
    await read("s=>s.gm.storage.set('settings',{source:'peertube',topic:'cat',offset:40})"); await page.locator('#plugin-frame').evaluate(f => f.contentWindow.location.reload());
    await frame.locator('#feed-name').filter({ hasText: 'PeerTube, cat' }).waitFor({ timeout: 8000 }); assert.equal(await frame.locator('#offset').inputValue(), '40', 'settings survive a restart');
  }
  assert.deepEqual(errors.filter(e => !/favicon|404|clips\.test|ERR_FAILED/.test(e) && !(['mix', 'peertube'].includes(source) && /CORS policy|Failed to load resource/.test(e))), []); console.log('browser check passed', source);
} catch (error) { if (!error.done) { if (page) console.log('state', JSON.stringify(await page.evaluate(() => { const s = document.querySelector('#plugin-frame').contentWindow.shorts, p = s.player; return { index: p.index, active: p.active, wanted: p.wanted, playing: p.playing, status: p.status, last: p.lastTime, anchor: p.anchor, inflight: s.link.inflight, stats: s.link.stats, needKey: s.link.needKey, epoch: s.link.epoch, report: s.link.report, videos: p.videos.map(v => ({ t: v.currentTime, d: v.duration, paused: v.paused, ready: v.readyState, net: v.networkState, watching: v.watching, src: v.currentSrc.slice(-60), err: v.error?.message })) }; }).catch(e => e.message)));
  console.log('FAILED', error.message.slice(0, 1200), errors.slice(0, 5)); process.exitCode = 1; if (out && page) await page.screenshot({ path: `${out}-failure.png` }).catch(() => {}); } }
finally { clearInterval(ticker); await browser?.close(); server.kill(); Glasses.killAll(); }
