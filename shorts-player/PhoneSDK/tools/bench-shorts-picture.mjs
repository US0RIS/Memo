// Compares picture processing on a folder of short clips, through the actual
// encoder and decoder. A computer benchmark: it says nothing about Bluetooth,
// the iPhone or how the lenses look.
// Usage: node bench-shorts-picture.mjs <clip folder> <output folder> [presets] [KB/s list]
// A preset can also be "local=0.7;detail=0.4", and end in +ordered or +diffusion.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { availableParallelism } from 'node:os';
import { Picture, PRESETS } from '../examples/shorts-player/picture.js';
import { Encoder, dither } from '../examples/shorts-player/codec.js';
import { fit } from '../examples/shorts-player/link.js';

const FRAMES = 105;
export function readClip(path, quality = 'full', frames = FRAMES) {
  const probe = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', path]).stdout.toString().trim().split(',').map(Number);
  const g = fit(probe[0] / probe[1], quality), out = spawnSync('ffmpeg', ['-v', 'error', '-i', path, '-frames:v', String(frames), '-vf', `scale=${g.width}:${g.height}:flags=area`, '-pix_fmt', 'rgba', '-f', 'rawvideo', '-'], { maxBuffer: 2 ** 30 }).stdout, size = g.width * g.height * 4;
  return { ...g, aspect: probe[0] / probe[1], frames: Array.from({ length: Math.floor(out.length / size) }, (_, i) => out.subarray(i * size, (i + 1) * size)) };
}
const luma = rgba => { const y = new Uint8Array(rgba.length / 4); for (let i = 0, p = 0; i < y.length; i++, p += 4) y[i] = (rgba[p] * 54 + rgba[p + 1] * 183 + rgba[p + 2] * 19) >> 8; return y; };
export function ssim(a, b, w, h) {
  let total = 0, n = 0;
  for (let y = 0; y + 8 <= h; y += 8) for (let x = 0; x + 8 <= w; x += 8) {
    let sa = 0, sb = 0, aa = 0, bb = 0, ab = 0; for (let j = 0; j < 8; j++) for (let i = 0; i < 8; i++) { const p = a[(y + j) * w + x + i], q = b[(y + j) * w + x + i]; sa += p; sb += q; aa += p * p; bb += q * q; ab += p * q; }
    const ma = sa / 64, mb = sb / 64, va = aa / 64 - ma * ma, vb = bb / 64 - mb * mb, c = ab / 64 - ma * mb; total += (2 * ma * mb + 6.5) * (2 * c + 58.5) / ((ma * ma + mb * mb + 6.5) * (va + vb + 58.5)); n++;
  }
  return total / n;
}
// The world shines through the lenses, so what counts is the ratio between
// neighbouring areas after its light is added. ambient is relative to full white.
const box = (g, w, h) => { const bw = w >> 2, bh = h >> 2, out = new Float32Array(bw * bh); for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) { let s = 0; for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) s += (g[(y * 4 + j) * w + x * 4 + i] / 15) ** 2.2; out[y * bw + x] = s / 16; } return { v: out, w: bw, h: bh }; };
export function visibleEdges(original, shown, w, h, ambient) {
  const o = new Uint8Array(original.length); for (let i = 0; i < o.length; i++) o[i] = original[i] / 17; const a = box(o, w, h), b = box(shown, w, h); let edges = 0, seen = 0;
  for (let y = 0; y < a.h; y++) for (let x = 0; x + 1 < a.w; x++) { const i = y * a.w + x, p = Math.max(a.v[i], a.v[i + 1]) + 0.01, q = Math.min(a.v[i], a.v[i + 1]) + 0.01; if (p / q < 1.35) continue; edges++; const s = Math.max(b.v[i], b.v[i + 1]) + ambient, t = Math.min(b.v[i], b.v[i + 1]) + ambient; if (s / t > 1.08) seen++; }
  return edges ? seen / edges : 1;
}
export function measure(clip, preset, kBps, { params = null, dithering = 'decoder', keep = -1, fps = 30 } = {}) {
  const { width: w, height: h, frames } = clip, picture = new Picture(), encoder = new Encoder(w, h), budget = kBps * 1000 / fps, m = { bytes: 0, process: 0, encode: 0, coding: 0, tonal: 0, flicker: 0, still: 0, crushed: 0, dark: 0, edges: [0, 0, 0], cuts: 0 };
  let last, lastShown, tokens = 0, shot, slow = 0; const warm = 15;
  frames.forEach((rgba, i) => {
    const t0 = performance.now(), y = picture.process(rgba, w, h, { preset, params, bytes: budget }), t1 = performance.now(); let source = y;
    if (dithering === 'ordered') { source = new Uint8Array(y.length); for (let j = 0; j < y.length; j++) source[j] = dither(y[j], j % w, (j / w) | 0) * 17; }
    if (dithering === 'diffusion') { const e = Float32Array.from(y); source = new Uint8Array(y.length); for (let j = 0; j < e.length; j++) { const q = Math.min(15, Math.max(0, Math.round(e[j] / 17))) * 17, d = e[j] - q; source[j] = q; if ((j + 1) % w) e[j + 1] += d * 7 / 16; if (j + w < e.length) { if (j % w) e[j + w - 1] += d * 3 / 16; e[j + w] += d * 5 / 16; if ((j + 1) % w) e[j + w + 1] += d / 16; } } }
    tokens = Math.min(tokens + budget, budget * 6); const f = encoder.encode(source, { key: i === 0, targetBytes: i === 0 ? Math.min(9000, Math.max(2500, budget * 4)) : Math.min(9000, Math.max(300, Math.min(tokens, budget * 1.6))) }), t2 = performance.now(); tokens -= f.data.length;
    const original = luma(rgba), eight = encoder.rec, shown = new Uint8Array(eight.length); for (let j = 0; j < eight.length; j++) shown[j] = dither(eight[j], j % w, (j / w) | 0); if (i === keep) shot = { shown: Uint8Array.from(shown), original };
    if (picture.cut) m.cuts++;
    if (i >= warm) {
      m.bytes += f.data.length; m.process += t1 - t0; m.encode += t2 - t1; slow = Math.max(slow, t2 - t0);
      const s8 = eight;
      m.coding += ssim(y, s8, w, h); m.tonal += ssim(original, s8, w, h); [0.02, 0.2, 0.8].forEach((a, k) => { m.edges[k] += visibleEdges(original, shown, w, h, a); });
      for (let j = 0; j < y.length; j += 3) { if (original[j] > 12 && original[j] < 50) { m.dark++; if (shown[j] === 0) m.crushed++; } if (Math.abs(original[j] - last[j]) <= 2) { m.still++; if (Math.abs(shown[j] - lastShown[j]) >= 1) m.flicker++; } }
    }
    last = original; lastShown = Uint8Array.from(shown);
  });
  const n = frames.length - warm, r = (v, d = 3) => +v.toFixed(d);
  return { kBps: r(m.bytes * fps / n / 1000, 1), processMs: r(m.process / n, 2), encodeMs: r(m.encode / n, 2), slowestMs: r(slow, 1), coding: r(m.coding / n), tonal: r(m.tonal / n), edgesDim: r(m.edges[0] / n), edgesOffice: r(m.edges[1] / n), edgesBright: r(m.edges[2] / n), flicker: r(m.flicker / Math.max(1, m.still), 4), crushed: r(m.crushed / Math.max(1, m.dark)), cuts: m.cuts, shot };
}
export function pgm(rows, w, h) { return Buffer.concat([Buffer.from(`P5 ${w} ${h} 255\n`), rows]); }

