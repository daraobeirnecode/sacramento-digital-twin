// npm run check: data, film, desktop and phone navigation, tested at the same time on dist/. Frame times come last, with the GPU to themselves.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { open } from './browser.mjs';

mkdirSync('output/check', { recursive: true });
const failures = [];
const expect = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures.push(what); };

/** WGS84 -> UTM 10N, Kruger series written out here so it does not depend on pyproj. */
function utm10(lat, lon) {
  const f = 1 / 298.257223563, n = f / (2 - f), rad = Math.PI / 180;
  const A = (6378137 / (1 + n)) * (1 + n ** 2 / 4 + n ** 4 / 64);
  const a = [n / 2 - (2 / 3) * n ** 2 + (5 / 16) * n ** 3, (13 / 48) * n ** 2 - (3 / 5) * n ** 3, (61 / 240) * n ** 3];
  const s = Math.sin(lat * rad), l = (lon + 123) * rad, e = (2 * Math.sqrt(n)) / (1 + n);
  const t = Math.sinh(Math.atanh(s) - e * Math.atanh(e * s));
  const xi = Math.atan2(t, Math.cos(l)), eta = Math.atanh(Math.sin(l) / Math.sqrt(1 + t * t));
  let E = eta, N = xi;
  a.forEach((k, i) => { const j = 2 * (i + 1); E += k * Math.cos(j * xi) * Math.sinh(j * eta); N += k * Math.sin(j * xi) * Math.cosh(j * eta); });
  return [500000 + 0.9996 * A * E, 0.9996 * A * N];
}

