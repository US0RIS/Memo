// Online video sources that permit direct playback and cross-origin pixels.
// Each item: { id, title, credit, page, duration, languages, sources: [{ url, type }] }.
import { commonsLanguages } from './language.js';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const plain = html => String(html ?? '').replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&(lt|gt|nbsp);/g, ' ').replace(/\s+/g, ' ').trim();

async function getJson(fetchImpl, url, options, attempts = 4) {
  for (let i = 0; ; i++) {
    let failure;
    try {
      const response = await fetchImpl(url, options);
      if (response.ok) {
        const json = await response.json();
        if (!json?.error) return json;
        failure = new Error(json.error.info ?? 'The video source reported an error');
        failure.retry = /busy|ratelimited|maxlag/.test(json.error.code ?? '');
      } else {
        failure = new Error(response.status === 401 ? 'The video source rejected the API key' : `The video source returned HTTP ${response.status}`);
        failure.retry = response.status === 429 || response.status >= 500;
      }
    } catch (error) { failure = error; failure.retry = error.name !== 'AbortError'; }
    if (!failure.retry || i + 1 >= attempts) throw failure;
    await sleep(700 * 2 ** i);
  }
}

// Wikimedia Commons: no account or key, openly licensed, CORS on API and media.
export function commonsFeed(topic = '', { fetchImpl = (...a) => fetch(...a), maxSeconds = 90 } = {}) {
  let next = {}, done = false;
  return {
    name: 'Wikimedia Commons',
    async more() {
      if (done) return [];
      const params = new URLSearchParams({
        action: 'query', format: 'json', origin: '*', generator: 'search', gsrnamespace: '6', gsrlimit: '30',
        gsrsearch: `filetype:video filew:<1300 fileh:>1200 ${topic}`.trim(), prop: 'videoinfo|imageinfo',
        // Only imageinfo tells which language each description is in.
        iiprop: 'extmetadata', iiextmetadatamultilang: '1', iiextmetadatafilter: 'ImageDescription|Categories',
        viprop: 'url|size|mime|derivatives|extmetadata|timedtext', viextmetadatafilter: 'LicenseShortName|Artist|ObjectName', ...next,
      });
      const json = await getJson(fetchImpl, `https://commons.wikimedia.org/w/api.php?${params}`);
      if (json.continue) next = json.continue; else done = true;
      return parseCommons(json, maxSeconds);
    },
  };
}
export function parseCommons(json, maxSeconds = 90) {
  return Object.values(json?.query?.pages ?? {}).sort((a, b) => a.index - b.index).flatMap(page => {
    const v = page.videoinfo?.[0];
    if (!v || !(v.height > v.width) || !(v.duration >= 2 && v.duration <= maxSeconds)) return [];
    const pick = key => v.derivatives?.find(d => d.transcodekey === key);
    // The 480p VP9 file is ~100 KB/s of Internet traffic. The MPEG-4 .mov
    // rendition is made by Commons for iPhones without WebM support.
    const sources = ['480p.vp9.webm', '240p.vp9.webm', '360p.mpeg4.mov'].map(pick).filter(Boolean).map(d => ({ url: d.src, type: d.type.replace(/&quot;/g, '"') }));
    if (!sources.length) return [];
    const meta = v.extmetadata ?? {}, artist = plain(meta.Artist?.value).slice(0, 60);
    return [{ id: `commons:${page.pageid}`, title: plain(meta.ObjectName?.value) || page.title.replace(/^File:|\.\w+$/g, ''),
      credit: [artist, plain(meta.LicenseShortName?.value)].filter(Boolean).join(' · '), page: v.descriptionurl,
      creator: artist ? { key: `commons:${artist}`, name: artist } : undefined, download: true, // everything there is openly licensed
      captions: (v.timedtext?.tracks ?? []).filter(t => /vtt/.test(t.type) && t.src).map(t => ({ url: new URL(t.src, 'https://commons.wikimedia.org').href, language: t.srclang })),
      languages: commonsLanguages(page.imageinfo?.[0]?.extmetadata?.Categories?.value, page.imageinfo?.[0]?.extmetadata?.ImageDescription?.value), duration: v.duration, sources }];
  });
}

