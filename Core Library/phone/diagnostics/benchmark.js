// Measures a link to the glasses. Every report says where it was taken, because numbers
// from a simulator say nothing about real Bluetooth.
import { quantile, round } from './stats.js';
export const PLACES = Object.freeze(['simulator', 'glasses']);

// ping() resolves when the glasses have answered and rejects when they have not in time.
export async function roundTrips(ping, count = 30, now = () => performance.now()) {
  const times = [];
  for (let i = 0; i < count; i++) { const start = now(); try { await ping(); times.push(now() - start); } catch { /* counted as lost */ } }
  return { sent: count, answered: times.length, medianMs: round(quantile(times, 0.5)), p95Ms: round(quantile(times, 0.95)) };
}

// send(bytes) resolves when the message was accepted. finish() asks the glasses how many
// bytes arrived and resolves with that number: what was sent is not proof of what arrived.
export async function throughput({ send, finish, fill = size => crypto.getRandomValues(new Uint8Array(size)) }, { size = 1500, parallel = 1, milliseconds = 2500, now = () => performance.now() } = {}) {
  const latency = [], start = now(); let sent = 0, failed = null;
  const sender = async () => { while (!failed && now() - start < milliseconds) { const bytes = fill(size), at = now(); try { await send(bytes); } catch (e) { failed = e; return; } latency.push(now() - at); sent += size; } };
  await Promise.all(Array.from({ length: parallel }, sender)); if (failed) throw failed;
  const received = await finish(), elapsed = Math.max(1, now() - start);
  return { size, parallel, kBps: round(received / elapsed), sentBytes: sent, receivedBytes: received, medianSendMs: round(quantile(latency, 0.5)), p95SendMs: round(quantile(latency, 0.95)) };
}

// steps: { name: async () => result }. One failing step does not lose the others.
export async function runReport({ app, place, steps, about = {}, progress = () => {}, now = () => performance.now() }) {
  if (!PLACES.includes(place)) throw new TypeError(`place must be one of: ${PLACES.join(', ')}`);
  const report = { app, place, startedAt: new Date().toISOString(), about, results: {} }, start = now();
  for (const [name, run] of Object.entries(steps)) { progress(name); try { report.results[name] = await run(); } catch (e) { report.results[name] = { error: e?.message ?? String(e) }; } }
  report.seconds = round((now() - start) / 1000); return report;
}

// The change of every number both reports have. Refuses to compare a simulator with glasses.
export function compare(before, after) {
  if (before.place !== after.place) throw new Error(`Not comparable: one report is from the ${before.place}, the other from the ${after.place}`);
  const out = {}, walk = (a, b, path) => { for (const k of Object.keys(a ?? {})) { const x = a[k], y = b?.[k], p = path ? `${path}.${k}` : k; if (typeof x === 'number' && typeof y === 'number') out[p] = { before: x, after: y, percent: x ? round((y - x) / Math.abs(x) * 100) : null }; else if (x && y && typeof x === 'object' && typeof y === 'object') walk(x, y, p); } };
  walk(before.results, after.results, ''); return out;
}
