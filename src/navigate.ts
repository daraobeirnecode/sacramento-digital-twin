import * as THREE from 'three';

/** A camera looking at ground point (x, z) from `distance` metres. Heading 0 is north; tilt 0 is straight down. Radians. */
export interface View { x: number; z: number; heading: number; tilt: number; distance: number }

const MAX_TILT = THREE.MathUtils.degToRad(84);
const MIN_UP = 3; // metres above ground
const MAX_UP = 60000;
const REACH = 12; // a ray near the horizon stops at this many times the camera height
const clamp = THREE.MathUtils.clamp;
const turnTo = (from: number, to: number) => from + THREE.MathUtils.euclideanModulo(to - from + Math.PI, 2 * Math.PI) - Math.PI;

/**
 * Ground-anchored navigation in the manner of ArcGIS SceneView. Left-drag pans with the grabbed point under the cursor,
 * right-drag or Ctrl+left-drag orbits the point under the cursor, the wheel zooms towards the cursor.
 * One finger pans, two fingers pinch and twist, or tilt when both move up or down together.
 */
export class Navigator {
  enabled = false;
  heading = 0;
  tilt = 0;
  private pos: THREE.Vector3;
  private pointers = new Map<number, { x: number; y: number }>();
  private drag: { kind: 'pan' | 'orbit'; at: THREE.Vector3 } | null = null;
  private two: { d: number; a: number; mx: number; my: number; ax: number; ay: number; bx: number; by: number; kind: 'pinch' | 'tilt' | null } | null = null;
  private slide = new THREE.Vector3(); // pan still to be done
  private glide = new THREE.Vector3(); // m/s after letting go
  private zoom = { left: 0, at: new THREE.Vector3() };
  private spin = { heading: 0, tilt: 0, at: new THREE.Vector3() };
  private keys = new Set<string>();
  private flight: { path: (s: number) => View; t: number; seconds: number; done: () => void } | null = null;
  private moved = { at: 0, from: new THREE.Vector3() };
  home: () => View = () => ({ x: 0, z: 0, heading: 0, tilt: 0.6, distance: 30000 });
  onKey: (code: 'home' | 'search' | 'escape') => void = () => {};

