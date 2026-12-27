// GSV2: a video codec for one screen, 4-bit gray at up to 600 x 350.
//
// The picture is predicted and stored with 8 bits, and turned into 16 dithered
// levels only while it is drawn, so dither noise is never coded or predicted
// from. Detail the panel cannot show is not sent (MIN_Q).
//
//   16x16 macroblocks: skip, motion (one vector or four, quarter pixel), intra
//   8x8 or 4x4 integer transform, one quantiser per frame, deblocking in loop
//   binary range coder; its statistics carry over from frame to frame
//
// The glasses keep one picture as 16-row bands plus three spare bands. That is
// why vectors reach at most 31 rows up. GlassSDK/examples/shorts_player/
// gsv_decode.h must do exactly the same arithmetic; a test compares all pixels.
export const MAX_FRAME_PIXELS = 88064;
export const MIN_Q = 11, MAX_Q = 47;
const BAYER = Uint8Array.from([0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5], v => v * 16 + 8);
export const dither = (value, x, y) => (value * 15 + BAYER[(y & 3) * 4 + (x & 3)] + 7) >>> 8;

// ---- shared tables ---------------------------------------------------------
// Quantiser steps in 1/8 gray level: 4 * 2^(q/6).
export const STEP = Uint16Array.from({ length: 48 }, (_, q) => Math.round(32 * 2 ** (q / 6)));
const zigzag = n => Array.from({ length: n * n }, (_, i) => i).sort((a, b) => {
  const ax = a % n, ay = a / n | 0, bx = b % n, by = b / n | 0, s = ax + ay, t = bx + by;
  return s - t || (s & 1 ? ax - bx : ay - by) * -1;
});
export const SCAN8 = Uint8Array.from(zigzag(8)), SCAN4 = Uint8Array.from(zigzag(4));
const TUNE = { slope: 1, inter: 0.25, intra: 0.36, lambda: 0.13 };
const weigh = (i, n) => 16 + ((i % n + (i / n | 0)) * (n === 4 ? 2 : 1)) * TUNE.slope;
const M8 = [[64, 64, 64, 64, 64, 64, 64, 64], [89, 75, 50, 18, -18, -50, -75, -89], [83, 36, -36, -83, -83, -36, 36, 83], [75, -18, -89, -50, 50, 89, 18, -75],
  [64, -64, -64, 64, 64, -64, -64, 64], [50, -89, 18, 75, -75, -18, 89, -50], [36, -83, 83, -36, -36, 83, -83, 36], [18, -50, 75, -89, 89, -75, 50, -18]];
const M4 = [[64, 64, 64, 64], [83, 36, -36, -83], [64, -64, -64, 64], [36, -83, 83, -36]];
// Forward transforms, only in the encoder. Scaled so that levels are in gray levels.
function forward8(t) {
  for (let pass = 0; pass < 2; pass++) {
    const d = pass ? 8 : 1, row = pass ? 1 : 8, k = 1 / (64 * Math.sqrt(8));
    for (let i = 0, o = 0; i < 8; i++, o += row) {
      const a = t[o], b = t[o + d], c = t[o + 2 * d], e = t[o + 3 * d], f = t[o + 4 * d], g = t[o + 5 * d], h = t[o + 6 * d], l = t[o + 7 * d];
      const s0 = a + l, s1 = b + h, s2 = c + g, s3 = e + f, d0 = a - l, d1 = b - h, d2 = c - g, d3 = e - f, u = s0 + s3, v = s1 + s2, x = s0 - s3, y = s1 - s2;
      t[o] = (u + v) * 64 * k; t[o + 4 * d] = (u - v) * 64 * k; t[o + 2 * d] = (83 * x + 36 * y) * k; t[o + 6 * d] = (36 * x - 83 * y) * k;
      t[o + d] = (89 * d0 + 75 * d1 + 50 * d2 + 18 * d3) * k; t[o + 3 * d] = (75 * d0 - 18 * d1 - 89 * d2 - 50 * d3) * k;
      t[o + 5 * d] = (50 * d0 - 89 * d1 + 18 * d2 + 75 * d3) * k; t[o + 7 * d] = (18 * d0 - 50 * d1 + 75 * d2 - 89 * d3) * k;
    }
  }
}
function forward4(t) {
  for (let pass = 0; pass < 2; pass++) { const d = pass ? 4 : 1, row = pass ? 1 : 4; for (let i = 0, o = 0; i < 4; i++, o += row) { const a = t[o], b = t[o + d], c = t[o + 2 * d], e = t[o + 3 * d], u = a + e, v = b + c, x = a - e, y = b - c; t[o] = (u + v) / 2; t[o + 2 * d] = (u - v) / 2; t[o + d] = (83 * x + 36 * y) / 128; t[o + 3 * d] = (36 * x - 83 * y) / 128; } }
}
const TAPS = [[0, 64, 0, 0], [-4, 54, 16, -2], [-4, 36, 36, -4], [-2, 16, 54, -4]];

