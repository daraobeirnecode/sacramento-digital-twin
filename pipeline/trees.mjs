// City of Sacramento layers -> public/data: tree tiles, tree index, coarse canopy, city limits, neighborhoods, tile manifest.
// Node only, no packages: `npm run data` runs it after the Python pipeline, and `npm run build` runs it with
// --if-missing, because City data is not in Git and a fresh clone (or Vercel) has to make these files.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

const CITY = 'https://services5.arcgis.com/54falWtcpty3V47Z/arcgis/rest/services';
const LAYER = `${CITY}/City_Maintained_Trees/FeatureServer/0`;
const RAW = 'data/raw/trees', OUT = 'public/data', TILES = `${OUT}/tiles`, PAGE = 2000;
const MADE = ['trees.json', 'canopy.bin', 'city.json', 'tiles/manifest.json'];
const FIELDS = ['ASSET_ID', 'GISOBJID', 'SPECIES', 'BOTANICAL', 'CULTIVAR', 'DBH', 'STEMS', 'PLANTTYPE', 'GROWSPACE', 'LANDUSE', 'CONDUCTOR', 'HDSCAPE'];
const read = (f) => JSON.parse(readFileSync(f, 'utf8'));
const pct = (n, d) => Math.round((10000 * n) / d) / 100;
const die = (m) => { console.error(m); process.exit(1); };

if (process.argv.includes('--if-missing') && MADE.every((f) => existsSync(`${OUT}/${f}`))) process.exit(0);
const MAP = read('pipeline/species_archetypes.json');

async function call(url, params) {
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

/** Same files and same query as pipeline/fetch.py, so either side can make them. */
async function cityLayer(name, layer, where) {
  const file = `data/raw/${name}.json`;
  if (!existsSync(file)) {
    const d = await call(`${CITY}/${layer}/FeatureServer/0/query`, { where, outFields: '*', outSR: '32610' });
    if (d.exceededTransferLimit || !d.features?.length) throw new Error(`${layer}: incomplete response`);
    mkdirSync('data/raw', { recursive: true });
    writeFileSync(file, JSON.stringify({ ...d, fetched: new Date().toISOString() }));
  }
  return read(file);
}

async function download() {
  const layer = await call(LAYER, {});
  const names = new Set(layer.fields.map((f) => f.name));
  const missing = FIELDS.filter((f) => !names.has(f));
  if (missing.length) throw new Error(`the City layer no longer has: ${missing.join(', ')}`);
  const { count } = await call(`${LAYER}/query`, { where: '1=1', returnCountOnly: 'true' });
  const tmp = `${RAW}.part`;
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  const offsets = Array.from({ length: Math.ceil(count / PAGE) }, (_, i) => i * PAGE);
  const files = offsets.map((o) => `page-${String(o).padStart(6, '0')}.json`);
  let next = 0;
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (next < offsets.length) {
      const i = next++;
      const d = await call(`${LAYER}/query`, { where: '1=1', outFields: FIELDS.join(','), outSR: '32610', orderByFields: 'ASSET_ID',
        resultOffset: String(offsets[i]), resultRecordCount: String(PAGE), returnGeometry: 'true' });
      writeFileSync(`${tmp}/${files[i]}`, JSON.stringify(d));
    }
  }));
  // Written last, so an interrupted download is never mistaken for a full one.
  writeFileSync(`${tmp}/manifest.json`, JSON.stringify({
    fetched: new Date().toISOString(), layerEdited: new Date(layer.editingInfo.dataLastEditDate).toISOString(), scope: 'whole layer', count, files,
  }));
  rmSync(RAW, { recursive: true, force: true });
  renameSync(tmp, RAW);
}

// ---------------------------------------------------------------- names