  constructor(private camera: THREE.PerspectiveCamera, private dom: HTMLElement, private bounds: THREE.Box2) {
    this.pos = camera.position;
    dom.addEventListener('contextmenu', (e) => e.preventDefault());
    dom.addEventListener('pointerdown', (e) => this.down(e));
    dom.addEventListener('pointermove', (e) => this.move(e));
    for (const k of ['pointerup', 'pointercancel'] as const) dom.addEventListener(k, (e) => this.up(e));
    dom.addEventListener('wheel', (e) => this.wheel(e), { passive: false });
    addEventListener('keydown', (e) => this.key(e));
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => this.keys.clear());
  }

  // ------------------------------------------------------------ geometry

  private ray(clientX: number, clientY: number) {
    const r = this.dom.getBoundingClientRect();
    this.camera.updateMatrixWorld();
    return new THREE.Vector3(((clientX - r.left) / r.width) * 2 - 1, 1 - ((clientY - r.top) / r.height) * 2, 0.5).unproject(this.camera).sub(this.pos).normalize();
  }
  /** Ground point under a screen position. Above the horizon it is the far end of the reach in that direction. */
  ground(clientX: number, clientY: number) {
    const d = this.ray(clientX, clientY), flat = Math.hypot(d.x, d.z) || 1e-6;
    const reach = Math.min(d.y < 0 ? (-this.pos.y / d.y) * flat : Infinity, Math.max(this.pos.y * REACH, 300));
    return new THREE.Vector3(this.pos.x + (d.x / flat) * reach, 0, this.pos.z + (d.z / flat) * reach);
  }
  centre() {
    const far = this.pos.y * Math.tan(this.tilt);
    return new THREE.Vector3(this.pos.x + Math.sin(this.heading) * far, 0, this.pos.z - Math.cos(this.heading) * far);
  }
  get view(): View { const c = this.centre(); return { x: c.x, z: c.z, heading: this.heading, tilt: this.tilt, distance: c.distanceTo(this.pos) }; }
  set view(v: View) {
    this.heading = v.heading;
    this.tilt = clamp(v.tilt, 0, MAX_TILT);
    this.pos.set(v.x - Math.sin(v.heading) * Math.sin(this.tilt) * v.distance, Math.cos(this.tilt) * v.distance, v.z + Math.cos(v.heading) * Math.sin(this.tilt) * v.distance);
    this.place();
  }
  /** Last word on every movement: never underground, never lost far from the city. */
  private place() {
    this.pos.y = clamp(this.pos.y, MIN_UP, MAX_UP);
    this.tilt = clamp(this.tilt, 0, MAX_TILT);
    const c = this.centre(), b = this.bounds;
    this.pos.x += clamp(c.x, b.min.x, b.max.x) - c.x;
    this.pos.z += clamp(c.z, b.min.y, b.max.y) - c.z;
    this.camera.rotation.set(this.tilt - Math.PI / 2, -this.heading, 0, 'YXZ');
    this.camera.updateMatrixWorld();
  }
  /** Turn the camera and its position around a fixed point, so the point keeps its place on screen. */
  private around(at: THREE.Vector3, dHeading: number, dTilt: number) {
    const start = this.pos.clone().sub(at);
    start.applyAxisAngle(new THREE.Vector3(0, 1, 0), -dHeading);
    this.heading += dHeading;
    const right = new THREE.Vector3(Math.cos(this.heading), 0, Math.sin(this.heading));
    const floor = Math.min(this.pos.y, Math.max(MIN_UP, 0.02 * start.length()));
    let step = clamp(this.tilt + dTilt, 0, MAX_TILT) - this.tilt;
    // The point may be off centre, so the camera can reach the ground before the tilt limit does.
    for (let k = 0; k < 12 && start.clone().applyAxisAngle(right, step).y < floor; k++) step = k === 11 ? 0 : step / 2;
    this.tilt += step;
    this.pos.copy(start.applyAxisAngle(right, step)).add(at);
    this.place();
  }
  private scale(at: THREE.Vector3, factor: number) {
    const v = this.pos.clone().sub(at), up = clamp(v.y * factor, MIN_UP, MAX_UP);
    this.pos.copy(at).addScaledVector(v, up / v.y);
    this.place();
    return up === v.y * factor;
  }

  // ------------------------------------------------------------ input

  private stop() {
    const f = this.flight;
    this.flight = null;
    f?.done();
    this.glide.set(0, 0, 0); this.slide.set(0, 0, 0);
    this.zoom.left = 0; this.spin.heading = this.spin.tilt = 0;
  }
  private down(e: PointerEvent) {
    if (!this.enabled) return;
    try { this.dom.setPointerCapture(e.pointerId); } catch { /* synthetic pointers cannot be captured */ }
    this.stop();
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (this.pointers.size === 2) { this.drag = null; this.startTwo(); return; }
    if (this.pointers.size > 2) return;
    const orbit = e.pointerType !== 'touch' && (e.button === 2 || (e.button === 0 && e.ctrlKey));
    if (e.button !== 0 && !orbit) return;
    this.drag = { kind: orbit ? 'orbit' : 'pan', at: this.ground(e.clientX, e.clientY) };
    this.moved = { at: performance.now(), from: this.pos.clone() };
  }
  private startTwo() {
    const [a, b] = [...this.pointers.values()];
    this.two = { d: Math.hypot(b.x - a.x, b.y - a.y), a: Math.atan2(b.y - a.y, b.x - a.x), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, ax: a.x, ay: a.y, bx: b.x, by: b.y, kind: null };
  }
  private move(e: PointerEvent) {
    const p = this.pointers.get(e.pointerId);
    if (!this.enabled || !p) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    p.x = e.clientX; p.y = e.clientY;
    if (this.two && this.pointers.size === 2) this.moveTwo();
    else if (this.drag?.kind === 'pan') {
      const to = this.ground(e.clientX, e.clientY);
      this.pos.add(new THREE.Vector3(this.drag.at.x - to.x, 0, this.drag.at.z - to.z));
      this.place();
      const now = performance.now(), dt = now - this.moved.at;
      if (dt > 12) {
        this.glide.lerp(this.pos.clone().sub(this.moved.from).multiplyScalar(1000 / dt), 0.6);
        this.moved = { at: now, from: this.pos.clone() };
      }
    } else if (this.drag) {
      this.spin.at.copy(this.drag.at);
      this.spin.heading += dx * 0.0055;
      this.spin.tilt -= dy * 0.0045;
    }
  }
  private moveTwo() {
    const t = this.two!, [a, b] = [...this.pointers.values()];
    const d = Math.hypot(b.x - a.x, b.y - a.y), angle = Math.atan2(b.y - a.y, b.x - a.x), mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
    if (!t.kind) {
      const ay = a.y - t.ay, by = b.y - t.by, spread = Math.abs(d - t.d), side = Math.max(Math.abs(a.x - t.ax), Math.abs(b.x - t.bx));
      if (Math.max(Math.abs(ay), Math.abs(by), spread, side) < 9) return;
      // Both fingers the same way up or down, the gap between them unchanged: a tilt.
      t.kind = ay * by > 0 && Math.min(Math.abs(ay), Math.abs(by)) > 4 && spread < 0.7 * Math.abs(ay + by) / 2 && side < Math.abs(ay + by) / 2 ? 'tilt' : 'pinch';
    }
    if (t.kind === 'tilt') this.around(this.centre(), 0, -(my - t.my) * 0.006);
    else {
      const grab = this.ground(t.mx, t.my);
      if (d > 10 && t.d > 10) this.scale(grab, clamp(t.d / d, 0.5, 2));
      this.around(grab, -turnTo(0, angle - t.a), 0);
      const to = this.ground(mx, my);
      this.pos.x += grab.x - to.x; this.pos.z += grab.z - to.z;
      this.place();
    }
    Object.assign(t, { d, a: angle, mx, my });
  }
  private up(e: PointerEvent) {
    if (!this.pointers.delete(e.pointerId)) return;
    if (this.two) {
      this.two = null;
      // The finger that is left carries on panning from where it is.
      const [rest] = [...this.pointers.values()];
      if (rest) { this.drag = { kind: 'pan', at: this.ground(rest.x, rest.y) }; this.moved = { at: performance.now(), from: this.pos.clone() }; this.glide.set(0, 0, 0); }
      return;
    }
    if (this.drag?.kind !== 'pan' || performance.now() - this.moved.at > 60) this.glide.set(0, 0, 0);
    this.drag = null;
  }
  private wheel(e: WheelEvent) {
    if (!this.enabled) return;
    e.preventDefault();
    if (this.flight) this.stop();
    const lines = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 300 : 1;
    this.zoomBy(Math.exp(clamp(e.deltaY * lines, -300, 300) * 0.0022), this.ground(e.clientX, e.clientY));
  }
  /** Smooth zoom that keeps `at` where it is on screen. Factor below 1 moves closer. */
  zoomBy(factor: number, at = this.centre()) {
    if (this.flight) this.stop();
    this.zoom.left = clamp(this.zoom.left + Math.log(factor), -3, 3);
    this.zoom.at.copy(at);
  }
  private key(e: KeyboardEvent) {
    const el = e.target as HTMLElement;
    if (e.key === 'Escape') { this.onKey('escape'); return; }
    if (!this.enabled || e.altKey || e.metaKey || e.ctrlKey || el.closest?.('input, select, textarea')) return;
    if (e.key === '/') { e.preventDefault(); this.onKey('search'); return; }
    if (e.code === 'KeyH') { this.onKey('home'); return; }
    if (e.code === 'KeyN') { this.north(); return; }
    const code = e.key === '+' || e.key === '=' ? 'Equal' : e.key === '-' || e.key === '_' ? 'Minus' : e.code;
    if (!/^(Arrow(Up|Down|Left|Right)|Key[WASDQERF]|Equal|Minus|Numpad(Add|Subtract))$/.test(code)) return;
    e.preventDefault();
    if (this.flight) this.stop();
    if (!e.repeat) this.press(code, 0.12); // a short tap still moves a visible step
    this.keys.add(e.code);
    this.codes.set(e.code, code);
  }
  private codes = new Map<string, string>();
  private press(code: string, s: number) {
    const step = this.view.distance * 0.9 * s, sin = Math.sin(this.heading), cos = Math.cos(this.heading);
    const go = (ahead: number, right: number) => this.slide.add(new THREE.Vector3((sin * ahead + cos * right) * step, 0, (-cos * ahead + sin * right) * step));
    const turn = (h: number, t: number) => { this.spin.at.copy(this.centre()); this.spin.heading += h * s; this.spin.tilt += t * s; };
    switch (code) {
      case 'ArrowUp': case 'KeyW': go(1, 0); break;
      case 'ArrowDown': case 'KeyS': go(-1, 0); break;
      case 'ArrowLeft': case 'KeyA': go(0, -1); break;
      case 'ArrowRight': case 'KeyD': go(0, 1); break;
      case 'KeyQ': turn(-1.2, 0); break;
      case 'KeyE': turn(1.2, 0); break;
      case 'KeyR': turn(0, 0.8); break;
      case 'KeyF': turn(0, -0.8); break;
      case 'Equal': case 'NumpadAdd': this.zoomBy(Math.exp(-1.6 * s)); break;
      case 'Minus': case 'NumpadSubtract': this.zoomBy(Math.exp(1.6 * s)); break;
    }
  }

  // ------------------------------------------------------------ flights

  /** Resolves on arrival, or at once if the user takes over. */
  goTo(to: View, seconds?: number): Promise<void> {
    this.stop();
    const from = this.view, path = flight(from, { ...to, heading: turnTo(from.heading, to.heading) });
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) { this.view = to; return Promise.resolve(); }
    return new Promise((done) => { this.flight = { path: path.at, t: 0, seconds: seconds ?? clamp(0.9 + path.length * 0.55, 1.2, 4.5), done }; });
  }
  north() { return this.goTo({ ...this.view, heading: 0 }, 0.8); }
  get moving() { return !!this.flight || this.pointers.size > 0 || this.keys.size > 0 || Math.abs(this.zoom.left) > 1e-3 || this.glide.lengthSq() > 1 || Math.abs(this.spin.heading) + Math.abs(this.spin.tilt) > 1e-3; }

  update(dt: number) {
    if (this.flight) {
      const f = this.flight;
      f.t = Math.min(1, f.t + dt / f.seconds);
      const e = f.t < 0.5 ? 4 * f.t ** 3 : 1 - (-2 * f.t + 2) ** 3 / 2;
      this.view = f.path(e);
      if (f.t === 1) { this.flight = null; f.done(); }
      return;
    }
    for (const k of this.keys) this.press(this.codes.get(k)!, dt);
    const part = 1 - Math.exp(-dt * 14);
    if (this.slide.lengthSq() > 1e-4) {
      const s = this.slide.clone().multiplyScalar(part);
      this.slide.sub(s);
      this.pos.add(s);
    }
    if (!this.pointers.size && this.glide.lengthSq() > 1e-4) {
      this.pos.addScaledVector(this.glide, dt);
      this.glide.multiplyScalar(Math.exp(-dt * 5));
    }
    if (Math.abs(this.zoom.left) > 1e-4) {
      const z = this.zoom.left * part;
      this.zoom.left -= z;
      if (!this.scale(this.zoom.at, Math.exp(z))) this.zoom.left = 0;
    }
    if (Math.abs(this.spin.heading) + Math.abs(this.spin.tilt) > 1e-5) {
      const h = this.spin.heading * part, t = this.spin.tilt * part;
      this.spin.heading -= h; this.spin.tilt -= t;
      this.around(this.spin.at, h, t);
    }
    this.place();
  }
}

