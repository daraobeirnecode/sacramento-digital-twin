import * as THREE from 'three';
import type { TransitMeta } from './data';
import * as shaders from './shaders';

const HIDDEN = -32768;
const TRAIL = 26;
const TRAIL_STEP = 2; // service seconds between trail points
const RAIL = new THREE.Color('#2fe9dc');
const BUS = new THREE.Color('#ff3f9c');

export class Transit {
  readonly group = new THREE.Group();
  visible = 0;
  private bodies: THREE.InstancedMesh;
  private geometry = new THREE.BufferGeometry();
  private position: Float32Array;
  private colour: Float32Array;

  constructor(private meta: TransitMeta, private track: Int16Array) {
    const n = meta.rail.length;
    if (track.length !== n * meta.samples * 2) throw new Error('transit.bin does not match transit.json');

    this.bodies = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ toneMapped: false }), n);
    const white = new THREE.Color(1, 1, 1);
    meta.rail.forEach((r, i) => this.bodies.setColorAt(i, (r ? RAIL : BUS).clone().lerp(white, 0.25).multiplyScalar(1.25)));
    this.bodies.frustumCulled = false;
    this.bodies.renderOrder = 4;

    // Per vehicle: a ribbon of TRAIL points and one camera-facing halo quad.
    const verts = n * (TRAIL * 2 + 4);
    this.position = new Float32Array(verts * 3);
    this.colour = new Float32Array(verts * 4);
    const side = new Float32Array(verts * 2);
    const index: number[] = [];
    for (let i = 0; i < n; i++) {
      const s = i * (TRAIL * 2 + 4);
      for (let k = 0; k < TRAIL; k++) {
        side[(s + k * 2) * 2] = -1;
        side[(s + k * 2 + 1) * 2] = 1;
        if (k) { const a = s + k * 2; index.push(a - 2, a - 1, a + 1, a - 2, a + 1, a); }
      }
      const q = s + TRAIL * 2;
      [-1, -1, 1, -1, 1, 1, -1, 1].forEach((v, j) => { side[q * 2 + j] = v; });
      index.push(q, q + 1, q + 2, q, q + 2, q + 3);
    }
    this.geometry.setAttribute('position', new THREE.BufferAttribute(this.position, 3).setUsage(THREE.DynamicDrawUsage));
    this.geometry.setAttribute('aGlow', new THREE.BufferAttribute(this.colour, 4).setUsage(THREE.DynamicDrawUsage));
    this.geometry.setAttribute('aSide', new THREE.BufferAttribute(side, 2));
    this.geometry.setIndex(index);
    // Full strength in clear view, plus a faint pass through buildings so routes stay readable.
    for (const [gain, depthTest] of [[1, true], [0.16, false]] as const) {
      const m = new THREE.Mesh(this.geometry, new THREE.ShaderMaterial({
        ...shaders.glow, uniforms: { uGain: { value: gain } }, side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, depthTest,
      }));
      m.frustumCulled = false;
      m.renderOrder = 6;
      this.group.add(m);
    }
    this.group.add(this.bodies);
  }

  /** Position at a service time (seconds since midnight), or null when not running inside the city limits. */
  private at(i: number, time: number, out: THREE.Vector3): THREE.Vector3 | null {
    const { start, step, samples, scale } = this.meta;
    const f = (time - start) / step;
    if (f < 0 || f > samples - 1) return null;
    const k = Math.min(samples - 2, Math.floor(f));
    const o = (i * samples + k) * 2;
    const t = this.track;
    if (t[o] === HIDDEN || t[o + 2] === HIDDEN) return null;
    const u = f - k;
    return out.set((t[o] + (t[o + 2] - t[o]) * u) * scale, 4, -(t[o + 1] + (t[o + 3] - t[o + 1]) * u) * scale);
  }

  update(time: number, camera: THREE.Camera) {
    const p = Array.from({ length: TRAIL }, () => new THREE.Vector3());
    const dir = new THREE.Vector3();
    const side = new THREE.Vector3();
    const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
    const up = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1);
    const o = new THREE.Object3D();
    this.visible = 0;
    const put = (v: number, base: THREE.Vector3, a: THREE.Vector3, ka: number, b: THREE.Vector3 | null, kb: number, c: THREE.Color, s: number) => {
      this.position[v * 3] = base.x + a.x * ka + (b ? b.x * kb : 0);
      this.position[v * 3 + 1] = base.y + a.y * ka + (b ? b.y * kb : 0);
      this.position[v * 3 + 2] = base.z + a.z * ka + (b ? b.z * kb : 0);
      this.colour.set([c.r, c.g, c.b, s], v * 4);
    };
    this.meta.rail.forEach((rail, i) => {
      const s = i * (TRAIL * 2 + 4);
      const c = rail ? RAIL : BUS;
      let n = 0;
      while (n < TRAIL && this.at(i, time - n * TRAIL_STEP, p[n])) n++;
      const on = n > 0;
      if (on) this.visible++;
      for (let k = n; k < TRAIL; k++) p[k].copy(on ? p[n - 1] : p[k].set(0, -500, 0));

      const dist = p[0].distanceTo(camera.position);
      const haze = Math.exp(-dist / (1.36 * shaders.shared.uHaze.value));
      for (let k = 0; k < TRAIL; k++) {
        dir.copy(p[Math.max(0, k - 1)]).sub(p[Math.min(TRAIL - 1, k + 1)]);
        side.copy(p[k]).sub(camera.position).cross(dir);
        if (side.lengthSq() < 1e-6) side.set(0, 0, 0); else side.normalize();
        const w = Math.max(rail ? 7 : 5.5, dist * (dist > 6000 ? 0.0028 + 10.2 / dist : 0.0045)) * (1 - (0.55 * k) / TRAIL);
        const g = on ? haze * 1.05 * (1 - k / (TRAIL - 1)) ** 1.6 : 0;
        put(s + k * 2, p[k], side, -w, null, 0, c, g);
        put(s + k * 2 + 1, p[k], side, w, null, 0, c, g);
      }
      const h = Math.max(rail ? 26 : 20, Math.min(dist, 6000) * 0.015 + Math.max(0, dist - 6000) * 0.007);
      const q = s + TRAIL * 2;
      [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(([x, y], j) => put(q + j, p[0], right, x * h, up, y * h, c, on ? 1.25 * haze : 0));

      // Heading from a longer baseline, so a vehicle waiting at a stop keeps facing its route.
      let back = 1;
      while (back < TRAIL - 1 && p[0].distanceTo(p[back]) < 4) back++;
      dir.copy(p[0]).sub(p[back]);
      o.position.copy(p[0]).setY(2.2);
      o.rotation.set(0, Math.atan2(-dir.z, dir.x), 0);
      o.scale.set(rail ? 48 : 13, 3.6, rail ? 3.4 : 3).multiplyScalar(on ? 1 : 0);
      o.updateMatrix();
      this.bodies.setMatrixAt(i, o.matrix);
    });
    this.bodies.instanceMatrix.needsUpdate = true;
    this.geometry.attributes.position.needsUpdate = true;
    this.geometry.attributes.aGlow.needsUpdate = true;
  }
}
