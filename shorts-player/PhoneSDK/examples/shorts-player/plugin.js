import { createGMPlugin } from './vendor/gm-plugin-web-sdk.esm.js';
import { GlassesLink } from './link.js';
import { ShortsPlayer } from './player.js';
import { CONTROL, OPTION, STATE } from './protocol.js';
import { commonsFeed, blueskyFeed, peertubeFeed, pexelsFeed, linksFeed, filesFeed, syncTest, creatorFeed } from './feed.js';
import { mixFeed, tunedFeed, allowed, interests } from './mix.js';
import { Taste, Recommender, creatorKey, creatorName } from './recommend.js';
import { Library, listFeed } from './library.js';
import { Offline, mayDownload, network, MB } from './offline.js';
import { Captions } from './captions.js';
import { migrate, DEFAULTS as defaults } from './settings.js';
import { phoneLanguage, languageName } from './language.js';
import { runBenchmark } from './bench.js';
import { setIcon } from './icons.js';

const $ = id => document.getElementById(id);
const gm = createGMPlugin();
const FEEDS = { mix: 'My feed', commons: 'Wikimedia Commons', bluesky: 'Bluesky', peertube: 'PeerTube', pexels: 'Pexels', links: 'My links', files: 'On this phone' };
const SWITCHES = ['continuous', 'gestures', 'raw', 'mixBluesky', 'mixCommons', 'mixPeertube', 'mixPexels', 'personal', 'safe', 'oneLanguage', 'sideControls', 'sideTitle', 'menu', 'captions', 'avoidDouble', 'saver', 'battery', 'history', 'wifiOnly', 'service'];
const FIELDS = ['offset', 'interests', 'hideWords', 'captionSize', 'captionLanguage', 'speed', 'reminder', 'storageLimit', 'serviceUrl', 'serviceKey', 'serviceModel'];
const MIX = { mixBluesky: 'bluesky', mixCommons: 'commons', mixPeertube: 'peertube', mixPexels: 'pexels' };
let taste = new Taste(), feedChanged = false, captionKey = '';
let libraryTimer; const library = new Library(null, { onChange: () => { clearTimeout(libraryTimer); libraryTimer = setTimeout(saveLibrary, 400); } });
const offline = new Offline({ onChange: () => { showLibrary(); showMore(); } }), captions = new Captions({ onError: e => set($('service-state'), e.message) });
let showProgress = () => {}; const clock = t => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
let settings = { ...defaults }, link, player, wakeLock, canStore = true, localFiles = [], warning = '';
// Bluetooth (null when the host does not say), and the app on the glasses.
let bluetooth = null, closed = false; const openedAt = performance.now();

const save = async () => { if (canStore) try { await gm.storage.set('settings', settings); } catch { canStore = false; } };
const saveTaste = async () => { if (canStore) try { await gm.storage.set('taste', taste.toJSON()); } catch { /* it still works until the app closes */ } };
const saveLibrary = async () => { if (canStore) try { await gm.storage.set('library', library.toJSON()); } catch { /* kept until the app closes */ } };
function watched(item, seconds, duration) {
  if (!keepable(item)) return;
  if (item.local) offline.touch(item.id);
  const again = settings.history && library.watched(item, seconds, duration);
  if (!settings.personal || !online(item)) return;
  taste.learn(item, seconds, duration); if (again && seconds > duration * 0.5) taste.react(item, 'again'); void saveTaste();
}
const said = (id, text) => { const b = $(id), old = b.dataset.text ??= b.textContent; b.textContent = text; setTimeout(() => { b.textContent = old; }, 2000); };
// Sound timing for all videos, or for one source.
const sourceOf = item => item?.local && offline.has(item.id) ? 'offline' : item?.id.split(':')[0];
const applyOffset = () => player.setAudioOffset(Number(settings.offsets[sourceOf(player.item)] ?? settings.offset));
function showOffset() { const v = Number(settings.offsets[$('offset-for').value] ?? settings.offset); $('offset').value = v; set($('offset-value'), `${v} ms`); }
function readFeedForm() { settings.source = chosen(); settings.custom = ''; for (const id of ['topic', 'key', 'links']) settings[id] = $(id).value; }

/* ---- screens: a stack above the watch screen, which always stays rendered ---- */
const stack = [];
function open(id) {
  const from = stack.at(-1)?.id ?? 'watch'; stack.push({ id, focus: document.activeElement });
  $(from).inert = true; $(id).hidden = false; $(id).scrollTop = 0; $(id).querySelector('[data-close]').focus({ preventScroll: true });
}
function close() {
  const top = stack.pop(); if (!top) return;
  if (top.id === 'guide' && !settings.welcomed) { settings.welcomed = true; void save(); }
  $(top.id).hidden = true; $(stack.at(-1)?.id ?? 'watch').inert = false; top.focus?.focus?.({ preventScroll: true });
  if (!stack.length) updateFeed();
}
const closeAll = () => { while (stack.length) close(); };