function data() {
  const s = JSON.parse(readFileSync('dist/data/stats.json', 'utf8'));
  for (const l of s.landmarks) {
    const [e, n] = utm10(l.lat, l.lon);
    const d = Math.hypot(e - s.origin_utm[0] - l.x, n - s.origin_utm[1] - l.y);
    expect(d < 0.25, `${l.name} scene position matches its WGS84 coordinates (${d.toFixed(2)} m)`);
  }
  const sum = (o) => Object.values(o).reduce((x, n) => x + n, 0), B = s.buildings, T = s.transit, R = s.trees, C = s.city_limits;
  expect(C.features === 1 && Math.abs(C.shape_area_sq_mi - 100.6) < 0.2 && Math.abs(C.utm_area_sq_mi - 100.6) < 0.5, `city limits: 1 polygon, ${C.shape_area_sq_mi} sq mi in the layer, ${C.utm_area_sq_mi} as drawn`);
  expect(s.neighborhoods.count === 129, `${s.neighborhoods.count} neighborhoods`);
  expect(B.overture_retrieved === B.overture_source_bbox_count && B.overture_retrieved + B.osm_retrieved === B.retrieved, `buildings: all ${B.overture_retrieved} Overture rows in the box retrieved, plus ${B.osm_retrieved} from OSM`);
  expect(B.drawn + sum(B.excluded) === B.retrieved && B.drawn === B.drawn_from_osm + B.drawn_from_overture_only, `buildings: ${B.drawn} drawn + ${B.excluded_total} excluded = ${B.retrieved}`);
  expect(sum(Object.fromEntries(Object.entries(B.height_methods).map(([k, m]) => [k, m.count]))) === B.drawn, 'height methods add up to the buildings drawn');
  expect(R.service_count === R.downloaded && R.downloaded === R.unique_asset_ids, `trees: service count, downloaded and unique ASSET_IDs are all ${R.service_count}`);
  expect(R.drawn + sum(R.excluded) === R.downloaded, `trees: ${R.drawn} drawn + ${R.excluded_total} excluded = ${R.downloaded}`);
  expect(T.trips_drawn + T.trips_outside_city_limits + T.trips_dropped_unmatched === T.trips_retrieved, `transit: ${T.trips_drawn} trips drawn + ${T.trips_outside_city_limits} outside the city = ${T.trips_retrieved}`);
  const meta = JSON.parse(readFileSync('dist/data/trees.json', 'utf8'));
  expect(meta.count === R.drawn && sum(R.all.by_archetype) === R.drawn && meta.species.reduce((x, m) => x + m[5], 0) === R.drawn, 'archetype and species counts add up');
  expect(!Object.keys(JSON.parse(readFileSync('dist/data/base.json', 'utf8'))).some((k) => /tree/i.test(k)), 'no OSM tree layer in the scene');

  // Tiles: open every file and count what is really inside.
  const m = JSON.parse(readFileSync('dist/data/tiles/manifest.json', 'utf8')), city = JSON.parse(readFileSync('dist/data/city.json', 'utf8'));
  const inside = (x, y) => city.limits.filter((r) => {
    let c = false;
    for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) if (r[i + 1] > y !== r[j + 1] > y && x < ((r[j] - r[i]) * (y - r[i + 1])) / (r[j + 1] - r[i + 1]) + r[i]) c = !c;
    return c;
  }).length % 2 === 1;
  let bad = 0, buildings = 0, boxes = 0, trees = 0, lights = 0, out = 0, dark = 0, files = 0, bytes = 0;
  for (const t of m.tiles) {
    const [w, south] = t.bounds;
    buildings += t.buildings; trees += t.trees; lights += t.lights;
    for (const [k, n] of Object.entries(t.bytes)) {
      const f = `dist/data/tiles/${t.id}.${k}.bin`;
      if (!n) { bad += existsSync(f); continue; }
      files++; bytes += n;
      if (!existsSync(f) || statSync(f).size !== n) { bad++; continue; }
      const b = readFileSync(f);
      if (k === 'lo') boxes += b.readUInt32LE(0);
      if (k === 'lights') {
        if (n !== t.lights * 16) bad++;
        for (let i = 0; i < n; i += 16) dark += !inside((w + m.size / 2) * 10 + b.readInt16LE(i), (south + m.size / 2) * 10 + b.readInt16LE(i + 2));
      }
      if (k === 'trees') {
        if (n !== t.trees * 8) bad++;
        for (let i = 0; i < n; i += 8) out += !inside((w + m.size / 2) * 10 + b.readInt16LE(i), (south + m.size / 2) * 10 + b.readInt16LE(i + 2));
      }
    }
  }
  expect(bad === 0 && files === s.tiles.files && bytes === s.tiles.total_bytes && readdirSync('dist/data/tiles').filter((f) => f.endsWith('.bin')).length === files, `${m.tiles.length} tiles, ${files} files, ${(bytes / 1e6).toFixed(2)} MB: all present at the size the manifest gives`);
  expect(buildings === B.drawn && trees === R.drawn, 'tile counts add up to the buildings and trees drawn');
  expect(B.drawn - boxes >= 0 && B.drawn - boxes < 60, `${boxes} buildings have a simple box (${B.drawn - boxes} under 1 sq m or drawn as the bridge)`);
  const L = s.streetlights;
  expect(L.service_count === L.downloaded && L.downloaded === L.unique_gisobjid, `streetlights: service count, downloaded and unique GISOBJIDs are all ${L.service_count}`);
  expect(L.drawn + sum(L.excluded) === L.downloaded, `streetlights: ${L.drawn} drawn + ${L.excluded_total} excluded = ${L.downloaded}`);
  expect([L.by_lamp_type, L.by_pole_type, L.by_owner].every((o) => sum(o) === L.drawn), 'streetlights: lamp, pole and owner tables each add up to the lights drawn');
  expect(lights === L.drawn && statSync('dist/data/lights-overview.bin').size === L.drawn * 6, `streetlights: tiles and overview both hold ${lights}`);
  expect(dark <= 5, `streetlights are inside the city limits (${dark} within rounding of the line)`);

  const Q = s.calls311, file = readFileSync('dist/data/calls311.json', 'utf8'), q = JSON.parse(file), slots = q.categories.length;
  const windowSum = (w) => q.cells.reduce((x, c) => x + c.slice(2 + w * slots, 2 + (w + 1) * slots).reduce((y, n) => y + n, 0), 0);
  expect(Q.service_window_count === Q.downloaded && Q.aggregated_count + sum(Q.excluded) === Q.downloaded, `311: service count and downloaded are ${Q.downloaded}; ${Q.aggregated_count} counted + ${Q.excluded_total} excluded`);
  expect(['30d', '90d', '12m'].every((k, w) => windowSum(w) === Q.windows[k].aggregated && sum(Q.by_category[k]) === Q.windows[k].aggregated && q.categories.reduce((x, c) => x + c.counts[w], 0) === Q.windows[k].aggregated) && windowSum(2) === Q.aggregated_count, `311: hexagons and category tables add up in all three windows`);
  expect(q.cells.every((c) => Array.from({ length: slots }, (_, i) => c[2 + i] <= c[2 + slots + i] && c[2 + slots + i] <= c[2 + 2 * slots + i]).every(Boolean)), `311: 30 d (${windowSum(0)}) <= 90 d (${windowSum(1)}) <= 12 mo (${windowSum(2)}) in every hexagon and category`);
  const allowed = ['dateField', 'timeZone', 'first', 'last', 'layerEdited', 'spacing', 'count', 'windows', 'categories', 'cells', 'onePoint'];
  const words = JSON.stringify({ ...q, cells: 0, onePoint: 0 });
  expect(Object.keys(q).every((k) => allowed.includes(k)) && q.cells.every((c) => c.length === 2 + 3 * slots && c.every(Number.isInteger)) && !/address|ticket|reference|street"|phone|email|\d{6}-\d+/i.test(words), '311: the file holds only counts, categories and dates, no address, ticket or reference number');
  // A cell on the edge may have its centre outside. Then the limits must cross it, or lie inside it.
  const reach = q.spacing / Math.sqrt(3), near = (x, y) => city.limits.some((r) => { for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
    const [ax, ay, bx, by] = [r[j] / 10, r[j + 1] / 10, r[i] / 10, r[i + 1] / 10], dx = bx - ax, dy = by - ay, u = Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
    if (Math.hypot(ax + u * dx - x, ay + u * dy - y) <= reach) return true; } return false; });
  const over = q.cells.filter(([x, y]) => !inside(x * 10, y * 10));
  expect(over.every(([x, y]) => near(x, y)), `311: ${q.cells.length - over.length} hexagon centres are inside the limits, the other ${over.length} hexagons touch them`);
  expect(sum(Object.fromEntries(Object.entries(s.payload.layers).map(([k, v]) => [k, v.total_bytes]))) === s.payload.total_bytes, `payload by layer adds up to ${(s.payload.total_bytes / 1e6).toFixed(2)} MB`);
  expect(out <= 5, `trees are inside the city limits (${out} within rounding of the line)`);
}

