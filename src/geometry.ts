/** Mesh building used by both the page and the tile worker. Plain typed arrays only, so results can be transferred. */
import { Earcut } from 'three/src/extras/Earcut.js';

export type P = { x: number; y: number };
export type Arrays = Record<string, { array: Float32Array | Uint16Array | Int8Array; size: number; normalized?: boolean }>;
export interface MeshData { attributes: Arrays; index: Uint32Array | null }

class Buf<T extends Float32Array | Uint16Array | Int8Array | Uint32Array> {
  length = 0;
  constructor(private make: (n: number) => T, private data: T = make(4096)) {}
  push(...v: number[]) {
    if (this.length + v.length > this.data.length) {
      const next = this.make(this.data.length * 2);
      next.set(this.data as never);
      this.data = next;
    }
    for (let i = 0; i < v.length; i++) this.data[this.length++] = v[i];
  }
  done(): T { return this.data.slice(0, this.length) as T; }
}
const f32 = () => new Buf((n) => new Float32Array(n));
const u16 = () => new Buf((n) => new Uint16Array(n));

const isClockwise = (p: P[]) => p.reduce((s, a, i) => { const b = p[(i + 1) % p.length]; return s + a.x * b.y - b.x * a.y; }, 0) < 0;
/** Outer ring counter-clockwise, holes clockwise, so outward normals follow from edge direction. */
export const orient = (rings: P[][]): P[][] => rings.map((r, i) => (isClockwise(r) === (i === 0) ? r.slice().reverse() : r));
/** Triangles as a flat list of indices into the points of all rings in order. */
export function triangulate(rings: P[][]): number[] {
  const flat: number[] = [], holes: number[] = [];
  for (const r of rings) {
    if (flat.length) holes.push(flat.length / 2);
    for (const p of r) flat.push(p.x, p.y);
  }
  return Earcut.triangulate(flat, holes, 2);
}

/** Road ribbons. The centre line and the sideways offset are kept apart, so the shader can hold a minimum width in pixels. */
export class Ribbons {
  private position = f32();
  private offset = f32();
  private road = f32();
  private index = new Buf((n) => new Uint32Array(n));
  readonly lamps = f32();
  private count = 0;
  add(pts: P[], width: number, rank: number, up: number, lit = true) {
    let along = 0;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i], a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
      const l0 = Math.hypot(p.x - a.x, p.y - a.y) || 1, l1 = Math.hypot(b.x - p.x, b.y - p.y) || 1;
      const d0 = { x: (p.x - a.x) / l0, y: (p.y - a.y) / l0 }, d1 = { x: (b.x - p.x) / l1, y: (b.y - p.y) / l1 };
      let dx = d0.x + d1.x, dy = d0.y + d1.y;
      if (dx * dx + dy * dy < 1e-6) { dx = d1.x; dy = d1.y; }
      const l = Math.hypot(dx, dy) || 1;
      dx /= l; dy /= l;
      const k = (width / 2) / Math.max(0.5, i === 0 || i === pts.length - 1 ? 1 : Math.abs(dx * d1.x + dy * d1.y));
      if (i) along += l0;
      this.position.push(p.x, up, -p.y, p.x, up, -p.y);
      this.offset.push(-dy * k, -dx * k, dy * k, dx * k);
      this.road.push(-1, along, rank, 1, along, rank);
      if (i) { const s = this.count - 2; this.index.push(s, s + 1, s + 3, s, s + 3, s + 2); }
      this.count += 2;
    }
    if (!lit) return;
    let carry = 21;
    for (let i = 1; i < pts.length; i++) {
      const dx = pts[i].x - pts[i - 1].x, dy = pts[i].y - pts[i - 1].y, len = Math.hypot(dx, dy);
      for (; carry < len; carry += 42) {
        const side = (Math.round(carry) % 2 ? 1 : -1) * (width / 2 + 0.5);
        this.lamps.push(pts[i - 1].x + (dx * carry - dy * side) / len, 8, -(pts[i - 1].y + (dy * carry + dx * side) / len));
      }
      carry -= len;
    }
  }
  build(): MeshData {
    return { attributes: { position: { array: this.position.done(), size: 3 }, aOffset: { array: this.offset.done(), size: 2 }, aRoad: { array: this.road.done(), size: 3 } }, index: this.index.done() };
  }
}

export interface Solid { lo: number; hi: number; seed: number; dome: boolean; flood: boolean; rings: P[][] }