// Pexels: free API key from pexels.com/api, native portrait filter.
export function pexelsFeed(key, topic = '', { fetchImpl = (...a) => fetch(...a) } = {}) {
  let page = 1, done = false;
  return {
    name: 'Pexels',
    async more() {
      if (done) return [];
      const params = new URLSearchParams({ query: topic || 'people', orientation: 'portrait', size: 'small', per_page: '20', page: String(page++) });
      const json = await getJson(fetchImpl, `https://api.pexels.com/videos/search?${params}`, { headers: { Authorization: key } });
      done = !json.next_page;
      return parsePexels(json);
    },
  };
}
export function parsePexels(json) {
  return (json?.videos ?? []).flatMap(v => {
    // Smallest file that still covers the 344-pixel picture height.
    const files = (v.video_files ?? []).filter(f => f.file_type === 'video/mp4' && f.height >= 344 && f.link).sort((a, b) => a.height - b.height);
    return files.length ? [{ id: `pexels:${v.id}`, title: `Video by ${v.user?.name ?? 'Pexels'}`, credit: 'Pexels', languages: ['zxx'], download: true, creator: { key: `pexels:${v.user?.id ?? v.user?.name}`, name: v.user?.name ?? 'Pexels' }, page: v.url, duration: v.duration, sources: files.slice(0, 2).map(f => ({ url: f.link, type: 'video/mp4' })) }] : [];
  });
}

