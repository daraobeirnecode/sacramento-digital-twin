import * as THREE from 'three';
import type { Manifest, TileInfo } from './data';
import type { MeshData } from './geometry';
import * as shaders from './shaders';
import type { Streetlights } from './streetlights';
import type { Ask, FullData, Init, Kind, LightData, LoData, Reply, TreeData } from './tile.worker';
import type { Trees } from './trees';

/** Only shown to the main camera, or also mirrored in the rivers. */
export const LAYER = { plain: 1, tall: 2 } as const;
export interface Reach { full: number; lo: number; keepFull: number; keepLo: number }

export function geometry(d: MeshData, g: THREE.BufferGeometry = new THREE.BufferGeometry()) {
  for (const [k, a] of Object.entries(d.attributes)) g.setAttribute(k, new THREE.BufferAttribute(a.array, a.size, a.normalized));
  if (d.index) g.setIndex(new THREE.BufferAttribute(d.index, 1));
  return g;
}
/** Open-bottomed unit box; the shader gives it its size, turn and windows. */
export function boxes(instances: Float32Array, stride: number, count: number, tiles?: Float32Array) {
  const unit = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0), g = new THREE.InstancedBufferGeometry();
  for (const k of ['position', 'normal', 'uv']) g.setAttribute(k, unit.getAttribute(k));
  const index = Array.from(unit.index!.array);
  g.setIndex([...index.slice(0, 18), ...index.slice(24)]); // without the underside
  const data = new THREE.InstancedInterleavedBuffer(instances, stride);
  g.setAttribute('aBox', new THREE.InterleavedBufferAttribute(data, 4, 0));
  g.setAttribute('aForm', new THREE.InterleavedBufferAttribute(data, 4, 4));
  if (tiles) g.setAttribute('aTile', new THREE.InstancedBufferAttribute(tiles, 2));
  g.instanceCount = count;
  return g;
}

/** `turn` settles the drawing order between tiles. Left alone, three.js uses the order they arrived in, which differs from run to run. */
interface Tile { info: TileInfo; turn: number; box: THREE.Box3; dist: number; seen: boolean; used: number; lo?: THREE.Group; full?: THREE.Group; walls?: THREE.Mesh; trees?: TreeData; lights?: LightData; busy: Set<Kind>; failed: Partial<Record<Kind, number>> }

/** Streams tiles around the camera: nearest and visible first, a few at a time, least recently used thrown away. */
export class Tiles {
  readonly group = new THREE.Group();
  readonly mask: THREE.DataTexture;
  readonly grid: THREE.Vector4;
  loadedBytes = 0;
  settled = false;
  /** Layers that are switched off are neither drawn nor fetched. */
  readonly on = { buildings: true, trees: true, lights: true };
  private tiles: Tile[];
  private worker = new Worker(new URL('./tile.worker.ts', import.meta.url), { type: 'module' });
  private asked = new Map<number, [Tile, Kind]>();
  private arrived: Reply[] = [];
  private key = 0;
  private frame = 0;
  private roadMaterial = shaders.roadMaterial();
  private boxMaterial = shaders.material(shaders.massing, { side: THREE.FrontSide });
  private wallMaterial = shaders.material(shaders.building, { side: THREE.DoubleSide });
  private edgeMaterial = shaders.material(shaders.edges, { blending: THREE.AdditiveBlending, transparent: true, depthWrite: false });

  constructor(manifest: Manifest, private trees: Trees, private lights: Streetlights, init: Omit<Init, 'init' | 'size' | 'base'>, public reach: Reach, private parallel: number) {
    this.tiles = manifest.tiles.map((info, i) => {
      const [w, s, e, n] = info.bounds;
      return { info, turn: i * 1e-6, box: new THREE.Box3(new THREE.Vector3(w, -7, -n), new THREE.Vector3(e, Math.max(35, info.top), -s)), dist: 0, seen: false, used: 0, busy: new Set(), failed: {} };
    });
    const col = manifest.tiles.map((t) => t.bounds[0] / manifest.size), row = manifest.tiles.map((t) => t.bounds[1] / manifest.size);
    const [c0, r0] = [Math.min(...col), Math.min(...row)];
    this.grid = new THREE.Vector4(c0, r0, manifest.size, 0);
    const [nx, ny] = [Math.max(...col) - c0 + 1, Math.max(...row) - r0 + 1];
    this.mask = new THREE.DataTexture(new Uint8Array(nx * ny * 4), nx, ny);
    this.mask.needsUpdate = true;
    this.worker.onmessage = ({ data }: MessageEvent<Reply>) => this.arrived.push(data);
    this.worker.onerror = (e) => console.error(`tile worker: ${e.message}`);
    this.worker.postMessage({ ...init, init: true, size: manifest.size, base: new URL(import.meta.env.BASE_URL, location.href).href } satisfies Init);
  }

  get stats() {
    const n = (f: (t: Tile) => unknown) => this.tiles.filter(f).length;
    return { lo: n((t) => t.lo), full: n((t) => t.full), trees: n((t) => t.trees), lights: n((t) => t.lights), inFlight: this.asked.size, megabytes: this.loadedBytes / 1e6, settled: this.settled };
  }
  /** Meshes that can hide a tree. */
  walls() { return this.tiles.flatMap((t) => (t.full?.visible && t.walls ? [t.walls] : [])); }

  private mesh(g: THREE.BufferGeometry, m: THREE.Material, order: number, layer: number, t: Tile, make: new (g: THREE.BufferGeometry, m: THREE.Material) => THREE.Object3D = THREE.Mesh) {
    const o = new make(g, m);
    g.boundingBox = t.box.clone();
    g.boundingSphere = t.box.getBoundingSphere(new THREE.Sphere());
    o.renderOrder = order + t.turn;
    o.layers.set(layer);
    return o;
  }

