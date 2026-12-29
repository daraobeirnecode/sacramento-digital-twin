// City of Sacramento 311 requests -> public/data/calls311.json: counts per ~250 m hexagon, category and time window. No request, address or number leaves this script.
// Only OBJECTID, ReferenceNumber, CategoryLevel1, DateCreated and the point are asked for. Node only; --if-missing as in trees.mjs; --as-of=YYYY-MM-DD moves the window.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { call, CITY, cityLimits, die, mb, mercatorToUtm, N, needFields, OUT, pct, pool, read, sum, totals } from './city.mjs';

const LAYER = `${CITY}/SalesForce311_View/FeatureServer/0`, RAW = 'data/raw/calls311.json', FILE = `${OUT}/calls311.json`;
const FIELDS = ['OBJECTID', 'ReferenceNumber', 'CategoryLevel1', 'DateCreated'], CHUNK = 10000, SPACING = 250, TOP = 10;
const AS_OF = process.argv.find((a) => a.startsWith('--as-of='))?.slice(8) ?? '2026-12-29';
if (!/^\d{4}-\d\d-\d\d$/.test(AS_OF)) die('--as-of needs a date such as 2026-12-29');
if (process.argv.includes('--if-missing') && existsSync(FILE) && read(`${OUT}/stats.json`).calls311) process.exit(0);

// ---------------------------------------------------------------- windows: whole days in Sacramento