async function film() {
  const { pages: [a, b], errors, close } = await open({ pages: 2 });
  console.log(`     GPU: ${await a.evaluate(() => window.film.gpu)}`);
  const seen = new Set();
  for (const t of [0, 5, 10, 15, 20]) {
    const s = await a.evaluate((x) => window.film.renderAt(x), t);
    s.labels.filter((l) => l.opacity > 0.9).forEach((l) => seen.add(l.name));
    const p = await a.evaluate(() => {
      const c = Object.assign(document.createElement('canvas'), { width: 108, height: 192 });
      const g = c.getContext('2d');
      g.drawImage(document.getElementById('view'), 0, 0, 108, 192);
      const d = g.getImageData(0, 0, 108, 192).data, v = [];
      for (let i = 0; i < d.length; i += 4) v.push((d[i] + d[i + 1] + d[i + 2]) / 3);
      const mean = v.reduce((x, y) => x + y) / v.length;
      return { mean, sd: Math.sqrt(v.reduce((x, y) => x + (y - mean) ** 2, 0) / v.length) };
    });
    expect(p.mean > 15 && p.sd > 15 && s.vehicles > 0 && s.trees > 0, `t=${t}: picture has content (mean ${p.mean.toFixed(0)}, sd ${p.sd.toFixed(0)}), ${s.vehicles} vehicles, ${s.trees} trees in view`);
  }
  // Compares the WebGL canvas. The GPU itself rounds a few values differently by one level, even when one page draws the same
  // frame twice: 0 to 7 of the 8.3 million in 40 comparisons. A wrong drawing order shows as 48 to 400 values and steps up to 5.
  const shot = (p, t) => p.evaluate(async (x) => {
    await window.film.renderAt(x);
    const c = Object.assign(document.createElement('canvas'), { width: 1080, height: 1920 }), g = c.getContext('2d');
    g.drawImage(document.getElementById('view'), 0, 0);
    let s = ''; const d = g.getImageData(0, 0, 1080, 1920).data;
    for (let i = 0; i < d.length; i += 32768) s += String.fromCharCode(...d.subarray(i, i + 32768));
    return btoa(s);
  }, t);
  const [one, two] = (await Promise.all([shot(a, 7), shot(b, 13).then(() => shot(b, 7))])).map((x) => Buffer.from(x, 'base64'));
  let off = 0, step = 0;
  for (let i = 0; i < one.length; i++) if (one[i] !== two[i]) { off++; step = Math.max(step, Math.abs(one[i] - two[i])); }
  expect(one.length === two.length && one.length === 1080 * 1920 * 4 && off <= 24 && step <= 1,
    `the same t gives the same 3D picture in two different pages (${off} of ${one.length} values differ, largest step ${step})`);
  const box = await a.evaluate(() => ['#head h1', '#subtitle', '#clock', '#foot p:last-child'].map((q) => {
    const r = document.createRange(); r.selectNodeContents(document.querySelector(q)); const k = r.getBoundingClientRect(); return [k.left, k.right];
  }));
  expect(box.every(([l, r]) => l >= 30 && r <= 1050), 'overlay text sits inside the frame');
  console.log(`     labels fully visible at sampled times: ${[...seen].join(', ')}`);
  await close();
  expect(errors.length === 0, `film: no console or page errors ${errors.join(' | ')}`);
}

const deg = (r) => (r * 180) / Math.PI;
const view = (p) => p.evaluate(() => window.app.view);
const rest = async (p, extra = 250) => { await p.waitForTimeout(80); await p.waitForFunction(() => !window.app.view.moving, null, { timeout: 15000 }); await p.waitForTimeout(extra); };
const loaded = (p) => p.waitForFunction(() => window.app.tiles.settled, null, { timeout: 30000 });
const far = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const hoods = () => Object.fromEntries(JSON.parse(readFileSync('dist/data/city.json', 'utf8')).neighborhoods.map(([n, x, y]) => [n, { x, z: -y }]));
const card = async (p, press) => {
  await loaded(p);
  const size = p.viewportSize();
  for (let k = 0; k < 12; k++) {
    const t = await p.evaluate(([x, y]) => window.app.findTree(x, y), [size.width * (0.5 + 0.08 * ((k % 4) - 1.5)), size.height * (0.5 + 0.06 * (k % 3))]);
    if (!t) continue;
    await press(t.x, t.y);
    await p.waitForTimeout(200);
    if (await p.locator('#card').isVisible()) {
      const text = (await p.locator('#card').innerText()).replace(/\n/g, ' / '), ring = await p.locator('#tree-ring').boundingBox();
      const off = Math.hypot(ring.x + ring.width / 2 - t.x, ring.y + ring.height / 2 - t.y);
      return text.startsWith(t.name) && off < 6 ? text : `wrong tree, ${off.toFixed(0)} px off: ${text}`;
    }
  }
  return '';
};
const cardOk = (text) => !text.startsWith('wrong') && /DBH/.test(text) && /Drawn \d+ m tall/.test(text) && /Deciduous|Evergreen|unknown/.test(text);

