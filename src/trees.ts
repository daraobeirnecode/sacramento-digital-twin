import * as THREE from 'three';
import type { Archetype, TreeMeta } from './data';
import { random } from './geometry';
import * as shaders from './shaders';
import type { TreeData } from './tile.worker';

const BARK = 0;
const LEAF = 1;
const TWIG = 2;
/** Trees further away than this cannot be picked. */
const PICK = 4000;
/** Plain layer: seen by the main camera, mirrored in the rivers only in the film. */
const PLAIN = 1;
const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

/** Draws in a unit box: y from 0 to 1 is the tree height, x and z from -0.5 to 0.5 the crown width. */
class Shape {
  position: number[] = [];
  normal: number[] = [];
  part: number[] = [];
  index: number[] = [];
  readonly rnd: () => number;
  constructor(seed: number) { this.rnd = random(seed); }

  private vertex(p: THREE.Vector3, n: THREE.Vector3, part: number) {
    this.position.push(p.x, p.y, p.z);
    this.normal.push(n.x, n.y, n.z);
    return this.part.push(part) - 1;
  }
  /** Tapered limb. End radius 0 closes to a point. */
  limb(a: THREE.Vector3, b: THREE.Vector3, ra: number, rb: number, sides = 3, part = BARK) {
    const d = b.clone().sub(a).normalize();
    const u = V(Math.abs(d.y) > 0.9 ? 1 : 0, Math.abs(d.y) > 0.9 ? 0 : 1, 0).cross(d).normalize();
    const w = d.clone().cross(u);
    const out = (k: number) => u.clone().multiplyScalar(Math.cos((k / sides) * 2 * Math.PI)).addScaledVector(w, Math.sin((k / sides) * 2 * Math.PI));
    const low = Array.from({ length: sides }, (_, k) => this.vertex(a.clone().addScaledVector(out(k), ra), out(k), part));
    const high = rb ? low.map((_, k) => this.vertex(b.clone().addScaledVector(out(k), rb), out(k), part)) : [this.vertex(b, d, part)];
    low.forEach((p, k) => {
      const q = low[(k + 1) % sides];
      if (rb) this.index.push(p, q, high[(k + 1) % sides], p, high[(k + 1) % sides], high[k]);
      else this.index.push(p, q, high[0]);
    });
  }
  /** Lumpy ellipsoid. */
  blob(c: THREE.Vector3, r: number, ry: number, part: number, rough = 0.12, around = 8, rings = 5) {
    const grid: number[][] = [];
    for (let i = 0; i <= rings; i++) {
      const a = (i / rings) * Math.PI;
      grid.push(Array.from({ length: i % rings ? around : 1 }, (_, k) => {
        const t = ((k + (i % 2) / 2) / around) * 2 * Math.PI;
        const n = V(Math.sin(a) * Math.cos(t), Math.cos(a), Math.sin(a) * Math.sin(t));
        const s = 1 + rough * (this.rnd() * 2 - 1);
        return this.vertex(V(c.x + n.x * r * s, c.y + n.y * ry * s, c.z + n.z * r * s), V(n.x / r, n.y / ry, n.z / r).normalize(), part);
      }));
    }
    for (let i = 0; i < rings; i++) {
      for (let k = 0; k < around; k++) {
        const [a, b] = [grid[i], grid[i + 1]];
        const at = (g: number[], j: number) => g[j % g.length];
        const odd = i % 2;
        if (a.length > 1) this.index.push(at(a, k), at(a, k + 1), at(b, odd ? k + 1 : k));
        if (b.length > 1) this.index.push(at(b, k), at(b, k + 1), at(a, odd ? k : k + 1));
      }
    }
  }
  /** Drooping frond, folded along its rib. */
  frond(o: THREE.Vector3, turn: number, reach: number, rise: number, droop: number, width: number) {
    const dir = V(Math.cos(turn), 0, Math.sin(turn));
    const side = V(-dir.z, 0, dir.x);
    const rib = [0, 0.55, 1].map((s) => o.clone().addScaledVector(dir, reach * s).add(V(0, rise * Math.sin(s * 2.2) - droop * s * s, 0)));
    const up = V(0, 1, 0).addScaledVector(dir, 0.35).normalize();
    const edge = (s: number) => rib[1].clone().addScaledVector(side, s * width).add(V(0, -0.012, 0));
    const [a, b, c] = rib.map((p) => this.vertex(p, up, LEAF));
    const l = this.vertex(edge(1), up.clone().addScaledVector(side, 0.7).normalize(), LEAF);
    const r = this.vertex(edge(-1), up.clone().addScaledVector(side, -0.7).normalize(), LEAF);
    this.index.push(a, l, b, a, b, r, b, l, c, b, c, r);
  }
  /** Leafless crown: limbs that fork once, inside a shell of twigs. */
  bare(fork: number, top: number, limbs: number, trunk: number, spread: (k: number) => { reach: number; y: number; from: number }) {
    this.limb(V(0, 0, 0), V(0, fork, 0), trunk, trunk * 0.7, 4);
    this.limb(V(0, fork, 0), V(0.02, top, -0.02), trunk * 0.6, 0);
    for (let k = 0; k < limbs; k++) {
      const { reach, y, from } = spread((k + 0.5) / limbs);
      const t = k * 2.39996 + this.rnd() * 0.5;
      const start = V(0, from, 0);
      const end = V(Math.cos(t) * reach, y, Math.sin(t) * reach);
      const mid = start.clone().lerp(end, 0.5).add(V(0, 0.02, 0));
      this.limb(start, mid, trunk * 0.5, trunk * 0.32);
      this.limb(mid, end, trunk * 0.32, 0);
      const off = t + (this.rnd() > 0.5 ? 0.75 : -0.75);
      this.limb(mid, V(mid.x + Math.cos(off) * reach * 0.45, Math.min(top, mid.y + (top - fork) * 0.27), mid.z + Math.sin(off) * reach * 0.45), trunk * 0.26, 0);
    }
  }
  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.position, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.normal, 3));
    g.setAttribute('aPart', new THREE.Float32BufferAttribute(this.part, 1));
    g.setIndex(this.index);
    return g;
  }
}

