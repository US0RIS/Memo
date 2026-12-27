// Gets the HTML of a page by a route that the site and the phone's web view allow:
// 1. directly, for sites that allow other pages to read them, and their public APIs
// 2. the user's own helper, a real browser on their computer (optional)
// 3. a public reader service, if the user agreed to it
// Nothing here gets around a refusal: a blocked page is reported as blocked.
import { escape, news, youtubeHome, youtubePage } from './sites.js';
const READER = 'https://r.jina.ai/';
export class PageError extends Error { constructor(code, message, detail = '') { super(message); this.code = code; this.detail = detail; } }

export const SEARCH = {
  bing: { name: 'Bing', url: q => `https://www.bing.com/search?q=${encodeURIComponent(q)}` },
  wikipedia: { name: 'Wikipedia', url: q => `https://en.wikipedia.org/w/index.php?title=Special:Search&fulltext=1&search=${encodeURIComponent(q)}` },
};
// What was typed: an address if it looks like one, otherwise a search.
export function resolveInput(text, engine = 'bing') {
  const t = String(text ?? '').trim(); if (!t) return null;
  if (/^about:(home|blank)$/i.test(t)) return t.toLowerCase();
  if (/^https?:\/\//i.test(t)) { try { return new URL(t).href; } catch { return null; } }
  if (!/\s/.test(t) && /^(localhost|\d{1,3}(\.\d{1,3}){3}|([a-z0-9-]+\.)+[a-z]{2,})(:\d+)?([/?#].*)?$/i.test(t)) { try { return new URL(`https://${t}`).href; } catch { /* a search */ } }
  return (SEARCH[engine] ?? SEARCH.bing).url(t);
}
export const hostOf = url => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; } };
export const isPrivateHost = host => /^(localhost|.*\.local|.*\.internal|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|\[)/i.test(host) || !host.includes('.');

// Sites whose own public API may be read directly. Each returns null if the address is not theirs.
const DIRECT = [
  async (u, get) => {
    const m = /^([a-z-]+)\.(?:m\.)?wikipedia\.org$/.exec(u.hostname); if (!m) return null;
    const base = `https://${m[1]}.wikipedia.org`, q = u.searchParams.get('search');
    if (q && /Special:Search|^\/w\/index\.php/.test(u.pathname + (u.searchParams.get('title') ?? ''))) {
      const { pages } = await (await get(`${base}/w/rest.php/v1/search/page?limit=20&q=${encodeURIComponent(q)}`)).json();
      return `<title>${escape(q)} - Wikipedia search</title><main data-list><h1>${escape(q)}</h1>${pages.map(p => `<h2><a href="${base}/wiki/${encodeURIComponent(p.key)}">${escape(p.title)}</a></h2><p>${escape(p.description ?? '')}</p>`).join('') || '<p>No results</p>'}</main>`;
    }
    const title = /^\/wiki\/([^/].*)$/.exec(u.pathname)?.[1]; if (!title || /^(Special|Spezial):/i.test(title)) return null;
    const html = await (await get(`${base}/api/rest_v1/page/html/${encodeURIComponent(decodeURIComponent(title))}`)).text();
    return html.replace(/href="\.\//g, `href="${base}/wiki/`).replace(/<body/, `<body data-article data-title="${escape(decodeURIComponent(title).replace(/_/g, ' '))}"`);
  },
  async (u, get) => {
    const m = u.hostname === 'github.com' && /^\/([\w.-]+)\/([\w.-]+)\/?$/.exec(u.pathname); if (!m || /^(topics|orgs|features|settings|marketplace|sponsors|collections|login|search)$/.test(m[1])) return null;
    const api = `https://api.github.com/repos/${m[1]}/${m[2]}`, repo = await (await get(api)).json();
    let readme = ''; try { readme = await (await get(`${api}/readme`, { Accept: 'application/vnd.github.html' })).text(); } catch { /* none */ }
    const at = `https://github.com/${m[1]}/${m[2]}`;
    return `<title>${escape(repo.full_name)}</title><body data-article data-title="${escape(repo.full_name)}"><p>${escape(repo.description ?? '')}</p><p>${repo.stargazers_count} stars, ${repo.forks_count} forks, ${escape(repo.language ?? 'no main language')}</p><p><a href="${at}/issues">Issues</a> <a href="${at}/releases">Releases</a> <a href="${at}/commits">Commits</a></p>${readme}</body>`;
  },
  news,
  async u => youtubeHome(u),
];
const REFUSED = /you've been blocked|access denied|attention required|verify you are (a )?human|complete the following challenge|enable javascript and cookies to continue|unusual traffic|are you a robot|checking your browser|just a moment\.\.\.|performing security verification|please enable (js|javascript) and disable any ad ?blocker/i;
// A short page that only asks to prove something is a refusal, not the page.
export function isRefusal(html) {
  const text = String(html ?? '').replace(/<(script|style|noscript)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  // Some checks show no words at all, only their own script.
  return text.length < 2500 && REFUSED.test(text) || text.trim().length < 60 && /awsWafCookieDomainList|captcha-delivery\.com|\/cdn-cgi\/challenge-platform\//.test(html);
}

export class Network {
  constructor({ fetchImpl = (...a) => fetch(...a), settings = () => ({}), now = () => Date.now(), helper = null } = {}) { Object.assign(this, { fetchImpl, settings, now, helper, cache: new Map(), noDirect: new Set(), used: [] }); }
  forget() { this.cache.clear(); this.noDirect.clear(); }
  async #get(url, { headers = {}, signal, ms = 20000 } = {}) {
    const limit = AbortSignal.timeout(ms), r = await this.fetchImpl(url, { headers, credentials: 'omit', referrerPolicy: 'no-referrer', signal: signal ? AbortSignal.any([signal, limit]) : limit });
    if (!r.ok) throw Object.assign(new Error(`status ${r.status}`), { status: r.status, response: r });
    return r;
  }
  // Returns { url, html, via }.
  async load(address, { signal, reload = false, isPrivate = false } = {}) {
    let u; try { u = new URL(address); } catch { throw new PageError('address', 'That address is not valid'); }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new PageError('address', 'Only web addresses can be opened');
    if (u.username || u.password) throw new PageError('address', 'Addresses with a password in them are not opened');
    const local = isPrivateHost(u.hostname), set = this.settings(), key = u.href.split('#')[0], kept = this.cache.get(key);
    if (kept && !reload && this.now() - kept.at < 10 * 60e3) return { ...kept.page, cached: true };
    const keep = page => { if (!isPrivate) { this.cache.set(key, { at: this.now(), page }); while (this.cache.size > 12) this.cache.delete(this.cache.keys().next().value); } return page; };
    let turnedAway = null;
    if (set.helperOn && this.helper) {
      const page = await this.helper.load(u.href, { signal, isPrivate }); if (!isRefusal(page.html)) return { ...page, via: 'helper' };
      turnedAway = new PageError('refused', `${hostOf(u.href)} blocked your computer's browser`, 'You can open it on the phone.');
    }
    for (const site of DIRECT) {
      try { const html = await site(u, (x, headers) => this.#get(x, { headers, signal })); if (html) return keep({ url: u.href, html, via: 'direct' }); }
      catch (e) { if (signal?.aborted) throw e; if (e.status === 404) throw new PageError('missing', 'This page does not exist'); }
    }
    if (turnedAway) throw turnedAway; // never tried again by another route
    if (u.protocol === 'https:' && !this.noDirect.has(u.host)) {
      try { const r = await this.#get(u.href, { signal, ms: 6000 }); if (/html|text\/plain/.test(r.headers.get('content-type') ?? '')) { const html = await r.text(); if (isRefusal(html)) throw new PageError('refused', `${hostOf(u.href)} blocked this browser`, 'You can open it on the phone.'); return keep({ url: r.url || u.href, html, via: 'direct' }); } }
      catch (e) {
        if (signal?.aborted || e instanceof PageError) throw e;
        // The site itself answered: that answer stands, and the address goes nowhere else.
        if (e.status === 404 || e.status === 410) throw new PageError('missing', 'This page does not exist');
        if (e.status) throw new PageError('failed', `${hostOf(u.href)} could not be loaded`, `The site answered with code ${e.status}.`);
        this.noDirect.add(u.host);
      }
    }
    if (local) throw new PageError('local', 'This address is on a private network', 'Private addresses are never sent to the reader service.');
    if (!set.reader) throw new PageError('reader-off', 'This site needs the reader service', 'Turn it on in the phone app under Settings, or connect your own computer.');
    return keep(await this.#read(u, { signal, reload: reload || isPrivate }));
  }
  async #read(u, { signal, reload }) {
    this.used = this.used.filter(t => this.now() - t < 60e3);
    if (this.used.length >= 19) throw new PageError('limit', 'Too many pages in a minute', `The free reader service allows 20 a minute. Try again in ${Math.ceil((60e3 - (this.now() - this.used[0])) / 1000)} seconds.`);
    this.used.push(this.now());
    const headers = { 'X-Respond-With': 'html', ...(reload ? { 'X-No-Cache': 'true' } : {}) }; let html;
    try { html = await (await this.#get(READER + u.href.split('#')[0], { headers, signal, ms: 40000 })).text(); }
    catch (e) {
      if (signal?.aborted) throw e;
      if (e.status === 429) throw new PageError('limit', 'Too many pages in a minute', 'The free reader service allows 20 a minute.');
      if (e.status === 403 || e.status === 451) throw new PageError('refused', `${hostOf(u.href)} does not allow the reader service`, 'You can open it on the phone, or through your own computer.');
      if (e.status) throw new PageError('failed', `${hostOf(u.href)} could not be loaded`, `The reader service answered with code ${e.status}.`);
      throw new PageError('network', e.name === 'TimeoutError' ? 'The page took too long' : 'No connection', 'Check that the phone is online.');
    }
    if (isRefusal(html)) throw new PageError('refused', `${hostOf(u.href)} blocked the reader service`, 'You can open it on the phone, or through your own computer.');
    return { url: u.href, html: youtubePage(u.href, html) ?? html, via: 'reader' };
  }
}
