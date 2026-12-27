// What someone keeps: likes, saved videos, history, people and own feeds.
// Everything is in the plugin's storage on this phone.
import { creatorKey, creatorName } from './recommend.js';
export const VERSION = 1, LIMIT = { history: 150, saved: 300, liked: 300, hidden: 500, feeds: 20 };
const empty = () => ({ version: VERSION, liked: [], saved: [], history: [], hidden: [], follows: {}, blocked: {}, feeds: [] });
const slim = ({ id, title, credit, page, duration, sources, creator, captions, captionList, languages, download, sensitive }) => ({ id, title, credit, page, duration, sources, creator, captions, captionList, languages, download, ...(sensitive ? { sensitive } : {}) });
const list = v => Array.isArray(v) ? v : [], record = v => v && typeof v === 'object' && !Array.isArray(v) ? v : {};
const valid = x => typeof x?.id === 'string' && typeof x.title === 'string' && typeof x.credit === 'string' && Array.isArray(x.sources) && x.sources.every(s => typeof s?.url === 'string');

export class Library {
  constructor(saved, { onChange = () => {}, now = Date.now } = {}) { this.onChange = onChange; this.now = now; this.load(saved); }
  // Accepts anything: a damaged or older record must not stop the app.
  load(saved) {
    const s = record(saved), d = this.data = empty();
    for (const k of ['liked', 'saved']) d[k] = list(s[k]).filter(valid).slice(0, LIMIT[k]);
    d.history = list(s.history).filter(h => valid(h?.item) && Number.isFinite(h.at)).slice(0, LIMIT.history); d.hidden = list(s.hidden).filter(x => typeof x === 'string').slice(0, LIMIT.hidden);
    for (const k of ['follows', 'blocked']) d[k] = Object.fromEntries(Object.entries(record(s[k])).filter(([, v]) => typeof v === 'string'));
    d.feeds = list(s.feeds).filter(f => typeof f?.id === 'string' && typeof f.name === 'string').slice(0, LIMIT.feeds);
  }
  toJSON() { return this.data; }
  #changed() { this.onChange(this.data); }
  #has(k, item) { return this.data[k].some(x => x.id === item.id); }
  #toggle(k, item, on = !this.#has(k, item)) { this.data[k] = this.data[k].filter(x => x.id !== item.id); if (on) { this.data[k].unshift(slim(item)); this.data[k].length = Math.min(LIMIT[k], this.data[k].length); } this.#changed(); return on; }
  isLiked(item) { return this.#has('liked', item); }
  isSaved(item) { return this.#has('saved', item); }
  like(item, on) { return this.#toggle('liked', item, on); }
  save(item, on) { return this.#toggle('saved', item, on); }
  hide(item) { this.data.hidden = [item.id, ...this.data.hidden.filter(x => x !== item.id)].slice(0, LIMIT.hidden); this.data.liked = this.data.liked.filter(x => x.id !== item.id); this.#changed(); }
  follows(item) { return creatorKey(item) in this.data.follows; }
  follow(item, on = !this.follows(item)) { const k = creatorKey(item); if (on) { this.data.follows[k] = creatorName(item); delete this.data.blocked[k]; } else delete this.data.follows[k]; this.#changed(); return on; }
  unfollow(key) { delete this.data.follows[key]; this.#changed(); }
  block(item) { const k = creatorKey(item); this.data.blocked[k] = creatorName(item); delete this.data.follows[k]; this.#changed(); }
  unblock(key) { delete this.data.blocked[key]; this.#changed(); }
  watched(item, seconds, duration) {
    const old = this.data.history.find(h => h.item.id === item.id), part = duration > 0 ? Math.min(1, seconds / duration) : 0;
    this.data.history = [{ item: slim(item), at: this.now(), part: Math.round(Math.max(part, old?.part ?? 0) * 100) / 100, times: (old?.times ?? 0) + 1 }, ...this.data.history.filter(h => h !== old)].slice(0, LIMIT.history); this.#changed(); return !!old;
  }
  forget(id) { this.data.history = this.data.history.filter(h => h.item.id !== id); this.#changed(); }
  clearHistory() { this.data.history = []; this.#changed(); }
  // How much a video was seen lately, as a penalty for recommending it again.
  seen(item) { const h = this.data.history.find(x => x.item.id === item.id); return h ? 2 + 2 * Math.exp(-(this.now() - h.at) / 6048e5) : 0; }
  allows(item) { return !this.data.hidden.includes(item.id) && !(creatorKey(item) in this.data.blocked); }
  addFeed(feed) { const f = { ...feed, id: feed.id ?? `feed-${this.now().toString(36)}`, name: String(feed.name).trim().slice(0, 40) || 'My feed' }; this.data.feeds = [...this.data.feeds.filter(x => x.id !== f.id), f].slice(-LIMIT.feeds); this.#changed(); return f; }
  removeFeed(id) { this.data.feeds = this.data.feeds.filter(f => f.id !== id); this.#changed(); }
}
// Plays a kept list like any other feed.
export function listFeed(name, items) { let done = false; return { name, async more() { if (done) return []; done = true; return items; } }; }
