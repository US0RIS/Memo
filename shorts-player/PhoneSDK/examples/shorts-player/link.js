// Live link to the glasses: clock sync, congestion control and playout delay.
// Motion first: a frame is encoded only when the link can take it, and falling
// bandwidth lowers picture quality before it lowers the frame rate.
import { Encoder, MAX_FRAME_PIXELS } from './codec.js';
// Estimated processor instructions per byte and per drawn picture pixel on the glasses.
const WORK_BYTE = 670, WORK_DRAW = 6, WORK_DRAW_DOUBLE = 29;
import { CHANNEL_DOWN, CHANNEL_UP, DOWN, UP, STATE, message, openMessage, stateMessage, frameMessage, captionMessage, marksMessage, parseUp } from './protocol.js';

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const LIMITS = Object.freeze({ minRate: 6000, maxRate: 160000, minDelay: 90, maxDelay: 700, maxInflight: 12 });

export function fit(aspect, quality) {
  const portrait = aspect < 0.8;
  const [boxW, boxH, pixels, scale] = quality === 'full'
    ? (portrait ? [392, 344, 88064, 1] : [296, 168, 88064, 2])
    : (portrait ? [196, 172, 22000, 2] : [200, 120, 22000, 2]);
  let h = Math.min(boxH, boxW / aspect); h = Math.min(h, Math.sqrt(pixels / aspect));
  let w = clamp(Math.round(h * aspect / 8) * 8, 8, boxW & ~7); h = clamp(Math.round(h / 8) * 8, 8, boxH & ~7);
  // Rounding both sides up can pass the pixel limit of the glasses buffer.
  while (w * h > MAX_FRAME_PIXELS) { if (w > h) w -= 8; else h -= 8; }
  return { width: w, height: h, scale };
}