const pause = (p, ms = 250) => p.waitForTimeout(ms);
/** Layers, credits, 311 filter and both new cards, the same on desktop and phone. `press` is a real click or tap at a point. */
async function twin(p, say, name, press) {
  const hit = async (sel) => { const l = p.locator(sel); await l.scrollIntoViewIfNeeded(); await pause(p, 60); const b = await l.boundingBox(); await press(b.x + b.width / 2, b.y + b.height / 2); await pause(p, 150); };
  const text = async (sel) => (await p.locator(sel).innerText()).replace(/\s*\n\s*/g, ' / ');
  const pixels = async () => { const b = await p.screenshot(); return p.evaluate(async (d) => {
    const i = await createImageBitmap(await (await fetch(`data:image/png;base64,${d}`)).blob()), c = new OffscreenCanvas(160, 160), g = c.getContext('2d');
    g.drawImage(i, i.width * 0.35, i.height * 0.55, i.width * 0.5, i.height * 0.2, 0, 0, 160, 160);
    return [...g.getImageData(0, 0, 160, 160).data];
  }, b.toString('base64')); };
  const differ = (a, b) => a.reduce((x, v, i) => x + Math.abs(v - b[i]), 0) / a.length;
  const start = await p.evaluate(() => window.app.layers);
  say(start.buildings && start.trees && start.transit && start.lights && !start.calls, 'starts with buildings, trees, transit and streetlights on and 311 off');

  // Each switch changes the state and the picture. Time stands still, so nothing else moves.
  await p.evaluate(() => window.app.jump({ x: -700, z: 300, heading: 0.6, tilt: 0.9, distance: 1500 })); await pause(p, 400); await loaded(p);
  if ((await p.textContent('#play')) === 'Pause') await hit('#play');
  await hit('#layers-button');
  say(await p.locator('#layers-panel').isVisible() && await p.locator('.layer').count() === 5, 'Layers opens with five switches');
  await p.screenshot({ path: `output/check/${name}-layers.png` });
  const failed = [];
  for (const k of ['buildings', 'trees', 'transit', 'lights', 'calls']) {
    if (k === 'transit') { await p.evaluate(() => window.app.jump({ x: -700, z: 300, heading: 0.6, tilt: 0.9, distance: 3500 })); await pause(p, 400); await loaded(p); }
    const sel = `.layer[data-layer=${k}]`, was = await p.getAttribute(sel, 'aria-checked'), a = await pixels();
    await hit(sel); if (k === 'calls') await p.waitForSelector('#calls-pills button'); await pause(p, 900);
    const b = await pixels(), now = await p.getAttribute(sel, 'aria-checked');
    await hit(sel); await pause(p, 900); await loaded(p);
    const c = await pixels(), d = differ(a, b), e = differ(a, c);
    if (was === now || d < 0.15 || e > d * 0.5 || (await p.getAttribute(sel, 'aria-checked')) !== was) failed.push(`${k} (${was}>${now}, picture ${d.toFixed(2)}, back ${e.toFixed(2)})`);
  }
  say(!failed.length, `all five layers switch off and on, in state and in picture ${failed.join(', ')}`);
  await hit('#sources-button');
  const credits = await p.locator('#source-list section').evaluateAll((l) => l.map((x) => x.innerText));
  say(credits.length === 5 && credits.every((c) => /Vintage/.test(c) && /Drawn/.test(c) && /\d/.test(c) && /Note/.test(c)) && credits.some((c) => c.includes('DateCreated')), 'Data and sources lists all five layers with source, vintage, count and note');
  await p.locator('#sources-button').scrollIntoViewIfNeeded();
  await p.screenshot({ path: `output/check/${name}-sources.png` });
  await hit('#sources-button'); await hit('#layers-button');

  // 311: one tap on, windows, category, card.
  await hit('#home'); await rest(p);
  await hit('#calls-button'); await rest(p, 900);
  const s = JSON.parse(readFileSync('dist/data/stats.json', 'utf8')).calls311, number = (n) => n.toLocaleString('en-US'), wrong = [];
  for (const [w, days] of [['30d', 'Nov 30'], ['12m', 'Dec 29, 2025'], ['90d', 'Oct 1']]) {
    await hit(`#calls-window [data-window='${w}']`);
    const t = await text('#calls-note');
    if (!t.includes(number(s.windows[w].aggregated)) || !t.includes(days) || (await p.evaluate(() => window.app.twin.calls.window)) !== w) wrong.push(`${w}: ${t}`);
  }
  say(!wrong.length, `311: 30 d, 90 d and 12 mo show their own totals and dates ${wrong.join(', ')}`);
  const small = await p.locator('#hud button, #controls button, #search-input, #layer-buttons button, #calls-bar button').evaluateAll((l) => l.filter((b) => b.offsetWidth < 40 || b.offsetHeight < 40).map((b) => b.textContent));
  await hit('#layers-button');
  small.push(...await p.locator('#layers-panel button, #layers-panel summary').evaluateAll((l) => l.filter((b) => b.offsetWidth < 40 || b.offsetHeight < 40).map((b) => b.textContent)));
  const layout = await p.evaluate(() => { const r = (q) => document.querySelector(q).getBoundingClientRect(), a = r('#layers-panel'), b = r('#calls-bar'); return a.bottom <= b.top && b.left >= 0 && b.right <= innerWidth && document.documentElement.scrollWidth <= innerWidth; });
  await hit('#layers-button');
  say(!small.length && layout, `every button, switch and pill is at least 40 px, and panel and 311 bar do not overlap ${small.join(', ')}`);
  await hit(`#calls-pills [data-category='2']`); await pause(p, 900);
  const third = s.top_categories[2];
  say((await text('#calls-note')).includes(number(s.by_category['90d'][third])), `311: filter ${third} shows ${number(s.by_category['90d'][third])} calls`);
  await p.screenshot({ path: `output/check/${name}-311-filter.png` });
  await hit(`#calls-pills [data-category='-1']`); await pause(p, 900);
  const hex = await p.evaluate(() => window.app.findHex());
  if (hex) await press(hex.x, hex.y);
  await pause(p);
  const calls = hex && await p.locator('#card').isVisible() ? await text('#card') : '';
  const rows = await p.locator('#card li span:last-child').allInnerTexts(), added = rows.reduce((x, r) => x + Number(r.replace(/,/g, '')), 0);
  say(calls.startsWith(`${number(hex?.total ?? -1)} call`) && calls.includes('Oct 1 to Dec 29, 2026') && added === hex.total, `tapping a 311 column opens its card, and its categories add up: ${calls}`);
  const free = await p.evaluate(() => { const a = document.getElementById('card').getBoundingClientRect(), b = document.getElementById('calls-bar').getBoundingClientRect(); return a.left >= 0 && a.right <= innerWidth && a.top >= 0 && a.bottom <= b.top; });
  say(free, 'the card fits on screen, clear of the 311 bar');
  await p.screenshot({ path: `output/check/${name}-311-card.png` });
  await hit('#calls-close');
  say(!(await p.locator('#calls-bar').isVisible()) && !(await p.locator('#card').isVisible()), 'closing 311 removes its bar and its card');
  await rest(p);

  // Street light card, in Midtown where sodium and LED meet.
  await p.evaluate(() => window.app.jump({ x: 1430, z: 780, heading: 0.32, tilt: 1.08, distance: 200 })); await pause(p, 400); await loaded(p); await pause(p);
  const v = p.viewportSize(), light = await p.evaluate(([x, y]) => window.app.findLight(x, y), [v.width / 2, v.height * 0.5]);
  if (light) await press(light.x, light.y);
  await pause(p);
  const lamp = light && await p.locator('#card').isVisible() ? await text('#card') : '';
  say(lamp.startsWith(`Streetlight ${light?.id}`) && ['Lamp', 'Wattage', 'Pole', 'Owner', 'Asset ID', 'Commissioned'].every((k) => lamp.includes(k)), `tapping a streetlight opens its card: ${lamp}`);
  await p.screenshot({ path: `output/check/${name}-light-card.png` });
}

