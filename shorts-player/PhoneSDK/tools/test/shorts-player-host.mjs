// Runs the actual glasses C plugin in a native process and, for simulations,
// joins it to the phone code through a virtual-time Bluetooth model.
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const sdk = fileURLToPath(new URL('../../../GlassSDK/', import.meta.url));
let binary;
export function build() {
  if (binary) return binary;
  binary = join(mkdtempSync(join(tmpdir(), 'shorts-player-')), 'host');
  execFileSync(process.env.CC ?? 'cc', ['-std=c11', '-O1', '-g', '-Wall', '-Wextra', '-Werror', '-fsanitize=address,undefined', '-fno-sanitize-recover=all', '-I', `${sdk}include`, `${sdk}tests/test_shorts_player.c`, '-o', binary], { stdio: ['ignore', 'inherit', 'pipe'] });
  return binary;
}
export class Glasses {
  static live = new Set();
  // A failed test must not leave a child process that keeps Node running.
  static killAll() { for (const g of Glasses.live) g.process.kill('SIGKILL'); Glasses.live.clear(); }
  constructor(...args) {
    this.process = spawn(build(), args.map(String)); Glasses.live.add(this); this.buffer = Buffer.alloc(0); this.records = []; this.waiting = []; this.stderr = '';
    this.texts = []; this.logs = [];
    this.process.stderr.on('data', d => { this.stderr += d; });
    this.process.stdout.on('data', d => { this.buffer = Buffer.concat([this.buffer, d]); this.#parse(); });
    this.process.on('exit', (code, signal) => { this.exited = code ?? signal; Glasses.live.delete(this); for (const w of this.waiting.splice(0)) w.reject(new Error(`glasses process exited ${code}\n${this.stderr}`)); });
    this.process.stdin.on('error', () => {});
    this.started = this.#reply().then(r => r.find(x => x.kind === 4).data.readInt32LE());
  }
  #parse() {
    while (this.buffer.length >= 5) {
      const kind = this.buffer[0], n = this.buffer.readUInt32LE(1); if (this.buffer.length < 5 + n) return;
      const data = this.buffer.subarray(5, 5 + n); this.buffer = this.buffer.subarray(5 + n);
      if (kind === 0) { const r = this.records; this.records = []; this.waiting.shift().resolve(r); }
      else { if (kind === 2) this.logs.push(data.toString()); if (kind === 3) this.texts.push(data.toString()); this.records.push({ kind, data }); }
    }
  }
  #reply() { return new Promise((resolve, reject) => this.exited === undefined ? this.waiting.push({ resolve, reject }) : reject(new Error(`exited ${this.stderr}`))); }
  command(op, data = Buffer.alloc(0)) {
    const b = Buffer.alloc(5 + data.length); b[0] = op.charCodeAt(0); b.writeUInt32LE(data.length, 1); b.set(data, 5);
    const r = this.#reply(); this.process.stdin.write(b); return r;
  }
  async up(op, data) { return (await this.command(op, data)).filter(r => r.kind === 1).map(r => new Uint8Array(r.data)); }
  message(bytes) { return this.up('M', bytes); }
  step(ms) { const b = Buffer.alloc(4); b.writeUInt32LE(Math.floor(ms)); return this.up('L', b); }
  // The glasses spread the decoding of a large frame over calls: enough of them to finish one.
  async loop(ms) { const out = []; for (let i = 0; i < 3; i++) out.push(...await this.step(ms)); return out; }
  button(button, action) { return this.up('B', Buffer.from([button, action])); }
  input(key, { phase = 0, source = 3, axis = 0, value = 0 } = {}) { const b = Buffer.alloc(8); b.writeInt32LE(value); b.set([key, phase, source, axis], 4); return this.up('I', b); }
  async frame() { return (await this.command('F')).find(r => r.kind === 5).data; }
  // Visible interface objects, back to front, with absolute positions.
  async screen() {
    return (await this.command('U')).find(r => r.kind === 7).data.toString().split('\n').filter(Boolean).map(line => {
      const [kind, x, y, w, h, needW, needH, fill, border, large, icon, text] = line.split('\t');
      return { kind, x: +x, y: +y, w: +w, h: +h, needW: +needW, needH: +needH, level: +fill / 17, border: +border, large: large === '1', icon: +icon, text };
    });
  }
  async counters() { const d = (await this.command('Q')).find(r => r.kind === 6).data; return Object.fromEntries(['locks', 'presents', 'dirtyPixels', 'exits', 'heap', 'heapPeak', 'subscribed', 'imu', 'blocks', 'work'].map((k, i) => [k, d.readUInt32LE(i * 4)])); }
  async close() { this.process.stdin.end(); await new Promise(r => this.exited === undefined ? this.process.once('exit', r) : r()); if (this.exited) throw new Error(this.stderr); }
}

// Deterministic discrete-event world. Bluetooth is modelled as one serial link
// with a byte rate, a fixed delay, optional random stalls and per-message ACKs.
// These are model inputs, not measurements of MemoMind hardware.
export class World {
  constructor({ kBps = 60, latency = 25, stallEvery = 0, stallMs = 0, loopMs = 16, seed = 1, mips = 0 } = {}) {
    Object.assign(this, { kBps, latency, stallEvery, stallMs, loopMs, mips, time: 0, events: [], order: 0, listeners: [], linkFree: 0, seed, sentMessages: 0 });
  }
  random() { this.seed = Math.imul(this.seed ^ this.seed >>> 15, 0x2c1b3c6d) + 0x9e3779b9 >>> 0; return this.seed / 2 ** 32; }
  at(time, run) { this.events.push({ time: Math.max(time, this.time), order: this.order++, run }); }
  every(ms, run) { const h = { on: true }; const f = () => { if (!h.on) return; run(); this.at(this.time + ms, f); }; this.at(this.time + ms, f); return h; }
  async advance(ms) {
    const end = this.time + ms;
    for (;;) {
      let best = -1; for (let i = 0; i < this.events.length; i++) { const e = this.events[i], b = this.events[best]; if (e.time <= end && (!b || e.time < b.time || (e.time === b.time && e.order < b.order))) best = i; }
      if (best < 0) break;
      const [e] = this.events.splice(best, 1); this.time = e.time; await e.run();
      for (let i = 0; i < 6; i++) await null;
    }
    this.time = end;
  }
  attach(glasses) {
    this.glasses = glasses;
    const uplink = list => { for (const data of list) this.at(this.time + this.latency, () => this.listeners.forEach(f => f({ channel: 0x5357, data }))); };
    this.uplink = uplink;
    // With mips set, decoding takes time that the glasses clock does not show, as in Plugin Studio.
    let work = 0;
    const loop = async () => {
      uplink(await glasses.step(this.time)); let took = this.loopMs;
      if (this.mips) { const total = (await glasses.counters()).work; took = Math.max(took, (total - work >>> 0) / 1000 / this.mips); work = total; }
      this.at(this.time + took, loop);
    }; this.at(this.time, loop);
    const world = this;
    this.gm = { plugin: {
      onMessage(f) { world.listeners.push(f); return () => { world.listeners = world.listeners.filter(x => x !== f); }; },
      sendMessage(channel, data) {
        if (channel !== 0x5356) return Promise.reject(new Error('channel'));
        if (world.down) return Promise.reject(new Error('disconnected'));
        // 512-byte GM frames carry 503 bytes, plus the channel and data TLVs.
        const wire = data.length + 10 + Math.ceil((data.length + 10) / 503) * 9;
        let start = Math.max(world.time, world.linkFree); if (world.stallEvery && ++world.sentMessages % world.stallEvery === 0) start += world.stallMs * (0.5 + world.random());
        world.linkFree = start + wire / world.kBps; const copy = data.slice();
        return new Promise(resolve => world.at(world.linkFree + world.latency, async () => { uplink(await glasses.message(copy)); world.at(world.time + world.latency, resolve); }));
      },
    } };
    return this.gm;
  }
}

// Synthetic picture with global motion, detail, a moving object and gradients.
export function testPicture(w, h, t, out = new Uint8Array(w * h), cut = 0) {
  const dx = Math.round(t * 45), bx = w * (0.5 + 0.35 * Math.sin(t * 3)), by = h * (0.5 + 0.3 * Math.cos(t * 2));
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) {
    const u = x + dx + cut * 91, n = Math.imul((u >> 2) * 73856093 ^ (y >> 2) * 19349663, 0x5bd1e995) >>> 28;
    let v = 60 + y * 90 / h + 35 * Math.sin(u / 17 + cut) + (((u >> 4) + (y >> 4)) & 3 ? 0 : n * 5);
    if ((x - bx) ** 2 + (y - by) ** 2 < 700) v = 240 - (x & 7) * 4;
    out[i] = v < 0 ? 0 : v > 255 ? 255 : v;
  }
  return out;
}
