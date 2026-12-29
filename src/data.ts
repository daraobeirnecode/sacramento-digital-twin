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
export interface Stats { landmarks: Landmark[]; transit: { service_date: string; weekday: string }; origin_utm: [number, number] }
export interface TileInfo { id: string; bounds: [w: number, s: number, e: number, n: number]; buildings: number; trees: number; top: number; bytes: { lo: number; full: number; trees: number } }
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

const get = async (name: string) => {
  const r = await fetch(`${import.meta.env.BASE_URL}data/${name}`);
  if (!r.ok) throw new Error(`${name}: ${r.status}. Run "npm run data" first.`);
  return r;
};
const json = async <T>(name: string): Promise<T> => (await get(name)).json() as Promise<T>;
const bin = async (name: string) => new DataView(await (await get(name)).arrayBuffer());
const undelta = (r: number[]) => { for (let i = 2; i < r.length; i++) r[i] += r[i - 2]; };

/** Everything the citywide overview needs. Street detail streams in later, see tiles.ts. */
export async function loadOverview() {
  const [base, stats, meta, track, treeMeta, manifest, city, massing, lights, canopy] = await Promise.all([
    json<Base>('base.json'), json<Stats>('stats.json'), json<TransitMeta>('transit.json'), get('transit.bin').then((r) => r.arrayBuffer()),
    json<TreeMeta>('trees.json'), json<Manifest>('tiles/manifest.json'), json<City>('city.json'), bin('massing.bin'), bin('lights.bin'), bin('canopy.bin'),
  ]);
  for (const list of [base.water, base.parks]) for (const rings of list) rings.forEach(undelta);
  for (const r of base.roads) undelta(r[2]);
  for (const r of base.rails) undelta(r[1]);
  return { base, stats, meta, track: new Int16Array(track), treeMeta, manifest, city, massing, lights, canopy };
}
export type Overview = Awaited<ReturnType<typeof loadOverview>>;
