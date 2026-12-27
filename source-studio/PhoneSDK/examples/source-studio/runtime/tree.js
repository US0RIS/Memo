// Node trees as bytes, and the smallest update between two trees. Read by source_studio.c.
// Every node: kind:u8 children:u8 grow:u8 action:u8 width:i16 height:i16, then its own fields.
import { KIND } from './resolve.js';
import { utf8 } from '../core/transport/message.js';
export const FLAG = Object.freeze({ MODAL: 1, GUARD: 2, STALE: 4 }), MAX_BODY = 8000;
const byte = v => Math.max(0, Math.min(255, Math.round(v)));
export function encodeNodes(root) { // one Uint8Array per node, parents before children
  const out = [];
  const walk = t => {
    let own = []; const s = t.text === undefined ? null : utf8(t.text, 600);
    switch (t.kind) {
      case KIND.BOX: own = [t.dir | t.align << 2 | t.justify << 4, byte(t.border), byte(t.gap), byte(t.padx), byte(t.pady)]; break;
      case KIND.TEXT: own = [(t.large ? 1 : 0) | t.align << 1, t.level, byte(t.lines), s.length & 255, s.length >> 8, ...s]; break;
      case KIND.BIG: own = [t.level, s.length, ...s]; break; case KIND.ICON: own = [t.icon, t.large ? 1 : 0, t.level]; break;
      case KIND.BAR: case KIND.GAUGE: case KIND.TOGGLE: own = [t.value & 255, t.value >> 8]; break; case KIND.CHART: own = [t.style, t.marker, t.points.length, ...t.points]; break;
      case KIND.IMAGE: own = [(t.asset ?? 0) & 255, (t.asset ?? 0) >> 8]; break;
    }
    const b = new Uint8Array(8 + own.length), v = new DataView(b.buffer); b[0] = t.kind; b[1] = t.kids.length; b[2] = byte(t.grow); b[3] = t.action; v.setInt16(4, t.w, true); v.setInt16(6, t.h, true); b.set(own, 8); out.push(b); t.kids.forEach(walk);
  };
  walk(root); return out;
}
const join = list => { const out = new Uint8Array(list.reduce((s, b) => s + b.length, 0)); let at = 0; for (const b of list) { out.set(b, at); at += b.length; } return out; };
const equal = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
// head: { views, index, flags, focus }
export function viewBody(nodes, head) { const body = join([Uint8Array.of(head.views, head.index, head.flags, head.focus ?? 0, nodes.length), ...nodes]); if (body.length > MAX_BODY) throw new RangeError('The view is too large for the glasses'); return body; }
// null: nothing changed. { full } when the structure differs or a patch would not save much.
export function difference(before, after, head, oldHead) {
  const sameHead = oldHead && ['views', 'index', 'flags'].every(k => oldHead[k] === head[k]); if (!before || !sameHead || before.length !== after.length || before.some((b, i) => b[0] !== after[i][0] || b[1] !== after[i][1])) return { full: viewBody(after, head) };
  const parts = []; after.forEach((b, i) => { if (!equal(b, before[i])) parts.push(Uint8Array.of(i, b.length & 255, b.length >> 8), b); }); if (!parts.length) return null;
  const patch = join([Uint8Array.of(parts.length / 2), ...parts]), full = viewBody(after, head); return patch.length < full.length * 0.8 ? { patch } : { full };
}