/** "maple, trident" and "TRIDENT MAPLE" share a key. Idea from Dara's sac-city-of-trees. */
const nameKey = (s) => s.toLowerCase().replace(/\b(tree|spp|species)\b/g, ' ').split(/[^a-z]+/).filter(Boolean).sort().join(' ');
const clean = (s) => (s ?? '').replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim();
const sentence = (s) => s.charAt(0).toUpperCase() + s.slice(1);
function commonName(s) {
  let c = clean(s);
  if (c === c.toUpperCase()) c = c.toLowerCase();
  const [a, b] = c.split(/,\s*/, 2);
  if (b) c = /^spp/.test(b) ? `${a} (species not recorded)` : `${b} ${a}`;
  return sentence(c.replace(/ spp\.?$/, ' (species not recorded)'));
}
const isBotanical = (r) => /[a-z]/.test(clean(r.BOTANICAL)) && clean(r.BOTANICAL) !== clean(r.SPECIES);

function mapper(records) {
  // Some records repeat the common name in BOTANICAL. Learn the botanical name from the well-formed ones.
  const votes = new Map();
  for (const r of records.filter(isBotanical)) {
    const k = nameKey(clean(r.SPECIES)), v = votes.get(k) ?? votes.set(k, new Map()).get(k);
    const b = clean(r.BOTANICAL);
    v.set(b, (v.get(b) ?? 0) + 1);
  }
  const rules = Object.entries(MAP.rules).sort((a, b) => b[0].length - a[0].length);
  const cache = new Map();
  return (r) => {
    const id = `${r.BOTANICAL}|${r.SPECIES}`;
    if (cache.has(id)) return cache.get(id);
    const common = clean(r.SPECIES);
    let botanical = clean(r.BOTANICAL), how = 'botanical';
    if (!isBotanical(r)) {
      const v = votes.get(nameKey(common));
      const word = MAP.common_name_words.find(([w]) => common.toLowerCase().includes(w));
      botanical = v ? [...v].sort((a, b) => b[1] - a[1])[0][0] : word ? word[1] : '';
      how = v ? 'matched common name' : word ? 'word in common name' : 'none';
    }
    botanical = sentence(MAP.botanical_typos[botanical.toLowerCase()] ?? botanical);
    if (/^\w+$/.test(botanical)) botanical += ' spp';
    const low = botanical.toLowerCase();
    const rule = rules.find(([k]) => low.startsWith(k) && !/[a-z]/.test(low[k.length] ?? ''))?.[1];
    const out = { common: common ? commonName(common) : 'Not recorded', botanical, to: rule?.to ?? 'generic', h: rule?.h ?? 1, w: rule?.w ?? 1, how };
    cache.set(id, out);
    return out;
  };
}

const MID = MAP.dbh_inches.classes.map((c) => c[1]);
const UPPER = [3.5, 6.5, 12.5, 18.5, 24.5, 36.5, 48.5, Infinity];
/** Index of the DBH class, or -1. Accepts "7 to 12", "7 - 12", "49+" and plain numbers. */
function dbhClass(s) {
  const n = (s ?? '').match(/\d+(\.\d+)?/g)?.map(Number);
  if (!n) return -1;
  const mid = n.length > 1 ? (n[0] + n[1]) / 2 : n[0];
  return mid > 0 ? UPPER.findIndex((u) => mid < u) : -1;
}

// ---------------------------------------------------------------- run

const refresh = process.argv.includes('--refresh');
if (refresh || !existsSync(`${RAW}/manifest.json`) || read(`${RAW}/manifest.json`).scope !== 'whole layer') {
  console.log('Downloading City Maintained Trees');
  await download().catch((e) => die(`City tree download failed: ${e.message}`));
} else console.log('City Maintained Trees: cached');
if (process.argv.includes('--fetch-only')) process.exit(0);

const [limits, hoods] = await Promise.all([cityLayer('city_boundary', 'City_Boundary', "DISTRICT='CITY OF SACRAMENTO'"),
  cityLayer('city_neighborhoods', 'Neighborhoods', '1=1')]).catch((e) => die(`City layer download failed: ${e.message}`));
if (limits.features.length !== 1) die(`expected one City of Sacramento polygon, found ${limits.features.length}`);
const built = read(`${OUT}/stats.json`), ORIGIN = built.origin_utm;
const index0 = read(`${TILES}/index.json`), SIZE = index0.size;