type Look = { bark: number[]; leaf: number[]; twigs?: number; draw: (s: Shape) => void };
const LOOKS: Record<string, Look> = {
  // Planes and elms: high fork, round head, a few brown leaves still held.
  broad: { bark: [0.20, 0.165, 0.14], leaf: [0.155, 0.112, 0.085], twigs: 0.36, draw: (s) => {
    s.bare(0.30, 0.97, 8, 0.028, (u) => ({ reach: 0.46 - 0.24 * u * u, y: 0.52 + 0.40 * u, from: 0.27 + 0.18 * u }));
    s.blob(V(0, 0.64, 0), 0.47, 0.35, TWIG);
  } },
  // Valley and red oaks: low fork, wide flat-topped crown on heavy limbs.
  oak_deciduous: { bark: [0.15, 0.125, 0.115], leaf: [0.125, 0.093, 0.078], twigs: 0.40, draw: (s) => {
    s.bare(0.20, 0.92, 9, 0.036, (u) => ({ reach: 0.49 - 0.20 * u * u, y: 0.42 + 0.44 * u, from: 0.18 + 0.12 * u }));
    s.blob(V(0.12, 0.62, 0.06), 0.36, 0.33, TWIG, 0.16);
    s.blob(V(-0.14, 0.56, -0.07), 0.34, 0.29, TWIG, 0.16);
  } },
  oak_evergreen: { bark: [0.10, 0.08, 0.075], leaf: [0.070, 0.118, 0.064], draw: (s) => {
    s.limb(V(0, 0, 0), V(0, 0.42, 0), 0.040, 0.028, 4);
    s.blob(V(0, 0.64, 0), 0.38, 0.35, LEAF, 0.12);
    s.blob(V(0.22, 0.50, 0.10), 0.27, 0.24, LEAF, 0.14, 7, 4);
    s.blob(V(-0.17, 0.51, 0.18), 0.28, 0.25, LEAF, 0.14, 7, 4);
    s.blob(V(-0.08, 0.49, -0.23), 0.26, 0.23, LEAF, 0.14, 7, 4);
  } },
  // Ginkgo, sweetgum and pear: one leader with short limbs all the way up.
  columnar: { bark: [0.18, 0.155, 0.14], leaf: [0.145, 0.108, 0.088], twigs: 0.40, draw: (s) => {
    s.bare(0.45, 1.0, 11, 0.034, (u) => ({ reach: 0.44 * (1 - 0.75 * u), y: 0.33 + 0.60 * u, from: 0.17 + 0.60 * u }));
    s.blob(V(0, 0.55, 0), 0.44, 0.43, TWIG, 0.10);
  } },
  // Crape myrtle, plum and redbud: several stems from the ground, vase shaped.
  ornamental: { bark: [0.22, 0.165, 0.145], leaf: [0.170, 0.112, 0.100], twigs: 0.36, draw: (s) => {
    for (let k = 0; k < 6; k++) {
      const t = (k / 6) * 2 * Math.PI + s.rnd() * 0.6;
      const mid = V(Math.cos(t) * 0.15, 0.46, Math.sin(t) * 0.15);
      s.limb(V(Math.cos(t) * 0.02, 0, Math.sin(t) * 0.02), mid, 0.022, 0.015);
      for (const f of [-0.45, 0.45]) s.limb(mid, V(Math.cos(t + f) * 0.42, 0.84 + 0.12 * s.rnd(), Math.sin(t + f) * 0.42), 0.014, 0);
    }
    s.blob(V(0, 0.72, 0), 0.47, 0.27, TWIG);
  } },
  // Magnolia, camphor and privet: dense egg on a short trunk.
  broad_evergreen: { bark: [0.10, 0.085, 0.08], leaf: [0.052, 0.122, 0.070], draw: (s) => {
    s.limb(V(0, 0, 0), V(0, 0.35, 0), 0.032, 0.024, 4);
    s.blob(V(0, 0.60, 0), 0.47, 0.39, LEAF, 0.10, 9, 6);
  } },
  // Washingtonia: a tall pole with a small tuft and a skirt of dead fronds.
  palm_fan: { bark: [0.17, 0.135, 0.115], leaf: [0.100, 0.150, 0.070], draw: (s) => {
    s.limb(V(0, 0, 0), V(0, 0.90, 0), 0.085, 0.050, 5);
    s.limb(V(0, 0.90, 0), V(0, 0.79, 0), 0.17, 0.09, 6);
    for (let k = 0; k < 13; k++) s.frond(V(0, 0.905, 0), k * 2.39996, 0.50 - 0.012 * k, 0.012 + 0.0065 * k, 0.055 - 0.0035 * k, 0.17);
  } },
  // Phoenix canariensis: a fat trunk under a wide fountain of fronds.
  palm_date: { bark: [0.15, 0.115, 0.095], leaf: [0.080, 0.135, 0.070], draw: (s) => {
    s.limb(V(0, 0, 0), V(0, 0.70, 0), 0.062, 0.054, 6);
    s.blob(V(0, 0.72, 0), 0.105, 0.065, BARK, 0.05, 7, 4);
    for (let k = 0; k < 26; k++) s.frond(V(0, 0.75, 0), k * 2.39996, 0.50 - 0.011 * k, 0.05 + 0.0095 * k, 0.25 - 0.0095 * k, 0.050);
  } },
  conifer: { bark: [0.12, 0.085, 0.07], leaf: [0.040, 0.098, 0.078], draw: (s) => {
    s.limb(V(0, 0, 0), V(0, 0.16, 0), 0.040, 0.034, 4);
    for (const [y0, y1, r] of [[0.09, 0.60, 0.50], [0.33, 0.82, 0.37], [0.58, 1.0, 0.23]]) s.limb(V(0, y0, 0), V(0, y1, 0), r, 0, 9, LEAF);
  } },
  generic: { bark: [0.17, 0.145, 0.135], leaf: [0.130, 0.110, 0.090], twigs: 0.45, draw: (s) => {
    s.bare(0.30, 0.95, 5, 0.032, (u) => ({ reach: 0.42 - 0.15 * u, y: 0.52 + 0.36 * u, from: 0.28 }));
    s.blob(V(0, 0.62, 0), 0.45, 0.36, TWIG);
  } },
};

