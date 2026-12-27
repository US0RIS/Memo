// gm.web-browser 1.0, little endian. Every message starts with
// version:u8 op:u8 epoch:u16 reserved:u32. Keep in step with web_browser.c.
export const CHANNEL_DOWN = 0x5742, CHANNEL_UP = 0x5743;
export const DOWN = Object.freeze({ hello: 1, page: 2, block: 3, strip: 4, targets: 5, status: 6, panel: 7, entry: 8, go: 9, settings: 10, ping: 11, picture: 12, suggest: 13 });
export const UP = Object.freeze({ info: 1, view: 2, action: 3, pong: 4, text: 5, input: 6 });
export const ACT = Object.freeze({ none: 0, scrollDown: 1, scrollUp: 2, pageDown: 3, pageUp: 4, press: 5, back: 6, menu: 7, exit: 8, cursor: 9, center: 10, forward: 11, reload: 12, address: 13, tabs: 14, mode: 15,
  link: 32, item: 33, close: 34, suspend: 35, resume: 36 });
export const INPUTS = Object.freeze(['wheelDown', 'wheelUp', 'press', 'double', 'triple', 'long', 'back', 'menu', 'next', 'previous', 'headLeft', 'headRight', 'nod']);
export const MODE = Object.freeze({ none: 0, text: 1, picture: 2 });
export const KIND = Object.freeze({ text: 0, title: 1, heading: 2, item: 3, quote: 4, code: 5, picture: 6, rule: 7, row: 8, note: 9 });
export const SET = Object.freeze({ large: 1, rawInput: 2, gestures: 4, cursor: 8, airy: 16, swapX: 32, swapY: 64 });
export const PAGE_PICK = 1, ENTRY_SECRET = 1, SLOTS = 96, SPANS = 12, TEXT_MAX = 700, STRIP_ROWS = 32, TARGETS = 160, ITEMS = 40;

