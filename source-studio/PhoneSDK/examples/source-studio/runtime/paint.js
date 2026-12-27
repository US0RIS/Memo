// Draws a laid out tree the way the glasses do: light on nothing. For the preview on the
// phone and for the picture that an AI model with eyes gets to check.
import { KIND } from './resolve.js';
import { DEFAULT_FONTS, SCREEN, textWidth, wrap } from './layout.js';
import { BIG, bigStroke } from './big.js';
import { ICON_NAMES } from './icon-names.js';
import { svg } from '../ui/icons.js';
const cache = new Map(), shade = level => `rgb(0 ${level * 16} 0)`;
function iconImage(name, level) { const key = `${name}/${level}`; if (!cache.has(key)) { const i = new Image(); i.src = `data:image/svg+xml,${encodeURIComponent(svg(name).replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" width="112" height="112" ').replaceAll('currentColor', shade(level)))}`; cache.set(key, i.decode().then(() => i, () => null)); } return cache.get(key); }
const rounded = (x, a, b, w, h, r) => { x.beginPath(); x.roundRect(a, b, Math.max(0, w), Math.max(0, h), Math.min(r, w / 2, h / 2)); };
export async function paint(canvas, root, { fonts = DEFAULT_FONTS, focus = 0, scroll = 0, dots = 0, dot = 0, images = new Map(), background = null, title = '' } = {}) {
  const x = canvas.getContext('2d'), k = canvas.width / SCREEN.width, icons = new Map(), collect = t => { if (t.kind === KIND.ICON) icons.set(t, iconImage(ICON_NAMES[t.icon], t.level)); t.kids.forEach(collect); }; collect(root); for (const [t, i] of icons) icons.set(t, await i);
  x.setTransform(k, 0, 0, k, 0, 0); x.clearRect(0, 0, SCREEN.width, SCREEN.height); if (background) { x.fillStyle = background; x.fillRect(0, 0, SCREEN.width, SCREEN.height); }
  x.lineCap = x.lineJoin = 'round'; x.strokeStyle = shade(10); x.lineWidth = 2; rounded(x, 1, 1, 598, 348, 14); x.stroke();
  const bottom = SCREEN.height - SCREEN.bottom - (dots > 1 ? SCREEN.dots : 0); x.save(); x.beginPath(); x.rect(2, SCREEN.top - 6, 596, bottom - SCREEN.top + 10); x.clip(); x.translate(0, -scroll);
  const draw = t => {
    const { x: l, y: a, fw: w, fh: h } = t; x.setLineDash([]);
    if (t.kind === KIND.BOX && (t.border || (t.action && t.action === focus))) { const on = t.action && t.action === focus; x.strokeStyle = shade(on ? 15 : t.border); x.lineWidth = on ? 3 : 2; rounded(x, l + 1, a + 1, w - 2, h - 2, 12); x.stroke(); }
    if (t.kind === KIND.TEXT) { const f = fonts[t.large ? 1 : 0], lines = wrap(t.text, f, w + 2); x.fillStyle = shade(t.level); x.font = `${f.wide}px MiSans, "PingFang SC", system-ui, sans-serif`; x.textBaseline = 'middle'; lines.slice(0, t.lines).forEach((s, i) => { let s2 = s.trimEnd(); if (i === t.lines - 1 && lines.length > t.lines) { while (s2 && textWidth(`${s2}...`, f) > w) s2 = s2.slice(0, -1); s2 += '...'; } const tw = textWidth(s2, f), real = x.measureText(s2).width || 1, left = l + (t.align === 1 ? (w - tw) / 2 : t.align === 2 ? w - tw : 0); x.save(); x.translate(left, a + i * f.line + f.height / 2); x.scale(tw / real, 1); x.fillText(s2, 0, 1); x.restore(); }); }
    if (t.kind === KIND.BIG) { let at = l; x.strokeStyle = shade(t.level); x.lineWidth = bigStroke(t.h); for (const c of t.text) { for (const line of BIG[c] ?? []) { x.beginPath(); for (let i = 0; i < line.length; i += 2) x.lineTo(at + line[i] * t.h / 100, a + line[i + 1] * t.h / 100); x.stroke(); } at += Math.floor(t.h * (/[0-9+]/.test(c) ? 60 : c === '%' ? 80 : c === '-' || c === '/' || c === '°' ? 44 : 26) / 100); } }
    if (t.kind === KIND.ICON && icons.get(t)) x.drawImage(icons.get(t), l, a, w, h); if (t.kind === KIND.RULE) { x.fillStyle = shade(4); x.fillRect(l, a, w, 2); }
    if (t.kind === KIND.BAR) { x.strokeStyle = shade(4); x.lineWidth = 2; rounded(x, l + 1, a + 1, w - 2, h - 2, 6); x.stroke(); x.fillStyle = shade(15); if (t.value) { rounded(x, l, a, Math.max(h, w * t.value / 1000), h, 6); x.fill(); } }
    if (t.kind === KIND.GAUGE) { const r = w / 2 - 6, arc = (from, to, lv) => { x.beginPath(); x.strokeStyle = shade(lv); x.lineWidth = 10; x.arc(l + w / 2, a + h / 2, r, from, to); x.stroke(); }, s = Math.PI * 0.75; arc(s, s + Math.PI * 1.5, 4); if (t.value) arc(s, s + Math.PI * 1.5 * t.value / 1000, 15); }
    if (t.kind === KIND.TOGGLE) { x.strokeStyle = shade(t.value ? 15 : 10); x.lineWidth = 2; rounded(x, l + 1, a + 1, w - 2, h - 2, 14); x.stroke(); x.fillStyle = shade(t.value ? 15 : 10); x.beginPath(); x.arc(t.value ? l + w - 14 : l + 14, a + 14, 8, 0, 7); x.fill(); }
    if (t.kind === KIND.IMAGE && images.get(t.url)) x.drawImage(images.get(t.url), l, a, w, h); else if (t.kind === KIND.IMAGE) { x.strokeStyle = shade(4); x.lineWidth = 2; rounded(x, l + 1, a + 1, w - 2, h - 2, 8); x.stroke(); }
    if (t.kind === KIND.CHART) { const n = t.points.length, py = v => a + 3 + Math.round((h - 6) * (250 - v) / 250); if (t.style === 1) { const step = w / n, bw = Math.max(2, Math.floor(step * 0.65)); t.points.forEach((v, i) => { if (v === 255) return; x.fillStyle = shade(t.marker === 255 || t.marker === i ? 15 : 10); const y = py(v); x.fillRect(Math.floor(l + i * step + (step - bw) / 2), y, bw, Math.max(2, a + h - y)); }); } else { const px = i => l + 2 + Math.round((w - 4) * i / Math.max(1, n - 1)); if (t.style === 0) { x.fillStyle = shade(4); x.fillRect(l, a + h - 2, w, 2); } x.strokeStyle = shade(15); x.lineWidth = 3; x.beginPath(); let pen = false; t.points.forEach((v, i) => { if (v === 255) { pen = false; return; } if (pen) x.lineTo(px(i), py(v)); else x.moveTo(px(i), py(v)); pen = true; }); x.stroke(); if (t.marker !== 255 && t.points[t.marker] !== undefined && t.points[t.marker] !== 255) { x.fillStyle = shade(15); x.beginPath(); x.arc(px(t.marker), py(t.points[t.marker]), 6, 0, 7); x.fill(); } } }
    t.kids.forEach(draw);
  };
  draw(root); x.restore();
  if (dots > 1) for (let i = 0; i < dots; i++) { x.fillStyle = shade(i === dot ? 15 : 4); x.beginPath(); x.arc(SCREEN.width / 2 + (i - (dots - 1) / 2) * 18, SCREEN.height - 15, i === dot ? 4 : 3, 0, 7); x.fill(); }
}
