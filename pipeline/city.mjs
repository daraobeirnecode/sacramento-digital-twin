// Shared by the City of Sacramento steps (trees, streetlights, 311): service calls, city limits, projection, and the tile and payload totals.
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

export const CITY = 'https://services5.arcgis.com/54falWtcpty3V47Z/arcgis/rest/services';
export const OUT = 'public/data', TILES = `${OUT}/tiles`;
export const read = (f) => JSON.parse(readFileSync(f, 'utf8'));
export const die = (m) => { console.error(m); process.exit(1); };
export const sum = (o) => Object.values(o).reduce((s, n) => s + n, 0);
export const pct = (n, d) => Math.round((10000 * n) / d) / 100;
export const N = (n) => n.toLocaleString('en-US').padStart(8);
export const mb = (n) => `${(n / 1e6).toFixed(2)} MB`;

export async function call(url, params) {
  for (let k = 0; ; k++) {
    try {
      const r = await fetch(url, { method: 'POST', body: new URLSearchParams({ f: 'json', ...params }), signal: AbortSignal.timeout(90000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const d = await r.json();
      if (d.error) throw new Error(JSON.stringify(d.error));
      return d;
    } catch (e) {
      if (k === 4) throw e;
      console.log(`  retry after: ${e.message}`);
      await new Promise((ok) => setTimeout(ok, 2000 * (k + 1)));
    }
  }
}
/** Runs `work` over the list, a few at a time. */
export async function pool(list, size, work) {
  let next = 0;
  await Promise.all(Array.from({ length: size }, async () => { while (next < list.length) { const i = next++; await work(list[i], i); } }));
}
export const needFields = (layer, fields) => {
  const names = new Set(layer.fields.map((f) => f.name)), missing = fields.filter((f) => !names.has(f));
  if (missing.length) throw new Error(`the City layer no longer has: ${missing.join(', ')}`);
};

/** Same files and same query as pipeline/fetch.py, so either side can make them. */
export async function cityLayer(name, layer, where) {
  const file = `data/raw/${name}.json`;
  if (!existsSync(file)) {
    const d = await call(`${CITY}/${layer}/FeatureServer/0/query`, { where, outFields: '*', outSR: '32610' });
    if (d.exceededTransferLimit || !d.features?.length) throw new Error(`${layer}: incomplete response`);
    mkdirSync('data/raw', { recursive: true });
    writeFileSync(file, JSON.stringify({ ...d, fetched: new Date().toISOString() }));
  }
  return read(file);
}

/** Even-odd test over flat [x, y, x, y, ...] rings, which also takes care of holes. */
export const inRing = (x, y, r) => {
  let c = false;
  for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2)
    if (r[i + 1] > y !== r[j + 1] > y && x < ((r[j] - r[i]) * (y - r[i + 1])) / (r[j + 1] - r[i + 1]) + r[i]) c = !c;
  return c;
};
/** The official limits in scene metres, and the test for a point. */
export async function cityLimits(origin) {
  const layer = await cityLayer('city_boundary', 'City_Boundary', "DISTRICT='CITY OF SACRAMENTO'").catch((e) => die(`City limits download failed: ${e.message}`));
  if (layer.features.length !== 1) die(`expected one City of Sacramento polygon, found ${layer.features.length}`);
  const local = (ring) => ring.slice(0, -1).flatMap(([x, y]) => [x - origin[0], y - origin[1]]);
  const rings = layer.features[0].geometry.rings.map(local);
  return { layer, rings, local, inCity: (x, y) => rings.filter((r) => inRing(x, y, r)).length % 2 === 1 };
}

/** Web Mercator (EPSG:3857) to UTM 10N metres (EPSG:32610), Kruger series. */
export function mercatorToUtm(mx, my) {
  const R = 6378137, f = 1 / 298.257223563, n = f / (2 - f), e = (2 * Math.sqrt(n)) / (1 + n);
  const A = (R / (1 + n)) * (1 + n ** 2 / 4 + n ** 4 / 64);
  const a = [n / 2 - (2 / 3) * n ** 2 + (5 / 16) * n ** 3, (13 / 48) * n ** 2 - (3 / 5) * n ** 3, (61 / 240) * n ** 3];
  const s = Math.tanh(my / R), l = mx / R + (123 * Math.PI) / 180;
  const t = Math.sinh(Math.atanh(s) - e * Math.atanh(e * s)), xi = Math.atan2(t, Math.cos(l)), eta = Math.atanh(Math.sin(l) / Math.sqrt(1 + t * t));
  let E = eta, Nn = xi;
  a.forEach((k, i) => { const j = 2 * (i + 1); E += k * Math.cos(j * xi) * Math.sinh(j * eta); Nn += k * Math.sin(j * xi) * Math.cosh(j * eta); });
  return [500000 + 0.9996 * A * E, 0.9996 * A * Nn];
}

// ---------------------------------------------------------------- totals

const LOD0 = ['base.json', 'massing.bin', 'lights.bin', 'canopy.bin', 'city.json', 'trees.json', 'transit.json', 'transit.bin', 'lights-overview.bin', 'streetlights.json', 'tiles/manifest.json'];
const spread = (v) => { v.sort((a, b) => a - b); return { min: v[0], median: v[v.length >> 1], max: v.at(-1) }; };

/** Tile and payload totals for stats.json, from the manifest and the files that exist now. Every City step ends with this. */
export function totals() {
  const { size, tiles } = read(`${TILES}/manifest.json`);
  for (const t of tiles) for (const [k, n] of Object.entries(t.bytes)) if (n && statSync(`${TILES}/${t.id}.${k}.bin`).size !== n) die(`${t.id}.${k}.bin: size differs from the manifest`);
  const file = (f) => { const b = readFileSync(`${OUT}/${f}`); return { bytes: b.length, gzip: gzipSync(b).length }; };
  const files = Object.fromEntries(LOD0.filter((f) => existsSync(`${OUT}/${f}`)).map((f) => [f, file(f)]));
  const all = (t) => sum(t.bytes), inTiles = (...k) => tiles.reduce((s, t) => s + k.reduce((x, y) => x + (t.bytes[y] ?? 0), 0), 0);
  const calls = existsSync(`${OUT}/calls311.json`) ? file('calls311.json') : { bytes: 0, gzip: 0 };
  const layer = (names, ...kinds) => {
    const o = names.reduce((s, f) => s + (files[f]?.bytes ?? 0), 0), t = inTiles(...kinds);
    return { overview_bytes: o, overview_gzip_bytes: names.reduce((s, f) => s + (files[f]?.gzip ?? 0), 0), tile_bytes: t, total_bytes: o + t };
  };
  const lod0 = { files, bytes: Object.values(files).reduce((s, f) => s + f.bytes, 0), gzip_bytes: Object.values(files).reduce((s, f) => s + f.gzip, 0) };
  const total = tiles.reduce((s, t) => s + all(t), 0);
  return {
    tiles: { size_m: size, count: tiles.length, with_buildings: tiles.filter((t) => t.buildings).length, with_trees: tiles.filter((t) => t.trees).length, with_lights: tiles.filter((t) => t.lights).length,
      files: tiles.reduce((s, t) => s + Object.values(t.bytes).filter(Boolean).length, 0), bytes: spread(tiles.map(all)), total_bytes: total },
    lod0,
    payload: { total_bytes: lod0.bytes + total + calls.bytes, note: 'overview files, every tile and the 311 file, without stats.json',
      layers: {
        base_map: layer(['base.json', 'city.json', 'tiles/manifest.json']),
        buildings_and_local_streets: layer(['massing.bin', 'lights.bin'], 'lo', 'full'),
        trees: layer(['canopy.bin', 'trees.json'], 'trees'),
        transit: layer(['transit.json', 'transit.bin']),
        streetlights: layer(['lights-overview.bin', 'streetlights.json'], 'lights'),
        calls311: { on_demand_bytes: calls.bytes, on_demand_gzip_bytes: calls.gzip, total_bytes: calls.bytes },
      } },
  };
}
