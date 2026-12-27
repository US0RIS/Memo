#!/usr/bin/env node
// Copies modules of this library, and what they need, into an app. An app package can only
// hold files from its own folder, so apps carry a copy in core/.
//   node add.mjs phone   path/to/phone-app   transport/outbox ui/components
//   node add.mjs glasses path/to/glasses-app mc_ui mc_input
//   node add.mjs check   path/to/app         is the copy still the same as the library?
//   node add.mjs update  path/to/app         bring the copy up to date
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
const HOME = dirname(fileURLToPath(import.meta.url)), LIST = 'core/core.json';
const hash = data => createHash('sha256').update(data).digest('hex').slice(0, 16), fail = text => { console.error(text); process.exit(1); };

function modules(side) {
  const out = new Map(), walk = at => { for (const e of readdirSync(join(HOME, side, at), { withFileTypes: true })) { const p = posix.join(at, e.name); if (e.isDirectory()) walk(p); else if (/\.(js|css|h)$/.test(e.name)) out.set(p.replace(/\.\w+$/, ''), p); } };
  walk(''); return out;
}
function withNeeds(side, files) {
  const all = new Set(), take = file => {
    if (all.has(file)) return; all.add(file); const text = readFileSync(join(HOME, side, file), 'utf8');
    for (const [, name] of text.matchAll(side === 'phone' ? /from '(\.[^']+)'/g : /#include "(mc_\w+\.h)"/g)) take(posix.join(posix.dirname(file), name));
    if (file === 'ui/components.css') take('ui/tokens.css');
  };
  files.forEach(take); return [...all].sort();
}
function copy(side, app, files) {
  const seen = {};
  for (const f of files) { const data = readFileSync(join(HOME, side, f)), to = join(app, 'core', f); mkdirSync(dirname(to), { recursive: true }); writeFileSync(to, data); seen[f] = hash(data); }
  writeFileSync(join(app, LIST), `${JSON.stringify({ library: 'Memo Core Library', side, files: seen }, null, 2)}\n`); console.log(files.map(f => `core/${f}`).join('\n'));
}
// Files changed by hand in the app, and files that are newer in the library.
function state(app) {
  if (!existsSync(join(app, LIST))) fail(`No ${LIST} in ${app}`);
  const { side, files } = JSON.parse(readFileSync(join(app, LIST), 'utf8')), edited = [], outdated = [];
  for (const [f, was] of Object.entries(files)) { const own = join(app, 'core', f), here = join(HOME, side, f); if (!existsSync(own) || hash(readFileSync(own)) !== was) edited.push(f); if (!existsSync(here) || hash(readFileSync(here)) !== was) outdated.push(f); }
  return { side, files: Object.keys(files), edited, outdated };
}

const [what, app, ...names] = process.argv.slice(2);
if (!app || !['phone', 'glasses', 'check', 'update'].includes(what)) fail(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 8).map(l => l.slice(3)).join('\n'));
if (!existsSync(app)) fail(`There is no folder ${app}`);
if (what === 'check' || what === 'update') {
  const s = state(app);
  for (const f of s.edited) console.log(`changed in the app: core/${f}`); for (const f of s.outdated) console.log(`different in the library: ${f}`);
  if (what === 'check') { if (s.edited.length + s.outdated.length) process.exit(1); console.log('up to date'); }
  else { if (s.edited.length) fail('Nothing was updated: move the changes above into the library first, or they would be lost.'); copy(s.side, app, withNeeds(s.side, s.files.filter(f => existsSync(join(HOME, s.side, f))))); }
} else {
  const known = modules(what); if (!names.length) fail(`Modules for ${what}:\n${[...known.keys()].join('\n')}`);
  for (const n of names) if (!known.has(n)) fail(`There is no ${what} module ${n}. Known:\n${[...known.keys()].join('\n')}`);
  const before = existsSync(join(app, LIST)) ? state(app) : null; if (before?.edited.length) fail(`Changed in the app, not overwritten: ${before.edited.join(', ')}`);
  if (before && before.side !== what) fail(`${app} holds ${before.side} modules`);
  copy(what, app, withNeeds(what, [...names.map(n => known.get(n)), ...(before?.files ?? []).filter(f => existsSync(join(HOME, what, f)))]));
}
