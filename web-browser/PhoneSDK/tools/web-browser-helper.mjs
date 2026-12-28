// Optional helper for Source Web Browser: opens pages in a real Chrome on this computer, with its own
// separate profile, so that sign-ins, forms and web apps work on the glasses.
// Usage: node web-browser-helper.mjs [--port 8787] [--show] [--host 127.0.0.1]
// It listens only on this computer unless --host says otherwise, and every request needs the key it prints.
import { spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isPrivateHost } from '../examples/web-browser/net.js';
const PLACES = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium', '/usr/bin/google-chrome', '/usr/bin/chromium', 'C:/Program Files/Google/Chrome/Application/chrome.exe'];
const problem = (code, error, status = 502) => Object.assign(new Error(error), { code, status });

// Runs inside the page. Numbers everything usable, keeps typed values, leaves out scripts and passwords.
function snapshot() {
  let n = 0; const usable = document.querySelectorAll('a[href],button,input,select,textarea,summary,[role=button],[role=tab],[role=menuitem]');
  for (const e of usable) e.setAttribute('data-h', n++);
  for (const e of document.body?.querySelectorAll('*') ?? []) { const s = getComputedStyle(e); if (s.display === 'none' || s.visibility === 'hidden') e.setAttribute('data-gone', ''); else e.removeAttribute('data-gone'); }
  const copy = document.documentElement.cloneNode(true), own = [...document.querySelectorAll('input,select,textarea')], twin = [...copy.querySelectorAll('input,select,textarea')];
  own.forEach((e, i) => { const t = twin[i]; if (e.type === 'password') { t.removeAttribute('value'); return; } if (/^(checkbox|radio)$/.test(e.type)) t.toggleAttribute('checked', e.checked); else if (e.localName === 'select') [...e.options].forEach((o, k) => t.options[k]?.toggleAttribute('selected', o.selected)); else if (e.localName === 'textarea') t.textContent = e.value; else t.setAttribute('value', e.value); });
  for (const e of copy.querySelectorAll('script,noscript,template')) e.remove(); for (const e of copy.querySelectorAll('[data-gone]')) e.setAttribute('hidden', '');
  let css = ''; for (const s of document.styleSheets) if (!s.href) try { if (!s.ownerNode?.textContent?.trim()) for (const r of s.cssRules) css += r.cssText; } catch { /* another site's styles */ }
  if (css) { const e = document.createElement('style'); e.textContent = css; copy.querySelector('head')?.append(e); }
  return { url: location.href, html: `<!doctype html>${copy.outerHTML}` };
}
function perform(values, press) {
  const at = n => document.querySelector(`[data-h="${n}"]`), tell = (e, t) => e.dispatchEvent(new Event(t, { bubbles: true }));
  for (const [n, v] of values) { const e = at(n); if (!e || e.type === 'file') continue; if (typeof v === 'boolean') { if (e.checked !== v) e.click(); continue; } if (e.value === v || (e.type === 'password' && !v)) continue; const p = Object.getPrototypeOf(e), set = Object.getOwnPropertyDescriptor(p, 'value')?.set; e.focus(); if (set) set.call(e, v); else e.value = v; tell(e, 'input'); tell(e, 'change'); }
  const e = press == null ? null : at(press); if (e) e.click(); return !!e;
}

