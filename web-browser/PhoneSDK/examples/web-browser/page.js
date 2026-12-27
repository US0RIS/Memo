// Turns HTML into something the glasses can show as text: an article (Reader) or a list
// of everything that can be used (Interactive). Works on an inert document: no script runs.
import { KIND, SPANS } from './protocol.js';
import { hostOf } from './net.js';
const SPLIT = 420, SKIP = 'script,style,noscript,template,iframe,object,embed,svg,canvas,video,audio,[hidden],[aria-hidden="true"]';
const CLUTTER = /(^|[\s_-])(nav|navbar|menu|footer|sidebar|breadcrumbs?|share|social|promo|advert\w*|ads?|sponsor\w*|cookie\w*|consent|banner|newsletter|related|recommend\w*|comments?|popup|modal|toolbar|navbox|mw-editsection|reflist|references|toc|infobox|hatnote|noprint|metadata)([\s_-]|$)/i;
const BLOCKS = new Set('address article aside blockquote body center dd details dialog div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hr li main nav ol p pre section summary table tbody td tfoot th thead tr ul'.split(' '));

// The same address with or without www, for the common case of a site that moves you there.
export function otherName(url) { try { const u = new URL(url); if (!/^https?:$/.test(u.protocol) || /^[\d.]+$|^\[/.test(u.hostname) || !u.hostname.includes('.')) return null; u.hostname = u.hostname.startsWith('www.') ? u.hostname.slice(4) : `www.${u.hostname}`; return u.href; } catch { return null; } }
// The reader service does not say where a short address led. The page itself often does.
export function settledBase(url, stated) { const other = otherName(url); try { return other && stated && new URL(stated).host === new URL(other).host ? other : url; } catch { return url; } }
export function parsePage(html, url) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  let base = settledBase(url, doc.querySelector('link[rel="canonical"]')?.getAttribute('href') || doc.querySelector('meta[property="og:url"]')?.getAttribute('content')); const declared = doc.querySelector('base[href]')?.getAttribute('href'); if (declared) try { base = new URL(declared, url).href; } catch { /* keep */ }
  for (const e of doc.querySelectorAll('script,noscript,template,iframe,object,embed,base,meta[http-equiv]')) e.remove();
  for (const e of doc.querySelectorAll('*')) for (const a of [...e.attributes]) if (/^on|^srcdoc$|^ping$/i.test(a.name)) e.removeAttribute(a.name);
  const title = clean(doc.body?.dataset?.title || doc.querySelector('meta[property="og:title"]')?.content || doc.title) || hostOf(url);
  return { url, base, doc, title, lang: doc.documentElement.lang || '' };
}
// The glasses font has no phonetic letters and would leave gaps: use the nearest
// ordinary ones. Every replacement is one character, or none for accents.
const SOUNDS = { 'ː': ':', 'ˑ': ':', 'ˈ': "'", 'ˌ': ',', 'ɐ': 'a', 'ɑ': 'a', 'ɒ': 'o', 'ɓ': 'b', 'ɔ': 'o', 'ɕ': 's', 'ɖ': 'd', 'ɗ': 'd', 'ɘ': 'e', 'ə': 'e', 'ɚ': 'e', 'ɛ': 'e', 'ɜ': 'e', 'ɝ': 'e', 'ɟ': 'j', 'ɠ': 'g', 'ɡ': 'g', 'ɢ': 'g', 'ɣ': 'g', 'ɤ': 'o', 'ɥ': 'y', 'ɦ': 'h', 'ɨ': 'i', 'ɪ': 'i', 'ɫ': 'l', 'ɬ': 'l', 'ɭ': 'l', 'ɯ': 'u', 'ɰ': 'w', 'ɱ': 'm', 'ɲ': 'n', 'ɳ': 'n', 'ɴ': 'n', 'ɵ': 'o', 'ɸ': 'f', 'ɹ': 'r', 'ɻ': 'r', 'ɽ': 'r', 'ɾ': 'r', 'ʀ': 'r', 'ʁ': 'r', 'ʂ': 's', 'ʃ': 's', 'ʈ': 't', 'ʉ': 'u', 'ʊ': 'u', 'ʋ': 'v', 'ʌ': 'u', 'ʍ': 'w', 'ʎ': 'l', 'ʏ': 'y', 'ʐ': 'z', 'ʑ': 'z', 'ʒ': 'z', 'ʔ': "'", 'ʕ': "'", 'ʲ': 'j', 'ʰ': 'h', 'ʷ': 'w', 'ŋ': 'n' };
const EMOJI = /[\p{Emoji_Presentation}\p{Emoji_Modifier}\u200d\ufe0f\u20e3]/gu; // not in the font either
export const drawable = t => t.replace(EMOJI, '').replace(/[\u0250-\u02ff\u014b\u0361\u035c\u0329\u032f\u0325\u1d00-\u1dbf]/g, c => SOUNDS[c] ?? '');
export const clean = t => drawable(String(t ?? '')).replace(/[\u0000-\u001f\u007f\u00ad\u200b-\u200f\u2028\u2029\ufeff]+/g, ' ').replace(/\s+/g, ' ').trim();
export function absolute(href, base) { try { const u = new URL(href, base); return /^https?:$/.test(u.protocol) ? u.href : null; } catch { return null; } }
const hiddenBy = e => /display\s*:\s*none|visibility\s*:\s*hidden/i.test(e.getAttribute('style') ?? '');
const named = e => `${e.id ?? ''} ${typeof e.className === 'string' ? e.className : ''} ${e.getAttribute('role') ?? ''}`;
// Text of an element. Parts that a page sets apart by layout alone get a space between them.
export function spaced(e) { let out = ''; const w = e.ownerDocument.createTreeWalker(e, 4); for (let n = w.nextNode(); n; n = w.nextNode()) { if (n.parentElement.closest('style,script,svg,[hidden]')) continue; const t = n.data; if (out && /[\p{L}\p{N}.!?:)\]]$/u.test(out) && /^[\p{Lu}\p{N}(\[]/u.test(t)) out += ' '; out += t; } return clean(out); }
const label = e => clean(e.getAttribute('aria-label') || spaced(e) || e.getAttribute('title') || e.querySelector('img[alt]')?.alt || e.value);

