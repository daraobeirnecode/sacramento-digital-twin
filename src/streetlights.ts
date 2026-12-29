import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { LightMeta } from './data';
import { ARM } from './geometry';
import * as shaders from './shaders';
import type { LightData } from './tile.worker';

/** Lights further away than this cannot be picked. */
const PICK = 1500;
const PLAIN = 1;
export const LAMP_HEX = { hps: '#ffaa44', led: '#e8f1ff', mv: '#9ce6ff', other: '#ffdcb0' } as const;
const GROUPS = ['hps', 'led', 'mv', 'other'] as const;
const colours = { uLampColour: { value: GROUPS.map((g) => { const c = new THREE.Color(LAMP_HEX[g]); return new THREE.Vector3(c.r, c.g, c.b); }) } };
/** Light added so that it saturates instead of burning out: result = light + ground x (1 - light). */
const SCREEN = { blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcColorFactor, depthWrite: false } as const;

export interface LightInfo {
  id: string; asset: number; lamp: LightMeta['lamps'][number]; pole: LightMeta['poles'][number]; owner: string | null; fixture: string | null; watt: number;
  /** ISO date, and how many lights share it when that is suspiciously many. */
  date: string | null; shared: number; position: THREE.Vector3; distance: number;
}

/** Parts in metres. `rise` is the share of the pole height that is added in the shader, `glass` marks the lit part. */
function part(g: THREE.BufferGeometry, glass: number, rise: number | [low: number, high: number]) {
  const plain = g.index ? g.toNonIndexed() : g, p = plain.getAttribute('position'), a = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) a.set([glass, typeof rise === 'number' ? rise : p.getY(i) > 0.5 ? rise[1] : rise[0]], i * 2);
  if (typeof rise !== 'number') for (let i = 0; i < p.count; i++) p.setY(i, 0);
  plain.deleteAttribute('uv');
  return plain.setAttribute('aPart', new THREE.BufferAttribute(a, 2));
}
const shaft = (low: number, high: number) => part(new THREE.CylinderGeometry(high, low, 1, 7, 1, true).translate(0, 0.5, 0), 0, [0, 1]);
const arm = (side: number) => {
  const rod = new THREE.CylinderGeometry(0.04, 0.055, ARM, 5, 1, true).rotateZ(-Math.PI / 2 + 0.12).translate(ARM / 2, -0.02, 0);
  const head = new THREE.BoxGeometry(0.85, 0.16, 0.34).translate(ARM + 0.1, 0.16, 0), glass = new THREE.BoxGeometry(0.62, 0.07, 0.28).translate(ARM + 0.1, 0.05, 0);
  return [part(rod, 0, 1), part(head, 0, 1), part(glass, 1, 1)].map((g) => (side < 0 ? g.rotateY(Math.PI) : g));
};
const SHAPES: (() => THREE.BufferGeometry[])[] = [
  () => [shaft(0.11, 0.07), ...arm(1)],
  () => [shaft(0.12, 0.08), ...arm(1), ...arm(-1)],
  // Post top: a tapered lantern under a flat cap.
  () => [shaft(0.075, 0.055), part(new THREE.CylinderGeometry(0.24, 0.13, 0.46, 8, 1).translate(0, 0.27, 0), 1, 1), part(new THREE.ConeGeometry(0.34, 0.16, 8).translate(0, 0.58, 0), 0, 1)],
  // Ornamental: a heavy base, a collar and an acorn globe.
  () => [shaft(0.095, 0.06), part(new THREE.CylinderGeometry(0.12, 0.2, 0.75, 8).translate(0, 0.375, 0), 0, 0), part(new THREE.CylinderGeometry(0.15, 0.09, 0.14, 8).translate(0, 0, 0), 0, 1),
    part(new THREE.SphereGeometry(0.23, 10, 7).scale(1, 1.4, 1).translate(0, 0.36, 0), 1, 1), part(new THREE.ConeGeometry(0.07, 0.2, 6).translate(0, 0.75, 0), 0, 1)],
];

interface Patch { data: LightData; box: THREE.Box3; draw: THREE.Group }
interface Shape { mesh: THREE.Mesh<THREE.InstancedBufferGeometry>; buffer: THREE.InstancedInterleavedBuffer; room: number; count: number }

