// Congestion control for a stream over Bluetooth: how much may be sent now, how big the next
// frame may be, and how long the glasses should wait before they show it.
// The speed of the link is never assumed; it is found by sending and watching the answers.
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const LIMITS = Object.freeze({ minRate: 6000, maxRate: 160000, minDelay: 90, maxDelay: 700, maxInflight: 12 });

export class RateControl {
  constructor({ now = () => performance.now(), rate = 40000, limits = LIMITS } = {}) {
    Object.assign(this, { now, rate, limits, ceiling: rate, delay: 200, inflight: 0, inflightBytes: 0, tokens: 0, calm: 0, lastDecrease: -1e9, lastSkip: -1e9, skips: 0 });
  }
  // True when the next frame should be made and sent. Asking counts: a "no" lowers the rate.
  // queued, room: bytes waiting on the glasses and the most that may wait there.
  ready({ perSecond = 30, queued = 0, room = Infinity } = {}) {
    // Frames that merely wait for their answer are not a backlog.
    const wait = Math.min(300, this.minAck ?? 60);
    const ok = this.inflight < Math.min(this.limits.maxInflight, 3 + Math.ceil(wait * perSecond / 1000))
      && this.inflightBytes < Math.max(6000, this.rate * (0.12 + wait / 1000)) && queued + this.inflightBytes < room;
    if (!ok) { this.skips++; this.lastSkip = this.now(); this.decrease(0.85); }
    return ok;
  }
  // Bytes the next frame may have. Unused bytes are saved up for a few frames, so that a
  // key frame or a new scene (cut) can take more.
  frameBytes({ perSecond = 30, key = false, cut = false } = {}) {
    const base = this.rate / perSecond; this.tokens = Math.min(this.tokens + base, base * 6);
    return Math.round(key ? clamp(base * 4, 2500, 9000) : clamp(Math.min(this.tokens, base * (cut ? 4 : 1.6)), 300, 9000));
  }
  started(bytes) { this.tokens -= bytes; this.inflight++; this.inflightBytes += bytes; return { at: this.now(), bytes }; }
  #ended(sent) { this.inflight--; this.inflightBytes -= sent.bytes; }
  // probe: false for key frames, which say little about the usual load.
  finished(sent, { probe = true } = {}) {
    this.#ended(sent); const now = this.now(), took = now - sent.at;
    this.minAck = this.minAck === undefined || took < this.minAck ? took : this.minAck + (took - this.minAck) * 0.002;
    // Probe upward only while the link has kept up for a while.
    if (probe && now - this.lastSkip > 400 && now - this.lastDecrease > 400) this.rate = clamp(this.rate * (this.rate < this.ceiling * 0.85 ? 1.03 : 1.006), this.limits.minRate, this.limits.maxRate);
  }
  failed(sent) { this.#ended(sent); this.decrease(0.7); }
  // After a cut the old rate is remembered: a short radio stall recovers quickly, while
  // repeated cuts lower the remembered rate and with it the recovery target.
  decrease(factor) {
    const now = this.now(), since = now - this.lastDecrease; if (since < 250) return;
    this.ceiling = since < 700 ? Math.min(this.ceiling, this.rate) : this.rate; this.lastDecrease = now; this.rate = clamp(this.rate * factor, this.limits.minRate, this.limits.maxRate);
  }
  // How early the frames of the last report arrived, in ms (negative: late). The delay
  // grows quickly when frames come late and shrinks slowly.
  arrived(slack) {
    if (slack < 12) { this.delay = clamp(this.delay + clamp(20 - slack, 10, 80), this.limits.minDelay, this.limits.maxDelay); this.decrease(0.92); this.calm = 0; }
    else if (slack > 70 && ++this.calm > 25) { this.delay = clamp(this.delay - 10, this.limits.minDelay, this.limits.maxDelay); this.calm = 15; }
  }
}