/** Simple crowns: centre and half height of the crown, taper to a point, cover (below 1 for bare trees). */
const SIMPLE: Record<string, [number, number, number, number]> = {
  broad: [0.64, 0.34, 0, 0.62], oak_deciduous: [0.58, 0.32, 0, 0.66], oak_evergreen: [0.60, 0.37, 0, 1], columnar: [0.55, 0.42, 0.25, 0.66], ornamental: [0.70, 0.27, 0, 0.62],
  broad_evergreen: [0.60, 0.38, 0, 1], palm_fan: [0.91, 0.07, 0, 1], palm_date: [0.77, 0.16, 0, 1], conifer: [0.55, 0.45, 1, 1], generic: [0.62, 0.35, 0, 0.66],
};

interface Kind { info: Archetype; geometry: THREE.BufferGeometry; material: THREE.ShaderMaterial; mesh: THREE.InstancedMesh; shown: THREE.InstancedBufferAttribute; room: number; count: number }
interface Patch { data: TreeData; box: THREE.Box3; far: THREE.Mesh; kinds: Uint32Array }
export interface TreeInfo { common: string; botanical: string; dbh: string; recorded: boolean; height: number; archetype: Archetype; position: THREE.Vector3; distance: number }

/** Detailed trees within shared.uNear of the camera are gathered from the loaded tiles. Each tile draws the rest as simple crowns. */
export class Trees {
  readonly group = new THREE.Group();
  /** Detailed trees in view, and all trees in tiles that are drawn. */
  visible = 0;
  loaded = 0;
  private kinds: Kind[];
  private patches = new Map<string, Patch>();
  private unit: THREE.BufferGeometry;
  private far: THREE.ShaderMaterial;

