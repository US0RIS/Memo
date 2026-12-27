// Turns a view of a widget and its data into a tree of the few node kinds that the glasses
// draw. Everything with an expression in it is evaluated here, on the phone.
import { ExprError, evaluate, template, text } from './expr.js';
import { ICON_NAMES } from './icon-names.js';
export const KIND = Object.freeze({ BOX: 1, TEXT: 2, BIG: 3, ICON: 4, BAR: 5, GAUGE: 6, CHART: 7, RULE: 8, SPACE: 9, IMAGE: 10, TOGGLE: 11 });
export const LEVEL = { primary: 15, secondary: 10, faint: 4 }, DIR = { column: 0, row: 1, overlay: 2 }, ALIGN = { start: 0, center: 1, end: 2, stretch: 3 }, JUSTIFY = { start: 0, center: 1, end: 2, between: 3 };
export const MAX = { nodes: 96, text: 400, points: 96, bars: 32, actions: 40, depth: 11 };
const STATES = { ok: ['check', 15], success: ['check', 15], good: ['check', 15], online: ['check', 15], running: ['refresh', 15], active: ['refresh', 15], pending: ['clock', 10], queued: ['clock', 10], waiting: ['clock', 10], warning: ['alert', 15], failed: ['close', 15], failure: ['close', 15], error: ['close', 15], offline: ['offline', 10], cancelled: ['close', 10], unknown: ['dot', 4] };
export const BIG_CHARS = /^[0-9.,:\-+/%° ]{1,9}$/;

const n = v => { const x = typeof v === 'string' && v.trim() !== '' ? Number(v) : v; return typeof x === 'number' && Number.isFinite(x) ? x : null; };
const size = v => typeof v === 'string' ? -parseInt(v, 10) : v === undefined ? 0 : Math.round(v); // px > 0, share < 0, automatic 0
const clean = s => text(s).replace(/\r/g, '').replace(/[\u0000-\u0009\u000b-\u001f]/g, ' ').replace(/[\p{Extended_Pictographic}\u200d\ufe0f]/gu, '').slice(0, MAX.text);