/* ---- feeds and settings ---- */
const hasTopic = s => ['mix', 'commons', 'bluesky', 'peertube', 'pexels'].includes(s);
const chosen = () => document.querySelector('[name=source]:checked').value;
function showFeedFields() {
  const s = chosen(); $('feed-error').textContent = '';
  $('topic-row').hidden = !hasTopic(s); $('key-row').hidden = s !== 'pexels';
  $('topic').placeholder = s === 'mix' ? 'Your interests, or anything' : s === 'bluesky' ? 'Anything, or an @account' : 'Anything';
  $('links-row').hidden = s !== 'links'; $('files-row').hidden = s !== 'files';
}
const glassesOptions = () => (settings.gestures ? OPTION.gestures : 0) | (settings.raw ? OPTION.rawInput : 0) | (settings.sideControls ? OPTION.controls : 0) | (settings.sideTitle ? OPTION.title : 0) | (settings.menu ? OPTION.menu : 0);
function applySettings() {
  if (!FEEDS[settings.source]) settings.source = 'mix';
  document.querySelector(`[name=source][value=${settings.source}]`).checked = true;
  for (const id of ['topic', 'key', 'links', ...FIELDS]) $(id).value = settings[id];
  const hasKey = !!settings.key.trim(); if (!hasKey) settings.mixPexels = false;
  if (!Object.keys(MIX).some(id => settings[id])) settings.mixCommons = true;
  for (const id of SWITCHES) $(id).checked = settings[id];
  $('mixPexels').disabled = !hasKey; $('pexels-hint').textContent = hasKey ? 'Stock clips' : 'Add your free key under Feed, Pexels first';
  for (const name of ['picture', 'look', 'framing']) document.querySelector(`[name=${name}][value=${settings[name]}]`).checked = true;
  $('language-hint').textContent = `Shows ${languageName(phoneLanguage())}, your phone's language, and videos without words. Some may be unlabelled and still appear.`;
  $('personal-more').hidden = !settings.personal; $('adult').hidden = true; $('captions-more').hidden = !settings.captions; $('service-more').hidden = !settings.service;
  showOffset();
  link.options = glassesOptions(); link.priority = settings.picture;
  player.continuous = settings.continuous; applyOffset();
  player.picture.preset = settings.look; if (player.framing.mode !== settings.framing) { player.framing.mode = settings.framing; player.framing.reset(); }
  if (player.speed !== Number(settings.speed)) player.setSpeed(Number(settings.speed)); player.saver = settings.saver; savePower();
  const service = settings.service && settings.serviceUrl.trim() ? { url: settings.serviceUrl.trim(), key: settings.serviceKey.trim(), model: settings.serviceModel.trim() || 'whisper-1' } : null, lang = settings.captionLanguage || phoneLanguage();
  const key = JSON.stringify([settings.captions, lang, service]); captions.service = service; captions.language = lang; player.captionSize = settings.captionSize; player.avoidDouble = settings.avoidDouble; player.showCaptions = settings.captions;
  if (key !== captionKey) { captionKey = key; player.refreshCaptions(); }
  void offline.setLimit(Number(settings.storageLimit) * MB);
  showFeedFields();
}
function chooseFeed() {
  const own = ownFeed(), s = own?.source ?? settings.source, topic = (own?.topic ?? settings.topic).trim();
  if (s === 'pexels') { if (!settings.key.trim()) throw new Error('Add your free Pexels API key first'); }
  if (s === 'links') { if (!settings.links.trim()) throw new Error('Add at least one video link'); return linksFeed(settings.links); }
  if (s === 'files') { if (!localFiles.length) throw new Error('Choose one or more videos first'); return filesFeed(localFiles); }
  const allow = filter();
  return s === 'mix' ? tunedFeed(myFeed(topic, own?.sources), { allow, arrange: recommender() }) : tunedFeed(sourceFeed(s, topic), { allow });
}
// Someone who asks for one account wants its videos in any language.
const ownFeed = () => library.data.feeds.find(f => f.id === settings.custom);
const recommender = () => settings.personal ? new Recommender({ taste, seen: i => library.seen(i), follows: i => library.follows(i) }) : null;
const language = () => settings.oneLanguage && !(ownFeed()?.topic ?? settings.topic).trim().startsWith('@') ? phoneLanguage() : '';
const filter = () => { const allow = allowed({ ...settings, language: language() }); return item => allow(item) && library.allows(item); };
function sourceFeed(s, topic) {
  const options = { sensitive: !settings.safe, language: language() };
  if (s === 'pexels') return pexelsFeed(settings.key.trim(), topic);
  if (s === 'bluesky') return blueskyFeed(topic, options);
  if (s === 'peertube') return peertubeFeed(topic, options);
  return commonsFeed(topic);
}
function myFeed(topic, only) {
  if (topic.startsWith('@')) return mixFeed([blueskyFeed(topic, { sensitive: !settings.safe })]);
  const sources = Object.keys(MIX).filter(id => only ? only.includes(id) && (id !== 'mixPexels' || settings.key.trim()) : settings[id]).map(id => MIX[id]);
  // Interests are extra searches; the general feeds keep bringing new things.
  const topics = topic ? [topic] : ['', ...(settings.personal ? interests(settings.interests) : [])];
  const people = topic || !settings.personal ? [] : Object.entries(library.data.follows).filter(([k]) => sources.includes(k.split(':')[0])).slice(-6).map(([k, name]) => creatorFeed(k, name, { sensitive: !settings.safe, language: language() })).filter(Boolean);
  return mixFeed([...topics.flatMap(t => sources.map(s => sourceFeed(s, t))), ...people]);
}
// Applies changed feed settings to the videos after the current one.
function updateFeed() {
  if (!feedChanged) return; feedChanged = false;
  if (!player.feed || !player.item || !hasTopic(settings.source) || !/^(commons|bluesky|peertube|pexels):/.test(player.item.id)) return;
  void player.refeed(chooseFeed(), filter());
}
function startFeed(feed) {
  player.unlock(); warning = '';
  try { feed ??= chooseFeed(); } catch (error) {
    // The feed needs something from the user: ask for it where it is entered.
    if ($('feed-screen').hidden) open('feed-screen');
    $('feed-error').textContent = error.message; return;
  }
  closeAll(); memory = null; void player.start(feed);
}
const toggle = () => { player.unlock(); if (player.feed) player.toggle(); else startFeed(); };