const day = (iso, plus) => new Date(Date.parse(`${iso}T00:00:00Z`) + plus * 864e5).toISOString().slice(0, 10);
/** The moment a day starts in Los Angeles time, daylight saving included. */
function midnight(iso) {
  for (const h of [7, 8]) {
    const t = Date.parse(`${iso}T0${h}:00:00Z`);
    if (new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', hourCycle: 'h23' }).format(t) === '00') return t;
  }
  throw new Error(`no midnight for ${iso}`);
}
const first = { '30d': day(AS_OF, -29), '90d': day(AS_OF, -89), '12m': `${Number(AS_OF.slice(0, 4)) - 1}${AS_OF.slice(4)}` };
if (AS_OF.endsWith('02-29')) first['12m'] = `${Number(AS_OF.slice(0, 4)) - 1}-02-28`;
const KEYS = Object.keys(first), from = KEYS.map((k) => midnight(first[k])), until = midnight(day(AS_OF, 1));
const sql = (t) => `TIMESTAMP '${new Date(t).toISOString().slice(0, 19).replace('T', ' ')}'`;
const WHERE = `DateCreated >= ${sql(from[2])} AND DateCreated < ${sql(until)}`;

// ---------------------------------------------------------------- download

async function download() {
  const layer = await call(LAYER, {});
  needFields(layer, FIELDS);
  const count = async () => (await call(`${LAYER}/query`, { where: WHERE, returnCountOnly: 'true' })).count;
  for (let round = 1; round <= 3; round++) {
    const before = await count();
    const ends = await call(`${LAYER}/query`, { where: WHERE, outStatistics: JSON.stringify([['min', 'a'], ['max', 'b']].map(([statisticType, outStatisticFieldName]) => ({ statisticType, onStatisticField: 'OBJECTID', outStatisticFieldName }))) });
    const { a, b } = ends.features[0].attributes, starts = [];
    for (let o = a; o <= b; o += CHUNK) starts.push(o);
    const rows = [];
    // Ranges of OBJECTID, never longer than one response may be, so nothing can be skipped or cut off.
    await pool(starts, 6, async (o) => {
      const d = await call(`${LAYER}/query`, { where: `${WHERE} AND OBJECTID >= ${o} AND OBJECTID < ${o + CHUNK}`, outFields: FIELDS.join(','), outSR: '3857', orderByFields: 'OBJECTID ASC',
        resultRecordCount: String(CHUNK), maxRecordCountFactor: '5', returnGeometry: 'true' });
      if (d.exceededTransferLimit) throw new Error(`OBJECTID ${o}: response was cut off`);
      for (const { attributes: r, geometry: g } of d.features) rows.push([r.OBJECTID, r.ReferenceNumber, r.CategoryLevel1, r.DateCreated, g?.x ?? null, g?.y ?? null]);
    });
    const after = await count();
    console.log(`  round ${round}: service counted ${before} before and ${after} after, downloaded ${rows.length}`);
    if (rows.length === before && before === after) {
      rows.sort((p, q) => p[0] - q[0]);
      mkdirSync('data/raw', { recursive: true });
      rmSync(RAW, { force: true });
      writeFileSync(RAW, JSON.stringify({ where: WHERE, fetched: new Date().toISOString(), layerEdited: new Date(layer.editingInfo.dataLastEditDate).toISOString(), count: before, rows }));
      return;
    }
  }
  throw new Error('the service kept changing during the download');
}
if (process.argv.includes('--refresh') || !existsSync(RAW) || read(RAW).where !== WHERE) {
  console.log('Downloading 311 requests');
  await download().catch((e) => die(`311 download failed: ${e.message}`));
} else console.log('311 requests: cached');

// ---------------------------------------------------------------- count

const raw = read(RAW), built = read(`${OUT}/stats.json`), ORIGIN = built.origin_utm, { inCity } = await cityLimits(ORIGIN);
if (raw.rows.length !== raw.count) die(`311: downloaded ${raw.rows.length}, service counted ${raw.count}`);
const excluded = { no_geometry: 0, duplicate_reference_number: 0, outside_city_limits: 0 }, seen = new Set(), kept = [];
const downloadedIn = [0, 0, 0], missing = {};
for (const [, ref, name, t, mx, my] of raw.rows) {
  const in_ = from.map((f) => t >= f), cat = (name ?? '').trim() || '(blank)';
  in_.forEach((v, i) => { downloadedIn[i] += v; });
  if (seen.has(ref)) { excluded.duplicate_reference_number++; continue; }
  if (ref) seen.add(ref);
  if (!Number.isFinite(mx) || !Number.isFinite(my) || (Math.abs(mx) < 1 && Math.abs(my) < 1)) { excluded.no_geometry++; missing[cat] = (missing[cat] ?? 0) + 1; continue; }
  const [E, n] = mercatorToUtm(mx, my), x = E - ORIGIN[0], y = n - ORIGIN[1];
  if (!inCity(x, y)) { excluded.outside_city_limits++; continue; }
  kept.push({ x, y, cat, in: in_, spot: `${mx.toFixed(1)},${my.toFixed(1)}` });
}
if (kept.length + sum(excluded) !== raw.rows.length) die('311: counted and excluded do not add up');

const tally = new Map();
for (const c of kept) { const v = tally.get(c.cat) ?? tally.set(c.cat, [0, 0, 0]).get(c.cat); c.in.forEach((on, i) => { v[i] += on; }); }
const ranked = [...tally].sort((a, b) => b[1][2] - a[1][2]), top = ranked.slice(0, TOP), rest = ranked.slice(TOP);
const slot = new Map(top.map(([c], i) => [c, i])), SLOTS = top.length + 1;
// The City itself has a category called "Other", so the remainder needs a different name.
const label = (c) => (c === 'Other' ? 'Other (City category)' : c);
const categories = [...top.map(([c, n]) => ({ name: label(c), counts: n })), { name: 'All remaining categories', counts: [0, 1, 2].map((i) => rest.reduce((s, [, n]) => s + n[i], 0)) }];

// Hexagons with a point at the top, centres 250 m apart in UTM metres.
const RISE = (SPACING * Math.sqrt(3)) / 2, cells = new Map();
for (const c of kept) {
  const r = c.y / RISE, q = c.x / SPACING - r / 2, s = -q - r;
  let [a, b, d] = [Math.round(q), Math.round(r), Math.round(s)];
  const [da, db, dd] = [Math.abs(a - q), Math.abs(b - r), Math.abs(d - s)];
  if (da > db && da > dd) a = -b - d; else if (db > dd) b = -a - d;
  const k = `${a},${b}`, cell = cells.get(k) ?? cells.set(k, { x: SPACING * (a + b / 2), y: RISE * b, n: new Array(SLOTS * 3).fill(0), spots: new Map() }).get(k);
  const i = slot.get(c.cat) ?? SLOTS - 1;
  c.in.forEach((on, w) => { cell.n[w * SLOTS + i] += on; });
  cell.spots.set(c.spot, (cell.spots.get(c.spot) ?? 0) + 1);
}
const list = [...cells.values()].sort((a, b) => a.y - b.y || a.x - b.x);
const of = (cell, w) => cell.n.slice(w * SLOTS, (w + 1) * SLOTS).reduce((s, n) => s + n, 0);
// Hexagons where most calls of the year sit on one identical point: a shelter, or a default location. The card says so.
const onePoint = list.flatMap((c, i) => { const m = Math.max(...c.spots.values()); return m >= 200 && m > of(c, 2) / 2 ? [[i, m]] : []; });
writeFileSync(FILE, JSON.stringify({
  dateField: 'DateCreated', timeZone: 'America/Los_Angeles', first, last: AS_OF, layerEdited: raw.layerEdited, spacing: SPACING, count: kept.length, windows: KEYS, categories,
  cells: list.map((c) => [Math.round(c.x), Math.round(c.y), ...c.n]), onePoint,
}));

const totalsIn = KEYS.map((_, w) => list.reduce((s, c) => s + of(c, w), 0));
if (totalsIn[2] !== kept.length) die('311: hexagon counts do not add up');
const size = readFileSync(FILE), peak = KEYS.map((_, w) => Math.max(...list.map((c) => of(c, w))));
const byCategory = (w) => Object.fromEntries(ranked.map(([c, n]) => [c, n[w]]).sort((a, b) => b[1] - a[1]));
const stats = {
  source: 'City of Sacramento, 311 requests (SalesForce311_View)', layer: LAYER, fetched: raw.fetched, layer_edited: raw.layerEdited,
  date_field: 'DateCreated (not DateClosed)', where: WHERE, time_zone: 'America/Los_Angeles', first_day: first, last_day: AS_OF, newest_record: new Date(raw.rows.reduce((m, r) => Math.max(m, r[3]), 0)).toISOString(),
  service_window_count: raw.count, downloaded: raw.rows.length, unique_key: 'ReferenceNumber', excluded, excluded_total: sum(excluded), aggregated_count: kept.length,
  windows: Object.fromEntries(KEYS.map((k, i) => [k, { from_day: first[k], downloaded: downloadedIn[i], aggregated: totalsIn[i], hexes: list.filter((c) => of(c, i)).length, largest_hex: peak[i] }])),
  top_categories: top.map(([c]) => c), by_category: Object.fromEntries(KEYS.map((k, i) => [k, byCategory(i)])), no_geometry_by_category: Object.fromEntries(Object.entries(missing).sort((a, b) => b[1] - a[1])),
  hexes: list.length, hex_spacing_m: SPACING, hexes_mostly_one_point: onePoint.length, largest_single_point: Math.max(...list.flatMap((c) => [...c.spots.values()])), file_bytes: size.length, file_gzip_bytes: gzipSync(size).length,
};
writeFileSync(`${OUT}/stats.json`, JSON.stringify({ ...read(`${OUT}/stats.json`), calls311: stats, ...totals() }, null, 2));

console.log(`\n311 requests by DateCreated, ${first['12m']} to ${AS_OF} Pacific time (fetched ${raw.fetched}, layer last edited ${raw.layerEdited})`);
console.log(`  service count ${N(raw.count)} | downloaded ${N(raw.rows.length)}`);
for (const [k, n] of Object.entries(excluded)) console.log(`  excluded, ${k.padEnd(28)}${N(n)}`);
console.log(`  counted ${N(kept.length)}  (+ ${sum(excluded)} excluded = ${raw.rows.length}), ${pct(kept.length, raw.rows.length)}%`);
KEYS.forEach((k, i) => console.log(`  ${k} from ${first[k]}: ${N(totalsIn[i])} counted of ${N(downloadedIn[i])}, largest hexagon ${peak[i]}`));
categories.forEach((c, i) => console.log(`    ${String(i + 1).padStart(2)}. ${c.name.padEnd(28)}${c.counts.map(N).join('')}`));
console.log(`  ${list.length} hexagons, ${onePoint.length} mostly one point; ${mb(size.length)}, ${mb(stats.file_gzip_bytes)} gzipped`);
