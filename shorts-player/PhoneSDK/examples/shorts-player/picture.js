// Prepares video for a transparent, 16-level, single-colour display.
//   luma > scene cut > noise reduction > tone > local contrast > sharpening
// All state follows the picture slowly and jumps only at a cut, and curves
// change in steps, so that still areas stay still: every change costs
// bandwidth and is seen as flicker. Buffers are reused between frames.
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;

// stretch: how much of the unused range is reclaimed. gamma: how strongly mid
// tones move to a comfortable level. local, detail: two kinds of local contrast.
// knee: keeps separation in shadows. sharpen, noise: 0 to 1.
export const PRESETS = Object.freeze({
  off: { stretch: 0, gamma: 0, local: 0, detail: 0, sharpen: 0, noise: 0 },
  natural: { stretch: 0.5, gamma: 0.15, local: 0, detail: 0, sharpen: 0, noise: 0.7 },
  contrast: { stretch: 1, gamma: 0.6, local: 0.35, detail: 0.35, sharpen: 0.25, noise: 0.8 },
  sharp: { stretch: 0.8, gamma: 0.3, local: 0, detail: 0.25, sharpen: 0.8, noise: 0.5 },
});
const KEYS = Object.keys(PRESETS.off);

export class Picture {
  constructor() { this.preset = 'auto'; this.reset(); }
  // Forget the last video.
  reset() { this.past = null; this.tone = null; this.grid = null; this.params = null; this.cutAt = -1e9; this.frame = 0; }

