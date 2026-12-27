// Captions from subtitle files that the video's own source provides, or from a
// transcription service the user has set up. The phone's web view offers no
// speech recognition for a playing video, so nothing is recognised locally.
import { base } from './language.js';

const seconds = text => { const p = text.trim().replace(',', '.').split(':').map(Number); return p.some(Number.isNaN) || p.length < 2 || p.length > 3 ? NaN : p.reduce((a, b) => a * 60 + b, 0); };
const stamp = t => `${String(Math.floor(t / 3600)).padStart(2, '0')}:${String(Math.floor(t / 60) % 60).padStart(2, '0')}:${(t % 60).toFixed(3).padStart(6, '0')}`;
const clean = text => text.replace(/<[^>]*>/g, '').replace(/\{\\[^}]*\}/g, '').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&(lrm|rlm);/g, '').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
// WebVTT and SRT.
export function parseCaptions(text) {
  const cues = [];
  for (const block of String(text ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split(/\n\s*\n/)) {
    const lines = block.split('\n'), at = lines.findIndex(l => l.includes('-->')); if (at < 0 || at > 1) continue;
    const [a, b] = lines[at].split('-->'), start = seconds(a), end = seconds(b.trim().split(/\s/)[0]), words = clean(lines.slice(at + 1).join(' '));
    if (words && end > start) cues.push({ start, end, text: words });
    if (cues.length >= 5000) break;
  }
  cues.sort((a, b) => a.start - b.start);
  // Rolling captions repeat the line before: keep only what is new.
  return cues.filter((c, i) => { const p = cues[i - 1]; if (p && c.text === p.text && c.start - p.end < 0.3) { p.end = Math.max(p.end, c.end); cues[i] = p; return false; } return true; });
}
// Long cues become pages that fit the space on the glasses, timed by length.
export function pages(cues, room) {
  return cues.flatMap(c => {
    if (c.text.length <= room) return [c];
    const parts = []; let line = '';
    for (const word of c.text.split(' ').flatMap(w => w.length > room ? w.match(new RegExp(`.{1,${room}}`, 'gu')) : [w])) { if (line && line.length + 1 + word.length > room) { parts.push(line); line = word; } else line += (line ? ' ' : '') + word; }
    if (line) parts.push(line);
    const all = parts.reduce((s, p) => s + p.length, 0); let start = c.start;
    return parts.map(text => { const end = start + (c.end - c.start) * text.length / all, page = { start, end, text }; start = end; return page; });
  });
}
export function cueAt(cues, time) {
  let a = 0, b = cues.length - 1, found = null;
  while (a <= b) { const m = (a + b) >> 1; if (cues[m].start <= time) { found = cues[m]; a = m + 1; } else b = m - 1; }
  return found && time < found.end ? found : null;
}
// Written by a person before generated ones, in the wanted language, else none.
export function pickTrack(tracks, language) {
  const fits = (tracks ?? []).filter(t => /^https:/.test(t.url) && (!language || base(t.language) === language));
  return fits.sort((a, b) => !!a.automatic - !!b.automatic)[0] ?? null;
}

const MAX_UPLOAD = 25e6; // the usual limit of such services
// Any service with the common "audio/transcriptions" interface, including one
// on the user's own computer. Videos are sent only when the user has set it up.
export async function transcribe(item, { url, key = '', model = 'whisper-1', language = '' }, { fetchImpl = (...a) => fetch(...a), signal } = {}) {
  const address = new URL(url); if (address.protocol !== 'https:' && !/^(localhost|127\.|\[::1\])/.test(address.host)) throw new Error('The transcription address must start with https://');
  let blob; for (const s of item.sources) { const r = await fetchImpl(s.url, { signal }); if (r.ok && !(+r.headers.get('content-length') > MAX_UPLOAD)) { blob = await r.blob(); if (blob.size <= MAX_UPLOAD) break; blob = null; } }
  if (!blob) throw new Error('This video is too large to transcribe');
  const form = new FormData(); form.append('file', blob, /webm/.test(blob.type) ? 'video.webm' : 'video.mp4'); form.append('model', model); form.append('response_format', 'vtt'); if (language) form.append('language', language);
  const r = await fetchImpl(address.href, { method: 'POST', body: form, signal, headers: key ? { Authorization: `Bearer ${key}` } : {} });
  if (!r.ok) throw new Error(r.status === 401 ? 'The transcription service refused the key' : `The transcription service returned HTTP ${r.status}`);
  return parseCaptions(await r.text());
}

export class Captions {
  constructor({ fetchImpl = (...a) => fetch(...a), onError = () => {} } = {}) { Object.assign(this, { fetchImpl, onError }); this.cache = new Map(); this.language = 'en'; this.service = null; }
  // Resolves to cues, or null when there are none. Remembers the last videos.
  // As WebVTT, to keep with a downloaded video. Never asks the paid service.
  async text(item) { const cues = await this.#fetch(item, null).catch(() => null); return cues ? `WEBVTT\n\n${cues.map(c => `${stamp(c.start)} --> ${stamp(c.end)}\n${c.text.replace(/&/g, '&amp;').replace(/</g, '&lt;')}`).join('\n\n')}` : ''; }
  load(item) {
    const id = `${item.id} ${this.language} ${this.service?.url ?? ''}`;
    if (!this.cache.has(id)) {
      this.cache.set(id, this.#fetch(item).catch(error => { this.onError(error); return null; })); if (this.cache.size > 12) this.cache.delete(this.cache.keys().next().value);
    }
    return this.cache.get(id);
  }
  async #fetch(item, service = this.service) {
    if (item.captionText) return parseCaptions(item.captionText);
    let tracks = item.captions;
    if (item.captionList) try { const r = await this.fetchImpl(item.captionList, { signal: AbortSignal.timeout(6000) }), site = new URL(item.captionList).origin; tracks = ((await r.json()).data ?? []).map(c => ({ url: c.fileUrl ?? site + c.captionPath, language: c.language?.id, automatic: c.automaticallyGenerated })); } catch { /* the video plays without them */ }
    const track = pickTrack(tracks, this.language);
    if (track) try { const r = await this.fetchImpl(track.url, { signal: AbortSignal.timeout(8000) }), text = r.ok ? await r.text() : '', cues = text.length < 2e6 ? parseCaptions(text) : []; if (cues.length) return cues; } catch { /* other sources may still work */ }
    if (service?.url && !item.local) { const cues = await transcribe(item, { ...service, language: this.language }, { fetchImpl: this.fetchImpl, signal: AbortSignal.timeout(90000) }); return cues.length ? cues : null; }
    return null;
  }
}
