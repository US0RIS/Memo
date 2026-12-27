// The layout the glasses do, in JavaScript, for the preview and for finding layout problems.
// source_studio.c does the same in whole numbers; a test compares both.
import { KIND } from './resolve.js';
export const SCREEN = Object.freeze({ width: 600, height: 350, left: 20, top: 14, bottom: 14, dots: 16 });
// Widths of the characters 32..126 in the glasses' two fonts. Estimates until glasses have
// been connected once: then the app stores what they really measured.
const guess = size => Array.from({ length: 95 }, (_, i) => { const c = String.fromCharCode(32 + i), w = " .,:;'!|il".includes(c) ? 0.28 : 'jtfr()[]{}I'.includes(c) ? 0.36 : 'mwMW@%'.includes(c) ? 0.86 : /[A-Z&]/.test(c) ? 0.66 : /[0-9+=<>$#~]/.test(c) ? 0.57 : 0.55; return Math.round(w * size); });
export const DEFAULT_FONTS = [{ height: 30, line: 35, wide: 23, widths: guess(23) }, { height: 38, line: 44, wide: 29, widths: guess(29) }];
export const makeFonts = list => list.map((f, i) => ({ ...f, line: Math.max(f.height, i ? 44 : 35), wide: i ? 29 : 23 }));

const charWidth = (c, f) => { const k = c.codePointAt(0); if (k >= 32 && k < 127) return f.widths[k - 32]; if (k === 0xb0 || k === 0x2019 || k === 0xb7) return Math.round(f.wide * 0.4); return k < 0x2e80 ? Math.round(f.wide * 0.57) : f.wide; };
export const textWidth = (s, f) => { let w = 0; for (const c of s) w += charWidth(c, f); return w; };
export function wrap(s, f, width) {
  const lines = [];
  for (const para of s.split('\n')) { let line = '', w = 0; for (const word of para.match(/ +|[^ ]+/g) ?? ['']) { const ww = textWidth(word, f); if (w + ww <= width) { line += word; w += ww; continue; } if (word[0] === ' ') { lines.push(line); line = ''; w = 0; continue; } if (line.trim()) { lines.push(line); line = ''; w = 0; } else { line = ''; w = 0; } if (ww <= width) { line = word; w = ww; continue; } for (const c of word) { const cw = charWidth(c, f); if (w + cw > width && line) { lines.push(line); line = ''; w = 0; } line += c; w += cw; } } lines.push(line); }
  return lines;
}
export const bigWidth = (s, h) => { let w = 0; for (const c of s) w += Math.floor(h * (/[0-9+]/.test(c) ? 60 : c === '%' ? 80 : c === '-' || c === '/' || c === '°' ? 44 : 26) / 100); return w; };

export function measure(t, max, fonts) { // natural size inside a width; sets t.nw, t.nh
  const want = t.w > 0 ? Math.min(t.w, max) : t.w < 0 ? Math.floor(max * -t.w / 100) : 0, room = want || max; let w = 0, h = 0;
  switch (t.kind) {
    case KIND.TEXT: { const f = fonts[t.large ? 1 : 0], lines = wrap(t.text, f, room), n = Math.min(t.lines, lines.length); w = Math.min(room, Math.max(...lines.map(l => textWidth(l, f))) + 2); h = n * f.line - (f.line - f.height); t.cut = lines.length > t.lines; break; }
    case KIND.BIG: w = bigWidth(t.text, t.h); h = t.h; break; case KIND.ICON: w = h = t.large ? 56 : 28; break; case KIND.BAR: case KIND.RULE: case KIND.CHART: w = room; h = t.h; break; case KIND.SPACE: w = t.w; h = t.h; break; case KIND.GAUGE: case KIND.TOGGLE: case KIND.IMAGE: w = room < t.w ? room : t.w || room; h = t.h; break;
    default: {
      const edge = t.border ? 2 : 0, px = 2 * (t.padx + edge), inner = Math.max(1, room - px), gaps = t.gap * Math.max(0, t.kids.length - 1);
      if (t.dir === 1) {
        let left = inner - gaps, weight = 0; for (const k of t.kids) if (k.grow) weight += k.grow; else { measure(k, k.w < 0 ? inner : Math.max(1, left), fonts); left -= k.nw; w += k.nw; } left = Math.max(0, left);
        let rest = left, wt = weight; for (const k of t.kids) if (k.grow) { const share = Math.floor(rest * k.grow / wt); rest -= share; wt -= k.grow; measure(k, Math.max(1, share), fonts); k.nw = share; w += share; } for (const k of t.kids) h = Math.max(h, k.nh); w += gaps; if (t.justify === 3 && t.kids.length > 1) w = inner;
      } else for (const k of t.kids) { measure(k, inner, fonts); w = Math.max(w, k.nw); h = t.dir === 2 ? Math.max(h, k.nh) : h + k.nh; }
      if (t.dir === 0) h += gaps; w += px; h += 2 * (t.pady + edge); if (t.h > 0) h = t.h;
    }
  }
  t.nw = want || Math.min(w, max); t.nh = h;
}
export function place(t, x, y, w, h) { // sets t.x, t.y, t.fw, t.fh
  Object.assign(t, { x, y, fw: w, fh: h }); if (t.kind !== KIND.BOX || !t.kids.length) return;
  const edge = t.border ? 2 : 0, ix = x + t.padx + edge, iy = y + t.pady + edge, iw = w - 2 * (t.padx + edge), ih = h - 2 * (t.pady + edge), n = t.kids.length, off = (mode, space) => mode === 1 ? Math.floor(space / 2) : mode === 2 ? space : 0;
  if (t.dir === 2) { for (const k of t.kids) { const kw = t.align === 3 ? iw : Math.min(k.nw, iw), kh = Math.min(k.nh, ih); place(k, ix + off(t.align, iw - kw), iy + off(t.justify, ih - kh), kw, kh); } return; }
  const row = t.dir === 1, total = t.kids.reduce((s, k) => s + (row ? k.nw : k.nh), 0) + t.gap * (n - 1); let extra = Math.max(0, (row ? iw : ih) - total), weight = row ? 0 : t.kids.reduce((s, k) => s + k.grow, 0), at = row ? ix : iy, gap = t.gap;
  if (!weight) { if (t.justify === 3 && n > 1) gap += Math.floor(extra / (n - 1)); else at += off(t.justify, extra); }
  for (const k of t.kids) {
    let main = row ? k.nw : k.nh; if (weight && k.grow) { const share = Math.floor(extra * k.grow / weight); extra -= share; weight -= k.grow; main += share; }
    if (row) { const kh = t.align === 3 ? ih : Math.min(k.nh, ih); place(k, at, iy + off(t.align, ih - kh), main, kh); } else { const kw = t.align === 3 || k.kind === KIND.CHART ? iw : Math.min(k.nw, iw); place(k, ix + off(t.align, iw - kw), at, kw, main); }
    at += main + gap;
  }
}
export function layout(root, fonts = DEFAULT_FONTS, { dots = false } = {}) {
  const w = SCREEN.width - 2 * SCREEN.left, room = SCREEN.height - SCREEN.top - SCREEN.bottom - (dots ? SCREEN.dots : 0); measure(root, w, fonts); const h = Math.max(root.nh, room); place(root, SCREEN.left, SCREEN.top, w, h); return { width: w, height: h, room, scrolls: root.nh > room };
}
// What an agent without eyes needs to know about the picture.
export function diagnose(root, box) {
  const notes = [], walk = (t, path) => { if (t.kind === KIND.TEXT && t.cut) notes.push(`Cut off after ${t.lines} line(s): "${t.text.slice(0, 50)}" (${t.fw} px wide)`); if (t.x + t.fw > SCREEN.left + box.width + 1) notes.push(`${path} is ${t.x + t.fw - SCREEN.left - box.width} px too wide for the screen`); if (t.kind === KIND.TEXT && t.text.length > 3 && t.fw < 40) notes.push(`"${t.text.slice(0, 30)}" has only ${t.fw} px of width`); if (t.kind === KIND.CHART && t.fh < 30) notes.push('A chart is less than 30 px high'); if (t.kind === KIND.BOX && t.dir === 1) { const over = t.kids.reduce((s, k) => s + k.fw, 0) + t.gap * Math.max(0, t.kids.length - 1) - (t.fw - 2 * t.padx); if (over > 1) notes.push(`The contents of a row are ${over} px too wide`); } t.kids.forEach((k, i) => walk(k, `${path}[${i}]`)); };
  walk(root, 'view'); if (box.scrolls) notes.push(`Content is ${box.height} px high; ${box.room} px fit without scrolling`); let used = 0; const low = t => { if (t.kind !== KIND.BOX && t.kind !== KIND.SPACE) used = Math.max(used, t.y + t.fh); t.kids.forEach(low); }; low(root); if (used < 150) notes.push('More than half of the screen is empty. Consider a larger value, more facts, or centring'); return [...new Set(notes)].slice(0, 20);
}
export function outline(t, depth = 0) { const name = Object.keys(KIND).find(k => KIND[k] === t.kind).toLowerCase(), pad = '  '.repeat(depth); return [`${pad}${t.kind === KIND.BOX ? ['column', 'row', 'overlay'][t.dir] : name} x${t.x} y${t.y} ${t.fw}x${t.fh}${t.text !== undefined ? ` "${t.text.slice(0, 40).replace(/\n/g, ' / ')}"` : ''}${t.action ? ' (pressable)' : ''}`, ...t.kids.flatMap(k => outline(k, depth + 1))]; }