  constructor(private meta: TreeMeta) {
    this.kinds = meta.archetypes.map((info, a) => {
      const look = LOOKS[info.key];
      const shape = new Shape(a + 1);
      look.draw(shape);
      const geometry = shape.build();
      const material = shaders.material(shaders.tree, {
        alphaToCoverage: !!look.twigs,
        uniforms: { uBark: { value: new THREE.Vector3(...look.bark) }, uLeaf: { value: new THREE.Vector3(...look.leaf) }, uTwigs: { value: look.twigs ?? 1 } },
      });
      const kind = { info, geometry, material, room: 0, count: 0 } as Kind;
      this.grow(kind, 256);
      return kind;
    });
    // A ball of 20 faces for the crown and three for the stem, told apart by height (the stem sits at y 2 to 3).
    const ball = new THREE.IcosahedronGeometry(1, 0), stem = new THREE.CylinderGeometry(0.5, 0.5, 1, 3, 1, true).toNonIndexed().translate(0, 2.5, 0);
    this.unit = new THREE.BufferGeometry();
    const position = [...ball.getAttribute('position').array, ...stem.getAttribute('position').array];
    this.unit.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
    this.unit.setAttribute('normal', new THREE.Float32BufferAttribute([...ball.getAttribute('position').array, ...stem.getAttribute('normal').array], 3));
    const keys = meta.archetypes.map((a) => a.key);
    this.far = shaders.material(shaders.crown, {
      alphaToCoverage: true,
      uniforms: { uForm: { value: keys.map((k) => new THREE.Vector4(...SIMPLE[k])) }, uTint: { value: keys.map((k) => new THREE.Vector3(...LOOKS[k].leaf)) } },
    });
  }

  private grow(k: Kind, room: number) {
    if (k.mesh) { this.group.remove(k.mesh); k.mesh.dispose(); }
    k.room = room;
    k.shown = new THREE.InstancedBufferAttribute(new Float32Array(room * 2), 2).setUsage(THREE.DynamicDrawUsage);
    k.geometry = k.geometry.clone();
    k.geometry.setAttribute('aLight', k.shown);
    k.mesh = new THREE.InstancedMesh(k.geometry, k.material, room);
    k.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    k.mesh.frustumCulled = false;
    // A fixed order: three.js would sort by a bounding sphere taken once, from whichever trees the first frame held, and twig cover depends on order.
    k.mesh.renderOrder = 4 + this.meta.archetypes.indexOf(k.info) * 1e-6;
    k.mesh.layers.set(PLAIN);
    this.group.add(k.mesh);
  }