  #size(w, h) {
    if (this.w === w && this.h === h) return;
    this.w = w; this.h = h; const n = w * h;
    this.luma = new Uint8Array(n); this.out = new Uint8Array(n); this.work = new Uint8Array(n); this.past = null; this.tone = null;
    // Tiles of about 48 pixels for local contrast, blocks of 8 for analysis.
    this.tx = Math.max(2, Math.round(w / 48)); this.ty = Math.max(2, Math.round(h / 48)); this.tiles = null;
    this.gw = w >> 3; this.gh = h >> 3; this.grid = null; this.nextGrid = new Float32Array(this.gw * this.gh); this.blur = new Float32Array(this.gw * this.gh);
  }

  // rgba: canvas pixels. face: { x, y, w, h } from 0 to 1, or null.
  // bytes: what the link allows for one frame, or 0 when unknown.
  process(rgba, w, h, { preset = this.preset, params = null, face = null, bytes = 0 } = {}) {
    this.#size(w, h); this.frame++;
    const y = this.luma, n = w * h;
    for (let i = 0, p = 0; i < n; i++, p += 4) y[i] = (rgba[p] * 54 + rgba[p + 1] * 183 + rgba[p + 2] * 19) >> 8;
    const stats = this.#analyse(y, face), cut = this.#isCut(stats);
    this.stats = stats; this.cut = cut; if (cut) { this.cutAt = this.frame; this.past = null; this.tone = null; this.tiles = null; this.params = null; }
    const wanted = params ?? (preset === 'auto' ? this.#automatic(stats, bytes) : PRESETS[preset] ?? PRESETS.natural);
    const now = this.params ??= { ...wanted }; for (const k of KEYS) now[k] += (wanted[k] - now[k]) * 0.05;
    if (now.noise > 0.02) this.#denoise(y, now.noise); else this.past = null;
    this.#toneCurve(stats, now);
    let a = y; const lut = this.tone.lut;
    if (now.local > 0.02) { this.#localContrast(a, this.work, now.local, lut); a = this.work; } else { this.tiles = null; for (let i = 0; i < n; i++) this.work[i] = lut[a[i]]; a = this.work; }
    if (now.detail > 0.02 || now.sharpen > 0.02) { this.#detail(a, this.out, now.detail, now.sharpen, stats.noise); a = this.out; }
    return a;
  }

  // Histogram, block means, edges and a noise estimate from a sparse sample.
  #analyse(y, face) {
    const { w, h, gw, gh } = this, hist = (this.hist ??= new Float64Array(256)).fill(0), grid = this.nextGrid;
    const fx0 = face ? face.x * w : 1, fx1 = face ? (face.x + face.w) * w : 0, fy0 = face ? face.y * h : 1, fy1 = face ? (face.y + face.h) * h : 0;
    const weight = face ? clamp(0.6 / Math.max(0.02, face.w * face.h), 1, 12) : 1;
    let total = 0, edges = 0, count = 0; const noise = (this.noiseBins ??= new Uint32Array(64)).fill(0);
    for (let by = 0; by < gh; by++) for (let bx = 0; bx < gw; bx++) {
      const o = by * 8 * w + bx * 8, cx = bx * 8 + 4, cy = by * 8 + 4, k = cx >= fx0 && cx <= fx1 && cy >= fy0 && cy <= fy1 ? weight : 1;
      let sum = 0, flat = 0;
      for (let j = 0; j < 8; j += 2) for (let i = 0; i < 8; i += 2) {
        const q = o + (j + 1) * w * (j < 6 ? 1 : 0) + j * w * (j < 6 ? 0 : 1) + i, v = y[q], d = Math.abs(v - y[q + 1]); hist[v] += k; sum += v; flat += d;
        if (d > 40) edges++; count++;
      }
      total += k * 16; grid[by * gw + bx] = sum / 16; noise[Math.min(63, flat >> 1)]++;
    }
    const at = part => { let s = 0; for (let v = 0; v < 256; v++) { s += hist[v]; if (s >= total * part) return v; } return 255; };
    // The calmest quarter of the blocks shows the noise, not the content.
    let s = 0, level = 0; while (level < 63 && (s += noise[level]) < gw * gh * 0.25) level++;
    return { lo: at(0.01), shadow: at(0.1), mid: at(0.5), high: at(0.9), hi: at(0.99), edges: edges / count, noise: level * 2 / 16 };
  }
  // A cut changes most blocks and the distribution, a moving subject does not.
  #isCut(stats) {
    const a = this.grid, b = this.nextGrid, n = b.length; this.grid = b; this.nextGrid = a ?? new Float32Array(n);
    const hist = this.hist, old = this.oldHist ??= new Float64Array(32), bins = new Float64Array(32); let all = 0, distance = 0;
    for (let v = 0; v < 256; v++) { bins[v >> 3] += hist[v]; all += hist[v]; }
    for (let i = 0; i < 32; i++) { bins[i] /= all; distance += Math.abs(bins[i] - old[i]); } old.set(bins);
    if (!a) return true;
    let changed = 0, sum = 0; for (let i = 0; i < n; i++) { const d = Math.abs(a[i] - b[i]); sum += d; if (d > 18) changed++; }
    this.motion = sum / n; return this.frame - this.cutAt > 5 && changed > n * 0.55 && (distance > 0.35 || sum / n > 45);
  }

  // Chooses strengths from the scene, and backs off when the link is slow:
  // fine detail that cannot be sent turns into blocks.
  #automatic(s, bytes) {
    const range = s.high - s.shadow, flat = clamp((140 - range) / 100, 0, 1), dark = clamp((70 - s.mid) / 60, 0, 1), text = clamp(s.edges / 0.08, 0, 1);
    const room = bytes ? clamp((bytes * 64 / (this.w * this.h) - 0.2) / 0.5, 0, 1) : 1, clean = 1 - clamp((s.noise - 1.5) / 4, 0, 1);
    return { stretch: 0.75 + 0.25 * flat, gamma: 0.35 + 0.35 * dark, local: 0, detail: (0.15 + 0.3 * flat) * (0.5 + 0.5 * room),
      sharpen: (0.2 + 0.4 * text) * (0.3 + 0.7 * room) * (0.4 + 0.6 * clean), noise: clamp(0.6 + 0.3 * dark + 0.3 * (1 - room) + 0.3 * (1 - clean), 0, 1) };
  }

  // Recursive filter: small changes are taken in slowly, real ones at once.
  #denoise(y, strength) {
    const n = y.length, key = Math.round(strength * 20);
    if (!this.past) { this.past = Uint8Array.from(y); return; }
    if (this.noiseKey !== key) {
      this.noiseKey = key; const reach = 3 + strength * 9; this.follow = new Int16Array(511);
      for (let d = -255; d <= 255; d++) { const a = Math.abs(d), k = a >= reach ? 1 : 0.25 + 0.75 * (a / reach) ** 2; this.follow[d + 255] = Math.round(d * k); }
    }
    const past = this.past, follow = this.follow; for (let i = 0; i < n; i++) y[i] = past[i] += follow[y[i] - past[i] + 255];
  }

  // One curve for the picture. Black stays black, because black is transparent.
  #toneCurve(s, p) {
    const lo = Math.min(s.lo, 100) * p.stretch, hi = 255 - (255 - Math.max(s.hi, 140)) * p.stretch;
    const middle = clamp((s.mid - lo) / Math.max(1, hi - lo), 0.04, 0.96), wanted = Math.log(0.44) / Math.log(middle);
    // A picture that is mostly black is meant to be: lifting it would only light
    // up compression noise around the subject.
    const black = clamp((16 - s.mid) / 10, 0, 1), gamma = 1 + (clamp(wanted, 0.55, 1.3) - 1) * p.gamma * (1 - black), t = this.tone;
    if (!t) this.tone = { lo, hi, gamma, black, lut: new Uint8Array(256) };
    else { t.lo += (lo - t.lo) * 0.04; t.hi += (hi - t.hi) * 0.04; t.gamma += (gamma - t.gamma) * 0.04; t.black += (black - t.black) * 0.04; }
    const c = this.tone, used = c.steps, drift = used && Math.max(Math.abs(c.lo - used.lo) / 5, Math.abs(c.hi - used.hi) / 6, Math.abs(c.gamma - used.gamma) / 0.05, Math.abs(c.black - used.black) / 0.15);
    if (used && drift < 1) return;
    c.steps = { lo: c.lo, hi: c.hi, gamma: c.gamma, black: c.black }; const span = Math.max(1, c.hi - c.lo), floor = 20 * c.black;
    // Shadows below the black point keep a little room of their own, unless the
    // whole scene is washed out.
    const toe = 0.07 * clamp((70 - c.lo) / 40, 0, 1);
    for (let v = 0; v < 256; v++) {
      const x = (v - c.lo) / span; let z = x <= 0 ? toe * v / Math.max(1, c.lo) : toe + (1 - toe) * x ** c.gamma;
      if (z > 0.85) z = 0.85 + 0.15 * (1 - Math.exp(-(z - 0.85) / 0.15)) / (1 - Math.exp(-1 - Math.max(0, ((255 - c.lo) / span) ** c.gamma - 1) / 0.15)); // soft highlights
      if (v < floor * 2) { const k = clamp((v - floor * 0.5) / (floor * 1.5), 0, 1); z *= k * k * (3 - 2 * k); }
      c.lut[v] = clamp(Math.round(z * 255), 0, 255);
    }
  }

  // Contrast limited adaptive histogram equalization with slow tile curves.
  #localContrast(src, dst, strength, lut) {
    const { w, h, tx, ty } = this, fresh = !this.tiles, count = tx * ty;
    if (fresh) { this.tiles = new Float32Array(count * 256); this.tileLut = new Uint8Array(count * 256); }
    if (fresh || this.frame % 2 === 0) {
      const hist = this.tileHist ??= new Float32Array(256);
      for (let t = 0; t < count; t++) {
        const x0 = Math.floor((t % tx) * w / tx), x1 = Math.floor((t % tx + 1) * w / tx), r = Math.floor(t / tx), y0 = Math.floor(r * h / ty), y1 = Math.floor((r + 1) * h / ty);
        hist.fill(0); let n = 0; for (let yy = y0; yy < y1; yy += 2) for (let xx = x0; xx < x1; xx += 2) { hist[lut[src[yy * w + xx]]]++; n++; }
        const limit = n / 256 * 3; let excess = 0; for (let v = 0; v < 256; v++) if (hist[v] > limit) { excess += hist[v] - limit; hist[v] = limit; }
        const add = excess / 256; let sum = 0;
        for (let v = 0, o = t * 256; v < 256; v++, o++) {
          sum += hist[v] + add; const target = v + (sum / n * 255 - v) * strength * Math.min(1, v / 24);
          this.tiles[o] = fresh ? target : this.tiles[o] + (target - this.tiles[o]) * 0.06;
          const old = this.tileLut[o], value = Math.round(this.tiles[o]); if (fresh || Math.abs(value - old) > 5) this.tileLut[o] = value;
        }
      }
    }
    const L = this.tileLut;
    for (let yy = 0; yy < h; yy++) {
      const fy = clamp((yy + 0.5) * ty / h - 0.5, 0, ty - 1), r0 = Math.min(ty - 2, Math.floor(fy)), wy = Math.round((fy - r0) * 256);
      for (let xx = 0, o = yy * w; xx < w; xx++, o++) {
        const fx = clamp((xx + 0.5) * tx / w - 0.5, 0, tx - 1), c0 = Math.min(tx - 2, fx | 0), wx = ((fx - c0) * 256) | 0, v = lut[src[o]], a = (r0 * tx + c0) * 256 + v, b = a + tx * 256;
        dst[o] = ((L[a] * (256 - wx) + L[a + 256] * wx) * (256 - wy) + (L[b] * (256 - wx) + L[b + 256] * wx) * wy) >> 16;
      }
    }
  }

  // detail: distance from the blurred surroundings. sharpen: fine edges, only
  // above the noise, never far beyond the neighbouring pixels and not below
  // them, because a dark outline is invisible on the lenses.
  #detail(src, dst, detail, sharpen, noise) {
    const { w, h, gw, gh, blur } = this;
    if (detail > 0.02) {
      const g = this.means ??= new Float32Array(gw * gh); const m = g.length === gw * gh ? g : (this.means = new Float32Array(gw * gh));
      for (let by = 0; by < gh; by++) for (let bx = 0; bx < gw; bx++) { let s = 0; const o = by * 8 * w + bx * 8; for (let j = 1; j < 8; j += 3) for (let i = 1; i < 8; i += 3) s += src[o + j * w + i]; m[by * gw + bx] = s / 9; }
      for (let by = 0; by < gh; by++) for (let bx = 0; bx < gw; bx++) {
        let s = 0, k = 0; for (let j = -2; j <= 2; j++) { const r = by + j; if (r < 0 || r >= gh) continue; for (let i = -2; i <= 2; i++) { const c = bx + i; if (c < 0 || c >= gw) continue; s += m[r * gw + c]; k++; } }
        blur[by * gw + bx] = s / k;
      }
    }
    const core = 6 + noise * 3, gain = sharpen * 0.55, over = 10 + sharpen * 22, d = detail > 0.02 ? detail * 0.6 : 0;
    for (let yy = 0; yy < h; yy++) {
      const up = yy ? -w : 0, down = yy < h - 1 ? w : 0, fy = clamp((yy - 3.5) / 8, 0, gh - 1.001), r = fy | 0, wy = fy - r;
      for (let xx = 0, o = yy * w; xx < w; xx++, o++) {
        const c = src[o]; let v = c;
        if (d && c > 6) { const fx = clamp((xx - 3.5) / 8, 0, gw - 1.001), q = fx | 0, wx = fx - q, i = r * gw + q; const around = (blur[i] * (1 - wx) + blur[i + 1] * wx) * (1 - wy) + (blur[i + gw] * (1 - wx) + blur[i + gw + 1] * wx) * wy; const push = clamp((c - around) * d, -34, 34); v += push < 0 ? push * Math.min(1, c / 90) : push * Math.min(1, c / 30); }
        if (gain) {
          const a = src[o + up], b = src[o + down], e = src[xx ? o - 1 : o], f = src[xx < w - 1 ? o + 1 : o]; let edge = 4 * c - a - b - e - f;
          if (edge > core || edge < -core) { edge = (edge > 0 ? edge - core : edge + core) * gain; const top = Math.max(a, b, e, f, c) + over, low = Math.min(a, b, e, f, c); v = clamp(v + edge, Math.min(low, v), Math.max(top, v)); }
        }
        dst[o] = v < 0 ? 0 : v > 255 ? 255 : v;
      }
    }
  }
}
