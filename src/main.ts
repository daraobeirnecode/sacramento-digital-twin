import '@fontsource/barlow/500.css';
import '@fontsource/barlow/600.css';
import '@fontsource/barlow-condensed/500.css';
import '@fontsource/barlow-condensed/600.css';
import './style.css';
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { buildCity, mainRoads, WATER_Y } from './city';
import { Calls311 } from './calls311';
import { loadCalls, loadOverview } from './data';
import { cards, treeLegend } from './explore';
import { hud } from './hud';
import { type LayerName, layerPanel, type Switches } from './layers';
import { fit, Navigator, type View } from './navigate';
import { finish, shared } from './shaders';
import { Streetlights } from './streetlights';
import { LAYER, type Reach, Tiles } from './tiles';
import { callsCaption, callsWave, clockText, DURATION, placeCamera, serviceTime } from './timeline';
import { Transit } from './transit';
import { Trees } from './trees';

interface Film {
  duration: number;
  gpu: string;
  /** Draw the frame for time t, resolving once the browser has presented it. */
  renderAt(t: number): Promise<{ vehicles: number; trees: number; labels: { name: string; x: number; y: number; opacity: number }[] }>;
}
/** Live navigation, for tests and the recorder. */
interface App {
  gpu: string;
  readonly view: View & { up: number; moving: boolean };
  readonly tiles: Tiles['stats'];
  readonly quality: { pixelRatio: number; detailed: number; trees: number; calls: number; triangles: number };
  /** Screen position of the nearest tree to a ground point that a click there would select. */
  findTree(clientX: number, clientY: number): { x: number; y: number; name: string } | null;
  /** The same for a street light, and for the busiest 311 column in plain view with at least so many kinds of call. */
  findLight(clientX: number, clientY: number): { x: number; y: number; id: string } | null;
  findHex(kinds?: number): { x: number; y: number; total: number } | null;
  readonly layers: Switches;
  /** Lights in drawn tiles, poles drawn, and the state of the 311 columns. */
  readonly twin: { lights: number; poles: number; calls: { window: string; category: number; total: number } | null };
  jump(v: View): void;
  ground(clientX: number, clientY: number): { x: number; z: number };
  screen(x: number, z: number): { x: number; y: number };
  /** Draws frames as fast as possible, waiting for the GPU after each, and returns milliseconds per frame. */
  cost(frames: number): number[];
  /** With ?step only: move the clock by dt seconds and draw. */
  step?(dt: number): Promise<void>;
}
declare global { interface Window { film?: Film; app?: App } }

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const params = new URLSearchParams(location.search);
const headless = params.has('render');
const stepped = params.has('step');
const small = !stepped && (matchMedia('(pointer: coarse)').matches || Math.min(screen.width, screen.height) < 700);
/** How far detail reaches, in metres. Phones hold fewer tiles. */
const REACH: Record<'film' | 'desktop' | 'mobile', Reach & { trees: number; poles: number }> = {
  film: { full: 3000, lo: 7000, keepFull: 999, keepLo: 999, trees: 4500, poles: 1500 },
  desktop: { full: 2400, lo: 7000, keepFull: 30, keepLo: 90, trees: 1000, poles: 800 },
  mobile: { full: 1100, lo: 3800, keepFull: 10, keepLo: 36, trees: 420, poles: 400 },
};
if (headless) document.body.classList.add('render');