  add(id: string, data: TreeData, box: THREE.Box3, turn: number) {
    const g = new THREE.InstancedBufferGeometry();
    for (const k of ['position', 'normal']) g.setAttribute(k, this.unit.getAttribute(k));
    const inst = new THREE.InstancedInterleavedBuffer(data.crown, 8);
    g.setAttribute('aTree', new THREE.InterleavedBufferAttribute(inst, 4, 0));
    g.setAttribute('aLook', new THREE.InterleavedBufferAttribute(inst, 4, 4));
    g.instanceCount = data.count;
    g.boundingSphere = box.getBoundingSphere(new THREE.Sphere());
    const far = new THREE.Mesh(g, this.far);
    far.renderOrder = 4 + turn;
    far.layers.set(PLAIN);
    this.group.add(far);
    const kinds = new Uint32Array(this.kinds.length);
    for (const k of data.kind) kinds[k]++;
    this.patches.set(id, { data, box, far, kinds });
  }
  remove(id: string) {
    const p = this.patches.get(id);
    if (!p) return;
    this.group.remove(p.far);
    p.far.geometry.dispose();
    this.patches.delete(id);
  }
  show(id: string, on: boolean) { const p = this.patches.get(id); if (p) p.far.visible = on; }

  /** Depends on nothing but the camera and the loaded tiles, so a frame is the same however it was reached. */
  update(camera: THREE.PerspectiveCamera) {
    const view = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const frustum = new THREE.Frustum().setFromProjectionMatrix(view), eye = camera.position, reach = shaders.shared.uNear.value;
    const near: Patch[] = [], need = new Uint32Array(this.kinds.length);
    this.loaded = this.visible = 0;
    if (!this.group.visible) return;
    // Sorted, because tiles arrive in any order and twig cover depends on drawing order.
    for (const id of [...this.patches.keys()].sort()) {
      const p = this.patches.get(id)!;
      if (p.far.visible) this.loaded += p.data.count;
      const d = p.box.distanceToPoint(eye);
      if (!p.far.visible || d > reach || !frustum.intersectsBox(p.box)) continue;
      near.push(p);
      p.kinds.forEach((n, i) => { need[i] += n; });
    }
    this.kinds.forEach((k, i) => { k.count = 0; if (need[i] > k.room) this.grow(k, Math.ceil(need[i] * 1.3)); });
    for (const { data: { count, place: p, matrix, light, kind } } of near) {
      next: for (let i = 0; i < count; i++) {
        const o = i * 5, x = p[o], z = p[o + 2], h = p[o + 3], y = p[o + 1] + h / 2, r = Math.max(h, p[o + 4]) * 0.75;
        if ((x - eye.x) ** 2 + (p[o + 1] - eye.y) ** 2 + (z - eye.z) ** 2 >= reach * reach) continue;
        for (const { normal: q, constant } of frustum.planes) if (q.x * x + q.y * y + q.z * z + constant < -r) continue next;
        const k = this.kinds[kind[i]], to = k.mesh.instanceMatrix.array as Float32Array, lit = k.shown.array as Float32Array, n = k.count++;
        for (let c = 0; c < 16; c++) to[n * 16 + c] = matrix[i * 16 + c];
        lit[n * 2] = light[i * 2];
        lit[n * 2 + 1] = light[i * 2 + 1];
      }
    }
    for (const k of this.kinds) {
      k.mesh.count = k.count;
      k.mesh.visible = k.count > 0;
      this.visible += k.count;
      if (!k.count) continue;
      for (const [attribute, size] of [[k.mesh.instanceMatrix, 16], [k.shown, 2]] as const) {
        attribute.clearUpdateRanges();
        attribute.addUpdateRange(0, k.count * size);
        attribute.needsUpdate = true;
      }
    }
  }