  private accept({ key, bytes, data, error }: Reply) {
    const [t, kind] = this.asked.get(key)!;
    this.asked.delete(key);
    t.busy.delete(kind);
    if (error || !data) {
      t.failed[kind] = (t.failed[kind] ?? 0) + 1;
      if (t.failed[kind] === 3) console.warn(`tile ${t.info.id} ${kind} could not be loaded: ${error}`);
      return;
    }
    this.loadedBytes += bytes;
    if (kind === 'trees') { t.trees = data as TreeData; this.trees.add(t.info.id, t.trees, t.box, t.turn); return; }
    if (kind === 'lights') { t.lights = data as LightData; this.lights.add(t.info.id, t.lights, t.box, t.turn); return; }
    const g = new THREE.Group();
    if (kind === 'lo') {
      const d = data as LoData;
      const roads = geometry(d.roads);
      g.add(this.mesh(boxes(d.boxes, 8, d.boxCount), this.boxMaterial, 4, LAYER.tall, t), this.mesh(roads, this.roadMaterial, 3, LAYER.plain, t));
      t.lo = g;
    } else {
      const d = data as FullData;
      t.walls = this.mesh(geometry(d.walls), this.wallMaterial, 4, LAYER.tall, t) as THREE.Mesh;
      g.add(t.walls, this.mesh(geometry(d.edges), this.edgeMaterial, 5, LAYER.plain, t, THREE.LineSegments as never));
      t.full = g;
    }
    this.group.add(g);
  }
  private drop(t: Tile, kind: Kind) {
    if (kind === 'trees') { this.trees.remove(t.info.id); delete t.trees; return; }
    if (kind === 'lights') { this.lights.remove(t.info.id); delete t.lights; return; }
    const g = t[kind]!;
    this.group.remove(g);
    g.traverse((o) => (o as THREE.Mesh).geometry?.dispose());
    delete t[kind];
    if (kind === 'full') delete t.walls;
  }

  /** `everywhere` loads what is in reach in every direction, for the film. */
  update(camera: THREE.PerspectiveCamera, everywhere = false) {
    this.frame++;
    // One heavy upload a frame keeps the camera smooth.
    for (let heavy = 0; this.arrived.length && (everywhere || heavy < 1);) { const r = this.arrived.shift()!; heavy += this.asked.get(r.key)![1] === 'full' ? 1 : 0.5; this.accept(r); }

    const frustum = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    const want: { t: Tile; kind: Kind; rank: number }[] = [];
    const { full, lo } = this.reach, { on } = this;
    let dirty = false;
    const mask = this.mask.image.data as Uint8Array;
    for (const t of this.tiles) {
      t.dist = t.box.distanceToPoint(camera.position);
      t.seen = frustum.intersectsBox(t.box);
      const b = t.info.bytes, wanted = everywhere || t.seen || t.dist < 500;
      const missing = (kind: Kind) => !t[kind] && b[kind] && !t.busy.has(kind) && (t.failed[kind] ?? 0) < 3;
      if (wanted && t.dist < lo) {
        t.used = this.frame;
        const rank = t.dist + (t.seen ? 0 : 1500);
        if (missing('lo')) want.push({ t, kind: 'lo', rank });
        if (on.lights && missing('lights')) want.push({ t, kind: 'lights', rank: rank + 100 });
        if (on.trees && missing('trees')) want.push({ t, kind: 'trees', rank: rank + 250 });
        if (on.buildings && t.dist < full && missing('full')) want.push({ t, kind: 'full', rank: rank + 150 });
      }
      const near = t.dist < lo * 1.12;
      if (t.full) t.full.visible = on.buildings && t.dist < full * 1.12;
      if (t.lo) {
        t.lo.visible = near;
        t.lo.children[0].visible = on.buildings && !t.full?.visible;
      }
      const o = ((t.info.bounds[1] / this.grid.z - this.grid.y) * this.mask.image.width + t.info.bounds[0] / this.grid.z - this.grid.x) * 4;
      const a = near && t.lo ? 255 : 0, c = near && t.trees ? 255 : 0, l = near && t.lights ? 255 : 0;
      if (mask[o] !== a || mask[o + 1] !== c || mask[o + 2] !== l) { mask[o] = a; mask[o + 1] = c; mask[o + 2] = l; dirty = true; }
      this.trees.show(t.info.id, near);
      this.lights.show(t.info.id, near);
    }
    if (dirty) this.mask.needsUpdate = true;
    want.sort((a, b) => a.rank - b.rank);
    for (const { t, kind } of want) {
      if (this.asked.size >= this.parallel) break;
      t.busy.add(kind);
      this.asked.set(++this.key, [t, kind]);
      this.worker.postMessage({ key: this.key, id: t.info.id, kind } satisfies Ask);
    }
    this.settled = !want.length && !this.asked.size && !this.arrived.length;
    if (!everywhere && this.frame % 30 === 0) this.evict();
  }
  private evict() {
    for (const [kind, keep] of [['full', this.reach.keepFull], ['lo', this.reach.keepLo], ['trees', this.reach.keepLo], ['lights', this.reach.keepLo]] as const) {
      const have = this.tiles.filter((t) => t[kind]);
      if (have.length <= keep) continue;
      const idle = have.filter((t) => t.used < this.frame - 20 || (kind === 'full' && !t.full!.visible)).sort((a, b) => a.used - b.used || b.dist - a.dist);
      for (const t of idle.slice(0, have.length - keep)) this.drop(t, kind);
    }
  }
}
