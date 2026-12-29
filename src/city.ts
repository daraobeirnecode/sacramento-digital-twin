import * as THREE from 'three';
import { Reflector } from 'three/addons/objects/Reflector.js';
import type { Base, Overview, Rings } from './data';
import { orient as orientPoints, random, Ribbons, triangulate } from './geometry';
import * as shaders from './shaders';
import { boxes, geometry, LAYER, type Tiles } from './tiles';

export const WATER_Y = -7;
type V2 = THREE.Vector2;

const ring = (flat: number[]): V2[] => {
  const out: V2[] = [];
  for (let i = 0; i < flat.length; i += 2) out.push(new THREE.Vector2(flat[i] / 10, flat[i + 1] / 10));
  return out;
};
const orient = (rings: Rings): V2[][] => orientPoints(rings.map(ring)) as V2[][];

class Mesher {
  position: number[] = [];
  index: number[] = [];
  get count() { return this.position.length / 3; }
  vertex(east: number, up: number, north: number) { this.position.push(east, up, -north); }
  cap(rings: V2[][], up: number) {
    const start = this.count;
    for (const f of triangulate(rings)) this.index.push(f + start);
    for (const r of rings) for (const p of r) this.vertex(p.x, up, p.y);
  }
  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.position, 3));
    g.setIndex(this.index);
    return g;
  }
}

const mesh = (g: THREE.BufferGeometry, m: THREE.Material, order: number, layer = 0) => {
  const o = new THREE.Mesh(g, m);
  o.renderOrder = order;
  o.frustumCulled = false;
  o.layers.set(layer);
  return o;
};

function land(base: Base) {
  const surface = new Mesher();
  const S = 90000;
  const frame = [[-S, -S], [S, -S], [S, S], [-S, S]].map(([x, y]) => new THREE.Vector2(x, y));
  const water = base.water.map(orient);
  surface.cap([frame, ...water.map((w) => w[0].slice().reverse())], 0);
  const banks = new Mesher();
  for (const w of water) {
    for (const island of w.slice(1)) surface.cap([island.slice().reverse()], 0);
    for (const r of w) {
      r.forEach((p, i) => {
        const q = r[(i + 1) % r.length];
        const s = banks.count;
        banks.vertex(p.x, 0, p.y); banks.vertex(q.x, 0, q.y);
        banks.vertex(q.x, WATER_Y - 1, q.y); banks.vertex(p.x, WATER_Y - 1, p.y);
        banks.index.push(s, s + 1, s + 2, s, s + 2, s + 3);
      });
    }
  }
  const parks = new Mesher();
  for (const p of base.parks) parks.cap(orient(p), 0.12);
  const tint = (r: number, g: number, b: number, grain: number) => ({
    uniforms: { ...shaders.shared, uColor: { value: new THREE.Vector3(r, g, b) }, uGrain: { value: grain } },
  });
  return [
    mesh(surface.build(), shaders.material(shaders.ground, tint(0.013, 0.021, 0.046, 0.7)), 0),
    mesh(banks.build(), shaders.material(shaders.ground, tint(0.012, 0.016, 0.028, 0.5)), 0),
    mesh(parks.build(), shaders.material(shaders.ground, { ...tint(0.013, 0.043, 0.036, 1.3), depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }), 2),
  ];
}

/** Main roads and rail. Local streets come with their tiles. */
export function mainRoads(base: Base) {
  const out = new Ribbons();
  // Smaller roads first, so larger ones paint over them.
  for (const [rank, width, flat] of [...base.roads].sort((a, b) => b[0] - a[0])) out.add(ring(flat), width, rank, 0.2);
  for (const [light, flat] of base.rails) out.add(ring(flat), light ? 4 : 3, 4, 0.25, false);
  return { mesh: out.build(), lamps: out.lamps.done() };
}

