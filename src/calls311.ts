import * as THREE from 'three';
import type { Calls } from './data';
import * as shaders from './shaders';

export type WindowKey = Calls['windows'][number];
/** A colour belongs to a category, not to its rank. Chosen by search on this dark ground so that neighbours in the list stay apart with colour-blind vision too;
 *  no ten colours can do that for every pair, so the card and the filter always name the category. */
const COLOUR: Record<string, string> = {
  'Solid Waste': '#66b44b', 'Homeless Camp - Primary': '#c884f2', 'Animal Control': '#ab5813', 'Code Enforcement': '#fdd653', 'Homeless Camp': '#9f4fb3',
  Parking: '#9bd1fe', 'Other (City category)': '#8a8fa3', Streets: '#2cffd3', Water: '#586fde', Facilities: '#f1a4ab',
};
const REST = '#5c6480';
export const callColour = (name: string) => COLOUR[name] ?? REST;
export interface HexInfo { index: number; total: number; rows: { name: string; count: number }[]; onePoint: number; top: THREE.Vector3; distance: number }

/** 311 calls as glowing six-sided columns, one per ~250 m cell. */
export class Calls311 {
  readonly group = new THREE.Group();
  window: WindowKey = '90d';
  /** Index of the category shown, or -1 for all of them. */
  category = -1;
  private n: number;
  private slots: number;
  private now: Float32Array; // heights 0..1, and where they are heading
  private goal: Float32Array;
  private tint: Float32Array;
  private buffer: THREE.InstancedInterleavedBuffer;
  private geometry = new THREE.InstancedBufferGeometry();
  private material: THREE.ShaderMaterial;
  private radius: number;
  private chosen = -1;
  private order: Uint32Array;
  private sorted = new THREE.Vector3(Infinity, 0, 0);
  private colours: THREE.Color[];

  constructor(readonly data: Calls) {
    this.n = data.cells.length;
    this.slots = data.categories.length;
    this.now = new Float32Array(this.n);
    this.goal = new Float32Array(this.n);
    this.tint = new Float32Array(this.n * 3);
    this.order = Uint32Array.from({ length: this.n }, (_, i) => i);
    this.colours = data.categories.map((c) => new THREE.Color(callColour(c.name)));
    this.radius = data.spacing / Math.sqrt(3);
    const position: number[] = [], face: number[] = [], r = this.radius * 0.88;
    const at = (k: number) => [Math.sin((k * Math.PI) / 3) * r, Math.cos((k * Math.PI) / 3) * r];
    for (let k = 0; k < 6; k++) {
      const [ax, az] = at(k), [bx, bz] = at(k + 1);
      position.push(ax, 0, az, bx, 0, bz, bx, 1, bz, ax, 0, az, bx, 1, bz, ax, 1, az, 0, 1, 0, ax, 1, az, bx, 1, bz);
      face.push(-1, 0, 0, 1, 0, 0, 1, 1, 0, -1, 0, 0, 1, 1, 0, -1, 1, 0, 0, 1, 1, 0, 1, 1, 0, 1, 1);
    }
    this.geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
    this.geometry.setAttribute('aFace', new THREE.Float32BufferAttribute(face, 3));
    this.buffer = new THREE.InstancedInterleavedBuffer(new Float32Array(this.n * 7), 7).setUsage(THREE.DynamicDrawUsage) as THREE.InstancedInterleavedBuffer;
    this.geometry.setAttribute('aCell', new THREE.InterleavedBufferAttribute(this.buffer, 4, 0));
    this.geometry.setAttribute('aTint', new THREE.InterleavedBufferAttribute(this.buffer, 3, 4));
    this.material = shaders.material(shaders.columns, { side: THREE.FrontSide, transparent: true, depthWrite: false, uniforms: { uTop: { value: 1000 }, uPicked: { value: 0 }, uWave: { value: new THREE.Vector4(0, 0, 1e9, -1e9) } } });
    const mesh = new THREE.Mesh(this.geometry, this.material);
    mesh.frustumCulled = false;
    mesh.renderOrder = 5.5;
    mesh.layers.set(1);
    this.group.add(mesh);
    this.group.visible = false;
    this.set(this.window, -1);
  }

