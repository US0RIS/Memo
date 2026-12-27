// Client for the optional helper: a real browser on the user's own computer, for pages that
// need a sign-in, send forms or run as an app. See PhoneSDK/tools/web-browser-helper.mjs.
import { PageError } from './net.js';
export class Helper {
  constructor(settings, fetchImpl = (...a) => fetch(...a)) { Object.assign(this, { settings, fetchImpl }); }
  async #call(path, body = {}, { signal, ms = 45000 } = {}) {
    const { helperUrl, helperKey } = this.settings(); if (!helperUrl) throw new PageError('helper', 'Your computer is not set up', 'Add its address in the phone app under Settings.');
    const limit = AbortSignal.timeout(ms); let r;
    try { r = await this.fetchImpl(new URL(path, helperUrl), { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${helperKey}` }, body: JSON.stringify(body), signal: signal ? AbortSignal.any([signal, limit]) : limit }); }
    catch (e) { if (signal?.aborted) throw e; throw new PageError('helper', 'Your computer does not answer', 'Check that the helper is running and that the phone may reach it.'); }
    const out = await r.json().catch(() => ({})); if (!r.ok) throw new PageError(r.status === 401 ? 'helper-key' : out.code ?? 'helper', r.status === 401 ? 'The helper key is wrong' : out.error ?? 'Your computer reported a problem');
    return out;
  }
  check() { return this.#call('/check', {}, { ms: 5000 }); }
  load(url, { signal, isPrivate } = {}) { return this.#call('/load', { url, private: !!isPrivate, tab: this.tab }, { signal }).then(p => ({ ...p, live: true })); }
  // values: [[element number, value | boolean]]; press: element number to click, if any.
  act(values, press, { signal, isPrivate } = {}) { return this.#call('/act', { values, press, private: !!isPrivate, tab: this.tab }, { signal }).then(p => ({ ...p, live: true, via: 'helper' })); }
  clear(isPrivate) { return this.#call('/clear', { private: !!isPrivate }); }
}