/** What stands in for tiles that are not loaded: large and tall buildings as boxes, house glow and tree cover as soft dots. */
function overview(data: Overview) {
  const m = data.massing, n = m.byteLength / 16, inst = new Float32Array(n * 8), tile = new Float32Array(n * 2);
  for (let i = 0, o = 0; i < n; i++, o += 16) {
    const u = (k: number) => m.getUint16(o + k, true);
    inst.set([m.getInt16(o, true), -m.getInt16(o + 2, true), u(4) / 10, u(6) / 10, (u(8) / 65536) * Math.PI, u(10) / 10, u(12), 0], i * 8);
    tile.set([m.getInt8(o + 14), m.getInt8(o + 15)], i * 2);
  }
  const large = mesh(boxes(inst, 8, n, tile), shaders.material(shaders.massing, { side: THREE.FrontSide, defines: { OVERVIEW: 1 } }), 4, LAYER.tall);
  const dots = (v: DataView, read: (o: number) => [number, number], up: number, trees: number, extra: THREE.ShaderMaterialParameters, order: number) => {
    const count = v.byteLength / 6, p = new Float32Array(count * 3), d = new Float32Array(count * 2), cell = data.treeMeta.cell;
    for (let i = 0; i < count; i++) {
      const c = v.getInt16(i * 6, true), r = v.getInt16(i * 6 + 2, true), rnd = random(c * 7919 + r);
      // Moved about inside the cell, or the grid itself would show.
      p.set([(c + 0.1 + 0.8 * rnd()) * cell, up, -(r + 0.1 + 0.8 * rnd()) * cell], i * 3);
      d.set(read(i * 6), i * 2);
    }
    const g = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(p, 3)).setAttribute('aDot', new THREE.BufferAttribute(d, 2));
    const o = new THREE.Points(g, shaders.material(shaders.dots, { transparent: true, depthWrite: false, uniforms: { uTrees: { value: trees } }, ...extra }));
    o.frustumCulled = false;
    o.renderOrder = order;
    o.layers.set(LAYER.plain);
    return o;
  };
  return [large,
    dots(data.canopy, (o) => { const k = data.canopy.getUint8(o + 4); return [k, data.canopy.getUint8(o + 5) / k]; }, 1, 1, {}, 2.5),
    dots(data.lights, (o) => [data.lights.getUint16(o + 4, true), 0], 2, 0, { blending: THREE.AdditiveBlending }, 5)];
}

function cityLimits(rings: Rings) {
  const r = new Ribbons();
  for (const flat of rings) { const p = ring(flat); r.add([...p, p[0]], 2, 0, 3, false); }
  return mesh(geometry(r.build()), shaders.material(shaders.limits, { blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, depthTest: false }), 6, LAYER.plain);
}

/** Portal towers on the mapped footprints at the mapped height; truss detail is illustrative. */
function towerBridge(bridge: Base['bridge']) {
  const group = new THREE.Group();
  const material = shaders.material(shaders.gold);
  const box = new THREE.BoxGeometry(1, 1, 1);
  const centers = bridge.towers.map((t) => {
    const r = ring(t.ring);
    return r.reduce((s, p) => s.add(p), new THREE.Vector2()).divideScalar(r.length);
  });
  const axis = centers[0].clone().sub(centers[1]).normalize();
  const across = new THREE.Vector2(-axis.y, axis.x);
  const angle = Math.atan2(axis.y, axis.x);
  const extent = (pts: V2[], o: V2, d: V2) => {
    const v = pts.map((p) => p.clone().sub(o).dot(d));
    return [Math.min(...v), Math.max(...v)];
  };
  const add = (o: V2, u: number, v: number, y: number, du: number, dv: number, dy: number, tilt = 0, paint = material, order = 4) => {
    const b = new THREE.Mesh(box, paint);
    const p = o.clone().addScaledVector(axis, u).addScaledVector(across, v);
    b.position.set(p.x, y, -p.y);
    b.rotation.set(0, angle, tilt, 'YXZ');
    b.scale.set(du, dy, dv);
    b.renderOrder = order;
    b.layers.set(LAYER.tall);
    group.add(b);
  };
  bridge.towers.forEach((t, i) => {
    const r = ring(t.ring);
    const o = centers[i];
    const [u0, u1] = extent(r, o, axis);
    const [v0, v1] = extent(r, o, across);
    const du = u1 - u0;
    const leg = (v1 - v0) * 0.2;
    for (const v of [v0 + leg / 2, v1 - leg / 2]) add(o, 0, v, (t.h - 4 + WATER_Y) / 2, du * 0.72, leg, t.h - 4 - WATER_Y);
    add(o, 0, 0, t.h - 5, du * 0.82, v1 - v0, 8);
    add(o, 0, 0, t.h - 0.6, du, v1 - v0 + 1.5, 1.2);
    add(o, 0, 0, t.h * 0.55, du * 0.6, v1 - v0, 3);
    add(o, 0, 0, 9.5, du * 0.6, v1 - v0, 2);
  });
  const deck = bridge.deck.flatMap((d) => ring(d[0]));
  const o = centers[0].clone().add(centers[1]).multiplyScalar(0.5);
  const [d0, d1] = extent(deck, o, axis);
  const half = 8;
  const asphalt = shaders.material(shaders.ground, { uniforms: { uColor: { value: new THREE.Vector3(0.016, 0.02, 0.036) }, uGrain: { value: 0.3 } } });
  add(o, (d0 + d1) / 2, 0, -0.9, d1 - d0, half * 2, 1.4, 0, asphalt, 2);
  const bay = 9;
  const n = Math.floor((d1 - d0) / bay);
  for (const v of [-half, half]) {
    add(o, (d0 + d1) / 2, v, 7, n * bay, 0.6, 0.7);
    add(o, (d0 + d1) / 2, v, -0.2, d1 - d0, 0.6, 1.6);
    for (let k = 0; k <= n; k++) {
      const u = (d0 + d1) / 2 + (k - n / 2) * bay;
      add(o, u, v, 3.5, 0.5, 0.5, 7);
      if (k < n) add(o, u + bay / 2, v, 3.5, Math.hypot(bay, 7), 0.4, 0.45, (k % 2 ? 1 : -1) * Math.atan2(7, bay));
    }
  }
  return group;
}