/** Zoom out, travel, zoom in along the smooth path of van Wijk and Nuij (2003), so long flights keep a steady apparent speed. */
function flight(a: View, b: View) {
  const rho = 1.25, dx = b.x - a.x, dz = b.z - a.z, d = Math.hypot(dx, dz), w0 = a.distance, w1 = b.distance;
  let length: number, along: (s: number) => [number, number];
  if (d < 1e-3 * Math.min(w0, w1)) {
    length = Math.abs(Math.log(w1 / w0)) / rho;
    along = (s) => [s, w0 * (w1 / w0) ** s];
  } else {
    const r = (i: 0 | 1) => { const q = (w1 * w1 - w0 * w0 + (i ? -1 : 1) * rho ** 4 * d * d) / (2 * (i ? w1 : w0) * rho * rho * d); return Math.log(Math.sqrt(q * q + 1) - q); };
    const r0 = r(0), r1 = r(1);
    length = (r1 - r0) / rho;
    along = (s) => {
      const k = rho * s * length + r0;
      return [(w0 / (rho * rho * d)) * (Math.cosh(r0) * Math.tanh(k) - Math.sinh(r0)), (w0 * Math.cosh(r0)) / Math.cosh(k)];
    };
  }
  const mix = THREE.MathUtils.lerp;
  return { length, at: (s: number): View => {
    if (s >= 1) return b;
    const [u, w] = along(s);
    return { x: a.x + dx * u, z: a.z + dz * u, distance: w, heading: mix(a.heading, b.heading, s), tilt: mix(a.tilt, b.tilt, s) };
  } };
}

