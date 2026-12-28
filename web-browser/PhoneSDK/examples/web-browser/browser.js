// The browser itself: tabs, history, modes, menus on the glasses, forms and find.
import { ACT, KIND, MODE, SET, closeEntry, closePanel, entryMessage, panelMessage, settingsMessage, suggestMessage } from './protocol.js';
import { PageError, SEARCH, hostOf, resolveInput } from './net.js';
import { describe, fieldLabel, find, findArticle, interactiveView, parsePage, readerView, searchView, submission, suggestMode } from './page.js';
import { VisualPage, calmed, imagePixels, loadImage } from './visual.js';
import { encodeStrip } from './strip.js';
import { spoken } from './voice.js';
const PANEL = { menu: 1, tabs: 2, bookmarks: 3, history: 4, options: 5, size: 6, leave: 7, modes: 8, link: 9 }, ENTRY = { address: 1, find: 2, field: 3 };
export const MODES = { reader: 'Reader', interactive: 'Interactive', visual: 'Visual' };
const FILES = /\.(zip|dmg|exe|pkg|apk|iso|mp3|mp4|mov|avi|mkv|docx?|xlsx?|pptx?|epub|rar|7z|tar|gz|csv)(\?|#|$)/i;
let tabNumber = 0;
const newTab = (isPrivate = false) => ({ id: ++tabNumber, isPrivate, stack: [], at: -1, page: null, mode: null, title: 'New tab' });

export class Browser {
  constructor({ link, net, store, helper, voice = null, on = {}, makeVisual = (...a) => new VisualPage(...a) }) {
    Object.assign(this, { link, net, store, helper, voice, on, makeVisual, tabs: [newTab()], current: 0, panel: null, entry: null, timings: null });
    Object.assign(link.on, { action: m => this.#action(m), text: m => this.#text(m), view: m => this.#view(m), first: ms => { if (this.timings) { this.timings.glasses = Math.round(ms); this.on.change?.(); } }, noMemory: () => { this.link.status('Not enough memory for pictures'); this.setMode('reader'); } });
  }
  get tab() { return this.tabs[this.current]; }
  get settings() { return this.store.settings; }
  get entryNow() { return this.tab.stack[this.tab.at] ?? null; }
  changed() { this.store.tabs = this.tabs.filter(t => !t.isPrivate && t.at >= 0 && /^http/.test(t.stack[t.at].url)).map(t => ({ url: t.stack[t.at].url, title: t.title })); if (!this.tab.isPrivate) this.store.save(); this.on.change?.(); }

  sendSettings() {
    const s = this.settings, flags = (s.large ? SET.large : 0) | (s.rawInput ? SET.rawInput : 0) | (s.gestures ? SET.gestures : 0) | (s.cursor ? SET.cursor : 0) | (s.airy ? SET.airy : 0) | (s.swapX ? SET.swapX : 0) | (s.swapY ? SET.swapY : 0);
    this.link.send(settingsMessage({ flags, lines: s.lines, speed: s.speed, map: s.map }));
  }
  start() { if (this.settings.restore && this.store.tabs.length) { this.tabs = this.store.tabs.map(t => { const x = newTab(); x.stack = [{ url: t.url }]; x.at = 0; x.title = t.title; return x; }); this.current = 0; this.reload(false); } else this.home(); }
  home() { return this.open('about:home'); }
  // ---- loading
  async open(input, { replace = false, quiet = false } = {}) {
    const url = resolveInput(input, this.settings.engine); if (!url) return;
    if (FILES.test(url)) return this.#file(url);
    const t = this.tab; this.#remember();
    if (!replace) { t.stack = [...t.stack.slice(0, t.at + 1), { url }].slice(-50); t.at = t.stack.length - 1; } else t.stack[t.at] = { url };
    return this.#load({ quiet });
  }
  stop() { if (!this.loading) return false; this.loading.abort(); this.loading = null; this.link.status('Stopped'); this.on.change?.(); return true; }
  async #load({ reload = false, quiet = false, from = null } = {}) {
    this.loading?.abort(); const work = this.loading = new AbortController(), t = this.tab, e = this.entryNow, start = performance.now(); this.error = null; this.problem = null;
    if (e.url.startsWith('about:')) { this.loading = null; return this.#show(t, this.#homePage()); }
    if (!quiet) this.link.status(`Opening ${hostOf(e.url)}`, true); this.on.change?.();
    try {
      const got = from ? await from(work.signal) : await this.net.load(e.url, { signal: work.signal, reload, isPrivate: t.isPrivate }); if (work.signal.aborted) return;
      this.timings = { network: Math.round(performance.now() - start), via: got.via, cached: !!got.cached }; const page = parsePage(got.html, got.url); Object.assign(page, { via: got.via, live: got.live });
      e.url = got.url + (new URL(e.url).hash && !got.url.includes('#') ? new URL(e.url).hash : ''); e.title = page.title; if (!t.isPrivate && !reload) this.store.visit(got.url, page.title);
      await this.#show(t, page, { signal: work.signal }); this.timings.total = Math.round(performance.now() - start);
    } catch (x) {
      if (work.signal.aborted) return;
      this.problem = x instanceof PageError ? x : new PageError('failed', 'This page could not be shown', x.message); this.#showProblem(t);
    } finally { if (this.loading === work) this.loading = null; this.changed(); }
  }
  #showProblem(t) {
    const e = this.entryNow, p = this.problem, row = (text, target) => ({ text, target }), rows = [row('Try again', { type: 'do', run: () => this.reload() })];
    if (t.at > 0) rows.push(row('Go back', { type: 'do', run: () => this.back() })); rows.push(row('Open on the phone', { type: 'do', run: () => this.on.handoff?.(e.url) }), row('Address or search', { type: 'do', run: () => this.askAddress() }));
    if (p.code === 'refused') rows.unshift(...rows.splice(rows.findIndex(r => r.text === 'Open on the phone'), 1)); // trying again seldom helps
    this.#list(t, { title: p.message, note: p.detail || hostOf(e.url), rows });
  }
  #list(t, { title, note, rows, headings = {} }) {
    const blocks = [{ kind: KIND.title, text: title, spans: [] }], links = []; if (note) blocks.push({ kind: KIND.note, text: note, spans: [] });
    rows.forEach((r, i) => { if (headings[i]) blocks.push({ kind: KIND.heading, text: headings[i], spans: [] }); links.push(r.target); const text = [...r.text].slice(0, 150).join(''); blocks.push({ kind: KIND.row, text, spans: [[0, [...text].length, links.length - 1]] }); });
    this.#drop(t); t.page = null; t.mode = 'interactive'; t.view = { blocks, links }; t.title = title; this.#present(t, true);
  }
  #homePage() {
    const s = this.store, rows = [{ text: 'Search or type an address', target: { type: 'do', run: () => this.askAddress() } }], headings = {};
    if (s.bookmarks.length && !this.tab.isPrivate) { headings[rows.length] = 'Bookmarks'; for (const b of s.bookmarks.slice(0, 12)) rows.push({ text: b.title || hostOf(b.url), target: { type: 'link', href: b.url } }); }
    if (s.history.length && !this.tab.isPrivate) { headings[rows.length] = 'Recent'; for (const h of s.history.slice(0, 10)) rows.push({ text: h.title || hostOf(h.url), target: { type: 'link', href: h.url } }); }
    if (!s.bookmarks.length) { headings[rows.length] = 'Good places to start'; for (const [text, href] of [['Wikipedia', 'https://en.wikipedia.org/wiki/Main_Page'], ['Hacker News', 'https://news.ycombinator.com/'], ['BBC News', 'https://www.bbc.com/news'], ['The Guardian', 'https://www.theguardian.com/international']]) rows.push({ text, target: { type: 'link', href } }); }
    return { list: { title: this.tab.isPrivate ? 'Private tab' : 'Source Web Browser', note: this.tab.isPrivate ? 'Not kept in history or bookmarks' : '', rows, headings } };
  }
  #drop(t) { t.visual?.close(); t.visual = null; }
  async #show(t, page, { signal, mode } = {}) {
    if (page.list) { this.#list(t, page.list); t.title = page.list.title; this.changed(); return; }
    this.#drop(t); t.page = page; t.title = page.title; t.finding = null; const site = this.store.sites[hostOf(page.url)], wanted = mode ?? (this.settings.mode !== 'auto' ? this.settings.mode : site ?? suggestMode(page));
    await this.#build(t, wanted, signal); if (signal?.aborted || t !== this.tab) return;
    const e = this.entryNow, hash = new URL(e.url).hash.slice(1); this.#present(t, false, e.mode === t.mode ? e.place : hash ? this.#anchor(t, hash) : null); this.changed();
  }
  async #build(t, mode, signal) {
    const start = performance.now(), page = t.page; this.#drop(t); t.mode = mode;
    if (mode === 'visual') {
      this.link.status('Drawing the page', true); const v = this.makeVisual(page, { width: this.settings.zoom, images: this.settings.images, calm: this.settings.calm, imageService: this.settings.imageService && !t.isPrivate && this.settings.reader === true });
      try { await v.layout({ signal }); if (!v.height) throw new Error('empty'); t.visual = v; v.onChange = (first, count) => { if (this.tab === t && t.visual === v && this.link.page?.visual === v) this.link.refresh(first, count); }; t.view = { links: v.links }; } catch (e) { v.close(); if (signal?.aborted) throw e; t.mode = 'reader'; t.view = readerView(page); }
    } else if (mode === 'interactive') t.view = searchView(page) ?? interactiveView(page);
    else { const root = findArticle(page.doc); t.view = readerView(page, { root: root ?? page.doc.body, images: this.settings.images }); if (t.view.blocks.length < 3) t.view = interactiveView(page), t.mode = 'interactive'; }
    if (this.timings) this.timings.layout = Math.round(performance.now() - start);
  }
  #present(t, quiet, place) {
    const v = t.view, label = quiet ? '' : `${MODES[t.mode]}${t.isPrivate ? ', private' : ''}`; this.panel = null;
    const source = t.visual ? { mode: MODE.picture, visual: t.visual, total: Math.max(32, t.visual.height), title: label, strip: i => t.visual?.strip(i), targets: (a, b) => t.visual.targets(a, b) }
      : { mode: MODE.text, total: v.blocks.length, pick: t.mode === 'interactive', title: label, block: i => v.blocks[i], picture: i => v.blocks[i].image && (() => this.#picture(v.blocks[i])) };
    if (quiet) this.link.status(''); this.link.show(source, { start: place?.[0] ?? 0, offset: place?.[1] ?? 0 }); this.on.change?.();
  }
  async #picture(block) {
    try {
      const image = await loadImage(block.image, { resize: 400, service: this.settings.imageService && !this.tab.isPrivate && this.settings.reader === true }), p = imagePixels(this.settings.calm ? calmed(image, 340) : image, 340, 190); if (p.width < 60 || p.height < 40) return null;
      block.width = p.width; block.height = p.height; this.link.refresh(this.tab.view.blocks.indexOf(block)); return { width: p.width, height: p.height, data: encodeStrip(p.pixels, p.width, p.height) };
    } catch { return null; } // the description stays
  }
  #anchor(t, id) { let e; try { e = t.page.doc.getElementById(decodeURIComponent(id)); } catch { return null; } if (!e || t.visual) return null; const text = e.textContent.trim().slice(0, 40); const i = text ? t.view.blocks.findIndex((b, n) => n > 1 && b.text.startsWith(text.slice(0, 30))) : -1; return i > 0 ? [i, 0] : null; }
  #remember() { const e = this.entryNow; if (e && this.link.page) { e.place = [this.link.page.top, this.link.page.offset]; e.mode = this.tab.mode; } }
  #view(m) { this.position = m; this.on.view?.(m); }

  // ---- commands, shared by the glasses menu and the phone
  back() { const t = this.tab; if (this.stop()) return true; if (t.at <= 0) return false; this.#remember(); t.at--; this.#load(); return true; }
  forward() { const t = this.tab; if (t.at >= t.stack.length - 1) { this.link.status('Nothing ahead'); return false; } this.#remember(); t.at++; this.#load(); return true; }
  reload(fresh = true) { if (this.entryNow) this.#load({ reload: fresh }); }
  async setMode(mode) {
    const t = this.tab; if (!t.page) return this.link.status('Open a page first'); const host = hostOf(t.page.url); this.#remember();
    if (this.settings.mode === 'auto' && !t.isPrivate) { this.store.sites[host] = mode; const all = Object.keys(this.store.sites); if (all.length > 200) delete this.store.sites[all[0]]; }
    await this.#build(t, mode); if (t === this.tab) this.#present(t, false); this.changed();
  }
  async zoom(width) { this.settings.zoom = width; this.store.save(); if (this.tab.visual) { await this.#build(this.tab, 'visual'); this.#present(this.tab, false); } this.on.change?.(); }
  set(key, value) { this.settings[key] = value; this.store.save(); this.sendSettings(); this.on.change?.(); }
  addTab(isPrivate = false, url = 'about:home') { if (this.tabs.length >= 12) { this.link.status('Close a tab first'); return; } this.#remember(); this.loading?.abort(); this.#drop(this.tab); this.tabs.push(newTab(isPrivate)); this.current = this.tabs.length - 1; return this.open(url); }
  selectTab(i) { if (!this.tabs[i] || i === this.current) return; this.#remember(); this.loading?.abort(); this.#drop(this.tab); this.current = i; this.#load(); }
  closeTab(i = this.current) {
    const gone = this.tabs[i]; if (!gone) return; this.#drop(gone); if (i === this.current) this.loading?.abort(); this.tabs.splice(i, 1);
    if (gone.isPrivate && !this.tabs.some(t => t.isPrivate)) { this.net.forget(); if (this.settings.helperOn) this.helper?.clear(true).catch(() => {}); }
    if (!this.tabs.length) { this.tabs.push(newTab()); this.current = 0; return this.home(); }
    const moved = i <= this.current; if (moved) this.current = Math.max(0, this.current - 1); if (i === this.current || moved) this.#load(); this.changed();
  }
  bookmark() { const p = this.tab.page; if (!p) return this.link.status('Open a page first'); this.link.status(this.store.toggleBookmark(p.url, p.title) ? 'Bookmarked' : 'Bookmark removed'); this.changed(); }
  askAddress(text = '') { this.#ask(ENTRY.address, 'Search or address', text); }
  #ask(id, title, text = '', { secret = false, element = null } = {}) { this.panel = null; this.entry = { id, title, element, secret, text }; this.link.send(entryMessage(id, title, text, secret)); this.on.entry?.(this.entry); }
  // Text typed on the phone for the question that is open on the glasses.
  answer(text) { const e = this.entry; if (!e) return; this.link.send(closeEntry()); this.#entered(e, text); }
  cancelEntry() { if (!this.entry) return; this.entry = null; this.link.send(closeEntry()); this.on.entry?.(null); }

  find(text, step = 0) {
    const t = this.tab; if (!t.view) return 0;
    if (!step || !t.finding) t.finding = { text, at: 0, hits: t.visual ? t.visual.search(text) : find(t.view.blocks, text) };
    const f = t.finding; if (!f.hits.length) { this.link.status(`"${text}" is not on this page`); t.finding = null; return 0; }
    f.at = (f.at + step + f.hits.length) % f.hits.length; this.link.go(f.hits[f.at], 0); this.link.status(`${f.at + 1} of ${f.hits.length}: ${f.text}`); this.on.change?.(); return f.hits.length;
  }

  // ---- menus on the glasses
  #open(id, title, rows, chosen = 0) { const list = rows.slice(0, 40); this.entry = null; this.panel = { id, rows: list }; this.link.send(panelMessage(id, title, list.map(r => r[0]), Math.max(0, Math.min(chosen, list.length - 1)))); }
  menu() {
    const t = this.tab, page = t.page, rows = []; if (this.loading) rows.push(['Stop loading', () => this.stop()]);
    if (t.finding) rows.push(['Next match', () => this.find(t.finding.text, 1)], ['Previous match', () => this.find(t.finding.text, -1)]);
    rows.push(['Search or address', () => this.askAddress()]); if (t.at > 0) rows.push(['Back', () => this.back()]); if (t.at < t.stack.length - 1) rows.push(['Forward', () => this.forward()]);
    if (page) rows.push([`View: ${MODES[t.mode]}`, () => this.modes()], ['Find on page', () => this.#ask(ENTRY.find, 'Find on page')], [this.store.bookmarked(page.url) ? 'Remove bookmark' : 'Bookmark this page', () => this.bookmark()], ['Reload', () => this.reload()]);
    rows.push([`Tabs (${this.tabs.length})`, () => this.tabList()], ['Bookmarks', () => this.places('bookmarks')]); if (!t.isPrivate) rows.push(['History', () => this.places('history')]);
    rows.push([t.visual ? 'Zoom' : 'Text size', () => this.sizes()], [this.settings.cursor ? 'Head cursor: on' : 'Head cursor: off', () => this.set('cursor', !this.settings.cursor)]);
    if (page) rows.push(['Open on the phone', () => { this.on.handoff?.(this.entryNow.url); this.link.status('Ready on the phone'); }]); rows.push(['Home', () => this.home()], ['Close browser', () => this.leave()]);
    this.#open(PANEL.menu, page ? page.title : 'Menu', rows);
  }
  modes() { const names = Object.keys(MODES), about = { reader: 'Reader: text to read', interactive: 'Interactive: links and forms', visual: 'Visual: the page as designed' }; this.#open(PANEL.modes, 'View', names.map(m => [about[m], () => this.setMode(m)]), names.indexOf(this.tab.mode)); }
  tabList() { this.#open(PANEL.tabs, 'Tabs', [...this.tabs.map((t, i) => [`${t.isPrivate ? 'Private: ' : ''}${t.title}`, () => this.selectTab(i)]), ['New tab', () => this.addTab()], ['New private tab', () => this.addTab(true)], ['Close this tab', () => this.closeTab()]], this.current); }
  places(what) { const list = this.store[what]; this.#open(PANEL[what], what === 'history' ? 'History' : 'Bookmarks', list.length ? list.slice(0, 40).map(x => [x.title || hostOf(x.url), () => this.open(x.url)]) : [['Nothing here yet', () => {}]]); }
  sizes() {
    if (this.tab.visual) { const list = [[300, 'Largest'], [400, 'Phone page'], [600, 'Smaller'], [980, 'Desktop page']]; return this.#open(PANEL.size, 'Zoom', list.map(([w, n]) => [n, () => this.zoom(w)]), Math.max(0, list.findIndex(x => x[0] >= this.settings.zoom))); }
    this.#open(PANEL.size, 'Text size', [['Standard', () => this.set('large', false)], ['Large', () => this.set('large', true)], [this.settings.airy ? 'Line spacing: wide' : 'Line spacing: narrow', () => this.set('airy', !this.settings.airy)]], this.settings.large ? 1 : 0);
  }
  leave() { this.on.leave?.(); this.#open(PANEL.leave, 'Close the browser?', [['Hold the button to close', () => {}], ['Stay', () => {}]], 1); }
  #backOrMenu() { if (!this.back()) this.link.status('First page. Hold to close.'); }
  #action(m) {
    switch (m.action) {
      case ACT.back: return this.#backOrMenu();
      case ACT.forward: return void this.forward();
      case ACT.menu: return this.menu();
      case ACT.reload: return this.reload();
      case ACT.address: return this.askAddress();
      case ACT.tabs: return this.tabList();
      case ACT.mode: { const all = Object.keys(MODES); return void this.setMode(all[(all.indexOf(this.tab.mode) + 1) % all.length]); }
      case ACT.exit: this.loading?.abort(); return this.on.exit?.();
      case ACT.suspend: return this.on.suspend?.(true);
      case ACT.resume: this.on.suspend?.(false); return this.link.resend();
      case ACT.close: this.panel = null; return;
      case ACT.item: { const row = this.panel?.id === m.id ? this.panel.rows[m.value] : null; if (!row) return; this.panel = null; this.link.send(closePanel()); return void row[1](); }
      case ACT.link: if (m.epoch === this.link.epoch) return void this.use(this.tab.view?.links[m.value]); return;
      default:
    }
  }
  // ---- using links and forms
  use(target) {
    if (!target) return;
    if (target.type === 'do') return target.run();
    if (target.type === 'image') return this.#image(target);
    if (target.type === 'press') return this.#press(target.element);
    if (target.type === 'submit') return this.#submit(target.form, null);
    if (target.type === 'link') {
      const here = this.entryNow?.url.split('#')[0], [to, hash] = target.href.split('#');
      if (hash && to === here) { const place = this.#anchor(this.tab, hash); if (place) this.link.go(...place); else this.link.status('That part is not shown in this view'); return; }
      return this.open(target.href);
    }
    const e = target.element, type = /^(input|button)$/.test(e.localName) ? e.type : e.localName;
    if (type === 'checkbox') { e.checked = !e.checked; return this.#fieldChanged(target); }
    if (type === 'radio') { for (const o of e.form ? [...e.form.elements].filter(x => x.type === 'radio' && x.name === e.name) : [e]) o.checked = o === e; return this.#fieldChanged(target); }
    if (type === 'select') { const options = [...e.options].filter(o => !o.disabled).slice(0, 40); return this.#open(PANEL.options, fieldLabel(e), options.map(o => [o.textContent.trim() || '(empty)', () => { o.selected = true; this.#fieldChanged(target); }]), options.findIndex(o => o.selected)); }
    if (/^(submit|image|button)$/.test(type)) return e.form && type !== 'button' ? this.#submit(e.form, e) : this.#press(e);
    if (type === 'reset') { e.form?.reset(); return this.#fieldChanged(target); }
    if (type === 'file') return this.link.status('Files can only be sent from the phone');
    if (type === 'password' && !this.tab.page?.live) return this.link.status('Signing in needs your own computer');
    this.#ask(ENTRY.field, fieldLabel(e), e.value, { secret: type === 'password', element: target });
  }
  #fieldChanged() {
    const t = this.tab; if (t.visual) { t.visual.strips.clear(); this.link.page.sent.clear(); return this.link.refresh(Math.floor(this.link.page.top / 32)); }
    t.view.links.forEach((l, n) => { if (l.type !== 'field') return; const i = t.view.blocks.findIndex(b => b.spans?.[0]?.[2] === n), text = [...describe(l.element)].slice(0, 150).join(''); if (i >= 0 && t.view.blocks[i].text !== text) { t.view.blocks[i] = { ...t.view.blocks[i], text, spans: [[0, [...text].length, n]] }; this.link.refresh(i); } });
  }
  #live(press) { const page = this.tab.page, number = e => +e.getAttribute('data-h'), values = [...page.doc.querySelectorAll('input[data-h],select[data-h],textarea[data-h]')].map(e => [number(e), /^(checkbox|radio)$/.test(e.type) ? e.checked : e.value]); return this.#load({ from: signal => this.helper.act(values, press && number(press), { signal, isPrivate: this.tab.isPrivate }) }); }
  #press(e) { return this.tab.page?.live ? this.#live(e) : this.link.status('This button needs your own computer'); }
  #submit(form, button) {
    const s = submission(form, button, this.tab.page.base); if (!s) return this.link.status('This form cannot be sent');
    if (s.invalid) return this.link.status(`Fill in ${fieldLabel(s.invalid)} first`);
    if (this.tab.page.live) return this.#live(button ?? form.querySelector('[type=submit],button:not([type])'));
    if (s.method !== 'get' || s.secret) return this.link.status('Sending this form needs your own computer');
    return this.open(s.url);
  }
  async #image(target) {
    const t = this.tab; this.link.status('Opening the image', true);
    try {
      const p = imagePixels(await loadImage(target.src, { resize: 1200, service: this.settings.imageService && !t.isPrivate && this.settings.reader === true }), 600, 350, true); if (t !== this.tab) return;
      this.#remember(); const full = new Uint8Array(600 * 352), x = (600 - p.width) >> 1, y = Math.max(0, (350 - p.height) >> 1); for (let r = 0; r < p.height; r++) full.set(p.pixels.subarray(r * p.width, (r + 1) * p.width), (y + r) * 600 + x);
      const e = this.entryNow; t.stack = [...t.stack.slice(0, t.at + 1), { url: e.url }]; t.at++; // back returns to the page
      this.link.show({ mode: MODE.picture, total: 350, title: target.alt || '', strip: i => encodeStrip(full, 600, 32, i * 32 * 600), targets: () => [] }); this.link.status(target.alt || '');
    } catch { this.link.status('This image cannot be shown'); }
  }
  #file(url) { this.on.download?.(url); this.link.status('This file waits on the phone'); }
  // ---- text from the glasses
  #text(m) {
    const e = this.entry; if (!e || e.id !== m.id) return;
    if (m.done === 0) { e.text = m.text; if (e.id === ENTRY.address) this.link.send(suggestMessage(m.id, this.store.suggest(m.text))); return this.on.entry?.(e); }
    if (m.done === 3) return void this.#speak(e);
    if (m.done === 2) { this.entry = null; return this.on.entry?.(null); }
    this.#entered(e, m.text);
  }
  #entered(e, text) {
    this.entry = null; this.on.entry?.(null);
    if (e.id === ENTRY.address) return void this.open(text);
    if (e.id === ENTRY.find) return void this.find(text);
    const f = e.element; f.element.value = text; this.#fieldChanged(f);
    // One search field alone: sending it is what was meant.
    const form = f.element.form; if (form && text && !e.secret && (f.element.type === 'search' || /^(q|query|search|s)$/i.test(f.element.name))) this.#submit(form, form.querySelector('[type=submit],button:not([type])'));
  }
  async #speak(e) {
    try { const text = spoken(await this.voice.listen({ language: navigator.language?.slice(0, 2), onState: s => this.link.status(s, true) }), e.id === ENTRY.address); this.link.status(''); this.#ask(e.id, e.title, text || e.text, e); if (!text) this.link.status('No words heard'); }
    catch (x) { this.link.status(x.message || 'Speech did not work'); this.#ask(e.id, e.title, e.text, e); }
  }
  close() { this.loading?.abort(); for (const t of this.tabs) this.#drop(t); this.link.close(); }
}
export { SEARCH };