/* ---- interruptions: pause once, and continue if they were short ---- */
const holds = new Set(); let memory = null;
function hold(reason, on) {
  if (on) { if (!holds.size && player.wanted) { memory = performance.now(); player.pause(); } holds.add(reason); return; }
  if (!holds.delete(reason) || holds.size || memory === null) return;
  const recent = performance.now() - memory < 60000; memory = null;
  if (recent) player.resume();
}

function control(action) {
  if (action === CONTROL.next) player.feed ? player.next() : startFeed();
  else if (action === CONTROL.previous) { if (player.feed) player.previous(); }
  else if (action === CONTROL.toggle) player.feed ? player.toggle() : startFeed();
  else if (action === CONTROL.exit) { player.pause(); holds.clear(); memory = null; closed = true; link.exit(); render(); }
  else if (action === CONTROL.suspend) hold('glasses', true);
  else if (action === CONTROL.resume) hold('glasses', false);
  else if (action === CONTROL.like) like();
  else if (action === CONTROL.save) keep();
  else if (action === CONTROL.dislike) dislike();
  else if (action === CONTROL.hide) dismiss();
  else if (action === CONTROL.volumeUp) player.setVolume(player.volume + 0.1);
  else if (action === CONTROL.volumeDown) player.setVolume(player.volume - 0.1);
}

/* ---- what the screen says ---- */
function connection() {
  if (bluetooth === false) return ['problem', 'Glasses disconnected', 'Connect them in the MemoMind app'];
  if (link.connected) {
    if (player.code === STATE.playing && link.showing) return ['ready', 'Playing on your glasses', ''];
    return ['ready', 'Glasses connected', ''];
  }
  if (closed) return ['', 'Closed on your glasses', 'Start Source Shorts Player there to continue'];
  if (link.info) return ['problem', 'Glasses not responding', 'Reconnecting. Keep them nearby'];
  if (performance.now() - openedAt > 6000) return ['problem', 'Glasses not responding', 'Start Source Shorts Player on your glasses'];
  return ['', 'Connecting to your glasses', ''];
}
function status() {
  if (!player.feed) return ['', ''];
  switch (player.code) {
    case STATE.empty: return ['No videos found. Try another topic or feed.', 'error'];
    case STATE.failed: return [player.reason, 'error'];
    case STATE.blocked: return ['Tap Play to allow sound', 'error'];
    default:
  }
  if (warning) return [warning, 'error'];
  // A change counts once the glasses have reported it.
  if (link.connected && !link.confirmed && performance.now() - link.stateAt > 700) return ['Waiting for your glasses', ''];
  if (player.detail) return [player.detail, ''];
  switch (player.code) {
    case STATE.loading: return [player.item ? 'Loading video' : 'Finding videos', ''];
    case STATE.buffering: return ['Buffering', ''];
    case STATE.paused: return ['Paused', ''];
    case STATE.end: return ["You're all caught up", ''];
    default: return ['', ''];
  }
}
const set = (element, text) => { if (element.textContent !== text) element.textContent = text; };
function render(kind, text) {
  if (kind === 'warning') warning = text; else if (kind === 'item') { warning = ''; applyOffset(); showMarks(); }
  if (!player) return; const [style, title, detail] = connection(), item = player.item, active = !!player.feed;
  $('link').className = `connection ${style}`; set($('link-title'), title); set($('link-detail'), detail);
  player.videos.forEach((v, i) => v.classList.toggle('active', i === player.active));
  $('stage').classList.toggle('idle', !item);
  $('caption').hidden = !item; set($('title'), item?.title ?? ''); set($('credit'), item?.credit ?? '');
  if (item?.page) $('credit').href = item.page; else $('credit').removeAttribute('href');
  const [message, tone] = status(); set($('message'), message); $('message').className = `${active ? 'live ' : ''}${tone}`;
  $('controls').hidden = $('pocket').hidden = !active; $('start').hidden = active;
  $('start').disabled = !link.connected;
  const action = player.code === STATE.end ? ['replay', 'Watch again'] : player.code === STATE.failed ? ['replay', 'Try again'] : player.wanted ? ['pause', 'Pause'] : ['play', 'Play'];
  setIcon($('toggle').firstElementChild, action[0]); $('toggle').setAttribute('aria-label', action[1]);
  $('toggle').disabled = !link.connected || (!item && !player.retry);
  $('previous').disabled = !link.connected || (player.index <= 0 && player.code !== STATE.end); $('next').disabled = !link.connected || !item || player.code === STATE.end;
  $('pocket').disabled = !link.connected || !item;
  $('open-more').disabled = !item; $('progress').hidden = !item; showProgress();
  for (const [id, on] of [['like', item && library.isLiked(item)], ['keep', item && library.isSaved(item)]]) { $(id).setAttribute('aria-pressed', !!on); $(id).disabled = !keepable(item); }
  const own = ownFeed(); set($('feed-name'), own ? own.name : `${FEEDS[settings.source]}${settings.topic.trim() && hasTopic(settings.source) ? `, ${settings.topic.trim()}` : ''}`);
  set($('cover-state'), link.connected ? message || title : title);
}

