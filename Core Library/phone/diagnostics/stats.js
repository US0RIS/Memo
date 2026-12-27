// Small numbers for a diagnostics page. Nothing here is sent anywhere.
export const quantile = (list, q) => list.length ? [...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * q))] : null;
export const round = (v, digits = 1) => v == null || !Number.isFinite(v) ? null : Math.round(v * 10 ** digits) / 10 ** digits;
export const summary = list => ({ count: list.length, median: round(quantile(list, 0.5)), p95: round(quantile(list, 0.95)), max: list.length ? round(quantile(list, 1)) : null });

// Events and amounts per second over the last few seconds, for frames or bytes.
export class Meter {
  constructor({ now = () => performance.now(), window = 3000 } = {}) { this.now = now; this.window = window; this.reset(); }
  reset() { this.list = []; this.from = this.now(); }
  add(amount = 1) { this.list.push([this.now(), amount]); this.#trim(); }
  #trim() { const old = this.now() - this.window; let n = 0; while (n < this.list.length && this.list[n][0] <= old) n++; if (n) this.list.splice(0, n); }
  get #seconds() { return Math.max(1, Math.min(this.window, this.now() - this.from)) / 1000; }
  get perSecond() { this.#trim(); return this.list.length / this.#seconds; }
  get amountPerSecond() { this.#trim(); return this.list.reduce((s, e) => s + e[1], 0) / this.#seconds; }
}
// The last few durations of something, for example encoding.
export class Timings {
  constructor(keep = 200) { this.keep = keep; this.list = []; }
  add(ms) { this.list.push(ms); if (this.list.length > this.keep) this.list.shift(); }
  async time(run, now = () => performance.now()) { const start = now(); try { return await run(); } finally { this.add(now() - start); } }
  get summary() { return summary(this.list); }
}
