// "My feed": mixes several sources, hides what the user does not want to see,
// and arranges the rest with recommend.js.
import { inLanguage } from './language.js';
import { fingerprint } from './recommend.js';
const list = text => String(text ?? '').split(/[,\n]/).map(x => x.trim()).filter(Boolean);
export const interests = text => [...new Set(list(text).map(x => x.toLowerCase()))].slice(0, 8);

// Whole words, so "war" does not hide "warm". Scripts without spaces match anywhere.
function matcher(words) {
  if (!words.length) return () => false;
  const parts = words.map(w => { const safe = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); return /[\u0e00-\u0eff\u3040-\u9fff]/.test(w) ? safe : `(?<![\\p{L}\\p{N}])${safe}(?:s|'s|’s)?(?![\\p{L}\\p{N}])`; });
  const pattern = new RegExp(parts.join('|'), 'iu'); return text => pattern.test(text);
}
// Sources label sensitive videos themselves. This catches some unlabelled ones.
const explicit = matcher(['nsfw', '18+', 'porn', 'porno', 'pornstar', 'xxx', 'onlyfans', 'fansly', 'nude', 'nudity', 'naked', 'sex', 'sexy', 'hentai', 'fetish', 'erotic', 'erotica', 'gore']);
export function allowed({ safe = true, hideWords = '', language = '' } = {}) {
  const hidden = matcher(list(hideWords));
  return item => { const text = `${item.title} ${item.credit}`; return !(safe && (item.sensitive || explicit(text))) && !hidden(text) && (!language || inLanguage(item, language)); };
}

// Asks a few sources at a time and takes turns between them. A slow or broken
// source does not hold up the others.
export function mixFeed(feeds, { name = 'My feed', active = 3, each = 3, grace = 1200 } = {}) {
  const sources = feeds.map(feed => ({ feed, items: [], quiet: 0, done: false, pending: null })); let turn = 0, delivered = false, failure = null;
  const ask = s => {
    s.pending ??= s.feed.more().then(found => { s.items.push(...found); s.quiet = found.length ? 0 : s.quiet + 1; if (s.quiet > 3) s.done = true; },
      error => { failure = error; if (++s.quiet > 1) s.done = true; }).finally(() => { s.pending = null; });
    return s.pending;
  };
  return {
    name,
    async more() {
      for (let round = 0; round < sources.length + 6; round++) {
        const open = sources.filter(s => s.items.length || !s.done); if (!open.length) break;
        const group = Array.from({ length: Math.min(active, open.length) }, (_, i) => open[(turn + i) % open.length]); turn += group.length;
        const waiting = group.filter(s => !s.items.length).map(ask), all = Promise.all(waiting);
        if (waiting.length === group.length) await Promise.race([all, ...group.map(s => s.pending.then(() => s.items.length ? null : all))]);
        await Promise.race([all, new Promise(resolve => setTimeout(resolve, grace))]);
        const out = []; for (let i = 0; i < each; i++) for (const s of group) if (s.items.length) out.push(s.items.shift());
        if (out.length) { delivered = true; return out; }
      }
      if (!delivered && failure) throw failure;
      return [];
    },
  };
}

export function tunedFeed(feed, { allow = () => true, arrange = null } = {}) {
  const pool = [], known = new Set(); let first = true;
  return {
    name: feed.name,
    async more() {
      // Start quickly; later calls gather a larger pool to choose from.
      const wanted = !arrange || first ? 1 : 16; let failure;
      for (let i = 0; i < 4 && pool.length < wanted; i++) {
        let found; try { found = await feed.more(); } catch (error) { failure = error; break; }
        pool.push(...found.filter(allow)); if (!found.length) break;
      }
      if (!pool.length && failure) throw failure;
      first = false;
      if (arrange) return arrange.take(pool, 6);
      // No profile: the order of the sources, without the same video twice.
      return pool.splice(0).filter(item => { const f = fingerprint(item); if (known.has(f)) return false; known.add(f); return true; });
    },
  };
}