export function utf8(text, limit) {
  let bytes = new TextEncoder().encode(String(text ?? ''));
  if (bytes.length > limit) { let end = limit; while (end > 0 && (bytes[end] & 0xc0) === 0x80) end--; bytes = bytes.subarray(0, end); }
  return bytes;
}
export function message(op, epoch, size) {
  const bytes = new Uint8Array(8 + size), view = new DataView(bytes.buffer);
  bytes[0] = 1; bytes[1] = op; view.setUint16(2, epoch, true);
  return { bytes, view };
}
export const hello = () => message(DOWN.hello, 0, 0).bytes;
export function pageMessage(epoch, { mode, pick = false, total, start = 0, offset = 0, title = '' }) {
  const t = utf8(title, 90), { bytes, view } = message(DOWN.page, epoch, 14 + t.length);
  bytes[8] = mode; bytes[9] = pick ? PAGE_PICK : 0; view.setUint32(10, total, true); view.setUint32(14, start, true); view.setInt32(18, offset, true); bytes.set(t, 22);
  return bytes;
}
export function blockMessage(epoch, index, block) {
  const t = utf8(block.text, TEXT_MAX), spans = (block.spans ?? []).slice(0, SPANS), { bytes, view } = message(DOWN.block, epoch, 12 + spans.length * 6 + t.length);
  view.setUint32(8, index, true); bytes[12] = block.kind; bytes[13] = spans.length;
  view.setUint16(14, block.width ?? 0, true); view.setUint16(16, block.height ?? 0, true); view.setUint16(18, t.length, true);
  spans.forEach(([from, to, link], i) => { view.setUint16(20 + i * 6, from, true); view.setUint16(22 + i * 6, to, true); view.setUint16(24 + i * 6, link, true); });
  bytes.set(t, 20 + spans.length * 6);
  return bytes;
}
export function stripMessage(epoch, index, data) { const { bytes, view } = message(DOWN.strip, epoch, 4 + data.length); view.setUint32(8, index, true); bytes.set(data, 12); return bytes; }
export function pictureMessage(epoch, index, width, height, data) {
  const { bytes, view } = message(DOWN.picture, epoch, 8 + data.length);
  view.setUint32(8, index, true); view.setUint16(12, width, true); view.setUint16(14, height, true); bytes.set(data, 16);
  return bytes;
}
export function targetsMessage(epoch, targets) {
  const list = targets.slice(0, TARGETS), { bytes, view } = message(DOWN.targets, epoch, 4 + list.length * 12);
  view.setUint16(10, list.length, true);
  list.forEach((t, i) => { const o = 12 + i * 12; [t.link, t.x, t.w, t.h].forEach((v, k) => view.setUint16(o + k * 2, v, true)); view.setUint32(o + 8, t.y, true); });
  return bytes;
}
export function statusMessage(text, stays = false) { const t = utf8(text, 90), { bytes } = message(DOWN.status, 0, 1 + t.length); bytes[8] = stays ? 1 : 0; bytes.set(t, 9); return bytes; }
export function panelMessage(id, title, items, chosen = 0) {
  const parts = [title, ...items.slice(0, ITEMS)].map(x => utf8(x, 72)), { bytes } = message(DOWN.panel, 0, 3 + parts.reduce((n, p) => n + 1 + p.length, 0));
  bytes[8] = id; bytes[9] = parts.length - 1; bytes[10] = chosen;
  let at = 11; for (const p of parts) { bytes[at++] = p.length; bytes.set(p, at); at += p.length; }
  return bytes;
}
export const closePanel = () => message(DOWN.panel, 0, 0).bytes;
export function entryMessage(id, title, text = '', secret = false) {
  const a = utf8(title, 90), b = utf8(text, 230), { bytes } = message(DOWN.entry, 0, 3 + a.length + b.length);
  bytes[8] = id; bytes[9] = secret ? ENTRY_SECRET : 0; bytes[10] = a.length; bytes.set(a, 11); bytes.set(b, 11 + a.length);
  return bytes;
}
export const closeEntry = () => message(DOWN.entry, 0, 0).bytes;
export function suggestMessage(id, list) {
  const parts = list.slice(0, 3).map(x => utf8(x, 62)), { bytes } = message(DOWN.suggest, 0, 2 + parts.reduce((n, p) => n + 1 + p.length, 0));
  bytes[8] = id; bytes[9] = parts.length; let at = 10; for (const p of parts) { bytes[at++] = p.length; bytes.set(p, at); at += p.length; }
  return bytes;
}
export function goMessage(epoch, index, offset = 0) { const { bytes, view } = message(DOWN.go, epoch, 8); view.setUint32(8, index, true); view.setInt32(12, offset, true); return bytes; }
export function settingsMessage({ flags = 0, lines = 3, speed = 8, map = {} }) {
  const { bytes } = message(DOWN.settings, 0, 3 + INPUTS.length);
  bytes[8] = flags; bytes[9] = lines; bytes[10] = speed; INPUTS.forEach((name, i) => { bytes[11 + i] = ACT[map[name]] ?? ACT.none; });
  return bytes;
}
export function parseUp(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 8 || bytes[0] !== 1) return null;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), n = bytes.length, out = { op: bytes[1], epoch: v.getUint16(2, true) };
  if (out.op === UP.info && n >= 18) return { ...out, width: v.getUint16(8, true), height: v.getUint16(10, true), rawInput: !!(bytes[12] & 1), motion: !!(bytes[12] & 2), battery: bytes[13], slots: v.getUint16(14, true), pictures: bytes[16] };
  if (out.op === UP.view && n >= 36) return { ...out, mode: bytes[8], picking: !!(bytes[9] & 1), panel: !!(bytes[9] & 2), entry: !!(bytes[9] & 4), cursor: !!(bytes[9] & 8), top: v.getUint32(10, true), offset: v.getInt32(14, true), bytes: v.getUint32(18, true), damaged: v.getUint32(22, true), clock: v.getUint32(26, true), busyMs: v.getUint32(30, true), battery: bytes[34], strips: bytes[35] };
  if (out.op === UP.action && n >= 14) return { ...out, action: bytes[8], id: bytes[9], value: v.getUint32(10, true) };
  if (out.op === UP.pong && n >= 12) return { ...out, clock: v.getUint32(8, true) };
  if (out.op === UP.text && n >= 12) { const size = v.getUint16(10, true); if (n < 12 + size) return null; return { ...out, id: bytes[8], done: bytes[9], text: new TextDecoder().decode(bytes.subarray(12, 12 + size)) }; }
  if (out.op === UP.input && n >= 20) return { ...out, source: bytes[8] ? 'accessory' : 'button', key: bytes[9], phase: bytes[10], device: bytes[11], value: v.getInt32(12, true), usage: v.getUint16(16, true) };
  return null;
}
