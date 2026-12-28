import { createGMPlugin, opusRecordingToOgg } from './vendor/gm-plugin-web-sdk.esm.js';
import { GlassesLink } from './link.js';
import { Network, hostOf } from './net.js';
import { Browser, MODES } from './browser.js';
import { Store, DEFAULTS } from './store.js';
import { Helper } from './helper.js';
import { Voice } from './voice.js';
import { setIcon } from './icons.js';
const $ = id => document.getElementById(id), gm = createGMPlugin(), store = new Store(gm.storage), settings = () => store.settings;
let browser, link, bluetooth = null, suspended = false, closed = false, wakeLock = null, list = 'tabs', lastInput = '';
const PAGES = [
  ['globe', 'The web on your glasses', 'Read articles, follow links and search. Pages are rebuilt for the lenses, so your phone can stay in your pocket.'],
  ['glasses', 'Scroll and press', 'Scroll with your ring. Press to pick a link, press again to open it. Press twice for the menu, hold to close.'],
  ['privacy', 'How pages are loaded', 'Most sites do not let a phone app read them. The free reader service Jina (r.jina.ai) can load them for you, and it sees the addresses you visit. Without it, only sites like Wikipedia open.'],
];
let step = 0;
function guide() { const [icon, title, text] = PAGES[step], last = step === PAGES.length - 1; $('guide').hidden = false; setIcon($('guide-icon'), icon); $('guide-title').textContent = title; $('guide-text').textContent = text; $('guide-next').textContent = last ? 'Use the reader service' : 'Next'; $('guide-skip').textContent = 'Continue without it'; $('guide-skip').style.visibility = last ? '' : 'hidden'; }
function finishGuide(reader) { store.settings.reader = reader; store.settings.guide = true; store.save(); $('guide').hidden = true; fill(); render(); }
$('guide-next').onclick = () => { if (step < PAGES.length - 1) { step++; guide(); } else finishGuide(true); };
$('guide-skip').onclick = () => finishGuide(false);