/** Even-odd test over flat [x, y, x, y, ...] rings, which also takes care of holes. */
const inRing = (x, y, r) => {
  let c = false;
  for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2)
    if (r[i + 1] > y !== r[j + 1] > y && x < ((r[j] - r[i]) * (y - r[i + 1])) / (r[j + 1] - r[i + 1]) + r[i]) c = !c;
  return c;
};
const local = (ring) => ring.slice(0, -1).flatMap(([x, y]) => [x - ORIGIN[0], y - ORIGIN[1]]);
const cityRings = limits.features[0].geometry.rings.map(local);
const inCity = (x, y) => cityRings.filter((r) => inRing(x, y, r)).length % 2 === 1;

const man = read(`${RAW}/manifest.json`);
const features = man.files.flatMap((f) => read(`${RAW}/${f}`).features);
const assets = new Set(features.map((f) => f.attributes.ASSET_ID));
if (features.length !== man.count) die(`City trees: downloaded ${features.length}, service counted ${man.count}`);
if (assets.size !== man.count) die(`City trees: ${assets.size} unique ASSET_IDs, service counted ${man.count}`);

const excluded = { 'vacant site': 0, 'unplantable site': 0, stump: 0, 'dead tree': 0, 'no geometry': 0, 'repeated ASSET_ID': 0, 'repeated GISOBJID': 0, 'outside city limits': 0 };
const seenAsset = new Set(), seenGis = new Set(), kept = [];
for (const { attributes: a, geometry: g } of features) {
  const text = `${a.SPECIES} ${a.BOTANICAL} ${a.PLANTTYPE}`.toLowerCase();
  const site = Object.entries(MAP.not_a_tree).find(([w]) => text.includes(w))?.[1];
  const x = g ? g.x - ORIGIN[0] : NaN, y = g ? g.y - ORIGIN[1] : NaN;
  const why = site ?? (!Number.isFinite(x) || !Number.isFinite(y) ? 'no geometry' : seenAsset.has(a.ASSET_ID) ? 'repeated ASSET_ID'
    : a.GISOBJID != null && seenGis.has(a.GISOBJID) ? 'repeated GISOBJID' : !inCity(x, y) ? 'outside city limits' : null);
  if (why) { excluded[why]++; continue; }
  seenAsset.add(a.ASSET_ID);
  seenGis.add(a.GISOBJID);
  kept.push({ a, x, y });
}
const dropped = Object.values(excluded).reduce((s, n) => s + n, 0);
if (kept.length + dropped !== features.length) die('City trees: kept and excluded do not add up');

const mapTree = mapper(kept.map((t) => t.a));
const keys = Object.keys(MAP.archetypes);
for (const t of kept) { t.sp = mapTree(t.a); t.dbh = dbhClass(t.a.DBH); t.recorded = t.dbh >= 0; }
const usual = Object.fromEntries(keys.map((k) => {
  const v = kept.filter((t) => t.sp.to === k && t.recorded).map((t) => t.dbh).sort((a, b) => a - b);
  return [k, v[v.length >> 1] ?? 2];
}));
for (const t of kept) if (!t.recorded) t.dbh = usual[t.sp.to];

// A few riverbank points fall inside the simplified water outline; those stand at water level, not in mid-air.
const water = read(`${OUT}/base.json`).water.map((delta) => {
  const rings = delta.map((r) => { const o = r.slice(); for (let i = 2; i < o.length; i++) o[i] += o[i - 2]; return o; });
  const xs = rings[0].filter((_, i) => i % 2 === 0), ys = rings[0].filter((_, i) => i % 2);
  return { rings, box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] };
});
for (const t of kept) {
  const x = t.x * 10, y = t.y * 10;
  t.wet = water.some(({ rings, box: b }) => x > b[0] && x < b[2] && y > b[1] && y < b[3] && rings.filter((r) => inRing(x, y, r)).length % 2 === 1);
}

