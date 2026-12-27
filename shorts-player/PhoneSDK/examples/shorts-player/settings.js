// Every setting, its default, and how stored settings of older versions are read.
export const DEFAULTS = {
  version: 2, welcomed: false,
  source: 'mix', custom: '', topic: '', key: '', links: '',
  mixBluesky: true, mixCommons: true, mixPeertube: true, mixPexels: false, personal: true, interests: '', safe: true, oneLanguage: true, hideWords: '',
  look: 'auto', framing: 'fit', picture: 'auto', captions: true, captionSize: 'standard', captionLanguage: '', avoidDouble: true,
  menu: true, sideControls: false, sideTitle: false, gestures: false, raw: true,
  continuous: true, speed: '1', reminder: '0', saver: false, battery: true, history: true, wifiOnly: true, storageLimit: '300',
  offset: 0, offsets: {}, service: false, serviceUrl: '', serviceKey: '', serviceModel: 'whisper-1',
};
const CHOICES = { look: ['auto', 'natural', 'contrast', 'sharp'], framing: ['fit', 'smart', 'fill'], picture: ['auto', 'smooth', 'sharp'], captionSize: ['standard', 'large'], speed: ['0.75', '1', '1.25', '1.5', '2'], reminder: ['0', '15', '30', '60'], storageLimit: ['100', '300', '1000'] };
export function migrate(saved) {
  const out = structuredClone(DEFAULTS); if (!saved || typeof saved !== 'object') return out;
  for (const id in DEFAULTS) {
    const v = saved[id], wanted = DEFAULTS[id]; if (v === undefined || v === null || Array.isArray(v)) continue;
    if (typeof v === typeof wanted) out[id] = v; else if (typeof wanted === 'string' && typeof v === 'number') out[id] = String(v);
  }
  for (const id in CHOICES) if (!CHOICES[id].includes(out[id])) out[id] = DEFAULTS[id];
  out.offset = Math.max(-400, Math.min(400, out.offset || 0)); out.offsets = Object.fromEntries(Object.entries(out.offsets).filter(([, v]) => Number.isFinite(v)));
  // Version 1 had no introduction: whoever used it knows the app already.
  if (!('version' in saved)) out.welcomed = true;
  out.version = DEFAULTS.version; return out;
}