const text = (id, value) => { if ($(id).textContent !== value) $(id).textContent = value; };
function render() {
  if (!browser) return; const t = browser.tab, ready = !!link.info && bluetooth !== false && !closed && !suspended, stats = link.stats;
  $('link').className = `connection ${ready ? 'ready' : closed || bluetooth === false ? 'problem' : ''}`;
  text('link-title', ready ? 'Glasses ready' : closed ? 'Browser closed on the glasses' : bluetooth === false ? 'Glasses disconnected' : suspended ? 'Paused on the glasses' : 'Connecting to your glasses');
  text('link-detail', ready ? (link.view?.battery <= 100 ? `Battery ${link.view.battery}%` : '') : closed ? 'Start Source Web Browser again from the MemoMind app' : '');
  text('title', browser.loading ? `Opening ${hostOf(browser.entryNow?.url ?? '') || 'page'}` : t.title); text('detail', t.page ? `${hostOf(t.page.url)}${t.isPrivate ? ', private' : ''}${{ reader: ', through the reader service', helper: ', through your computer' }[t.page.via] ?? ''}` : t.isPrivate ? 'Private tab' : '');
  $('back').disabled = t.at <= 0; $('forward').disabled = t.at >= t.stack.length - 1; setIcon($('reload').firstChild, browser.loading ? 'stop' : 'reload'); $('reload').ariaLabel = browser.loading ? 'Stop' : 'Reload';
  $('mark').disabled = !t.page; $('mark').ariaPressed = String(!!t.page && store.bookmarked(t.page.url));
  for (const b of document.querySelectorAll('[data-mode]')) { b.disabled = !t.page; b.ariaSelected = String(!!t.page && b.dataset.mode === t.mode); }
  text('warning', !store.works ? 'Bookmarks and settings cannot be saved on this phone right now.' : store.settings.reader !== true && !store.settings.helperOn ? 'The reader service is off, so most sites will not open. You can turn it on in Settings.' : '');
  if (!$('settings').hidden) {
    const m = browser.timings, rows = [['Page loaded in', m ? `${m.network} ms${m.cached ? ' (kept copy)' : ''}` : '-'], ['Prepared in', m ? `${m.layout ?? 0} ms` : '-'], ['First content on glasses', m?.glasses != null ? `${m.glasses} ms` : '-'], ['Sent to glasses', `${(stats.bytes / 1024).toFixed(1)} KB in ${stats.messages} messages`], ['Speed while sending', stats.busyMs > 200 ? `${(stats.bytes / stats.busyMs).toFixed(1)} KB/s` : '-'], ['Drawing on glasses', link.view ? `${link.view.busyMs} ms in total` : '-'], ['Messages lost', String(stats.failed)], ['Damaged on arrival', String(link.view?.damaged ?? 0)]];
    $('stats').replaceChildren(...rows.map(([k, v]) => { const d = document.createElement('div'); d.append(Object.assign(document.createElement('dt'), { textContent: k }), Object.assign(document.createElement('dd'), { textContent: v })); return d; })); text('last-input', lastInput || 'none yet');
  }
  if (!$('library').hidden) places();
}
function places() {
  for (const b of document.querySelectorAll('[data-list]')) b.ariaSelected = String(b.dataset.list === list);
  const rows = list === 'tabs' ? browser.tabs.map((t, i) => ({ title: `${t.isPrivate ? 'Private: ' : ''}${t.title}`, note: hostOf(t.stack[t.at]?.url ?? ''), open: () => browser.selectTab(i), remove: () => browser.closeTab(i) }))
    : store[list].slice(0, 100).map(x => ({ title: x.title || hostOf(x.url), note: hostOf(x.url), open: () => browser.open(x.url), remove: () => { store[list] = store[list].filter(y => y.url !== x.url); store.save(); render(); } }));
  $('places').replaceChildren(...rows.map(r => {
    const row = document.createElement('div'); row.className = 'row item'; const a = document.createElement('button'), b = document.createElement('button'); a.append(Object.assign(document.createElement('b'), { textContent: r.title }), Object.assign(document.createElement('small'), { textContent: r.note }));
    a.onclick = () => { r.open(); $('library').hidden = true; }; b.className = 'icon-button'; b.ariaLabel = `Remove ${r.title}`; const i = document.createElement('i'); setIcon(i, 'stop'); b.append(i); b.onclick = () => { r.remove(); render(); }; row.append(a, b); return row;
  }), ...(rows.length ? [] : [Object.assign(document.createElement('p'), { className: 'empty', textContent: 'Nothing here yet' })]));
  $('clear-history').hidden = list !== 'history'; $('new-tab').hidden = $('new-private').hidden = list !== 'tabs';
}
function fill() {
  for (const e of document.querySelectorAll('[data-set]')) { const v = store.settings[e.dataset.set]; if (e.type === 'checkbox') e.checked = v === true; else e.value = v; }
  for (const e of document.querySelectorAll('[data-map]')) e.value = store.settings.map[e.dataset.map]; text('speed-value', String(store.settings.speed));
}
for (const e of document.querySelectorAll('[data-set]')) e.addEventListener(e.type === 'range' ? 'input' : 'change', () => {
  const k = e.dataset.set, v = e.type === 'checkbox' ? e.checked : typeof DEFAULTS[k] === 'number' ? Number(e.value) : e.value.trim(); if (k === 'zoom') browser.zoom(v); browser.set(k, v); text('speed-value', String(store.settings.speed));
});
for (const e of document.querySelectorAll('[data-map]')) e.onchange = () => { store.settings.map[e.dataset.map] = e.value; if (!Object.values(store.settings.map).includes('exit')) store.settings.map.long = 'exit'; store.save(); browser.sendSettings(); fill(); };
$('reset-map').onclick = () => { store.settings.map = { ...DEFAULTS.map }; store.save(); browser.sendSettings(); fill(); };
$('address').onsubmit = e => { e.preventDefault(); const v = $('url').value; $('url').blur(); if (v.trim()) { browser.open(v); $('url').value = ''; } };
$('back').onclick = () => browser.back(); $('forward').onclick = () => browser.forward(); $('reload').onclick = () => browser.stop() || browser.reload(); $('mark').onclick = () => browser.bookmark();
$('tabs').onclick = () => { list = 'tabs'; $('library').hidden = false; places(); }; $('open-library').onclick = () => { list = 'bookmarks'; $('library').hidden = false; places(); };
for (const b of document.querySelectorAll('[data-list]')) b.onclick = () => { list = b.dataset.list; places(); };
for (const b of document.querySelectorAll('[data-mode]')) b.onclick = () => browser.setMode(b.dataset.mode);
$('new-tab').onclick = () => { browser.addTab(); $('library').hidden = true; }; $('new-private').onclick = () => { browser.addTab(true); $('library').hidden = true; };
$('clear-history').onclick = () => { store.clear('history'); render(); };
$('clear-all').onclick = async () => { if (!$('clear-all').dataset.sure) { $('clear-all').dataset.sure = '1'; text('clear-all', 'Press again to delete bookmarks, history and tabs'); setTimeout(() => { delete $('clear-all').dataset.sure; text('clear-all', 'Clear everything'); }, 4000); return; } store.clear('all'); browser.net.forget(); if (store.settings.helperOn) await browser.helper.clear(false).catch(() => {}); text('clear-all', 'Cleared'); render(); };
$('helper-check').onclick = async () => { text('helper-state', 'Checking'); try { const r = await browser.helper.check(); text('helper-state', `Connected to ${r.browser}`); } catch (e) { text('helper-state', `${e.message}. ${e.detail ?? ''}`); } };
$('open-settings').onclick = () => { $('settings').hidden = false; fill(); render(); };
for (const b of document.querySelectorAll('[data-close]')) b.onclick = () => { b.closest('.screen').hidden = true; };
$('ask').onsubmit = e => { e.preventDefault(); const v = $('ask-text').value; $('ask-text').value = ''; browser.answer(v); };
function ask(entry) { const was = $('ask').hidden; $('ask').hidden = !entry; if (!entry) { $('ask-text').value = ''; return; } text('ask-title', entry.title); $('ask-text').type = entry.secret ? 'password' : 'text'; if (was || document.activeElement !== $('ask-text')) $('ask-text').value = entry.text ?? ''; if (!entry.secret) $('ask-text').placeholder = 'Type here or on the glasses'; }
function handoff(url, file) { $('handoff').hidden = false; $('handoff-link').href = url; text('handoff-kind', file ? 'File to download' : 'Open in the phone browser'); text('handoff-url', url.length > 90 ? `${url.slice(0, 90)}...` : url); }
$('handoff-copy').onclick = async () => { try { await navigator.clipboard.writeText($('handoff-link').href); text('handoff-copy', 'Copied'); } catch { text('handoff-copy', 'Copying is not allowed here'); } setTimeout(() => text('handoff-copy', 'Copy the address'), 2000); };
// Pocket mode: a black page that ignores touches, with the screen kept on.
let hold; async function cover(on) { $('cover').hidden = !on; $('cover').classList.remove('quiet'); if (on) { setTimeout(() => $('cover').classList.add('quiet'), 4000); try { wakeLock = await navigator.wakeLock.request('screen'); } catch { /* the phone decides */ } } else { wakeLock?.release().catch(() => {}); wakeLock = null; } }
$('pocket').onclick = () => cover(true); $('cover').onpointerdown = () => { $('cover').classList.remove('quiet'); hold = setTimeout(() => cover(false), 1000); }; $('cover').onpointerup = $('cover').onpointercancel = () => clearTimeout(hold);

