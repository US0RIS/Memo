// Measurements that only mean something on real glasses. Results say where they
// were taken; a simulator run must never be quoted as Bluetooth performance.
import { DOWN, UP, BENCH, message } from './protocol.js';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const quantile = (a, q) => a.length ? [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * q))] : null;
const round = v => v == null ? null : Math.round(v * 10) / 10;

export async function roundTrips(link, count = 30) {
  const times = [];
  for (let i = 0; i < count; i++) {
    const id = 0x40000000 + i, start = link.now(), reply = link.wait(m => m.op === UP.pong && m.sequence === id, 3000);
    await link.raw(message(DOWN.ping, link.epoch, id).bytes);
    try { await reply; times.push(link.now() - start); } catch { /* counted as lost */ }
  }
  return { sent: count, answered: times.length, medianMs: round(quantile(times, 0.5)), p95Ms: round(quantile(times, 0.95)) };
}

export async function throughput(link, size, parallel, milliseconds = 2500) {
  let sequence = 0, bytes = 0, stop = false; const start = link.now(), latency = [];
  const sender = async () => {
    while (!stop) {
      const m = message(DOWN.sink, link.epoch, sequence++, size - 8).bytes; crypto.getRandomValues(m.subarray(9, Math.min(size, 60000)));
      m[8] = 0; const t = link.now(); await link.raw(m); latency.push(link.now() - t); bytes += size;
      if (link.now() - start >= milliseconds) stop = true;
    }
  };
  await Promise.all(Array.from({ length: parallel }, sender));
  const final = message(DOWN.sink, link.epoch, sequence, 8).bytes; final[8] = 1;
  const reply = link.wait(m => m.op === UP.sink && m.sequence === sequence, 8000);
  await link.raw(final); const got = await reply, elapsed = link.now() - start;
  return { size, parallel, kBps: round(got.bytes / elapsed), sentBytes: bytes + 16, receivedBytes: got.bytes, medianSendMs: round(quantile(latency, 0.5)), p95SendMs: round(quantile(latency, 0.95)) };
}

export async function deviceRun(link, kind, count) {
  const reply = link.wait(m => m.op === UP.bench && m.kind === kind, 30000), { bytes, view } = message(DOWN.bench, link.epoch, 0, 4);
  bytes[8] = kind; view.setUint16(10, count, true); await link.raw(bytes); const r = await reply;
  return kind === BENCH.heap ? { largestFreeBlock: r.value } : { frames: r.count, drawMsPerFrame: round(r.busyMs / r.count), framesPerSecond: round(r.count * 1000 / Math.max(1, r.elapsedMs)) };
}

export async function playback(link, seconds = 15) {
  await link.wait(m => m.op === UP.report);
  const a = { ...link.report }, s = { ...link.stats }, t = link.now(); await sleep(seconds * 1000);
  const b = link.report, e = link.stats, dt = (link.now() - t) / 1000, glasses = Math.max(1, (b.glassMs - a.glassMs) >>> 0) / 1000, decoded = b.received - a.received - (b.dropped - a.dropped);
  return { seconds: round(dt), shownFps: round((b.presented - a.presented) / glasses), sourceFramesOffered: e.captured - s.captured, skippedByPhone: e.linkSkips - s.linkSkips,
    skippedLateOnGlasses: b.skipped - a.skipped, droppedOnGlasses: b.dropped - a.dropped, kBps: round((e.bytes - s.bytes) / dt / 1000), encodeMs: round((e.encodeMs - s.encodeMs) / Math.max(1, e.sent - s.sent)),
    decodeMs: round((b.decodeMs - a.decodeMs) / Math.max(1, decoded)), drawMs: round((b.blitMs - a.blitMs) / Math.max(1, b.presented - a.presented)), glassesLoopsPerSecond: round((b.loops - a.loops) / glasses),
    delayMs: Math.round(link.playout), rateKBps: round(link.rate / 1000), picture: `${link.encoder?.width}x${link.encoder?.height}`, restarts: e.keys - s.keys };
}

export async function runBenchmark({ gm, link, player, place, progress = () => {} }) {
  const result = { app: 'Source Shorts Player 1.2.1', place, startedAt: new Date().toISOString(), userAgent: navigator.userAgent, display: link.info };
  try { result.device = await gm.device.getInfo(); } catch { result.device = null; }
  const step = async (name, run) => { progress(name); try { result[name] = await run(); } catch (error) { result[name] = { error: error.message }; } };
  if (player.playing) for (const quality of ['full', 'fast']) await step(`playback-${quality}`, async () => { link.forcedQuality = quality; await sleep(3000); return playback(link, 12); });
  link.forcedQuality = null;
  const resume = player.playing; if (resume) player.pause(); await sleep(500);
  await step('roundTrip', () => roundTrips(link));
  result.throughput = [];
  for (const [size, parallel] of [[500, 1], [1500, 1], [4000, 1], [12000, 1], [1500, 3], [4000, 3]]) {
    progress(`throughput ${size} B x${parallel}`);
    try { result.throughput.push(await throughput(link, size, parallel)); } catch (error) { result.throughput.push({ size, parallel, error: error.message }); }
  }
  await step('drawFullScreen', () => deviceRun(link, BENCH.full, 60));
  await step('drawVideoArea', () => deviceRun(link, BENCH.video, 60));
  await step('memory', () => deviceRun(link, BENCH.heap, 1));
  if (resume) player.resume();
  return result;
}
