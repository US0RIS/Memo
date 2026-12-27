// Runs the demo app in a native process with memory checks.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
export const SDK = process.env.GM_SDK ? resolve(process.env.GM_SDK) : null; let binary, folder;
export const home = fileURLToPath(new URL('../', import.meta.url));
// An app folder as in the SDK: the demo with its copy of the library beside the SDK's common files.
export function glassesApp() {
  if (folder) return folder; const root = mkdtempSync(join(tmpdir(), 'core-library-')); folder = join(root, 'core_demo');
  cpSync(join(home, 'example/glasses'), folder, { recursive: true }); cpSync(join(SDK, 'GlassSDK/examples/common'), join(root, 'common'), { recursive: true });
  execFileSync(process.execPath, [join(home, 'add.mjs'), 'glasses', folder, 'mc_bytes', 'mc_ui', 'mc_draw', 'mc_input', 'mc_picture', 'mc_stats', 'mc_strip']); return folder;
}
export const FLAGS = ['-std=c11', '-O1', '-g', '-Wall', '-Wextra', '-Werror', '-fsanitize=address,undefined', '-fno-sanitize-recover=all'];
export function build() {
  if (binary) return binary; const app = glassesApp(); binary = join(app, '..', 'host');
  execFileSync(process.env.CC ?? 'cc', [...FLAGS, '-I', join(SDK, 'GlassSDK/include'), '-I', app, join(home, 'tests/host.c'), '-o', binary], { stdio: ['ignore', 'inherit', 'pipe'] });
  return binary;
}
export class Glasses {
  static live = new Set();
  static killAll() { for (const g of Glasses.live) g.process.kill('SIGKILL'); Glasses.live.clear(); }
  constructor(...args) {
    this.process = spawn(build(), args.map(String)); Glasses.live.add(this); this.buffer = Buffer.alloc(0); this.records = []; this.waiting = []; this.stderr = ''; this.logs = [];
    this.process.stderr.on('data', d => { this.stderr += d; }); this.process.stdout.on('data', d => { this.buffer = Buffer.concat([this.buffer, d]); this.#parse(); });
    this.process.on('exit', (code, signal) => { this.exited = code ?? signal; Glasses.live.delete(this); for (const w of this.waiting.splice(0)) w.reject(new Error(`glasses process exited ${code}\n${this.stderr}`)); }); this.process.stdin.on('error', () => {});
    this.started = this.#reply().then(r => ({ code: r.find(x => x.kind === 4).data.readInt32LE(), up: this.#up(r) }));
  }
  #parse() {
    while (this.buffer.length >= 5) {
      const kind = this.buffer[0], n = this.buffer.readUInt32LE(1); if (this.buffer.length < 5 + n) return; const data = this.buffer.subarray(5, 5 + n); this.buffer = this.buffer.subarray(5 + n);
      if (kind === 0) { const r = this.records; this.records = []; this.waiting.shift().resolve(r); } else { if (kind === 2) this.logs.push(data.toString()); this.records.push({ kind, data }); }
    }
  }
  #up(r) { return r.filter(x => x.kind === 1).map(x => new Uint8Array(x.data)); }
  #reply() { return new Promise((resolve, reject) => this.exited === undefined ? this.waiting.push({ resolve, reject }) : reject(new Error(`exited ${this.stderr}`))); }
  command(op, data = Buffer.alloc(0)) { const b = Buffer.alloc(5 + data.length); b[0] = op.charCodeAt(0); b.writeUInt32LE(data.length, 1); b.set(data, 5); const r = this.#reply(); this.process.stdin.write(b); return r; }
  async up(op, data) { return this.#up(await this.command(op, data)); }
  message(bytes) { return this.up('M', bytes); }
  step(ms) { const b = Buffer.alloc(4); b.writeUInt32LE(Math.floor(ms)); return this.up('L', b); }
  button(action, button = 1) { return this.up('B', Buffer.from([button, action])); }
  input(key, { phase = 0, source = 3, axis = 0, value = 0, page = 0, usage = 0, modifiers = 0 } = {}) { const b = Buffer.alloc(13); b.writeInt32LE(value); b.set([key, phase, source, axis], 4); b.writeUInt16LE(page, 8); b.writeUInt16LE(usage, 10); b[12] = modifiers; return this.up('I', b); }
  wheel(down = true) { return this.input(31, { phase: 3, source: 2, axis: 7, value: down ? -1 : 1 }); }
  motion(x, y, z) { const b = Buffer.alloc(6); [x, y, z].forEach((v, i) => b.writeInt16LE(v, i * 2)); return this.command('H', b); }
  async frame() { const fb = (await this.command('F')).find(r => r.kind === 5).data, out = new Uint8Array(210000); for (let i = 0; i < out.length; i++) out[i] = i & 1 ? fb[i >> 1] & 15 : fb[i >> 1] >> 4; return out; }
  // Visible interface objects, back to front, with absolute positions.
  async screen() {
    return (await this.command('U')).find(r => r.kind === 7).data.toString().split('\x1e').map(l => l.replace(/^\n/, '')).filter(Boolean).map(line => {
      const [kind, x, y, w, h, needW, needH, fill, border, large, icon, from, to, ...text] = line.split('\t');
      return { kind, x: +x, y: +y, w: +w, h: +h, needW: +needW, needH: +needH, level: +fill / 17, border: +border, large: large === '1', from: +from, to: +to, text: text.join('\t') };
    });
  }
  async words() { return (await this.screen()).filter(o => o.kind === 'label').map(o => o.text); }
  async counters() { const d = (await this.command('Q')).find(r => r.kind === 6).data; return Object.fromEntries(['locks', 'presents', 'dirtyPixels', 'exits', 'heap', 'heapPeak', 'subscribed', 'imu', 'blocks'].map((k, i) => [k, d.readUInt32LE(i * 4)])); }
  async close() { this.process.stdin.end(); await new Promise(r => this.exited === undefined ? this.process.once('exit', r) : r()); if (this.exited) throw new Error(this.stderr); }
}