const groups = new Map();
for (const t of kept) {
  const id = `${t.sp.common.toLowerCase()}|${t.sp.botanical}`;
  if (!groups.has(id)) groups.set(id, { ...t.sp, n: 0 });
  t.id = id;
  groups.get(id).n++;
}
const species = [...groups].sort((a, b) => b[1].n - a[1].n);
const index = new Map(species.map(([id], i) => [id, i]));
const tally = (list, f) => { const m = {}; for (const t of list) { const k = f(t); m[k] = (m[k] ?? 0) + 1; } return m; };
const topOf = (list, n) => Object.entries(tally(list, (t) => t.sp.botanical || t.sp.common)).sort((a, b) => b[1] - a[1]).slice(0, n)
  .map(([name, count]) => ({ name, common: species.find(([, s]) => (s.botanical || s.common) === name)[1].common, count, pct: pct(count, list.length) }));
const leaf = (t) => MAP.archetypes[t.sp.to].leaf;
const summary = (list) => {
  const by = tally(list, (t) => t.sp.to), l = tally(list, leaf);
  return {
    trees: list.length, by_archetype: Object.fromEntries(keys.map((k) => [k, by[k] ?? 0])),
    deciduous: l.deciduous ?? 0, evergreen: l.evergreen ?? 0, leaf_unknown: l.unknown ?? 0, deciduous_pct: pct(l.deciduous ?? 0, list.length),
    dbh_default: list.filter((t) => !t.recorded).length, dbh_default_pct: pct(list.filter((t) => !t.recorded).length, list.length),
    generic_pct: pct(by.generic ?? 0, list.length), top_species: topOf(list, 10),
  };
};
const stats = {
  source: 'City of Sacramento, City Maintained Trees', layer: LAYER, fetched: man.fetched, layer_edited: man.layerEdited,
  service_count: man.count, downloaded: features.length, unique_asset_ids: assets.size, drawn: kept.length,
  excluded, excluded_total: dropped, at_water_level: kept.filter((t) => t.wet).length,
  names: tally(kept, (t) => t.sp.how), dbh_default_class: Object.fromEntries(keys.map((k) => [k, MAP.dbh_inches.classes[usual[k]][0]])),
  unmapped: topOf(kept.filter((t) => t.sp.to === 'generic'), 10), all: summary(kept),
};

// ---------------------------------------------------------------- tiles

// 8 bytes a tree: x, y in decimetres from the tile centre (int16), species (uint16), DBH class (uint8), flags (uint8: 1 = DBH recorded, 2 = water level).
for (const f of readdirSync(TILES)) if (f.endsWith('.trees.bin')) rmSync(`${TILES}/${f}`);
const tiles = new Map(Object.entries(index0.tiles).map(([id, t]) => [id, { ...t, trees: 0, treeBytes: 0 }]));
const byTile = new Map(), cells = new Map(), CELL = 75;
for (const t of kept) {
  const id = `${Math.floor(t.x / SIZE)}_${Math.floor(t.y / SIZE)}`;
  (byTile.get(id) ?? byTile.set(id, []).get(id)).push(t);
  const c = `${Math.floor(t.x / CELL)},${Math.floor(t.y / CELL)}`, v = cells.get(c) ?? cells.set(c, [0, 0]).get(c);
  v[0]++; v[1] += leaf(t) === 'evergreen' ? 1 : 0;
}
for (const [id, list] of byTile) {
  const [cx, cy] = id.split('_').map((k) => (Number(k) + 0.5) * SIZE), bin = Buffer.alloc(list.length * 8);
  list.forEach((t, i) => {
    bin.writeInt16LE(Math.round((t.x - cx) * 10), i * 8);
    bin.writeInt16LE(Math.round((t.y - cy) * 10), i * 8 + 2);
    bin.writeUInt16LE(index.get(t.id), i * 8 + 4);
    bin.writeUInt8(t.dbh, i * 8 + 6);
    bin.writeUInt8((t.recorded ? 1 : 0) | (t.wet ? 2 : 0), i * 8 + 7);
  });
  writeFileSync(`${TILES}/${id}.trees.bin`, bin);
  tiles.set(id, { buildings: 0, lo: 0, full: 0, top: 0, ...tiles.get(id), trees: list.length, treeBytes: bin.length });
}
// Coarse canopy for the overview, 6 bytes a cell: column, row (int16), trees, evergreens (uint8).
const canopy = Buffer.alloc(cells.size * 6);
[...cells].forEach(([k, [n, e]], i) => {
  const [c, r] = k.split(',').map(Number);
  canopy.writeInt16LE(c, i * 6); canopy.writeInt16LE(r, i * 6 + 2); canopy.writeUInt8(Math.min(255, n), i * 6 + 4); canopy.writeUInt8(Math.min(255, e), i * 6 + 5);
});
writeFileSync(`${OUT}/canopy.bin`, canopy);
writeFileSync(`${OUT}/trees.json`, JSON.stringify({
  count: kept.length, fetched: man.fetched, dbh: MAP.dbh_inches.classes, cell: CELL, archetypes: keys.map((k) => ({ key: k, ...MAP.archetypes[k], count: stats.all.by_archetype[k] })),
  species: species.map(([, s]) => [s.common, s.botanical, keys.indexOf(s.to), s.h, s.w, s.n]),
}));

