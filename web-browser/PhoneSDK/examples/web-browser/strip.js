// Encoder for page strips. Lossless; must mirror strip_decode.h in the glasses app.
const LEFT = 2, UP = LEFT + 128, THIRD = UP + 512, TREE = THIRD + 32, CONTEXTS = TREE + 128;
class Coder {
  constructor() { this.p = new Uint16Array(CONTEXTS).fill(2048); this.low = 0; this.range = 0xffffffff; this.cache = 0; this.pending = 0; this.first = true; this.out = []; }
  shift() {
    if (this.low < 0xff000000 || this.low > 0xffffffff) {
      const carry = this.low > 0xffffffff ? 1 : 0;
      if (!this.first) this.out.push(this.cache + carry & 255);
      this.first = false;
      for (; this.pending; this.pending--) this.out.push(255 + carry & 255);
      this.cache = Math.floor(this.low / 0x1000000) & 255;
    } else this.pending++;
    this.low = (this.low % 0x1000000) * 256;
  }
  bit(c, b) {
    const p = this.p[c], bound = (this.range >>> 12) * p;
    if (b) { this.low += bound; this.range -= bound; this.p[c] = p - (p >> 4); } else { this.range = bound; this.p[c] = p + (4096 - p >> 4); }
    while (this.range < 0x1000000) { this.range = this.range * 256; this.shift(); }
    return b;
  }
  finish() { for (let i = 0; i < 5; i++) this.shift(); let n = this.out.length; while (n > 4 && this.out[n - 1] === 0) n--; return Uint8Array.from(this.out.slice(0, n)); }
}
// pixels: one byte per pixel, 0..15, row by row from `offset`.
export function encodeStrip(pixels, width, height, offset = 0) {
  const e = new Coder(); let last = 0, above = new Uint8Array(width + 3), row = new Uint8Array(width + 3);
  for (let y = 0; y < height; y++) {
    row.set(pixels.subarray(offset + y * width, offset + (y + 1) * width), 2);
    let same = 1; for (let x = 2; x < width + 2; x++) if (row[x] !== above[x]) { same = 0; break; }
    e.bit(last, same); last = same;
    if (!same) for (let x = 2; x < width + 2; x++) {
      const v = row[x], w = row[x - 1], n = above[x], nw = above[x - 1], ne = above[x + 1], ww = row[x - 2];
      const c = (w === n ? 1 : 0) | (w === nw ? 2 : 0) | (n === ne ? 4 : 0) | (n === nw ? 8 : 0) | (w === ww ? 16 : 0);
      if (e.bit(w === n ? LEFT + c * 4 + (w >> 2) : UP + c * 16 + (w >> 2) * 4 + (n >> 2), v === n ? 1 : 0)) continue;
      if (w !== n && e.bit(THIRD + c, v === w ? 1 : 0)) continue;
      const tree = TREE + (w + n >> 2) * 16; let t = 1; for (let i = 3; i >= 0; i--) t = t << 1 | e.bit(tree + t, v >> i & 1);
    }
    [row, above] = [above, row];
  }
  return e.finish();
}
