// Quick look at live navigation: node scripts/views.mjs  ->  output/check/view-*.png. Views are drawn side by side in separate pages.
import { mkdirSync } from 'node:fs';
import { open } from './browser.mjs';
mkdirSync('output/check', { recursive: true });
const only = process.argv.slice(2);
const VIEWS = [
  ['home', { width: 1440, height: 900 }, null], ['home-tall', { width: 540, height: 960 }, null],
  ['landpark', { width: 1440, height: 900 }, 'Land Park'], ['mid', { width: 1440, height: 900 }, { x: 1500, z: 3000, heading: 0.4, tilt: 0.9, distance: 7000 }],
  ['street', { width: 1440, height: 900 }, { x: -700, z: 3300, heading: 0.3, tilt: 1.25, distance: 260 }], ['downtown', { width: 1440, height: 900 }, { x: -700, z: 300, heading: 0.6, tilt: 1.1, distance: 1500 }],
].filter(([n]) => !only.length || only.includes(n));
await Promise.all(VIEWS.map(async ([name, viewport, to]) => {
  const { pages: [p], errors, close } = await open({ query: '?step', viewport });
  const step = (n) => p.evaluate(async (k) => { for (let i = 0; i < k; i++) await window.app.step(1 / 30); }, n);
  if (typeof to === 'string') { await p.fill('#search-input', to); await p.press('#search-input', 'Enter'); await step(150); } else if (to) await p.evaluate((v) => window.app.jump(v), to);
  for (let k = 0; k < 200 && !(await step(3), await p.evaluate(() => window.app.tiles.settled)); k++);
  await step(5);
  await p.screenshot({ path: `output/check/view-${name}.png` });
  const c = await p.evaluate(() => { const v = window.app.cost(25).slice(5).sort((a, b) => a - b); return { ms: v[10].toFixed(1), q: window.app.quality, t: window.app.tiles, v: window.app.view }; });
  console.log(name, JSON.stringify(c), errors.slice(0, 3));
  await close();
}));