/* ---- what someone thinks of a video ---- */
const online = item => /^(commons|bluesky|peertube|pexels):/.test(item?.id ?? '');
const react = (item, what) => { if (settings.personal && online(item)) { taste.react(item, what); void saveTaste(); } };
const showMarks = () => { const item = player.item; if (item) link.setMarks({ liked: library.isLiked(item), saved: library.isSaved(item) }); };
// Local files are gone after a restart, so they can't be kept.
const keepable = item => item && !(item.id.startsWith('file:') || item.id === 'sync');
function like() {
  const item = player.item; if (!keepable(item)) return player.notice("Can't keep this one");
  const on = library.like(item); react(item, on ? 'like' : 'unlike'); showMarks(); player.notice(on ? 'Liked' : 'Like removed');
}
function keep() {
  const item = player.item; if (!keepable(item)) return player.notice("Can't keep this one");
  const on = library.save(item); if (on) react(item, 'save'); showMarks(); player.notice(on ? 'Saved' : 'Removed from saved');
}
function dislike() { const item = player.item; if (!item) return; library.like(item, false); react(item, 'dislike'); showMarks(); player.notice('Less like this'); }
// Not interested, or a hidden person: gone now and from what comes later.
function dismiss(item = player.item) { if (!item) return; library.hide(item); react(item, 'hide'); player.skip(filter()); }

