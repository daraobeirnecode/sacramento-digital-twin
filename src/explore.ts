import * as THREE from 'three';
import { callColour, type Calls311, type HexInfo } from './calls311';
import type { TreeMeta } from './data';
import { LAMP_HEX, type LightInfo, type Streetlights } from './streetlights';
import type { TreeInfo, Trees } from './trees';

const LEAF = { deciduous: 'Deciduous, bare in December', evergreen: 'Evergreen, in leaf', unknown: 'Leaf habit unknown' } as const;
const el = (tag: string, text = '', className = '') => Object.assign(document.createElement(tag), { textContent: text, className });
const number = (n: number) => n.toLocaleString('en-US');
/** A calendar date, whatever the browser's own time zone. */
export const dateText = (iso: string, year = true) => new Date(`${iso.slice(0, 10)}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: year ? 'numeric' : undefined, timeZone: 'UTC' });
export const rangeText = (a: string, b: string) => `${dateText(a, a.slice(0, 4) !== b.slice(0, 4))} to ${dateText(b)}`;

/** The ten tree shapes with their counts, inside the Layers panel. */
export function treeLegend(trees: Trees, meta: TreeMeta) {
  const list = document.getElementById('tree-list')!;
  for (const leaf of ['deciduous', 'evergreen', 'unknown'] as const) {
    const rows = meta.archetypes.map((a, i) => ({ a, i })).filter(({ a }) => a.leaf === leaf).sort((p, q) => q.a.count - p.a.count);
    const head = el('div', '', 'group');
    head.append(el('span', LEAF[leaf]), el('span', number(rows.reduce((s, { a }) => s + a.count, 0))));
    list.append(head);
    for (const { a, i } of rows) {
      const row = el('div', '', 'row');
      row.append(trees.portrait(i, 56), el('span', a.label), el('span', number(a.count)));
      list.append(row);
    }
  }
}

export type Hit = { kind: 'tree'; it: TreeInfo } | { kind: 'light'; it: LightInfo } | { kind: 'hex'; it: HexInfo };
interface Scene { trees: Trees; lights: Streetlights; calls: () => Calls311 | null; walls: () => THREE.Mesh[]; camera: THREE.PerspectiveCamera; canvas: HTMLCanvasElement; bottom: () => number }
/** Above this height a tap means a 311 column first. Below it, the tree or light in front. */
const COLUMNS_FIRST = 400;

const facts = (rows: [string, string][]) => { const d = el('dl'); for (const [k, v] of rows) d.append(el('dt', k), el('dd', v)); return d; };
const dot = (colour: string) => { const i = el('i', '', 'dot'); i.style.background = colour; return i; };

function treeCard(t: TreeInfo) {
  return [el('b', t.common), el('i', t.botanical || 'Botanical name not recorded'),
    el('span', t.recorded ? `Trunk diameter ${t.dbh} (DBH)` : `DBH not recorded, drawn as ${t.dbh}`),
    el('span', `Drawn ${Math.round(t.height)} m tall (estimate from trunk)`),
    el('span', `${t.archetype.label}. ${LEAF[t.archetype.leaf]}`)];
}
function lightCard(l: LightInfo) {
  const named = (x: { code: string | null; label: string }) => (!x.code || x.label.startsWith(x.code) ? x.label : `${x.label} (${x.code})`);
  const head = el('b');
  head.append(dot(LAMP_HEX[l.lamp.group]), `Streetlight ${l.id}`);
  const rows: [string, string][] = [['Lamp', named(l.lamp)]];
  if (l.fixture) rows.push(['Fixture', l.fixture]);
  rows.push(['Wattage', l.watt ? `${l.watt} W` : 'Not recorded'], ['Pole', named(l.pole)], ['Owner', l.owner ?? 'Not recorded'], ['Asset ID', String(l.asset)]);
  if (l.date) rows.push(['Commissioned', dateText(l.date)]);
  const out = [head, facts(rows)];
  if (l.shared) out.push(el('small', `${number(l.shared)} lights share this date, so it is probably when records were entered.`));
  return out;
}
function hexCard(h: HexInfo, calls: Calls311) {
  const { first, last } = calls.data, list = el('ul');
  for (const r of h.rows) {
    const li = el('li', '', calls.category >= 0 && calls.data.categories[calls.category].name === r.name ? 'on' : '');
    li.append(dot(callColour(r.name)), el('span', r.name), el('span', number(r.count)));
    list.append(li);
  }
  const out = [el('b', `${number(h.total)} call${h.total === 1 ? '' : 's'} to 311`), el('span', `${rangeText(first[calls.window], last)}, Pacific time`), list];
  if (h.onePoint) out.push(el('small', `In 12 months, ${number(h.onePoint)} calls here were logged at one identical point: a busy site, or a default location.`));
  return out;
}

/** Details of the tree, street light or 311 column under the pointer. */
export function cards({ trees, lights, calls, walls, camera, canvas, bottom }: Scene) {
  const tip = document.getElementById('card')!, ring = document.getElementById('tree-ring')!;
  const caster = new THREE.Raycaster();
  caster.layers.enableAll();
  let pinned: Hit | null = null, hovered: Hit | null = null, active = false, down: [number, number] | null = null, last = 0;

  const find = (e: { clientX: number; clientY: number; pointerType?: string }): Hit | null => {
    const r = canvas.getBoundingClientRect(), touch = e.pointerType === 'touch';
    caster.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, 1 - ((e.clientY - r.top) / r.height) * 2), camera);
    const hex = calls()?.pick(caster.ray) ?? null;
    if (hex && camera.position.y > COLUMNS_FIRST) return { kind: 'hex', it: hex };
    const pixel = (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))) / r.height;
    const light = lights.group.visible ? lights.pick(caster.ray, pixel, touch ? 14 : 7) : null, tree = trees.group.visible ? trees.pick(caster.ray, pixel, touch ? 9 : 3) : null;
    // A lamp is a far smaller target than a crown, so it wins unless the tree stands well in front of it.
    const hit: Hit | null = light && (!tree || light.distance < tree.distance + 30) ? { kind: 'light', it: light } : tree ? { kind: 'tree', it: tree } : null;
    if (hit) {
      caster.far = hit.it.distance - 1;
      const hidden = caster.intersectObjects(walls(), false).length > 0;
      caster.far = Infinity;
      if (!hidden) return hit;
    }
    return hex && { kind: 'hex', it: hex };
  };
  const show = () => {
    const h = pinned ?? hovered, on = active && !!h;
    tip.hidden = !on;
    ring.hidden = !on || h!.kind !== 'tree';
    lights.choose(on && h!.kind === 'light' ? (h!.it as LightInfo).position : null);
    calls()?.choose(on && h!.kind === 'hex' ? (h!.it as HexInfo).index : -1);
    if (!h) return;
    tip.dataset.kind = h.kind;
    tip.replaceChildren(...(h.kind === 'tree' ? treeCard(h.it) : h.kind === 'light' ? lightCard(h.it) : hexCard(h.it, calls()!)));
  };
  let fingers = 0;
  canvas.addEventListener('pointerdown', (e) => { fingers++; if (hovered && !pinned) { hovered = null; show(); } down = fingers === 1 && e.button === 0 && !e.ctrlKey ? [e.clientX, e.clientY] : null; });
  canvas.addEventListener('pointercancel', () => { fingers = 0; down = null; });
  canvas.addEventListener('pointermove', (e) => {
    if (!active || pinned || e.buttons || e.pointerType === 'touch' || e.timeStamp - last < 60) return;
    last = e.timeStamp;
    const h = find(e);
    hovered = h && h.kind !== 'hex' && h.it.distance < 500 ? h : null; // further off a card would jump from tree to tree
    show();
  });
  canvas.addEventListener('pointerleave', () => { hovered = null; show(); });
  canvas.addEventListener('pointerup', (e) => {
    fingers = Math.max(0, fingers - 1);
    const tap = down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) <= (e.pointerType === 'touch' ? 10 : 5);
    down = null;
    if (!active || !tap) return;
    pinned = find(e) ?? hovered; // the camera may still be gliding: keep what is on show
    hovered = null;
    show();
  });

  const v = new THREE.Vector3();
  return {
    close() { pinned = hovered = null; show(); },
    at: (clientX: number, clientY: number, pointerType = 'mouse') => find({ clientX, clientY, pointerType }),
    setActive(on: boolean) { active = on; pinned = hovered = null; show(); },
    /** After a layer or 311 filter changed: drop a card whose layer is gone, and count the chosen column again. */
    refresh() {
      const gone = (h: Hit | null) => h && !(h.kind === 'tree' ? trees.group.visible : h.kind === 'light' ? lights.group.visible : calls()?.group.visible);
      if (gone(pinned)) pinned = null;
      if (gone(hovered)) hovered = null;
      if (pinned?.kind === 'hex') { const it = calls()!.info(pinned.it.index); pinned = it.total ? { kind: 'hex', it } : null; }
      show();
    },
    /** Keep the details beside their object while the camera moves. */
    follow(width: number, height: number) {
      const h = pinned ?? hovered;
      if (!active || !h) return;
      if (h.kind === 'tree') {
        const t = h.it, crown = v.copy(t.position).setY(t.position.y - t.height * 0.4).project(camera);
        ring.style.transform = `translate(${((crown.x * 0.5 + 0.5) * width).toFixed(1)}px, ${((0.5 - crown.y * 0.5) * height).toFixed(1)}px)`;
        ring.style.visibility = crown.z < 1 ? 'visible' : 'hidden';
      }
      if (h.kind === 'hex') calls()!.anchor(h.it.index, camera.position.y, v); else { v.copy(h.it.position); if (h.kind === 'light') v.y += 2.6; } // the card sits above the lamp, not over it
      v.project(camera);
      const w = tip.offsetWidth, tall = tip.offsetHeight, px = (v.x * 0.5 + 0.5) * width, py = (0.5 - v.y * 0.5) * height, above = py - tall - 12;
      // Above and to the right, or beside the object when the top of the screen leaves no room above it.
      const beside = above < 112 && (px + 40 + w < width - 64 ? px + 40 : px - 40 - w > 8 ? px - 40 - w : null);
      const x = beside || Math.min(width - w - 64, Math.max(8, px + 14));
      const y = Math.min(height - tall - 8 - bottom(), Math.max(112, above));
      tip.style.transform = `translate(${Math.max(8, x).toFixed(1)}px, ${Math.max(8, y).toFixed(1)}px)`;
      tip.style.visibility = v.z < 1 ? 'visible' : 'hidden';
    },
  };
}
