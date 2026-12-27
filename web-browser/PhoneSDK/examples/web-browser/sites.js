// Sites that need a hand: news sites that turn apps away but publish open headline feeds, and
// YouTube, whose pages keep their lists as data for a script that does not run here.
export const escape = t => String(t ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

export function feedItems(xml) {
  const field = (item, name) => { const t = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(item)?.[1].trim() ?? '', c = /^<!\[CDATA\[([\s\S]*?)\]\]>$/.exec(t); return (c ? escape(c[1]) : t).replace(/<[^>]*>/g, ''); };
  return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map(([, i]) => ({ title: field(i, 'title'), link: field(i, 'link'), about: field(i, 'description') })).filter(i => i.title && /^https:\/\/[^\s"'<>]+$/.test(i.link));
}
const capital = k => k[0].toUpperCase() + k.slice(1).replace(/-/g, ' ');
const NEWS = [
  {
    name: 'The New York Times', hosts: /^(www\.)?(nytimes|nyt)\.com$/, home: 'https://www.nytimes.com/', path: /^\/(?:section\/(?:[a-z]+\/)?([a-z]+)\/?)?$/, at: k => `section/${k}`, feed: f => `https://rss.nytimes.com/services/xml/rss/nyt/${f ?? 'HomePage'}.xml`,
    sections: { world: 'World', us: 'US', politics: 'Politics', business: 'Business', technology: 'Technology', science: 'Science', health: 'Health', climate: 'Climate', opinion: 'Opinion', arts: 'Arts', movies: 'Movies', books: 'Books', food: 'DiningandWine', style: 'FashionandStyle', well: 'Well', travel: 'Travel', realestate: 'RealEstate', magazine: 'Magazine', nyregion: 'NYRegion' }, names: { us: 'U.S.', nyregion: 'New York', realestate: 'Real estate' },
  },
  {
    name: 'ESPN', hosts: /^(www\.)?espn\.com$/, home: 'https://www.espn.com/', path: /^\/(?:([a-z0-9-]+)\/?)?$/, at: k => `${k}/`, feed: f => `https://www.espn.com/espn/rss/${f ? `${f}/` : ''}news`,
    sections: { nfl: 'nfl', nba: 'nba', mlb: 'mlb', nhl: 'nhl', soccer: 'soccer', 'college-football': 'ncf', 'mens-college-basketball': 'ncb', wnba: 'wnba', golf: 'golf', tennis: 'tennis', mma: 'mma', boxing: 'boxing', racing: 'rpm', cricket: 'cricket' }, names: { nfl: 'NFL', nba: 'NBA', mlb: 'MLB', nhl: 'NHL', wnba: 'WNBA', mma: 'MMA', 'mens-college-basketball': "Men's college basketball" },
  },
];
export async function news(u, get) {
  const site = NEWS.find(s => s.hosts.test(u.hostname)), m = site?.path.exec(u.pathname), key = m?.[1]; if (!m || (key && !Object.hasOwn(site.sections, key))) return null;
  const items = feedItems(await (await get(site.feed(key && site.sections[key]))).text()); if (!items.length) return null;
  const label = k => site.names[k] ?? capital(k), name = `${site.name}${key ? `: ${label(key)}` : ''}`, others = Object.keys(site.sections).filter(k => k !== key).map(k => [site.at(k), label(k)]); if (key) others.unshift(['', 'Top stories']);
  return `<title>${escape(name)}</title><main data-list><h1>${escape(name)}</h1>${items.map(i => `<h2><a href="${i.link}">${i.title}</a></h2><p>${i.about}</p>`).join('')}<h2>Sections</h2><ul>${others.map(([at, text]) => `<li><a href="${site.home}${at}">${escape(text)}</a></li>`).join('')}</ul></main>`;
}

const YT = 'https://www.youtube.com/', isYouTube = u => /^((www|m)\.)?youtube\.com$|^youtu\.be$/.test(u.hostname);
const FORM = `<form action="${YT}results" method="get"><input type="search" name="search_query" aria-label="Search YouTube" placeholder="Search YouTube"><button>Search</button></form>`;
// Signed out, YouTube's front page has no videos at all, only an invitation to search.
export const youtubeHome = u => isYouTube(u) && u.hostname !== 'youtu.be' && /^\/?$/.test(u.pathname) ? `<title>YouTube</title><body><h1>YouTube</h1><p>YouTube shows no videos here until you search.</p>${FORM}</body>` : null;
// Reads the object that starts after a marker in a script, without running anything.
export function dataAfter(html, marker) {
  let i = html.indexOf(marker); if (i < 0) return null; i = html.indexOf('{', i + marker.length); if (i < 0) return null;
  for (let at = i, depth = 0, text = false; at < html.length; at++) { const c = html[at]; if (text) { if (c === '\\') at++; else if (c === '"') text = false; } else if (c === '"') text = true; else if (c === '{') depth++; else if (c === '}' && --depth === 0) { try { return JSON.parse(html.slice(i, at + 1)); } catch { return null; } } }
  return null;
}
const words = x => x == null ? '' : typeof x === 'string' ? x : x.simpleText ?? x.content ?? (Array.isArray(x.runs) ? x.runs.map(r => r.text ?? '').join('') : '');
function* parts(x, names) { if (Array.isArray(x)) for (const v of x) yield* parts(v, names); else if (x && typeof x === 'object') for (const [k, v] of Object.entries(x)) if (names.has(k)) yield [k, v]; else yield* parts(v, names); }
const first = (x, name) => parts(x, new Set([name])).next().value?.[1];
const VIDEO = /^[\w-]{11}$/;
export function youtubePage(url, html) {
  const u = new URL(url); if (!isYouTube(u)) return null;
  const data = dataAfter(html, 'ytInitialData ='); if (!data) return null;
  const videos = new Map(), shorts = new Map(), channels = new Map(), own = u.searchParams.get('v') ?? (u.hostname === 'youtu.be' ? u.pathname.slice(1) : null);
  for (const [kind, v] of parts(data, new Set(['videoRenderer', 'compactVideoRenderer', 'gridVideoRenderer', 'lockupViewModel', 'shortsLockupViewModel', 'channelRenderer']))) {
    if (kind === 'channelRenderer') { const at = first(v, 'canonicalBaseUrl'); if (typeof at === 'string' && /^\/[@\w./%-]+$/.test(at)) channels.set(at, { title: words(v.title), info: words(v.videoCountText) }); continue; }
    if (kind === 'shortsLockupViewModel') { const id = /([\w-]{11})$/.exec(v.entityId ?? '')?.[1]; if (id && !shorts.has(id)) shorts.set(id, { title: String(v.accessibilityText ?? '').replace(/\s*[-–,]\s*play short\s*$/i, ''), info: '' }); continue; }
    let id = v.videoId, title = words(v.title), info = [words(v.longBylineText ?? v.shortBylineText), words(v.viewCountText), words(v.publishedTimeText), words(v.lengthText)];
    if (kind === 'lockupViewModel') { if (!/VIDEO/.test(v.contentType ?? '')) continue; const about = v.metadata?.lockupMetadataViewModel; id = v.contentId; title = words(about?.title); info = [...(about?.metadata?.contentMetadataViewModel?.metadataRows ?? []).flatMap(r => (r.metadataParts ?? []).map(p => words(p.text))), first(v.contentImage, 'thumbnailBadgeViewModel')?.text]; }
    if (VIDEO.test(id ?? '') && title && id !== own && !videos.has(id)) videos.set(id, { title, info: info.filter(t => typeof t === 'string' && t).join(' · ') });
  }
  const list = (map, limit = 40) => [...map].slice(0, limit).map(([id, v]) => `<h3><a href="${YT}watch?v=${id}">${escape(v.title)}</a></h3>${v.info ? `<p>${escape(v.info)}</p>` : ''}<img aria-hidden="true" alt="" width="320" height="180" src="https://i.ytimg.com/vi/${id}/mqdefault.jpg">`).join('');
  const main = first(data, 'videoPrimaryInfoRenderer'), more = first(data, 'videoSecondaryInfoRenderer'), channel = first(data, 'channelMetadataRenderer'), query = u.searchParams.get('search_query');
  if (!videos.size && !shorts.size && !main) return null;
  const title = main ? words(main.title) : query ? `${query} - YouTube` : channel?.title ? `${channel.title} - YouTube` : 'YouTube', owner = first(more, 'videoOwnerRenderer'), at = first(owner, 'canonicalBaseUrl'), about = words(more?.attributedDescription ?? more?.description);
  return `<title>${escape(title)}</title><main data-list><h1>${escape(title)}</h1>${main ? `<p>${escape([words(first(main, 'viewCount')?.simpleText ? first(main, 'viewCount') : first(main, 'videoViewCountRenderer')?.viewCount), words(main.dateText)].filter(Boolean).join(' · '))}</p>${owner ? `<p>${typeof at === 'string' && /^\/[@\w./%-]+$/.test(at) ? `<a href="${YT}${at.slice(1)}">${escape(words(owner.title))}</a>` : escape(words(owner.title))}</p>` : ''}<p>The video itself only plays on the phone.</p>${VIDEO.test(own ?? '') ? `<img alt="" width="320" height="180" src="https://i.ytimg.com/vi/${own}/mqdefault.jpg">` : ''}${about ? about.split(/\n+/).filter(t => t.trim()).slice(0, 60).map(t => `<p>${escape(t)}</p>`).join('') : ''}${videos.size ? '<h2>Up next</h2>' : ''}` : channel?.description ? `<p>${escape(channel.description)}</p>` : ''}${[...channels].slice(0, 5).map(([to, c]) => `<h3><a href="${YT}${to.slice(1)}">${escape(c.title)}</a></h3><p>Channel${c.info ? ` · ${escape(c.info)}` : ''}</p>`).join('')}${list(videos)}${shorts.size && !main ? `<h2>Shorts</h2>${list(shorts, 20)}` : ''}<p><a href="${YT}">Search YouTube</a></p></main>`;
}