async function desktop() {
  const { pages: [p], errors, close } = await open({ query: '', viewport: { width: 1440, height: 900 } });
  const say = (ok, what) => expect(ok, `desktop: ${what}`);
  const places = hoods();
  await rest(p);
  const home = await view(p);
  say(home.up > 10000 && Math.abs(home.heading) < 1e-6, `opens on the whole city from ${(home.up / 1000).toFixed(1)} km up`);
  const names = await p.locator('#hud button, #controls button, #search-input').evaluateAll((l) => l.map((b) => ({ name: b.getAttribute('aria-label') || b.textContent, w: b.offsetWidth, h: b.offsetHeight, tab: b.tabIndex })));
  say(names.every((n) => n.name && n.w >= 40 && n.h >= 40 && n.tab >= 0), `${names.length} controls are named, focusable and at least 40 px`);

  await p.keyboard.press('/');
  await p.keyboard.type('east sac');
  say((await p.locator('#search-list li').first().innerText()).includes('East Sacramento'), 'typing suggests East Sacramento at once');
  await p.keyboard.press('Enter');
  await rest(p);
  const there = await view(p);
  say(far(there, places['East Sacramento']) < 5 && there.distance < 3000, `search flies to East Sacramento (${far(there, places['East Sacramento']).toFixed(1)} m off, ${(there.distance / 1000).toFixed(1)} km away)`);
  await loaded(p);
  const tiles = await p.evaluate(() => window.app.tiles);
  say(tiles.full > 0 && tiles.lo > 0 && tiles.trees > 0 && tiles.megabytes < 6, `detail streamed in: ${tiles.lo} simple, ${tiles.full} full, ${tiles.trees} tree tiles, ${tiles.megabytes.toFixed(1)} MB`);

  // Left-drag: the grabbed ground point stays under the cursor.
  const grab = await p.evaluate(() => window.app.ground(700, 500));
  await p.mouse.move(700, 500); await p.mouse.down(); await p.mouse.move(860, 610, { steps: 8 }); await p.waitForTimeout(120);
  const held = await p.evaluate(() => window.app.ground(860, 610));
  await p.mouse.up();
  say(far(grab, held) < 1, `left-drag keeps the grabbed point under the cursor (${far(grab, held).toFixed(2)} m)`);
  await rest(p);

  // Right-drag and Ctrl+left-drag: orbit and tilt about the point under the cursor.
  for (const [what, down, up] of [['right-drag', () => p.mouse.down({ button: 'right' }), () => p.mouse.up({ button: 'right' })],
    ['Ctrl+left-drag', async () => { await p.keyboard.down('Control'); await p.mouse.down(); }, async () => { await p.mouse.up(); await p.keyboard.up('Control'); }]]) {
    const a = await view(p);
    await p.mouse.move(600, 520);
    const at = await p.evaluate(() => window.app.ground(600, 520));
    await down(); await p.mouse.move(760, 470, { steps: 8 }); await up(); await rest(p);
    const b = await view(p), s = await p.evaluate((g) => window.app.screen(g.x, g.z), at);
    say(Math.abs(deg(b.heading - a.heading)) > 20 && deg(b.tilt - a.tilt) > 5 && Math.hypot(s.x - 600, s.y - 520) < 2, `${what} turns ${deg(b.heading - a.heading).toFixed(0)} and tilts ${deg(b.tilt - a.tilt).toFixed(0)} degrees, pivot moved ${Math.hypot(s.x - 600, s.y - 520).toFixed(1)} px`);
  }

  // Wheel: towards the cursor.
  await p.mouse.move(900, 560);
  const aim = await p.evaluate(() => window.app.ground(900, 560)), z0 = await view(p);
  for (let k = 0; k < 6; k++) { await p.mouse.wheel(0, -240); await p.waitForTimeout(30); }
  await rest(p);
  const z1 = await view(p), aimed = await p.evaluate((g) => window.app.screen(g.x, g.z), aim);
  say(z1.up < z0.up * 0.2 && Math.hypot(aimed.x - 900, aimed.y - 560) < 4, `wheel zooms from ${z0.up.toFixed(0)} to ${z1.up.toFixed(0)} m up, ground under the cursor moved ${Math.hypot(aimed.x - 900, aimed.y - 560).toFixed(1)} px`);

  const text = await card(p, async (x, y) => { await p.mouse.move(x, y); await p.mouse.down(); await p.mouse.up(); });
  say(cardOk(text), `clicking a tree opens its card: ${text}`);
  await p.screenshot({ path: 'output/check/desktop-street.png' });
  await p.keyboard.press('Escape');
  await p.mouse.move(5, 895); await p.waitForTimeout(150);
  say(!(await p.locator('#card').isVisible()), 'Escape closes the card');

  await p.click('#compass'); await rest(p);
  const n = await view(p);
  const needle = await p.locator('#compass svg').getAttribute('style');
  say(Math.abs(deg(n.heading)) < 0.01 && /rotate\(-?0deg\)/.test(needle), `compass turns the view north (${deg(n.heading).toFixed(3)} degrees, ${needle})`);

  // Tilt limit, by mouse and by key, from close to the ground.
  await p.mouse.move(700, 300); await p.mouse.down({ button: 'right' });
  let least = Infinity;
  for (let k = 0; k < 14; k++) { await p.mouse.move(700, 300 - k * 60); await p.waitForTimeout(16); least = Math.min(least, (await view(p)).up); }
  await p.mouse.up({ button: 'right' });
  await p.keyboard.down('r'); await p.waitForTimeout(900); await p.keyboard.up('r');
  await p.keyboard.down('+'); await p.waitForTimeout(1500); await p.keyboard.up('+'); await rest(p);
  const low = await view(p);
  say(Math.min(least, low.up) >= 2.99 && deg(low.tilt) <= 84.01, `camera stays above ground: lowest ${Math.min(least, low.up).toFixed(1)} m, tilt ${deg(low.tilt).toFixed(1)} degrees`);

  await p.click('#home'); await rest(p);
  const back = await view(p);
  say(far(back, home) < 1 && Math.abs(back.distance - home.distance) < 1, 'home returns to the whole city');

  const moves = { ArrowUp: (a, b) => b.z < a.z, s: (a, b) => b.z > a.z, ArrowLeft: (a, b) => b.x < a.x, d: (a, b) => b.x > a.x, '+': (a, b) => b.distance < a.distance, '-': (a, b) => b.distance > a.distance,
    e: (a, b) => b.heading > a.heading, q: (a, b) => b.heading < a.heading, r: (a, b) => b.tilt > a.tilt, f: (a, b) => b.tilt < a.tilt };
  const failed = [];
  for (const [k, ok] of Object.entries(moves)) { const a = await view(p); await p.keyboard.press(k, { delay: 60 }); await rest(p, 0); if (!ok(a, await view(p))) failed.push(k); }
  await p.keyboard.press('e', { delay: 200 }); await p.keyboard.press('n'); await rest(p);
  if (Math.abs((await view(p)).heading) > 1e-4) failed.push('n');
  await p.keyboard.press('h'); await rest(p);
  if (far(await view(p), home) > 1) failed.push('h');
  say(!failed.length, `keyboard: arrows, WASD, + -, Q E, R F, N, H ${failed.length ? `failed: ${failed}` : 'all work'}`);
  const d0 = (await view(p)).distance;
  await p.click('#zoom-in'); await rest(p); const d1 = (await view(p)).distance; await p.click('#zoom-out'); await rest(p);
  say(Math.abs(d1 / d0 - 0.5) < 0.02 && Math.abs((await view(p)).distance / d0 - 1) < 0.02, 'zoom buttons halve and double the distance');

  // Address search: the live service, then the same with the service out of reach.
  const status = p.locator('#search-status');
  await p.fill('#search-input', '915 I St'); await p.press('#search-input', 'Enter');
  await p.waitForFunction(() => window.app.view.distance < 1000 || /outside|No address|not available/.test(document.getElementById('search-status').textContent), null, { timeout: 15000 });
  await rest(p);
  const hall = await view(p), live = hall.distance < 1000;
  if (live) say(far(hall, { x: -340, z: -98 }) < 150, `live address search finds 915 I St, City Hall (${far(hall, { x: -340, z: -98 }).toFixed(0)} m from the point ArcGIS gives)`);
  else console.log(`note desktop: address service gave no result just now: ${await status.innerText()}`);
  await p.route('**/geocoding.geo.census.gov/**', (r) => r.fulfill({ contentType: 'text/javascript', body: "parent.postMessage({}, '*')" }));
  await p.fill('#search-input', '100 Nowhere St'); await p.press('#search-input', 'Enter');
  await status.filter({ hasText: 'not available' }).waitFor({ timeout: 5000 });
  await p.fill('#search-input', 'oak park'); await p.press('#search-input', 'Enter'); await rest(p);
  say(far(await view(p), places['Central Oak Park']) < 5, 'without the address service, neighborhood search still flies');

  // Mode switch, scrubber, legend.
  await p.click('#layers-button'); await p.click('#tree-total');
  say(await p.locator('#trees .row').count() === 10, 'tree legend lists 10 archetypes');
  if ((await p.textContent('#play')) === 'Pause') await p.click('#play'); await p.locator('#scrub').fill('12'); await p.waitForTimeout(100);
  await p.click('#mode'); await p.waitForTimeout(400);
  say((await p.textContent('#clock')) === '5:09 PM PST' && await p.locator('#head h1').isVisible() && !(await p.locator('#hud').isVisible()), 'Film button and scrubber show the film at 5:09 PM');
  await p.screenshot({ path: 'output/check/film-browser.png' });
  await close();
  say(!errors.length, `no console or page errors ${errors.join(' | ')}`);
}