/** The view that just holds every given ground point, with margins as shares of the frame (left, right, top, bottom). */
export function fit(points: [number, number][], tilt: number, camera: THREE.PerspectiveCamera, margin: [number, number, number, number]): View {
  const ty = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)), tx = ty * camera.aspect;
  const x0 = -1 + 2 * margin[0], x1 = 1 - 2 * margin[1], y0 = -1 + 2 * margin[3], y1 = 1 - 2 * margin[2];
  const xs = points.map((p) => p[0]), zs = points.map((p) => p[1]);
  const v: View = { x: (Math.min(...xs) + Math.max(...xs)) / 2, z: (Math.min(...zs) + Math.max(...zs)) / 2, heading: 0, tilt, distance: 40000 };
  for (let k = 0; k < 40; k++) {
    let l = Infinity, r = -Infinity, b = Infinity, t = -Infinity;
    for (const [x, z] of points) {
      const ahead = -(z - v.z), depth = v.distance + ahead * Math.sin(tilt);
      const sx = (x - v.x) / (depth * tx), sy = (ahead * Math.cos(tilt)) / (depth * ty);
      l = Math.min(l, sx); r = Math.max(r, sx); b = Math.min(b, sy); t = Math.max(t, sy);
    }
    v.x += ((l + r) / 2 - (x0 + x1) / 2) * v.distance * tx * 0.7;
    v.z -= (((b + t) / 2 - (y0 + y1) / 2) * v.distance * ty * 0.7) / Math.cos(tilt);
    v.distance *= 1 + 0.7 * (Math.max((r - l) / (x1 - x0), (t - b) / (y1 - y0)) - 1);
  }
  return v;
}