/* ---- lists ---- */
const make = (tag, props = {}, ...children) => { const e = Object.assign(document.createElement(tag), props); e.append(...children); return e; };
const iconButton = (name, label, onclick) => { const i = make('i'), b = make('button', { className: 'icon-button', onclick }, i); b.setAttribute('aria-label', label); setIcon(i, name); return b; };
function rows(id, entries, empty) {
  $(id).replaceChildren(...(entries.length ? entries.map(({ title, detail, onOpen, removeLabel, onRemove, icon = 'remove' }) => make('div', { className: 'row item' }, make('button', { onclick: onOpen, disabled: !onOpen }, make('b', { textContent: title }), make('small', { textContent: detail ?? '' })), ...(onRemove ? [iconButton(icon, removeLabel, onRemove)] : []))) : [make('p', { className: 'empty', textContent: empty })]));
}
const ago = at => { const m = Math.round((Date.now() - at) / 6e4); return m < 1 ? 'Just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`; };
const size = bytes => bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e5) / 10} MB`;
let tab = 'saved';
function showLibrary() {
  if (!stack.some(x => x.id === 'library-screen')) return;
  document.querySelectorAll('[data-tab]').forEach(b => b.setAttribute('aria-selected', b.dataset.tab === tab));
  const allow = item => settings.safe ? !item.sensitive : true, play = (name, items) => startFeed(tunedFeed(listFeed(name, items), {}));
  let list = [], note = '', all;
  if (tab === 'offline') {
    list = [...[...offline.active.values()].map(j => ({ title: j.item.title, detail: j.total ? `Downloading, ${Math.round(100 * j.received / j.total)}%` : `Downloading, ${size(j.received)}`, onRemove: () => offline.cancel(j.item.id), removeLabel: `Stop downloading ${j.item.title}` })),
      ...offline.entries.map(e => ({ title: e.item.title, detail: `${e.item.credit}, ${size(e.size)}`, onOpen: () => startFeed(offline.feed(e.id)), onRemove: () => offline.remove(e.id), removeLabel: `Delete ${e.item.title}` }))];
    note = offline.available === false ? "This phone doesn't let the app keep videos." : `${size(offline.used)} of ${size(offline.limit)} used. The least recently played videos are deleted when it is full.`; all = offline.entries.length && (() => startFeed(offline.feed()));
  } else {
    const history = tab === 'history', items = (history ? library.data.history.map(h => h.item) : library.data[tab]).filter(allow);
    list = items.map((item, i) => { const h = history && library.data.history.find(x => x.item === item); return { title: item.title, detail: h ? `${ago(h.at)}, ${h.part >= 0.95 ? 'watched' : `${Math.round(h.part * 100)}% watched`}` : item.credit, onOpen: () => play('Library', items.slice(i)), removeLabel: `Remove ${item.title}`, onRemove: () => { if (history) library.forget(item.id); else if (tab === 'liked') library.like(item, false); else library.save(item, false); showLibrary(); } }; });
    note = tab === 'history' && !settings.history ? 'Your watch history is turned off.' : ''; all = items.length && (() => play('Library', items));
  }
  $('play-list').hidden = !all; $('play-list').onclick = all || null; $('play-list').disabled = !link.connected; $('library-note').textContent = note; $('library-note').hidden = !note;
  rows('library-list', list, { saved: 'Videos you save appear here', liked: 'Videos you like appear here', history: 'Videos you watch appear here', offline: "Open the menu next to a video's title to download it" }[tab]);
}
function showPeople() {
  const f = Object.entries(library.data.follows), b = Object.entries(library.data.blocked); set($('people-summary'), `${f.length} followed, ${b.length} hidden`);
  rows('follows-list', f.map(([key, name]) => ({ title: name, detail: FEEDS[key.split(':')[0]], onOpen: () => { const feed = creatorFeed(key, name, { sensitive: !settings.safe }); if (feed) startFeed(tunedFeed(feed, { allow: allowed({ ...settings, language: '' }) })); }, onRemove: () => { library.unfollow(key); feedChanged = true; showPeople(); }, removeLabel: `Stop following ${name}` })), 'Nobody yet');
  rows('blocked-list', b.map(([key, name]) => ({ title: name, detail: FEEDS[key.split(':')[0]], onRemove: () => { library.unblock(key); feedChanged = true; showPeople(); }, removeLabel: `Show ${name} again` })), 'Nobody');
}
function showOwnFeeds() {
  const list = library.data.feeds; $('own-feeds').hidden = !list.length;
  rows('own-feeds-list', list.map(f => ({ title: f.name, detail: [f.source === 'mix' ? f.sources.map(id => FEEDS[MIX[id]]).join(', ') : FEEDS[f.source], f.topic].filter(Boolean).join(': '), onOpen: () => { settings.custom = f.id; void save(); applySettings(); startFeed(); }, onRemove: () => { library.removeFeed(f.id); if (settings.custom === f.id) { settings.custom = ''; void save(); } showOwnFeeds(); }, removeLabel: `Delete ${f.name}` })), '');
}

/* ---- one video ---- */
let subject = null, confirmed = false;
function showMore() {
  if (!subject || $('more-screen').hidden) return; const item = subject, name = creatorName(item), on = online(item) || item.id.startsWith('link:');
  set($('more-title'), item.title); set($('more-credit'), item.credit); set($('more-why'), item.why ? `Why it's here: ${item.why}` : '');
  $('more-dislike').hidden = $('more-hide').hidden = !on; $('more-follow').hidden = $('more-block').hidden = !item.creator || !online(item);
  set($('follow-label'), library.follows(item) ? `Stop following ${name}` : `Follow ${name}`); set($('block-label'), `Hide everything by ${name}`);
  $('more-page').hidden = !item.page; if (item.page) $('more-page').href = item.page;
  const may = mayDownload(item), state = offline.state(item), job = offline.active.get(item.id), kept = offline.has(item.id);
  $('more-download').disabled = kept || !may.ok && !job;
  set($('download-label'), kept ? 'Downloaded' : job ? `Stop downloading${job.total ? ` (${Math.round(100 * job.received / job.total)}%)` : ''}` : !may.ok ? `Can't download. ${may.reason}` : confirmed ? 'Download anyway' : state === 'failed' ? 'Try the download again' : 'Download to this phone');
  if (state === 'failed') set($('more-note'), offline.failed.get(item.id));
}
async function download() {
  const item = subject; if (offline.active.has(item.id)) return offline.cancel(item.id);
  const net = network(); set($('more-note'), '');
  if (settings.wifiOnly && net === 'cellular') { set($('more-note'), 'You are on mobile data. Connect to Wi-Fi, or change this under Privacy and downloads.'); return; }
  if (settings.wifiOnly && net === 'unknown' && !confirmed) { confirmed = true; set($('more-note'), "This phone doesn't say whether it is on Wi-Fi. Check first, because the download may use mobile data."); showMore(); return; }
  confirmed = false; const cues = settings.captions ? await captions.text(item) : '';
  try { await offline.download(item, { captionText: cues }); } catch { /* shown by showMore */ } showMore();
}