// PeerTube: independent video sites, found through Framasoft's public index
// Sepia Search. No key. The index knows the videos, each site has the files.
// Without a topic the index lists the newest videos, nearly all from one or two
// busy sites. A mix of everyday topics is more varied.
const EVERYDAY = ['cat', 'nature', 'music', 'birds', 'food', 'dog', 'dance', 'art', 'funny', 'bike', 'science', 'garden'];
export function peertubeFeed(topic = '', { fetchImpl = (...a) => fetch(...a), maxSeconds = 90, sensitive = false, language = '', timeout = 5000, enough = 5, patience = 2000, random = Math.random } = {}) {
  const page = 100, tall = [], wide = [], ready = [], failures = new Map(); let start = 0, done = false, running = 0, wake;
  const topics = topic ? [topic] : EVERYDAY.map(t => [random(), t]).sort((a, b) => a[0] - b[0]).map(x => x[1]); let turn = 0;
  const limited = () => ({ signal: AbortSignal.timeout(timeout) });
  async function search() {
    const params = new URLSearchParams({ nsfw: sensitive ? 'both' : 'false', durationMin: '3', durationMax: String(maxSeconds), count: String(page), start: String(start), search: topics[turn], sort: '-match' });
    if (language) for (const l of [language, '_unknown']) params.append('languageOneOf', l);
    const json = await getJson(fetchImpl, `https://sepiasearch.org/api/v1/search/videos?${params}`);
    // One page of each topic in turn, then the next page of each.
    if (++turn === topics.length) { turn = 0; start += page; done = start >= (topic ? Math.min(json.total ?? 0, 500) : 300); }
    const found = parsePeertubeSearch(json, maxSeconds, sensitive); tall.push(...(topic ? found.tall : found.tall.slice(0, 6))); wide.push(...found.wide);
  }
  // A site may be down, keep its sound apart or refuse to share the picture.
  async function check(entry) {
    running++; let usable = false;
    try {
      const item = parsePeertubeVideo(await getJson(fetchImpl, `${entry.site}/api/v1/videos/${entry.uuid}`, limited(), 1), entry.site, sensitive);
      if (!item) return;
      await fetchImpl(item.sources[0].url, { method: 'HEAD', ...limited() }); // rejects without CORS
      ready.push(item); usable = true;
    } catch { /* leave this video out */ } finally { failures.set(entry.site, usable ? 0 : (failures.get(entry.site) ?? 0) + 1); running--; wake?.(); }
  }
  return {
    name: 'PeerTube',
    async more() {
      const late = Date.now() + patience;
      while (ready.length < enough && !(ready.length && Date.now() > late)) {
        if (!done && !tall.length && ready.length + running < enough) { await search(); continue; }
        // Wide videos only once there are no more vertical ones.
        const queue = tall.length || !done ? tall : wide;
        while (running < 8 && queue.length) { const entry = queue.shift(); if (!(failures.get(entry.site) >= 3)) void check(entry); }
        if (!running) { if (done && !tall.length && !wide.length) break; continue; }
        await new Promise(resolve => { wake = resolve; setTimeout(resolve, 1000); });
      }
      return ready.splice(0);
    },
  };
}
export function parsePeertubeSearch(json, maxSeconds = 90, sensitive = false) {
  const seen = new Map(), entries = (json?.data ?? []).flatMap((v, i) => {
    let site; try { site = new URL(v.url); } catch { return []; }
    if (site.protocol !== 'https:' || (v.nsfw && !sensitive) || v.isLive || !(v.duration <= maxSeconds) || !/^[\w-]+$/.test(v.uuid ?? '')) return [];
    // Unknown shapes come from older sites and are mostly wide.
    const isTall = v.aspectRatio > 0 && v.aspectRatio <= 1, key = `${site.host} ${isTall}`, turn = seen.get(key) ?? 0; seen.set(key, turn + 1);
    return [{ site: site.origin, uuid: v.uuid, isTall, turn, i }];
  }).sort((a, b) => a.turn - b.turn || a.i - b.i); // take turns between sites
  return { tall: entries.filter(e => e.isTall), wide: entries.filter(e => !e.isTall) };
}
export function parsePeertubeVideo(v, site, sensitive = false) {
  if (!v || (v.nsfw && !sensitive) || v.isLive) return null;
  const all = [...(v.files ?? []), ...(v.streamingPlaylists ?? []).flatMap(p => p.files ?? [])];
  const isSound = f => f.hasVideo === false || !f.resolution?.id, split = all.some(f => isSound(f) && f.hasAudio !== false);
  // hasAudio is missing on older sites, whose files always include the sound.
  const files = all.filter(f => !isSound(f) && /^https:/.test(f.fileUrl) && !(split && f.hasAudio === false) && !(f.size / v.duration > 600000));
  // Smallest file that still fills the 344-pixel picture height.
  files.sort((a, b) => (a.resolution.id < 240) - (b.resolution.id < 240) || a.resolution.id - b.resolution.id);
  if (!files.length) return null;
  const license = v.licence?.id ? v.licence.label : '';
  return { id: `peertube:${v.uuid}`, sensitive: v.nsfw === true, title: plain(v.name), languages: v.language?.id ? [v.language.id] : undefined, credit: [plain(v.account?.displayName || v.account?.name).slice(0, 40), new URL(site).host, license].filter(Boolean).join(' · '),
    creator: v.account?.name ? { key: `peertube:${v.account.name}@${v.account.host ?? new URL(site).host}`, name: plain(v.account.displayName || v.account.name).slice(0, 40) } : undefined, published: v.publishedAt,
    download: v.downloadEnabled === true, captionList: `${site}/api/v1/videos/${v.uuid}/captions`,
    page: v.url, duration: v.duration, sources: files.slice(0, 2).map(f => ({ url: f.fileUrl, type: 'video/mp4' })) };
}

