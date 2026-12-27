// The encrypted envelope between the phone app and the companion. It is needed because a
// companion at home has no certificate, so the connection itself may be plain HTTP.
const enc = new TextEncoder(), dec = new TextDecoder(), subtle = () => { const s = globalThis.crypto?.subtle; if (!s) throw new Error('This page may not use encryption, so the companion cannot be reached safely from here'); return s; };
export const canSeal = () => !!globalThis.crypto?.subtle; export const random = n => globalThis.crypto.getRandomValues(new Uint8Array(n));
export const b64 = b => { let s = ''; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192)); return btoa(s); }, unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const newCode = () => [...random(16)].map(b => ALPHABET[b & 31]).join('').replace(/(.{4})(?!$)/g, '$1-'); // 80 bits
export const cleanCode = s => String(s).toUpperCase().replace(/O/g, '0').replace(/[IL]/g, '1').replace(/[^0-9A-Z]/g, '');
export const importKey = raw => subtle().importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
export async function codeKey(code) { const k = await subtle().importKey('raw', enc.encode(cleanCode(code)), 'PBKDF2', false, ['deriveKey']); return subtle().deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode('source-companion/1 pairing'), iterations: 200000 }, k, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']); }
// context binds a message to its purpose, so that an answer cannot be passed off as a request.
export async function seal(key, value, context) { const iv = random(12), c = await subtle().encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(context) }, key, enc.encode(JSON.stringify(value))); return { iv: b64(iv), c: b64(new Uint8Array(c)) }; }
export async function open(key, box, context) { return JSON.parse(dec.decode(await subtle().decrypt({ name: 'AES-GCM', iv: unb64(box.iv), additionalData: enc.encode(context) }, key, unb64(box.c)))); }
