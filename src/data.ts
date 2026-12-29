export type Rings = number[][];
export interface Base {
  water: Rings[];
  parks: Rings[];
  roads: [rank: number, width: number, points: number[]][];
  rails: [lightRail: number, points: number[]][];
  bridge: { deck: Rings[]; towers: { h: number; ring: number[] }[] };
}
export interface TransitMeta { start: number; step: number; samples: number; scale: number; rail: number[] }
export interface Landmark { name: string; x: number; y: number; top_m: number; lat: number; lon: number }
export interface Stats {
  landmarks: Landmark[]; origin_utm: [number, number];
  sources: { osm_timestamp: string[]; overture_release: string };
  buildings: { drawn: number; drawn_from_osm: number; drawn_from_overture_only: number };
  transit: { service_date: string; weekday: string; feed_version: string; trips_drawn: number; light_rail_trips_in_city: number; bus_trips_in_city: number };
  trees: { layer: string; layer_edited: string; drawn: number };
  streetlights: { layer: string; layer_edited: string; drawn: number };
  calls311: { layer: string; layer_edited: string; aggregated_count: number; hexes: number; hex_spacing_m: number; excluded: { no_geometry: number }; windows: Record<'30d' | '90d' | '12m', { from_day: string; aggregated: number }> };
}
export interface TileInfo { id: string; bounds: [w: number, s: number, e: number, n: number]; buildings: number; trees: number; lights: number; top: number; bytes: { lo: number; full: number; trees: number; lights: number } }
export interface Manifest { size: number; tiles: TileInfo[] }
/** limits: rings in decimetres. neighborhoods: name, x, y, radius in metres. */
export interface City { limits: Rings; neighborhoods: [name: string, x: number, y: number, radius: number][] }
export interface Archetype { key: string; label: string; leaf: 'deciduous' | 'evergreen' | 'unknown'; hMax: number; hRate: number; wMax: number; wRate: number; count: number }
export interface TreeMeta {
  count: number;
  fetched: string;
  cell: number;
  dbh: [label: string, inches: number][];
  archetypes: Archetype[];
  species: [common: string, botanical: string, archetype: number, height: number, width: number, count: number][];
}
/** Codes are the City's own text: only ever shown as plain text. */
export interface LightMeta {
  count: number;
  lamps: { code: string | null; label: string; group: 'hps' | 'led' | 'mv' | 'other'; count: number }[];
  poles: { code: string | null; label: string; shape: 'arm' | 'arm2' | 'post' | 'ornamental' | 'none'; height: number; count: number }[];
  owners: (string | null)[];
  fixtures: (string | null)[];
  sharedDays: [day: number, lights: number][];
  names: [asset: number, name: string][];
}
/** cells: x, y in metres, then one count per category for each window in turn. onePoint: cell index, calls on its busiest single point. */
export interface Calls {
  first: Record<'30d' | '90d' | '12m', string>; last: string; spacing: number; count: number; windows: ('30d' | '90d' | '12m')[];
  categories: { name: string; counts: number[] }[]; cells: number[][]; onePoint: [cell: number, calls: number][];
}

const get = async (name: string) => {
  const r = await fetch(`${import.meta.env.BASE_URL}data/${name}`);
  if (!r.ok) throw new Error(`${name}: ${r.status}. Run "npm run data" first.`);
  return r;
};
const json = async <T>(name: string): Promise<T> => (await get(name)).json() as Promise<T>;
const bin = async (name: string) => new DataView(await (await get(name)).arrayBuffer());
/** 311 counts load the first time that layer is needed. */
export const loadCalls = () => json<Calls>('calls311.json');
const undelta = (r: number[]) => { for (let i = 2; i < r.length; i++) r[i] += r[i - 2]; };

/** Everything the citywide overview needs. Street detail streams in later, see tiles.ts. */
export async function loadOverview() {
  const [base, stats, meta, track, treeMeta, manifest, city, massing, lights, canopy, lightMeta, streetlights] = await Promise.all([
    json<Base>('base.json'), json<Stats>('stats.json'), json<TransitMeta>('transit.json'), get('transit.bin').then((r) => r.arrayBuffer()),
    json<TreeMeta>('trees.json'), json<Manifest>('tiles/manifest.json'), json<City>('city.json'), bin('massing.bin'), bin('lights.bin'), bin('canopy.bin'),
    json<LightMeta>('streetlights.json'), bin('lights-overview.bin'),
  ]);
  for (const list of [base.water, base.parks]) for (const rings of list) rings.forEach(undelta);
  for (const r of base.roads) undelta(r[2]);
  for (const r of base.rails) undelta(r[1]);
  return { base, stats, meta, track: new Int16Array(track), treeMeta, manifest, city, massing, lights, canopy, lightMeta, streetlights };
}
export type Overview = Awaited<ReturnType<typeof loadOverview>>;
