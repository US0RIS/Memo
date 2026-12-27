// Visual mode. The phone's own web engine lays the page out, in a frame where no script can
// run. The result is painted for a see-through display: text bright, backgrounds unlit so that
// the page floats in the room, pictures as they are. Strips are painted only when the glasses need them.
import { STRIP_ROWS } from './protocol.js';
import { encodeStrip } from './strip.js';
import { absolute, bestImage, isField, describe, otherName } from './page.js';
const WIDTH = 600, CHUNK = 10, IMAGES = 'https://images.weserv.nl/';
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map(v => (v + 0.5) / 16 - 0.5);
const colour = (() => { const cache = new Map(); return c => { let v = cache.get(c); if (!v) { const m = c.match(/[\d.]+/g)?.map(Number) ?? [0, 0, 0, 0]; v = { l: (m[0] * 0.299 + m[1] * 0.587 + m[2] * 0.114) / 255, a: m.length > 3 ? m[3] : 1 }; cache.set(c, v); } return v; }; })();
const PLAIN = 'body{font:16px/1.4 sans-serif;margin:10px}h1{font-size:24px}h2{font-size:19px}h3{font-size:17px}h1,h2,h3,p{margin:8px 0}ul,ol{list-style:none;padding:0;margin:4px 0}li{margin:4px 0}img{width:auto!important;height:auto!important;max-width:100%;max-height:220px}svg{width:18px!important;height:18px!important}nav li,header li,footer li{display:inline-block;margin-right:12px}button{border:0}';
const gray = v => { const n = Math.round(Math.max(0, Math.min(1, v)) * 255); return `rgb(${n},${n},${n})`; };

