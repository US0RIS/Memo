// Keeps the glasses supplied with the part of the page around the reader's position.
// One message is on its way at a time, and what is needed next is decided just before
// sending, so a fast scroll never waits behind content that is no longer wanted.
import { CHANNEL_DOWN, CHANNEL_UP, MODE, SLOTS, STRIP_ROWS, UP, blockMessage, goMessage, hello, pageMessage, parseUp, pictureMessage, statusMessage, stripMessage, targetsMessage } from './protocol.js';
const AHEAD = 44, BEHIND = 24, SEND_TIMEOUT = 8000;

export class GlassesLink {
  constructor(gm, { on = {}, now = () => performance.now(), later = (f, ms) => setTimeout(f, ms), cancel = t => clearTimeout(t) } = {}) {
    Object.assign(this, { gm, on, now, later, cancel, epoch: 0, urgent: [], page: null, busy: false, connected: false, info: null, view: null, stats: { bytes: 0, messages: 0, failed: 0, busyMs: 0 }, height: 350 });
    this.off = gm.plugin.onMessage(({ channel, data }) => { if (channel === CHANNEL_UP) this.#receive(parseUp(data)); });
  }
  start() { this.send(hello()); this.#greet(); }
  // The glasses app may start after the phone: ask again until it answers.
  #greet() { this.cancel(this.greeting); this.greeting = this.later(() => { if (this.closed || this.info) return; this.send(hello()); this.#greet(); }, 2000); }
  close() { this.closed = true; this.cancel(this.greeting); this.cancel(this.retry); this.off?.(); this.page = null; this.urgent = []; }
  // Menus, settings and replies go before page content.
  send(bytes) { this.urgent.push(bytes); this.#pump(); }
  status(text, stays) { this.send(statusMessage(text, stays)); }
  // source: { mode, total, title, pick, block(i) | strip(i), picture?(i), targets?(from, to) }; block and strip may return promises.
  show(source, { start = 0, offset = 0 } = {}) {
    this.epoch = this.epoch % 65535 + 1;
    this.page = { ...source, top: start, offset, sent: new Map(), pictures: new Map(), targetsAt: null, opened: this.now(), firstAt: 0, epoch: this.epoch };
    this.urgent = this.urgent.filter(m => m[1] !== 2 && m[1] !== 9);
    this.send(pageMessage(this.epoch, { ...source, start, offset }));
    return this.epoch;
  }
  go(index, offset = 0) { if (!this.page) return; this.page.top = index; this.page.offset = offset; this.send(goMessage(this.epoch, index, offset)); }
  // A block changed, for example a ticked box: send it again.
  refresh(index, count = 1) { const p = this.page; if (!p) return; for (let i = index; i < index + count; i++) if (p.sent.get(this.#slot(i)) === i) p.sent.delete(this.#slot(i)); this.#pump(); }
  // The glasses restarted or came back: everything they had is gone.
  resend() { const p = this.page; if (p) this.show(p, { start: p.top, offset: p.offset }); }
  #slot(index) { return this.page.mode === MODE.picture ? index % (this.strips || 14) : index % SLOTS; }
  #receive(m) {
    if (!m || this.closed) return;
    if (m.op === UP.info) { const again = !!this.info; this.info = m; this.connected = true; this.height = m.height; this.on.info?.(m, again); return this.#pump(); }
    if (m.op === UP.view) {
      this.view = m;
      if (m.epoch !== this.epoch || !this.page) { this.on.view?.(m); return; }
      if (m.mode === MODE.none && this.page.mode === MODE.picture) return this.on.noMemory?.();
      if (this.page.mode === MODE.picture) this.strips = m.strips;
      this.page.top = m.top; this.page.offset = m.offset;
      if (m.damaged !== this.damaged) { if (m.damaged > (this.damaged ?? 0)) { this.page.sent.clear(); this.page.pictures.clear(); } this.damaged = m.damaged; }
      this.on.view?.(m); return this.#pump();
    }
    if (m.op === UP.action) return this.on.action?.(m);
    if (m.op === UP.text) return this.on.text?.(m);
    if (m.op === UP.input) return this.on.input?.(m);
    if (m.op === UP.pong) return this.on.pong?.(m);
  }
  // What the glasses need next: the visible part, then ahead, then behind.
  #wanted() {
    const p = this.page; if (!p) return null;
    const missing = i => i >= 0 && i < p.count && p.sent.get(this.#slot(i)) !== i;
    if (p.mode === MODE.picture) {
      p.count = Math.ceil(p.total / STRIP_ROWS);
      const first = Math.floor(p.top / STRIP_ROWS), last = Math.floor((p.top + this.height - 1) / STRIP_ROWS), room = (this.strips || 14) - (last - first + 1);
      // Link positions are small. They go right after the first strip, so that a quick press finds its link.
      if (missing(first)) return { strip: first };
      if (p.targets && p.targetsAt !== Math.floor(p.top / 700)) return { targets: Math.floor(p.top / 700) };
      for (let i = first + 1; i <= last; i++) if (missing(i)) return { strip: i };
      const back = p.top < (p.seen ?? 0); p.seen = p.top;
      for (let k = 1; k <= room; k++) { const i = back ? first - k : last + k; if (missing(i)) return { strip: i }; }
      return null;
    }
    p.count = p.total;
    for (let i = p.top; i < p.top + 14; i++) if (missing(i)) return { block: i };
    for (let i = p.top; i < p.top + 14; i++) if (p.picture && i < p.count && p.picture(i) && !p.pictures.has(i)) return { picture: i };
    for (let i = p.top + 14; i < p.top + AHEAD; i++) if (missing(i)) return { block: i };
    for (let i = p.top - 1; i >= p.top - BEHIND; i--) if (missing(i)) return { block: i };
    return null;
  }
  async #build(want) {
    const p = this.page;
    if ('strip' in want) { const data = await p.strip(want.strip); if (p !== this.page) return null; p.sent.set(this.#slot(want.strip), want.strip); return data && stripMessage(p.epoch, want.strip, data); }
    if ('targets' in want) { p.targetsAt = want.targets; return targetsMessage(p.epoch, p.targets(want.targets * 700 - 500, want.targets * 700 + 1700)); }
    if ('picture' in want) {
      p.pictures.set(want.picture, true); while (p.pictures.size > 2) p.pictures.delete(p.pictures.keys().next().value);
      const image = await p.picture(want.picture)(); return image && p === this.page ? pictureMessage(p.epoch, want.picture, image.width, image.height, image.data) : null;
    }
    p.sent.set(this.#slot(want.block), want.block);
    return blockMessage(p.epoch, want.block, p.block(want.block));
  }
  async #pump() {
    if (this.busy || this.closed || !this.connected && this.urgent.length === 0) return;
    this.busy = true;
    try {
      for (;;) {
        let bytes = this.urgent.shift(), want = null;
        if (!bytes) {
          want = this.connected ? this.#wanted() : null; if (!want) break;
          try { bytes = await this.#build(want); } catch (e) { this.on.error?.(e); bytes = null; }
          if (!bytes) continue;
          // Something more important may have come up while this was being made.
          if (this.urgent.length) { this.urgent.push(bytes); continue; }
        }
        const start = this.now(); let timer;
        try {
          await Promise.race([this.gm.plugin.sendMessage(CHANNEL_DOWN, bytes), new Promise((_, no) => { timer = this.later(() => no(new Error('timeout')), SEND_TIMEOUT); })]);
          this.stats.bytes += bytes.length; this.stats.messages++; this.stats.busyMs += this.now() - start;
          if (want && this.page && !this.page.firstAt && bytes[1] !== 5) { this.page.firstAt = this.now(); this.on.first?.(this.page.firstAt - this.page.opened); }
        } catch (e) {
          this.stats.failed++; if (this.closed) return;
          this.connected = false; this.info = null; this.on.lost?.(e); this.#greet(); this.urgent = []; break;
        } finally { this.cancel(timer); }
      }
    } finally { this.busy = false; }
  }
}
