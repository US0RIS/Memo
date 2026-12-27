// Dictation through the glasses' microphones. The SDK records sound but has no speech
// recognition, so words come from a transcription service that the user sets up.
export async function transcribe(blob, { url, key, model, language }, fetchImpl = (...a) => fetch(...a)) {
  const form = new FormData(); form.append('file', blob, 'speech.ogg'); form.append('model', model || 'whisper-1'); if (language) form.append('language', language);
  const r = await fetchImpl(url, { method: 'POST', headers: key ? { Authorization: `Bearer ${key}` } : {}, body: form, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`The speech service answered with code ${r.status}`);
  return String((await r.json()).text ?? '').trim();
}
// "wikipedia dot org" is an address, "Weather in Rome." is a search.
export function spoken(text, address) {
  let t = text.trim().replace(/[.!?]+$/, ''); if (!address) return text.trim();
  const joined = t.toLowerCase().replace(/\s*\bdot\b\s*/g, '.').replace(/\s*\bslash\b\s*/g, '/').replace(/^(go to|open)\s+/, '');
  return /^([a-z0-9-]+\.)+[a-z]{2,}(\/\S*)?$/.test(joined) ? joined : t;
}
export class Voice {
  constructor(gm, settings, { toBlob, seconds = 6, fetchImpl } = {}) { Object.assign(this, { gm, settings, toBlob, seconds, fetchImpl }); }
  get ready() { return /^https:\/\/|^http:\/\/(localhost|127\.)/.test(this.settings().speechUrl); }
  async listen({ language, onState = () => {} } = {}) {
    if (!this.ready) throw new Error('Set up speech in the phone app first');
    if (this.recording) return ''; this.recording = true; let session;
    try {
      onState('Listening'); session = await this.gm.audio.openRecording({ pickupMode: 'frontFocus', noiseReduction: true, maxDurationMs: this.seconds * 1000 });
      await new Promise(r => setTimeout(r, this.seconds * 1000)); const result = await session.stop(); session = null; onState('Understanding');
      const { speechUrl: url, speechKey: key, speechModel: model } = this.settings(); return await transcribe(this.toBlob(result), { url, key, model, language }, this.fetchImpl);
    } finally { this.recording = false; try { await session?.stop(); } catch { /* already over */ } }
  }
}