export function resolveView(def, view, scope, options = {}) {
  const actions = [], images = [], problems = [], budget = { steps: 200000 }, opt = { ...options, budget }; let count = 0;
  const problem = (path, message) => { if (problems.length < 60 && !problems.some(p => p.path === path && p.message === message)) problems.push({ path, message }); };
  const tryIt = (path, run, fallback) => { try { return run(); } catch (e) { if (!(e instanceof ExprError)) throw e; if (budget.steps < 0) throw e; problem(path, e.message); return fallback; } };
  const ex = (v, sc, path) => { if (typeof v !== 'string') return v; const r = tryIt(path, () => v.includes('{{') ? template(v, sc, opt) : evaluate(v, sc, opt), null); if (r == null) problem(path, `"${v.slice(0, 100)}" has no value in this data`); return r; };
  const tx = (v, sc, path) => { const r = tryIt(path, () => template(v, sc, opt), ''), s = clean(r); if (typeof v === 'string' && v.includes('{{')) { if (!s.trim()) problem(path, `"${v.slice(0, 100)}" is empty in this data`); else if (r !== null && typeof r === 'object') problem(path, `"${v.slice(0, 100)}" gives a whole object or list instead of a text`); else if (/\b(NaN|undefined|\[object)\b/.test(s)) problem(path, `"${v.slice(0, 100)}" gives "${s.slice(0, 40)}"`); } return s; };
  const act = (a, sc) => { if (a === undefined || actions.length >= MAX.actions) return 0; actions.push({ action: typeof a === 'string' ? def.actions[a] : a, item: 'item' in sc ? sc.item : undefined, index: 'index' in sc ? sc.index : undefined }); return actions.length; };
  const mk = (kind, props = {}, kids = []) => { count++; return { kind, grow: 0, w: 0, h: 0, action: 0, ...props, kids: kids.filter(Boolean) }; };
  const box = (dir, props, kids) => mk(KIND.BOX, { dir: DIR[dir], gap: 0, padx: 0, pady: 0, align: dir === 'row' ? ALIGN.center : ALIGN.stretch, justify: 0, border: 0, ...props }, kids);
  const label = (s, props = {}) => mk(KIND.TEXT, { text: s, large: false, level: 15, align: 0, lines: 1, ...props });
  const visible = (o, sc, path) => o.when === undefined || (typeof o.when === 'boolean' ? o.when : !!tryIt(path, () => { const v = evaluate(o.when, sc, opt); return Array.isArray(v) ? v.length : v; }, false));
  const chart = (o, sc, p, style) => {
    let v = ex(o.values, sc, `${p}.values`); v = Array.isArray(v) ? v.map(n) : []; if (!v.some(x => x !== null)) { problem(`${p}.values`, 'There are no numbers to draw'); return label('No data', { level: 10, align: 1 }); }
    const most = style === 1 ? MAX.bars : MAX.points; if (v.length > most) { const step = v.length / most, all = v; v = Array.from({ length: most }, (_, i) => { const part = all.slice(Math.floor(i * step), Math.max(Math.floor(i * step) + 1, Math.floor((i + 1) * step))).filter(x => x !== null); return part.length ? part.reduce((a, b) => a + b, 0) / part.length : null; }); }
    const real = v.filter(x => x !== null); let low = o.min === undefined ? Math.min(...real) : n(ex(o.min, sc, `${p}.min`)) ?? Math.min(...real), high = o.max === undefined ? Math.max(...real) : n(ex(o.max, sc, `${p}.max`)) ?? Math.max(...real); if (style === 1 && o.min === undefined) low = Math.min(0, low); if (high <= low) high = low + 1;
    const points = v.map(x => x === null ? 255 : Math.round(Math.min(1, Math.max(0, (x - low) / (high - low))) * 250)), marker = o.marker === undefined ? 255 : Math.min(254, Math.max(0, n(ex(o.marker, sc, `${p}.marker`)) ?? 255)), c = mk(KIND.CHART, { style, points, marker, h: size(o.height) || (style === 2 ? 40 : 110) });
    if (style === 2) return { ...c, grow: o.grow ?? 0, w: size(o.width) };
    const unit = o.unit === undefined ? '' : tx(o.unit, sc, `${p}.unit`), range = Math.abs(high - low), places = range >= 10 ? 0 : range >= 1 ? 1 : range > 0 ? Math.min(4, Math.ceil(-Math.log10(range)) + 1) : 2, fmt = x => `${+x.toFixed(places)}${unit}`, names = o.labels === undefined ? [] : ex(o.labels, sc, `${p}.labels`), l = Array.isArray(names) ? names.map(clean) : [], pick = l.length > 4 ? [l[0], l[Math.floor((l.length - 1) / 2)], l.at(-1)] : l;
    const side = box('column', { justify: JUSTIFY.between, align: ALIGN.end, h: c.h }, [label(fmt(high), { level: 10 }), label(fmt(low), { level: 10 })]);
    return box('column', { gap: 2, grow: o.grow ?? 0, w: size(o.width) }, [box('row', { gap: 10 }, [{ ...c, grow: 1 }, side]), pick.length ? box('row', { justify: JUSTIFY.between }, pick.map(s => label(s, { level: 10 }))) : null]);
  };
  const node = (o, sc, p, depth) => {
    if (count > MAX.nodes || depth > MAX.depth || !visible(o, sc, `${p}.when`)) return null; const level = LEVEL[o.level ?? 'primary'], base = { grow: o.grow ?? 0, w: size(o.width), h: size(o.height) }, d = depth + 1;
    const kids = () => o.children.map((c, i) => node(c, sc, `${p}.children[${i}]`, d));
    switch (o.type) {
      case 'column': case 'row': case 'overlay': case 'card': {
        const card = o.type === 'card', dir = card ? o.direction ?? 'column' : o.type, action = act(o.onPress, sc);
        return box(dir, { ...base, gap: o.gap ?? (card ? 4 : 10), padx: o.pad ?? (card ? 20 : action ? 10 : 0), pady: o.pad ?? (card ? 10 : action ? 6 : 0), ...(o.align ? { align: ALIGN[o.align] } : {}), justify: JUSTIFY[o.justify ?? 'start'], border: card || action ? 4 : 0, action }, kids());
      }
      case 'text': return label(tx(o.text, sc, `${p}.text`), { ...base, large: o.size === 'large', level, align: ALIGN[o.align ?? 'start'], lines: Math.min(12, Math.max(1, o.lines ?? 3)) });
      case 'heading': return label(tx(o.text, sc, `${p}.text`), { ...base, large: true, level, align: ALIGN[o.align ?? 'start'] });
      case 'value': {
        const raw = ex(o.value, sc, `${p}.value`), s = raw == null ? '–' : clean(typeof raw === 'number' ? text(Math.round(raw * 100) / 100) : raw), unit = o.unit === undefined ? '' : tx(o.unit, sc, `${p}.unit`), al = ALIGN[o.align ?? 'start'], big = o.size === 'huge' && BIG_CHARS.test(s);
        if (o.size === 'huge' && !big && raw != null) problem(`${p}.value`, `"${s.slice(0, 20)}" cannot be drawn huge: only digits and . , : - + / % ° fit, up to 9 characters. Put units into "unit"`);
        const main = big ? mk(KIND.BIG, { text: s, level, h: 84 }) : label(s, { large: o.size !== 'normal', level }), line = unit ? box('row', { gap: big ? 8 : 6, align: big ? ALIGN.start : ALIGN.end, justify: al }, [main, label(unit, { large: big, level: 10 })]) : main;
        return box('column', { ...base, gap: big ? 8 : 0, align: al }, [line, o.label === undefined ? null : label(tx(o.label, sc, `${p}.label`), { level: 10, align: al, lines: 2 })]);
      }
      case 'icon': { const name = tx(o.name, sc, `${p}.name`); let id = ICON_NAMES.indexOf(name); if (id < 0) { problem(`${p}.name`, `No icon called "${name}"`); id = 0; } return mk(KIND.ICON, { icon: id, large: o.size === 'large', level }); }
      case 'image': { const url = tx(o.url, sc, `${p}.url`), w = size(o.width) || 120, h = size(o.height) || 80; images.push({ url, w: Math.abs(w), h: Math.abs(h) }); return mk(KIND.IMAGE, { ...base, w: w > 0 ? w & ~1 : w, h, image: images.length - 1, url }); }
      case 'progress': case 'gauge': {
        const v = n(ex(o.value, sc, `${p}.value`)), a = o.min === undefined ? 0 : n(ex(o.min, sc, `${p}.min`)) ?? 0, b = o.max === undefined ? 100 : n(ex(o.max, sc, `${p}.max`)) ?? 100, part = v === null || b === a ? 0 : Math.round(Math.min(1, Math.max(0, (v - a) / (b - a))) * 1000), name = o.label === undefined ? null : tx(o.label, sc, `${p}.label`);
        if (o.type === 'progress') { const bar = mk(KIND.BAR, { value: part, h: 12 }); return name === null ? { ...bar, ...base, h: 12 } : box('column', { ...base, gap: 6 }, [label(name, { level: 10 }), bar]); }
        const d2 = Math.min(200, Math.max(60, o.size ?? 120)), inside = o.text === undefined ? v === null ? '–' : text(Math.round(v)) : tx(o.text, sc, `${p}.text`); return box('column', { ...base, gap: 0, align: ALIGN.center }, [box('overlay', { w: d2, h: d2, align: ALIGN.center, justify: JUSTIFY.center }, [mk(KIND.GAUGE, { value: part, w: d2, h: d2 }), label(inside, { large: d2 >= 100, align: 1 })]), name === null ? null : label(name, { level: 10, align: 1 })]);
      }
      case 'sparkline': return chart(o, sc, p, 2); case 'line': return chart(o, sc, p, 0); case 'bars': return chart(o, sc, p, 1);
      case 'table': case 'list': {
        let l = ex(o.items, sc, `${p}.items`); if (l != null && !Array.isArray(l)) { problem(`${p}.items`, 'This is not a list'); l = []; } const max = Math.min(40, o.limit ?? (o.type === 'table' ? 12 : 20)), items = (l ?? []).slice(0, max); if (!items.length) return label(o.empty === undefined ? 'Nothing here' : tx(o.empty, sc, `${p}.empty`), { level: 10, lines: 2 });
        const inner = (item, index) => Object.assign(Object.create(sc), { item, index }); if (o.type === 'list') return box(o.direction ?? 'column', { ...base, gap: o.gap ?? (o.direction === 'row' ? 16 : 10) }, items.map((x, i) => node(o.each, inner(x, i), `${p}.each`, d)));
        const cell = (c, s, lv) => label(s, { level: lv, align: ALIGN[c.align ?? 'start'], ...(c.width === undefined ? { grow: 1 } : { w: size(c.width) }) }), row = (kids2, extra) => box('row', { gap: 12, ...extra }, kids2);
        return box('column', { ...base, gap: 6 }, [o.columns.some(c => c.title !== undefined) ? row(o.columns.map(c => cell(c, c.title === undefined ? '' : tx(c.title, sc, `${p}.columns.title`), 10))) : null, ...items.map((x, i) => { const s = inner(x, i), a = act(o.onPress, s); return row(o.columns.map((c, j) => cell(c, tx(c.text, s, `${p}.columns[${j}].text`), LEVEL[c.level ?? 'primary'])), a ? { action: a, border: 4, padx: 10, pady: 4 } : {}); })]);
      }
      case 'divider': return mk(KIND.RULE, { h: 2 }); case 'spacer': return mk(KIND.SPACE, { grow: o.size === undefined ? 1 : 0, w: o.size ?? 0, h: o.size ?? 0 });
      case 'button': return box('row', { ...base, gap: 10, padx: 16, pady: 8, border: 10, justify: JUSTIFY.center, action: act(o.onPress, sc) }, [o.icon === undefined ? null : node({ type: 'icon', name: o.icon }, sc, p, d), label(tx(o.text, sc, `${p}.text`), { align: 1 })]);
      case 'toggle': { const on = !!ex(o.value, sc, `${p}.value`); return box('row', { ...base, gap: 12, padx: 12, pady: 6, border: 4, action: act(o.onPress, sc) }, [label(tx(o.text, sc, `${p}.text`), { grow: 1 }), mk(KIND.TOGGLE, { value: on ? 1 : 0, w: 48, h: 28 })]); }
      case 'select': { const own = Object.hasOwn(def.state ?? {}, o.key), now = (own ? sc.state : sc.settings)?.[o.key], cur = o.options.find(x => (x?.value ?? x) === now) ?? o.options[0]; return box('row', { ...base, gap: 12, padx: 12, pady: 6, border: 4, action: act({ do: 'cycle', key: o.key, options: o.options }, sc) }, [o.label === undefined ? null : label(tx(o.label, sc, `${p}.label`), { level: 10, grow: 1 }), label(clean(cur?.label ?? cur))]); }
      case 'status': { const s = text(ex(o.state, sc, `${p}.state`)).toLowerCase(), [icon, lv] = Object.hasOwn(STATES, s) ? STATES[s] : STATES.unknown; return box('row', { ...base, gap: 10 }, [mk(KIND.ICON, { icon: ICON_NAMES.indexOf(icon), large: false, level: lv }), label(tx(o.text, sc, `${p}.text`), { grow: 1, lines: 2 })]); }
    }
    return null;
  };
  let root = tryIt('', () => node(view.body, scope, 'body', 0), null); if (budget.steps < 0) problem('', 'This view takes too much work'); if (count > MAX.nodes) problem('', `This view has more than ${MAX.nodes} parts. Show fewer items`);
  root ??= label('Nothing to show', { level: 10, align: 1 }); root = trimTree(root); return { root, actions, images, problems, nodes: countNodes(root) };
}
export const countNodes = t => 1 + t.kids.reduce((s, k) => s + countNodes(k), 0);
function trimTree(root) { let left = MAX.nodes; const walk = t => { left--; const kids = []; for (const k of t.kids) { if (left <= 0) break; kids.push(walk(k)); } return { ...t, kids }; }; return walk(root); }