/** Detailed buildings: walls with a window grid, roofs, domes, plus roof outlines. */
export function buildings(solids: Solid[]): { walls: MeshData; edges: MeshData } {
  const position = f32(), normal = new Buf((n) => new Int8Array(n)), cells = u16(), info = u16();
  const index = new Buf((n) => new Uint32Array(n));
  const line = f32(), lineTall = f32();
  let count = 0;
  const vertex = (x: number, up: number, y: number, n: number[], cx: number, cy: number, i: number[]) => {
    position.push(x, up, -y);
    normal.push(Math.round(n[0] * 127), Math.round(n[1] * 127), Math.round(n[2] * 127), 0);
    cells.push(cx, cy);
    info.push(i[0], i[1], i[2], i[3]);
    return count++;
  };
  const wall = (a: P, b: P, lo: number, hi: number, i: number[], windows = true) => {
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len < 0.05) return;
    const n = [(b.y - a.y) / len, 0, (b.x - a.x) / len];
    const nu = windows ? Math.floor(len / (i[1] > 200 ? 3.4 : 4.2)) : 0;
    const nv = nu ? Math.max(1, Math.round((hi - lo) / 3.4)) : 0;
    const z = nu ? 1 : 0; // cells start at 1 so that (0, 0) can mean "no windows"
    const s = vertex(a.x, lo, a.y, n, z, z, i);
    vertex(b.x, lo, b.y, n, z + nu, z, i); vertex(b.x, hi, b.y, n, z + nu, z + nv, i); vertex(a.x, hi, a.y, n, z, z + nv, i);
    index.push(s, s + 1, s + 2, s, s + 2, s + 3);
  };
  for (const { lo, hi, seed, dome, flood, rings: raw } of solids) {
    const rings = orient(raw), f = flood ? 1 : 0;
    if (dome) {
      const o = rings[0], c = { x: o.reduce((s, p) => s + p.x, 0) / o.length, y: o.reduce((s, p) => s + p.y, 0) / o.length };
      const at = (p: P, k: number) => { const m = Math.max(Math.cos((k / 10) * (Math.PI / 2)), 0.12); return { x: c.x + (p.x - c.x) * m, y: c.y + (p.y - c.y) * m }; };
      const up = (k: number) => lo + (hi - lo) * Math.sin((k / 10) * (Math.PI / 2));
      for (let k = 0; k < 10; k++) o.forEach((p, j) => {
        const q = o[(j + 1) % o.length], a = at(p, k), b = at(q, k), e = Math.hypot(b.x - a.x, b.y - a.y) || 1;
        const n = [((b.y - a.y) / e) * 0.8, 0.6, ((b.x - a.x) / e) * 0.8], i = [seed, (hi + 5) * 10, 0, f], a2 = at(p, k + 1), b2 = at(q, k + 1);
        const s = vertex(a.x, up(k), a.y, n, 0, 0, i);
        vertex(b.x, up(k), b.y, n, 0, 0, i); vertex(b2.x, up(k + 1), b2.y, n, 0, 0, i); vertex(a2.x, up(k + 1), a2.y, n, 0, 0, i);
        index.push(s, s + 1, s + 2, s, s + 2, s + 3);
      });
      // Capitol cupola: OSM tags the building 64 m tall but maps no solid above the 46 m dome.
      if (flood && Math.abs(hi - 46) < 0.05) {
        const circle = (r: number) => Array.from({ length: 12 }, (_, k) => ({ x: c.x + r * Math.cos((k * Math.PI) / 6), y: c.y + r * Math.sin((k * Math.PI) / 6) }));
        const drum = circle(2.4), base = circle(2.7), i = [seed, 900, 0, 1];
        drum.forEach((p, k) => wall(p, drum[(k + 1) % 12], 45, 55, i, false));
        base.forEach((p, k) => {
          const q = base[(k + 1) % 12], s = vertex(p.x, 55, p.y, [0, 1, 0], 0, 0, i);
          vertex(q.x, 55, q.y, [0, 1, 0], 0, 0, i); vertex(c.x, 64, c.y, [0, 1, 0], 0, 0, i);
          index.push(s, s + 1, s + 2);
        });
      }
      continue;
    }
    const i = [seed, Math.round(hi * 10), 0, f];
    const tall = Math.min(1, Math.max(0, (hi - 22) / 25)) * (1 - f);
    for (const r of rings) r.forEach((a, k) => {
      const b = r[(k + 1) % r.length];
      wall(a, b, lo, hi, i);
      line.push(a.x, hi, -a.y, b.x, hi, -b.y);
      lineTall.push(tall, tall);
    });
    const s = count;
    for (const t of triangulate(rings)) index.push(t + s);
    for (const r of rings) for (const p of r) vertex(p.x, hi, p.y, [0, 1, 0], 0, 0, [seed, Math.round(hi * 10), 1, f]);
  }
  return {
    walls: { attributes: { position: { array: position.done(), size: 3 }, normal: { array: normal.done(), size: 4, normalized: true }, aCell: { array: cells.done(), size: 2 }, aInfo: { array: info.done(), size: 4 } }, index: index.done() },
    edges: { attributes: { position: { array: line.done(), size: 3 }, aTall: { array: lineTall.done(), size: 1 } }, index: null },
  };
}

export const random = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
