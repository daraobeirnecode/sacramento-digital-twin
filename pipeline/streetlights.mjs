// City of Sacramento Street_Lights -> public/data: a light file per tile, a citywide overview of every light, and the code tables.
// Runs after trees.mjs, which makes the tile manifest. Node only; --if-missing as in trees.mjs.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { call, CITY, cityLimits, die, mb, N, needFields, OUT, pct, pool, read, sum, TILES, totals } from './city.mjs';

const LAYER = `${CITY}/Street_Lights/FeatureServer/0`;
const RAW = 'data/raw/streetlights', PAGE = 2000;
const FIELDS = ['GISOBJID', 'OBJ_CODE', 'ASSET_ID', 'OWNER', 'POLE_TYPE', 'COLOR', 'LAMP_TYPE', 'WATTAGE', 'FIXTURE', 'COMMISSION_DATE'];
/** What the codes mean, where that is plain. The service has no code list, so anything unclear is shown as the bare code. */
const LAMPS = { HPS: ['High-pressure sodium', 'hps'], HPSC: ['HPSC (code not explained by the City)', 'hps'], LED: ['LED', 'led'], MV: ['Mercury vapor', 'mv'], CFL: ['Compact fluorescent', 'other'],
  IND: ['Induction', 'other'], FLTU: ['Fluorescent tube', 'other'], MH: ['Metal halide', 'other'], MHM: ['MHM (code not explained by the City)', 'other'], GL: ['GL (code not explained by the City)', 'other'] };
/** Label, drawn shape, drawn height in metres. Heights and shapes are illustrative: the layer has neither. */
const POLES = { MA: ['Mast arm', 'arm', 9.5], MA2: ['Double mast arm', 'arm2', 9.5], PT: ['Post top', 'post', 5.5], ORN: ['Ornamental', 'ornamental', 4.8], ORN2: ['Ornamental, double', 'ornamental', 4.8],
  SM: ['SM', 'arm', 8], 'F48T12': ['F48T12', 'none', 4.5], CAP: ['CAP', 'none', 4.5], CAP2: ['CAP2', 'none', 4.5], WP: ['WP', 'none', 4.5], SOFFIT: ['Soffit', 'none', 4.5] };

const built = read(`${OUT}/stats.json`), ORIGIN = built.origin_utm, manifest = read(`${TILES}/manifest.json`), SIZE = manifest.size;
if (process.argv.includes('--if-missing') && built.streetlights && ['lights-overview.bin', 'streetlights.json'].every((f) => existsSync(`${OUT}/${f}`)) && manifest.tiles.every((t) => t.bytes.lights !== undefined)) process.exit(0);

async function download() {
  const layer = await call(LAYER, {});
  needFields(layer, FIELDS);
  const { count } = await call(`${LAYER}/query`, { where: '1=1', returnCountOnly: 'true' });
  const tmp = `${RAW}.part`;
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  const offsets = Array.from({ length: Math.ceil(count / PAGE) }, (_, i) => i * PAGE), files = offsets.map((o) => `page-${String(o).padStart(6, '0')}.json`);
  await pool(offsets, 6, async (o, i) => {
    const d = await call(`${LAYER}/query`, { where: '1=1', outFields: FIELDS.join(','), outSR: '32610', orderByFields: 'GISOBJID', resultOffset: String(o), resultRecordCount: String(PAGE), returnGeometry: 'true' });
    writeFileSync(`${tmp}/${files[i]}`, JSON.stringify(d));
  });
  // Written last, so an interrupted download is never mistaken for a full one.
  writeFileSync(`${tmp}/manifest.json`, JSON.stringify({ fetched: new Date().toISOString(), layerEdited: new Date(layer.editingInfo.dataLastEditDate).toISOString(), count, files }));
  rmSync(RAW, { recursive: true, force: true });
  renameSync(tmp, RAW);
}
if (process.argv.includes('--refresh') || !existsSync(`${RAW}/manifest.json`)) {
  console.log('Downloading Street Lights');
  await download().catch((e) => die(`Street light download failed: ${e.message}`));
} else console.log('Street Lights: cached');

const man = read(`${RAW}/manifest.json`), features = man.files.flatMap((f) => read(`${RAW}/${f}`).features);
if (features.length !== man.count) die(`Street lights: downloaded ${features.length}, service counted ${man.count}`);
const { inCity } = await cityLimits(ORIGIN);