export function bestImage(e, base, width = 400) {
  const from = e.getAttribute('srcset') || e.getAttribute('data-srcset') || e.parentElement?.querySelector?.('source[srcset]')?.getAttribute('srcset') || '';
  const list = from.split(/,\s+/).map(x => x.trim().split(/\s+/)).filter(x => x[0]).map(([src, d]) => ({ src, w: d?.endsWith('w') ? parseInt(d) : (parseFloat(d) || 1) * 300 })).sort((a, b) => a.w - b.w);
  const src = (list.find(x => x.w >= width) ?? list.at(-1))?.src || e.getAttribute('data-src') || e.getAttribute('src');
  return src && !/^data:/.test(src) ? absolute(src, base) : null;
}

// The element that holds the article: the one whose paragraphs contain most of the text.
export function findArticle(doc) {
  if (doc.body?.hasAttribute('data-article') || doc.querySelector('[data-list]')) return doc.body;
  const score = new Map(), add = (e, n) => { if (e && e !== doc.documentElement) score.set(e, (score.get(e) ?? 0) + n); };
  for (const p of doc.querySelectorAll('p,pre,blockquote,li')) {
    if (p.closest('nav,footer,aside,header')) continue;
    const text = clean(p.textContent), linked = [...p.querySelectorAll('a')].reduce((n, a) => n + a.textContent.length, 0);
    if (text.length < 40 || linked > text.length * 0.6) continue;
    const n = Math.min(3, text.length / 120) + (text.match(/[,.;。，]/g)?.length ?? 0) * 0.3;
    let e = p.parentElement; for (let share = 1; e && share > 0.2; e = e.parentElement, share *= 0.6) add(e, n * share * (CLUTTER.test(named(e)) ? 0.2 : 1));
  }
  const said = doc.querySelector('article') && doc.querySelectorAll('article').length === 1 ? doc.querySelector('article') : doc.querySelector('main,[role=main]');
  if (said) add(said, 4);
  let best = null, top = 0; for (const [e, n] of score) if (n > top) { best = e; top = n; }
  return best;
}

