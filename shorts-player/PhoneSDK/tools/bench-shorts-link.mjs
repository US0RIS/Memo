// Plays clips over a modelled Bluetooth link to the real glasses C plugin, in
// virtual time, and compares versions of the phone code at several byte rates.
// The model's rate and delay are inputs: nothing here predicts real Bluetooth.
// Usage: node bench-shorts-link.mjs <clip folder> <result.json> <KB/s list> <name=app folder>...
import { readdirSync, existsSync, writeFileSync } from 'node:fs';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { Glasses, World } from './test/shorts-player-host.mjs';
import { readClip, ssim } from './bench-shorts-picture.mjs';

const FPS = 30, SECONDS = 7, WARMUP = 3;
// The contrast stretch of version 1.0.0, for its row in the comparison.
class Stretch {
  process(rgba) {
    const out = this.out?.length === rgba.length / 4 ? this.out : (this.out = new Uint8Array(rgba.length / 4)), histogram = new Uint32Array(256), lut = this.lut ??= new Uint8Array(256);
    for (let i = 0, p = 0; i < out.length; i++, p += 4) { const y = (rgba[p] * 54 + rgba[p + 1] * 183 + rgba[p + 2] * 19) >> 8; out[i] = y; histogram[y]++; }
    const cut = out.length * 0.01; let lo = 0, hi = 255, sum = 0;
    while (lo < 100 && (sum += histogram[lo]) < cut) lo++;
    sum = 0; while (hi > 140 && (sum += histogram[hi]) < cut) hi--;
    const l = this.levels ??= { lo, hi }; l.lo += (lo - l.lo) * 0.04; l.hi += (hi - l.hi) * 0.04;
    const a = Math.round(l.lo / 4) * 4, b = Math.round(l.hi / 4) * 4; for (let v = 0; v < 256; v++) lut[v] = Math.min(255, Math.max(0, Math.round((v - a) * 255 / (b - a))));
    for (let i = 0; i < out.length; i++) out[i] = lut[out[i]]; return out;
  }
}
async function play(clips, code, kBps, look) {
  const load = f => import(pathToFileURL(resolve(code, f))), { GlassesLink } = await load('link.js'), { STATE } = await load('protocol.js');
  const picture = existsSync(resolve(code, 'picture.js')) ? new (await load('picture.js')).Picture() : new Stretch();
  const world = new World({ kBps }), g = new Glasses(); await g.started;
  const link = new GlassesLink(world.attach(g), { now: () => world.time, setTimer: (f, ms) => world.every(ms, f), clearTimer: h => { h.on = false; } });
  if (process.env.CUT_SHARE) link.cutShare = +process.env.CUT_SHARE; await world.advance(1200); link.open({ title: 'bench' }); link.setState(STATE.playing);
  const aspect = clips.full.aspect; let after = 0, fresh = 0, freshCount = 0, n = 0, last = -1, quality = 0, scored = 0, cpu = 0, processed = 0; const pace = [];
  const frame = () => {
    // Same pacing rule as player.js.
    const t = n++ * 1000 / FPS, due = last < 0 || t - last >= 870 / link.fps;
    if (due && link.ready()) { const q = link.geometry(aspect), clip = clips.fast.width === q.width ? clips.fast : clips.full, i = n % (2 * clip.frames.length - 2), rgba = clip.frames[i < clip.frames.length ? i : 2 * clip.frames.length - 2 - i]; last = t;
      const start = performance.now(), y = picture.process(rgba, q.width, q.height, { preset: look, bytes: link.budget / link.fps }); link.sendFrame(y, q, world.time, { cut: picture.cut }); cpu += performance.now() - start; processed++;
      if (picture.cut) after = 6; else after--; if (n % 5 === 0 || after > 0) { const shown = link.encoder.ideal ?? link.encoder.rec; /* 8 bits per pixel, also in the versions before 3.0 */ const v = ssim(y, shown, q.width, q.height); if (after > 0) { fresh += v; freshCount++; } if (n % 5 === 0) { quality += v; scored++; } } }
    world.at(world.time + 1000 / FPS, frame);
  };
  frame(); await world.advance(WARMUP * 1000); const a = { ...link.report }, s = { ...link.stats }; await world.advance(SECONDS * 1000); const b = link.report, dt = (b.glassMs - a.glassMs >>> 0) / 1000;
  const heap = (await g.counters()).heapPeak, still = (link.stats.unchanged ?? 0) - (s.unchanged ?? 0);
  const out = { fps: (b.presented - a.presented + still) / dt, KBps: (link.stats.bytes - s.bytes) / SECONDS / 1000, coding: quality / scored, afterCut: freshCount ? fresh / freshCount : quality / scored, late: b.skipped - a.skipped, lost: b.dropped - a.dropped, busy: link.stats.linkSkips - s.linkSkips, delayMs: link.playout, cpuMs: cpu / processed, heapKiB: heap / 1024, size: `${link.encoder.width}x${link.encoder.height}` };
  link.close(); await g.command('X'); await g.close(); return out;
}
if (!isMainThread) {
  const { path, rates, versions } = workerData, clips = { full: readClip(path, 'full', 90), fast: readClip(path, 'fast', 90) }, rows = [];
  for (const [name, code] of versions) for (const r of rates) rows.push({ clip: path.split('/').pop().replace(/\.\w+$/, ''), version: name, link: r, ...await play(clips, code, r, 'auto') });
  parentPort.postMessage(rows);
} else if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [folder, out, list, ...names] = process.argv.slice(2), rates = list.split(',').map(Number), versions = names.map(x => x.split('=')), files = readdirSync(folder).filter(f => /\.(mkv|mp4|webm)$/.test(f)).sort(), rows = [], queue = [...files];
  await Promise.all(Array.from({ length: 5 }, async () => { for (let f; (f = queue.shift());) rows.push(...await new Promise((ok, bad) => { const w = new Worker(fileURLToPath(import.meta.url), { workerData: { path: `${folder}/${f}`, rates, versions } }); w.once('message', ok); w.once('error', bad); })); }));
  writeFileSync(out, JSON.stringify(rows, null, 1)); const cols = ['fps', 'KBps', 'coding', 'afterCut', 'late', 'lost', 'busy', 'delayMs', 'cpuMs', 'heapKiB'];
  console.log(['link', 'version', 'worstFps', ...cols].map(x => x.padStart(9)).join('')); for (const r of rates) for (const [v] of versions) { const l = rows.filter(x => x.link === r && x.version === v); console.log([r, v, Math.min(...l.map(x => x.fps)).toFixed(1), ...cols.map(c => (l.reduce((s, x) => s + x[c], 0) / l.length).toFixed(c === 'coding' || c === 'afterCut' ? 3 : 1))].map(x => String(x).padStart(9)).join('')); }
}
