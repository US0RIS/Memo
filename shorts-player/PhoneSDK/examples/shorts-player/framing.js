// Chooses which part of the video is shown, from a small colour thumbnail a
// few times per second. The picture is cropped, never stretched.
//   fit   the whole video
//   smart a closer view of the subject; the whole video when unsure
//   fill  the whole display, following the subject
// There is no face detector in the phone's web view. Where the browser has
// one it is used; otherwise skin colours, movement and detail stand in for it.
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
export const DISPLAY = 600 / 350, THUMB = 96;
const whole = Object.freeze({ x: 0, y: 0, w: 1, h: 1 });
export const thumbSize = aspect => aspect < 1 ? { w: Math.max(8, Math.round(THUMB * aspect)), h: THUMB } : { w: THUMB, h: Math.max(8, Math.round(THUMB / aspect)) };

export function cropSize(mode, aspect, zoom = 1) {
  if (mode === 'fill') return aspect < DISPLAY ? { w: 1, h: aspect / DISPLAY } : { w: DISPLAY / aspect, h: 1 };
  if (mode !== 'smart') return { w: 1, h: 1 };
  if (aspect < 0.7) return { w: 1, h: aspect / 0.75 }; // tall: a quarter less height makes everything a third larger
  if (aspect > 1.25) return { w: 1 / zoom, h: 1 / zoom };
  return { w: 1, h: 1 };
}

// Where the subject is: centre, size, how sure, and a face-like area if any.
export function findSubject(rgba, w, h, previous) {
  const n = w * h, gray = new Float32Array(n), skin = new Uint8Array(n), weight = new Float32Array(n); let moved = 0;
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const r = rgba[p], g = rgba[p + 1], b = rgba[p + 2], y = 0.299 * r + 0.587 * g + 0.114 * b, cb = 128 + (b - y) * 0.564, cr = 128 + (r - y) * 0.713;
    gray[i] = y; if (y > 35 && cb > 80 && cb < 126 && cr > 136 && cr < 172) skin[i] = 1;
  }
  if (previous) { let sum = 0; for (let i = 0; i < n; i++) sum += Math.abs(gray[i] - previous[i]); moved = sum / n; }
  // The largest compact skin area, with something in it like eyes and a mouth.
  let face = null, faceScore = 0; const seen = new Uint8Array(n), stack = [];
  for (let s = 0; s < n; s++) {
    if (!skin[s] || seen[s]) continue; let x0 = w, x1 = 0, y0 = h, y1 = 0, size = 0, sum = 0, sq = 0; seen[s] = 1; stack.push(s);
    while (stack.length) {
      const i = stack.pop(), x = i % w, y = (i / w) | 0; size++; sum += gray[i]; sq += gray[i] ** 2; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (const q of [x ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y ? i - w : -1, y < h - 1 ? i + w : -1]) if (q >= 0 && skin[q] && !seen[q]) { seen[q] = 1; stack.push(q); }
    }
    const bw = x1 - x0 + 1, bh = Math.min(y1 - y0 + 1, Math.round(bw * 1.4)), part = size / n, solid = size / (bw * (y1 - y0 + 1)), shape = bw / (y1 - y0 + 1), spread = Math.sqrt(Math.max(0, sq / size - (sum / size) ** 2));
    if (part < 0.006 || part > 0.45 || solid < 0.4 || shape < 0.35 || shape > 1.7 || spread < 9) continue;
    const score = Math.sqrt(part) * solid * (1 - 0.5 * Math.abs((y0 + bh / 2) / h - 0.4)); if (score > faceScore) { faceScore = score; face = { x: x0 / w, y: y0 / h, w: bw / w, h: bh / h }; }
  }
  // Everything else: detail and local movement, the middle a little preferred.
  let total = 0, cx = 0, cy = 0;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x, edge = Math.min(60, Math.abs(gray[i + 1] - gray[i - 1]) + Math.abs(gray[i + w] - gray[i - w])), move = previous ? Math.max(0, Math.min(50, Math.abs(gray[i] - previous[i])) - moved * 1.5) : 0;
    const middle = 1 - 0.55 * Math.max(Math.abs(x / w - 0.5), Math.abs(y / h - 0.5)) * 2, v = (edge * edge / 60 + move * 3) * middle; weight[i] = v; total += v; cx += v * x; cy += v * y;
  }
  if (face) return { x: face.x + face.w / 2, y: face.y + face.h / 2, spread: 0.1, sure: clamp(0.5 + faceScore, 0, 0.95), face, gray };
  if (total < n * 0.4) return { x: 0.5, y: 0.5, spread: 0.5, sure: 0, face: null, gray };
  cx /= total; cy /= total; let sx = 0, sy = 0; for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const v = weight[y * w + x]; sx += v * (x - cx) ** 2; sy += v * (y - cy) ** 2; }
  const spread = Math.sqrt(sx / total / w / w + sy / total / h / h);
  return { x: cx / w, y: cy / h, spread, sure: clamp((0.38 - spread) / 0.2, 0, 0.8), face: null, gray };
}