// Collects text with its links into blocks. Offsets count characters as the glasses do.
class Writer {
  constructor(page) { this.page = page; this.blocks = []; this.links = []; this.text = ''; this.length = 0; this.spans = []; this.kind = KIND.text; this.prefix = ''; }
  add(t) {
    let s = drawable(t).replace(/[\u0000-\u0009\u000b-\u001f\u007f\u00ad\u200b-\u200f\u2028\u2029\ufeff]/g, this.pre ? '' : ' ');
    if (!this.pre) { s = s.replace(/\s+/g, ' '); if (!this.text || this.text.endsWith(' ')) s = s.replace(/^ /, ''); }
    this.text += s; this.length += [...s].length;
  }
  link(target, from) { if (this.length > from) { this.links.push(target); this.spans.push([from, this.length, this.links.length - 1]); } }
  push(block) { this.blocks.push(block); }
  flush() {
    const text = this.text.trimEnd(), kind = this.kind, spans = this.spans; this.text = ''; this.length = 0; this.spans = [];
    if (!text) return;
    const chars = [...text]; let at = 0;
    while (at < chars.length) {
      // Long paragraphs are cut at a sentence or a space, never inside a link.
      let end = Math.min(chars.length, at + SPLIT);
      if (end < chars.length) {
        const from = at + SPLIT / 2; let cut = 0;
        for (let i = end; i > from && !cut; i--) if (chars[i - 1] === ' ' && /[.!?;]/.test(chars[i - 2])) cut = i;
        for (let i = end; i > from && !cut; i--) if (chars[i - 1] === ' ') cut = i;
        end = cut || end; const inside = spans.find(([a, b]) => a < end && b > end && a > at && b - a < SPLIT); if (inside) end = inside[0];
      }
      const over = spans.filter(([a]) => a >= at && a < end)[SPANS]; if (over && over[0] > at) end = over[0];
      const part = spans.filter(([a, b]) => b > at && a < end).map(([a, b, l]) => [Math.max(a, at) - at, Math.min(b, end) - at, l]).slice(0, SPANS);
      const t = chars.slice(at, end).join('').replace(/\s+$/, ''); if (t.trim() && (this.pre || !/^\s*[,.;:|·•\/-]\s*$/.test(t))) // not a separator left alone between two boxes
        this.push({ kind, text: t, spans: part.filter(([a, b]) => b > a) });
      at = end;
    }
  }
}

