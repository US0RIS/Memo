// The expression language of widgets. Parsed and interpreted here: no eval, no access to
// anything but the data handed in, and a limit on work, size and depth for every evaluation.
//   weather.current.temperature_2m ?? '-'      sum(repos, item.open_issues) > 10 ? 'busy' : 'calm'
//   take(filter(events, item.start > now), 3)  '{{ }}' in texts is handled by template()
export class ExprError extends Error { constructor(message, at) { super(message); this.name = 'ExprError'; this.at = at; } }
const LIMIT = { source: 600, depth: 40, steps: 60000, list: 5000, text: 20000 };
const BANNED = new Set(['__proto__', 'prototype', 'constructor']);

function* tokens(s) {
  const re = /\s+|(\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|([A-Za-z_$][\w$]*)|('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")|(\?\?|\?\.|&&|\|\||[=!]==?|[<>]=?|[-+*/%!?:.,()[\]{}])|(.)/gsy;
  for (let m; re.lastIndex < s.length && (m = re.exec(s));) {
    const at = m.index;
    if (m[1]) yield { t: 'num', v: +m[1], at }; else if (m[2]) yield { t: 'id', v: m[2], at };
    else if (m[3]) yield { t: 'str', v: m[3].slice(1, -1).replace(/\\(.)/g, (_, c) => ({ n: '\n', t: '\t' })[c] ?? c), at };
    else if (m[4]) yield { t: 'op', v: m[4], at }; else if (m[5]) throw new ExprError(`Unexpected "${m[5]}"`, at);
  }
}
const LEVEL = { '??': 1, '||': 2, '&&': 3, '==': 4, '!=': 4, '===': 4, '!==': 4, '<': 5, '>': 5, '<=': 5, '>=': 5, '+': 6, '-': 6, '*': 7, '/': 7, '%': 7 };
const CONST = { true: true, false: false, null: null, undefined: null };

const cache = new Map();
export function parse(source) {
  if (typeof source !== 'string') throw new ExprError('An expression must be text', 0);
  const hit = cache.get(source); if (hit) return hit;
  if (source.length > LIMIT.source) throw new ExprError(`Expression is longer than ${LIMIT.source} characters`, 0);
  const list = [...tokens(source)]; let i = 0, depth = 0;
  const peek = v => list[i]?.t === 'op' && list[i].v === v, end = () => list[i]?.at ?? source.length;
  const need = v => { if (!peek(v)) throw new ExprError(`Expected "${v}"${list[i] ? ` before "${list[i].v}"` : ' at the end'}`, end()); i++; };
  const deeper = f => { if (++depth > LIMIT.depth) throw new ExprError('Expression is nested too deeply', end()); const r = f(); depth--; return r; };
  const ternary = () => deeper(() => { const c = binary(1); if (!peek('?')) return c; i++; const a = ternary(); need(':'); return { k: 'if', c, a, b: ternary() }; });
  const binary = min => { let a = unary(); for (;;) { const o = list[i]?.t === 'op' ? list[i].v : null, l = LEVEL[o]; if (!l || l < min) return a; i++; a = { k: 'bin', o, a, b: binary(l + 1) }; } };
  const unary = () => { for (const o of ['!', '-', '+']) if (peek(o)) { i++; return deeper(() => ({ k: 'un', o, a: unary() })); } return postfix(primary()); };
  const commas = (close, one) => { const out = []; if (peek(close)) { i++; return out; } do { out.push(one()); } while (peek(',') && ++i); need(close); return out; };
  const primary = () => {
    const t = list[i++]; if (!t) throw new ExprError('Expression ends too early', source.length);
    if (t.t === 'num' || t.t === 'str') return { k: 'lit', v: t.v };
    if (t.t === 'id') {
      if (Object.hasOwn(CONST, t.v)) return { k: 'lit', v: CONST[t.v] };
      if (peek('(')) { i++; if (!Object.hasOwn(FUNCTIONS, t.v)) throw new ExprError(`There is no function ${t.v}(). Available: ${Object.keys(FUNCTIONS).join(', ')}`, t.at); const args = commas(')', ternary), [min, max] = FUNCTIONS[t.v].n; if (args.length < min || args.length > max) throw new ExprError(`${t.v}() takes ${min === max ? min : `${min} to ${max}`} values, got ${args.length}`, t.at); return { k: 'call', f: t.v, args }; }
      if (BANNED.has(t.v)) throw new ExprError(`"${t.v}" is not allowed`, t.at); return { k: 'var', v: t.v };
    }
    if (t.v === '(') { const e = ternary(); need(')'); return e; }
    if (t.v === '[') return { k: 'list', v: commas(']', ternary) };
    if (t.v === '{') return { k: 'obj', v: commas('}', () => { const key = list[i++]; if (!key || !['id', 'str'].includes(key.t) || BANNED.has(key.v)) throw new ExprError('Expected a name', key?.at ?? source.length); need(':'); return [key.v, ternary()]; }) };
    throw new ExprError(`Unexpected "${t.v}"`, t.at);
  };
  const postfix = e => { for (;;) {
    if (peek('.') || peek('?.')) { i++; const t = list[i++]; if (t?.t !== 'id') throw new ExprError('Expected a name after "."', t?.at ?? source.length); if (BANNED.has(t.v)) throw new ExprError(`"${t.v}" is not allowed`, t.at); if (peek('(')) throw new ExprError(`Methods cannot be called. Write ${t.v}(value) if that function exists`, t.at); e = { k: 'get', a: e, v: { k: 'lit', v: t.v } }; }
    else if (peek('[')) { i++; e = { k: 'get', a: e, v: ternary() }; need(']'); } else return e;
  } };
  const tree = ternary(); if (i < list.length) throw new ExprError(`Unexpected "${list[i].v}"`, list[i].at);
  if (cache.size > 2000) cache.clear(); cache.set(source, tree); return tree;
}

// ---- values ----
const num = v => { if (typeof v === 'number') return Number.isFinite(v) ? v : null; if (typeof v === 'boolean') return +v; if (typeof v === 'string' && v.trim() !== '') { const n = Number(v); return Number.isFinite(n) ? n : null; } return null; };
const arr = v => Array.isArray(v) ? v : v == null ? [] : typeof v === 'object' ? Object.values(v) : [v];
export const text = v => v == null ? '' : typeof v === 'string' ? v : typeof v === 'number' ? String(Math.abs(v) >= 1e21 ? v : +v.toPrecision(12)) : typeof v === 'object' ? JSON.stringify(v).slice(0, 500) : String(v);
export function toDate(v) { // seconds, milliseconds, or text; null if it is not a time
  if (v == null || v === '') return null; if (typeof v === 'string' && !/^-?\d+(\.\d+)?$/.test(v)) { const d = new Date(/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(v) ? `${v}:00` : v); return Number.isNaN(+d) ? null : d; }
  const n = num(v); if (n === null) return null; const d = new Date(Math.abs(n) < 1e11 ? n * 1000 : n); return Number.isNaN(+d) ? null : d;
}
const compare = (a, b) => { const x = typeof a === 'number' || typeof b === 'number' ? num(a) : null, y = x === null ? null : num(b); if (x !== null && y !== null) return x - y; const s = text(a), t = text(b); return s < t ? -1 : s > t ? 1 : 0; };
const same = (a, b) => a === b || (a == null && b == null) || (typeof a !== typeof b && num(a) !== null && num(a) === num(b)) || (typeof a === 'object' && typeof b === 'object' && a && b && JSON.stringify(a) === JSON.stringify(b));
const truthy = v => !!v && !(Array.isArray(v) && !v.length);
const pad = n => String(n).padStart(2, '0');
function formatDate(d, pattern, cx) {
  const zone = cx.timeZone, loc = cx.locale, o = zone ? { timeZone: zone } : {}, part = opts => new Intl.DateTimeFormat(loc, { ...opts, ...o }).format(d);
  if (['time', 'date', 'weekday', 'datetime'].includes(pattern)) return part({ time: { hour: 'numeric', minute: '2-digit' }, date: { month: 'short', day: 'numeric' }, weekday: { weekday: 'short' }, datetime: { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' } }[pattern]);
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric', hourCycle: 'h23', ...o }).formatToParts(d).map(x => [x.type, +x.value]));
  return pattern.replace(/YYYY|MMM|MM|DD|D|ddd|HH|hh|h|mm|ss|a/g, k => ({ YYYY: p.year, MMM: part({ month: 'short' }), MM: pad(p.month), DD: pad(p.day), D: p.day, ddd: part({ weekday: 'short' }), HH: pad(p.hour), hh: pad(p.hour % 12 || 12), h: p.hour % 12 || 12, mm: pad(p.minute), ss: pad(p.second), a: p.hour < 12 ? 'AM' : 'PM' })[k]);
}
const LENGTH = { m: 1, km: 1000, mi: 1609.344, ft: 0.3048, nm: 1852, cm: 0.01, in: 0.0254 }, SPEED = { 'm/s': 1, 'km/h': 1 / 3.6, mph: 0.44704, kn: 0.514444 }, MASS = { kg: 1, g: 0.001, lb: 0.45359237, oz: 0.028349523 }, BYTES = { B: 1, KB: 1e3, MB: 1e6, GB: 1e9, TB: 1e12, KiB: 1024, MiB: 1024 ** 2, GiB: 1024 ** 3 };
function convert(v, from, to) {
  const n = num(v), unit = u => ({ c: 'C', f: 'F', k: 'K', '°C': 'C', '°F': 'F', kmh: 'km/h', kph: 'km/h', ms: 'm/s', kt: 'kn', knots: 'kn', miles: 'mi', feet: 'ft' })[u] ?? u; from = unit(from); to = unit(to); if (n === null) return null; if (from === to) return n; if (from === 'C' && to === 'F') return n * 1.8 + 32; if (from === 'F' && to === 'C') return (n - 32) / 1.8; if (from === 'K') return convert(n - 273.15, 'C', to); if (to === 'K') { const c = convert(n, from, 'C'); return c === null ? null : c + 273.15; }
  for (const u of [LENGTH, SPEED, MASS, BYTES]) if (Object.hasOwn(u, from) && Object.hasOwn(u, to)) return n * u[from] / u[to]; throw new ExprError(`Cannot convert ${text(from)} to ${text(to)}`);
}
const rel = (d, now) => { const s = Math.round((d - now) / 1000), a = Math.abs(s), [n, u] = a < 60 ? [a, 's'] : a < 3600 ? [Math.round(a / 60), 'min'] : a < 86400 ? [Math.round(a / 3600), 'h'] : [Math.round(a / 86400), 'd']; return a < 5 ? 'now' : s < 0 ? `${n} ${u} ago` : `in ${n} ${u}`; };
const lasts = ms => { const s = Math.max(0, Math.round(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60); return h ? `${h} h ${m} min` : m ? `${m} min` : `${s} s`; };

// n: least and most values. lazy: gets the unevaluated expressions and `each`, which runs one for an item.
const f = (n, run) => ({ n: Array.isArray(n) ? n : [n, n], run }), each = (n, run) => ({ ...f(n, run), lazy: true });
const numbers = l => arr(l).map(num).filter(v => v !== null);
export const FUNCTIONS = {
  filter: each(2, (l, e, r) => l.filter((x, i) => truthy(r(e, x, i)))), map: each(2, (l, e, r) => l.map((x, i) => r(e, x, i))), find: each(2, (l, e, r) => l.find((x, i) => truthy(r(e, x, i))) ?? null),
  some: each(2, (l, e, r) => l.some((x, i) => truthy(r(e, x, i)))), every: each(2, (l, e, r) => l.every((x, i) => truthy(r(e, x, i)))), count: each([1, 2], (l, e, r) => e ? l.filter((x, i) => truthy(r(e, x, i))).length : l.length),
  sort: each([1, 3], (l, e, r, dir) => { const k = l.map((x, i) => [e ? r(e, x, i) : x, i]), s = dir === 'desc' ? -1 : 1; return k.sort((a, b) => s * compare(a[0], b[0]) || a[1] - b[1]).map(x => l[x[1]]); }),
  sum: each([1, 2], (l, e, r) => numbers(e ? l.map((x, i) => r(e, x, i)) : l).reduce((a, b) => a + b, 0)), avg: each([1, 2], (l, e, r) => { const v = numbers(e ? l.map((x, i) => r(e, x, i)) : l); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; }),
  unique: each([1, 2], (l, e, r) => { const seen = new Set(); return l.filter((x, i) => { const k = text(e ? r(e, x, i) : x); return !seen.has(k) && seen.add(k); }); }),
  group: each(2, (l, e, r) => { const g = new Map(); l.forEach((x, i) => { const k = text(r(e, x, i)); if (!g.has(k)) g.set(k, []); g.get(k).push(x); }); return [...g].map(([key, items]) => ({ key, items, count: items.length })); }),
  min: f([1, 8], (_, ...a) => { const v = numbers(a.length === 1 ? a[0] : a); return v.length ? Math.min(...v) : null; }), max: f([1, 8], (_, ...a) => { const v = numbers(a.length === 1 ? a[0] : a); return v.length ? Math.max(...v) : null; }),
  take: f(2, (_, l, n) => arr(l).slice(0, Math.max(0, num(n) ?? 0))), skip: f(2, (_, l, n) => arr(l).slice(Math.max(0, num(n) ?? 0))), slice: f([2, 3], (_, l, a, b) => typeof l === 'string' ? l.slice(num(a) ?? 0, b == null ? undefined : num(b)) : arr(l).slice(num(a) ?? 0, b == null ? undefined : num(b))),
  first: f(1, (_, l) => arr(l)[0] ?? null), last: f(1, (_, l) => arr(l).at(-1) ?? null), reverse: f(1, (_, l) => [...arr(l)].reverse()), concat: f([1, 8], (_, ...a) => a.flatMap(arr)), flat: f(1, (_, l) => arr(l).flat()),
  range: f([1, 2], (_, a, b) => { const from = b == null ? 0 : num(a) ?? 0, to = num(b ?? a) ?? 0; return Array.from({ length: Math.min(LIMIT.list, Math.max(0, Math.ceil(to - from))) }, (_, i) => from + i); }),
  zip: f([2, 6], (_, ...a) => { const l = a.map(arr); return Array.from({ length: Math.min(LIMIT.list, Math.max(...l.map(x => x.length))) }, (_, i) => l.map(x => x[i] ?? null)); }),
  indexOf: f(2, (_, l, v) => typeof l === 'string' ? l.indexOf(text(v)) : arr(l).findIndex(x => same(x, v))), length: f(1, (_, v) => typeof v === 'string' ? [...v].length : arr(v).length), keys: f(1, (_, v) => v && typeof v === 'object' ? Object.keys(v) : []), values: f(1, (_, v) => v && typeof v === 'object' ? Object.values(v) : []),
  contains: f(2, (_, l, v) => typeof l === 'string' ? l.toLowerCase().includes(text(v).toLowerCase()) : arr(l).some(x => same(x, v))), join: f([1, 2], (_, l, s) => arr(l).map(text).join(s == null ? ', ' : text(s))), split: f(2, (_, s, by) => text(s).split(text(by)).slice(0, LIMIT.list)),
  abs: f(1, (_, v) => { const n = num(v); return n === null ? null : Math.abs(n); }), round: f([1, 2], (_, v, d) => { const n = num(v), k = 10 ** Math.min(10, num(d) ?? 0); return n === null ? null : Math.round(n * k) / k; }), floor: f(1, (_, v) => { const n = num(v); return n === null ? null : Math.floor(n); }), ceil: f(1, (_, v) => { const n = num(v); return n === null ? null : Math.ceil(n); }),
  sqrt: f(1, (_, v) => { const n = num(v); return n === null || n < 0 ? null : Math.sqrt(n); }), clamp: f(3, (_, v, a, b) => { const n = num(v); return n === null ? null : Math.min(num(b) ?? n, Math.max(num(a) ?? n, n)); }), number: f([1, 2], (_, v, d) => num(v) ?? d ?? null), string: f(1, (_, v) => text(v)), bool: f(1, (_, v) => truthy(v)),
  fixed: f([1, 2], (_, v, d) => { const n = num(v); return n === null ? '' : n.toFixed(Math.min(6, Math.max(0, num(d) ?? 0))); }),
  format: f([1, 2], (cx, v, d) => { const n = num(v); return n === null ? '' : new Intl.NumberFormat(cx.locale, { maximumFractionDigits: Math.min(6, Math.max(0, num(d) ?? 0)), minimumFractionDigits: 0 }).format(n); }), compact: f(1, (cx, v) => { const n = num(v); return n === null ? '' : new Intl.NumberFormat(cx.locale, { notation: 'compact', maximumFractionDigits: 1 }).format(n); }),
  percent: f([1, 2], (_, v, d) => { const n = num(v); return n === null ? '' : `${(n * 100).toFixed(num(d) ?? 0)}%`; }), money: f(2, (cx, v, c) => { const n = num(v); try { return n === null ? '' : new Intl.NumberFormat(cx.locale, { style: 'currency', currency: text(c) }).format(n); } catch { throw new ExprError(`Unknown currency ${text(c)}`); } }),
  bytes: f(1, (_, v) => { let n = num(v), i = 0; if (n === null) return ''; while (n >= 1000 && i < 4) { n /= 1000; i++; } return `${+n.toFixed(n < 10 && i ? 1 : 0)} ${['B', 'KB', 'MB', 'GB', 'TB'][i]}`; }), convert: f(3, (_, v, a, b) => convert(v, a, b)),
  upper: f(1, (_, v) => text(v).toUpperCase()), lower: f(1, (_, v) => text(v).toLowerCase()), title: f(1, (_, v) => text(v).replace(/(^|[\s_-])(\p{L})/gu, (_, a, b) => (a === '_' ? ' ' : a) + b.toUpperCase())), trim: f(1, (_, v) => text(v).trim()), replace: f(3, (_, v, a, b) => text(v).replaceAll(text(a), text(b))), startsWith: f(2, (_, v, a) => text(v).startsWith(text(a))), short: f(2, (_, v, n) => { const s = [...text(v)], k = Math.max(1, num(n) ?? 1); return s.length > k ? `${s.slice(0, k - 1).join('').trimEnd()}…` : s.join(''); }), stripHtml: f(1, (_, v) => text(v).replace(/<[^>]{0,2000}>/g, ' ').replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, e) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: ' ' })[e]).replace(/\s+/g, ' ').trim()),
  date: f([1, 2], (cx, v, p) => { const d = toDate(v); return d ? formatDate(d, p == null ? 'datetime' : text(p), cx) : ''; }), time: f(1, (_, v) => { const d = toDate(v); return d ? +d : null; }), ago: f(1, (cx, v) => { const d = toDate(v); return d ? rel(d, cx.now) : ''; }), duration: f(1, (_, ms) => { const n = num(ms); return n === null ? '' : lasts(n); }), until: f(1, (cx, v) => { const d = toDate(v); return d ? lasts(d - cx.now) : ''; }),
  compass: f(1, (_, v) => { const n = num(v); return n === null ? '' : ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(((n % 360 + 360) % 360) / 45) % 8]; }), distance: f(4, (_, a, b, c, d) => { const p = [a, b, c, d].map(num); if (p.includes(null)) return null; const r = Math.PI / 180, h = Math.sin((p[2] - p[0]) * r / 2) ** 2 + Math.cos(p[0] * r) * Math.cos(p[2] * r) * Math.sin((p[3] - p[1]) * r / 2) ** 2; return 12742000 * Math.asin(Math.sqrt(h)); }),
};

// Scopes are chained; nothing of JavaScript's own objects is visible.
const look = (scope, name) => { for (let o = scope; o && o !== Object.prototype; o = Object.getPrototypeOf(o)) if (Object.hasOwn(o, name)) return o[name] ?? null; return null; };
export function evaluate(source, scope = {}, options = {}) {
  const tree = typeof source === 'string' ? parse(source) : source, cx = { now: options.now ?? Date.now(), locale: options.locale, timeZone: options.timeZone, budget: options.budget ?? { steps: LIMIT.steps } };
  const run = (e, sc) => {
    if (--cx.budget.steps < 0) throw new ExprError('This expression takes too much work');
    switch (e.k) {
      case 'lit': return e.v;
      case 'var': return e.v === 'now' ? cx.now : look(sc, e.v);
      case 'get': { const o = run(e.a, sc); let key = run(e.v, sc); if (o == null) return null; if (typeof key === 'string' && BANNED.has(key)) return null; if (Array.isArray(o) || typeof o === 'string') { if (key === 'length') return o.length; key = num(key); return key === null ? null : o.at(key) ?? null; } return typeof o === 'object' && key != null && Object.hasOwn(o, key) ? o[key] ?? null : null; }
      case 'if': return truthy(run(e.c, sc)) ? run(e.a, sc) : run(e.b, sc);
      case 'un': { const v = run(e.a, sc); if (e.o === '!') return !truthy(v); const n = num(v); return n === null ? null : e.o === '-' ? -n : n; }
      case 'list': return e.v.map(x => run(x, sc)); case 'obj': return Object.fromEntries(e.v.map(([k, x]) => [k, run(x, sc)]));
      case 'call': {
        const fn = FUNCTIONS[e.f]; let out;
        if (fn.lazy) { const l = arr(run(e.args[0], sc)); if (l.length > LIMIT.list) throw new ExprError(`${e.f}() got more than ${LIMIT.list} items`); const inner = Object.create(sc); out = fn.run(l, e.args[1], (x, item, index) => { inner.item = item; inner.index = index; return run(x, inner); }, e.args[2] ? run(e.args[2], sc) : undefined); }
        else out = fn.run(cx, ...e.args.map(x => run(x, sc)));
        if ((Array.isArray(out) && out.length > LIMIT.list) || (typeof out === 'string' && out.length > LIMIT.text)) throw new ExprError(`The result of ${e.f}() is too large`); if (Array.isArray(out)) cx.budget.steps -= out.length; return out;
      }
      default: {
        const a = run(e.a, sc); if (e.o === '??') return a ?? run(e.b, sc); if (e.o === '&&') return truthy(a) ? run(e.b, sc) : a; if (e.o === '||') return truthy(a) ? a : run(e.b, sc);
        const b = run(e.b, sc);
        switch (e.o) {
          case '==': case '===': return same(a, b); case '!=': case '!==': return !same(a, b);
          case '<': case '>': case '<=': case '>=': { if (a == null || b == null) return false; const c = compare(a, b); return e.o === '<' ? c < 0 : e.o === '>' ? c > 0 : e.o === '<=' ? c <= 0 : c >= 0; }
          case '+': if (typeof a === 'string' || typeof b === 'string') { const s = text(a) + text(b); if (s.length > LIMIT.text) throw new ExprError('The text is too long'); return s; }
          // falls through
          default: { const x = num(a), y = num(b); if (x === null || y === null) return null; const r = e.o === '+' ? x + y : e.o === '-' ? x - y : e.o === '*' ? x * y : e.o === '/' ? x / y : x % y; return Number.isFinite(r) ? r : null; }
        }
      }
    }
  };
  return run(tree, scope);
}

// Texts with {{ expression }} parts. A text that is one single expression keeps its type.
const PART = /\{\{([\s\S]*?)\}\}/g;
export const parts = s => [...s.matchAll(PART)].map(m => m[1].trim());
export function template(s, scope, options) {
  if (typeof s !== 'string' || !s.includes('{{')) return s;
  const one = /^\s*\{\{((?:(?!\}\})[\s\S])*)\}\}\s*$/.exec(s); if (one) return evaluate(one[1].trim(), scope, options);
  return s.replace(PART, (_, e) => text(evaluate(e.trim(), scope, options)));
}
// Names an expression reads from outside, for the validator and for updating only what changed.
export function names(source) {
  const out = new Set(), walk = (e, own) => { if (!e || typeof e !== 'object') return; if (Array.isArray(e)) return e.forEach(x => walk(x, own)); if (e.k === 'var') { if (!own || !['item', 'index'].includes(e.v)) out.add(e.v); } else if (e.k === 'call') { const lazy = FUNCTIONS[e.f].lazy; e.args.forEach((a, i) => walk(a, own || (lazy && i === 1))); } else if (e.k === 'obj') e.v.forEach(([, x]) => walk(x, own)); else for (const k of ['a', 'b', 'c', 'v']) if (typeof e[k] === 'object') walk(e[k], own); };
  walk(typeof source === 'string' ? parse(source) : source, false); return out;
}