// Bluesky without an account. Search gives signed-out visitors one page, and
// refuses more on purpose: longer feeds come from Discover or one account.
// The posts' streaming playlists are not used: each author's server also has
// the uploaded MP4, readable by web pages.
const BLUESKY = 'https://api.bsky.app/xrpc/app.bsky.feed.', DISCOVER = 'at://did:plc:z72i7hdynmk6r22z27h6tvur/app.bsky.feed.generator/whats-hot';
export function blueskyFeed(topic = '', { fetchImpl = (...a) => fetch(...a), sensitive = false, language = '', batch = 10, timeout = 5000 } = {}) {
  const account = /^@(did:[\w:.%-]+|[\w-]+(\.[\w-]+)*)$/.test(topic) ? topic.slice(1) : '', queue = [], servers = new Map();
  let searched = Boolean(account), cursor = '', done = false;
  const call = (method, params) => getJson(fetchImpl, `${BLUESKY}${method}?${new URLSearchParams(params)}`);
  async function page() {
    let json;
    if (!searched) {
      searched = true; done = Boolean(topic);
      // Without a topic, Discover alone will do if search is refused.
      try { json = await call('searchPostsV2', { query: topic, hasVideo: 'true', sort: 'top', limit: '100', ...(language ? { languages: language } : {}) }); } catch (error) { if (topic) throw error; return; }
    } else {
      const more = cursor ? { cursor } : {};
      try { json = await (account ? call('getAuthorFeed', { actor: /[.:]/.test(account) ? account : `${account}.bsky.social`, filter: 'posts_with_video', limit: '50', ...more }) : call('getFeed', { feed: DISCOVER, limit: '100', ...more })); }
      catch (error) { if (account && /HTTP 400/.test(error.message)) throw new Error(`Bluesky has no account named ${topic}`); throw error; }
      cursor = json.cursor ?? ''; done = !cursor;
    }
    queue.push(...parseBluesky(json, sensitive));
  }
  // An account's directory entry names the server that has its files.
  function server(did) {
    if (!servers.has(did)) servers.set(did, (async () => {
      const url = did.startsWith('did:web:') ? `https://${did.slice(8)}/.well-known/did.json` : `https://plc.directory/${did}`;
      const entry = await getJson(fetchImpl, url, { signal: AbortSignal.timeout(timeout) }, 2), found = new URL(entry.service.find(s => s.id.endsWith('#atproto_pds')).serviceEndpoint);
      return found.protocol === 'https:' ? found.origin : null;
    })().catch(() => null));
    return servers.get(did);
  }
  return {
    name: 'Bluesky',
    async more() {
      for (let i = 0; i < 6 && !queue.length && !done; i++) await page();
      const items = await Promise.all(queue.splice(0, batch).map(async ({ did, cid, captionFiles, ...item }) => {
        const origin = await server(did);
        const file = c => `${origin}/xrpc/com.atproto.sync.getBlob?${new URLSearchParams({ did, cid: c })}`;
        return origin && { ...item, captions: captionFiles.map(c => ({ url: file(c.cid), language: c.language })), sources: [{ url: file(cid), type: 'video/mp4' }] };
      }));
      return items.filter(Boolean);
    },
  };
}
const ADULT = new Set(['porn', 'sexual', 'nudity', 'sexual-figurative', 'graphic-media']);
export function parseBluesky(json, sensitive = false) {
  const posts = json?.posts ?? (json?.feed ?? []).map(x => x.post);
  const found = posts.flatMap(post => {
    const view = post?.embed?.playlist ? post.embed : post?.embed?.media, embed = post?.record?.embed, file = (embed?.video ? embed : embed?.media)?.video;
    if (!view?.playlist || !view.cid || file?.mimeType !== 'video/mp4' || !(file.size <= 40e6)) return [];
    // Labels mark adult and graphic posts, which are optional, and spam or
    // authors who ask not to be shown to signed-out visitors, which are not.
    const labels = [...(post.labels ?? []), ...(post.author.labels ?? [])].filter(l => !l.neg).map(l => l.val);
    if (labels.some(l => !(sensitive && ADULT.has(l)))) return [];
    const text = plain(String(post.record.text ?? '').replace(/https?:\/\/\S+/g, '')), name = plain(post.author.displayName) || post.author.handle;
    return [{ did: post.author.did, cid: view.cid, id: `bluesky:${view.cid}`, sensitive: labels.length > 0, languages: post.record.langs, published: post.record.createdAt, creator: { key: `bluesky:${post.author.did}`, name: `@${post.author.handle}` },
      captionFiles: ((embed?.video ? embed : embed?.media)?.captions ?? []).map(c => ({ cid: c.file?.ref?.$link ?? c.file?.ref?.toString?.(), language: c.lang })).filter(c => /^b[a-z2-7]+$/.test(c.cid)), title: text || `Video by ${name}`, credit: `@${post.author.handle}`,
      page: `https://bsky.app/profile/${post.author.did}/post/${post.uri.split('/').pop()}`, isTall: !(view.aspectRatio?.width > view.aspectRatio?.height) }];
  });
  return [...found.filter(x => x.isTall), ...found.filter(x => !x.isTall)].map(({ isTall, ...x }) => x);
}