/** Signed area and centroid of a flat ring. */
const centroid = (r) => {
  let a = 0, x = 0, y = 0;
  for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) { const k = r[j] * r[i + 1] - r[i] * r[j + 1]; a += k; x += (r[j] + r[i]) * k; y += (r[j + 1] + r[i + 1]) * k; }
  return [x / (3 * a), y / (3 * a), Math.abs(a / 2)];
};
const areas = cityRings.map((r) => centroid(r)[2]);
const cityArea = cityRings.reduce((s, r, i) => s + (cityRings.some((q, j) => j !== i && inRing(r[0], r[1], q)) ? -1 : 1) * areas[i], 0);
const places = hoods.features.map((f) => {
  const rings = f.geometry.rings.map(local).sort((p, q) => centroid(q)[2] - centroid(p)[2]);
  const [x, y] = centroid(rings[0]), xs = rings[0].filter((_, i) => i % 2 === 0), ys = rings[0].filter((_, i) => i % 2);
  return [f.attributes.NAME, Math.round(x), Math.round(y), Math.round(Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) / 2)];
}).sort((a, b) => a[0].localeCompare(b[0]));
writeFileSync(`${OUT}/city.json`, JSON.stringify({ limits: cityRings.map((r) => r.map((v) => Math.round(v * 10))), neighborhoods: places }));

const list = [...tiles].sort((a, b) => a[0].localeCompare(b[0], 'en', { numeric: true })).map(([id, t]) => {
  const [x, y] = id.split('_').map((k) => Number(k) * SIZE);
  return { id, bounds: [x, y, x + SIZE, y + SIZE], buildings: t.buildings, trees: t.trees, top: t.top, bytes: { lo: t.lo, full: t.full, trees: t.treeBytes } };
});
writeFileSync(`${TILES}/manifest.json`, JSON.stringify({ size: SIZE, origin_utm: ORIGIN, tiles: list }));

const spread = (v) => { v.sort((a, b) => a - b); return { min: v[0], median: v[v.length >> 1], max: v.at(-1) }; };
const bytes = (f) => { const b = readFileSync(`${OUT}/${f}`); return { bytes: b.length, gzip: gzipSync(b).length }; };
const { trees: _t, tiles: _i, lod0: _l, payload: _p, ...rest } = built;
const out = { ...rest, trees: stats,
  city_limits: { layer: `${CITY}/City_Boundary/FeatureServer/0`, name: 'GIS.CITIES_SAC_COUNTY', where: "DISTRICT = 'CITY OF SACRAMENTO'", features: limits.features.length,
    fetched: limits.fetched, rings: cityRings.length, shape_area_sq_mi: Math.round((limits.features[0].attributes.Shape__Area / 27878400) * 100) / 100, utm_area_sq_mi: Math.round((cityArea / 2589988.11) * 100) / 100 },
  neighborhoods: { layer: `${CITY}/Neighborhoods/FeatureServer/0`, count: places.length, fetched: hoods.fetched },
  tiles: { size_m: SIZE, count: list.length, with_buildings: list.filter((t) => t.buildings).length, with_trees: list.filter((t) => t.trees).length,
    files: list.reduce((s, t) => s + Object.values(t.bytes).filter(Boolean).length, 0), bytes: spread(list.map((t) => t.bytes.lo + t.bytes.full + t.bytes.trees)),
    total_bytes: list.reduce((s, t) => s + t.bytes.lo + t.bytes.full + t.bytes.trees, 0) } };
