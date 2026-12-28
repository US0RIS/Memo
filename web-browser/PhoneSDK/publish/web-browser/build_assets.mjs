// Draws the icons, and pictures of the glasses screens from the captures of verify-web-browser.mjs.
// Positions, sizes and levels come from the glasses app; the letters use a stand-in font, not the glasses' own.
// Usage: node build_assets.mjs <captures folder> [label...]
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
const here = fileURLToPath(new URL('.', import.meta.url)), [folder, ...labels] = process.argv.slice(2), name = process.env.PLAYWRIGHT_MODULE ?? 'playwright', m = await import(name.startsWith('/') ? pathToFileURL(name) : name), { chromium } = m.default ?? m;
const globe = '<circle cx="24" cy="24" r="18"/><path d="M6 24h36M24 6c12 11 12 25 0 36M24 6c-12 11-12 25 0 36"/>';
const icon = (back, stroke) => `<svg xmlns="http://www.w3.org/2000/svg" width="192" height="192" viewBox="0 0 48 48">${back}<g fill="none" stroke="${stroke}" stroke-width="4" stroke-linecap="round" stroke-linejoin="round">${globe}</g></svg>`;
const icons = { 'glasses-icon': icon('', 'rgba(0,0,0,.9)'), 'phone-icon': icon('<rect x="4" y="4" width="40" height="40" rx="12" fill="#D9ECFF"/>', '#0088FF').replace('<g fill', '<g transform="translate(24 24) scale(.62) translate(-24 -24)" fill') };
const web = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE }), page = await web.newPage({ viewport: { width: 620, height: 370 } });
for (const [n, svg] of Object.entries(icons)) { writeFileSync(`${here}${n}.svg`, svg); await page.setContent(`<body style="margin:0">${svg}`); await page.locator('svg').screenshot({ path: `${here}${n}.png`, omitBackground: true }); }
for (const label of labels) {
  const items = JSON.parse(readFileSync(`${folder}/${label}.json`)), raw = readFileSync(`${folder}/${label}.pgm`).subarray(-210000).toString('base64');
  await page.setContent('<body style="margin:0;background:#000"><canvas width="600" height="350"></canvas>');
  await page.evaluate(([items, raw]) => {
    const x = document.querySelector('canvas').getContext('2d'), p = atob(raw), d = x.createImageData(600, 350), g = v => `rgb(0,${Math.round(v * 16)},0)`; for (let i = 0; i < 210000; i++) { d.data[i * 4 + 1] = p.charCodeAt(i) * 16; d.data[i * 4 + 3] = 255; } x.putImageData(d, 0, 0);
    for (const o of items) {
      if (o.kind === 'box') { x.beginPath(); x.roundRect(o.x + 1, o.y + 1, o.w - 2, o.h - 2, 6); if (o.level) { x.fillStyle = g(o.level); x.fill(); } if (o.border) { x.strokeStyle = g(15); x.lineWidth = 2; x.stroke(); } continue; }
      if (o.kind !== 'label') continue; const size = o.large ? 29 : 23, lh = o.large ? 38 : 30; x.font = `${size}px MiSans, "PingFang SC", sans-serif`; x.fillStyle = g(o.level || 15); x.textBaseline = 'middle'; let line = '', y = o.y + lh / 2; const put = () => { x.fillText(line, o.x, y, o.w); y += lh; line = ''; };
      for (const part of o.text.split(/(?<=[ \n])/)) { if (line && x.measureText((line + part).trimEnd()).width > o.w + 6) put(); if (y > o.y + o.h) break; line += part.replace('\n', ''); if (part.endsWith('\n')) put(); } if (line && y <= o.y + o.h) put();
    }
  }, [items, raw]); await page.locator('canvas').screenshot({ path: `${here}screenshots/glasses-${label}.png` });
}
await web.close();
