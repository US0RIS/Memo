// gm.shorts-player 3.0, little endian. Every message starts with
// version:u8 op:u8 epoch:u16 sequence:u32. Keep in step with shorts_player.c.
export const CHANNEL_DOWN = 0x5356, CHANNEL_UP = 0x5357;
export const DOWN = Object.freeze({ hello: 1, open: 2, frame: 3, state: 4, ping: 5, sink: 6, bench: 7, caption: 8, marks: 9 });
export const UP = Object.freeze({ info: 1, report: 2, control: 3, pong: 4, sink: 5, bench: 6, input: 7 });
export const CONTROL = Object.freeze({ next: 1, previous: 2, toggle: 3, exit: 4, volumeUp: 5, volumeDown: 6, suspend: 7, resume: 8, like: 9, save: 10, hide: 11, dislike: 12 });
// Playback state shown on the glasses and echoed in every report.
export const STATE = Object.freeze({ idle: 0, loading: 1, playing: 2, paused: 3, buffering: 4, empty: 5, failed: 6, end: 7, blocked: 8 });
export const OPTION = Object.freeze({ gestures: 1, rawInput: 2, controls: 4, title: 8, menu: 16 });
export const BENCH = Object.freeze({ full: 1, video: 2, heap: 3 });

export function message(op, epoch, sequence, body = 0) {
  const size = typeof body === 'number' ? body : body.length;
  const bytes = new Uint8Array(8 + size), view = new DataView(bytes.buffer);
  bytes[0] = 1; bytes[1] = op; view.setUint16(2, epoch, true); view.setUint32(4, sequence >>> 0, true);
  if (typeof body !== 'number') bytes.set(body, 8);
  return { bytes, view };
}
export function utf8(text, limit) {
  let bytes = new TextEncoder().encode(String(text ?? ''));
  if (bytes.length > limit) { let end = limit; while (end > 0 && (bytes[end] & 0xc0) === 0x80) end--; bytes = bytes.subarray(0, end); }
  return bytes;
}
export function openMessage(epoch, { options = 0, state = STATE.loading, index = 0, total = 0, title = '', credit = '' }) {
  const a = utf8(title, 120), b = utf8(credit, 120), { bytes, view } = message(DOWN.open, epoch, 0, 8 + a.length + b.length);
  bytes[8] = options; bytes[9] = state; view.setUint16(10, index, true); view.setUint16(12, total, true); bytes[14] = a.length; bytes[15] = b.length;
  bytes.set(a, 16); bytes.set(b, 16 + a.length);
  return bytes;
}
export function stateMessage(epoch, state, text) {
  const t = utf8(text, 80), { bytes } = message(DOWN.state, epoch, 0, 2 + t.length);
  bytes[8] = state; bytes[9] = t.length; bytes.set(t, 10);
  return bytes;
}
// due: when the words appear, in glasses time. An empty text ends the caption.
export function captionMessage(epoch, text, due, large) {
  const t = utf8(text, 200), { bytes, view } = message(DOWN.caption, epoch, 0, 6 + t.length);
  view.setUint32(8, due >>> 0, true); bytes[12] = large ? 1 : 0; bytes[13] = t.length; bytes.set(t, 14); return bytes;
}
// What the menu on the glasses shows as already done: 1 liked, 2 saved.
export function marksMessage(epoch, { liked = false, saved = false } = {}) { const { bytes } = message(DOWN.marks, epoch, 0, 1); bytes[8] = (liked ? 1 : 0) | (saved ? 2 : 0); return bytes; }
export function frameMessage(epoch, sequence, { due, width, height, scale, key, data }) {
  const { bytes, view } = message(DOWN.frame, epoch, sequence, 12 + data.length);
  view.setUint32(8, due >>> 0, true); view.setUint16(12, width, true); view.setUint16(14, height, true);
  bytes[18] = scale; bytes[19] = key ? 1 : 0; bytes.set(data, 20);
  return bytes;
}
export function parseUp(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 8 || bytes[0] !== 1) return null;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = o => v.getUint16(o, true), u32 = o => v.getUint32(o, true);
  const out = { op: bytes[1], epoch: u16(2), sequence: u32(4) }, n = bytes.length;
  if (out.op === UP.info && n >= 24) return { ...out, width: u16(8), height: u16(10), refreshHz: u16(12), rawInput: !!(bytes[14] & 2), callEvents: !!(bytes[14] & 4), battery: bytes[15], arena: u32(16), glassMs: u32(20) };
  if (out.op === UP.report && n >= 60) return { ...out, glassMs: u32(8), nextSequence: u32(12), doneSequence: u32(16), queueBytes: u16(20), queueFrames: bytes[22], needKey: !!(bytes[23] & 1), callActive: !!(bytes[23] & 2), rawActive: !!(bytes[23] & 4), state: bytes[23] >> 3, slack: v.getInt16(24, true), maxDecodeMs: u16(26), received: u32(28), presented: u32(32), skipped: u32(36), dropped: u32(40), decodeMs: u32(44), blitMs: u32(48), loops: u32(52), receivedBytes: u32(56), battery: n >= 61 && bytes[60] <= 100 ? bytes[60] : 0 };
  if (out.op === UP.control && n >= 9) return { ...out, action: bytes[8] };
  if (out.op === UP.pong && n >= 12) return { ...out, glassMs: u32(8) };
  if (out.op === UP.sink && n >= 20) return { ...out, bytes: u32(8), messages: u32(12), elapsedMs: u32(16) };
  if (out.op === UP.bench && n >= 24) return { ...out, kind: bytes[8], count: u16(10), busyMs: u32(12), elapsedMs: u32(16), value: u32(20) };
  if (out.op === UP.input && n >= 20) return { ...out, source: bytes[8] ? 'accessory' : 'button', key: bytes[9], phase: bytes[10], device: bytes[11], axis: bytes[12], value: v.getInt32(16, true) };
  return null;
}