export function buildCity(data: Overview, roads: ReturnType<typeof mainRoads>, tiles: Tiles) {
  const group = new THREE.Group();
  const dome = mesh(new THREE.IcosahedronGeometry(100, 4), shaders.material(shaders.sky, { depthWrite: false }), -1);
  const river = new Reflector(new THREE.PlaneGeometry(180000, 180000), { textureWidth: 540, textureHeight: 540, clipBias: 0.001, multisample: 4, shader: shaders.water });
  river.rotation.x = -Math.PI / 2;
  river.position.y = WATER_Y;
  river.renderOrder = 1;
  river.frustumCulled = false;
  const uniforms = (river.material as THREE.ShaderMaterial).uniforms;
  Object.assign(uniforms, shaders.shared);
  const lamps = new THREE.Points(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(roads.lamps, 3)),
    shaders.material(shaders.points, { blending: THREE.AdditiveBlending, transparent: true, depthWrite: false }));
  lamps.frustumCulled = false;
  lamps.renderOrder = 5;
  lamps.layers.set(LAYER.plain);
  const line = cityLimits(data.city.limits);
  group.add(dome, ...land(data.base), river, mesh(geometry(roads.mesh), shaders.roadMaterial(), 3, LAYER.plain), lamps, ...overview(data), line, tiles.group, towerBridge(data.base.bridge));
  shaders.shared.uMask.value = tiles.mask;
  shaders.shared.uGrid.value.copy(tiles.grid);
  return {
    group,
    /** Mirror size in pixels. The film mirrors everything, live navigation only buildings and sky. */
    setMirror(width: number, height: number) { river.getRenderTarget().setSize(Math.max(2, Math.round(width)), Math.max(2, Math.round(height))); },
    update(t: number, camera: THREE.PerspectiveCamera, pixels: number, film: boolean) {
      const up = camera.position.y;
      uniforms.uTime.value = t;
      shaders.shared.uPixels.value = pixels;
      shaders.shared.uEye.value.copy(camera.position);
      shaders.shared.uHaze.value = film ? 3300 : 3300 + 5 * Math.max(0, up - 200);
      shaders.shared.uOverview.value = film ? 0 : THREE.MathUtils.smoothstep(up, 1200, 6000);
      line.visible = shaders.shared.uOverview.value > 0;
      const mirror = river.getReflectionCamera(camera);
      mirror.layers.set(0);
      if (film || up < 2500) mirror.layers.enable(LAYER.tall);
      if (film) mirror.layers.enable(LAYER.plain);
    },
  };
}