export function readerView(page, { root = findArticle(page.doc), images = true } = {}) {
  const w = new Writer(page), whole = root === page.doc.body, seen = new Set();
  const heading = page.doc.querySelector('h1'); w.kind = KIND.title; w.add(page.title); w.flush();
  w.push({ kind: KIND.note, text: hostOf(page.url), spans: [] });
  const walk = (node, kind, depth) => {
    if (node.nodeType === 3) { if (w.kind !== kind && !w.text) w.kind = kind; w.add(node.data); return; }
    if (node.nodeType !== 1 || node.matches(SKIP) || hiddenBy(node)) return;
    const tag = node.localName;
    if (node === heading && clean(node.textContent) && page.title.includes(clean(node.textContent))) return;
    if (/^(nav|footer|button|select|textarea|input|dialog)$/.test(tag) || (tag === 'form' && !node.querySelector('p'))) return;
    if (node !== root && CLUTTER.test(named(node)) && clean(node.textContent).length < 1500 + (whole ? 1e9 : 0) && !node.querySelector('h1')) return;
    if (tag === 'br') { if (w.pre) w.add('\n'); else if (w.text) { w.flush(); w.kind = kind; } return; }
    if (tag === 'hr') { w.flush(); w.push({ kind: KIND.rule, text: '-', spans: [] }); return; }
    if (tag === 'img') {
      const src = images && bestImage(node, page.base), width = +node.getAttribute('width') || 0, height = +node.getAttribute('height') || 0;
      if (!src || seen.has(src) || (width && width < 100) || (height && height < 60) || /sprite|icon|logo|avatar|pixel|\.svg(\?|$)/i.test(src)) return;
      seen.add(src); const back = w.kind; w.flush(); w.links.push({ type: 'image', src, alt: clean(node.alt) });
      const alt = `Image: ${clean(node.alt).slice(0, 140) || 'no description'}`; w.push({ kind: KIND.picture, text: alt, spans: [[0, [...alt].length, w.links.length - 1]], image: src }); w.kind = back; return;
    }
    if (tag === 'a') {
      const href = absolute(node.getAttribute('href') ?? '', page.base), from = w.length;
      if (w.kind !== kind && !w.text) w.kind = kind;
      for (const c of node.childNodes) walk(c, kind, depth);
      if (href && w.length > from) { let a = Math.min(from, w.length); const chars = [...w.text]; while (chars[a] === ' ') a++; w.link({ type: 'link', href }, a); }
      return;
    }
    const block = BLOCKS.has(tag); let k = kind;
    if (/^h[1-6]$/.test(tag)) k = KIND.heading; else if (tag === 'li' || tag === 'dd') k = KIND.item; else if (tag === 'blockquote') k = KIND.quote; else if (tag === 'pre') k = KIND.code; else if (tag === 'figcaption' || tag === 'caption') k = KIND.note;
    if (block) { w.flush(); w.kind = k; }
    if (tag === 'li') w.add(node.parentElement?.localName === 'ol' ? `${[...node.parentElement.children].filter(x => x.localName === 'li').indexOf(node) + 1}. ` : '- ');
    const before = w.pre; if (tag === 'pre') w.pre = true;
    if (tag === 'tr') { [...node.children].forEach((c, i) => { if (i) w.add(' | '); for (const x of c.childNodes) walk(x, k, depth + 1); }); }
    else if (depth < 200) for (const c of node.childNodes) walk(c, k, depth + 1);
    if (block) { w.flush(); w.kind = kind; }
    w.pre = before;
  };
  if (root) walk(root, KIND.text, 0);
  w.flush();
  return { blocks: w.blocks, links: w.links, characters: w.blocks.reduce((n, b) => n + (b.kind === KIND.text || b.kind === KIND.item || b.kind === KIND.quote ? b.text.length : 0), 0) };
}

// ---- forms ----------------------------------------------------------------
const FIELD = 'input,select,textarea,button';
export function fieldLabel(e) {
  const own = e.id && e.ownerDocument.querySelector(`label[for="${CSS.escape(e.id)}"]`), around = e.closest('label');
  const from = own || around; let t = from ? clean([...from.childNodes].filter(n => n !== e && !(n.contains?.(e) && n.matches?.(FIELD))).map(n => n.textContent).join(' ')) : '';
  const plain = /^(q|query|search|s)$/i.test(e.name) ? 'Search' : e.name; return (t || clean(e.getAttribute('aria-label') || e.placeholder || e.title || plain || e.type)).slice(0, 80);
}
export const isField = e => e.matches(FIELD) && !(e.localName === 'input' && /^(hidden)$/.test(e.type)) && !e.disabled;
export function describe(e) {
  const name = fieldLabel(e), type = e.localName === 'input' ? e.type : e.localName;
  if (type === 'checkbox') return `${e.checked ? '[x]' : '[  ]'} ${name}`;
  if (type === 'radio') return `${e.checked ? '(o)' : '(  )'} ${name}`;
  if (type === 'select') return `${name}: ${clean([...e.selectedOptions].map(o => o.textContent).join(', ')) || 'choose'}`;
  if (/^(submit|button|reset|image)$/.test(type)) return `[ ${label(e) || clean(e.alt) || (type === 'reset' ? 'Reset' : 'Submit')} ]`;
  return `${name}: ${type === 'password' ? '*'.repeat(e.value.length) : clean(e.value)}${e.value ? '' : '____'}`;
}
// What sending a form means. Only GET forms can be sent without a real browser.
export function submission(form, button, base) {
  const action = absolute(button?.getAttribute('formaction') || form.getAttribute('action') || base, base), method = (button?.getAttribute('formmethod') || form.getAttribute('method') || 'get').toLowerCase();
  const data = [];
  for (const e of form.elements) {
    if (!e.name || e.disabled || (/^(checkbox|radio)$/.test(e.type) && !e.checked) || (/^(submit|button|reset|image)$/.test(e.type) && e !== button) || e.type === 'file') continue;
    if (e.localName === 'select') for (const o of e.selectedOptions) data.push([e.name, o.value]); else data.push([e.name, e.value]);
  }
  const secret = !!form.querySelector('input[type=password]');
  if (!action) return null;
  const u = new URL(action); if (method === 'get') u.search = new URLSearchParams(data).toString();
  return { method, url: u.href, data, secret, invalid: [...form.elements].find(e => e.required && !e.disabled && (e.type === 'checkbox' ? !e.checked : !e.value)) ?? null };
}

