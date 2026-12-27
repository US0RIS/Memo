// Gets data for widgets: one queue for all of them, with cache, retries, limits and causes.
import { evaluate } from '../runtime/expr.js';
import { parseAs } from './parse.js';
import { openSocket, openSse } from './stream.js';
import { KINDS, ServiceError, attachSecret, buildRequest, checkRequest, errorFor, scrub } from './request.js';
export const BOUNDS = { timeout: 15000, bytes: 2_000_000, perHour: 900, parallel: 4, retries: 2 };

// Sends directly from the phone. An app cannot see where a redirect leads before it happens,
// so requests with credentials refuse redirects altogether.
export function directTransport({ fetch: go = (...a) => fetch(...a) } = {}) {
  return { name: 'direct', async send(req, { signal, secret, credential, grant } = {}) {
    const r = credential ? attachSecret(req, credential, secret) : req; let res;
    try { res = await go(r.url, { method: r.method, headers: r.headers, body: r.body, signal, credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store', redirect: credential || r.method !== 'GET' ? 'error' : 'follow' }); } catch (e) { if (signal?.aborted) throw e; throw new ServiceError('network', KINDS.network, { blockedByBrowser: true }); }
    if (res.redirected && grant) checkRequest({ ...req, url: res.url }, grant); return { status: res.status, headers: { get: k => res.headers.get(k) }, body: await readLimited(res, BOUNDS.bytes) };
  } };
}
export async function readLimited(res, limit) {
  if (+(res.headers.get('content-length') ?? 0) > limit * 4) throw new ServiceError('size', KINDS.size); if (!res.body?.getReader) { const t = await res.text(); if (t.length > limit) throw new ServiceError('size', KINDS.size); return t; }
  const reader = res.body.getReader(), decoder = new TextDecoder(); let out = '', size = 0; for (;;) { const { done, value } = await reader.read(); if (done) return out + decoder.decode(); size += value.length; if (size > limit) { reader.cancel().catch(() => {}); throw new ServiceError('size', KINDS.size); } out += decoder.decode(value, { stream: true }); }
}
const at = (o, path) => path.split('.').reduce((v, k) => v == null ? undefined : v[k], o);
export function checkShape(data, expect = []) { for (const p of expect) if (at(data, p) === undefined) throw new ServiceError('schema', KINDS.schema, { missing: p }); }

export class Engine {
  // credentials.find(widgetId, credentialId) -> { id, type, name, prefix, hosts, secret?, remote? } or null
  constructor({ transport = directTransport(), companion = null, credentials = { find: () => null }, cache = null, now = Date.now, wait = ms => new Promise(r => setTimeout(r, ms)), random = Math.random, socket = { headers: false, open: url => new WebSocket(url) } } = {}) { Object.assign(this, { socket, transport, companion, credentials, now, wait, random, memory: new Map(), flying: new Map(), busy: 0, line: [], pausedUntil: new Map(), counts: new Map(), disk: cache, stats: { requests: 0, hits: 0, shared: 0, unchanged: 0, failed: 0, bytes: 0 } }); }
  async #slot() { if (this.busy < BOUNDS.parallel) { this.busy++; return; } await new Promise(r => this.line.push(r)); }
  #free() { const next = this.line.shift(); if (next) next(); else this.busy--; }
  #count(id) { const hour = Math.floor(this.now() / 36e5), c = this.counts.get(id); if (!c || c.hour !== hour) this.counts.set(id, { hour, n: 1 }); else if (++c.n > BOUNDS.perHour) throw new ServiceError('blocked', `This widget made more than ${BOUNDS.perHour} requests within an hour and was stopped`); }
  requestsThisHour(id) { const c = this.counts.get(id); return c?.hour === Math.floor(this.now() / 36e5) ? c.n : 0; }
  #credential(widget, id) { const c = this.credentials.find(widget.id, id), d = widget.def.credentials?.find(x => x.id === id); if (!c) { if (d?.optional) return null; throw new ServiceError('config', `"${d?.label ?? id}" is missing. Add it under Credentials`, { credential: id }); } return { ...c, hosts: c.hosts.filter(h => d.hosts.includes(h)) }; }
  // Prepares a request without sending it. Also used to show what a widget would do.
  prepare(widget, o, scope, opt, reads = true) { const req = buildRequest(o, scope, opt), credential = o.auth ? this.#credential(widget, o.auth) : null; checkRequest(req, widget.grant, credential, { reads }); return { req, credential }; }

  // Returns { data, at, stale }. force skips a fresh cache entry.
  async load(widget, source, scope, { force = false, signal, options } = {}) {
    if (source.type === 'companion' || source.type === 'webhook') { if (!this.companion?.ready) throw new ServiceError('companion', KINDS.companion); const feed = source.type === 'webhook' ? 'webhook' : source.feed, data = scrub(await this.companion.feed(widget.id, feed, source.params ?? {}, signal)); return { data: this.#shape(source, data, scope, options), at: this.now() }; }
    const { req, credential } = this.prepare(widget, source, scope, options), key = JSON.stringify([req.method, req.url, req.headers, req.body, credential?.id, source.format]), had = this.memory.get(key) ?? await this.#fromDisk(key), fresh = (source.cache ?? source.refresh ?? 0) * 1000;
    if (had && !force && this.now() - had.at < fresh) { this.stats.hits++; return { data: this.#shape(source, had.data, scope, options), at: had.at }; }
    let flight = this.flying.get(key); if (flight) this.stats.shared++; else { flight = this.#fetch(widget, source, req, credential, had, key).finally(() => this.flying.delete(key)); flight.catch(() => {}); this.flying.set(key, flight); }
    const abort = signal && new Promise((_, no) => { if (signal.aborted) no(signal.reason); signal.addEventListener('abort', () => no(signal.reason), { once: true }); });
    try { const e = await (abort ? Promise.race([flight, abort]) : flight); return { data: this.#shape(source, e.data, scope, options), at: e.at }; }
    catch (error) { if (signal?.aborted) throw error; this.stats.failed++; if (had && !['auth', 'config', 'blocked'].includes(error.kind)) { try { return { data: this.#shape(source, had.data, scope, options), at: had.at, stale: true, error }; } catch { /* the old data does not fit either */ } } throw error; }
  }
  #shape(source, data, scope, options) { if (source.type === 'graphql') { if (data?.errors?.length && !data.data) throw new ServiceError('refused', KINDS.refused, { detail: String(data.errors[0]?.message ?? '').slice(0, 300) }); data = data?.data ?? data; } checkShape(data, source.expect); if (source.select === undefined) return data; const r = evaluate(source.select, Object.assign(Object.create(scope), { data }), options); if (r == null) throw new ServiceError('schema', KINDS.schema, { missing: source.select }); return r; }
  async #fromDisk(key) { if (!this.disk) return null; try { const e = await this.disk.get(key); if (e) this.memory.set(key, e); return e ?? null; } catch { return null; } }
  async #fetch(widget, source, req, credential, had, key) {
    const host = new URL(req.url).host; let last;
    for (let turn = 0; turn <= BOUNDS.retries; turn++) {
      const pause = (this.pausedUntil.get(host) ?? 0) - this.now(); if (pause > 0) { if (pause > 5000) throw new ServiceError('rate', KINDS.rate, { retryAfter: Math.ceil(pause / 1000) }); await this.wait(pause); }
      this.#count(widget.id); await this.#slot(); const stop = new AbortController(), timer = setTimeout(() => stop.abort(), BOUNDS.timeout); this.stats.requests++;
      try {
        const r = { ...req, headers: { ...req.headers, ...(had?.etag && req.method === 'GET' ? { 'If-None-Match': had.etag } : {}) } }, res = await this.#send(widget, r, credential, stop.signal);
        if (res.status === 304 && had) { this.stats.unchanged++; const e = { ...had, at: this.now() }; this.#keep(key, e); return e; } this.stats.bytes += res.body.length; if (res.status >= 400) throw errorFor(res.status, res.headers.get('retry-after'), res.body);
        let data; try { data = parseAs(source.format ?? 'json', res.body); } catch (e) { throw new ServiceError('schema', KINDS.schema, { detail: /^\s*</.test(res.body) && (source.format ?? 'json') === 'json' ? 'Got a web page instead of data' : String(e.message).slice(0, 200) }); }
        const e = { data, at: this.now(), etag: res.headers.get('etag') }; this.#keep(key, e); return e;
      } catch (e) { last = e instanceof ServiceError ? e : new ServiceError('network', stop.signal.aborted ? 'The service took too long to answer' : KINDS.network); if (last.kind === 'rate') this.pausedUntil.set(host, this.now() + (last.retryAfter ?? 30 * 2 ** turn) * 1000); if (!['network', 'server', 'rate'].includes(last.kind) || (last.kind === 'rate' && (last.retryAfter ?? 30) > 5) || req.method !== 'GET') break; } finally { clearTimeout(timer); this.#free(); }
      if (turn < BOUNDS.retries) await this.wait(600 * 2 ** turn * (0.7 + this.random() * 0.6));
    }
    throw last;
  }
  async #send(widget, req, credential, signal) {
    const remote = credential?.remote || (this.companion?.ready && (this.companion.prefer || widget.grant.localNetwork)); if (remote) { if (!this.companion?.ready) throw new ServiceError('companion', KINDS.companion); return this.companion.send(widget, req, credential?.remote ? credential.id : null, signal); }
    try { return await this.transport.send(req, { signal, credential, secret: credential?.secret, grant: widget.grant }); } catch (e) { if (e.blockedByBrowser && this.companion?.ready && !signal.aborted) { if (credential) throw new ServiceError('network', 'This service only answers through the companion. Store the credential there', { needsCompanion: true }); return this.companion.send(widget, req, null, signal); } throw e; }
  }
  // Opens a live source. handlers: { message(text), end() }
  async stream(widget, source, scope, options, handlers) {
    const { req, credential } = this.prepare(widget, source, scope, options); this.#count(widget.id); this.stats.requests++; if (source.type === 'sse' && (credential?.remote || (widget.grant.localNetwork && this.companion?.ready))) { if (!this.companion?.ready) throw new ServiceError('companion', KINDS.companion); return this.companion.listen(widget, req, credential?.remote ? credential.id : null, handlers); }
    if (credential?.remote) throw new ServiceError('config', 'WebSockets need the credential on the phone, for this session'); return source.type === 'sse' ? openSse(req, { ...handlers, credential, secret: credential?.secret }) : openSocket({ ...req, body: undefined }, { ...handlers, credential, secret: credential?.secret, socket: this.socket });
  }
  #keep(key, e) { this.memory.set(key, e); if (this.memory.size > 120) this.memory.delete(this.memory.keys().next().value); if (this.disk) void this.disk.set(key, e).catch?.(() => {}); }
  // Actions are never repeated on their own: nobody knows whether the first try arrived.
  async act(widget, action, scope, options) {
    if (action.do === 'process') { if (!this.companion?.ready) throw new ServiceError('companion', KINDS.companion); return this.companion.process(widget.id, action.name); } const { req, credential } = this.prepare(widget, action, scope, options, false); this.#count(widget.id); this.stats.requests++; const stop = new AbortController(), timer = setTimeout(() => stop.abort(), BOUNDS.timeout);
    try { const res = await this.#send(widget, req, credential, stop.signal); if (res.status >= 400) throw errorFor(res.status, res.headers.get('retry-after'), res.body); return { status: res.status }; } catch (e) { throw e instanceof ServiceError ? e : new ServiceError('network', 'No answer. It is not certain whether it worked'); } finally { clearTimeout(timer); }
  }
  forget(match = () => true) { for (const k of [...this.memory.keys()]) if (match(k)) this.memory.delete(k); }
}