// Your own list: direct video links, one per line, or one link to a JSON feed
// ([{ "title", "credit", "url" }]). Hosts must allow cross-origin reads (CORS).
export function linksFeed(text, { fetchImpl = (...a) => fetch(...a) } = {}) {
  let done = false;
  return {
    name: 'My links',
    async more() {
      if (done) return [];
      const lines = String(text).split(/\s+/).filter(Boolean);
      const unsupported = lines.find(isEmbedOnly);
      if (unsupported) throw new Error(`${new URL(unsupported).hostname} only allows its own player, so its videos cannot be sent to the glasses`);
      const items = [];
      for (const line of lines) {
        const url = new URL(line);
        if (url.protocol !== 'https:') throw new Error('Video links must start with https://');
        if (/\.json$/i.test(url.pathname)) for (const v of await getJson(fetchImpl, line)) items.push(linkItem(new URL(v.url, line).href, v));
        else items.push(linkItem(line));
      }
      done = true;
      return items;
    },
  };
}
const linkItem = (url, v = {}) => ({ id: url, title: v.title ?? decodeURIComponent(new URL(url).pathname.split('/').pop()), credit: v.credit ?? new URL(url).hostname, sources: [{ url, type: '' }] });
export const isEmbedOnly = link => { try { return /(^|\.)(tiktok|youtube|youtu|instagram|facebook|snapchat)\.(com|be)$/.test(new URL(link).hostname); } catch { return false; } };

export function filesFeed(items) { let done = false; return { name: 'On this phone', async more() { if (done) return []; done = true; return items; } }; }
export const syncTest = base => ({ id: 'sync-test', title: 'Sync test', credit: 'Flash and beep together, once a second', sources: [{ url: new URL('./media/sync-test.mp4', base).href, type: 'video/mp4' }, { url: new URL('./media/sync-test.webm', base).href, type: 'video/webm' }] });

// The videos of one person someone follows, newest first where possible.
export function creatorFeed(key, name, options = {}) {
  const source = key.slice(0, key.indexOf(':')), who = key.slice(source.length + 1), { fetchImpl = (...a) => fetch(...a), sensitive = false, maxSeconds = 300 } = options;
  if (source === 'bluesky') return blueskyFeed(`@${who}`, options);
  if (source === 'commons') { const feed = commonsFeed(`"${who.replace(/"/g, '')}"`, options); return { name, more: async () => { for (let i = 0; i < 4; i++) { const all = await feed.more(), own = all.filter(x => x.creator?.key === key); if (own.length || !all.length) return own; } return []; } }; }
  if (source === 'peertube') {
    const [account, host] = who.split('@'), site = `https://${host}`; let start = 0, done = !/^[\w.-]+(:\d+)?$/.test(host ?? '');
    return { name, async more() {
      if (done) return []; const json = await getJson(fetchImpl, `${site}/api/v1/accounts/${encodeURIComponent(account)}/videos?${new URLSearchParams({ start: String(start), count: '12', sort: '-publishedAt', nsfw: sensitive ? 'both' : 'false' })}`);
      start += 12; done = start >= Math.min(json.total ?? 0, 200);
      const found = await Promise.all((json.data ?? []).filter(v => v.duration <= maxSeconds && !v.isLive && /^[\w-]+$/.test(v.uuid)).map(async v => { try { return parsePeertubeVideo(await getJson(fetchImpl, `${site}/api/v1/videos/${v.uuid}`, { signal: AbortSignal.timeout(6000) }, 1), site, sensitive); } catch { return null; } }));
      return found.filter(Boolean);
    } };
  }
  return null;
}
