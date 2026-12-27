// The phone's side of the companion. Secrets go in; none ever comes back.
import { b64, codeKey, importKey, open, random, seal, unb64 } from './sealed.js';
import { KINDS, ServiceError } from './request.js';
const gone = () => new ServiceError('companion', KINDS.companion);
export class Companion {
  // saved: { url, device, key } from pair(), or null
  constructor(saved = null, { fetch: go = (...a) => fetch(...a), now = Date.now } = {}) { Object.assign(this, { saved, go, now, skew: 0, ready: false, info: null, prefer: false }); }
  static address(text) { let s = String(text).trim(); if (!/^https?:\/\//i.test(s)) s = `http://${s}`; const u = new URL(s); if (!u.port && u.protocol === 'http:') u.port = '8787'; return u.origin; }
  static async pair(url, code, name, options = {}) {
    const go = options.fetch ?? ((...a) => fetch(...a)), key = await codeKey(code); let res; try { res = await go(`${url}/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(await seal(key, { name, id: b64(random(16)) }, 'pair/request')) }); } catch { throw new ServiceError('network', 'No companion answers at this address. Is it running, and are both devices on the same network?'); }
    if (res.status === 429) throw new ServiceError('rate', 'Too many wrong codes. Show a new code on the computer'); if (!res.ok) throw new ServiceError('auth', 'This code is wrong or no longer valid. Show a new one on the computer'); const r = await open(key, await res.json(), 'pair/answer'); return { url, device: r.device, key: r.key };
  }
  async #post(op, args, signal) {
    if (!this.saved) throw gone(); this.key ??= await importKey(unb64(this.saved.key)); for (let turn = 0; ; turn++) {
      const id = b64(random(16)), box = await seal(this.key, { op, args, id, time: this.now() + this.skew }, `request/${this.saved.device}`); let res; try { res = await this.go(`${this.saved.url}/call`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ device: this.saved.device, ...box }), signal, credentials: 'omit' }); } catch (e) { if (signal?.aborted) throw e; this.ready = false; throw gone(); }
      if (res.status === 409 && !turn) { this.skew = (await res.json()).time - this.now(); continue; } if (res.status === 401) { this.ready = false; throw new ServiceError('companion', 'The companion no longer knows this phone. Pair again'); } if (!res.ok) throw gone(); return { res, id };
    }
  }
  async call(op, args = {}, signal) { const { res, id } = await this.#post(op, args, signal), r = await open(this.key, await res.json(), `answer/${id}`); if (r.error) throw new ServiceError(r.error.kind, r.error.message, r.error); return r.value; }
  // Several answers to one question, each one numbered and sealed.
  async stream(op, args, signal, onPart) {
    const { res, id } = await this.#post(op, args, signal), reader = res.body.getReader(), decoder = new TextDecoder(); let text = '', n = 0, ended = false; try { for (;;) { const { done, value } = await reader.read(); if (done) break; text += decoder.decode(value, { stream: true }); for (let i; (i = text.indexOf('\n')) >= 0;) { const line = text.slice(0, i); text = text.slice(i + 1); if (!line) continue; const p = await open(this.key, JSON.parse(line), `answer/${id}/${n++}`); if (p.error) throw new ServiceError(p.error.kind, p.error.message, p.error); if (p.end) { ended = true; return p; } await onPart(p); } } } finally { reader.cancel().catch(() => {}); } if (!ended) throw new ServiceError('network', 'The connection to the companion was interrupted');
  }
  async connect() { this.ready = false; if (!this.saved) return null; this.info = await this.call('hello'); this.ready = true; return this.info; }
  async send(widget, req, credential, signal) { const r = await this.call('request', { widget: widget.id, req, credential }, signal); return { status: r.status, headers: { get: k => r.headers[k.toLowerCase()] ?? null }, body: r.body }; }
  async listen(widget, req, credential, { message, end }) { const stop = new AbortController(); let first; const started = new Promise((yes, no) => { first = { yes, no }; }); this.stream('listen', { widget: widget.id, req, credential }, stop.signal, p => { if (p.open) first.yes(); else if (p.data !== undefined) message(p.data); }).then(() => { if (!stop.signal.aborted) end(); }, e => { first.no(e); if (!stop.signal.aborted) end(); }); await started; return { close: () => stop.abort() }; }
  feed(widget, feed, params, signal) { return this.call('feed', { widget, feed, params }, signal); } process(widget, name) { return this.call('process', { widget, name }); }
}
