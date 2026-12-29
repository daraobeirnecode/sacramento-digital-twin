import * as THREE from 'three';
import type { TreeMeta } from './data';
import type { TreeInfo, Trees } from './trees';

const LEAF = { deciduous: 'Deciduous, bare in December', evergreen: 'Evergreen, in leaf', unknown: 'Leaf habit unknown' } as const;
const el = (tag: string, text = '', className = '') => Object.assign(document.createElement(tag), { textContent: text, className });

/** Tree legend and tree details for Explore mode. */
export function treePanel(trees: Trees, meta: TreeMeta, walls: () => THREE.Mesh[], camera: THREE.PerspectiveCamera, canvas: HTMLCanvasElement) {
  const list = document.getElementById('tree-list')!;
  const number = (n: number) => n.toLocaleString('en-US');
  document.getElementById('tree-total')!.textContent = `${number(meta.count)} City trees`;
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

  const tip = document.getElementById('tree-info')!;
  const ring = document.getElementById('tree-ring')!;
  const caster = new THREE.Raycaster();
  caster.layers.enableAll();
  let pinned: TreeInfo | null = null;
  let hovered: TreeInfo | null = null;
  let active = false;
  let down: [number, number] | null = null;
  let last = 0;

  const find = (e: { clientX: number; clientY: number; pointerType?: string }): TreeInfo | null => {
    const r = canvas.getBoundingClientRect();
    caster.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, 1 - ((e.clientY - r.top) / r.height) * 2), camera);
    const t = trees.pick(caster.ray, (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))) / r.height, e.pointerType === 'touch' ? 9 : 3);
    if (!t) return null;
    caster.far = t.distance - 1;
    const hidden = caster.intersectObjects(walls(), false).length > 0;
    caster.far = Infinity;
    return hidden ? null : t;
  };
  const show = () => {
    const t = pinned ?? hovered;
    tip.hidden = ring.hidden = !active || !t;
    if (!t) return;
    tip.replaceChildren(
      el('b', t.common), el('i', t.botanical || 'Botanical name not recorded'),
      el('span', t.recorded ? `Trunk diameter ${t.dbh} (DBH)` : `DBH not recorded, drawn as ${t.dbh}`),
      el('span', `Drawn ${Math.round(t.height)} m tall (estimate from trunk)`),
      el('span', `${t.archetype.label}. ${LEAF[t.archetype.leaf]}`));
  };
  let fingers = 0;
  canvas.addEventListener('pointerdown', (e) => { fingers++; if (hovered && !pinned) { hovered = null; show(); } down = fingers === 1 && e.button === 0 && !e.ctrlKey ? [e.clientX, e.clientY] : null; });
  canvas.addEventListener('pointercancel', () => { fingers = 0; down = null; });
  canvas.addEventListener('pointermove', (e) => {
    if (!active || pinned || e.buttons || e.pointerType === 'touch' || e.timeStamp - last < 60) return;
    last = e.timeStamp;
    const t = find(e);
    hovered = t && t.distance < 500 ? t : null; // further off a card would jump from tree to tree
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
    at: (clientX: number, clientY: number) => find({ clientX, clientY }),
    setActive(on: boolean) { active = on; pinned = hovered = null; show(); },
    /** Keep the details beside their tree while the camera moves. */
    follow(width: number, height: number) {
      const t = pinned ?? hovered;
      if (!active || !t) return;
      const crown = v.copy(t.position).setY(t.position.y - t.height * 0.4).project(camera);
      ring.style.transform = `translate(${((crown.x * 0.5 + 0.5) * width).toFixed(1)}px, ${((0.5 - crown.y * 0.5) * height).toFixed(1)}px)`;
      ring.style.visibility = crown.z < 1 ? 'visible' : 'hidden';
      v.copy(t.position).project(camera);
      const x = Math.min(width - tip.offsetWidth - 64, Math.max(8, (v.x * 0.5 + 0.5) * width + 12));
      const y = Math.min(height - tip.offsetHeight - 8, Math.max(112, (0.5 - v.y * 0.5) * height - tip.offsetHeight - 12));
      tip.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
      tip.style.visibility = v.z < 1 ? 'visible' : 'hidden';
    },
  };
}