// On a see-through display, white is a lamp. A plain light background is left out so that
// the subject floats on its own; other bright pictures are darkened as a whole.
export function calmGray(v, w, h, limit = 0.42) {
  const n = w * h, out = Float32Array.from(v); let sum = 0; for (const l of v) sum += l; const bright = sum / n > limit;
  const back = new Uint8Array(n), stack = [], LIGHT = 0.8, add = (i, from) => { if (!back[i] && v[i] > LIGHT && Math.abs(v[i] - from) < 0.05) { back[i] = 1; stack.push(i); } };
  for (let x = 0; x < w; x++) { add(x, v[x]); add(n - w + x, v[n - w + x]); } for (let y = 0; y < h; y++) { add(y * w, v[y * w]); add(y * w + w - 1, v[y * w + w - 1]); }
  let count = 0; while (stack.length) { const i = stack.pop(), x = i % w; count++; if (x) add(i - 1, v[i]); if (x < w - 1) add(i + 1, v[i]); if (i >= w) add(i - w, v[i]); if (i < n - w) add(i + w, v[i]); }
  // A plain background has one tone and lies all around; a sky or a bright floor does not, and stays.
  let m = 0, spread = 0; for (let i = 0; i < n; i++) if (back[i]) m += v[i] / count; for (let i = 0; i < n; i++) if (back[i]) spread += (v[i] - m) ** 2 / count;
  const plain = count > n * 0.15 && spread < 0.0016 && back[0] + back[w - 1] + back[n - w] + back[n - 1] > 2; if (!plain && !bright) return null;
  if (plain) {
    // Light left inside letters and along edges belongs to the background too.
    let dark = 0, rest = 0, edge = 0; for (let i = 0; i < n; i++) if (!back[i]) { rest++; if (v[i] < 0.5) dark++; const x = i % w; if ((x && back[i - 1]) || (x < w - 1 && back[i + 1]) || (i >= w && back[i - w]) || (i < n - w && back[i + w])) edge++; }
    // Thin dark lines on white are writing or a drawing: those read better turned around.
    if (rest && edge > rest * 0.35 && dark > rest * 0.3) { for (let i = 0; i < n; i++) out[i] = (1 - v[i]) * 0.95; return out; }
    for (let i = 0; i < n; i++) if (back[i]) out[i] = 0; else { const x = i % w; if (v[i] > 0.6 && ((x && back[i - 1]) || (x < w - 1 && back[i + 1]) || (i >= w && back[i - w]) || (i < n - w && back[i + w]))) out[i] = v[i] * 0.5; }
  }
  sum = 0; for (const l of out) sum += l; const mean = sum / n; if (mean > limit) { const k = Math.log(limit) / Math.log(mean); for (let i = 0; i < n; i++) out[i] **= k; }
  return out;
}
export function calmed(image, width) {
  const w = Math.max(1, Math.min(WIDTH, Math.round(width), image.naturalWidth || width)), h = Math.max(1, Math.round(w * image.naturalHeight / image.naturalWidth)); if (w < 24 || h < 24 || h > 4000) return image;
  const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(image, 0, 0, w, h); const shot = x.getImageData(0, 0, w, h), d = shot.data, v = new Float32Array(w * h);
  for (let i = 0; i < v.length; i++) v[i] = (d[i * 4] * 0.299 + d[i * 4 + 1] * 0.587 + d[i * 4 + 2] * 0.114) / 255 * d[i * 4 + 3] / 255;
  const out = calmGray(v, w, h); if (!out) return image;
  for (let i = 0; i < v.length; i++) { d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = Math.round(out[i] * 255); d[i * 4 + 3] = 255; }
  x.putImageData(shot, 0, 0); c.naturalWidth = w; c.naturalHeight = h; return c;
}
export async function loadImage(src, { resize = 0, service = true } = {}) {
  const open = async (url, ms) => { const i = new Image(); i.crossOrigin = 'anonymous'; i.referrerPolicy = 'no-referrer'; i.src = url; await Promise.race([i.decode(), new Promise((_, no) => setTimeout(() => no(new Error('timeout')), ms))]); return i; };
  try { return await open(src, 6000); } catch (e) { if (!service || !/^https?:/.test(src)) throw e; return open(`${IMAGES}?url=${encodeURIComponent(src)}${resize ? `&w=${resize}&we` : ''}`, 9000); }
}
// One picture for Reader mode or full screen: 16 levels, spread error, fitted into the box.
export function imagePixels(image, maxW, maxH, enlarge = false) {
  const scale = Math.min(maxW / image.naturalWidth, maxH / image.naturalHeight, enlarge ? 4 : 1), w = Math.max(2, Math.round(image.naturalWidth * scale) & ~1), h = Math.max(1, Math.round(image.naturalHeight * scale));
  const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(image, 0, 0, w, h);
  const d = x.getImageData(0, 0, w, h).data, v = new Float32Array(w * h), out = new Uint8Array(w * h);
  let opaque = 0, sum = 0; for (let i = 0; i < v.length; i++) { const l = (d[i * 4] * 0.299 + d[i * 4 + 1] * 0.587 + d[i * 4 + 2] * 0.114) / 255, a = d[i * 4 + 3] / 255; v[i] = l; if (a > 0.5) { opaque++; sum += l; } }
  // Dark drawings on a transparent ground would be invisible: turn them around.
  const flip = opaque < v.length * 0.9 && sum / (opaque || 1) < 0.4;
  const sorted = Float32Array.from(v).sort(), low = sorted[v.length * 0.02 | 0], high = Math.max(low + 0.2, sorted[v.length * 0.98 | 0]);
  for (let i = 0; i < v.length; i++) { const a = d[i * 4 + 3] / 255; v[i] = (flip ? 1 - v[i] : Math.max(0, Math.min(1, (v[i] - low) / (high - low)))) * a * 15; }
  for (let y = 0, i = 0; y < h; y++) for (let x2 = 0; x2 < w; x2++, i++) {
    const q = Math.max(0, Math.min(15, Math.round(v[i]))), e = (v[i] - q) * 0.85; out[i] = q;
    if (x2 + 1 < w) v[i + 1] += e * 7 / 16; if (y + 1 < h) { if (x2) v[i + w - 1] += e * 3 / 16; v[i + w] += e * 5 / 16; if (x2 + 1 < w) v[i + w + 1] += e / 16; }
  }
  return { width: w, height: h, pixels: out };
}