async function mobile() {
  const { pages: [p], errors, close } = await open({ query: '', viewport: { width: 390, height: 844 }, context: { hasTouch: true, isMobile: true, deviceScaleFactor: 3 } });
  const say = (ok, what) => expect(ok, `phone: ${what}`);
  const cdp = await p.context().newCDPSession(p);
  const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id })) });
  const gesture = async (from, to, steps = 10) => {
    await touch('touchStart', from);
    for (let k = 1; k <= steps; k++) { await touch('touchMove', from.map((f, i) => f.map((v, j) => v + ((to[i][j] - v) * k) / steps))); await p.waitForTimeout(16); }
    await p.waitForTimeout(80);
    await touch('touchEnd', []);
    await rest(p);
  };
  await rest(p);
  await p.screenshot({ path: 'output/check/phone-home.png' });
  const fits = await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('#hud button, #controls button, #search-input')].every((b) => { const r = b.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight && r.width >= 40 && r.height >= 40; }));
  say(fits, 'controls fit the screen and are at least 40 px');
  await p.tap('#search-input'); await p.keyboard.type('natomas park'); await p.tap('#search-list li >> nth=0'); await rest(p);
  let a = await view(p);
  say(far(a, hoods()['Natomas Park']) < 5, 'search flies to Natomas Park');
  await gesture([[195, 420]], [[120, 520]]);
  let b = await view(p);
  say(far(a, b) > 30 && Math.abs(b.up - a.up) < 1, `one finger pans (${far(a, b).toFixed(0)} m)`);
  a = b; await gesture([[165, 400], [225, 440]], [[90, 350], [300, 490]]); b = await view(p);
  say(b.up < a.up * 0.5 && Math.abs(deg(b.heading - a.heading)) < 3, `pinch zooms in (${a.up.toFixed(0)} to ${b.up.toFixed(0)} m up)`);
  a = b; await gesture([[115, 420], [275, 420]], [[138, 363], [252, 477]]); b = await view(p);
  say(Math.abs(deg(b.heading - a.heading)) > 25, `two-finger twist turns ${deg(b.heading - a.heading).toFixed(0)} degrees`);
  a = b; await gesture([[140, 460], [250, 460]], [[140, 400], [250, 400]]); b = await view(p);
  say(deg(b.tilt - a.tilt) > 10 && Math.abs(b.heading - a.heading) < 0.02, `two fingers up tilt ${deg(b.tilt - a.tilt).toFixed(0)} degrees`);
  const text = await card(p, (x, y) => p.touchscreen.tap(x, y));
  say(cardOk(text), `tapping a tree opens its card: ${text}`);
  await p.screenshot({ path: 'output/check/phone-street.png' });
  await p.tap('#compass'); await rest(p);
  say(Math.abs((await view(p)).heading) < 1e-4, 'compass turns the view north');
  await p.tap('#home'); await rest(p);
  say((await view(p)).up > 10000, 'home returns to the whole city');
  await close();
  say(!errors.length, `no console or page errors ${errors.join(' | ')}`);
}