const LOD0 = ['base.json', 'massing.bin', 'lights.bin', 'canopy.bin', 'city.json', 'trees.json', 'transit.json', 'transit.bin', 'tiles/manifest.json'];
out.lod0 = { files: Object.fromEntries(LOD0.map((f) => [f, bytes(f)])) };
out.lod0.bytes = LOD0.reduce((s, f) => s + out.lod0.files[f].bytes, 0);
out.lod0.gzip_bytes = LOD0.reduce((s, f) => s + out.lod0.files[f].gzip, 0);
out.payload = { total_bytes: out.lod0.bytes + out.tiles.total_bytes, note: 'overview files plus every tile, without stats.json' };
for (const t of list) for (const [k, n] of Object.entries(t.bytes)) if (n && statSync(`${TILES}/${t.id}.${k}.bin`).size !== n) die(`${t.id}.${k}.bin: size differs from the manifest`);
if (list.reduce((s, t) => s + t.trees, 0) !== kept.length || list.reduce((s, t) => s + t.buildings, 0) !== built.buildings.drawn) die('tile counts do not add up');
writeFileSync(`${OUT}/stats.json`, JSON.stringify(out, null, 2));

const N = (n) => n.toLocaleString('en-US').padStart(8);
console.log(`\nCity limits: ${out.city_limits.shape_area_sq_mi} sq mi, ${cityRings.length} rings. Neighborhoods: ${places.length}`);
console.log(`City trees (fetched ${man.fetched}, layer last edited ${man.layerEdited})`);
console.log(`  service count ${N(man.count)} | downloaded ${N(features.length)} | unique ASSET_ID ${N(assets.size)}`);
for (const [k, n] of Object.entries(excluded)) console.log(`  excluded, ${k.padEnd(20)}${N(n)}`);
console.log(`  drawn ${N(kept.length)}  (${N(kept.length)} + ${dropped} excluded = ${features.length}); at water level: ${stats.at_water_level}`);
{
  const s = stats.all;
  console.log(`  ${s.deciduous_pct}% deciduous, ${s.generic_pct}% generic fallback, ${s.dbh_default_pct}% default DBH (${s.dbh_default})`);
  for (const k of keys) console.log(`    ${k.padEnd(18)}${N(s.by_archetype[k])}  ${pct(s.by_archetype[k], s.trees).toFixed(2)}%`);
  s.top_species.forEach((t, i) => console.log(`    ${String(i + 1).padStart(2)}. ${t.name} (${t.common}) ${t.count}`));
}
console.log('  names:', stats.names, '\n  default DBH class:', stats.dbh_default_class);
console.log('  unmapped:', stats.unmapped.map((t) => `${t.name} ${t.count}`).join(', '));
const mb = (n) => `${(n / 1e6).toFixed(2)} MB`;
console.log(`Tiles: ${out.tiles.count} (${SIZE} m), min ${out.tiles.bytes.min} B, median ${out.tiles.bytes.median} B, max ${out.tiles.bytes.max} B, all ${mb(out.tiles.total_bytes)}`);
console.log(`Overview: ${mb(out.lod0.bytes)} (${mb(out.lod0.gzip_bytes)} gzipped). Everything: ${mb(out.payload.total_bytes)}`);