/* ---- introduction ---- */
const GUIDE = [
  ['glasses', 'Short videos on your glasses', 'The picture appears on your glasses and the sound comes from your phone, or from whatever it is playing through. Your phone finds and streams the videos.'],
  ['next', 'Browse without your phone', 'Use the button on your glasses or a compatible ring.', [['Pause, or play', 'Press, or select on a ring'], ['Next video', 'Press twice, or scroll down'], ['Previous video', 'Scroll up'], ['Like, save or hide', 'Pause, then choose from the menu'], ['Exit', 'Hold the button']]],
  ['feed', 'A feed that learns on your phone', 'My feed mixes free public sources. Choose them, add your interests or turn learning off in Settings. Nothing it learns is sent anywhere.'],
  ['pocket', 'Put your phone away', 'Pocket mode turns the screen black and ignores touches. Keep Source Shorts Player open and the phone unlocked: phones stop videos in apps you leave.'],
];
let guideAt = 0;
function showGuide(i = 0) {
  if ($('guide').hidden) open('guide'); guideAt = i; const [icon, title, text, list] = GUIDE[i]; setIcon($('guide-icon'), icon); set($('guide-title'), title); set($('guide-text'), text);
  $('guide-list').hidden = !list; $('guide-list').replaceChildren(...(list ?? []).map(([k, v]) => make('div', {}, make('dt', { textContent: k }), make('dd', { textContent: v }))));
  set($('guide-step'), `${i + 1} of ${GUIDE.length}`); set($('guide-next'), i + 1 < GUIDE.length ? 'Continue' : 'Done'); $('guide').scrollTop = 0;
}

/* ---- time spent, once per second ---- */
const spent = { day: '', seconds: 0, session: 0 };
function countTime() {
  const day = new Date().toDateString(); if (spent.day !== day) Object.assign(spent, { day, seconds: 0 });
  if (player.code !== STATE.playing) return; spent.seconds++; spent.session++;
  const limit = Number(settings.reminder) * 60; if (!limit || spent.session < limit) return;
  spent.session = 0; player.pause(); const text = `${settings.reminder} minutes watched`; player.notice(text); warning = `You've watched for ${settings.reminder} minutes. Press play to continue.`; render();
}
function savePower() {
  const level = link.report?.battery || link.info?.battery || 0, low = settings.battery && level > 0 && level < 20; link.maxFps = low ? 20 : 30;
}

async function pocket(on) {
  const cover = $('cover'); cover.hidden = !on; $('watch').inert = on; cover.classList.remove('quiet');
  if (!on) { await wakeLock?.release().catch(() => {}); wakeLock = null; return; }
  setTimeout(() => cover.classList.add('quiet'), 2500);
  try { wakeLock = await navigator.wakeLock.request('screen'); } catch { /* a playing video also keeps an iPhone awake */ }
}

const last = {};
function showStats() {
  const r = link.report, s = link.stats, now = performance.now();
  if (r && last.r && r.glassMs !== last.r.glassMs) {
    const g = ((r.glassMs - last.r.glassMs) >>> 0) / 1000, t = (now - last.now) / 1000;
    if (g > 0 && !$('advanced-screen').hidden) {
      const rows = { 'Frames shown per second': ((r.presented - last.r.presented) / g).toFixed(1), 'Sent': `${((s.bytes - last.bytes) / t / 1000).toFixed(1)} KB/s of ${(link.rate / 1000).toFixed(0)} allowed`,
        'Skipped by phone (link busy)': s.linkSkips, 'Skipped on glasses (late)': r.skipped, 'Lost frames': r.dropped,
        'Encode time': `${(s.encodeMs / Math.max(1, s.sent)).toFixed(1)} ms`, 'Decode time': `${(r.decodeMs / Math.max(1, r.received - r.dropped)).toFixed(1)} ms`,
        'Draw time': `${(r.blitMs / Math.max(1, r.presented)).toFixed(1)} ms`, 'Delay to lenses': `${Math.round(link.playout)} ms`, 'Round trip': `${Math.round(link.rtt ?? 0)} ms`,
        'Decoding work': `${((link.workRate ?? 0) / 1e6).toFixed(0)} of ${(link.capacity / 1e6).toFixed(0)} million/s`, 'Picture': link.encoder ? `${link.encoder.width}×${link.encoder.height}` : '' };
      $('stats').replaceChildren(...Object.entries(rows).map(([k, v]) => { const a = document.createElement('dt'), b = document.createElement('dd'); a.textContent = k; b.textContent = v; const row = document.createElement('div'); row.append(a, b); return row; }));
    }
  }
  if (r) Object.assign(last, { r, now, bytes: s.bytes });
}