async function start() {
  const [data] = await Promise.all([
    loadOverview(),
    ...['500 20px Barlow', '600 20px Barlow', '500 20px "Barlow Condensed"', '600 20px "Barlow Condensed"'].map((f) => document.fonts.load(f)),
  ]);

  const stage = $('stage');
  const renderer = new THREE.WebGLRenderer({ canvas: $<HTMLCanvasElement>('view'), powerPreference: 'high-performance', preserveDrawingBuffer: headless });
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.2;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(46, 9 / 16, 5, 60000);
  camera.layers.enable(LAYER.plain);
  camera.layers.enable(LAYER.tall);
  const live = small ? REACH.mobile : REACH.desktop;
  const roads = mainRoads(data.base);
  const trees = new Trees(data.treeMeta);
  const { dbh, archetypes, species } = data.treeMeta;
  const lights = new Streetlights(data.lightMeta, data.streetlights, (headless ? REACH.film : live).poles);
  const tiles = new Tiles(data.manifest, trees, lights, { waterY: WATER_Y, meta: { dbh, archetypes, species }, lights: { lamps: data.lightMeta.lamps, poles: data.lightMeta.poles }, lamps: Streetlights.exposure(data.lightMeta, data.streetlights) }, headless ? REACH.film : live, 6);
  const city = buildCity(data, roads, tiles);
  const transit = new Transit(data.meta, data.track);
  for (const o of transit.group.children) o.layers.set(LAYER.tall);
  scene.add(city.group, transit.group, trees.group, lights.group);

  const filmCalls = $('film-calls'), filmLegend = $('legend');
  // Layers. The film always shows all of them and brings the 311 columns in by its own clock.
  const chosen: Switches = { buildings: true, trees: true, transit: true, lights: true, calls: false };
  let calls: Calls311 | null = null, coming: Promise<void> | null = null;
  const needCalls = () => (coming ??= loadCalls().then((d) => { calls = new Calls311(d); scene.add(calls.group); }).catch((e: unknown) => { coming = null; throw e; }));
  const applyLayers = () => {
    const s: Switches = explore ? chosen : { buildings: true, trees: true, transit: true, lights: true, calls: true };
    Object.assign(tiles.on, { buildings: s.buildings, trees: s.trees, lights: s.lights });
    city.show(s.buildings, s.trees);
    trees.group.visible = s.trees;
    transit.group.visible = s.transit;
    lights.group.visible = s.lights;
    shared.uLamps.value = s.lights ? 1 : 0;
    if (calls) { calls.group.visible = s.calls; if (!explore) { calls.choose(-1); filmCalls.style.opacity = '0'; } }
  };


  const composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: small ? 2 : 4 }));
  const grade = new ShaderPass(finish);
  composer.addPass(new RenderPass(scene, camera));
  composer.addPass(new UnrealBloomPass(new THREE.Vector2(1, 1), 0.42, 0.55, 0.62));
  composer.addPass(new OutputPass());
  composer.addPass(grade);

  const date = new Date(`${data.stats.transit.service_date}T12:00:00Z`)
    .toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  $('subtitle').textContent = `Blue hour, scheduled transit for ${date}`;

  const marks = data.stats.landmarks.map((l) => {
    const el = document.createElement('div');
    el.className = 'mark';
    el.append(Object.assign(document.createElement('b'), { textContent: l.name }), document.createElement('i'));
    $('labels').append(el);
    return { el, name: l.name, p: new THREE.Vector3(l.x, l.top_m + 3, -l.y) };
  });

  let explore = !headless && params.get('mode') !== 'film';
  document.body.classList.toggle('explore', explore);
  let width = 0;
  let height = 0;
  let sharpness = 1; // lowered while frames are slow
  const resize = () => {
    width = stage.clientWidth;
    height = stage.clientHeight;
    renderer.setPixelRatio(headless ? 1 : Math.min(devicePixelRatio, small ? 1.75 : 2) * sharpness);
    renderer.setSize(width, height, false);
    composer.setPixelRatio(renderer.getPixelRatio());
    composer.setSize(width, height);
    if (headless) city.setMirror(1080, 1920);
    else city.setMirror(width * (explore ? 0.5 : 1), height * (explore ? 0.5 : 1));
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  };

  const v = new THREE.Vector3();
  const drawLabels = () => marks.map(({ el, name, p }) => {
    v.copy(p).project(camera);
    const x = (v.x * 0.5 + 0.5) * width;
    const y = (0.5 - v.y * 0.5) * height;
    const film = !explore;
    // Fade near the frame edge, and before a label could reach the title or the credits.
    const pad = film ? 0.15 : 0.04;
    const inside = Math.min(x / width - pad, 1 - pad - x / width) / 0.06;
    const clear = film ? Math.min((y / height - 0.29) / 0.03, (0.86 - y / height) / 0.03) : 1;
    // The three stand 1.3 km apart: from far away the names would sit on top of each other.
    const close = film ? 1 : (5200 - camera.position.distanceTo(p)) / 900;
    const opacity = v.z < 1 ? Math.min(1, Math.max(0, Math.min(inside, clear, close))) : 0;
    el.style.transform = `translate(${x.toFixed(2)}px, ${y.toFixed(2)}px)`;
    el.style.opacity = opacity.toFixed(3);
    return { name, x, y, opacity };
  });

  const draw = (t: number, dt = 0) => {
    const film = !explore, up = camera.position.y;
    // The near plane follows the height, which keeps depth precise from street level to the whole city.
    camera.near = film ? 5 : THREE.MathUtils.clamp((up - 130) * 0.4, 1, 3000);
    camera.far = film ? 60000 : Math.max(30000, up * 9);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    shared.uNear.value = headless ? REACH.film.trees : live.trees;
    city.update(t, camera, (height * renderer.getPixelRatio()) / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))), film);
    tiles.update(camera, headless);
    transit.update(serviceTime(t), camera);
    trees.update(camera);
    lights.update(camera);
    calls?.update(camera, dt, film ? callsWave(t) : undefined);
    if (film) { const o = callsCaption(t); filmCalls.style.opacity = o.toFixed(3); filmLegend.style.transform = `translateX(${((1 - o) * 14.5).toFixed(2)}cqw)`; }
    grade.uniforms.uSeed.value = (Math.round(t * 30) * 7.13) % 100;
    composer.render();
    $('clock').textContent = clockText(t);
    return { vehicles: transit.visible, trees: trees.visible, labels: drawLabels() };
  };

  resize();
  const gl = renderer.getContext();
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  const gpu = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : 'unknown';
  const presented = () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));

  if (headless) {
    await needCalls();
    calls!.set('90d', -1, true);
    applyLayers();
    // Everything the film will see is loaded first, so each frame depends only on its own time.
    for (let k = 0; k <= 10; k++) {
      placeCamera(camera, (k / 10) * DURATION);
      camera.updateMatrixWorld();
      for (;;) { tiles.update(camera, true); if (tiles.settled) break; await new Promise((ok) => setTimeout(ok, 10)); }
    }
    window.film = {
      duration: DURATION, gpu,
      async renderAt(t) {
        placeCamera(camera, t);
        const state = draw(t);
        await presented();
        return state;
      },
    };
    return;
  }

  // Browser mode: explore freely, or play the film. The same clock runs in both.
  const canvas = renderer.domElement;
  const rings = data.city.limits.map((r) => r.reduce<[number, number][]>((p, v, i) => { if (i % 2) p[p.length - 1][1] = -v / 10; else p.push([v / 10, 0]); return p; }, []));
  const outline = rings.flat();
  const box = new THREE.Box2().setFromPoints(outline.map(([x, z]) => new THREE.Vector2(x, z))).expandByScalar(3000);
  const nav = new Navigator(camera, canvas, box);
  nav.home = () => {
    const wide = width / height > 1, low = layers.height() / height; // clear of the 311 bar
    return fit(outline, THREE.MathUtils.degToRad(wide ? 40 : 30), camera, wide ? [0.05, 0.05, 0.06, 0.06 + low] : [0.05, 0.05, 78 / height + 0.02, 0.06 + low]);
  };
  treeLegend(trees, data.treeMeta);
  const layers = layerPanel(data.stats, chosen, (key: LayerName) => {
    const a = nav.view, b = nav.home(), whole = Math.hypot(a.x - b.x, a.z - b.z) < 50 && Math.abs(a.distance / b.distance - 1) < 0.01;
    // The whole city stays in view when the 311 bar takes or gives back its strip of the screen.
    const refit = () => { if (whole) void nav.goTo(nav.home(), 0.8); };
    chosen[key] = !chosen[key];
    applyLayers();
    layers.update();
    panel.refresh();
    refit();
    if (key !== 'calls' || !chosen.calls || calls) return;
    needCalls().then(() => { layers.setCalls(calls!); applyLayers(); refit(); }).catch((e: unknown) => { layers.failed(); console.error(e); });
  }, (w, category) => { calls!.set(w, category); layers.update(); panel.refresh(); });
  const panel = cards({ trees, lights, calls: () => calls, walls: () => tiles.walls(), camera, canvas, bottom: () => layers.height() });
  layers.update();

  const pin = document.createElement('div');
  pin.className = 'mark place';
  pin.append(document.createElement('b'), document.createElement('i'));
  pin.hidden = true;
  $('labels').append(pin);
  const pinned = new THREE.Vector3();
  const setPin = (p: { name: string; x: number; z: number } | null) => {
    // Landmarks already carry their own name.
    pin.hidden = !p || data.stats.landmarks.some((l) => l.name === p.name);
    if (p) { pin.firstChild!.textContent = p.name; pinned.set(p.x, 12, p.z); }
    panel.close();
  };
  const buttons = hud(nav, data.city, data.stats.landmarks, data.stats.origin_utm, setPin, () => { setPin(null); });

  let t = 0;
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let playing = !still;
  const scrub = $<HTMLInputElement>('scrub');
  const play = $('play');
  const mode = $('mode');
  const showPlay = () => { play.textContent = playing ? 'Pause' : 'Play'; };
  showPlay();
  play.onclick = () => { playing = !playing; showPlay(); };
  scrub.oninput = () => { t = Number(scrub.value); playing = false; showPlay(); };
  let kept: View | null = null;
  const showMode = () => {
    document.body.classList.toggle('explore', explore);
    nav.enabled = explore;
    panel.setActive(explore);
    mode.textContent = explore ? 'Film' : 'Explore';
    applyLayers();
    if (!explore) {
      const had = calls;
      needCalls().then(() => { if (!had) layers.setCalls(calls!); applyLayers(); }).catch((e: unknown) => console.error(e));
    }
    resize();
    if (explore) nav.view = kept ?? nav.home();
  };
  mode.onclick = () => {
    if (explore) kept = nav.view;
    explore = !explore;
    showMode();
  };
  showMode();
  addEventListener('keydown', (e) => {
    if (e.code === 'Space' && !(e.target as HTMLElement).closest('button, input, summary')) { e.preventDefault(); play.click(); }
  });
  let atHome = explore;
  new ResizeObserver(() => { resize(); if (explore && atHome) nav.view = nav.home(); }).observe(stage);
  for (const k of ['pointerdown', 'wheel', 'keydown'] as const) addEventListener(k, () => { atHome = false; }, { passive: true });

  const frame = (dt: number) => {
    // Twenty seconds of film are 15 minutes of service. Exploring runs at a quarter of that pace.
    if (playing) t = (t + dt * (explore ? 0.25 : 1)) % DURATION;
    if (explore) nav.update(dt); else placeCamera(camera, t);
    draw(t, dt);
    if (explore) {
      panel.follow(width, height);
      buttons.update();
      if (!pin.hidden) {
        v.copy(pinned).project(camera);
        pin.style.transform = `translate(${((v.x * 0.5 + 0.5) * width).toFixed(1)}px, ${((0.5 - v.y * 0.5) * height).toFixed(1)}px)`;
        pin.style.visibility = v.z < 1 ? 'visible' : 'hidden';
      }
    }
    scrub.value = String(t);
    $('time').textContent = clockText(t).replace(' PST', '');
  };

  const pixel = new Uint8Array(4);
  window.app = {
    gpu,
    get view() { return { ...nav.view, up: camera.position.y, moving: nav.moving }; },
    get tiles() { return tiles.stats; },
    get quality() { return { pixelRatio: renderer.getPixelRatio(), detailed: trees.visible, trees: trees.loaded, calls: drawn.calls, triangles: drawn.triangles }; },
    findTree(cx, cy) {
      const r = canvas.getBoundingClientRect(), at = nav.ground(cx, cy);
      for (const tree of trees.around(at.x, at.z, 250)) {
        v.copy(tree.position).setY(tree.position.y - tree.height * 0.4).project(camera);
        const x = r.left + (v.x * 0.5 + 0.5) * r.width, y = r.top + (0.5 - v.y * 0.5) * r.height;
        if (Math.abs(v.x) > 0.6 || Math.abs(v.y) > 0.5 || document.elementFromPoint(x, y) !== canvas) continue;
        const hit = panel.at(x, y);
        if (hit?.kind === 'tree' && hit.it.position.equals(tree.position)) return { x, y, name: hit.it.common };
      }
      return null;
    },
    findLight(cx, cy) {
      const r = canvas.getBoundingClientRect(), at = nav.ground(cx, cy);
      for (const l of lights.around(at.x, at.z, 250)) {
        v.copy(l.position).setY(l.position.y * 0.8).project(camera);
        const x = r.left + (v.x * 0.5 + 0.5) * r.width, y = r.top + (0.5 - v.y * 0.5) * r.height;
        if (v.z > 1 || Math.abs(v.x) > 0.7 || Math.abs(v.y) > 0.6 || document.elementFromPoint(x, y) !== canvas) continue;
        const hit = panel.at(x, y);
        if (hit?.kind === 'light' && hit.it.asset === l.asset) return { x, y, id: l.id };
      }
      return null;
    },
    findHex(kinds = 1) {
      if (!calls) return null;
      const r = canvas.getBoundingClientRect();
      for (const i of calls.ranked().slice(0, 400)) {
        calls.anchor(i, camera.position.y, v);
        v.setY(v.y * 0.85).project(camera);
        const x = r.left + (v.x * 0.5 + 0.5) * r.width, y = r.top + (0.5 - v.y * 0.5) * r.height;
        if (v.z > 1 || Math.abs(v.x) > 0.8 || Math.abs(v.y) > 0.8 || document.elementFromPoint(x, y) !== canvas) continue;
        const hit = panel.at(x, y);
        if (hit?.kind === 'hex' && hit.it.index === i && hit.it.rows.length >= kinds) return { x, y, total: hit.it.total };
      }
      return null;
    },
    get layers() { return { ...chosen }; },
    get twin() { return { lights: lights.loaded, poles: lights.poles, calls: calls && { window: calls.window, category: calls.category, total: calls.total() } }; },
    jump(to) { nav.view = to; },
    ground(cx, cy) { const g = nav.ground(cx, cy); return { x: g.x, z: g.z }; },
    screen(x, z) { const r = canvas.getBoundingClientRect(); camera.updateMatrixWorld(); v.set(x, 0, z).project(camera); return { x: r.left + (v.x * 0.5 + 0.5) * r.width, y: r.top + (0.5 - v.y * 0.5) * r.height }; },
    cost(frames) {
      return Array.from({ length: frames }, () => {
        const s = performance.now();
        draw(t);
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel); // waits for the GPU
        return performance.now() - s;
      });
    },
  };
  const drawn = { calls: 0, triangles: 0 };
  renderer.info.autoReset = false;
  const counted = (dt: number) => { renderer.info.reset(); frame(dt); drawn.calls = renderer.info.render.calls; drawn.triangles = renderer.info.render.triangles; };

  if (stepped) {
    window.app.step = async (dt) => { counted(dt); await presented(); };
    counted(0);
    return;
  }
  let last = performance.now(), slow = 0, count = 0;
  renderer.setAnimationLoop((now) => {
    const ms = now - last;
    last = now;
    counted(Math.min(0.1, ms / 1000));
    // Trade sharpness for smoothness on weak graphics hardware. Tab switches and single hitches do not count.
    if (ms < 250) { count++; if (ms > 26) slow++; }
    if (count === 90) {
      if (slow > 45 && sharpness > 0.5) { sharpness = Math.max(0.5, sharpness * 0.8); resize(); }
      count = slow = 0;
    }
  });
}

start().catch((e: unknown) => {
  $('subtitle').textContent = 'The scene could not be loaded.';
  console.error(e);
});
