// Relates the glasses' clock to the phone's, from pings that carry the glasses' time back.
export class ClockSync {
  constructor({ now = () => performance.now(), keep = 12 } = {}) { this.now = now; this.keep = keep; this.id = 0; this.reset(); }
  reset() { this.samples = []; this.pending = new Map(); this.offset = null; this.rtt = null; }
  // Call when a ping is sent; send the returned number along as its sequence.
  start() { const id = ++this.id; this.pending.set(id, this.now()); if (this.pending.size > 8) this.pending.delete(this.pending.keys().next().value); return id; }
  // Call when its answer arrives. False if nobody asked.
  finish(id, remoteMs) {
    const sent = this.pending.get(id); if (sent === undefined) return false;
    this.pending.delete(id); const now = this.now(), fresh = { rtt: now - sent, offset: remoteMs - (now + sent) / 2 };
    // A sample is wrong by at most half its round trip. Older ones that disagree by
    // more come from before a restart, or the clocks drift.
    this.samples = this.samples.filter(s => Math.abs(s.offset - fresh.offset) <= (s.rtt + fresh.rtt) / 2 + 10);
    this.samples.push(fresh); if (this.samples.length > this.keep) this.samples.shift();
    const best = this.samples.reduce((a, b) => b.rtt < a.rtt ? b : a); this.offset = best.offset; this.rtt = best.rtt;
    return true;
  }
  // A time of the phone's clock on the glasses' clock, or null while unknown.
  toGlasses(ms) { return this.offset === null ? null : Math.round(ms + this.offset) >>> 0; }
}