if (!isMainThread && workerData?.presets) {
  const { file, name, presets, rates, out } = workerData, clip = readClip(file), rows = [], shots = [];
  for (const rate of rates) for (const preset of presets) { const [p, d] = preset.split('+'), params = p.includes('=') ? { ...PRESETS.natural, ...Object.fromEntries(p.split(';').map(x => { const [k, v] = x.split('='); return [k, +v]; })) } : null, { shot, ...r } = measure(clip, p, rate, { params, dithering: d ?? 'decoder', keep: 60 }); rows.push({ clip: name, preset, limit: rate, ...r }); if (rate === rates.at(-1)) shots.push(shot); }
  const { width: w, height: h } = clip, sheet = Buffer.alloc((w + 6) * (shots.length + 1) * h, 90), W = (w + 6) * (shots.length + 1);
  const put = (image, column, k) => { for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) sheet[y * W + column * (w + 6) + x] = image[y * w + x] * k; };
  put(shots[0].original, 0, 1); shots.forEach((s, i) => put(s.shown, i + 1, 17)); writeFileSync(`${out}/${name}.pgm`, pgm(sheet, W, h)); parentPort.postMessage(rows);
} else if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [folder, out, presets = Object.keys(PRESETS).join(',') + ',auto', rates = '45'] = process.argv.slice(2); mkdirSync(out, { recursive: true });
  const files = readdirSync(folder).filter(f => /\.(mkv|mp4|webm|mov)$/.test(f)), queue = [...files], rows = [];
  await Promise.all(Array.from({ length: Math.min(files.length, Math.max(1, Math.floor(availableParallelism() / 2))) }, async () => { while (queue.length) { const f = queue.shift(); rows.push(...await new Promise((resolve, reject) => { const w = new Worker(fileURLToPath(import.meta.url), { workerData: { file: `${folder}/${f}`, name: f.replace(/\.\w+$/, ''), presets: presets.split(','), rates: rates.split(',').map(Number), out } }); w.once('message', resolve); w.once('error', reject); })); } }));
  writeFileSync(`${out}/results.json`, JSON.stringify(rows, null, 1)); const cols = ['kBps', 'coding', 'tonal', 'edgesDim', 'edgesOffice', 'edgesBright', 'flicker', 'crushed', 'processMs', 'encodeMs', 'slowestMs', 'cuts'];
  const line = (a, b, r) => console.log(`${a.padEnd(11)}${b.padEnd(18)}${cols.map(c => String(r[c]).padStart(12)).join('')}`); line('clip', 'preset@KB/s', Object.fromEntries(cols.map(c => [c, c])));
  for (const r of [...rows].sort((a, b) => a.clip.localeCompare(b.clip))) line(r.clip, `${r.preset}@${r.limit}`, r);
  for (const rate of rates.split(',')) for (const p of presets.split(',')) { const s = rows.filter(r => r.preset === p && r.limit === +rate); line('MEAN', `${p}@${rate}`, Object.fromEntries(cols.map(c => [c, +(s.reduce((t, r) => t + r[c], 0) / s.length).toFixed(4)]))); }
}