  /** The tree a pointer means: crowns are ellipsoids, and the one the ray passes through most centrally wins, because bare crowns
   *  overlap and can be seen through. A crown in leaf hides what is behind it. `pixel` is the size of a pixel at 1 m, so far trees stay easy to hit. */
  pick(ray: THREE.Ray, pixel: number, reachPixels = 3): TreeInfo | null {
    const { origin: o, direction: d } = ray;
    const hits: { data: TreeData; i: number; t: number; miss: number }[] = [];
    for (const { data, box, far } of this.patches.values()) {
      if (!far.visible || box.distanceToPoint(o) > PICK || !ray.intersectsBox(box.clone().expandByScalar(20))) continue;
      const p = data.place;
      for (let i = 0; i < data.count; i++) {
        const h = p[i * 5 + 3];
        const cx = p[i * 5] - o.x, cy = p[i * 5 + 1] + h * 0.55 - o.y, cz = p[i * 5 + 2] - o.z;
        const along = cx * d.x + cy * d.y + cz * d.z;
        if (along < 0 || along > PICK) continue;
        const slack = along * pixel * reachPixels;
        const rx = p[i * 5 + 4] / 2 + slack, ry = h * 0.47 + slack;
        const ax = d.x / rx, ay = d.y / ry, az = d.z / rx, bx = cx / rx, by = cy / ry, bz = cz / rx;
        const A = ax * ax + ay * ay + az * az, B = ax * bx + ay * by + az * bz, C = bx * bx + by * by + bz * bz - 1;
        const disc = B * B - A * C;
        if (disc < 0) continue;
        const t = (B - Math.sqrt(disc)) / A;
        if (t > 0) hits.push({ data, i, t, miss: Math.sqrt(Math.max(0, C + 1 - (B * B) / A)) });
      }
    }
    hits.sort((a, b) => a.t - b.t);
    let best: (typeof hits)[number] | null = null, least = Infinity;
    for (const h of hits) {
      const score = h.miss + h.t / 1000;
      if (score < least) { least = score; best = h; }
      if (h.miss < 0.85 && this.meta.archetypes[h.data.kind[h.i]].leaf === 'evergreen') break;
    }
    return best && this.info(best.data, best.i, best.t);
  }
  private info(t: TreeData, i: number, distance: number): TreeInfo {
    const [common, botanical, a] = this.meta.species[t.species[i]], p = t.place;
    return {
      common, botanical, dbh: this.meta.dbh[t.dbh[i]][0], recorded: !!(t.flags[i] & 1), height: p[i * 5 + 3], archetype: this.meta.archetypes[a], distance,
      position: V(p[i * 5], p[i * 5 + 1] + p[i * 5 + 3], p[i * 5 + 2]),
    };
  }
  /** Loaded trees around a ground point, nearest first. */
  around(x: number, z: number, radius: number): TreeInfo[] {
    const out: TreeInfo[] = [];
    for (const { data, box } of this.patches.values()) {
      if (box.distanceToPoint(V(x, 0, z)) > radius) continue;
      for (let i = 0; i < data.count; i++) {
        const d = Math.hypot(data.place[i * 5] - x, data.place[i * 5 + 2] - z);
        if (d < radius) out.push(this.info(data, i, d));
      }
    }
    return out.sort((a, b) => a.distance - b.distance);
  }

  /** Side view of an archetype's own geometry, for the legend. */
  portrait(a: number, size: number): HTMLCanvasElement {
    const { info, geometry } = this.kinds[a];
    const look = LOOKS[info.key];
    const h = info.hMax, w = info.wMax, s = (size - 2) / Math.max(h, w);
    const c = Object.assign(document.createElement('canvas'), { width: size, height: size });
    const g = c.getContext('2d')!;
    const pos = geometry.getAttribute('position'), part = geometry.getAttribute('aPart'), index = geometry.index!;
    for (const pass of [TWIG, BARK, LEAF]) {
      const rgb = (pass === BARK ? look.bark : look.leaf).map((x) => Math.round(255 * Math.min(1, x * 3.4) ** 0.6));
      g.fillStyle = `rgb(${rgb.join(' ')} / ${pass === TWIG ? 0.22 : 1})`;
      for (let i = 0; i < index.count; i += 3) {
        const v = [0, 1, 2].map((k) => index.getX(i + k));
        if (part.getX(v[0]) !== pass) continue;
        g.beginPath();
        for (const k of v) g.lineTo(size / 2 + pos.getX(k) * w * s, size - 1 - pos.getY(k) * h * s);
        g.fill();
      }
    }
    return c;
  }
}
