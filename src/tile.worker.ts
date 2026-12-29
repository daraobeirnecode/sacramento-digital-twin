/** Fetches one tile file and turns it into ready-to-upload arrays, away from the page's own thread. */
import type { LightMeta, TreeMeta } from './data';
import { ARM, buildings, type MeshData, type P, random, Ribbons, type Solid } from './geometry';

export type Kind = 'lo' | 'full' | 'trees' | 'lights';
export interface Init { init: true; base: string; size: number; waterY: number; meta: Pick<TreeMeta, 'dbh' | 'archetypes' | 'species'>; lights: Pick<LightMeta, 'lamps' | 'poles'>;
  /** x, z and tint (1 warm, -1 white) of every street light in the city, so trees near a tile edge are lit too. */
  lamps: Float32Array }
export interface Ask { key: number; id: string; kind: Kind }
export interface LoData { boxes: Float32Array; boxCount: number; roads: MeshData }
export interface FullData { walls: MeshData; edges: MeshData }
/** place: x, ground y, z, height, crown width. light: lamp exposure, random. crown: two vec4 per tree for the cheap crowns. */
export interface TreeData { count: number; place: Float32Array; matrix: Float32Array; light: Float32Array; crown: Float32Array; kind: Uint8Array; species: Uint16Array; dbh: Uint8Array; flags: Uint8Array }
/** heads: x, y, z, lamp group, gain for each lamp (some poles carry two). pole: x, z, height, turn, then group, gain, shape, random. */
export interface LightData { count: number; heads: Float32Array; pole: Float32Array; asset: Uint32Array; day: Uint16Array; watt: Uint16Array; lamp: Uint8Array; type: Uint8Array; owner: Uint8Array; fixture: Uint8Array }
export type Reply = { key: number; bytes: number; data?: LoData | FullData | TreeData | LightData; error?: string };

let setup: Init;
const grid = new Map<number, number[]>();
const GRID = 40;
const cell = (x: number, z: number) => Math.floor(x / GRID) * 100003 + Math.floor(z / GRID);
const file = async (id: string, kind: Kind) => {
  const r = await fetch(`${setup.base}data/tiles/${id}.${kind}.bin`);
  if (!r.ok) throw new Error(`${id}.${kind}.bin: ${r.status}`);
  return r.arrayBuffer();
};
const centre = (id: string) => id.split('_').map((k) => (Number(k) + 0.5) * setup.size);

function reader(b: ArrayBuffer, cx: number, cy: number) {
  const v = new DataView(b);
  let o = 0;
  return {
    u8: () => v.getUint8(o++), u16: () => { o += 2; return v.getUint16(o - 2, true); }, i16: () => { o += 2; return v.getInt16(o - 2, true); }, u32: () => { o += 4; return v.getUint32(o - 4, true); },
    points(n: number): P[] { return Array.from({ length: n }, () => { const x = this.i16(), y = this.i16(); return { x: cx + x / 10, y: cy + y / 10 }; }); },
  };
}

async function lo(id: string) {
  const b = await file(id, 'lo'), [cx, cy] = centre(id), r = reader(b, cx, cy);
  const n = r.u32(), m = r.u32(), boxes = new Float32Array(n * 8);
  for (let i = 0; i < n; i++) {
    const x = cx + r.i16() / 10, y = cy + r.i16() / 10, w = r.u16() / 10, d = r.u16() / 10, a = (r.u16() / 65536) * Math.PI, h = r.u16(), seed = r.u16();
    boxes.set([x, -y, w, d, a, (h & 32767) / 10, seed, h >> 15], i * 8);
  }
  const ribbons = new Ribbons();
  for (let i = 0; i < m; i++) { const width = r.u16(); ribbons.add(r.points(r.u16()), width, 3, 0.2); }
  return { data: { boxes, boxCount: n, roads: ribbons.build() }, bytes: b.byteLength };
}

async function full(id: string) {
  const b = await file(id, 'full'), [cx, cy] = centre(id), r = reader(b, cx, cy);
  const solids: Solid[] = Array.from({ length: r.u32() }, () => {
    const low = r.u16() / 10, hi = r.u16() / 10, seed = r.u16(), bits = r.u8(), rings = r.u8();
    return { lo: low, hi, seed, dome: !!(bits & 1), flood: !!(bits & 2), rings: Array.from({ length: rings }, () => r.points(r.u16())) };
  });
  return { data: buildings(solids), bytes: b.byteLength };
}