function bind() {
  document.querySelectorAll('i[data-icon]').forEach(i => setIcon(i, i.dataset.icon));
  document.querySelectorAll('[data-close]').forEach(b => { b.onclick = close; });
  addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
  $('open-feed').onclick = () => { applySettings(); showOwnFeeds(); $('keep-feed-form').hidden = true; open('feed-screen'); };
  $('open-settings').onclick = () => { applySettings(); open('settings-screen'); }; $('open-advanced').onclick = () => open('advanced-screen');
  $('start').onclick = () => startFeed();
  $('feed').addEventListener('submit', e => { e.preventDefault(); readFeedForm(); void save(); startFeed(); });
  $('feed').addEventListener('change', e => { if (e.target.name === 'source') showFeedFields(); });
  $('toggle').onclick = toggle; $('next').onclick = () => { player.unlock(); player.next(); }; $('previous').onclick = () => { player.unlock(); player.previous(); };
  $('files').addEventListener('change', () => {
    if (!$('files').files.length) return; // cancelled
    localFiles.forEach(f => URL.revokeObjectURL(f.sources[0].url));
    localFiles = [...$('files').files].map((f, i) => ({ id: `file:${i}:${f.name}`, title: f.name.replace(/\.\w+$/, ''), credit: 'On this phone', sources: [{ url: URL.createObjectURL(f), type: '' }] }));
    $('files-name').textContent = localFiles.length === 1 ? localFiles[0].title : `${localFiles.length} videos`; $('feed-error').textContent = '';
  });
  $('offset').addEventListener('input', () => { const v = Number($('offset').value), k = $('offset-for').value; if (k) settings.offsets = { ...settings.offsets, [k]: v }; else settings.offset = v; set($('offset-value'), `${v} ms`); player.setAudioOffset(v); });
  $('offset').addEventListener('change', save);
  $('offset-for').addEventListener('change', showOffset);
  $('sync').onclick = () => { player.unlock(); memory = null; void player.start(filesFeed([syncTest(location.href)])); };
  const change = (id, value) => {
    settings[id] = value; void save();
    if (id === 'battery') savePower(); if (id === 'history' && !value) { library.clearHistory(); }
    if (id in MIX || ['personal', 'interests', 'safe', 'oneLanguage', 'hideWords'].includes(id)) feedChanged = true;
    const before = link.options; applySettings(); if (link.options !== before) link.applyOptions();
  };
  for (const id of SWITCHES) $(id).addEventListener('change', () => {
    const on = $(id).checked;
    if (id in MIX) {
      const last = !on && !Object.keys(MIX).some(x => x !== id && settings[x]); $('sources-note').hidden = !last;
      if (last) { $(id).checked = true; return; }
    }
    // Showing sensitive videos takes a second, deliberate step.
    if (id === 'safe' && !on) { $(id).checked = true; $('adult').hidden = false; $('adult-no').focus(); return; }
    change(id, on);
  });
  $('adult-yes').onclick = () => { change('safe', false); $('safe').focus(); }; $('adult-no').onclick = () => { $('adult').hidden = true; $('safe').focus(); };
  for (const id of FIELDS) if (id !== 'offset') $(id).addEventListener('change', () => change(id, $(id).value));
  for (const name of ['picture', 'look', 'framing']) document.querySelectorAll(`[name=${name}]`).forEach(r => r.addEventListener('change', () => change(name, r.value)));
  document.querySelectorAll('[data-open]').forEach(b => { b.addEventListener('click', () => { if (b.dataset.open === 'people-screen') showPeople(); if (b.dataset.open === 'feed-settings') showPeople(); if (b.dataset.open === 'privacy-settings') set($('storage-used'), `${size(offline.used)} used`); if (b.dataset.open === 'playback-settings') set($('today'), `Watched today: ${Math.round(spent.seconds / 60)} min since you opened the app`); open(b.dataset.open); }); });
  $('like').onclick = like; $('keep').onclick = keep;
  $('open-more').onclick = () => { subject = player.item; confirmed = false; set($('more-note'), ''); open('more-screen'); showMore(); };
  $('more-dislike').onclick = () => { if (subject === player.item) dislike(); else { library.like(subject, false); react(subject, 'dislike'); } close(); };
  $('more-hide').onclick = () => { close(); dismiss(subject); };
  $('more-follow').onclick = () => { if (library.follow(subject)) react(subject, 'follow'); feedChanged = true; showMore(); };
  $('more-block').onclick = () => { library.block(subject); close(); dismiss(subject); };
  $('more-download').onclick = () => void download();
  $('open-library').onclick = () => { open('library-screen'); showLibrary(); };
  document.querySelectorAll('[data-tab]').forEach(b => { b.onclick = () => { tab = b.dataset.tab; showLibrary(); }; });
  $('clear-history').onclick = () => { library.clearHistory(); said('clear-history', 'Cleared'); };
  $('clear-downloads').onclick = async () => { await offline.clear(); set($('storage-used'), `${size(offline.used)} used`); said('clear-downloads', 'Deleted'); };
  $('keep-feed').onclick = () => { $('keep-feed-form').hidden = false; $('feed-title').value = $('topic').value.trim() || FEEDS[chosen()]; $('feed-title').focus(); };
  $('keep-feed-ok').onclick = () => {
    const source = chosen(); if (!hasTopic(source)) { set($('feed-error'), 'Only online feeds can be saved'); return; }
    readFeedForm(); const f = library.addFeed({ name: $('feed-title').value, source, topic: $('topic').value.trim(), sources: Object.keys(MIX).filter(id => settings[id]) }); settings.custom = f.id; void save(); $('keep-feed-form').hidden = true; showOwnFeeds(); $('own-feeds').scrollIntoView();
  };
  let dragging = false; $('seek').addEventListener('input', () => { dragging = true; const p = player.progress; if (p) set($('time-now'), clock(p.duration * $('seek').value / 1000)); });
  $('seek').addEventListener('change', () => { dragging = false; const p = player.progress; if (p) player.seek(p.duration * $('seek').value / 1000); }); showProgress = () => { const p = player.progress; $('seek').disabled = !p; if (!p) { set($('time-now'), '0:00'); set($('time-all'), '0:00'); $('seek').value = 0; return; } if (dragging) return; $('seek').value = Math.round(1000 * p.time / p.duration); set($('time-now'), clock(p.time)); set($('time-all'), clock(p.duration)); };
  $('show-guide').onclick = () => showGuide(); $('guide-next').onclick = () => { if (guideAt + 1 < GUIDE.length) showGuide(guideAt + 1); else close(); };
  $('forget').onclick = () => { taste = new Taste(); feedChanged = true; void saveTaste(); said('forget', 'Forgotten'); };
  $('pocket').onclick = () => { player.unlock(); void pocket(true); };
  let timer; const cover = $('cover');
  cover.addEventListener('pointerdown', e => { e.preventDefault(); cover.classList.remove('quiet'); timer = setTimeout(() => pocket(false), 1000); });
  for (const type of ['pointerup', 'pointercancel', 'pointerleave']) cover.addEventListener(type, () => { clearTimeout(timer); setTimeout(() => cover.classList.add('quiet'), 1500); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !cover.hidden) void pocket(true); });
  $('bench').onclick = async () => {
    $('bench').disabled = true;
    try {
      const result = await runBenchmark({ gm, link, player, place: $('place').value, progress: name => { $('bench').textContent = `Measuring ${name}`; } });
      $('result').hidden = false; $('result').value = JSON.stringify(result, null, 1); $('result').select();
    } finally { $('bench').disabled = false; $('bench').textContent = 'Run benchmark'; }
  };
}