(async () => {
  for (const i of document.querySelectorAll('i[data-icon]')) { const n = i.dataset.icon; delete i.dataset.icon; setIcon(i, n); }
  await gm.ready(); await store.load(); fill();
  const helper = new Helper(settings), net = new Network({ settings, helper });
  link = new GlassesLink(gm, { on: {
    info: (m, again) => { closed = false; suspended = false; browser.sendSettings(); if (browser.started) link.resend(); else { browser.started = true; browser.start(); } render(); }, lost: render, error: e => console.warn(e),
    input: m => { lastInput = `${m.source} key ${m.key}${m.value ? `, value ${m.value}` : ''}${m.usage ? `, usage ${m.usage}` : ''}`; render(); },
  } });
  browser = new Browser({ link, net, store, helper, voice: new Voice(gm, settings, { toBlob: opusRecordingToOgg }), on: { change: render, view: render, entry: ask, handoff: url => handoff(url), download: url => handoff(url, true), exit: () => { closed = true; link.info = null; link.connected = false; cover(false); render(); link.start(); }, suspend: on => { suspended = on; render(); } } });
  globalThis.webBrowser = browser; if (!store.settings.guide) guide();
  try { gm.device.onConnection(e => { bluetooth = e.connected === true; if (bluetooth) link.start(); render(); }); await gm.device.subscribeEvents(['connection']); } catch { /* optional */ }
  try { gm.on('runtime.lifecycleChanged', ({ state }) => { if (state === 'stopped') { store.flush(); browser.close(); } }); } catch { /* optional */ }
  link.start(); render();
})().catch(e => { text('link-title', 'The app could not start'); text('link-detail', e.message); });
