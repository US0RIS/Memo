// Sends one message at a time. Urgent ones (menus, answers) go first; everything else is
// chosen by next() just before sending, so nothing outdated ever waits in a queue.
export class Outbox {
  // send(bytes) returns a promise, for example bytes => gm.plugin.sendMessage(CHANNEL, bytes).
  // next() returns bytes, a promise of bytes, or null when there is nothing to send;
  // call wake() when that changes. onLost(error) is called once when a message fails.
  constructor({ send, next = () => null, onSent = () => {}, onLost = () => {}, onError = () => {}, timeout = 8000, now = () => performance.now(), later = (f, ms) => setTimeout(f, ms), cancel = t => clearTimeout(t) }) {
    Object.assign(this, { send, next, onSent, onLost, onError, timeout, now, later, cancel, urgent: [], busy: false, open: false, closed: false, stats: { messages: 0, bytes: 0, failed: 0, busyMs: 0 } });
  }
  // The glasses answered: content may flow. Until then only urgent messages (a greeting) are sent.
  connected() { this.open = true; this.wake(); }
  push(bytes) { if (this.closed) return; this.urgent.push(bytes); this.wake(); }
  close() { this.closed = true; this.open = false; this.urgent = []; }
  wake() { this.again = true; if (!this.busy && !this.closed) void this.#run(); }
  async #run() {
    this.busy = true;
    try {
      while (!this.closed) {
        let bytes = this.urgent.shift();
        if (!bytes) {
          if (!this.open) break;
          this.again = false;
          try { bytes = await this.next(); } catch (error) { this.onError(error); break; }
          if (this.closed || !this.open) break;
          if (!bytes) { if (this.again) continue; break; } // woken while next() was still thinking
          // Something more important may have come up while this was being made.
          if (this.urgent.length) { this.urgent.push(bytes); continue; }
        }
        const start = this.now(); let timer;
        try {
          await Promise.race([this.send(bytes), new Promise((_, no) => { timer = this.later(() => no(new Error('The glasses did not answer in time')), this.timeout); })]);
          this.stats.messages++; this.stats.bytes += bytes.length; this.stats.busyMs += this.now() - start; this.onSent(bytes);
        } catch (error) { this.stats.failed++; this.open = false; this.urgent = []; if (!this.closed) this.onLost(error); break; } finally { this.cancel(timer); }
      }
    } finally { this.busy = false; }
    if (this.urgent.length && !this.closed) this.wake(); // pushed by onLost, for example a new greeting
  }
}