/** The layer tests get pages of their own, so they run beside the navigation tests instead of after them. */
async function layers(name, options, tap) {
  const { pages: [p], errors, close } = await open({ query: '', ...options });
  const say = (ok, what) => expect(ok, `${name} layers: ${what}`);
  await rest(p);
  await twin(p, say, name, (x, y) => (tap ? p.touchscreen.tap(x, y) : p.mouse.click(x, y)));
  await close();
  say(!errors.length, `no console or page errors ${errors.join(' | ')}`);
}
const PHONE = { viewport: { width: 390, height: 844 }, context: { hasTouch: true, isMobile: true, deviceScaleFactor: 3 } };

/** Two numbers per view: what the screen loop achieves (capped by the display rate) and what a frame really costs with the cap off. */
async function speed() {
  const street = { x: 3900, z: 1500, heading: 0.5, tilt: 1.2, distance: 220 };
  // Streetlights are on everywhere; the last two views add the 311 columns.
  const views = { citywide: null, street, 'neighborhood': { x: -695, z: 3387, heading: 0, tilt: 1.0, distance: 2600 }, 'street with 311': street, 'citywide with 311': 'home' };
  for (const [name, opts] of [['desktop 1440x900', { viewport: { width: 1440, height: 900 } }], ['phone layout 390x844 at 1.75x (on this GPU, not a phone)', { viewport: { width: 390, height: 844 }, context: { hasTouch: true, isMobile: true, deviceScaleFactor: 3 } }]]) {
    const { pages: [p], errors, close } = await open({ query: '', ...opts });
    if (name.startsWith('desktop')) console.log(`     GPU: ${await p.evaluate(() => window.app.gpu)}`);
    for (const [where, to] of Object.entries(views)) {
      if (where === 'street with 311') { await p.click('#calls-button'); await p.waitForSelector('#calls-pills button'); }
      if (to === 'home') { await p.click('#home'); await rest(p); } else if (to) await p.evaluate((v) => window.app.jump(v), to);
      await p.waitForTimeout(300); await loaded(p); await p.waitForTimeout(700);
      const r = await p.evaluate(async () => {
        const at = await new Promise((done) => { const l = []; const f = (n) => { l.push(n); if (l.length < 181) requestAnimationFrame(f); else done(l); }; requestAnimationFrame(f); });
        const c = window.app.cost(70).slice(10).sort((x, y) => x - y);
        return { fps: 180000 / (at[180] - at[0]), median: c[30], p95: c[56], q: window.app.quality };
      });
      expect(r.fps > 57, `${name}, ${where}: 60 fps on screen`);
      console.log(`     ${name}, ${where}: ${r.fps.toFixed(0)} fps on screen; ${r.median.toFixed(1)} ms per frame uncapped (95th percentile ${r.p95.toFixed(1)} ms); ${r.q.calls} draw calls, ${(r.q.triangles / 1e6).toFixed(2)} M triangles, pixel ratio ${r.q.pixelRatio}`);
      expect(r.p95 < 16.7, `${name}, ${where}: 95 in 100 uncapped frames take under 16.7 ms`);
    }
    await close();
    expect(!errors.length, `${name}: no errors while measuring ${errors.join(' | ')}`);
  }
}

data();
const only = process.argv.slice(2), run = (n, f) => (!only.length || only.includes(n) ? f() : null);
await Promise.all([run('film', film), run('desktop', desktop), run('mobile', mobile),
  run('desktop-layers', () => layers('desktop', { viewport: { width: 1440, height: 900 } }, false)), run('phone-layers', () => layers('phone', PHONE, true))].map((j) => j?.catch?.((e) => expect(false, `stopped: ${e.message.split('\n')[0]}`))));
await run('speed', speed);
if (failures.length) { console.error(`${failures.length} check(s) failed`); process.exit(1); }
console.log('All checks passed');