// Rows with many hard, close edges, as letters have. Returns the area or null.
export function findText(luma, w, h) {
  const rows = new Float32Array(h), left = new Int32Array(h).fill(w), right = new Int32Array(h).fill(-1);
  for (let y = 0; y < h; y++) {
    let count = 0, last = -99, sign = 0;
    for (let x = 1; x < w; x++) { const d = luma[y * w + x] - luma[y * w + x - 1]; if (Math.abs(d) < 48) continue; const s = d > 0 ? 1 : -1; if (s !== sign && x - last < w * 0.06) { count++; if (last < left[y]) left[y] = last; if (x > right[y]) right[y] = x; } sign = s; last = x; }
    rows[y] = count / w;
  }
  // Text covers a band of rows; keep the lowest band, where subtitles are.
  let best = null;
  for (let y = h - 1; y >= 0; y--) {
    if (rows[y] < 0.05) continue; let top = y, gap = 0, sum = 0, n = 0, x0 = w, x1 = 0;
    for (let r = y; r >= 0 && gap <= h * 0.02; r--) { if (rows[r] >= 0.05) { gap = 0; top = r; sum += rows[r]; n++; x0 = Math.min(x0, left[r]); x1 = Math.max(x1, right[r]); } else gap++; }
    const tall = y - top + 1; if (tall >= h * 0.018 && tall <= h * 0.2 && x1 - x0 > w * 0.12 && sum / n > 0.075) { best = { x: Math.max(0, x0 / w), y: top / h, w: (x1 - x0) / w, h: tall / h }; break; }
    y = top;
  }
  return best;
}

export class Framing {
  constructor() { this.mode = 'fit'; this.reset(); }
  reset() { this.previous = null; this.subject = null; this.text = null; this.textSeen = 0; this.view = null; this.velocity = { x: 0, y: 0 }; this.widened = false; this.zoom = 1; this.at = null; this.face = null; }
  // One analysis, about five times per second. detected: areas from a browser
  // face detector, luma: a larger gray picture for reading text.
  look(rgba, w, h, { cut = false, detected = null, luma = null } = {}) {
    const s = findSubject(rgba, w, h, cut ? null : this.previous); this.previous = s.gray;
    if (detected?.length) { const f = detected.reduce((a, b) => b.w * b.h > a.w * a.h ? b : a); Object.assign(s, { x: f.x + f.w / 2, y: f.y + f.h / 2, face: f, sure: 0.98 }); }
    if (cut || !this.subject) this.subject = s;
    else { const k = 0.35; this.subject = { ...s, x: this.subject.x + (s.x - this.subject.x) * k, y: this.subject.y + (s.y - this.subject.y) * k, sure: this.subject.sure + (s.sure - this.subject.sure) * k }; }
    this.face = s.face ?? (cut ? null : this.face && --this.faceLeft > 0 ? this.face : null); if (s.face) this.faceLeft = 5;
    if (luma) {
      const t = findText(luma.data, luma.w, luma.h), same = t && this.text && Math.abs(t.y - this.text.y) < 0.06;
      if (t) { this.textSeen = Math.min(8, this.textSeen + (same || !this.text ? 1 : 0)); this.text = same ? { x: Math.min(t.x, this.text.x), y: Math.min(t.y, this.text.y), w: Math.max(t.w, this.text.w), h: Math.max(t.h, this.text.h) } : t; }
      else { this.textSeen = Math.max(0, this.textSeen - 1); if (!this.textSeen) this.text = null; }
    }
    this.jump ||= cut;
  }
  // Text that was seen repeatedly at the same height, not a passing texture.
  get steadyText() { return this.textSeen >= 3 ? this.text : null; }
  get burnedIn() { const t = this.steadyText; return !!t && t.y > 0.5; }

  // The area to show now, 0 to 1. Its shape stays the same for a whole video.
  crop(aspect, seconds) {
    const mode = this.mode; if (mode === 'fit' || this.widened) { this.view = null; return whole; }
    const subject = this.subject, sure = subject?.sure ?? 0;
    if (mode === 'smart' && aspect > 1.25) { const want = sure > 0.55 ? 1.3 : sure < 0.35 ? 1 : this.wantZoom ?? 1; this.wantZoom = want; this.zoom += clamp(want - this.zoom, -0.004, 0.004); }
    const size = cropSize(mode, aspect, this.zoom); if (size.w > 0.995 && size.h > 0.995) return whole;
    let x = clamp((sure > 0.25 ? subject.x : 0.5) - size.w / 2, 0, 1 - size.w), y = clamp((sure > 0.25 ? subject.y : 0.45) - size.h * (subject?.face ? 0.42 : 0.5), 0, 1 - size.h);
    const t = this.steadyText;
    if (t) { // keep subtitles in view, or show everything when they do not fit
      const pad = 0.015; if (t.h + 2 * pad > size.h || t.w > size.w + 0.02) { if (mode === 'smart') { this.widened = true; return whole; } }
      else { y = clamp(y, Math.min(t.y + t.h + pad, 1) - size.h, Math.max(0, t.y - pad)); x = clamp(x, Math.min(t.x + t.w, 1) - size.w, t.x); x = clamp(x, 0, 1 - size.w); y = clamp(y, 0, 1 - size.h); }
    }
    const v = this.view, dt = this.at === null ? 0 : clamp(seconds - this.at, 0, 0.1); this.at = seconds;
    if (!v || this.jump) { this.jump = false; this.velocity = { x: 0, y: 0 }; this.view = { x, y }; }
    else {
      // Rest until the subject has clearly left the middle, then follow it like
      // a heavy camera: critically damped and with limited speed.
      for (const [k, to, room] of [['x', x, size.w], ['y', y, size.h]]) {
        const off = to - v[k]; if (Math.abs(off) > 0.09 * room) this[`go${k}`] = true; if (Math.abs(off) < 0.015 * room) this[`go${k}`] = false;
        const target = this[`go${k}`] ? to : v[k], w0 = 2.4; this.velocity[k] = clamp(this.velocity[k] + ((target - v[k]) * w0 * w0 - 2 * w0 * this.velocity[k]) * dt, -0.35, 0.35); v[k] = clamp(v[k] + this.velocity[k] * dt, 0, 1 - room);
      }
    }
    return { x: clamp(this.view.x, 0, 1 - size.w), y: clamp(this.view.y, 0, 1 - size.h), ...size };
  }
}