// Contexts
const SKIP = 0, STAY = 3, INTRA = 4, SPLIT = 7, CBP = 8, SMALL = 11, WAY = 14, PART = 18, FINE = 20, MVD = 21, COEF = 49, LAST = 0, SIG = 64, GT1 = 82, GT2 = 88, REST = 94, SPAN = 104;
export const CONTEXTS = COEF + 3 * SPAN;
const BUCKET8 = Uint8Array.from({ length: 64 }, (_, i) => i < 1 ? 0 : i < 3 ? 1 : i < 6 ? 2 : i < 15 ? 3 : i < 28 ? 4 : 5), BUCKET4 = Uint8Array.from({ length: 16 }, (_, i) => i < 1 ? 0 : i < 3 ? 1 : i < 6 ? 2 : i < 10 ? 3 : 4);
export const START = Uint8Array.from([157,101,48,128,184,131,127,185,148,106,110,127,149,128,136,99,144,115,134,63,128,108,156,130,128,127,129,129,128,128,128,128,128,128,128,121,153,133,129,128,129,128,128,128,128,128,128,128,128,128,168,157,139,152,129,138,129,143,129,122,128,130,127,128,128,130,135,129,127,127,131,126,131,124,130,128,128,128,128,128,128,134,128,128,130,127,129,129,128,128,128,128,128,128,125,131,128,128,125,129,128,128,128,128,128,128,128,128,128,128,128,128,128,132,136,128,144,149,134,157,158,132,186,166,136,194,158,134,178,156,131,190,133,131,175,132,129,137,131,129,132,130,129,131,128,128,128,128,128,128,128,128,128,128,177,159,140,147,132,145,127,142,136,120,131,136,128,132,124,130,137,132,126,123,136,122,132,119,131,128,128,131,128,128,125,134,135,122,131,126,131,131,129,126,128,129,126,129,122,133,129,128,117,127,131,127,130,127,127,130,127,128,128,128,128,128,127,114,96,86,130,115,94,154,133,103,182,145,115,199,157,133,197,167,135,205,152,110,174,130,83,167,143,110,148,129,89,102,132,153,142,133,130,128,128,128,128,128,162,150,148,131,136,154,135,157,130,127,142,105,129,139,125,128,128,128,128,128,128,128,128,128,128,128,128,128,128,128,128,128,128,128,128,128,128,128,128,128,128,128,128,128,128,128,128,128,128,128,128,128,128,128,128,128,128,128,128,128,128,128,128,127,111,62,147,136,90,167,150,118,178,170,120,139,162,123,128,128,128,224,133,107,213,112,57,172,135,117,152,115,67,106,127,153,158,136,132,128,128,128,128]);

const COST = Float32Array.from({ length: 4097 }, (_, p) => -Math.log2(Math.max(1, p) / 4096));