async function trees(id: string) {
  const b = await file(id, 'trees');
  const { meta } = setup, [cx, cy] = centre(id), r = reader(b, cx, cy), n = b.byteLength / 8;
  const exposure = (x: number, z: number) => {
    let best = 1e9, tint = 1;
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      const c = grid.get(cell(x + i * GRID, z + j * GRID));
      if (c) for (let k = 0; k < c.length; k += 3) { const d = (c[k] - x) ** 2 + (c[k + 1] - z) ** 2; if (d < best) { best = d; tint = c[k + 2]; } }
    }
    return tint * Math.exp(-best / 260);
  };
  const out: TreeData = { count: n, place: new Float32Array(n * 5), matrix: new Float32Array(n * 16), light: new Float32Array(n * 2), crown: new Float32Array(n * 8), kind: new Uint8Array(n), species: new Uint16Array(n), dbh: new Uint8Array(n), flags: new Uint8Array(n) };
  for (let i = 0; i < n; i++) {
    const dx = r.i16(), dy = r.i16(), species = r.u16(), dbh = r.u8(), flags = r.u8();
    const x = cx + dx / 10, z = -(cy + dy / 10), y = flags & 2 ? setup.waterY : 0;
    const [, , a, hx, wx] = meta.species[species], info = meta.archetypes[a], cm = meta.dbh[dbh][1] * 2.54;
    const rnd = random(Math.round(x * 10) * 31 + Math.round(-z * 10));
    const h = Math.max(1.6, (1.4 + (info.hMax - 1.4) * (1 - Math.exp(-info.hRate * cm))) * hx) * (0.90 + 0.20 * rnd());
    const w = Math.max(0.9, info.wMax * (1 - Math.exp(-info.wRate * cm)) * wx) * (0.90 + 0.20 * rnd());
    const turn = rnd() * 2 * Math.PI, c = Math.cos(turn), s = Math.sin(turn), lamp = exposure(x, z), tone = rnd();
    out.place.set([x, y, z, h, w], i * 5);
    out.matrix.set([c * w, 0, -s * w, 0, 0, h, 0, 0, s * w, 0, c * w, 0, x, y, z, 1], i * 16);
    out.light.set([lamp, tone], i * 2);
    out.crown.set([x, y, z, h, w, a, lamp, tone], i * 8);
    out.kind[i] = a; out.species[i] = species; out.dbh[i] = dbh; out.flags[i] = flags;
  }
  return { data: out, bytes: b.byteLength };
}

async function lights(id: string) {
  const b = await file(id, 'lights'), { lamps, poles } = setup.lights, [cx, cy] = centre(id), r = reader(b, cx, cy), n = b.byteLength / 16;
  const groups = ['hps', 'led', 'mv', 'other'], shapes = ['arm', 'arm2', 'post', 'ornamental', 'none'], heads: number[] = [];
  const out = { count: n, pole: new Float32Array(n * 8), asset: new Uint32Array(n), day: new Uint16Array(n), watt: new Uint16Array(n), lamp: new Uint8Array(n), type: new Uint8Array(n), owner: new Uint8Array(n), fixture: new Uint8Array(n) };
  for (let i = 0; i < n; i++) {
    const [p] = r.points(1);
    out.asset[i] = r.u32(); out.day[i] = r.u16(); const watt = (out.watt[i] = r.u16()); out.lamp[i] = r.u8(); out.type[i] = r.u8(); const who = r.u8(), turn = r.u8();
    out.owner[i] = who >> 4; out.fixture[i] = who & 15;
    const rnd = random(out.asset[i]), pole = poles[out.type[i]], shape = shapes.indexOf(pole.shape), group = groups.indexOf(lamps[out.lamp[i]].group);
    // Gentle: 35 W gives 0.75 of a 100 W lamp, 400 W gives 1.4.
    const gain = Math.min(1.4, Math.max(0.65, ((watt || 100) / 100) ** 0.28)), a = turn === 255 ? rnd() * 2 * Math.PI : (turn / 255) * 2 * Math.PI, h = pole.height * (0.97 + 0.06 * rnd());
    out.pole.set([p.x, -p.y, h, a, group, gain, shape, rnd()], i * 8);
    for (const s of shape === 0 ? [1] : shape === 1 ? [1, -1] : [0]) heads.push(p.x + s * ARM * Math.cos(a), h + (shape < 2 ? 0.05 : shape < 4 ? 0.3 : 0), -(p.y + s * ARM * Math.sin(a)), group, gain);
  }
  return { data: { ...out, heads: new Float32Array(heads) }, bytes: b.byteLength };
}

const buffers = (v: unknown): ArrayBuffer[] => (ArrayBuffer.isView(v) ? [v.buffer as ArrayBuffer] : v && typeof v === 'object' ? Object.values(v).flatMap(buffers) : []);
const post = (r: Reply) => (self as unknown as Worker).postMessage(r, buffers(r.data));

self.onmessage = async ({ data }: MessageEvent<Init | Ask>) => {
  if ('init' in data) {
    setup = data;
    for (let i = 0; i < data.lamps.length; i += 3) { const k = cell(data.lamps[i], data.lamps[i + 1]); (grid.get(k) ?? grid.set(k, []).get(k)!).push(data.lamps[i], data.lamps[i + 1], data.lamps[i + 2]); }
    return;
  }
  const { key, id, kind } = data;
  try {
    post({ key, ...(await { lo, full, trees, lights }[kind](id)) });
  } catch (e) { post({ key, bytes: 0, error: String(e) }); }
};