async function watchConnection() {
  try { bluetooth = (await gm.device.getInfo()).connected ?? null; } catch { /* optional permission */ }
  try {
    gm.device.onConnection(e => { bluetooth = e.connected === true; if (!bluetooth) link.drop(); render(); });
    await gm.device.subscribeEvents(['connection']);
  } catch { /* the missing reports still show a lost connection */ }
  render();
}

try {
  await gm.ready();
  try { const { value } = await gm.storage.get('settings'); settings = migrate(value); taste = new Taste((await gm.storage.get('taste')).value); library.load((await gm.storage.get('library')).value); } catch { canStore = false; }
  link = new GlassesLink(gm, {
    onControl: control,
    onInput: m => { $('input').textContent = `${m.source === 'accessory' ? 'Ring' : 'Button'}: ${m.key}, action ${m.phase}${m.source === 'accessory' ? `, device ${m.device}, axis ${m.axis}, value ${m.value}` : ''}`; },
    onReport: m => { if (player && m.callActive !== holds.has('call')) hold('call', m.callActive); },
    // Without glasses there is nothing to watch, so do not play on unseen.
    onStatus: s => { if (s === 'ready') { closed = false; bluetooth = bluetooth === false ? true : bluetooth; hold('lost', false); } else if (!closed) hold('lost', true); render(); },
  });
  player = new ShortsPlayer({ link, videos: [...document.querySelectorAll('video')], captions, onChange: render, onWatched: watched });
  player.videos.forEach(v => { v.muted = false; });
  // Languages by their own names, the phone's first.
  $('captionLanguage').append(make('option', { value: '', textContent: `Same as phone (${languageName(phoneLanguage())})` }), ...['en', 'es', 'fr', 'de', 'it', 'pt', 'nl', 'pl', 'tr', 'ru', 'uk', 'ar', 'hi', 'ja', 'ko', 'zh'].map(l => make('option', { value: l, textContent: languageName(l) })));
  applySettings(); bind(); render(); setInterval(() => { showStats(); render(); }, 500); setInterval(() => { countTime(); savePower(); }, 1000);
  if (!settings.welcomed) showGuide();
  gm.on('runtime.lifecycleChanged', ({ state }) => {
    if (state === 'suspended') { hold('host', true); link.suspend(true); }
    else if (state === 'running') { link.suspend(false); hold('host', false); }
  });
  void watchConnection();
  // Exposed for automated browser checks and on-device debugging.
  globalThis.shorts = { gm, link, player, runBenchmark, library, offline, captions, spent };
  addEventListener('pagehide', () => { player.close(); link.close(); gm.close(); });
} catch (error) { $('message').className = 'live error'; $('message').textContent = `Could not start. Close the app and open it again. (${error.message})`; }