export class GlassesLink {
  constructor(gm, { now = () => performance.now(), onControl = () => {}, onInput = () => {}, onStatus = () => {}, onReport = () => {}, setTimer = setInterval, clearTimer = t => clearInterval(t) } = {}) {
    Object.assign(this, { gm, now, onControl, onInput, onStatus, onReport, clearTimer });
    this.epoch = 0; this.sequence = 0; this.needKey = true; this.encoder = null;
    this.rate = 40000; this.delay = 200; this.tokens = 0; this.quality = 'full'; this.fps = 30;
    this.inflight = 0; this.inflightBytes = 0; this.lastDecrease = -1e9; this.lastSkip = -1e9; this.lastKey = -1e9; this.qualityAt = -1e9;
    this.offset = null; this.pings = new Map(); this.pingId = 0; this.samples = [];
    this.info = null; this.report = null; this.reportAt = -1e9; this.connected = false; this.options = 0; this.meta = null; this.closed = false;
    this.stats = { captured: 0, sent: 0, bytes: 0, linkSkips: 0, errors: 0, keys: 0, encodeMs: 0, maxEncodeMs: 0, sendMs: 0, sends: 0 };
    this.off = gm.plugin.onMessage(({ channel, data }) => { if (channel === CHANNEL_UP) this.#receive(data); });
    this.timer = setTimer(() => this.#tick(), 500);
    this.waiters = new Set();
    this.#hello();
  }
  close() { this.closed = true; this.clearTimer(this.timer); this.off?.(); }

  // Resolves with the first uplink message accepted by match, or rejects.
  wait(match, timeout = 5000) {
    return new Promise((resolve, reject) => {
      const w = { match, resolve: m => { clearTimeout(t); this.waiters.delete(w); resolve(m); } };
      const t = setTimeout(() => { this.waiters.delete(w); reject(new Error('The glasses did not answer in time')); }, timeout);
      this.waiters.add(w);
    });
  }
  raw(bytes) { return this.gm.plugin.sendMessage(CHANNEL_DOWN, bytes); }
  #quiet(bytes) { return Promise.resolve().then(() => this.raw(bytes)).then(() => true, e => { this.#failed(e); return false; }); }
  // The Host says the glasses app is gone: do not wait for the silence.
  #failed(error) { this.lastError = error; if (error?.code === 'DEVICE_DISCONNECTED' && !this.closed) this.drop(); }

  #hello() { this.helloAt = this.now(); this.#quiet(message(DOWN.hello, this.epoch, 0).bytes); this.#ping(); }
  #ping() {
    const id = ++this.pingId; this.pings.set(id, this.now());
    if (this.pings.size > 8) this.pings.delete(this.pings.keys().next().value);
    this.#quiet(message(DOWN.ping, this.epoch, id).bytes);
  }
  #tick() {
    if (this.suspended) return;
    const now = this.now(), alive = now - this.reportAt < 3500;
    if (!alive) this.drop();
    if (!this.connected) { if (now - this.helloAt > 1900) this.#hello(); return; }
    if (this.samples.length < 6 || ++this.tickCount % 4 === 0) this.#ping();
  }
  tickCount = 0; cutShare = 4; // a new scene may use what was saved up before it

  #receive(data) {
    const m = parseUp(data); if (!m || this.closed) return;
    const now = this.now(); this.reportAt = now;
    for (const w of [...this.waiters]) if (w.match(m)) w.resolve(m);
    if (m.op === UP.info) {
      // A started or restarted glasses plugin has no stream state.
      this.info = m; this.needKey = true;
      this.#online();
      if (this.meta) this.#announce();
      // A reopened phone app must not leave the last video standing there.
      else this.#quiet(openMessage(this.epoch, { state: STATE.idle, options: this.options }));
    } else if (m.op === UP.pong) {
      const sent = this.pings.get(m.sequence); if (sent === undefined) return;
      this.pings.delete(m.sequence);
      const fresh = { rtt: now - sent, offset: m.glassMs - (now + sent) / 2 };
      // A sample is wrong by at most half its round trip. Older ones that
      // disagree by more come from before a restart, or the clocks drift.
      this.samples = this.samples.filter(s => Math.abs(s.offset - fresh.offset) <= (s.rtt + fresh.rtt) / 2 + 10);
      this.samples.push(fresh); if (this.samples.length > 12) this.samples.shift();
      const best = this.samples.reduce((a, b) => b.rtt < a.rtt ? b : a);
      this.offset = best.offset; this.rtt = best.rtt; this.#online();
    } else if (m.op === UP.report) { this.#online(); this.#onReport(m, now); }
    else if (m.op === UP.control) this.onControl(m.action);
    else if (m.op === UP.input) this.onInput(m);
  }
  #online() { if (!this.connected && this.info) { this.connected = true; this.onStatus('ready'); } }

  #onReport(m, now) {
    this.report = m; this.onReport(m);
    // An OPEN or STATE message can be lost with the connection: repeat it
    // until the glasses report the same thing.
    if (m.epoch !== this.epoch) { if (this.meta && now - this.announcedAt > 2000) this.#announce(); return; }
    if (this.state && m.state !== this.state[0] && now - this.stateAt > 1000) this.setState(...this.state);
    this.shownBefore ??= m.presented;
    this.#weigh(m); this.#strain(m);
    if (m.needKey && this.sequence && now - this.lastKey > 400) this.needKey = true;
    if (m.slack === 32767) return; // no frame arrived in this interval
    // Playout delay: grow quickly when frames arrive late, shrink slowly.
    if (m.slack < 12) { this.delay = clamp(this.delay + clamp(20 - m.slack, 10, 80), LIMITS.minDelay, LIMITS.maxDelay); this.#decrease(now, 0.92); this.calm = 0; }
    else if (m.slack > 70 && ++this.calm > 25) { this.delay = clamp(this.delay - 10, LIMITS.minDelay, LIMITS.maxDelay); this.calm = 15; }
  }
  // Time the glasses need for a picture, decoding and drawing, averaged over
  // about two seconds. Their processor speed is not documented.
  glassLoad = 0;
  #weigh(m) {
    const a = this.weighed; if (!a || m.presented < a.presented || m.decodeMs < a.decodeMs) { this.weighed = m; return; }
    const pictures = m.presented + m.skipped - a.presented - a.skipped; if (pictures < 10) return;
    const each = (m.decodeMs + m.blitMs - a.decodeMs - a.blitMs) / pictures; this.glassLoad = this.glassLoad ? this.glassLoad * 0.8 + each * 0.2 : each; this.weighed = m;
  }
  // Instructions per second the glasses manage. Pictures that arrived in time but
  // were skipped show that decoding is too slow, also when their clock does not.
  capacity = 180e6; capacityLimit = 400e6; strainedAt = -1e9; behind = 0;
  #strain(m) {
    const a = this.strained; if (!a || m.presented < a.presented || m.skipped < a.skipped) { this.strained = m; return; }
    const shown = m.presented - a.presented, late = m.skipped - a.skipped; if (shown + late < 12) return;
    this.strained = m;
    // Real glasses should report how long they were busy. Three quarters of
    // that speed may be used for video; the rest is for everything else.
    const busy = m.decodeMs + m.blitMs - a.decodeMs - a.blitMs;
    if (busy >= 24 && this.workEach) { const speed = clamp(this.workEach * (shown + late) / busy * 750, 20e6, 400e6); this.capacity += (speed - this.capacity) * 0.3; return; }
    // At most one picture is shown per loop. Loops that all show one, at a good
    // rate, mean that the display is the limit and not the decoding.
    const loops = m.loops - a.loops, rate = loops * 1000 / Math.max(1, m.glassMs - a.glassMs >>> 0);
    const now = this.now(), behind = late > (shown + late) * 0.2 && !(rate > 25 && shown > loops * 0.8);
    if (!behind || m.slack < 12) { this.behind = 0; if (!behind) this.capacity = Math.min(400e6, this.capacity * (this.capacity < this.capacityLimit * 0.9 ? 1.03 : 1.003)); return; }
    // One hiccup is no reason. A change takes effect once the queued frames have been shown.
    if (++this.behind < 2 || now - this.strainedAt < this.playout + 500) return;
    // The work of the recent frames was too much; what was allowed may be far more.
    // Several steps in a row are one search: remember where it began.
    if (now - this.strainedAt > 3000) this.capacityLimit = Math.min(this.capacity, this.workRate ?? Infinity);
    this.capacity = Math.max(20e6, this.capacity * 0.7, Math.min(this.capacity, this.workRate ?? Infinity) * (late > shown ? 0.75 : 0.88));
    this.strainedAt = now;
  }
  // The bytes per frame that leave time for the rest of the decoding.
  #workBytes(e, scale) {
    const draw = e.width * e.height * (scale === 2 ? WORK_DRAW_DOUBLE : WORK_DRAW), fixed = e.fixedWork || 0;
    this.fixedWork = (this.fixedWork ?? fixed) * 0.8 + fixed * 0.2;
    const bytes = (this.capacity / this.fps - this.fixedWork - draw) / WORK_BYTE;
    this.spareBytes = (this.spareBytes ?? 1000) * 0.9 + clamp(bytes, 0, 2000) * 0.1;
    return bytes;
  }
  // Whether full size, four times the blocks of a quarter, would leave enough bytes.
  get #fitsFull() { return this.capacity / this.fps > (this.fixedWork ?? 0) * 4.6 + MAX_FRAME_PIXELS * WORK_DRAW + 600 * WORK_BYTE; }
  // Work per second of the frames sent, averaged over about a second.
  #countWork(e, scale, bytes, now) {
    const work = e.fixedWork + bytes * WORK_BYTE + e.width * e.height * (scale === 2 ? WORK_DRAW_DOUBLE : WORK_DRAW), dt = Math.min(200, now - (this.workAt ?? now)) || 1000 / this.fps;
    this.workAt = now; this.workMs = (this.workMs ?? dt) * 0.97 + dt * 0.03; this.workEach = (this.workEach ?? work) * 0.97 + work * 0.03; this.workRate = this.workEach / this.workMs * 1000;
  }
  calm = 0; ceiling = 40000; priority = 'auto'; // or 'smooth', 'sharp'

  open(meta, state = STATE.loading) {
    this.epoch = this.epoch % 65535 + 1; this.meta = meta; this.tokens = 0;
    this.state = [state, '']; this.stateAt = this.now();
    return this.#announce();
  }
  #announce() {
    this.sequence = 0; this.needKey = true; this.announcedAt = this.now(); this.shownBefore = null;
    const sent = this.#quiet(openMessage(this.epoch, { ...this.meta, state: this.state[0], options: this.options }));
    if (this.state[1]) this.setState(...this.state);
    if (this.marks) this.#quiet(marksMessage(this.epoch, this.marks));
    return sent;
  }
  setState(state, text = '') { this.state = [state, text]; this.stateAt = this.now(); return this.#quiet(stateMessage(this.epoch, state, text)); }
  setMarks(marks) { this.marks = marks; if (this.connected) void this.#quiet(marksMessage(this.epoch, marks)); }
  // Words for the moment `displayAt` of the phone's clock.
  caption(text, displayAt, large = false) { if (this.connected && this.offset !== null) void this.#quiet(captionMessage(this.epoch, text, Math.round(displayAt + this.playout + this.offset), large)); }
  // Options travel in OPEN; repeat it without starting the video again.
  applyOptions() { if (this.meta) void this.#announce(); }
  // True once the glasses have reported the current video and state.
  get confirmed() { return this.connected && this.report?.epoch === this.epoch && this.report.state === this.state?.[0]; }
  // True once they have also drawn a picture of it.
  get showing() { return this.confirmed && this.shownBefore !== null && this.report.presented !== this.shownBefore; }
  // The Host stopped or resumed this page: sending is refused in between.
  suspend(on) { this.suspended = on; if (on) this.drop(); else this.#hello(); }
  // After an exit only a newly started glasses app counts, not late replies.
  exit() { this.drop(); this.info = null; this.helloAt = this.now(); }
  drop() { if (!this.connected) return; this.connected = false; this.offset = null; this.samples = []; this.reportAt = -1e9; this.onStatus('lost'); }

  // After a cut, remember the old rate: a short radio stall recovers quickly,
  // repeated cuts lower the remembered rate and with it the recovery target.
  #decrease(now, factor) { if (now - this.lastDecrease < 250) return; this.ceiling = now - this.lastDecrease < 700 ? Math.min(this.ceiling, this.rate) : this.rate; this.lastDecrease = now; this.rate = clamp(this.rate * factor, LIMITS.minRate, LIMITS.maxRate); }

  // Chooses the picture size for a source aspect ratio, with hysteresis. Full
  // size looks better than a quarter of the pixels from about 12 KB/s.
  geometry(aspect) {
    const now = this.now(), busy = this.stats.sent > 10 && (this.encodeAverage > 24 || this.glassLoad > 24 || this.spareBytes < 350);
    if (this.forcedQuality) { this.quality = this.forcedQuality; this.fps = 30; return fit(aspect, this.quality); }
    if (this.priority === 'sharp') this.quality = 'full';
    else if (this.priority === 'smooth') this.quality = 'fast';
    else if (this.quality === 'full' && (this.rate < 11000 || busy)) { if (now - this.qualityAt > 2000) { this.quality = 'fast'; this.qualityAt = now; this.fixedWork = undefined; } }
    else if (this.quality === 'fast' && this.rate > 15000 && !(this.encodeAverage > 8 || this.glassLoad > 6 || !this.#fitsFull) && now - this.qualityAt > 5000) { this.quality = 'full'; this.qualityAt = now; this.fixedWork = this.spareBytes = undefined; }
    this.#setPace(now);
    return fit(aspect, this.quality);
  }
  // Pictures per second: 30, except when someone prefers detail over motion.
  // Sending fewer on a slow link was measured (bench-shorts-link.mjs): at
  // 10 KB/s it halved the motion and the pictures were no better.
  // maxFps is set to save the battery of the glasses.
  maxFps = 30; pace = 30; paceAt = -1e9;
  #setPace(now) {
    const next = this.priority !== 'sharp' ? 30 : this.pace === 30 ? (this.rate < 16000 ? 15 : 30) : this.rate > 24000 ? 30 : 15;
    if (next !== this.pace && (now - this.paceAt > 3000 || this.priority !== 'sharp')) { this.pace = next; this.paceAt = now; }
    this.fps = Math.min(this.maxFps, this.pace, this.quality === 'fast' && this.glassLoad > 28 ? 15 : 30);
  }

  // The picture also waits for a slow audio route (audioLag). A longer wait
  // keeps more data queued, so the glasses queue then limits the bit rate.
  audioLag = 0;
  get playout() { return Math.min(LIMITS.maxDelay, Math.max(this.delay, this.audioLag)); }
  get budget() { return Math.min(this.rate, (this.info?.arena ?? 24576) * 600 / this.playout); }

  // True when the next video frame should be captured and encoded now.
  ready() {
    if (!this.connected || this.offset === null || this.closed) return false;
    this.stats.captured++;
    const now = this.now();
    // Frames that are merely waiting for their ACK are not a backlog.
    const wait = Math.min(300, this.minAck ?? 60);
    // The glasses hold 32 frames; a long queue means that they are behind.
    if (this.report && this.report.queueFrames + this.inflight > 24) { this.stats.linkSkips++; return false; }
    const room = this.inflight < Math.min(LIMITS.maxInflight, 3 + Math.ceil(wait * this.fps / 1000))
      && this.inflightBytes < Math.max(6000, this.rate * (0.12 + wait / 1000))
      && (!this.report || this.report.queueBytes + this.inflightBytes < this.info.arena * 0.7);
    if (!room) { this.stats.linkSkips++; this.lastSkip = now; this.#decrease(now, 0.85); }
    return room;
  }

  // luma: 8-bit pixels matching geometry; displayAt: phone time of the frame.
  sendFrame(luma, { width, height, scale }, displayAt, { cut = false } = {}) {
    const e = this.encoder;
    if (!e || e.width !== width || e.height !== height) { this.encoder = new Encoder(width, height); this.needKey = true; }
    const now = this.now(), key = this.needKey, base = this.budget / this.fps;
    this.tokens = Math.min(this.tokens + base, base * 6);
    const target = key ? clamp(base * 4, 2500, 9000) : clamp(Math.min(this.tokens, base * (cut ? this.cutShare : 1.6), this.#workBytes(this.encoder, scale) * (cut ? 2 : 1)), 300, 9000);
    const frame = this.encoder.encode(luma, { key, targetBytes: target, thrift: clamp((900 - (this.spareBytes ?? 900)) / 600, 0, 1) });
    const spent = this.now() - now;
    // Nothing changed: the glasses keep the picture, a sign of life is enough.
    if (frame.still && now - (this.sentAt ?? 0) < 400) { this.stats.unchanged = (this.stats.unchanged ?? 0) + 1; return frame; }
    this.sentAt = now;
    this.stats.encodeMs += spent; this.stats.maxEncodeMs = Math.max(this.stats.maxEncodeMs, spent);
    this.encodeAverage = (this.encodeAverage ?? spent) * 0.95 + spent * 0.05;
    this.tokens -= frame.data.length;
    if (!key) this.#countWork(this.encoder, scale, frame.data.length, now);
    const bytes = frameMessage(this.epoch, this.sequence++, { due: Math.round(displayAt + this.playout + this.offset), width, height, scale, key, data: frame.data });
    if (key) { this.needKey = false; this.lastKey = this.now(); this.stats.keys++; }
    this.inflight++; this.inflightBytes += bytes.length; this.stats.sent++; this.stats.bytes += bytes.length;
    const started = this.now(), epoch = this.epoch;
    Promise.resolve().then(() => this.raw(bytes)).then(() => {
      const done = this.now(), took = done - started; this.stats.sendMs += took; this.stats.sends++;
      this.minAck = this.minAck === undefined || took < this.minAck ? took : this.minAck + (took - this.minAck) * 0.002;
      // Probe upward only while the link has kept up for a while.
      if (done - this.lastSkip > 400 && done - this.lastDecrease > 400 && !key) this.rate = clamp(this.rate * (this.rate < this.ceiling * 0.85 ? 1.03 : 1.006), LIMITS.minRate, LIMITS.maxRate);
    }, error => { this.stats.errors++; this.#failed(error); if (epoch === this.epoch) this.needKey = true; this.#decrease(this.now(), 0.7); })
      .finally(() => { this.inflight--; this.inflightBytes -= bytes.length; });
    return frame;
  }
}