// ---- everything that can be used, in a plain list --------------------------
export function interactiveView(page) {
  const blocks = [], links = [], seen = new Set(), doc = page.doc;
  const row = (text, target) => { const t = [...clean(text)].slice(0, 150).join(''); if (!t) return; links.push(target); blocks.push({ kind: KIND.row, text: t, spans: [[0, [...t].length, links.length - 1]] }); };
  const head = text => { if (blocks.at(-1)?.kind === KIND.heading) blocks.pop(); blocks.push({ kind: KIND.heading, text: [...clean(text)].slice(0, 120).join(''), spans: [] }); };
  blocks.push({ kind: KIND.title, text: page.title, spans: [] }, { kind: KIND.note, text: hostOf(page.url), spans: [] });
  const visible = e => !e.closest(SKIP) && !hiddenBy(e), zone = e => e.closest('footer,[role=contentinfo]') ? 2 : e.closest('nav,header,aside,[role=navigation],[role=banner]') || (e.parentElement?.closest('[class],[id]') && CLUTTER.test(named(e.parentElement.closest('[class],[id]')))) ? 1 : 0;
  const showForm = form => {
    const fields = [...form.elements].filter(e => isField(e) && visible(e) && !/^ak_|honeypot/i.test(e.name)); // traps for spam programs are not for people
    if (!fields.some(e => !/^(submit|button|reset|image)$/.test(e.type))) return;
    head(form.getAttribute('aria-label') || form.querySelector('legend,h1,h2,h3')?.textContent || (form.querySelector('[type=search],[name=q],[name=search],[name=query]') ? 'Search this site' : 'Form'));
    for (const e of fields) { seen.add(e); row(describe(e), { type: 'field', element: e }); }
    if (!fields.some(e => /^(submit|image)$/.test(e.type))) row('[ Submit ]', { type: 'submit', form });
  };
  const forms = [...doc.querySelectorAll('form')], small = f => [...f.elements].filter(e => isField(e) && !/^(submit|button|reset|image)$/.test(e.type)).length < 2;
  const parts = [[], [], []];
  for (const e of (doc.body ?? doc).querySelectorAll('h1,h2,h3,a[href],summary')) if (visible(e)) parts[zone(e)].push(e);
  const list = (items, name) => {
    let first = true;
    for (const e of items) {
      const inside = e.localName !== 'a' ? e.querySelector?.('a[href]') || e.closest('a[href]') : null;
      if (/^h[1-3]$/.test(e.localName) && !inside) { if (spaced(e)) { head(spaced(e)); first = false; } continue; }
      const a = inside || e, text = label(a), href = a.localName === 'a' && absolute(a.getAttribute('href'), page.base);
      if (!href || text.length < 2 || seen.has(href) || href.split('#')[0] === page.url.split('#')[0]) continue;
      if (first && name) head(name); first = false; seen.add(href);
      row(hostOf(href) !== hostOf(page.url) && blocks.length < 400 ? `${text} (${hostOf(href)})` : text, { type: 'link', href });
    }
  };
  // A search box alone comes after the content, unless there is little of it.
  // Larger forms keep their place: before the content only when most of it comes after them.
  const few = parts[0].length < 15, middle = parts[0][parts[0].length >> 1], early = f => few || (!small(f) && !!(f.compareDocumentPosition(middle) & 4));
  for (const f of forms) if (early(f)) showForm(f);
  list(parts[0], ''); for (const f of forms) if (!early(f)) showForm(f);
  if (page.live) for (const e of doc.querySelectorAll('button[data-h],[role=button][data-h],[role=tab][data-h],[role=menuitem][data-h]')) if (visible(e) && !e.closest('form') && label(e)) { if (!seen.has('buttons')) { seen.add('buttons'); head('Buttons'); } row(`[ ${label(e)} ]`, { type: 'press', element: e }); }
  list(parts[1], 'Site menu'); list(parts[2], 'Page footer');
  if (blocks.at(-1)?.kind === KIND.heading) blocks.pop();
  if (links.length === 0) blocks.push({ kind: KIND.text, text: 'Nothing on this page can be selected.', spans: [] });
  return { blocks, links };
}

