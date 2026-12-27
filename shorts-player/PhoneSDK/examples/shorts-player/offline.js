// Keeps videos on the phone, only where the source allows downloading, and
// always with their credit. Uses the web view's own database: the SDK's file
// API can only import files the user picks.
export const MB = 1e6;
export function mayDownload(item) {
  if (item.local) return { ok: false, reason: 'Already on this phone' };
  if (item.download === true) return { ok: true };
  return { ok: false, reason: item.id.startsWith('bluesky:') ? 'Bluesky does not say whether its videos may be downloaded' : 'The author or website has not allowed downloading' };
}
// Web views on iPhone do not tell which network is used.
export function network(connection = globalThis.navigator?.connection) { const t = connection?.type; return t === 'wifi' || t === 'ethernet' ? 'wifi' : t === 'cellular' ? 'cellular' : 'unknown'; }

class Database {
  constructor(name = 'shorts-player') { this.name = name; }
  open() { return this.opened ??= new Promise((resolve, reject) => { const r = indexedDB.open(this.name, 1); r.onupgradeneeded = () => { r.result.createObjectStore('info', { keyPath: 'id' }); r.result.createObjectStore('data'); }; r.onsuccess = () => resolve(r.result); r.onerror = () => { this.opened = null; reject(r.error); }; r.onblocked = () => reject(new Error('Storage is busy')); }); }
  async #run(mode, work) { const db = await this.open(); return new Promise((resolve, reject) => { const t = db.transaction(['info', 'data'], mode), out = work(t.objectStore('info'), t.objectStore('data')); t.oncomplete = () => resolve(out?.result); t.onerror = t.onabort = () => reject(t.error ?? new Error('Storage failed')); }); }
  list() { return this.#run('readonly', info => info.getAll()); }
  read(id) { return this.#run('readonly', (i, data) => data.get(id)); }
  write(info, bytes) { return this.#run('readwrite', (i, data) => { i.put(info); if (bytes) data.put(bytes, info.id); }); }
  remove(id) { return this.#run('readwrite', (i, data) => { i.delete(id); data.delete(id); }); }
}

export class Offline {
  constructor({ database = new Database(), fetchImpl = (...a) => fetch(...a), onChange = () => {}, now = Date.now, limit = 300 * MB } = {}) { Object.assign(this, { database, fetchImpl, onChange, now, limit }); this.entries = []; this.active = new Map(); this.urls = new Map(); this.ready = this.refresh(); }
  async refresh() { try { this.entries = (await this.database.list()).sort((a, b) => b.at - a.at); this.available = true; } catch (error) { this.entries = []; this.available = false; this.problem = error; } this.onChange(); }
  get used() { return this.entries.reduce((s, e) => s + e.size, 0); }
  has(id) { return this.entries.some(e => e.id === id); }
  state(item) { return this.has(item.id) ? 'saved' : this.active.has(item.id) ? 'loading' : this.failed?.get(item.id) ? 'failed' : 'none'; }

  async download(item, { captionText = '' } = {}) {
    await this.ready; if (!this.available) throw new Error('This phone does not let the app keep videos');
    const may = mayDownload(item); if (!may.ok) throw new Error(may.reason);
    if (this.has(item.id)) return; if (this.active.has(item.id)) return this.active.get(item.id).done;
    const job = { item, received: 0, total: 0, controller: new AbortController() }; this.active.set(item.id, job); (this.failed ??= new Map()).delete(item.id); this.onChange();
    job.done = this.#fetch(job, captionText).catch(error => { if (error.name !== 'AbortError') { this.failed.set(item.id, error.message); throw error; } }).finally(() => { this.active.delete(item.id); this.onChange(); });
    return job.done;
  }
  cancel(id) { this.active.get(id)?.controller.abort(); }
  async #fetch(job, captionText) {
    const { item, controller } = job; let problem = new Error('The video could not be downloaded');
    // MP4 first: iPhones cannot read the picture of a WebM file.
    for (const source of [...item.sources].sort((a, b) => /webm/.test(a.type) - /webm/.test(b.type))) {
      let response; try { response = await this.fetchImpl(source.url, { signal: controller.signal }); } catch (error) { if (error.name === 'AbortError') throw error; problem = new Error('The connection was lost'); continue; }
      if (!response.ok) { problem = new Error(`The website returned HTTP ${response.status}`); continue; }
      job.total = Number(response.headers.get('content-length')) || 0; if (job.total > this.limit) { problem = new Error('This video is larger than the storage limit'); response.body?.cancel(); continue; }
      const chunks = [], reader = response.body.getReader(); job.received = 0; let shown = 0;
      try { for (;;) { const { value, done } = await reader.read(); controller.signal.throwIfAborted(); if (done) break; chunks.push(value); job.received += value.length; if (job.received > this.limit) throw new Error('This video is larger than the storage limit'); if (this.now() - shown > 200) { shown = this.now(); this.onChange(); } } }
      catch (error) { reader.cancel().catch(() => {}); if (error.name === 'AbortError' || /limit/.test(error.message)) throw error; problem = new Error('The connection was lost'); continue; }
      if (!job.received || job.total && job.received !== job.total && !response.headers.get('content-encoding')) { problem = new Error('The download was incomplete'); continue; }
      const bytes = new Uint8Array(job.received); let at = 0; for (const c of chunks) { bytes.set(c, at); at += c.length; }
      const type = (source.type || response.headers.get('content-type') || 'video/mp4').split(';')[0];
      await this.makeRoom(bytes.length); controller.signal.throwIfAborted(); const { id, title, credit, page, duration, creator, languages } = item;
      const info = { id, size: bytes.length, type, at: this.now(), played: this.now(), item: { id, title, credit, page, duration, creator, languages, captionText } };
      try { await this.database.write(info, bytes.buffer); } catch (error) { throw new Error(error?.name === 'QuotaExceededError' ? 'The phone is out of space for this app' : 'The video could not be saved'); }
      await this.refresh(); return;
    }
    throw problem;
  }
  // Removes what was not played for the longest time.
  async makeRoom(bytes = 0) { for (const e of [...this.entries].sort((a, b) => a.played - b.played)) { if (this.used + bytes <= this.limit) break; await this.remove(e.id); } }
  async setLimit(bytes) { this.limit = bytes; await this.ready; await this.makeRoom(); }
  async remove(id) { this.release(id); await this.database.remove(id); await this.refresh(); }
  async clear() { for (const e of [...this.entries]) await this.remove(e.id); }
  // Watched, not only loaded ahead: decides what is deleted first.
  touch(id) { const e = this.entries.find(x => x.id === id); if (e) { e.played = this.now(); void this.database.write(e).catch(() => {}); } }
  release(id) { const u = this.urls.get(id); if (u) { URL.revokeObjectURL(u); this.urls.delete(id); } }
  // Videos are opened one page at a time, so memory holds only a few.
  // first: the video to begin with.
  feed(first) {
    const at = Math.max(0, this.entries.findIndex(e => e.id === first)), queue = [...this.entries.slice(at), ...this.entries.slice(0, at)];
    return { name: 'Offline videos', more: async () => {
      const out = [];
      for (const e of queue.splice(0, 3)) try {
        const bytes = await this.database.read(e.id); if (!bytes) continue; this.release(e.id); const url = URL.createObjectURL(new Blob([bytes], { type: e.type })); this.urls.set(e.id, url);
        while (this.urls.size > 8) this.release(this.urls.keys().next().value);
        out.push({ ...e.item, local: true, sources: [{ url, type: e.type }] });
      } catch { /* a damaged entry is skipped */ }
      return out;
    } };
  }
}
