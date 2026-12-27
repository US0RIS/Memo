// The message frame both sides use, little endian:
//   version:u8 op:u8 epoch:u16 sequence:u32 body
// The epoch names what the message belongs to (one video, one page), so that late
// messages of the last one can be told apart. Glasses side: glasses/mc_bytes.h.
export const VERSION = 1, HEADER = 8;

// body: a number of bytes to leave free, or the bytes themselves.
export function message(op, epoch = 0, sequence = 0, body = 0) {
  const size = typeof body === 'number' ? body : body.length, bytes = new Uint8Array(HEADER + size), view = new DataView(bytes.buffer);
  bytes[0] = VERSION; bytes[1] = op; view.setUint16(2, epoch, true); view.setUint32(4, sequence >>> 0, true);
  if (typeof body !== 'number') bytes.set(body, HEADER);
  return { bytes, view };
}
// Returns null for anything that is not one of these messages. Check `size` before reading the body.
export function parse(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < HEADER || bytes[0] !== VERSION) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { op: bytes[1], epoch: view.getUint16(2, true), sequence: view.getUint32(4, true), size: bytes.length - HEADER, body: bytes.subarray(HEADER), view };
}
// Epochs run from 1 to 65535; 0 means "none".
export const nextEpoch = epoch => epoch % 65535 + 1;
// UTF-8 of at most `limit` bytes that never ends inside a character.
export function utf8(text, limit) {
  let bytes = new TextEncoder().encode(String(text ?? ''));
  if (bytes.length > limit) { let end = limit; while (end > 0 && (bytes[end] & 0xc0) === 0x80) end--; bytes = bytes.subarray(0, end); }
  return bytes;
}