  private counts(i: number, w = this.window) { const o = 2 + this.data.windows.indexOf(w) * this.slots; return this.data.cells[i].slice(o, o + this.slots); }
  total(w = this.window, category = this.category) {
    const k = this.data.windows.indexOf(w);
    return category < 0 ? this.data.categories.reduce((s, c) => s + c.counts[k], 0) : this.data.categories[category].counts[k];
  }
  /** Height is the square root of the count, scaled to the busiest column on show, so 5 calls and 500 calls can both be read. */
  set(w: WindowKey, category: number, jump = false) {
    this.window = w;
    this.category = category;
    const value = this.data.cells.map((_, i) => { const c = this.counts(i); return category < 0 ? c.reduce((s, n) => s + n, 0) : c[category]; });
    const most = Math.max(1, ...value);
    value.forEach((v, i) => {
      this.goal[i] = Math.sqrt(v / most);
      let k = category;
      if (k < 0) {
        // The commonest named category. The remainder is a mixture, so it only counts where nothing else does.
        const c = this.counts(i).slice(0, -1), m = Math.max(...c);
        k = m ? c.indexOf(m) : this.slots - 1;
      }
      if (v) this.colours[k].toArray(this.tint, i * 3);
    });
    if (jump) this.now.set(this.goal);
  }
  choose(i: number) { this.chosen = i; this.material.uniforms.uPicked.value = i < 0 ? 0 : 1; }

  /** `reveal` is the film's wave: radius of its front and its tail in metres. */
  update(camera: THREE.PerspectiveCamera, dt: number, reveal?: { x: number; z: number; front: number; tail: number }) {
    if (!this.group.visible) return;
    const part = 1 - Math.exp(-dt * 7), eye = camera.position, wave = this.material.uniforms.uWave.value as THREE.Vector4;
    for (let i = 0; i < this.n; i++) this.now[i] += (this.goal[i] - this.now[i]) * (Math.abs(this.goal[i] - this.now[i]) < 1e-4 ? 1 : part);
    if (reveal) { this.now.set(this.goal); wave.set(reveal.x, reveal.z, reveal.front, reveal.tail); } else wave.set(0, 0, 1e9, -1e9);
    // The whole set grows with the camera's height, so columns read from above and do not wall off a street. Their proportions never change.
    this.material.uniforms.uTop.value = this.top(eye.y, !!reveal);
    const { cells } = this.data;
    if (!this.sorted.equals(eye)) { // glass is drawn back to front
      const far = Float64Array.from(cells, ([x, y]) => (x - eye.x) ** 2 + (y + eye.z) ** 2);
      this.order.sort((a, b) => far[b] - far[a] || a - b);
      this.sorted.copy(eye);
    }
    const to = this.buffer.array as Float32Array;
    this.order.forEach((i, k) => { to.set([cells[i][0], -cells[i][1], this.now[i], i === this.chosen ? 1 : 0, this.tint[i * 3], this.tint[i * 3 + 1], this.tint[i * 3 + 2]], k * 7); });
    this.buffer.needsUpdate = true;
  }
  private top(up: number, film: boolean) { return film ? 330 : THREE.MathUtils.lerp(260, 3000, THREE.MathUtils.smoothstep(Math.log(Math.max(up, 1)), Math.log(250), Math.log(16000))); }

  /** The first column the ray enters. */
  pick(ray: THREE.Ray): HexInfo | null {
    if (!this.group.visible) return null;
    const { origin: o, direction: d } = ray, top = this.top(o.y, false), r = this.radius * 0.86;
    let best = -1, near = Infinity;
    this.data.cells.forEach(([x, y], i) => {
      const h = this.now[i] * top;
      if (h < 0.05) return;
      const cx = x - o.x, cz = -y - o.z, a = d.x * d.x + d.z * d.z, b = cx * d.x + cz * d.z, disc = b * b - a * (cx * cx + cz * cz - r * r);
      if (disc < 0 || a < 1e-9) return;
      const q = Math.sqrt(disc);
      let t0 = (b - q) / a, t1 = (b + q) / a;
      const u0 = (0 - o.y) / d.y, u1 = (h - o.y) / d.y;
      t0 = Math.max(t0, Math.min(u0, u1)); t1 = Math.min(t1, Math.max(u0, u1));
      if (t0 > 0 && t0 <= t1 && t0 < near) { near = t0; best = i; }
    });
    return best < 0 ? null : this.info(best, near);
  }
  info(index: number, distance = 0): HexInfo {
    const c = this.counts(index), [x, y] = this.data.cells[index];
    return {
      index, distance, total: c.reduce((s, n) => s + n, 0), onePoint: this.data.onePoint.find(([i]) => i === index)?.[1] ?? 0,
      rows: c.map((count, k) => ({ name: this.data.categories[k].name, count })).filter((r) => r.count).sort((a, b) => b.count - a.count),
      top: new THREE.Vector3(x, 0, -y),
    };
  }
  /** Where the column's card hangs: near its top. */
  anchor(index: number, up: number, out: THREE.Vector3) { const [x, y] = this.data.cells[index]; return out.set(x, this.now[index] * this.top(up, false), -y); }
  /** Busiest columns first, for tests and the recorder. */
  ranked() { return Array.from(this.goal, (h, i) => ({ i, h })).sort((a, b) => b.h - a.h).map(({ i }) => i); }
}
