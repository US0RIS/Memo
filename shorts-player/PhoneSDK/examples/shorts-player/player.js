// Streams a feed. Three <video> elements take turns: the one being watched, the
// next one, already buffering, and either the one before or the one after that.
// Frames go through framing.js and picture.js to GlassesLink, and sound is
// delayed to match the lenses.
import { STATE } from './protocol.js';
import { Picture } from './picture.js';
import { Framing, thumbSize } from './framing.js';
import { cueAt, pages } from './captions.js';
const mediaType = source => source.type.split(';')[0];
export class ShortsPlayer {
  constructor({ link, videos, onChange = () => {}, onWatched = () => {}, captions = null, AudioContextImpl = globalThis.AudioContext ?? globalThis.webkitAudioContext, canvas = document.createElement('canvas') }) {
    Object.assign(this, { link, videos, onChange, onWatched, captions, AudioContextImpl, canvas });
    this.context2d = canvas.getContext('2d', { willReadFrequently: true });
    this.unreadable = new Set(); // media types whose pixels this browser withholds
    this.items = []; this.index = -1; this.feed = null; this.active = 0; this.token = 0;
    this.playing = false; this.wanted = false; this.code = STATE.idle; this.detail = ''; this.volume = 1; this.audioOffset = 0; this.continuous = true;
    this.loaded = videos.map(() => null); this.picture = new Picture(); this.framing = new Framing();
    this.speed = 1; this.saver = false; this.showCaptions = false; this.captionSize = 'standard'; this.avoidDouble = true; this.cues = null; this.dwell = 20;
    this.stats = { frames: 0, repeats: 0, captureMs: 0, pictureMs: 0, stalls: 0, cuts: 0 };
    videos.forEach((video, slot) => {
      video.crossOrigin = 'anonymous'; video.playsInline = true; video.setAttribute('playsinline', ''); video.preload = 'auto';
      video.addEventListener('ended', () => { if (slot === this.active) this.finished = true; if (slot === this.active && this.wanted) this.continuous && this.items.filter(x => !x.failed).length > 1 ? this.next() : this.#restart(); });
      video.addEventListener('waiting', () => { if (slot === this.active && this.playing) { this.stats.stalls++; this.#state(STATE.buffering); } });
      video.addEventListener('playing', () => { if (slot === this.active) { this.playing = true; this.anchor = null; this.#state(STATE.playing); } });
      video.addEventListener('error', () => this.#sourceFailed(slot));
    });
    // Hidden pages stop requestVideoFrameCallback; a timer keeps going if the
    // system still runs this page.
    this.watchdog = setInterval(() => this.#poll(), 33);
  }
  close() { clearInterval(this.watchdog); clearTimeout(this.prefetchTimer); this.closed = true; this.wanted = false; this.videos.forEach(v => { v.pause(); v.removeAttribute('src'); }); void this.audio?.close(); }
  get item() { return this.items[this.index]; }
  get video() { return this.videos[this.active]; }

  // Call directly from a tap: iOS requires a gesture for sound, per element.
  unlock() {
    if (!this.audio && this.AudioContextImpl) {
      try {
        this.audio = new this.AudioContextImpl({ latencyHint: 'interactive' });
        this.gain = this.audio.createGain(); this.delayNode = this.audio.createDelay(1.5);
        this.outlet = this.audio.createGain(); this.gain.connect(this.delayNode).connect(this.outlet).connect(this.audio.destination);
        for (const video of this.videos) this.audio.createMediaElementSource(video).connect(this.gain);
        this.#updateAudio();
      } catch (error) { console.warn('Sound delay unavailable', error); this.gain = null; }
    }
    void this.audio?.resume();
    this.videos.forEach((video, slot) => { if (slot !== this.active && video.src) video.play().then(() => { if (slot !== this.active) video.pause(); }, () => {}); });
  }

  async start(feed) {
    if (this.item) this.#left(1); const token = ++this.token; this.stopVideo();
    this.feed = feed; this.items = []; this.index = -1; this.loaded = this.videos.map(() => null); this.failures = 0; this.retry = null; this.blocked = false; this.searching = false;
    this.#open({ title: feed.name, credit: '', index: 0, total: 0 });
    this.onChange('loading');
    try { await this.#extend(token); } catch (error) {
      if (token === this.token) this.#fail('Check your connection', error.message, () => this.start(feed));
      return;
    }
    if (token !== this.token) return;
    if (!this.items.length) { this.#state(STATE.empty); return; }
    this.show(0);
  }
  stopVideo() { this.wanted = false; this.playing = false; this.videos.forEach(v => v.pause()); }
  // Changed settings: keep watching, and take the videos after this one from the new feed.
  refeed(feed, keep = () => true) {
    const current = this.item; if (!current) return this.start(feed);
    this.token++; this.feed = feed; this.extending = null; this.searching = false; this.items.length = this.index + 1;
    clearTimeout(this.prefetchTimer); this.loaded = this.loaded.map((x, slot) => slot === this.active ? x : null);
    if (!keep(current)) return this.start(feed);
    return this.#extend().then(() => { if (feed === this.feed) this.#prefetch(); }, e => this.onChange('warning', e.message));
  }
  // Tells how long a video was really watched. Going back says nothing about it.
  #left(direction) {
    const stayed = this.shownAt ? (performance.now() - this.shownAt) / 1000 : 20; this.dwell += (Math.min(40, stayed) - this.dwell) * 0.4; this.shownAt = performance.now();
    const item = this.item, seconds = this.finished ? this.video.duration : this.video.currentTime, duration = this.video.duration;
    if (item && !item.failed && direction > 0 && this.loaded[this.active]?.item === item && (this.finished || seconds > 0.3)) this.onWatched(item, seconds, duration);
    this.finished = false;
  }
  async #extend(token = this.token) {
    if (this.extending) return this.extending;
    const feed = this.feed;
    const extending = this.extending = (async () => {
      // Some result pages contain nothing suitable; look a little further.
      for (let i = 0; i < 4; i++) {
        const found = await feed.more(); if (feed !== this.feed) return;
        const known = new Set(this.items.map(x => x.id)), fresh = found.filter(x => !known.has(x.id));
        this.items.push(...fresh);
        if (fresh.length) break;
      }
      this.onChange('items');
    })().finally(() => { if (this.extending === extending) this.extending = null; });
    return extending;
  }

  #load(slot, index) {
    const item = this.items[index]; if (!item || this.loaded[slot]?.item === item) return;
    const video = this.videos[slot];
    const playable = item.sources.filter(s => !s.type || video.canPlayType(s.type) !== '');
    const sources = playable.length ? playable : item.sources, readable = s => this.unreadable.has(mediaType(s)) ? 1 : 0;
    this.loaded[slot] = { item, index, sources: [...sources].sort((a, b) => readable(a) - readable(b)), attempt: 0 };
    video.src = this.loaded[slot].sources[0].url; video.load();
  }
  #sourceFailed(slot, reason) {
    const entry = this.loaded[slot], video = this.videos[slot]; if (!entry || !video.getAttribute('src')) return;
    if (++entry.attempt < entry.sources.length) {
      video.src = entry.sources[entry.attempt].url; video.load();
      if (slot === this.active && this.wanted) void this.#play();
      return;
    }
    entry.item.failed = reason ?? 'These videos could not be loaded. Their website may not allow playback in other apps.';
    this.onChange('items');
    if (slot !== this.active || !this.wanted) return;
    if (++this.failures > 5 || !this.items.some(x => !x.failed)) {
      this.stopVideo();
      this.#fail('Try another feed on your phone', entry.item.failed, () => { this.failures = 0; for (const x of this.items) delete x.failed; this.loaded = this.videos.map(() => null); this.show(this.index); });
      return;
    }
    this.next();
  }

  show(index, direction = 1) {
    while (this.items[index]?.failed) index += direction;
    if (index < 0 || index >= this.items.length) { this.#state(this.code, index < 0 ? 'First video' : 'Last video'); return false; }
    this.#left(direction);
    this.video.pause(); this.playing = false; this.wanted = true; this.retry = null; this.index = index; this.anchor = null; this.lastTime = null;
    this.picture.reset(); this.framing.reset(); this.lookedAt = null; this.#silence();
    const item = this.items[index]; clearTimeout(this.prefetchTimer);
    let slot = this.loaded.findIndex(x => x?.item === item); if (slot < 0) { slot = this.#spare(index); this.#load(slot, index); } this.active = slot; this.video.playbackRate = this.speed;
    try { if (this.video.currentTime > 0.05) this.video.currentTime = 0; } catch { /* no metadata yet */ }
    this.#open({ title: item.title, credit: item.credit, index: index + 1, total: this.items.length }); this.onChange('item');
    this.#findCaptions(item); void this.#play();
    if (index + 4 >= this.items.length) this.#extend().catch(e => this.onChange('warning', e.message));
    return true;
  }
  async #play() {
    const video = this.video;
    try { await video.play(); this.blocked = false; this.#watch(video); this.#prefetch(); }
    catch (error) {
      if (video !== this.video || error.name === 'AbortError' || error.name === 'NotSupportedError') return;
      this.playing = false; this.wanted = false; this.blocked = true; this.#state(STATE.blocked);
    }
  }
  #prefetch() {
    // Leave the first seconds of bandwidth to the video being watched.
    clearTimeout(this.prefetchTimer);
    const again = () => { if (!this.closed) this.prefetchTimer = setTimeout(step, 1000); }, step = () => {
      const v = this.video, left = v.duration - v.currentTime; let n = this.index;
      // Saving data: only when this video is about to end.
      if (this.saver && !(left < 8)) return again();
      for (let i = 0; i < this.depth; i++) {
        do n++; while (this.items[n]?.failed); const item = this.items[n]; if (!item) return;
        const slot = this.loaded.findIndex(x => x?.item === item); if (slot < 0) { this.#load(this.#spare(n), n); return again(); }
        if (this.videos[slot].readyState < 3) return again(); // one at a time
      }
    };
    this.prefetchTimer = setTimeout(step, 600);
  }
  // Someone who skips quickly needs more videos ready than someone who watches.
  get depth() { return this.saver ? 1 : Math.min(this.videos.length - 1, this.dwell < 6 ? 2 : 1); }
  // The slot to reuse: an empty one, else the furthest from here, never the active one.
  #spare(index) {
    let best = -1, far = -1; this.loaded.forEach((x, slot) => { if (slot === this.active && this.items[this.index] === x?.item && x) return; const d = !x || !this.items.includes(x.item) ? 1e9 : Math.abs(x.index - index) + (x.index < index ? 0.5 : 0); if (d > far) { far = d; best = slot; } });
    return best < 0 ? (this.active + 1) % this.videos.length : best;
  }
  // Sound of the last video is still inside the delay line. Close the outlet
  // until what comes out belongs to the new video.
  #silence() {
    if (!this.outlet) return; const t = this.audio.currentTime, g = this.outlet.gain, until = t + (this.audioDelay ?? 0) / 1000;
    g.cancelScheduledValues(t); g.setTargetAtTime(0, t, 0.006); g.setTargetAtTime(1, until + 0.02, 0.02);
  }
  setSpeed(speed) { this.speed = speed; this.videos.forEach(v => { v.preservesPitch = true; v.defaultPlaybackRate = speed; v.playbackRate = speed; }); this.anchor = null; this.onChange('status'); }
  get progress() { const d = this.video?.duration; return this.item && d > 0 && Number.isFinite(d) ? { time: Math.min(d, this.video.currentTime), duration: d } : null; }
  seek(seconds) { if (!this.progress) return; this.video.currentTime = Math.max(0, Math.min(this.progress.duration - 0.2, seconds)); this.anchor = null; this.lastTime = null; this.lastCue = undefined; this.#silence(); }

  // Captions of the video being watched, split to fit beside or below it.
  #findCaptions(item) {
    this.cues = null; this.lastCue = undefined; if (!this.showCaptions || !this.captions) return;
    this.captions.load(item).then(cues => { if (this.item !== item) return; this.rawCues = cues; this.cues = cues; this.pagesFor = null; this.onChange('captions'); });
  }
  refreshCaptions() { if (this.item) { this.#findCaptions(this.item); if (!this.showCaptions) this.link.caption?.('', 0); } }
  #captionTick(video) {
    if (!this.showCaptions || !this.cues?.length) return;
    const p = this.shownSize, tall = !p || (600 - p.width * p.scale) / 2 >= 200, large = this.captionSize === 'large', key = `${tall}${large}`;
    if (this.pagesFor !== key) { this.pagesFor = key; this.paged = pages(this.cues, tall ? (large ? 38 : 60) : (large ? 62 : 80)); }
    // Text that is already part of the picture is not repeated.
    const cue = this.avoidDouble && this.framing.burnedIn ? null : cueAt(this.paged, video.currentTime);
    if (cue === this.lastCue || this.anchor == null) return; this.lastCue = cue;
    this.link.caption?.(cue?.text ?? '', this.anchor + video.currentTime * 1000 / this.speed, large);
  }
  next() {
    if (this.index + 1 < this.items.length) return this.show(this.index + 1);
    if (this.code === STATE.end) { this.#state(STATE.end); return false; }
    if (this.searching || !this.feed) return false;
    // Keep watching the last video while looking for more.
    const token = this.token, from = this.index; this.searching = true;
    if (this.video.ended) this.#state(STATE.loading);
    this.#extend().then(() => {
      if (token !== this.token || from !== this.index) return;
      let i = from + 1; while (this.items[i]?.failed) i++;
      if (this.items[i]) { this.show(i); return; }
      this.stopVideo(); this.retry = () => this.show(0); this.#state(STATE.end);
    }, error => { if (token === this.token && from === this.index) { this.stopVideo(); this.#fail('Check your connection', error.message, () => this.next()); } })
      .finally(() => { this.searching = false; });
    return true;
  }
  // After the end, "previous" returns to the video just watched.
  previous() { return this.code === STATE.end ? this.show(this.index) : this.show(this.index - 1, -1); }
  toggle() { if (this.retry) this.retry(); else if (this.wanted) this.pause(); else this.resume(); }
  pause() { if (!this.item || this.retry) return; this.wanted = false; this.playing = false; this.video.pause(); this.#state(STATE.paused); }
  resume() { if (!this.item || this.retry) return; this.wanted = true; void this.audio?.resume(); this.#state(this.playing ? STATE.playing : STATE.loading); void this.#play(); }
  #restart() { this.video.currentTime = 0; this.anchor = null; void this.#play(); }
  #open(meta) { this.code = STATE.loading; this.detail = ''; this.link.open(meta, STATE.loading); this.onChange('status'); }
  // detail goes to the glasses: a short notice, or the reason of a failure.
  #state(code, detail = '') { this.code = code; this.detail = detail; this.link.setState(code, detail); this.onChange('status'); }
  #fail(short, long, retry) { this.retry = retry; this.reason = long; this.#state(STATE.failed, `${short}. Press to try again.`); }

  // A short message on the glasses that leaves the state as it is.
  notice(text) { if (this.item) this.#state(this.code, text); }
  // Drops everything that keep() refuses, and moves on if that is the current one.
  skip(keep) {
    const current = this.item; this.items = this.items.filter((x, i) => i <= this.index || keep(x)); this.loaded = this.loaded.map(x => x && this.items.includes(x.item) ? x : null);
    if (current && !keep(current)) { this.shownAt = null; if (!this.next() && this.code !== STATE.end) this.#state(STATE.loading); } else this.#prefetch();
  }
  setVolume(v) { this.volume = Math.min(1, Math.max(0, v)); this.#updateAudio(); }
  setAudioOffset(ms) { this.audioOffset = ms; this.#updateAudio(); }
  // Sound must reach the ear when the frame reaches the lenses. Browsers do not
  // report Bluetooth speaker latency reliably, hence the manual offset.
  #updateAudio() {
    if (!this.gain) { this.videos.forEach(v => { v.volume = this.volume; }); return; }
    const t = this.audio.currentTime, output = (this.audio.outputLatency || this.audio.baseLatency || 0) * 1000;
    this.link.audioLag = Math.max(0, output - this.audioOffset);
    this.audioDelay = Math.min(1400, Math.max(0, this.link.playout + this.audioOffset - output));
    this.delayNode.delayTime.setTargetAtTime(this.audioDelay / 1000, t, 0.25);
    this.gain.gain.setTargetAtTime(this.volume, t, 0.03);
  }

  #watch(video) {
    if (!video.requestVideoFrameCallback || video.watching) return;
    video.watching = true;
    const frame = (now, meta) => {
      if (video !== this.video || !this.wanted) { video.watching = false; return; }
      video.requestVideoFrameCallback(frame);
      this.callbackAt = performance.now();
      this.#capture(video, meta.mediaTime, meta.expectedDisplayTime ?? now);
    };
    video.requestVideoFrameCallback(frame);
  }
  #poll() {
    const video = this.video, now = performance.now();
    this.#checkProgress(video, now);
    if (!this.wanted || !this.playing || video.paused || video.readyState < 2) return;
    this.#captionTick(video);
    if (now - (this.callbackAt ?? -1e9) > 200 && video.currentTime !== this.lastTime) this.#capture(video, video.currentTime, now);
    if (now - (this.audioAt ?? 0) > 1000) { this.audioAt = now; this.#updateAudio(); }
  }

  // Some networks stall a stream without any error event. Nudge it, then move
  // to the next rendition or video: nobody is looking at a pocketed phone.
  #checkProgress(video, now) {
    const p = this.stallWatch ??= {}, entry = this.loaded[this.active], key = entry && `${entry.item.id}:${entry.attempt}`;
    if (!this.wanted || !entry || p.key !== key || p.time !== video.currentTime || this.blocked) { Object.assign(p, { key, time: video.currentTime, at: now, nudged: false }); return; }
    if (now - p.at > 2500 && !p.nudged) { p.nudged = true; this.stats.stalls++; this.#state(STATE.buffering); void video.play().catch(() => {}); }
    if (now - p.at > 9000) { p.at = now; this.#sourceFailed(this.active, 'This video stopped loading'); }
  }

  #capture(video, mediaTime, displayTime) {
    const media = mediaTime * 1000;
    // Schedule by media time so callback jitter does not become judder.
    const estimate = displayTime - media / (video.playbackRate || 1);
    if (this.anchor == null || Math.abs(estimate - this.anchor) > 120) this.anchor = estimate;
    else this.anchor += (estimate - this.anchor) * 0.05;
    // Panel is nominally 30 Hz: drop alternate frames of 50/60 fps sources, and
    // of 30 fps ones when the link asks for fewer.
    if (this.lastTime != null && mediaTime > this.lastTime && (media - this.lastTime * 1000) / (video.playbackRate || 1) < 870 / (this.link.fps ?? 30)) { this.stats.repeats++; return; }
    if (!video.videoWidth || !this.link.ready()) return;
    this.lastTime = mediaTime;
    const start = performance.now();
    const whole = video.videoWidth / video.videoHeight; this.#look(video, whole, mediaTime);
    const view = this.framing.crop(whole, mediaTime / (video.playbackRate || 1)), vw = video.videoWidth * view.w, vh = video.videoHeight * view.h;
    const aspect = vw / vh, g = this.link.geometry(aspect), { width: w, height: h } = g;
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
    // Crop at most a few pixels to the block grid instead of distorting.
    let sw = vw, sh = vh, target = w / h;
    if (aspect > target) sw = sh * target; else sh = sw / target;
    let pixels;
    try {
      this.context2d.drawImage(video, video.videoWidth * view.x + (vw - sw) / 2, video.videoHeight * view.y + (vh - sh) / 2, sw, sh, 0, 0, w, h);
      pixels = this.context2d.getImageData(0, 0, w, h).data;
    } catch (error) {
      if (error.name !== 'SecurityError') throw error;
      // WebKit (iPhone) plays cross-origin WebM but never exposes its pixels,
      // even with CORS; MP4 and MOV are fine. The canvas stays locked: replace it.
      const entry = this.loaded[this.active], type = mediaType(entry.sources[entry.attempt]);
      if (type) this.unreadable.add(type);
      this.canvas = document.createElement('canvas'); this.context2d = this.canvas.getContext('2d', { willReadFrequently: true });
      this.#sourceFailed(this.active, 'This video cannot be shown on the glasses. Its website does not share the picture.'); return;
    }
    this.failures = 0;
    const began = performance.now(), f = this.framing.face, inside = f && { x: (f.x - view.x) / view.w, y: (f.y - view.y) / view.h, w: f.w / view.w, h: f.h / view.h };
    const luma = this.picture.process(pixels, w, h, { face: inside, bytes: this.link.budget / this.link.fps });
    if (this.picture.cut) { this.stats.cuts++; this.cutSeen = true; }
    const end = performance.now(); this.stats.pictureMs += end - began; this.stats.captureMs += end - start; this.stats.frames++;
    this.shownSize = g; this.link.sendFrame(luma, g, this.anchor + media / (video.playbackRate || 1), { cut: this.picture.cut });
  }

  // Five small looks per second are enough to follow a subject and find text.
  #look(video, aspect, time) {
    if (this.framing.mode === 'fit' && !(this.showCaptions && this.cues) && this.picture.preset === 'natural') return;
    const cut = this.cutSeen || this.lookedAt === null; if (!cut && Math.abs(time - this.lookedAt) < 0.2) return; this.lookedAt = time; this.cutSeen = false;
    const small = this.small ??= document.createElement('canvas').getContext('2d', { willReadFrequently: true }), size = thumbSize(aspect);
    const read = (w, h) => { if (small.canvas.width !== w || small.canvas.height !== h) { small.canvas.width = w; small.canvas.height = h; } small.drawImage(video, 0, 0, w, h); return small.getImageData(0, 0, w, h).data; };
    try {
      const w = aspect < 1 ? 184 : 280, h = Math.round(w / aspect), big = read(w, h), data = this.textLuma?.length === w * h ? this.textLuma : (this.textLuma = new Uint8Array(w * h)); for (let i = 0, p = 1; i < data.length; i++, p += 4) data[i] = big[p];
      this.framing.look(read(size.w, size.h), size.w, size.h, { cut, luma: { data, w, h }, detected: this.detected });
    } catch { this.small = null; /* the main picture reports unreadable videos */ }
    if (globalThis.FaceDetector && this.framing.mode !== 'fit' && !this.detecting) {
      this.detecting = true; try { this.detector ??= new FaceDetector({ fastMode: true, maxDetectedFaces: 3 }); } catch { return; }
      this.detector.detect(video).then(f => { this.detected = f.map(({ boundingBox: b }) => ({ x: b.x / video.videoWidth, y: b.y / video.videoHeight, w: b.width / video.videoWidth, h: b.height / video.videoHeight })); setTimeout(() => { this.detecting = false; }, 400); }, () => { this.detected = null; /* not supported here: the other method stays */ });
    }
  }
}
