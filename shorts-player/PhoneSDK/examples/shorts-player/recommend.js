// Learns on this phone what someone likes, and arranges a feed from it.
// What people say counts more than what they happen to watch, every fourth
// video ignores the profile, and neighbours should differ from each other.
import { base } from './language.js';
const letters = /[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu;
const COMMON = new Set('about after again also because been before being between could does doing down each even ever every from have here into just like made make more most much only other over really some such than that their them then there these they thing this those through video videos very want were what when where which while will with would your youre short shorts reels https www com'.split(' '));
export const creatorKey = item => item.creator?.key ?? `${item.id.split(':')[0]}:${item.credit.split(' · ')[0]}`;
export const creatorName = item => item.creator?.name ?? item.credit.split(' · ')[0];
export const words = item => [...new Set((item.title.toLowerCase().match(letters) ?? []).filter(w => w.length > 2 && !COMMON.has(w)))].slice(0, 12);
const sourceOf = item => item.id.split(':')[0];
const lengthOf = item => !item.duration ? 'unknown' : item.duration < 15 ? 'very short' : item.duration < 45 ? 'short' : 'longer';

export class Taste {
  constructor(saved = {}) { this.weights = new Map(Object.entries(saved ?? {}).filter(([, v]) => Number.isFinite(v))); }
  #traits(item) {
    const language = (item.languages ?? []).map(base).find(l => l && l !== 'zxx' && l !== 'und');
    return [[`by ${creatorKey(item)}`, 1], [`from ${sourceOf(item)}`, 0.3], [`long ${lengthOf(item)}`, 0.2], ...(language ? [[`in ${language}`, 0.2]] : []), ...words(item).map(w => [`# ${w}`, 0.6])];
  }
  #add(item, opinion) {
    for (const [k, v] of this.weights) this.weights.set(k, v * 0.99);
    for (const [trait, weight] of this.#traits(item)) this.weights.set(trait, Math.max(-3, Math.min(3, (this.weights.get(trait) ?? 0) + opinion * weight * 0.5)));
    if (this.weights.size > 400) this.weights = new Map([...this.weights].sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0, 300));
  }
  // Watched to the end or for 20 seconds: liked. Gone within 3 seconds: not.
  learn(item, seconds, duration) {
    const part = seconds / Math.min(20, duration > 0 ? duration * 0.85 : 20);
    this.#add(item, part >= 1 ? 1 : seconds < 3 ? -1 : part < 0.35 ? -0.4 : part * 0.6);
  }
  // like, dislike, hide ("not interested"), save, again (played once more).
  react(item, what) { this.#add(item, { like: 3, save: 2, again: 1, follow: 2, dislike: -3, hide: -3, unlike: -3 }[what] ?? 0); }
  score(item) {
    const list = this.#traits(item), about = list.filter(([t]) => t[0] === '#'), sum = l => l.reduce((s, [t]) => s + (this.weights.get(t) ?? 0), 0);
    // A long title must not outweigh everything else.
    return sum(list.filter(([t]) => t[0] !== '#')) + sum(about) / Math.max(1, Math.sqrt(about.length / 3));
  }
  // The strongest reason in plain words, for "Why this video".
  reason(item) {
    const [trait, value] = this.#traits(item).map(([t]) => [t, this.weights.get(t) ?? 0]).reduce((a, b) => b[1] > a[1] ? b : a);
    if (value < 0.4) return ''; const what = trait.slice(trait.indexOf(' ') + 1);
    return trait[0] === '#' ? `You watch videos about “${what}”` : trait.startsWith('by') ? `You like videos by ${creatorName(item)}` : trait.startsWith('from') ? 'You often watch videos from this source' : trait.startsWith('long') ? 'You like videos of this length' : 'It is in a language you watch';
  }
  toJSON() { return Object.fromEntries([...this.weights].filter(([, v]) => Math.abs(v) > 0.05).map(([k, v]) => [k, Math.round(v * 100) / 100])); }
}

// Same video found twice: on two sources, or reposted under the same title.
export const fingerprint = item => { const t = words(item).slice(0, 8).sort().join(' '); return t.length > 11 ? `${t}|${Math.round(item.duration ?? 0)}` : item.id; };

export class Recommender {
  constructor({ taste = null, seen = () => 0, follows = () => false, now = Date.now } = {}) { Object.assign(this, { taste, seen, follows, now }); this.recent = []; this.count = 0; this.known = new Set(); }
  fresh(item) { return !this.known.has(item.id) && !this.known.has(fingerprint(item)); }
  #similar(item) {
    let penalty = 0; const about = new Set(words(item));
    this.recent.forEach((r, i) => { const near = 1 - i / 8; if (creatorKey(r) === creatorKey(item)) penalty += 1.6 * near; if (sourceOf(r) === sourceOf(item)) penalty += 0.25 * near; const same = words(r).filter(w => about.has(w)).length; penalty += Math.min(1, same * 0.35) * near; });
    return penalty;
  }
  #value(item) {
    const age = item.published ? (this.now() - Date.parse(item.published)) / 864e5 : NaN, fresh = age >= 0 ? 0.6 * Math.exp(-age / 10) : 0;
    return (this.taste?.score(item) ?? 0) + (this.follows(item) ? 1.5 : 0) + fresh - this.seen(item) - this.#similar(item);
  }
  // Takes the best of the pool. pool is changed: what is taken leaves it.
  take(pool, count) {
    const out = [];
    while (out.length < count && pool.length) {
      const explore = this.count++ % 4 === 3; let best = 0, top = -Infinity;
      // Exploring: the order of the source, but still nothing repetitive.
      pool.forEach((item, i) => { const v = explore ? -this.#similar(item) - this.seen(item) : this.#value(item); if (v > top + 1e-9) { top = v; best = i; } });
      const [item] = pool.splice(best, 1); if (!this.fresh(item)) continue;
      const why = this.follows(item) ? `You follow ${creatorName(item)}` : explore ? 'Something different, to keep the feed varied' : this.taste?.reason(item) || (Date.parse(item.published) > this.now() - 3 * 864e5 ? 'New this week' : 'Popular on its source');
      this.known.add(item.id); this.known.add(fingerprint(item)); this.recent.unshift(item); this.recent.length = Math.min(8, this.recent.length); out.push({ ...item, why });
    }
    return out;
  }
}
