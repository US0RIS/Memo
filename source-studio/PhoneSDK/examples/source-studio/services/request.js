// Builds the request of a source or action and decides whether it may be sent. The same
// rules run on the phone and again, independently, in the companion.
import { template, text } from '../runtime/expr.js';
import { hostAllowed, isPrivateHost } from '../runtime/spec.js';
export class ServiceError extends Error { constructor(kind, message, more = {}) { super(message); this.name = 'ServiceError'; this.kind = kind; Object.assign(this, more); } }
export const KINDS = { auth: 'The service refused the credentials', rate: 'The service asks to slow down', network: 'The service could not be reached', gone: 'This address no longer exists', schema: 'The answer looks different than expected', server: 'The service has a problem', config: 'The widget is not set up completely', blocked: 'This request is not allowed', refused: 'The service did not accept the request', size: 'The answer is too large', companion: 'The companion is not connected' };

const fill = (s, scope, opt, encode) => typeof s !== 'string' || !s.includes('{{') ? s : s.replace(/\{\{([\s\S]*?)\}\}/g, (_, e) => { const v = template(`{{${e}}}`, scope, opt); if (v == null || v === '') throw new ServiceError('config', `${e.trim()} is empty`); return encode(text(v)); });
const deep = (v, scope, opt) => typeof v === 'string' ? template(v, scope, opt) : Array.isArray(v) ? v.map(x => deep(x, scope, opt)) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deep(x, scope, opt)])) : v;
export function buildRequest(o, scope, opt) {
  const [, origin, rest] = /^(\w+:\/\/[^/?#]+)([\s\S]*)$/.exec(o.url), cut = rest.search(/[?#]/), path = cut < 0 ? rest : rest.slice(0, cut), filled = fill(path, scope, opt, v => v.split('/').map(encodeURIComponent).join('/')); if (filled.split('/').some(x => x === '.' || x === '..')) throw new ServiceError('blocked', 'The address would leave its folder');
  const url = new URL(origin + filled + (cut < 0 ? '' : fill(rest.slice(cut), scope, opt, encodeURIComponent))); for (const [k, v] of Object.entries(o.query ?? {})) { const x = typeof v === 'string' ? template(v, scope, opt) : v; if (x != null && x !== '') url.searchParams.set(k, text(x)); }
  const headers = {}; for (const [k, v] of Object.entries(o.headers ?? {})) { const x = text(typeof v === 'string' ? template(v, scope, opt) : v); if (/[\r\n]/.test(x)) throw new ServiceError('blocked', 'A header contains a line break'); if (x) headers[k] = x; }
  let method = o.method ?? (o.do === 'request' ? 'POST' : 'GET'), body; if (o.type === 'graphql') { method = 'POST'; body = JSON.stringify({ query: o.graphql, variables: deep(o.variables ?? {}, scope, opt) }); } else if (o.body !== undefined) body = typeof o.body === 'string' ? text(template(o.body, scope, opt)) : JSON.stringify(deep(o.body, scope, opt)); if (body !== undefined && !Object.keys(headers).some(k => k.toLowerCase() === 'content-type')) headers['Content-Type'] = typeof o.body === 'string' ? 'text/plain' : 'application/json';
  return { url: url.href, method, headers, body };
}
// grant: { hosts, localNetwork, write }. credential: { hosts, type, name }. Throws when something is not allowed.
export function checkRequest(req, grant, credential = null, { reads = true } = {}) {
  let u; try { u = new URL(req.url); } catch { throw new ServiceError('blocked', 'The address is not valid'); } if (!['https:', 'http:', 'wss:', 'ws:'].includes(u.protocol) || u.username || u.password) throw new ServiceError('blocked', 'This kind of address is not allowed');
  const local = isPrivateHost(u.host); if (['http:', 'ws:'].includes(u.protocol) && !local) throw new ServiceError('blocked', 'Only encrypted connections are allowed'); if (!hostAllowed(u.host, grant.hosts ?? [])) throw new ServiceError('blocked', `${u.host} was not approved for this widget`); if (local && !grant.localNetwork) throw new ServiceError('blocked', 'This widget may not reach your own network');
  if (credential && !hostAllowed(u.host, credential.hosts ?? [])) throw new ServiceError('blocked', `This credential may not be sent to ${u.host}`); if (!reads && req.method !== 'GET' && !grant.write) throw new ServiceError('blocked', 'This widget may not change anything'); return u;
}
export function attachSecret(req, credential, secret) {
  const headers = { ...req.headers }; let { url } = req; if (/[\r\n]/.test(secret)) throw new ServiceError('config', 'The credential contains a line break');
  if (credential.type === 'query') { const u = new URL(url); u.searchParams.set(credential.name, secret); url = u.href; } else if (credential.type === 'header') headers[credential.name] = `${credential.prefix ?? ''}${secret}`; else if (credential.type === 'basic') headers.Authorization = `Basic ${btoa(String.fromCharCode(...new TextEncoder().encode(secret)))}`; else headers.Authorization = `${credential.prefix ?? 'Bearer '}${secret}`;
  return { ...req, url, headers };
}
// Removes secrets, and what looks like one, from anything that is shown, logged or given to an AI model.
export function scrub(value, secrets = []) {
  const known = secrets.filter(s => typeof s === 'string' && s.length > 3).flatMap(s => [s, encodeURIComponent(s)]), one = s => { for (const k of known) s = s.replaceAll(k, '[secret]'); return s.replace(/\b(sk-[\w-]{12,}|gh[pousr]_\w{16,}|github_pat_\w{16,}|xox[abprs]-[\w-]{8,}|AIza[\w-]{25,}|eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]+|glpat-[\w-]{12,})/g, '[secret]').replace(/([?&](?:api_?key|key|token|access_token|appid|secret|password)=)[^&\s"']+/gi, '$1[secret]').replace(/((?:authorization|x-api-key)["']?\s*[:=]\s*["']?(?:bearer |basic |token )?)[\w.~+/=-]{8,}/gi, '$1[secret]'); };
  const walk = (v, d) => typeof v === 'string' ? one(v) : Array.isArray(v) && d < 30 ? v.map(x => walk(x, d + 1)) : v && typeof v === 'object' && d < 30 ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, /^(password|passwd|secret|client_secret|access_token|refresh_token|api_?key|private_key|session_?token)$/i.test(k) && typeof x === 'string' ? '[secret]' : walk(x, d + 1)])) : v; return walk(value, 0);
}
export function errorFor(status, retryAfter, detail = '') {
  const more = { status, detail: detail.slice(0, 300) }; if (status === 401 || status === 403) return new ServiceError(/rate limit|too many/i.test(detail) ? 'rate' : 'auth', /rate limit|too many/i.test(detail) ? KINDS.rate : KINDS.auth, more); if (status === 429) return new ServiceError('rate', KINDS.rate, { ...more, retryAfter: /^\d+$/.test(retryAfter ?? '') ? +retryAfter : retryAfter && Date.parse(retryAfter) ? Math.max(1, Math.round((Date.parse(retryAfter) - Date.now()) / 1000)) : undefined });
  if (status === 404 || status === 410) return new ServiceError('gone', KINDS.gone, more); if (status >= 500) return new ServiceError('server', KINDS.server, more); return new ServiceError('refused', KINDS.refused, more);
}