/** Every City street light: glowing points for the whole city, light pools on the ground nearby, and poles close to the camera. No real light sources. */
export class Streetlights {
  readonly group = new THREE.Group();
  /** Poles drawn, and lights in tiles that are drawn. */
  poles = 0;
  loaded = 0;
  private patches = new Map<string, Patch>();
  private shapes: Shape[];
  private lampMaterial = shaders.material(shaders.lamps, { ...SCREEN, transparent: true, uniforms: colours });
  // In the opaque list on purpose: drawn after roads and before buildings and trees, which then cover it.
  private poolMaterial = shaders.material(shaders.pools, { ...SCREEN, side: THREE.FrontSide, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4, uniforms: colours });
  private quad = new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2);
  private ring: THREE.Mesh;

  /** overview: every light in the city, 6 bytes each, see pipeline/streetlights.mjs. */
  constructor(private meta: LightMeta, overview: DataView, private reach: number) {
    const n = overview.byteLength / 6, p = new Float32Array(n * 3), h = new Float32Array(n * 2);
    for (let i = 0, o = 0; i < n; i++, o += 6) {
      p.set([overview.getInt16(o, true) / 2, meta.poles[overview.getUint8(o + 5)].height, -overview.getInt16(o + 2, true) / 2], i * 3);
      h.set([GROUPS.indexOf(meta.lamps[overview.getUint8(o + 4)].group), 1], i * 2);
    }
    const far = new THREE.Points(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(p, 3)).setAttribute('aHead', new THREE.BufferAttribute(h, 2)),
      shaders.material(shaders.lamps, { ...SCREEN, transparent: true, defines: { OVERVIEW: 1 }, uniforms: colours }));
    far.frustumCulled = false;
    far.renderOrder = 5.1;
    far.layers.set(PLAIN);
    this.group.add(far);

    const material = shaders.material(shaders.pole, { side: THREE.FrontSide, uniforms: { ...colours, uPoles: { value: reach } } });
    this.shapes = SHAPES.map((make) => {
      const g = new THREE.InstancedBufferGeometry(), solid = mergeGeometries(make());
      for (const k of ['position', 'normal', 'aPart']) g.setAttribute(k, solid.getAttribute(k));
      const mesh = new THREE.Mesh(g, material);
      mesh.frustumCulled = false;
      mesh.renderOrder = 4;
      mesh.layers.set(PLAIN);
      this.group.add(mesh);
      const s = { mesh: mesh as THREE.Mesh<THREE.InstancedBufferGeometry>, room: 0, count: 0 } as unknown as Shape;
      this.grow(s, 256);
      return s;
    });
    this.ring = new THREE.Mesh(new THREE.RingGeometry(0.8, 1, 48).rotateX(-Math.PI / 2), shaders.material(shaders.mark, { transparent: true, depthWrite: false }));
    this.ring.renderOrder = 5.4;
    this.ring.layers.set(PLAIN);
    this.ring.visible = false;
    this.group.add(this.ring);
  }
  /** x, z and tint of every light, for the worker that lights the trees. */
  static exposure(meta: LightMeta, overview: DataView) {
    const out = new Float32Array((overview.byteLength / 6) * 3);
    for (let i = 0, o = 0; o < overview.byteLength; i += 3, o += 6) out.set([overview.getInt16(o, true) / 2, -overview.getInt16(o + 2, true) / 2, meta.lamps[overview.getUint8(o + 4)].group === 'hps' ? 1 : -1], i);
    return out;
  }

  private grow(s: Shape, room: number) {
    s.room = room;
    s.buffer = new THREE.InstancedInterleavedBuffer(new Float32Array(room * 8), 8).setUsage(THREE.DynamicDrawUsage) as THREE.InstancedInterleavedBuffer;
    const g = s.mesh.geometry.clone();
    s.mesh.geometry.dispose();
    g.setAttribute('aPole', new THREE.InterleavedBufferAttribute(s.buffer, 4, 0));
    g.setAttribute('aLamp', new THREE.InterleavedBufferAttribute(s.buffer, 4, 4));
    s.mesh.geometry = g;
  }

  add(id: string, data: LightData, box: THREE.Box3, turn: number) {
    const draw = new THREE.Group(), sphere = box.getBoundingSphere(new THREE.Sphere());
    const inst = new THREE.InstancedInterleavedBuffer(data.heads, 5), pool = new THREE.InstancedBufferGeometry();
    pool.setIndex(this.quad.index);
    pool.setAttribute('position', this.quad.getAttribute('position'));
    pool.setAttribute('aAt', new THREE.InterleavedBufferAttribute(inst, 3, 0));
    pool.setAttribute('aHead', new THREE.InterleavedBufferAttribute(inst, 2, 3));
    pool.instanceCount = data.heads.length / 5;
    const flat = new THREE.InterleavedBuffer(data.heads, 5), dots = new THREE.BufferGeometry();
    dots.setAttribute('position', new THREE.InterleavedBufferAttribute(flat, 3, 0));
    dots.setAttribute('aHead', new THREE.InterleavedBufferAttribute(flat, 2, 3));
    const a = new THREE.Mesh(pool, this.poolMaterial), b = new THREE.Points(dots, this.lampMaterial);
    a.renderOrder = 3.5 + turn;
    b.renderOrder = 5.2 + turn; // after the roof edges at 5, so the two never tie
    for (const o of [a, b]) { o.geometry.boundingSphere = sphere; o.layers.set(PLAIN); draw.add(o); }
    this.group.add(draw);
    this.patches.set(id, { data, box, draw });
  }
  remove(id: string) {
    const p = this.patches.get(id);
    if (!p) return;
    this.group.remove(p.draw);
    p.draw.children.forEach((o) => (o as THREE.Mesh).geometry.dispose());
    this.patches.delete(id);
  }
  show(id: string, on: boolean) { const p = this.patches.get(id); if (p) p.draw.visible = on; }

  /** Gathers the poles near the camera. Depends only on the camera and the loaded tiles. */
  update(camera: THREE.PerspectiveCamera) {
    const eye = camera.position, near: Patch[] = [], need = this.shapes.map(() => 0);
    this.loaded = this.poles = 0;
    if (!this.group.visible) return;
    for (const id of [...this.patches.keys()].sort()) {
      const p = this.patches.get(id)!;
      if (!p.draw.visible) continue;
      this.loaded += p.data.count;
      if (p.box.distanceToPoint(eye) > this.reach) continue;
      near.push(p);
      for (let i = 0; i < p.data.count; i++) { const s = p.data.pole[i * 8 + 6]; if (s < need.length) need[s]++; }
    }
    this.shapes.forEach((s, i) => { s.count = 0; if (need[i] > s.room) this.grow(s, Math.ceil(need[i] * 1.3)); });
    for (const { data: { count, pole } } of near) for (let i = 0; i < count; i++) {
      const o = i * 8, s = this.shapes[pole[o + 6]];
      if (!s || (pole[o] - eye.x) ** 2 + (pole[o + 1] - eye.z) ** 2 + eye.y ** 2 > this.reach ** 2) continue;
      const to = s.buffer.array as Float32Array, n = s.count++;
      for (let k = 0; k < 8; k++) to[n * 8 + k] = pole[o + k];
    }
    for (const s of this.shapes) {
      s.mesh.geometry.instanceCount = s.count;
      s.mesh.visible = s.count > 0;
      this.poles += s.count;
      if (!s.count) continue;
      s.buffer.clearUpdateRanges();
      s.buffer.addUpdateRange(0, s.count * 8);
      s.buffer.needsUpdate = true;
    }
    if (this.ring.visible) this.ring.scale.setScalar(Math.max(1.5, (13 * this.ring.position.distanceTo(eye)) / shaders.shared.uPixels.value));
  }

  /** The light a pointer means: the pole or lamp that passes nearest to the ray on screen. `pixel` is the size of a pixel at 1 m. */
  pick(ray: THREE.Ray, pixel: number, reachPixels: number): LightInfo | null {
    const a = new THREE.Vector3(), b = new THREE.Vector3(), on = new THREE.Vector3(), { origin: o } = ray;
    let best: LightInfo | null = null, least = Infinity;
    for (const { data, box, draw } of this.patches.values()) {
      if (!draw.visible || box.distanceToPoint(o) > PICK || !ray.intersectsBox(box.clone().expandByScalar(20))) continue;
      const { pole: p, heads } = data;
      // A ray straight through a pole can come out a hair below zero, hence the floor before the root.
      for (let i = 0, h = 0; i < data.count; i++) {
        const k = i * 8, lamps = p[k + 6] === 1 ? 2 : 1, first = h;
        h += lamps;
        const far = Math.hypot(p[k] - o.x, p[k + 1] - o.z, o.y);
        if (far > PICK) continue;
        const slack = far * pixel * reachPixels;
        let miss = Math.sqrt(Math.max(0, ray.distanceSqToSegment(a.set(p[k], 0, p[k + 1]), b.set(p[k], p[k + 2], p[k + 1]), on))) - 0.1;
        for (let j = first; j < h; j++) miss = Math.min(miss, ray.distanceToPoint(a.set(heads[j * 5], heads[j * 5 + 1], heads[j * 5 + 2])) - 0.35);
        if (miss > slack) continue;
        const score = Math.max(0, miss) / slack + far / 800;
        if (score < least) { least = score; best = this.info(data, i, far); }
      }
    }
    return best;
  }
  private info(t: LightData, i: number, distance: number): LightInfo {
    const { meta } = this, asset = t.asset[i], day = t.day[i], p = t.pole;
    return {
      asset, distance, id: meta.names.find(([a]) => a === asset)?.[1] ?? `SLT-${asset}`, lamp: meta.lamps[t.lamp[i]], pole: meta.poles[t.type[i]], owner: meta.owners[t.owner[i]], fixture: meta.fixtures[t.fixture[i]], watt: t.watt[i],
      date: day ? new Date(day * 864e5).toISOString().slice(0, 10) : null, shared: meta.sharedDays.find(([d]) => d === day)?.[1] ?? 0,
      position: new THREE.Vector3(p[i * 8], p[i * 8 + 2], p[i * 8 + 1]),
    };
  }
  /** Loaded lights around a ground point, nearest first. */
  around(x: number, z: number, radius: number): LightInfo[] {
    const out: LightInfo[] = [], at = new THREE.Vector3(x, 0, z);
    for (const { data, box } of this.patches.values()) {
      if (box.distanceToPoint(at) > radius) continue;
      for (let i = 0; i < data.count; i++) { const d = Math.hypot(data.pole[i * 8] - x, data.pole[i * 8 + 1] - z); if (d < radius) out.push(this.info(data, i, d)); }
    }
    return out.sort((a, b) => a.distance - b.distance);
  }
  choose(at: THREE.Vector3 | null) {
    this.ring.visible = !!at;
    if (at) this.ring.position.set(at.x, 0.4, at.z);
  }
}