const code = (s) => (s ?? '').trim() || null;
const excluded = { 'no geometry': 0, 'repeated GISOBJID': 0, 'repeated ASSET_ID': 0, 'outside city limits': 0 };
const seenGis = new Set(), seenAsset = new Set(), kept = [];
for (const { attributes: a, geometry: g } of features) {
  const x = g ? g.x - ORIGIN[0] : NaN, y = g ? g.y - ORIGIN[1] : NaN;
  const why = !Number.isFinite(x) || !Number.isFinite(y) ? 'no geometry' : seenGis.has(a.GISOBJID) ? 'repeated GISOBJID'
    : a.ASSET_ID != null && seenAsset.has(a.ASSET_ID) ? 'repeated ASSET_ID' : !inCity(x, y) ? 'outside city limits' : null;
  if (why) { excluded[why]++; continue; }
  seenGis.add(a.GISOBJID);
  seenAsset.add(a.ASSET_ID);
  const watt = /^\d+$/.test(code(a.WATTAGE) ?? '') ? Number(a.WATTAGE) : 0;
  kept.push({ x, y, lamp: code(a.LAMP_TYPE), pole: code(a.POLE_TYPE), owner: code(a.OWNER), fixture: code(a.FIXTURE), watt, asset: a.ASSET_ID ?? 0, name: code(a.OBJ_CODE),
    day: a.COMMISSION_DATE == null ? 0 : Math.floor(a.COMMISSION_DATE / 864e5) });
}
const dropped = sum(excluded);
if (kept.length + dropped !== features.length) die('Street lights: drawn and excluded do not add up');

// ---------------------------------------------------------------- which way a mast arm points: to the nearest street centre line

const CELL = 60, grid = new Map();
const street = (p) => {
  for (let i = 2; i < p.length; i += 2) {
    const s = [p[i - 2], p[i - 1], p[i], p[i + 1]], n = Math.max(1, Math.ceil(Math.hypot(s[2] - s[0], s[3] - s[1]) / CELL)), done = new Set();
    for (let k = 0; k <= n; k++) {
      const c = `${Math.floor((s[0] + ((s[2] - s[0]) * k) / n) / CELL)},${Math.floor((s[1] + ((s[3] - s[1]) * k) / n) / CELL)}`;
      if (!done.has(c)) { done.add(c); (grid.get(c) ?? grid.set(c, []).get(c)).push(s); }
    }
  }
};
for (const [, , flat] of read(`${OUT}/base.json`).roads) { const p = flat.slice(); for (let i = 2; i < p.length; i++) p[i] += p[i - 2]; street(p.map((v) => v / 10)); }
for (const t of manifest.tiles) {
  if (!t.bytes.lo) continue;
  const b = readFileSync(`${TILES}/${t.id}.lo.bin`), cx = t.bounds[0] + SIZE / 2, cy = t.bounds[1] + SIZE / 2;
  let o = 8 + b.readUInt32LE(0) * 14;
  for (let k = b.readUInt32LE(4); k > 0; k--) {
    const n = b.readUInt16LE(o + 2); o += 4;
    street(Array.from({ length: n * 2 }, (_, i) => (i % 2 ? cy : cx) + b.readInt16LE(o + i * 2) / 10)); o += n * 4;
  }
}
/** 0 to 254 for a full turn counter-clockwise from east, 255 when no street is within 40 m. */
function toStreet(x, y) {
  let best = 1600, turn = 255;
  for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const [ax, ay, bx, by] of grid.get(`${Math.floor(x / CELL) + i},${Math.floor(y / CELL) + j}`) ?? []) {
    const dx = bx - ax, dy = by - ay, u = Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1))), ex = ax + u * dx - x, ey = ay + u * dy - y, d = ex * ex + ey * ey;
    if (d < best && d > 0.01) { best = d; turn = Math.round(((Math.atan2(ey, ex) / (2 * Math.PI) + 1) % 1) * 255) % 255; }
  }
  return turn;
}
for (const l of kept) l.turn = toStreet(l.x, l.y);

// ---------------------------------------------------------------- files

const count = (f) => { const m = new Map(); for (const l of kept) m.set(f(l), (m.get(f(l)) ?? 0) + 1); return [...m].sort((a, b) => b[1] - a[1]); };
const lamps = count((l) => l.lamp), poles = count((l) => l.pole), owners = count((l) => l.owner), fixtures = count((l) => l.fixture), days = count((l) => l.day);
if (owners.length > 15 || fixtures.length > 15) die('Street lights: more than 15 owners or fixtures, the tile format needs changing');
const place = (list) => new Map(list.map(([c], i) => [c, i]));
const at = { lamp: place(lamps), pole: place(poles), owner: place(owners), fixture: place(fixtures) };

