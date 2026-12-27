// Everything the browser remembers. It stays in this plugin's private storage on the phone.
export const DEFAULTS = Object.freeze({
  reader: null, engine: 'bing', mode: 'auto', large: false, airy: false, zoom: 400, images: true, calm: true, imageService: true,
  lines: 3, speed: 8, cursor: false, swapX: false, swapY: false, gestures: false, rawInput: true, history: true, restore: true,
  helperOn: false, helperUrl: '', helperKey: '', speechUrl: '', speechKey: '', speechModel: 'whisper-1', guide: false,
  map: Object.freeze({ wheelDown: 'scrollDown', wheelUp: 'scrollUp', press: 'press', double: 'menu', triple: 'back', long: 'exit', back: 'back', menu: 'menu', next: 'pageDown', previous: 'pageUp', headLeft: 'pageUp', headRight: 'pageDown', nod: 'press' }),
});
export function migrate(saved) {
  const out = { ...DEFAULTS, map: { ...DEFAULTS.map } }; if (!saved || typeof saved !== 'object') return out;
  for (const k of Object.keys(DEFAULTS)) if (k !== 'map' && (typeof saved[k] === typeof DEFAULTS[k] || (k === 'reader' && typeof saved[k] === 'boolean'))) out[k] = saved[k];
  for (const k of Object.keys(DEFAULTS.map)) if (typeof saved.map?.[k] === 'string') out.map[k] = saved.map[k];
  out.zoom = Math.max(240, Math.min(1200, out.zoom)); out.lines = Math.max(1, Math.min(9, out.lines)); out.speed = Math.max(1, Math.min(32, out.speed));
  return out;
}
const place = x => x && typeof x.url === 'string' && /^https?:/.test(x.url) ? { url: x.url.slice(0, 2000), title: String(x.title ?? '').slice(0, 160), at: +x.at || 0 } : null;
export class Store {
  constructor(storage, { now = () => Date.now(), delay = 400 } = {}) { Object.assign(this, { storage, now, delay, settings: migrate(), bookmarks: [], history: [], tabs: [], sites: {}, works: true }); }
  async load() {
    try {
      const [settings, library] = await Promise.all([this.storage.get('settings'), this.storage.get('library')]);
      this.settings = migrate(settings); const l = library && typeof library === 'object' ? library : {};
      this.bookmarks = (Array.isArray(l.bookmarks) ? l.bookmarks : []).map(place).filter(Boolean); this.history = (Array.isArray(l.history) ? l.history : []).map(place).filter(Boolean).slice(0, 300);
      this.tabs = (Array.isArray(l.tabs) ? l.tabs : []).map(place).filter(Boolean).slice(0, 12); this.sites = l.sites && typeof l.sites === 'object' ? l.sites : {};
    } catch { this.works = false; }
  }
  save() { clearTimeout(this.timer); this.timer = setTimeout(() => this.flush(), this.delay); }
  async flush() {
    clearTimeout(this.timer);
    try { await this.storage.set('settings', this.settings); await this.storage.set('library', { bookmarks: this.bookmarks, history: this.history, tabs: this.settings.restore ? this.tabs : [], sites: this.sites }); this.works = true; } catch { this.works = false; }
  }
  visit(url, title) { if (!this.settings.history) return; this.history = [{ url, title, at: this.now() }, ...this.history.filter(h => h.url !== url)].slice(0, 300); this.save(); }
  bookmarked(url) { return this.bookmarks.some(b => b.url === url); }
  toggleBookmark(url, title) { const had = this.bookmarked(url); this.bookmarks = had ? this.bookmarks.filter(b => b.url !== url) : [{ url, title, at: this.now() }, ...this.bookmarks]; this.save(); return !had; }
  suggest(text, limit = 3) {
    const q = text.trim().toLowerCase(); if (!q) return []; const seen = new Set(), out = [];
    for (const x of [...this.bookmarks, ...this.history]) { const short = x.url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, ''); if (short.length <= 60 && !seen.has(short) && (short.toLowerCase().startsWith(q) || x.title.toLowerCase().split(/\s+/).some(w => w.startsWith(q)))) { seen.add(short); out.push(short); if (out.length === limit) break; } }
    return out;
  }
  clear(what) { if (what === 'history' || what === 'all') this.history = []; if (what === 'all') { this.bookmarks = []; this.tabs = []; this.sites = {}; } this.save(); }
}
