// The connection to the glasses. Whatever is on the screen is described by screen(); this
// finds the smallest message that gets the glasses there, and knows what they really show.
import { message, nextEpoch, parse, utf8 } from './core/transport/message.js';
import { Outbox } from './core/transport/outbox.js';
import { encodeStrip } from './core/compression/strip.js';
import { difference, encodeNodes, viewBody } from './runtime/tree.js';
export const DOWN_CHANNEL = 0x4D53, UP_CHANNEL = 0x4D54, PROTOCOL = 'gm.source-studio';
export const DOWN = { HELLO: 1, VIEW: 2, PATCH: 3, TOAST: 4, ASSET: 5, PING: 6, REPORT: 7, SINK: 8, LAYOUT: 9, CLOSE: 10 }, UP = { INFO: 1, ACTION: 2, NAV: 3, BACK: 4, MENU: 5, SHOWN: 6, PONG: 7, REPORT: 8, REFUSED: 9, CLOSED: 10, SINK: 11, LAYOUT: 12, FOCUS: 13 };
export class Link {
  // send(bytes) -> promise. screen() -> { key, root, head } or null. on: { info, action, nav, back, menu, shown, closed, state }
  constructor({ send, screen, on = {}, now = () => performance.now(), later = (f, ms) => setTimeout(f, ms), cancel = t => clearTimeout(t), gap = 120 }) {
    Object.assign(this, { screen, on, now, later, cancel, gap, epoch: nextEpoch(Math.floor(Math.random() * 65535)), revision: 0, sent: null, confirmed: 0, ready: false, assets: new Map(), assetQueue: [], nextAsset: 1, waiting: new Map(), stats: { views: 0, patches: 0, viewBytes: 0, patchBytes: 0, unchanged: 0, shown: [], assets: 0 } });
    this.box = new Outbox({ send, next: () => this.#next(), timeout: 5000, now, later, cancel, onLost: e => { this.#lost(e); }, onError: e => on.error?.(e) }); this.last = -1e9;
  }
  start() { this.#hello(); }
  stop() { this.stopped = true; this.cancel(this.timer); this.cancel(this.wakeup); if (this.ready) this.box.push(message(DOWN.CLOSE, this.epoch).bytes); this.later(() => this.box.close(), 200); }
  #hello() { if (this.stopped) return; this.cancel(this.timer); this.box.push(message(DOWN.HELLO, this.epoch).bytes); this.timer = this.later(() => { if (!this.ready) this.#hello(); }, 2500); }
  #lost(error) { this.sent = null; this.#set(false); this.on.lost?.(error); this.cancel(this.timer); this.timer = this.later(() => this.#hello(), 1500); }
  #set(ready) { if (this.ready === ready) return; this.ready = ready; this.on.state?.(ready); }
  disconnected() { this.box.open = false; this.box.urgent = []; this.#lost(new Error('disconnected')); }
  // Something may look different now. Changes within `gap` ms are sent together.
  changed(soon = false) { if (soon) this.last = -1e9; const wait = this.last + this.gap - this.now(); if (wait <= 0) this.box.wake(); else if (!this.wakeup) this.wakeup = this.later(() => { this.wakeup = null; this.box.wake(); }, wait); }
  toast(text, ms = 2500) { if (!this.ready) return; const t = utf8(text, 200), b = new Uint8Array(2 + t.length); b[0] = ms & 255; b[1] = ms >> 8; b.set(t, 2); this.box.push(message(DOWN.TOAST, this.epoch, 0, b).bytes); }
  #next() {
    const s = this.screen(); if (!s) return null; const wait = this.last + this.gap - this.now(); if (this.sent?.key === s.key && wait > 0) { this.changed(); return this.#asset(); }
    this.#pictures(s.root); let nodes, d; try { nodes = encodeNodes(s.root); d = this.sent && this.sent.key === s.key ? difference(this.sent.nodes, nodes, s.head, this.sent.head) : { full: viewBody(nodes, s.head) }; } catch (e) { this.on.error?.(e); return this.#asset(); }
    if (!d) { this.stats.unchanged++; return this.#asset(); } const base = this.revision; this.revision++; this.sent = { key: s.key, nodes, head: { ...s.head } }; this.last = this.now(); this.sentAt = this.last; this.current = { key: s.key, revision: this.revision, actions: s.actions, screen: s };
    if (d.patch) { const b = new Uint8Array(4 + d.patch.length); new DataView(b.buffer).setUint32(0, base, true); b.set(d.patch, 4); this.stats.patches++; this.stats.patchBytes += b.length + 8; return message(DOWN.PATCH, this.epoch, this.revision, b).bytes; }
    this.stats.views++; this.stats.viewBytes += d.full.length + 8; return message(DOWN.VIEW, this.epoch, this.revision, d.full).bytes;
  }
  // Pictures: { width, height, pixels } by address, given through picture(). Each is sent once.
  picture(url, image) { if (this.assets.has(url)) return; const id = this.nextAsset++ & 0xffff || this.nextAsset++; this.assets.set(url, { id, ...image }); for (let row = 0; row < image.height; row += 32) this.assetQueue.push([url, row]); this.changed(true); }
  #pictures(root) { const walk = t => { if (t.kind === 10) t.asset = this.assets.get(t.url)?.id ?? 0; t.kids.forEach(walk); }; walk(root); }
  #asset() { const q = this.assetQueue.shift(); if (!q) return null; const a = this.assets.get(q[0]); if (!a) return this.#asset(); const h = Math.min(32, a.height - q[1]), d = encodeStrip(a.pixels, a.width, h, q[1] * a.width), b = new Uint8Array(8 + d.length), v = new DataView(b.buffer); v.setUint16(0, a.id, true); v.setUint16(2, a.width, true); v.setUint16(4, a.height, true); v.setUint16(6, q[1], true); b.set(d, 8); this.stats.assets += b.length + 8; if (this.assetQueue.length) this.box.again = true; return message(DOWN.ASSET, this.epoch, q[1], b).bytes; }
  // Asks the glasses for something and waits for the answer.
  ask(op, answer, ms = 4000, body = 0, sequence = 0) { return new Promise((yes, no) => { const t = this.later(() => { this.waiting.delete(answer); no(new Error('The glasses did not answer')); }, ms); this.waiting.set(answer, m => { this.cancel(t); yes(m); }); this.box.push(message(op, this.epoch, sequence, body).bytes); }); }
  receive(bytes) {
    const m = parse(bytes); if (!m) return; if (m.op === UP.INFO && m.size >= 200) { const fonts = [0, 1].map(f => ({ height: m.view.getUint16(14 + 2 * f, true), widths: [...m.body.subarray(10 + 95 * f, 105 + 95 * f)] })); this.info = { width: m.view.getUint16(8, true), height: m.view.getUint16(10, true), battery: m.body[4], ring: !!(m.body[5] & 1), fonts };
      if (m.epoch !== this.epoch) { this.sent = null; this.#set(false); return this.#hello(); } this.sent = null; this.assetQueue = []; for (const [url, a] of this.assets) for (let r = 0; r < a.height; r += 32) this.assetQueue.push([url, r]); this.on.info?.(this.info); this.cancel(this.timer); this.#set(true); this.last = -1e9; this.box.connected(); return; }
    if (m.epoch !== this.epoch) return; const w = this.waiting.get(m.op); if (w) { this.waiting.delete(m.op); w(m); }
    // An action counts only for what the glasses really show: the numbers mean something else in the next view.
    const now = this.current && m.sequence === this.current.revision, late = !now && this.previous?.revision === m.sequence ? this.previous : null;
    switch (m.op) {
      case UP.ACTION: { const c = now ? this.current : late; if (c && c.key === this.current?.key && m.size) this.on.action?.(c.screen.actions?.[m.body[0] - 1], c.screen, m.body[0]); break; }
      case UP.NAV: this.on.nav?.(m.body[0] === 1 ? 1 : -1); break; case UP.BACK: this.on.back?.(); break; case UP.MENU: this.on.menu?.(); break; case UP.FOCUS: this.on.focus?.(m.body[0]); break;
      case UP.SHOWN: if (now) { this.confirmed = m.sequence; this.previous = this.current; const t = { round: this.now() - this.sentAt, glasses: m.view.getUint16(8, true), parts: m.body[2] }; this.stats.shown.push(t); if (this.stats.shown.length > 500) this.stats.shown.shift(); this.on.shown?.(this.current.key, t); } break;
      case UP.REFUSED: if (m.body[0] === DOWN.VIEW || m.body[0] === DOWN.PATCH) { this.refusals = (this.refusals ?? 0) + 1; this.sent = null; if (this.refusals < 5) this.changed(true); this.on.error?.(new Error(`The glasses refused a view (${m.body[1]})`)); } break;
      case UP.CLOSED: this.sent = null; this.box.open = false; this.#set(false); this.on.closed?.(); break;
    }
    if (m.op === UP.SHOWN) this.refusals = 0;
  }
}