export class VisualPage {
  constructor(page, { width = 400, images = true, calm = true, imageService = true, holder = document.body } = {}) { Object.assign(this, { page, css: width, scale: WIDTH / width, images, calm, imageService, holder, strips: new Map(), pictures: new Map(), links: [] }); }
  async layout({ signal } = {}) {
    const f = this.frame = document.createElement('iframe'); f.setAttribute('sandbox', 'allow-same-origin'); f.setAttribute('aria-hidden', 'true'); f.tabIndex = -1;
    f.style.cssText = `position:fixed;left:-10000px;top:0;width:${this.css}px;height:1200px;border:0;visibility:hidden`;
    const copy = this.page.doc.cloneNode(true), base = copy.createElement('base'); base.href = this.page.base; copy.head.prepend(base);
    const policy = copy.createElement('meta'); policy.httpEquiv = 'Content-Security-Policy'; policy.content = "default-src 'none'; style-src https: 'unsafe-inline'; font-src https: data:; img-src data:"; copy.head.prepend(policy);
    // Each element keeps a number, so a choice on the glasses finds the original one.
    const original = [...this.page.doc.body.querySelectorAll('*')], mirrored = [...copy.body.querySelectorAll('*')]; mirrored.forEach((e, i) => e.setAttribute('data-gm', i)); this.original = original;
    for (const img of copy.querySelectorAll('img')) { const w = +img.getAttribute('width'), h = +img.getAttribute('height'); if (!w || !h) continue;
      // An empty picture of the right size keeps the layout; the real one is painted later.
      if (!img.style.aspectRatio) img.style.aspectRatio = `${w}/${h}`; for (const x of img.parentElement?.localName === 'picture' ? img.parentElement.querySelectorAll('source') : []) x.remove();
      img.removeAttribute('srcset'); img.setAttribute('src', `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"/>`)}`);
    }
    const style = copy.createElement('style');
    style.textContent = 'svg:not([width]){width:1.5em;height:1.5em}*{animation:none!important;transition:none!important;scroll-behavior:auto!important}img{max-width:100%}'; copy.head.append(style);
    let loaded = false; const ready = new Promise(r => { f.onload = () => { loaded = true; r(); }; }); f.srcdoc = `<!doctype html>${copy.documentElement.outerHTML}`; this.holder.append(f);
    // Apple's web engine applies no style at all while one stylesheet is missing. So one that
    // hangs is first asked for at the site's other name, then left out for the others' sake.
    const late = act => { if (loaded || !f.contentDocument) return; for (const l of f.contentDocument.querySelectorAll('link[rel~="stylesheet"][href]')) if (!l.sheet) act(l); };
    const timers = [setTimeout(() => late(l => { const u = otherName(l.href); if (u) l.href = u; }), 2000), setTimeout(() => late(l => l.remove()), 4500)];
    signal?.addEventListener('abort', () => timers.forEach(clearTimeout), { once: true });
    await Promise.race([ready, new Promise(r => setTimeout(r, 5000)), new Promise((_, no) => signal?.addEventListener('abort', () => no(signal.reason), { once: true }))]);
    const d = f.contentDocument, root = d.scrollingElement ?? d.documentElement;
    // Some sites build their styles with scripts, and those get lost on the way. When most text
    // is still in the web engine's own font, a plain readable page beats a broken one.
    const family = e => d.defaultView.getComputedStyle(e).fontFamily, bare = d.createElement('iframe'); d.documentElement.append(bare); const usual = bare.contentWindow.getComputedStyle(bare.contentDocument.body).fontFamily; bare.remove();
    const said = [...d.querySelectorAll('p,li,h1,h2,h3,a,td')].filter(e => e.textContent.trim()).slice(0, 400); if (said.filter(e => family(e) === usual).length > said.length / 2) { const plain = d.createElement('style'); plain.textContent = PLAIN; d.head.append(plain); this.plain = true; }
    // A layout made for a wider screen: make room for it as long as text stays readable.
    if (root.scrollWidth > this.css * 1.1 && this.css < 600) { this.css = Math.min(600, root.scrollWidth); this.scale = WIDTH / this.css; f.style.width = `${this.css}px`; }
    this.height = Math.min(60000, Math.ceil(Math.max(root.scrollHeight, d.body?.scrollHeight ?? 0) * this.scale));
    f.style.height = `${Math.ceil(this.height / this.scale)}px`;
    this.#collect(d); return this;
  }
  close() { this.frame?.remove(); this.frame = null; this.strips.clear(); this.pictures.clear(); }
  #collect(d) {
    const view = d.defaultView, body = view.getComputedStyle(d.body), html = view.getComputedStyle(d.documentElement);
    const ground = [body, html].map(s => colour(s.backgroundColor)).find(c => c.a > 0.5); this.light = (ground?.l ?? 1) > 0.5;
    const level = c => this.light ? 1 - c.l : c.l, items = this.items = [], revealed = new Set(), walk = (e, under, clip, waiting) => {
      const s = view.getComputedStyle(e); if (s.display === 'none') return;
      // Invisible words that hold their place wait for a script to fade them in; there is none
      // here, so they are shown. Invisible things floating over the page are closed menus.
      // Closed menus also sit inside headers, so nothing is revealed there (waiting is null).
      if (/^(nav|header)$|-(\w+-)*(nav|header|menu|dropdown|dialog|modal|drawer)\b/.test(e.localName) || e.getAttribute('role') === 'navigation') waiting = null;
      if (+s.opacity < 0.1 && (waiting === null || !/^(static|relative)$/.test(s.position) || !e.textContent.trim())) return;
      // The same goes for a site's own elements, hidden until a script defines them.
      if (waiting !== null) waiting = /^(static|relative)$/.test(s.position) && (waiting || e.localName.includes('-')); if (waiting) revealed.add(e);
      const r = e.getBoundingClientRect(), shown = waiting || s.visibility !== 'hidden'; let area = clip;
      if (s.position === 'fixed' && r.height > 200) return; // cookie walls and pop-ups cover everything
      if (shown && r.width > 0 && r.height > 0) {
        const bg = colour(s.backgroundColor); if (bg.a > 0.3) { const on = under; under = level(bg); items.push({ type: 'box', r, clip }); if (Math.abs(under - on) > 0.25 && r.height < 90 && e.closest('a,button,[role=button]')) items.push({ type: 'border', r, line: [true, true, true, true], clip }); }
        const line = ['Top', 'Right', 'Bottom', 'Left'].map(k => parseFloat(s[`border${k}Width`]) > 0 && s[`border${k}Style`] !== 'none' && colour(s[`border${k}Color`]).a > 0.1); if (line.some(Boolean)) items.push({ type: 'border', r, line, clip });
        if (e.localName === 'img') { const at = this.original[+e.dataset.gm], src = at && (bestImage(at, this.page.base, r.width * this.scale) || (/^data:image/.test(at.getAttribute('src') ?? '') ? at.getAttribute('src') : null)); if (src && r.width > 8 && r.height > 8) items.push({ type: 'image', r, src, alt: e.alt, fit: s.objectFit, clip }); }
        else if (isField(e)) { const at = this.original[+e.dataset.gm]; items.push({ type: 'field', r, element: at, size: parseFloat(s.fontSize), clip }); }
      }
      if (/^(hidden|clip|auto|scroll)$/.test(s.overflowY) && e !== d.body && e !== d.documentElement && r.height > 0) area = clip ? { left: Math.max(clip.left, r.left), top: Math.max(clip.top, r.top), right: Math.min(clip.right, r.right), bottom: Math.min(clip.bottom, r.bottom) } : r;
      if (/^(svg|select|textarea|button|input|canvas|video)$/.test(e.localName) && isField(e)) return;
      if (e.localName === 'li' && s.listStyleType !== 'none' && shown) items.push({ type: 'dot', r, size: parseFloat(s.fontSize), clip });
      for (const c of e.childNodes) {
        if (c.nodeType === 1) walk(c, under, area, waiting);
        else if (c.nodeType === 3 && shown && c.data.trim()) items.push({ type: 'text', node: c, under, clip: area, font: `${s.fontStyle} ${s.fontWeight} ${s.fontSize} ${s.fontFamily}`, size: parseFloat(s.fontSize), level: level(colour(s.color)), upper: s.textTransform, underline: s.textDecorationLine.includes('underline') });
      }
    };
    walk(d.body, 0, null, false);
    this.doc = d; this.range = d.createRange();
    for (const t of items) if (t.type === 'text') { this.range.selectNodeContents(t.node); t.r = this.range.getBoundingClientRect(); }
    this.items = items.filter(t => t.r.width > 0 && t.r.height > 0 && t.r.right > 0 && t.r.left < this.css);
    this.targetList = [];
    for (const e of d.querySelectorAll('a[href],button,input,select,textarea,summary')) {
      const at = this.original[+e.dataset.gm], field = isField(at) , href = e.localName === 'a' && absolute(at.getAttribute('href'), this.page.base); if (!field && !href) continue;
      const s = view.getComputedStyle(e); if (s.visibility === 'hidden' && !revealed.has(e)) continue;
      const all = [...e.getClientRects()].filter(r => r.width > 3 && r.height > 3), r = all[0]; if (!r || r.right <= 0 || r.left >= this.css) continue;
      let box = r; const inner = e.querySelector('img'); if (inner && r.height < 8) box = inner.getBoundingClientRect();
      const y = Math.round(box.top * this.scale), x = Math.max(0, Math.round(box.left * this.scale));
      this.links.push(field ? { type: 'field', element: at } : { type: 'link', href });
      this.targetList.push({ link: this.links.length - 1, x, y: Math.max(0, y), w: Math.min(WIDTH - x, Math.round(box.width * this.scale)), h: Math.min(300, Math.round(box.height * this.scale)) });
    }
    this.targetList.sort((a, b) => Math.abs(a.y - b.y) > 12 ? a.y - b.y : a.x - b.x);
  }
  targets(from, to) { return this.targetList.filter(t => t.y + t.h > from && t.y < to).slice(0, 160); }
  search(text) { const q = text.toLowerCase(); return this.items.filter(t => t.type === 'text' && t.node.data.toLowerCase().includes(q)).map(t => Math.max(0, Math.round(t.r.top * this.scale) - 60)); }
  async strip(index) {
    const kept = this.strips.get(index); if (kept) return kept;
    const chunk = Math.floor(index / CHUNK); await (this.painting = (this.painting ?? Promise.resolve()).then(() => this.strips.has(index) || !this.frame ? null : this.#paint(chunk)));
    return this.strips.get(index) ?? null;
  }
  async #paint(chunk) {
    const rows = CHUNK * STRIP_ROWS, top = chunk * rows / this.scale, bottom = top + rows / this.scale, here = this.items.filter(t => t.r.bottom > top - 4 && t.r.top < bottom + 4);
    // Words go on last: a picture laid over them would make them unreadable.
    const last = t => t.type === 'text' || t.type === 'field'; here.sort((a, b) => last(a) - last(b));
    if (this.images) {
      const wait = here.filter(t => t.type === 'image' && !this.pictures.has(t.src));
      if (wait.length) {
        for (const t of wait) this.pictures.set(t.src, undefined);
        let late = false;
        const all = Promise.all(wait.map(async t => { let i = null; try { i = await loadImage(t.src, { resize: Math.ceil(t.r.width * this.scale), service: this.imageService }); if (this.calm && t.r.width * t.r.height * this.scale ** 2 > 9000) i = calmed(i, t.r.width * this.scale); } catch { /* its description stays */ } this.pictures.set(t.src, i); return i; }));
        // Words do not wait for slow pictures: those are painted once they arrive.
        await Promise.race([all, new Promise(r => setTimeout(() => { late = true; r(); }, 500))]);
        if (late) all.then(list => { if (!this.frame || !list.some(Boolean)) return; for (let i = 0; i < CHUNK; i++) this.strips.delete(chunk * CHUNK + i); this.onChange?.(chunk * CHUNK, CHUNK); });
      }
      if (!this.frame) return;
    }
    const c = this.canvas ??= Object.assign(document.createElement('canvas'), { width: WIDTH, height: rows }), x = c.getContext('2d', { willReadFrequently: true }), photo = new Uint8Array(WIDTH * rows);
    x.setTransform(1, 0, 0, 1, 0, 0); x.fillStyle = '#000'; x.fillRect(0, 0, WIDTH, rows); x.setTransform(this.scale, 0, 0, this.scale, 0, -top * this.scale); x.textBaseline = 'alphabetic';
    for (const t of here) {
      x.save(); if (t.clip) { x.beginPath(); x.rect(t.clip.left, t.clip.top, t.clip.right - t.clip.left, t.clip.bottom - t.clip.top); x.clip(); }
      const r = t.r;
      if (t.type === 'box') { x.fillStyle = '#000'; x.fillRect(r.left, r.top, r.width, r.height); this.#mark(photo, r, top, rows, 0, t.clip); }
      else if (t.type === 'border') { x.fillStyle = gray(0.33); const b = 1.4 / this.scale; if (t.line[0]) x.fillRect(r.left, r.top, r.width, b); if (t.line[2]) x.fillRect(r.left, r.bottom - b, r.width, b); if (t.line[3]) x.fillRect(r.left, r.top, b, r.height); if (t.line[1]) x.fillRect(r.right - b, r.top, b, r.height); }
      else if (t.type === 'dot') { x.fillStyle = gray(0.67); x.beginPath(); x.arc(r.left - t.size * 0.6, r.top + t.size * 0.75, t.size * 0.16, 0, 7); x.fill(); }
      else if (t.type === 'image') {
        const i = this.pictures.get(t.src);
        if (!i) { x.strokeStyle = gray(0.33); x.strokeRect(r.left + 1, r.top + 1, r.width - 2, r.height - 2); if (t.alt && r.height > 18) { x.fillStyle = gray(0.67); x.font = '13px sans-serif'; x.fillText(t.alt, r.left + 6, r.top + 16, r.width - 12); } }
        else {
          const k = t.fit === 'cover' ? Math.max(r.width / i.naturalWidth, r.height / i.naturalHeight) : t.fit === 'contain' ? Math.min(r.width / i.naturalWidth, r.height / i.naturalHeight) : 0, w = k ? i.naturalWidth * k : r.width, h = k ? i.naturalHeight * k : r.height;
          x.beginPath(); x.rect(r.left, r.top, r.width, r.height); x.clip();
          if (this.#dark(t.src, i)) x.filter = 'invert(1)'; x.drawImage(i, r.left + (r.width - w) / 2, r.top + (r.height - h) / 2, w, h); x.filter = 'none';
          if (r.width * this.scale > 40 && r.height * this.scale > 40) this.#mark(photo, r, top, rows, 1, t.clip);
        }
      } else if (t.type === 'field') {
        x.strokeStyle = gray(0.67); x.lineWidth = 1.4 / this.scale; x.strokeRect(r.left, r.top, r.width, r.height); x.fillStyle = '#fff'; x.font = `${t.size}px sans-serif`;
        const own = t.element, words = own ? (/^(submit|button|reset)$/.test(own.type) ? describe(own).replace(/^\[ | \]$/g, '') : /^(checkbox|radio)$/.test(own.type) ? (own.checked ? 'x' : '') : own.value ? describe(own).replace(/^[^:]*: /, '') : this.#labelled(r) ? '' : own.placeholder || '') : '';
        const sign = r.width < 64 && r.height < 64 && x.measureText(words).width > r.width - 8 && (/\b(menu|navigation|nav)\b/i.test(words) ? 'menu' : /\bsearch\b/i.test(words) ? 'search' : null);
        if (sign) { // small icon buttons lose their icon on the way: draw the two usual ones
          const u = Math.min(r.width, r.height) * 0.22, cx = r.left + r.width / 2, cy = r.top + r.height / 2; x.strokeStyle = '#fff'; x.lineWidth = 2 / this.scale; x.beginPath();
          if (sign === 'menu') for (const k of [-1, 0, 1]) { x.moveTo(cx - u, cy + k * u * 0.7); x.lineTo(cx + u, cy + k * u * 0.7); } else { x.arc(cx - u * 0.2, cy - u * 0.2, u * 0.75, 0, 7); x.moveTo(cx + u * 0.35, cy + u * 0.35); x.lineTo(cx + u, cy + u); }
          x.stroke();
        } else if (words) {
          // Labels wider than their box get a smaller size, not squeezed letters.
          const room = r.width - 8, size = Math.max(10, Math.min(t.size, t.size * room / x.measureText(words).width)); x.font = `${size}px sans-serif`;
          x.beginPath(); x.rect(r.left, r.top, r.width, r.height); x.clip(); x.fillText(words, r.left + 4, r.top + r.height / 2 + size * 0.35);
        }
      } else this.#text(x, t, top, bottom, (r, w) => {
        // On a photograph, words get a dark ground.
        if (r.bottom <= top || r.top >= bottom) return;
        const y = Math.max(0, Math.min(rows - 1, Math.round(((r.top + r.bottom) / 2 - top) * this.scale))), a = Math.max(0, Math.round(r.left * this.scale)), b = Math.min(WIDTH - 1, Math.round((r.left + w) * this.scale)); if (!(photo[y * WIDTH + a] || photo[y * WIDTH + b] || photo[y * WIDTH + ((a + b) >> 1)])) return;
        const box = { left: r.left - 3, right: r.left + w + 3, top: r.top, bottom: r.bottom }, ink = x.fillStyle; x.fillStyle = '#000'; x.fillRect(box.left, box.top, box.right - box.left, box.bottom - box.top); x.fillStyle = ink; this.#mark(photo, box, top, rows, 0, t.clip); return true;
      });
      x.restore();
    }
    const d = x.getImageData(0, 0, WIDTH, rows).data, q = new Uint8Array(WIDTH * rows);
    // Text needs few levels and stays crisp; photographs get a fixed fine pattern.
    for (let y = 0, i = 0; y < rows; y++) for (let k = 0; k < WIDTH; k++, i++) {
      const v = d[i * 4] / 255; q[i] = v < 0.06 ? 0 : photo[i] ? Math.max(0, Math.min(7, Math.round((d[i * 4] * 0.299 + d[i * 4 + 1] * 0.587 + d[i * 4 + 2] * 0.114) / 255 * 7 + BAYER[(y & 3) * 4 + (k & 3)] * 0.8))) * 15 / 7 + 0.5 | 0 : v < 0.12 ? 0 : v < 0.22 ? 1 : v < 0.42 ? 5 : v < 0.8 ? 10 : 15;
    }
    for (let i = 0; i < CHUNK; i++) this.strips.set(chunk * CHUNK + i, encodeStrip(q, WIDTH, STRIP_ROWS, i * STRIP_ROWS * WIDTH));
    await new Promise(r => setTimeout(r)); // let a new scroll position in
  }
  // Some forms lay their own label over the empty field, in place of its hint.
  #labelled(f) { return this.items.some(t => t.type === 'text' && t.r.left >= f.left - 2 && t.r.right <= f.right + 2 && t.r.top >= f.top - 2 && t.r.bottom <= f.bottom + 2); }
  #mark(photo, r, top, rows, value, clip) {
    const s = this.scale, x0 = Math.max(0, Math.round(Math.max(r.left, clip?.left ?? -1e9) * s)), x1 = Math.min(WIDTH, Math.round(Math.min(r.right, clip?.right ?? 1e9) * s)), y0 = Math.max(0, Math.round((Math.max(r.top, clip?.top ?? -1e9) - top) * s)), y1 = Math.min(rows, Math.round((Math.min(r.bottom, clip?.bottom ?? 1e9) - top) * s));
    for (let y = y0; y < y1; y++) if (x1 > x0) photo.fill(value, y * WIDTH + x0, y * WIDTH + x1);
  }
  #dark(src, i) {
    this.tone ??= new Map(); if (this.tone.has(src)) return this.tone.get(src);
    const c = document.createElement('canvas'); c.width = c.height = 24; const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(i, 0, 0, 24, 24); const d = x.getImageData(0, 0, 24, 24).data; let n = 0, sum = 0;
    for (let k = 0; k < d.length; k += 4) if (d[k + 3] > 128) { n++; sum += (d[k] * 0.299 + d[k + 1] * 0.587 + d[k + 2] * 0.114) / 255; }
    const dark = n > 0 && n < 576 * 0.85 && sum / n < 0.4; this.tone.set(src, dark); return dark;
  }
  // Draws words where the web engine placed them, so line breaks stay exactly as laid out.
  #text(x, t, top, bottom, ground) {
    const data = t.node.data, range = this.range, contrast = Math.abs(t.level - t.under); x.font = t.font;
    x.fillStyle = gray(contrast > 0.45 ? 1 : contrast > 0.2 ? 0.78 : 0.6);
    let run = '', left = 0, line = null; const flush = () => { if (run.trim() && line && line.bottom > top - 4 && line.top < bottom + 4) { const w = Math.max(1, line.right - left), base = line.top + (line.bottom - line.top) / 2 + t.size * 0.35; if (ground({ left, top: Math.max(line.top, base - t.size * 0.8), bottom: Math.min(line.bottom, base + t.size * 0.25) }, w)) x.fillStyle = '#fff'; x.fillText(run, left, base, w * 1.03 + 1); if (t.underline) x.fillRect(left, base + 2, w, 1 / this.scale); } run = ''; line = null; };
    const shape = s => t.upper === 'uppercase' ? s.toUpperCase() : t.upper === 'capitalize' ? s.replace(/(^|\s)\S/g, m => m.toUpperCase()) : s;
    for (const m of data.matchAll(/\S+/g)) {
      range.setStart(t.node, m.index); range.setEnd(t.node, m.index + m[0].length); const all = range.getClientRects(); if (!all.length) continue;
      if (all.length > 1) { flush(); for (let i = 0, from = 0; i < m[0].length; i++) { range.setStart(t.node, m.index + i); range.setEnd(t.node, m.index + i + 1); const r = range.getClientRects()[0]; if (!r) continue; if (line && Math.abs(r.top - line.top) > 3) { flush(); from = i; } if (!line) { left = r.left; line = { top: r.top, bottom: r.bottom, right: r.right }; } line.right = r.right; run = shape(m[0].slice(from, i + 1)); } flush(); continue; }
      const r = all[0]; if (line && (Math.abs(r.top - line.top) > 3 || r.left < line.right - 2)) flush();
      if (!line) { left = r.left; line = { top: r.top, bottom: r.bottom, right: r.right }; run = shape(m[0]); } else { run += ` ${shape(m[0])}`; line.right = r.right; }
    }
    flush();
  }
}
