// A running widget: its data, state and settings, and the view that follows from them.
import { evaluate, names, parts, template } from './expr.js';
import { resolveView } from './resolve.js';
import { permissionsOf } from './spec.js';
import { ServiceError } from '../services/request.js';
const strings = v => typeof v === 'string' ? [v] : v && typeof v === 'object' ? Object.values(v).flatMap(strings) : [];
const safe = f => { try { return f(); } catch { return null; } };

export class Widget {
  // record: { def, settings, state }. env: { engine, now, location, onChange, onNotify, onState, socket, options }
  constructor(record, env) {
    this.record = record; this.def = record.def; this.id = record.id ?? record.def.id; this.env = { now: Date.now, onChange() {}, onNotify() {}, onState() {}, ...env }; const p = permissionsOf(this.def); this.grant = record.grant ?? { hosts: p.hosts, localNetwork: p.localNetwork, write: p.write };
    this.data = {}; this.status = {}; this.timers = new Map(); this.running = false; this.stamp = {}; this.fired = {}; this.sockets = new Map(); this.state = { ...(this.def.state ?? {}), ...(record.state ?? {}) }; this.settings = { ...Object.fromEntries((this.def.settings ?? []).map(s => [s.key, s.default ?? null])), ...(record.settings ?? {}) }; for (const s of this.def.sources ?? []) this.status[s.id] = { loading: false, error: null, kind: null, updated: null, stale: false };
    this.needs = Object.fromEntries((this.def.sources ?? []).map(s => [s.id, this.#needs(s)])); const all = JSON.stringify(this.def.views) + JSON.stringify(this.def.values ?? {}) + JSON.stringify(this.def.notify ?? []); this.tick = /\bss\b|\bnow\b[^"]*%/.test(all) ? 1000 : /\b(now|ago|until)\b/.test(all) ? 15000 : 0;
  }
  // Ids of the sources whose data a source needs before it can run.
  #needs(s) { const ids = new Set((this.def.sources ?? []).map(x => x.id)), out = new Set(), seen = new Set(), look = n => { if (ids.has(n) && n !== s.id) out.add(n); const v = this.def.values?.[n]; if (v && !seen.has(n)) { seen.add(n); for (const x of names(v)) look(x); } }; for (const t of strings([s.url, s.query, s.headers, s.body, s.variables, s.params])) for (const e of parts(t)) for (const n of names(e)) look(n); if (s.when) for (const n of names(s.when)) look(n); return [...out]; }
  get options() { return { now: this.env.now(), ...this.env.options }; }
  scope() {
    const scope = Object.create(null), values = this.def.values ?? {}, options = this.options; Object.assign(scope, this.data, { state: this.state, settings: this.settings, status: this.status, location: this.env.location?.() ?? null }); for (const s of this.def.sources ?? []) if (!(s.id in scope)) scope[s.id] = null;
    for (const [k, e] of Object.entries(values)) { let v, done = false, busy = false; Object.defineProperty(scope, k, { enumerable: true, configurable: true, get() { if (done) return v; if (busy) return null; busy = true; v = safe(() => evaluate(e, scope, options)); busy = false; done = true; return v; } }); } return scope;
  }
  start() { if (this.running) return; this.running = true; for (const s of this.def.sources ?? []) if (!this.needs[s.id].length) void this.#run(s); if (this.tick) this.clock = setInterval(() => this.env.onChange(this), this.tick); }
  stop() { this.running = false; clearInterval(this.clock); for (const t of this.timers.values()) clearTimeout(t); this.timers.clear(); this.abort?.abort(); this.abort = null; for (const s of this.sockets.values()) s.close(); this.sockets.clear(); }
  async refresh(ids) { await Promise.all((this.def.sources ?? []).filter(s => !ids || ids.includes(s.id)).map(s => this.#run(s, true))); }
  async #run(s, force = false) {
    if (!this.running) return; const st = this.status[s.id]; if (st.loading) return; clearTimeout(this.timers.get(s.id)); const scope = this.scope(); if (s.when !== undefined && !safe(() => evaluate(s.when, scope, this.options))) return this.#later(s, 0); if (this.needs[s.id].some(n => this.data[n] === undefined)) return;
    if (s.type === 'sse' || s.type === 'websocket') return this.#listen(s, scope); st.loading = true; if (st.updated === null) this.env.onChange(this); this.abort ??= new AbortController(); const { signal } = this.abort; let next = s.refresh ?? 0;
    try { const r = await this.env.engine.load(this, s, scope, { force, signal, options: this.options }); if (!this.running || signal.aborted) return; const changed = JSON.stringify(r.data) !== JSON.stringify(this.data[s.id]); this.data[s.id] = r.data; Object.assign(st, { loading: false, error: r.error?.message ?? null, kind: r.error?.kind ?? null, updated: r.at, stale: !!r.stale, fails: r.stale ? (st.fails ?? 0) + 1 : 0, detail: r.error?.detail }); if (changed) for (const o of this.def.sources) if (this.needs[o.id].includes(s.id)) void this.#run(o); this.#notify(); }
    catch (e) { if (signal.aborted || !this.running) return; if (!(e instanceof ServiceError)) e = new ServiceError('config', e.message); Object.assign(st, { loading: false, error: e.message, kind: e.kind, stale: st.updated !== null, fails: (st.fails ?? 0) + 1, detail: e.detail, missing: e.missing, credential: e.credential, retryAfter: e.retryAfter }); if (['auth', 'config', 'blocked', 'gone'].includes(e.kind)) next = next && Math.max(next, 600); }
    if (st.fails) next = next && Math.min(3600, Math.max(next, st.retryAfter ?? 0) * 2 ** Math.min(5, st.fails - 1)); this.#later(s, next); this.env.onChange(this);
  }
  #later(s, seconds) { if (seconds && this.running) this.timers.set(s.id, setTimeout(() => this.#run(s), seconds * 1000)); }
  #listen(s, scope) {
    this.sockets.get(s.id)?.close(); const st = this.status[s.id]; let tries = 0, closed = false, live = null, timer; const keep = s.keep ?? 1;
    const got = raw => { let data; try { data = (s.format ?? 'json') === 'text' ? raw : JSON.parse(raw); if (s.select !== undefined) data = evaluate(s.select, Object.assign(Object.create(this.scope()), { data }), this.options); } catch { return; } if (data == null) return; tries = 0; this.data[s.id] = keep > 1 ? [...(this.data[s.id] ?? []), data].slice(-keep) : data; Object.assign(st, { loading: false, error: null, kind: null, updated: this.env.now(), stale: false }); this.#notify(); this.env.onChange(this); };
    const open = async () => { if (closed) return; st.loading = st.updated === null; try { live = await this.env.engine.stream(this, s, scope, this.options, { message: got, end: again }); if (closed) live.close(); } catch (e) { if (!closed) { Object.assign(st, { loading: false, error: e.message, kind: e.kind ?? 'network', stale: st.updated !== null }); this.env.onChange(this); if (!['auth', 'config', 'blocked', 'companion'].includes(e.kind)) again(); } } };
    const again = () => { if (closed) return; st.stale = st.updated !== null; clearTimeout(timer); timer = setTimeout(open, Math.min(60000, 1000 * 2 ** tries++)); }; this.sockets.set(s.id, { close() { closed = true; clearTimeout(timer); live?.close(); } }); void open();
  }
  #notify() { if (!this.def.permissions?.notify || this.record.grant?.notify === false) return; const scope = this.scope(); for (const n of this.def.notify ?? []) { const on = !!safe(() => evaluate(n.when, scope, this.options)), was = this.fired[n.id]; this.fired[n.id] = on ? { on, at: was?.at ?? 0 } : { on, at: was?.at ?? 0 }; if (on && was && !was.on && this.env.now() - was.at >= (n.every ?? 300) * 1000) { this.fired[n.id].at = this.env.now(); this.env.onNotify(this, { id: n.id, title: String(template(n.title, scope, this.options) ?? ''), text: n.text === undefined ? '' : String(template(n.text, scope, this.options) ?? '') }); } } }
  views(scope = this.scope()) { return this.def.views.filter(v => v.when === undefined || (typeof v.when === 'boolean' ? v.when : !!safe(() => evaluate(v.when, scope, this.options)))); }
  render(viewId) { const scope = this.scope(), views = this.views(scope), list = views.length ? views : this.def.views, index = Math.max(0, list.findIndex(v => v.id === viewId)), view = list[index]; return { ...resolveView(this.def, view, scope, this.options), view, index, count: list.length }; }
  // What stands in the way of showing anything: 'loading', a status, or null.
  get waiting() { const all = Object.values(this.status); if (!all.length || all.some(s => s.updated !== null)) return null; return all.find(s => s.error) ?? 'loading'; }
  get stale() { return Object.values(this.status).some(s => s.stale); }
  set(key, value) { if (Object.hasOwn(this.def.state ?? {}, key)) this.state[key] = value; else { this.settings[key] = value; } this.env.onState(this); this.#rerun(); this.env.onChange(this); }
  #rerun() { for (const s of this.def.sources ?? []) if (/\b(state|settings)\b/.test(JSON.stringify([s.url, s.query, s.headers, s.body, s.variables, s.when]))) { this.status[s.id].loading = false; void this.#run(s); } }
  // Performs local steps at once. Returns the first step that changes something outside and needs a yes.
  perform(action, item, index) {
    const scope = Object.assign(Object.create(this.scope()), item === undefined ? {} : { item, index }), out = []; for (const a of Array.isArray(action) ? action : [action]) { const step = typeof a === 'string' ? this.def.actions[a] : a; if (Array.isArray(step)) { out.push(...this.perform(step, item, index)); continue; }
      const now = k => Object.hasOwn(this.def.state ?? {}, k) ? this.state[k] : this.settings[k]; switch (step.do) {
        case 'set': this.set(step.key, typeof step.value !== 'string' ? step.value : step.value.includes('{{') ? template(step.value, scope, this.options) : evaluate(step.value, scope, this.options)); break; case 'toggle': this.set(step.key, !now(step.key)); break; case 'cycle': { const l = step.options.map(o => o?.value ?? o), i = l.findIndex(o => o === now(step.key)); this.set(step.key, l[(i + 1) % l.length]); break; }
        case 'refresh': void this.refresh(step.sources); break; case 'view': out.push({ view: step.id }); break; case 'request': case 'process': out.push({ external: step, label: String(template(step.label, scope, this.options)), harmless: step.do === 'request' && step.method === 'GET', high: step.impact === 'high', run: async () => { const r = await this.env.engine.act(this, step, scope, this.options); if (step.then) setTimeout(() => this.refresh(step.then), 600); return r; } }); break; } } return out;
  }
}
