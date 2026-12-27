// Interface icons: 48 x 48 grid, 40 x 40 safe area, 4 px round strokes, in the colour of the text.
export const ICONS = {
  play: '<path d="M15 9.5v29L38 24z"/>',
  pause: '<path d="M16 9v30M32 9v30"/>',
  next: '<path d="M10 10v28l20-14zM38 10v28"/>',
  previous: '<path d="M38 10v28L18 24zM10 10v28"/>',
  replay: '<path d="M10 24a14 14 0 1 0 5-10.7M10 7v9h9"/>',
  settings: '<path d="M6 14h20M38 14h4M6 34h4M22 34h20"/><circle cx="32" cy="14" r="6"/><circle cx="16" cy="34" r="6"/>',
  back: '<path d="M30 8 14 24l16 16"/>',
  forward: '<path d="m18 8 16 16-16 16"/>',
  pocket: '<path d="M8 10h32v14a16 16 0 0 1-32 0zM17 22l7 7 7-7"/>',
  glasses: '<circle cx="14" cy="27" r="8"/><circle cx="34" cy="27" r="8"/><path d="M22 25q2-2 4 0M6 25l3-11M42 25l-3-11"/>',
  feed: '<rect x="6" y="6" width="20" height="36" rx="5"/><path d="M34 12v24M42 18v12"/>',
  library: '<path d="M8 14h32v24a4 4 0 0 1-4 4H12a4 4 0 0 1-4-4zM12 6h24M20 22v12l10-6z"/>',
  more: '<path d="M11 24h2M23 24h2M35 24h2"/>',
  like: '<path d="M24 41C10 31 6 25 6 17.5a9.5 9.5 0 0 1 18-4 9.5 9.5 0 0 1 18 4C42 25 38 31 24 41z"/>',
  save: '<path d="M12 6h24v36L24 32 12 42z"/>',
  remove: '<path d="M12 12l24 24M36 12 12 36"/>',
  picture: '<rect x="6" y="9" width="36" height="30" rx="5"/><path d="m8 34 11-11 9 9 5-5 8 7"/><circle cx="32" cy="18" r="1.5"/>',
  clock: '<circle cx="24" cy="24" r="18"/><path d="M24 13v11l8 5"/>',
  privacy: '<rect x="10" y="21" width="28" height="21" rx="5"/><path d="M16 21v-6a8 8 0 0 1 16 0v6"/>',
  check: '<path d="m9 25 10 10 20-22"/>',
  alert: '<circle cx="24" cy="24" r="18"/><path d="M24 14v12M24 33.5v.01"/>',
  tabs: '<rect x="6" y="14" width="28" height="28" rx="5"/><path d="M14 6h23a5 5 0 0 1 5 5v23"/>',
  globe: '<circle cx="24" cy="24" r="18"/><path d="M6 24h36M24 6c12 11 12 25 0 36M24 6c-12 11-12 25 0 36"/>',
  bookmarks: '<path d="M8 8h32v32H8zM18 8v32M25 17h8M25 25h8"/>',
};
export const svg = name => `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;
export const setIcon = (element, name) => { if (!Object.hasOwn(ICONS, name)) throw new RangeError(`No icon called ${name}`); if (element.dataset.icon !== name || !element.firstChild) { element.dataset.icon = name; element.innerHTML = svg(name); } };