class Coder {
  constructor() { this.fast = new Uint16Array(CONTEXTS); this.slow = new Uint16Array(CONTEXTS); this.out = new Uint8Array(65536); this.dry = false; this.bits = 0; this.reset(); }
  reset() { for (let i = 0; i < CONTEXTS; i++) this.fast[i] = this.slow[i] = START[i] << 7; }
  begin() { this.low = 0; this.range = 0xffffffff; this.cache = 0; this.pending = 0; this.first = true; this.size = 0; }
  bit(c, v) {
    const f = this.fast[c], s = this.slow[c], p = (f + s) >> 4 | 1;
    if (this.dry) { this.bits += COST[v ? 4096 - p : p]; return; }
    const bound = (this.range >>> 12) * p;
    if (v) { this.low += bound; this.range -= bound; this.fast[c] = f - (f >> 4); this.slow[c] = s - (s >> 7); }
    else { this.range = bound; this.fast[c] = f + ((32768 - f) >> 4); this.slow[c] = s + ((32768 - s) >> 7); }
    while (this.range < 16777216) { this.range = this.range * 256; this.#shift(); }
  }
  raw(v) {
    if (this.dry) { this.bits++; return; }
    this.range = this.range >>> 1; if (v) this.low += this.range;
    while (this.range < 16777216) { this.range = this.range * 256; this.#shift(); }
  }
  #shift() {
    if (this.low < 0xff000000 || this.low >= 4294967296) {
      const carry = this.low >= 4294967296 ? 1 : 0;
      if (!this.first) this.out[this.size++] = this.cache + carry; this.first = false;
      while (this.pending) { this.out[this.size++] = 255 + carry; this.pending--; }
      this.cache = Math.floor(this.low / 16777216) & 255;
    } else this.pending++;
    this.low = (this.low % 16777216) * 256;
  }
  end() { for (let i = 0; i < 5; i++) this.#shift(); let n = this.size; while (n && !this.out[n - 1]) n--; return n; } // the decoder reads zeros after the end
  tree(base, depth, v) { let n = 1; for (let i = depth - 1; i >= 0; i--) { const b = v >> i & 1; this.bit(base + n, b); n = n * 2 + b; } }
  golomb(base, contexts, v) { v++; const n = 31 - Math.clz32(v); for (let i = 0; i < n; i++) this.bit(base + Math.min(i, contexts - 1), 1); this.bit(base + Math.min(n, contexts - 1), 0); for (let i = n - 1; i >= 0; i--) this.raw(v >> i & 1); }
}

const clip = v => v < 0 ? 0 : v > 255 ? 255 : v;
const median = (a, b, c) => a > b ? (b > c ? b : a > c ? c : a) : (a > c ? a : b > c ? c : b);

export class Encoder {
  constructor(width, height) {
    if (width % 8 || height % 8 || width < 8 || height < 8 || width * height > MAX_FRAME_PIXELS) throw new RangeError('Unsupported frame size');
    this.width = width; this.height = height;
    const w = this.w = (width + 15) & ~15, h = this.h = (height + 15) & ~15; this.mw = w / 16; this.mh = h / 16; this.bw = w / 8;
    this.src = new Uint8Array(w * h); this.ref = new Uint8Array(w * h); this.cur = new Uint8Array(w * h);
    const n = this.mw * this.mh, b = n * 4;
    this.found = new Int16Array(b * 2); this.foundSad = new Int32Array(n); this.wantSplit = new Uint8Array(n); this.whole = new Int16Array(n * 2);
    this.mv = new Int16Array(b * 2); this.kind = new Uint8Array(b); // 0 skipped, 1 coded residual, 2 intra
    this.skipped = new Uint8Array(n); this.coder = new Coder(); this.keep = [new Uint16Array(CONTEXTS), new Uint16Array(CONTEXTS)];
    this.level = new Int16Array(64); this.t = new Float64Array(64); this.work = new Int32Array(64); this.res = new Int32Array(64);
    this.pred = Array.from({ length: 4 }, () => new Uint8Array(256));
    this.cand = Array.from({ length: 3 }, () => ({ levels: new Int16Array(256), rec: new Uint8Array(256), last: new Int8Array(16), small: 0, cbp: 0, d: 0, ways: new Uint8Array(4) }));
    this.hasReference = false; this.model = this.keyModel = 12; this.q = 24; this.left = new Float32Array(n); this.quant = new Uint8Array(n); this.cursor = 0; this.plain = 0; this.busy = 0; this.minQ = MIN_Q;
  }
  get rec() { // what the decoder holds, without the padding
    if (this.w === this.width) return this.ref.subarray(0, this.width * this.height);
    const o = new Uint8Array(this.width * this.height); for (let y = 0; y < this.height; y++) o.set(this.ref.subarray(y * this.w, y * this.w + this.width), y * this.width); return o;
  }

  // thrift 0..1: how much to prefer blocks that stay, which cost the glasses no work.
  encode(source, { key = false, targetBytes = 4096, minQ = MIN_Q, thrift = 0 } = {}) {
    const { width, height, w, h, src } = this;
    if (source.length !== width * height) throw new RangeError('Wrong source size');
    key ||= !this.hasReference;
    for (let y = 0; y < h; y++) { const o = y * w, s = Math.min(y, height - 1) * width; for (let x = 0; x < width; x++) src[o + x] = source[s + x]; for (let x = width; x < w; x++) src[o + x] = src[o + width - 1]; }
    this.key = key; this.minQ = minQ; this.thrift = thrift; const c = this.coder;
    if (key) c.reset();
    this.keep[0].set(c.fast); this.keep[1].set(c.slow);
    if (key) this.#texture(); else this.#motion();
    // One quantiser for the frame. The model counts what is left over after
    // prediction in units of the step; it is corrected by coding again when
    // the size is well off.
    const { left } = this, kind = key ? 'keyModel' : 'model';
    const guess = q => { const step = STEP[q] / 8, dead = key ? 0 : step * 0.22; let sum = 0; for (let i = 0; i < left.length; i++) if (left[i] > dead) sum += left[i] - dead; return 3 + this[kind] * sum / step; };
    let q = minQ, low = minQ, high = MAX_Q, size = 0; while (q < MAX_Q && guess(q) > targetBytes * 0.95) q++;
    if (!key) q = Math.max(q, this.q - 2 - Math.round(this.busy * 6)); // refinement uses what this leaves over
    for (let pass = 1; ; pass++) {
      c.fast.set(this.keep[0]); c.slow.set(this.keep[1]);
      size = this.#pass(q, pass > 1 ? 0 : targetBytes * 0.7 - this.plain) + 2; this.passes = pass;
      const expected = guess(q); if (expected > 12 || size > 40) this[kind] *= Math.min(3, Math.max(0.33, (size - this.refined) / expected)) ** (pass > 1 || key ? 1 : 0.6);
      if (this.refined > size * 0.25) { if (size > targetBytes * 1.3) continue; break; } // too much: again without refinement
      if (size > targetBytes * 1.05) low = q + 1; else { high = q; if (q === low || size > targetBytes * 0.6 || pass > 1 || this.refined > 0) break; }
      if (low > MAX_Q || pass === 4) break;
      let next = low; while (next < MAX_Q && guess(next) > targetBytes * 0.95) next++;
      if (size > targetBytes) next = Math.max(next, q + Math.max(1, Math.round(Math.log2(size / targetBytes) * 4)));
      else if (!key) break; else if (next > q - 2) break; // a small gain is not worth another pass
      q = Math.min(next, MAX_Q);
    }
    // One step finer can cost far too much at once, as with small text. Then the
    // picture improves piece by piece at this step instead of waiting forever.
    if (!key && this.passes > 1 && q > minQ && !this.refined && size < targetBytes * 0.4) {
      const again = spare => { c.fast.set(this.keep[0]); c.slow.set(this.keep[1]); return this.#pass(q, spare) + 2; };
      this.plain = size; size = again(targetBytes * 0.7 - size); if (size > targetBytes * 1.3) size = again(0); this.passes++;
    }
    this.q = q; this.hasReference = true; this.cursor = this.next; this.busy = this.moving; this.plain = key ? targetBytes * 0.5 : this.plain * 0.6 + (size - this.refined) * 0.4;
    const still = !key && this.still;
    if (still) { c.fast.set(this.keep[0]); c.slow.set(this.keep[1]); return { key, still, q, data: Uint8Array.of(128) }; }
    [this.ref, this.cur] = [this.cur, this.ref];
    const data = new Uint8Array(size); data[0] = q; data[1] = this.fine; data.set(c.out.subarray(0, size - 2), 2);
    return { key, still, q, data };
  }
  // Processor instructions the glasses need for the last frame apart from its
  // bytes: fitted to counts of the compiled decoder, like gsv_row in C.
  get fixedWork() { return this.changed * 8200 + this.mw * this.mh * 700; }

  #texture() { const { src, w, mw, left } = this; for (let m = 0; m < left.length; m++) { const o = (m / mw | 0) * 16 * w + m % mw * 16; let e = 0; for (let y = 1; y < 16; y += 2) for (let x = 1, a = o + y * w + 1; x < 16; x += 2, a += 2) e += Math.min(Math.abs(src[a] - src[a - 1]), Math.abs(src[a] - src[a - w])); left[m] = e / 64; } }

  // ---- motion search ----
  #sad(x0, y0, n, mx, my, limit) {
    const { src, ref, w } = this; let d = 0;
    for (let y = 0; y < n; y++) {
      let a = (y0 + y) * w + x0, b = (y0 + my + y) * w + x0 + mx;
      for (let x = 0; x < n; x += 4, a += 4, b += 4) d += Math.abs(src[a] - ref[b]) + Math.abs(src[a + 1] - ref[b + 1]) + Math.abs(src[a + 2] - ref[b + 2]) + Math.abs(src[a + 3] - ref[b + 3]);
      if (d >= limit) return d;
    }
    return d;
  }
  #search(x0, y0, n, starts, bias) {
    const { w, h } = this, loX = Math.max(-60, -x0), hiX = Math.min(60, w - n - x0), loY = Math.max(-30, -y0), hiY = Math.min(30, h - n - y0);
    let best = this.#sad(x0, y0, n, 0, 0, Infinity), bx = 0, by = 0;
    const quiet = n * n * Math.max(0.6, STEP[this.q] / 8 * 0.1); if (best <= quiet) return [0, 0, best];
    const px = starts[0] >> 2, py = starts[1] >> 2;
    const attempt = (x, y) => { if (x < loX || x > hiX || y < loY || y > hiY || (x === bx && y === by)) return; const cost = x === px && y === py ? 0 : bias; const e = this.#sad(x0, y0, n, x, y, best - cost) + cost; if (e < best) { best = e; bx = x; by = y; } };
    for (let i = 0; i < starts.length; i += 2) attempt((starts[i] + 2) >> 2, (starts[i + 1] + 2) >> 2);
    if (best > quiet * 2) for (let step = n === 16 ? 8 : 2; step; step >>= 1) for (let k = 0; k < 6; k++) {
      const cx = bx, cy = by; attempt(cx - step, cy); attempt(cx + step, cy); attempt(cx, cy - step); attempt(cx, cy + step);
      if (step > 1) { attempt(cx - step, cy - step); attempt(cx + step, cy - step); attempt(cx - step, cy + step); attempt(cx + step, cy + step); }
      if (cx === bx && cy === by) break;
    }
    // Quarter pixel
    let mx = bx * 4, my = by * 4;
    if (best > quiet) for (const step of [2, 1]) { const cx = mx, cy = my; for (let k = 0; k < 4; k++) { const x = cx + (k === 0 ? -step : k === 1 ? step : 0), y = cy + (k === 2 ? -step : k === 3 ? step : 0); if (y < -120) continue; const d = this.#far(x0, y0, n, x, y, best - (bias >> 1)) + (bias >> 1); if (d < best) { best = d; mx = x; my = y; } }
      if (step === 2 && mx === cx && my === cy) continue; if (step === 2) { const x = mx, y = my; for (let k = -2; k <= 2; k += 4) { const u = x !== cx ? x : cx + k, v = x !== cx ? cy + k : y; if (v < -120) continue; const d = this.#far(x0, y0, n, u, v, best - (bias >> 1)) + (bias >> 1); if (d < best) { best = d; mx = u; my = v; } } } }
    return [mx, my, best];
  }
  #far(x0, y0, n, mx, my, limit) {
    const { src, w } = this, p = this.pred[3]; this.#predict(p, x0, y0, n, mx, my); let d = mx & 3 && my & 3 ? n * n >> 2 : 0;
    for (let r = 0; r < n; r++) { for (let c = 0, a = (y0 + r) * w + x0, b = r * 16; c < n; c++, a++, b++) { const e = src[a] - p[b]; d += e < 0 ? -e : e; } if (d >= limit) return d; }
    return d;
  }
  #motion() {
    const { mw, mh, found, foundSad, wantSplit, whole } = this;
    for (let my = 0; my < mh; my++) for (let mx = 0; mx < mw; mx++) {
      const m = my * mw + mx, x0 = mx * 16, y0 = my * 16, s = [whole[m * 2], whole[m * 2 + 1]];
      if (mx) s.unshift(whole[m * 2 - 2], whole[m * 2 - 1]);
      if (my) { s.push(whole[(m - mw) * 2], whole[(m - mw) * 2 + 1]); if (mx + 1 < mw) s.push(whole[(m - mw) * 2 + 2], whole[(m - mw) * 2 + 3]); }
      const r = this.#search(x0, y0, 16, s, 24); whole[m * 2] = r[0]; whole[m * 2 + 1] = r[1]; foundSad[m] = r[2]; wantSplit[m] = 0;
      if (r[2] > 1100) { let sum = 0; for (let k = 0; k < 4; k++) { const v = this.#search(x0 + (k & 1) * 8, y0 + (k >> 1) * 8, 8, [r[0], r[1]], 20); sum += v[2]; found[(m * 4 + k) * 2] = v[0]; found[(m * 4 + k) * 2 + 1] = v[1]; } if (sum < r[2] * 0.86) wantSplit[m] = 1; }
      this.left[m] = r[2] / 256;
    }
  }

  // ---- prediction ----
  #predict(out, x0, y0, n, mx, my, at = 0) {
    const { ref, w, h } = this, fx = mx & 3, fy = my & 3, x = x0 + (mx >> 2), y = y0 + (my >> 2), inside = x >= 1 && y >= 1 && x + n + 2 <= w && y + n + 2 <= h;
    const X = v => v < 0 ? 0 : v >= w ? w - 1 : v, Y = v => (v < 0 ? 0 : v >= h ? h - 1 : v) * w;
    if (!fx && !fy) { for (let j = 0; j < n; j++) { if (inside) { let s = (y + j) * w + x, d = at + j * 16; for (let i = 0; i < n; i++) out[d++] = ref[s++]; } else for (let i = 0; i < n; i++) out[at + j * 16 + i] = ref[Y(y + j) + X(x + i)]; } return; }
    if (fx && fy) { // Between both: bilinear. Four taps each way gained 1 % and cost the glasses twice the time.
      const a = (4 - fx) * (4 - fy), b = fx * (4 - fy), c = (4 - fx) * fy, d = fx * fy;
      for (let j = 0; j < n; j++) {
        let o = at + j * 16;
        if (inside) { for (let i = 0, s = (y + j) * w + x; i < n; i++, s++, o++) out[o] = (a * ref[s] + b * ref[s + 1] + c * ref[s + w] + d * ref[s + w + 1] + 8) >> 4; }
        else { const s = Y(y + j), t = Y(y + j + 1); for (let i = 0; i < n; i++, o++) { const u = X(x + i), v = X(x + i + 1); out[o] = (a * ref[s + u] + b * ref[s + v] + c * ref[t + u] + d * ref[t + v] + 8) >> 4; } }
      }
      return;
    }
    const [a, b, c, d] = TAPS[fx || fy];
    for (let j = 0; j < n; j++) {
      let o = at + j * 16;
      if (inside) { const k = fx ? 1 : w; for (let i = 0, s = (y + j) * w + x; i < n; i++, s++, o++) { const v = (a * ref[s - k] + b * ref[s] + c * ref[s + k] + d * ref[s + 2 * k] + 32) >> 6; out[o] = v < 0 ? 0 : v > 255 ? 255 : v; } }
      else for (let i = 0; i < n; i++, o++) out[o] = clip(((fx ? a * ref[Y(y + j) + X(x + i - 1)] + b * ref[Y(y + j) + X(x + i)] + c * ref[Y(y + j) + X(x + i + 1)] + d * ref[Y(y + j) + X(x + i + 2)]
        : a * ref[Y(y + j - 1) + X(x + i)] + b * ref[Y(y + j) + X(x + i)] + c * ref[Y(y + j + 1) + X(x + i)] + d * ref[Y(y + j + 2) + X(x + i)]) + 32) >> 6);
    }
  }
  #intra(out, at, x0, y0, way) {
    const { cur, w } = this, T = (y0 - 1) * w + x0, L = y0 * w + x0 - 1, top = i => y0 ? cur[T + i] : 128, left = i => x0 ? cur[L + i * w] : 128, corner = x0 && y0 ? cur[T - 1] : 128;
    let dc = 128; if (way === 0) { let s = 0; if (x0 || y0) { for (let i = 0; i < 8; i++) s += (y0 ? top(i) : left(i)) + (x0 ? left(i) : top(i)); dc = (s + 8) >> 4; } }
    const t7 = top(7), l7 = left(7);
    for (let y = 0; y < 8; y++) { const l = left(y); for (let x = 0; x < 8; x++) out[at + y * 16 + x] = way === 0 ? dc : way === 1 ? top(x) : way === 2 ? l : way === 3 ? clip(top(x) + l - corner) : ((7 - x) * l + (x + 1) * t7 + (7 - y) * top(x) + (y + 1) * l7 + 8) >> 4; }
  }

  // ---- transform ----
  // Transforms, quantises and rebuilds one n x n block. Returns the index of
  // the last level in scan order, or -1.
  #block(x, y, pred, at, n, q, round, levels, lp, rec) {
    const { src, w, t } = this, scan = n === 8 ? SCAN8 : SCAN4, weight = n === 8 ? this.w8 : this.w4;
    let sum = 0;
    for (let j = 0; j < n; j++) for (let i = 0, s = (y + j) * w + x, p = at + j * 16; i < n; i++, s++, p++) { const d = src[s] - pred[p]; t[j * n + i] = d; sum += d < 0 ? -d : d; }
    let last = -1;
    if (sum * 8 > STEP[q] * (n === 8 ? 3.2 : 1.8)) { // below that no level can become 1
      if (n === 8) forward8(t); else forward4(t);
      for (let i = 0; i < n * n; i++) {
        const p = scan[i], s = t[p], a = (s < 0 ? -s : s) * 8 / weight[p] + round; if (a < 1) { levels[lp + i] = 0; continue; }
        const l = a > 2047 ? 2047 : a | 0; levels[lp + i] = s < 0 ? -l : l; last = i;
      }
      // A few lone small levels cost more than they show.
      if (last > 0) { let big = 0; for (let i = 0; i <= last; i++) big += Math.abs(levels[lp + i]) > 1 ? 9 : levels[lp + i] ? (i < 6 ? 3 : 1) : 0; if (big < 3) last = -1; }
    }
    this.#rebuild(pred, at, n, levels, lp, last, weight, rec); return last;
  }
  #rebuild(pred, at, n, levels, lp, last, weight, rec) {
    const { work, res } = this;
    if (last < 0) { for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) rec[at + j * 16 + i] = pred[at + j * 16 + i]; return; }
    const scan = n === 8 ? SCAN8 : SCAN4, M = n === 8 ? M8 : M4, shift = n === 8 ? 11 : 10, half = 1 << (shift - 1); work.fill(0);
    let columns = 0; for (let i = 0; i <= last; i++) { const l = levels[lp + i]; if (l) { const p = scan[i]; work[p] = Math.max(-32768, Math.min(32767, l * weight[p])); columns |= 1 << (p % n); } }
    for (let c = 0; c < n; c++) for (let j = 0; j < n; j++) { let s = 64; if (columns >> c & 1) for (let k = 0; k < n; k++) { const v = work[k * n + c]; if (v) s += M[k][j] * v; } res[j * n + c] = s >> 7; }
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { let s = half; for (let k = 0; k < n; k++) { const v = res[j * n + k]; if (v) s += M[k][i] * v; } rec[at + j * 16 + i] = clip(pred[at + j * 16 + i] + (s >> shift)); }
  }
  #levels(type, levels, lp, last, n) {
    const c = this.coder, base = COEF + type * SPAN, bucket = n === 8 ? BUCKET8 : BUCKET4; let near = 0, big = 0;
    c.tree(base + LAST, n === 8 ? 6 : 4, last);
    for (let i = last; i >= 0; i--) {
      const l = levels[lp + i], a = l < 0 ? -l : l;
      if (i < last) c.bit(base + SIG + bucket[i] * 3 + (near & 1) + (near >> 1 & 1), a ? 1 : 0);
      near = near << 1 | (a ? 1 : 0);
      if (!a) continue;
      const g = Math.min(big, 2) + (i < 3 ? 3 : 0);
      c.bit(base + GT1 + g, a > 1 ? 1 : 0);
      if (a > 1) { big++; c.bit(base + GT2 + g, a > 2 ? 1 : 0); if (a > 2) c.golomb(base + REST, 10, a - 3); }
      c.raw(l < 0 ? 1 : 0);
    }
  }
  // Residual of one 8x8 quarter into a candidate, trying the small transform.
  #quarter(cand, k, x0, y0, pred, q, lambda, isIntra) {
    const { src, w, coder: c } = this, at = (k >> 1) * 128 + (k & 1) * 8, x = x0 + (k & 1) * 8, y = y0 + (k >> 1) * 8, lp = k * 64, round = isIntra ? TUNE.intra : TUNE.inter, type = isIntra ? 1 : 0;
    const error = rec => { let d = 0; for (let j = 0; j < 8; j++) for (let i = 0, s = (y + j) * w + x, p = at + j * 16; i < 8; i++, s++, p++) { const e = src[s] - rec[p]; d += e * e; } return d; };
    cand.small &= ~(1 << k); cand.cbp &= ~(1 << k);
    const last = this.#block(x, y, pred, at, 8, q, round, cand.levels, lp, cand.rec); let d = error(cand.rec); cand.last[k * 4] = last;
    const none = last < 0 ? d : error(pred); if (last < 0) { if (none <= lambda * 10) return none; } else cand.cbp |= 1 << k;
    c.bits = 0; if (last >= 0) this.#levels(type, cand.levels, lp, last, 8); let cost = d + lambda * (last >= 0 ? c.bits + 1.5 : 0.5);
    if (last >= 0 && none + lambda * 0.5 <= cost) { cost = none + lambda * 0.5; d = none; cand.cbp &= ~(1 << k); this.#copy(pred, cand.rec, at); }
    if (last > 5 || (last < 0 && none > lambda * 10)) {
      const L = this.small4 ??= new Int16Array(64), R = this.rec4 ??= new Uint8Array(256), ends = this.last4 ??= new Int8Array(4); let any = 0; c.bits = 1.5;
      for (let i = 0; i < 4; i++) { const o = at + (i >> 1) * 64 + (i & 1) * 4, e = ends[i] = this.#block(x + (i & 1) * 4, y + (i >> 1) * 4, pred, o, 4, q, round, L, i * 16, R); c.bit(PART + type, e >= 0 ? 1 : 0); if (e >= 0) { any = 1; this.#levels(2, L, i * 16, e, 4); } }
      if (any) { const d4 = error(R), j4 = d4 + lambda * c.bits; if (j4 < cost) { d = d4; cand.cbp |= 1 << k; cand.small |= 1 << k; cand.levels.set(L, lp); cand.last.set(ends, k * 4); this.#copy(R, cand.rec, at); } }
    }
    return d;
  }
  #copy(from, to, at) { for (let j = 0; j < 8; j++) for (let i = 0, p = at + j * 16; i < 8; i++, p++) to[p] = from[p]; }

  // ---- syntax, shared by the size estimate and the real thing ----
  #vector(mx, my, px, py) { const c = this.coder; for (const [i, v] of [[0, mx - px], [1, my - py]]) { const b = MVD + i * 14; c.golomb(b, 13, Math.abs(v)); if (v) c.raw(v < 0 ? 1 : 0); } }
  #predictor(b) { // median of left, above and above right (or above left)
    const { mv, bw } = this, x = b % bw, y = b / bw | 0; this.px = this.py = 0;
    const A = x ? b - 1 : -1, B = y ? b - bw : -1, right = (y & 1) === 0 ? x + 1 < bw : !(x & 1), C = y && right ? b - bw + 1 : y && x ? b - bw - 1 : -1, at = (i, k) => i < 0 ? 0 : mv[i * 2 + k];
    if (B < 0) { this.px = at(A, 0); this.py = at(A, 1); return; }
    this.px = median(at(A, 0), at(B, 0), at(C, 0)); this.py = median(at(A, 1), at(B, 1), at(C, 1));
  }
  #residual(cand, m, isIntra) {
    const c = this.coder, type = isIntra ? 1 : 0; let seen = 0;
    for (let k = 0; k < 4; k++) {
      const on = cand.cbp >> k & 1; c.bit(CBP + Math.min(2, seen), on); if (on) seen++;
      if (!on) continue;
      const small = cand.small >> k & 1; c.bit(SMALL + type, small);
      if (!small) this.#levels(type, cand.levels, k * 64, cand.last[k * 4], 8);
      else for (let i = 0; i < 4; i++) { const e = cand.last[k * 4 + i]; c.bit(PART + type, e >= 0 ? 1 : 0); if (e >= 0) this.#levels(2, cand.levels, k * 64 + i * 16, e, 4); }
    }
  }
  #way(v) { const c = this.coder; for (let i = 0; i < 4; i++) { c.bit(WAY + i, v > i ? 1 : 0); if (v <= i) break; } }

  #tables(q) { const old = (this.tables ??= [])[q]; return old ?? (this.tables[q] = [Int32Array.from({ length: 64 }, (_, i) => (STEP[q] * weigh(i, 8)) >> 4), Int32Array.from({ length: 16 }, (_, i) => (STEP[q] * weigh(i, 4)) >> 4)]); }
  // Macroblocks that need nothing at quantiser q get a finer one while there
  // are bytes to spare, a different stretch of the picture each time.
  #pass(coarse, spare) {
    const { mw, mh, w, bw, src, cur, coder: c, mv, kind, skipped, key, found, whole, quant } = this, fine = this.fine = !key && spare > 60 && coarse > this.minQ ? Math.max(this.minQ, coarse - 12) : coarse;
    const limit = spare + this.plain; let refined = 0, cursor = this.cursor, stopped = -1;
    c.begin(); this.still = !key; this.changed = 0; const [z, p, inter, drawn] = this.pred;
    for (let my = 0; my < mh; my++) {
      for (let mx = 0; mx < mw; mx++) {
        const m = my * mw + mx, x0 = mx * 16, y0 = my * 16, b0 = my * 2 * bw + mx * 2, cs = SKIP + (mx ? skipped[m - 1] : 0) + (my ? skipped[m - mw] : 0), ci = INTRA + (mx && kind[b0 - 1] === 2 ? 1 : 0) + (my && kind[b0 - bw] === 2 ? 1 : 0);
        let q = coarse, step = STEP[q] / 8, lambda = TUNE.lambda * step * step; [this.w8, this.w4] = this.#tables(q); quant[m] = q;
        const ssd = a => { let d = 0; for (let j = 0; j < 16; j++) for (let i = 0, s = (y0 + j) * w + x0, o = j * 16; i < 16; i++, s++, o++) { const e = src[s] - a[o]; d += e * e; } return d; };
        let best = Infinity, mode = 'intra', chosen = null, px = 0, py = 0, take = null; c.dry = true;
        if (!key) {
          this.#predictor(b0); px = this.px; py = Math.max(-124, Math.min(124, this.py));
          c.bits = 0; c.bit(cs, 1); const skipBits = c.bits;
          this.#predict(z, x0, y0, 16, 0, 0); best = ssd(z) + lambda * (skipBits + (px || py ? 1 : 0) - this.thrift * 60); mode = 'stay'; take = z;
          if (px || py) { this.#predict(p, x0, y0, 16, px, py); const j = ssd(p) + lambda * (skipBits + 1); if (j < best) { best = j; mode = 'follow'; take = p; } }
          for (let round = 0; round < 2; round++) {
            if (round) {
              if (mode === 'inter' || fine === coarse || m < cursor || this.left[m] <= STEP[fine] / 8 * 0.22) break;
              if (refined >= spare || c.size > limit - this.plain * (1 - m / (mw * mh))) { if (stopped < 0) stopped = m; break; }
              const old = lambda; q = fine; step = STEP[q] / 8; lambda = TUNE.lambda * step * step; [this.w8, this.w4] = this.#tables(q); best -= (old - lambda) * skipBits;
            }
            if (best <= lambda * 7) continue;
            const attempt = (split, slot) => {
              const cand = this.cand[slot], base = (m * 4) * 2; cand.split = split; cand.cbp = cand.small = 0; c.bits = 0; c.bit(cs, 0); if (fine < coarse) c.bit(FINE, q === fine ? 1 : 0); c.bit(ci, 0); c.bit(SPLIT, split ? 1 : 0);
              if (split) { for (let k = 0; k < 4; k++) { this.#predict(inter, x0 + (k & 1) * 8, y0 + (k >> 1) * 8, 8, found[base + k * 2], found[base + k * 2 + 1], (k >> 1) * 128 + (k & 1) * 8); this.#vector(found[base + k * 2], found[base + k * 2 + 1], k ? found[base + k * 2 - 2] : px, k ? found[base + k * 2 - 1] : py); } }
              else { this.#predict(inter, x0, y0, 16, whole[m * 2], whole[m * 2 + 1]); this.#vector(whole[m * 2], whole[m * 2 + 1], px, py); }
              const head = c.bits; let d = 0; for (let k = 0; k < 4; k++) d += this.#quarter(cand, k, x0, y0, inter, q, lambda, false);
              c.bits = head; this.#residual(cand, m, false); const j = d + lambda * c.bits; if (j < best) { best = j; mode = 'inter'; chosen = cand; take = cand.rec; }
            };
            attempt(false, 0); if (this.wantSplit[m]) attempt(true, 1);
          }
        }
        if (key || (q === coarse && best > lambda * 40 && this.foundSad[m] > 1500)) {
          const cand = this.cand[2]; cand.cbp = cand.small = 0; let d = 0, bits = 0; c.bits = 0; if (!key) { c.bit(cs, 0); if (fine < coarse) c.bit(FINE, 0); c.bit(ci, 1); } bits = c.bits;
          for (let k = 0; k < 4; k++) {
            const at = (k >> 1) * 128 + (k & 1) * 8, x = x0 + (k & 1) * 8, y = y0 + (k >> 1) * 8; let least = Infinity, way = 0;
            for (let v = 0; v < 5; v++) { this.#intra(drawn, at, x, y, v); let s = v * step; for (let j = 0; j < 8; j++) for (let i = 0, a = (y + j) * w + x, o = at + j * 16; i < 8; i++, a++, o++) s += Math.abs(src[a] - drawn[o]); if (s < least) { least = s; way = v; } }
            cand.ways[k] = way; this.#intra(drawn, at, x, y, way); d += this.#quarter(cand, k, x0, y0, drawn, q, lambda, true);
            for (let j = 0; j < 8; j++) for (let i = 0; i < 8; i++) cur[(y + j) * w + x + i] = cand.rec[at + j * 16 + i];
          }
          c.bits = bits; for (let k = 0; k < 4; k++) this.#way(cand.ways[k]); this.#residual(cand, m, true); const j = d + lambda * c.bits; if (j < best) { best = j; mode = 'intra'; chosen = cand; take = cand.rec; }
        }
        // ---- write it ----
        if (mode !== 'stay' && mode !== 'follow') { quant[m] = q; }
        const from = c.size;
        c.dry = false; const skip = mode === 'stay' || mode === 'follow'; if (mode !== 'stay') { this.still = false; this.changed++; }
        for (let j = 0; j < 16; j++) for (let i = 0, o = (y0 + j) * w + x0; i < 16; i++, o++) cur[o] = take[j * 16 + i];
        skipped[m] = skip ? 1 : 0;
        const put = (k, x, y, t) => { const b = b0 + (k >> 1) * bw + (k & 1); mv[b * 2] = x; mv[b * 2 + 1] = y; kind[b] = t; };
        if (!key) c.bit(cs, skip ? 1 : 0);
        if (skip) { if (px || py) c.bit(STAY, mode === 'follow' ? 1 : 0); for (let k = 0; k < 4; k++) put(k, mode === 'follow' ? px : 0, mode === 'follow' ? py : 0, 0); continue; }
        if (!key) { if (fine < coarse) c.bit(FINE, q === fine ? 1 : 0); c.bit(ci, mode === 'intra' ? 1 : 0); }
        if (mode === 'intra') { for (let k = 0; k < 4; k++) { this.#way(chosen.ways[k]); put(k, 0, 0, 2); } }
        else {
          c.bit(SPLIT, chosen.split ? 1 : 0); const base = m * 8;
          if (chosen.split) for (let k = 0; k < 4; k++) { this.#vector(found[base + k * 2], found[base + k * 2 + 1], k ? found[base + k * 2 - 2] : px, k ? found[base + k * 2 - 1] : py); put(k, found[base + k * 2], found[base + k * 2 + 1], chosen.cbp >> k & 1); }
          else { this.#vector(whole[m * 2], whole[m * 2 + 1], px, py); for (let k = 0; k < 4; k++) put(k, whole[m * 2], whole[m * 2 + 1], chosen.cbp >> k & 1); }
        }
        this.#residual(chosen, m, mode === 'intra'); if (q !== coarse) refined += c.size - from;
      }
      this.#deblock(my);
    }
    this.refined = refined; this.next = stopped < 0 ? 0 : stopped; let still = 0; for (let m = 0; m < skipped.length; m++) if (skipped[m] || quant[m] !== coarse) still++; this.moving = 1 - still / skipped.length;
    for (const v of [1, 0, 1, 0, 0, 1, 0, 1]) c.raw(v); // the decoder checks that it arrived here
    return c.end();
  }

  // After each row of macroblocks: its vertical edges, then its horizontal
  // ones, including the edge to the row above.
  #deblock(my) {
    const { cur, w, bw, mw, mv, kind, quant } = this; let alpha = 0, beta = 0, tc = 0;
    const tune = (a, b) => { const step = STEP[Math.min(quant[a], quant[b])] >> 3; alpha = Math.min(80, step * 2); beta = Math.min(18, 2 + (step >> 2)); tc = 1 + (step >> 3); };
    const strength = (a, b) => kind[a] === 2 || kind[b] === 2 ? 2 : kind[a] || kind[b] || Math.abs(mv[a * 2] - mv[b * 2]) >= 4 || Math.abs(mv[a * 2 + 1] - mv[b * 2 + 1]) >= 4 ? 1 : 0;
    const edge = (o, along, d, s) => {
      for (let i = 0; i < 8; i++, o += along) {
        const p0 = cur[o - d], q0 = cur[o], p1 = cur[o - 2 * d], q1 = cur[o + d];
        if (Math.abs(p0 - q0) >= alpha || Math.abs(p1 - p0) >= beta || Math.abs(q1 - q0) >= beta) continue;
        const p2 = cur[o - 3 * d], q2 = cur[o + 2 * d];
        if (s === 2 && Math.abs(p2 - p0) < beta && Math.abs(q2 - q0) < beta) {
          cur[o - d] = (p2 + 2 * p1 + 2 * p0 + 2 * q0 + q1 + 4) >> 3; cur[o] = (q2 + 2 * q1 + 2 * q0 + 2 * p0 + p1 + 4) >> 3;
          cur[o - 2 * d] = (p2 + p1 + p0 + q0 + 2) >> 2; cur[o + d] = (q2 + q1 + q0 + p0 + 2) >> 2; continue;
        }
        const t = tc * s; let v = ((q0 - p0) * 4 + (p1 - q1) + 4) >> 3; v = v < -t ? -t : v > t ? t : v; cur[o - d] = clip(p0 + v); cur[o] = clip(q0 - v);
      }
    };
    for (let r = 0; r < 2; r++) for (let x = 1; x < bw; x++) { const b = (my * 2 + r) * bw + x, s = strength(b - 1, b); if (s) { tune(my * mw + ((x - 1) >> 1), my * mw + (x >> 1)); edge((my * 16 + r * 8) * w + x * 8, w, 1, s); } }
    for (let r = 0; r < 2; r++) { if (!my && !r) continue; for (let x = 0; x < bw; x++) { const b = (my * 2 + r) * bw + x, s = strength(b - bw, b); if (s) { tune((my - (r ? 0 : 1)) * mw + (x >> 1), my * mw + (x >> 1)); edge((my * 16 + r * 8) * w + x * 8, 1, w, s); } } }
  }
}