// Search results as a short list with their descriptions.
export function searchView(page) {
  const u = new URL(page.url); if (!/(^|\.)bing\.com$/.test(u.hostname) || u.pathname !== '/search') return null;
  const blocks = [{ kind: KIND.title, text: u.searchParams.get('q') ?? 'Search', spans: [] }], links = [];
  for (const r of page.doc.querySelectorAll('li.b_algo')) {
    const a = r.querySelector('h2 a[href]'); let href = a && absolute(a.getAttribute('href'), page.base); if (!href) continue;
    // Bing wraps results in a counting address that carries the real one.
    const wrapped = new URL(href).searchParams.get('u'); if (/\/ck\/a/.test(href) && wrapped?.startsWith('a1')) try { href = absolute(atob(wrapped.slice(2).replace(/-/g, '+').replace(/_/g, '/')), page.base) || href; } catch { /* keep */ }
    const text = [...spaced(a)].slice(0, 140).join(''); links.push({ type: 'link', href }); blocks.push({ kind: KIND.row, text, spans: [[0, [...text].length, links.length - 1]] });
    const about = clean(r.querySelector('.b_caption p, p')?.textContent); blocks.push({ kind: KIND.note, text: [...`${hostOf(href)}  ${about}`].slice(0, 190).join(''), spans: [] });
  }
  return links.length ? { blocks, links } : null;
}

// Which mode suits a page: an article to read, or a page to choose from.
export function suggestMode(page) {
  if (searchView(page)) return 'interactive';
  if (page.doc.querySelector('[data-list]')) return 'reader';
  if (page.doc.body?.hasAttribute('data-article')) return 'reader';
  // A front page: many headlines that are links.
  const headlines = [...page.doc.querySelectorAll('h1,h2,h3,h4')].filter(h => (h.querySelector('a[href]') || h.closest('a[href]')) && clean(h.textContent).length > 20).length; if (headlines >= 8 && new URL(page.url).pathname.split('/').filter(Boolean).length < 3) return 'interactive';
  const { characters, blocks } = readerView(page, { images: false }), linked = blocks.reduce((n, b) => n + (b.spans ?? []).reduce((m, [a, z]) => m + z - a, 0), 0);
  const most = Math.max(0, ...[...page.doc.querySelectorAll('form')].map(f => [...f.elements].filter(e => isField(e) && !/^(submit|button|hidden)$/.test(e.type)).length)), signIn = !!page.doc.querySelector('form input[type=password]');
  if ((most > 2 && characters < 3000) || ((most > 0 || signIn) && characters < 600)) return 'interactive';
  if (characters > 900 && linked < characters * 0.5) return 'reader';
  return page.doc.querySelectorAll('a[href]').length > 4 ? 'interactive' : characters > 0 ? 'reader' : 'visual';
}
export function find(blocks, text) {
  const q = clean(text).toLowerCase(), hits = []; if (!q) return hits;
  blocks.forEach((b, i) => { if (b.kind !== KIND.rule && b.text.toLowerCase().includes(q)) hits.push(i); });
  return hits;
}
