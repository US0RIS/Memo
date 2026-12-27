// Prepares still pictures and page content for a see-through display with 16 levels.
// Black is transparent there and white is a lamp. All functions but prepareImage work on
// plain arrays: luma is 0..1 per pixel, levels are 0..15 per pixel.
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map(v => (v + 0.5) / 16 - 0.5);

// Transparent parts count as black. Give `alpha` an array to also get the opacity.
export function lumaOf(rgba, alpha = null) {
  const v = new Float32Array(rgba.length / 4);
  for (let i = 0; i < v.length; i++) { const a = rgba[i * 4 + 3] / 255; v[i] = (rgba[i * 4] * 0.299 + rgba[i * 4 + 1] * 0.587 + rgba[i * 4 + 2] * 0.114) / 255 * (alpha ? 1 : a); if (alpha) alpha[i] = a; }
  return v;
}

// Leaves out a plain light background, so that the subject floats on its own, and darkens
// other bright pictures as a whole. Returns null if the picture can stay as it is.
export function clearBackground(v, w, h, limit = 0.42) {
  const n = w * h, out = Float32Array.from(v); let sum = 0; for (const l of v) sum += l; const bright = sum / n > limit;
  const back = new Uint8Array(n), stack = [], LIGHT = 0.8, add = (i, from) => { if (!back[i] && v[i] > LIGHT && Math.abs(v[i] - from) < 0.05) { back[i] = 1; stack.push(i); } };
  for (let x = 0; x < w; x++) { add(x, v[x]); add(n - w + x, v[n - w + x]); } for (let y = 0; y < h; y++) { add(y * w, v[y * w]); add(y * w + w - 1, v[y * w + w - 1]); }
  let count = 0; while (stack.length) { const i = stack.pop(), x = i % w; count++; if (x) add(i - 1, v[i]); if (x < w - 1) add(i + 1, v[i]); if (i >= w) add(i - w, v[i]); if (i < n - w) add(i + w, v[i]); }
  // A plain background has one tone and lies all around; a sky or a bright floor does not, and stays.
  let m = 0, spread = 0; for (let i = 0; i < n; i++) if (back[i]) m += v[i] / count; for (let i = 0; i < n; i++) if (back[i]) spread += (v[i] - m) ** 2 / count;
  const plain = count > n * 0.15 && spread < 0.0016 && back[0] + back[w - 1] + back[n - w] + back[n - 1] > 2; if (!plain && !bright) return null;
  if (plain) {
    const beside = i => { const x = i % w; return (x && back[i - 1]) || (x < w - 1 && back[i + 1]) || (i >= w && back[i - w]) || (i < n - w && back[i + w]); };
    let dark = 0, rest = 0, edge = 0; for (let i = 0; i < n; i++) if (!back[i]) { rest++; if (v[i] < 0.5) dark++; if (beside(i)) edge++; }
    // Thin dark lines on white are writing or a drawing: those read better turned around.
    if (rest && edge > rest * 0.35 && dark > rest * 0.3) { for (let i = 0; i < n; i++) out[i] = (1 - v[i]) * 0.95; return out; }
    for (let i = 0; i < n; i++) if (back[i]) out[i] = 0; else if (v[i] > 0.6 && beside(i)) out[i] = v[i] * 0.5; // a light rim belongs to the background
  }
  sum = 0; for (const l of out) sum += l; const mean = sum / n; if (mean > limit) { const k = Math.log(limit) / Math.log(mean); for (let i = 0; i < n; i++) out[i] **= k; }
  return out;
}

// One picture on its own: stretched to the full range, 16 levels, rounding error spread.
// alpha: opacity per pixel, or null. Dark drawings on a transparent ground are turned around.
export function toLevels(luma, w, h, alpha = null) {
  const n = w * h, v = Float32Array.from(luma), out = new Uint8Array(n);
  let opaque = 0, sum = 0; for (let i = 0; i < n; i++) if (!alpha || alpha[i] > 0.5) { opaque++; sum += v[i]; }
  const flip = opaque < n * 0.9 && sum / (opaque || 1) < 0.4;
  const sorted = Float32Array.from(v).sort(), low = sorted[n * 0.02 | 0], high = Math.max(low + 0.2, sorted[n * 0.98 | 0]);
  for (let i = 0; i < n; i++) v[i] = (flip ? 1 - v[i] : Math.max(0, Math.min(1, (v[i] - low) / (high - low)))) * (alpha ? alpha[i] : 1) * 15;
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) {
    const q = Math.max(0, Math.min(15, Math.round(v[i]))), e = (v[i] - q) * 0.85; out[i] = q;
    if (x + 1 < w) v[i + 1] += e * 7 / 16; if (y + 1 < h) { if (x) v[i + w - 1] += e * 3 / 16; v[i + w] += e * 5 / 16; if (x + 1 < w) v[i + w + 1] += e / 16; }
  }
  return out;
}

// The level of one pixel inside a page. A photograph gets a fixed fine pattern, which
// compresses well and does not swim while scrolling; text and lines stay crisp.
export function pageLevel(l, x, y, photo) {
  if (l < 0.06) return 0;
  if (photo) return Math.max(0, Math.min(7, Math.round(l * 7 + BAYER[(y & 3) * 4 + (x & 3)] * 0.8))) * 15 / 7 + 0.5 | 0;
  return l < 0.12 ? 0 : l < 0.22 ? 1 : l < 0.42 ? 5 : l < 0.8 ? 10 : 15;
}

// Two pixels per byte, the left one in the high half, each row starting on a new byte.
export function pack4(levels, w, h) {
  const stride = (w + 1) >> 1, out = new Uint8Array(stride * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[y * stride + (x >> 1)] |= levels[y * w + x] << (x & 1 ? 0 : 4);
  return out;
}

// An <img> or canvas, scaled into a box. Needs a browser. The width is always even.
export function prepareImage(image, maxW, maxH, { clear = true, enlarge = false } = {}) {
  const iw = image.naturalWidth ?? image.width, ih = image.naturalHeight ?? image.height, scale = Math.min(maxW / iw, maxH / ih, enlarge ? 4 : 1), w = Math.max(2, Math.round(iw * scale) & ~1), h = Math.max(1, Math.round(ih * scale));
  const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(image, 0, 0, w, h);
  const rgba = x.getImageData(0, 0, w, h).data, cleared = clear ? clearBackground(lumaOf(rgba), w, h) : null, alpha = cleared ? null : new Float32Array(w * h);
  return { width: w, height: h, levels: toLevels(cleared ?? lumaOf(rgba, alpha), w, h, alpha) };
}