export class Chrome {
  constructor({ path = process.env.CHROMIUM_EXECUTABLE || PLACES.find(existsSync), profile, show = false, allowPrivate = false } = {}) {
    if (!path) throw new Error('Google Chrome was not found. Set CHROMIUM_EXECUTABLE to its path.'); Object.assign(this, { allowPrivate, next: 1, waiting: new Map(), sessions: new Map(), pages: new Map(), rest: '' });
    this.process = spawn(path, ['--remote-debugging-pipe', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-background-networking', ...(show ? [] : ['--headless=new']), '--window-size=430,900', 'about:blank'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
    this.process.stdio[4].setEncoding('utf8').on('data', d => { const all = (this.rest + d).split('\0'); this.rest = all.pop(); for (const m of all) this.#message(JSON.parse(m)); }); this.process.stdio[3].on('error', () => {});
    this.process.on('exit', () => { this.gone = true; for (const w of this.waiting.values()) w.no(problem('helper', 'Chrome was closed')); });
  }
  #message(m) { if (m.id) { const w = this.waiting.get(m.id); this.waiting.delete(m.id); if (m.error) w?.no(new Error(m.error.message)); else w?.ok(m.result); return; } this.sessions.get(m.sessionId)?.(m.method, m.params); }
  send(method, params = {}, sessionId) { if (this.gone) return Promise.reject(problem('helper', 'Chrome was closed')); const id = this.next++; return new Promise((ok, no) => { this.waiting.set(id, { ok, no }); this.process.stdio[3].write(`${JSON.stringify({ id, method, params, sessionId })}\0`); }); }
  async #page(isPrivate) {
    const kept = this.pages.get(isPrivate); if (kept) return kept; const browserContextId = isPrivate ? (await this.send('Target.createBrowserContext')).browserContextId : undefined;
    const { targetId } = await this.send('Target.createTarget', { url: 'about:blank', browserContextId }), { sessionId } = await this.send('Target.attachToTarget', { targetId, flatten: true }), p = { sessionId, targetId, browserContextId, busy: new Set(), at: 0 };
    this.sessions.set(sessionId, (method, x) => {
      p.at = Date.now(); if (method === 'Network.requestWillBeSent' && !['Ping', 'EventSource', 'WebSocket', 'Media'].includes(x.type)) p.busy.add(x.requestId); if (/^Network\.loading(Finished|Failed)$/.test(method)) p.busy.delete(x.requestId);
      if (method === 'Page.loadEventFired') p.loaded = true; if (method === 'Page.frameStartedLoading') { p.loaded = false; } if (method === 'Page.javascriptDialogOpening') this.send('Page.handleJavaScriptDialog', { accept: false }, sessionId).catch(() => {});
    });
    await Promise.all(['Page.enable', 'Network.enable', 'Runtime.enable'].map(m => this.send(m, {}, sessionId))); await this.send('Browser.setDownloadBehavior', { behavior: 'deny', browserContextId }).catch(() => {}); this.pages.set(isPrivate, p); return p;
  }
  async #quiet(p, ms) { const end = Date.now() + ms; await new Promise(r => setTimeout(r, 250)); while (Date.now() < end && !(p.loaded !== false && (p.busy.size === 0 || Date.now() - p.at > 1500) && Date.now() - p.at > 350)) await new Promise(r => setTimeout(r, 60)); }
  async #run(p, fn, ...args) { const { result, exceptionDetails } = await this.send('Runtime.evaluate', { expression: `(${fn})(...${JSON.stringify(args)})`, returnByValue: true }, p.sessionId); if (exceptionDetails) throw problem('failed', 'The page could not be read'); return result.value; }
  #allowed(url) { let u; try { u = new URL(url); } catch { throw problem('address', 'That address is not valid', 400); } if (!/^https?:$/.test(u.protocol)) throw problem('address', 'Only web addresses can be opened', 400); if (!this.allowPrivate && isPrivateHost(u.hostname)) throw problem('local', 'Addresses on a private network are not opened', 403); }
  async #read(p) { const out = await this.#run(p, snapshot); this.#allowed(out.url); return out; }
  async load(url, isPrivate) {
    this.#allowed(url); const p = await this.#page(!!isPrivate); p.busy.clear(); p.loaded = false; const { errorText } = await this.send('Page.navigate', { url }, p.sessionId);
    if (errorText && errorText !== 'net::ERR_ABORTED') throw problem('failed', /CERT|SSL/.test(errorText) ? 'The connection to this site is not secure, so it was not opened' : /NAME_NOT_RESOLVED/.test(errorText) ? 'This site was not found' : `Chrome reported ${errorText}`);
    await this.#quiet(p, 12000); return this.#read(p);
  }
  async act(values, press, isPrivate) { const p = this.pages.get(!!isPrivate); if (!p) throw problem('missing', 'Open the page again first', 409); p.at = Date.now(); await this.#run(p, perform, values, press ?? null); await this.#quiet(p, 12000); return this.#read(p); }
  async clear(isPrivate) { const p = this.pages.get(!!isPrivate); if (isPrivate) { if (p) { this.pages.delete(true); await this.send('Target.disposeBrowserContext', { browserContextId: p.browserContextId }); } return; } const q = p ?? await this.#page(false); await this.send('Network.clearBrowserCookies', {}, q.sessionId); await this.send('Network.clearBrowserCache', {}, q.sessionId); }
  close() { this.process.kill(); }
}
export function serve(chrome, { key, port = 8787, host = '127.0.0.1' }) {
  const right = given => { const a = Buffer.from(given), b = Buffer.from(`Bearer ${key}`); return a.length === b.length && timingSafeEqual(a, b); }; let queue = Promise.resolve();
  const server = createServer(async (q, r) => {
    const head = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, content-type', 'Access-Control-Allow-Private-Network': 'true', 'Cache-Control': 'no-store', 'Content-Type': 'application/json' }, reply = (status, body) => { r.writeHead(status, head); r.end(JSON.stringify(body)); };
    if (q.method === 'OPTIONS') return reply(200, {}); if (q.method !== 'POST') return reply(405, { error: 'Not allowed' }); if (!right(q.headers.authorization ?? '')) return reply(401, { error: 'Wrong key' });
    let text = ''; for await (const c of q) { text += c; if (text.length > 1e6) return reply(413, { error: 'Too large' }); }
    try {
      const b = JSON.parse(text || '{}'), jobs = { '/check': async () => ({ browser: (await chrome.send('Browser.getVersion')).product }), '/load': () => chrome.load(String(b.url), b.private), '/act': () => chrome.act(Array.isArray(b.values) ? b.values : [], b.press, b.private), '/clear': async () => { await chrome.clear(b.private); return {}; } }, job = jobs[q.url];
      if (!job) return reply(404, { error: 'Unknown request' }); reply(200, await (queue = queue.catch(() => {}).then(job)));
    } catch (e) { reply(e.status ?? 500, { code: e.code, error: e.message }); }
  });
  return new Promise(ok => server.listen(port, host, () => ok(server)));
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : process.argv[i + 1]; }, folder = join(homedir(), '.memomind-web-browser'), file = join(folder, 'key'); mkdirSync(folder, { recursive: true, mode: 0o700 });
  if (!existsSync(file)) { writeFileSync(file, randomBytes(18).toString('base64url'), { mode: 0o600 }); chmodSync(file, 0o600); }
  const key = readFileSync(file, 'utf8').trim(), port = +arg('port', 8787), host = arg('host', '127.0.0.1'), chrome = new Chrome({ profile: join(folder, 'chrome'), show: process.argv.includes('--show') }); await serve(chrome, { key, port, host });
  console.log(`Ready. In the phone app, open Settings and enter under "Your own computer":\n  Address  http://${host}:${port}\n  Key      ${key}`); if (host !== '127.0.0.1') console.log('Other devices can reach this address, and the connection is not encrypted. Use it only on a network you trust.');
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { chrome.close(); process.exit(); });
}