// 16 bytes a light: x, y in decimetres from the tile centre (int16), asset number (uint32), commission day since 1970 (uint16), watts (uint16, 0 = not recorded),
// lamp, pole (uint8), owner and fixture (4 bits each), direction to the street (uint8).
const byTile = new Map();
for (const l of kept) { const id = `${Math.floor(l.x / SIZE)}_${Math.floor(l.y / SIZE)}`; (byTile.get(id) ?? byTile.set(id, []).get(id)).push(l); }
for (const f of readdirSync(TILES)) if (f.endsWith('.lights.bin')) rmSync(`${TILES}/${f}`);
const tiles = new Map(manifest.tiles.map((t) => [t.id, { ...t, lights: 0, bytes: { ...t.bytes, lights: 0 } }]));
for (const [id, list] of byTile) {
  const [w, s] = id.split('_').map((k) => Number(k) * SIZE), bin = Buffer.alloc(list.length * 16);
  list.forEach((l, i) => {
    const o = i * 16;
    bin.writeInt16LE(Math.round((l.x - w - SIZE / 2) * 10), o); bin.writeInt16LE(Math.round((l.y - s - SIZE / 2) * 10), o + 2);
    bin.writeUInt32LE(l.asset, o + 4); bin.writeUInt16LE(l.day, o + 8); bin.writeUInt16LE(l.watt, o + 10);
    bin.writeUInt8(at.lamp.get(l.lamp), o + 12); bin.writeUInt8(at.pole.get(l.pole), o + 13); bin.writeUInt8(at.owner.get(l.owner) * 16 + at.fixture.get(l.fixture), o + 14); bin.writeUInt8(l.turn, o + 15);
  });
  writeFileSync(`${TILES}/${id}.lights.bin`, bin);
  const t = tiles.get(id) ?? { id, bounds: [w, s, w + SIZE, s + SIZE], buildings: 0, trees: 0, top: 0, bytes: { lo: 0, full: 0, trees: 0, lights: 0 } };
  tiles.set(id, { ...t, lights: list.length, bytes: { ...t.bytes, lights: bin.length } });
}
// Every light for the overview, 6 bytes: x, y in half metres (int16), lamp and pole (uint8). Lights stand about 40 m apart, so merging them would save little and blur the streets.
const overview = Buffer.alloc(kept.length * 6);
kept.forEach((l, i) => { overview.writeInt16LE(Math.round(l.x * 2), i * 6); overview.writeInt16LE(Math.round(l.y * 2), i * 6 + 2); overview.writeUInt8(at.lamp.get(l.lamp), i * 6 + 4); overview.writeUInt8(at.pole.get(l.pole), i * 6 + 5); });
writeFileSync(`${OUT}/lights-overview.bin`, overview);
const text = (c) => c ?? 'Not recorded';
writeFileSync(`${OUT}/streetlights.json`, JSON.stringify({
  count: kept.length,
  lamps: lamps.map(([c, n]) => ({ code: c, label: c ? LAMPS[c]?.[0] ?? c : text(c), group: LAMPS[c]?.[1] ?? 'other', count: n })),
  poles: poles.map(([c, n]) => ({ code: c, label: c ? POLES[c]?.[0] ?? c : text(c), shape: POLES[c]?.[1] ?? 'post', height: POLES[c]?.[2] ?? 6, count: n })),
  owners: owners.map(([c]) => c), fixtures: fixtures.map(([c]) => c),
  // Dates that more than one light in fifty shares look like bulk data entry, so the card says how many share them.
  sharedDays: days.filter(([d, n]) => d && n > kept.length / 50),
  names: kept.filter((l) => l.name !== `SLT-${l.asset}`).map((l) => [l.asset, l.name]),
}));
const list = [...tiles.values()].sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));
writeFileSync(`${TILES}/manifest.json`, JSON.stringify({ ...manifest, tiles: list }));
if (list.reduce((s, t) => s + t.lights, 0) !== kept.length) die('Street lights: tile counts do not add up');

const table = (l) => Object.fromEntries(l.map(([c, n]) => [text(c), n]));
const stats = {
  source: 'City of Sacramento, Street Lights', layer: LAYER, fetched: man.fetched, layer_edited: man.layerEdited,
  service_count: man.count, downloaded: features.length, unique_gisobjid: new Set(features.map((f) => f.attributes.GISOBJID)).size, unique_asset_id: new Set(features.map((f) => f.attributes.ASSET_ID)).size,
  drawn: kept.length, excluded, excluded_total: dropped,
  by_lamp_type: table(lamps), by_pole_type: table(poles), by_owner: table(owners), by_fixture: table(fixtures),
  wattage_not_recorded: kept.filter((l) => !l.watt).length, no_street_within_40_m: kept.filter((l) => l.turn === 255).length,
  most_common_commission_date: { date: new Date(days[0][0] * 864e5).toISOString().slice(0, 10), lights: days[0][1], pct: pct(days[0][1], kept.length) },
};
writeFileSync(`${OUT}/stats.json`, JSON.stringify({ ...read(`${OUT}/stats.json`), streetlights: stats, ...totals() }, null, 2));

console.log(`\nStreet lights (fetched ${man.fetched}, layer last edited ${man.layerEdited})`);
console.log(`  service count ${N(man.count)} | downloaded ${N(features.length)}`);
for (const [k, n] of Object.entries(excluded)) console.log(`  excluded, ${k.padEnd(20)}${N(n)}`);
console.log(`  drawn ${N(kept.length)}  (${N(kept.length)} + ${dropped} excluded = ${features.length})`);
for (const [what, l] of [['lamp type', lamps], ['pole type', poles], ['owner', owners]]) console.log(`  ${what}: ${l.map(([c, n]) => `${text(c)} ${n}`).join(', ')}`);
console.log(`  ${byTile.size} tiles, ${mb(kept.length * 16)}; overview ${mb(overview.length)}; commissioned ${stats.most_common_commission_date.date}: ${stats.most_common_commission_date.pct}%`);
