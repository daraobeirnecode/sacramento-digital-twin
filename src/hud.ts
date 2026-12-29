import type { City, Landmark } from './data';
import { geocode, project } from './geocode';
import type { Navigator, View } from './navigate';

interface Place { name: string; kind: string; x: number; z: number; radius: number }
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const TILT = (58 * Math.PI) / 180;
const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** Compass, home, zoom and search. */
export function hud(nav: Navigator, city: City, landmarks: Landmark[], origin: [number, number], onPlace: (p: { name: string; x: number; z: number } | null) => void, onEscape: () => void) {
  const places: Place[] = [
    ...landmarks.map((l) => ({ name: l.name, kind: 'Landmark', x: l.x, z: -l.y, radius: 220 })),
    ...city.neighborhoods.map(([name, x, y, radius]) => ({ name, kind: 'Neighborhood', x, z: -y, radius })),
  ];
  const inCity = (x: number, y: number) => city.limits.filter((r) => {
    let c = false;
    for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2)
      if (r[i + 1] > y * 10 !== r[j + 1] > y * 10 && x * 10 < ((r[j] - r[i]) * (y * 10 - r[i + 1])) / (r[j + 1] - r[i + 1]) + r[i]) c = !c;
    return c;
  }).length % 2 === 1;

  $('compass').onclick = () => void nav.north();
  $('zoom-in').onclick = () => nav.zoomBy(0.5);
  $('zoom-out').onclick = () => nav.zoomBy(2);
  const home = () => { onPlace(null); $<HTMLInputElement>('search-input').value = ''; void nav.goTo(nav.home()); };
  $('home').onclick = home;

  const input = $<HTMLInputElement>('search-input'), list = $('search-list'), status = $('search-status');
  let shown: Place[] = [], active = -1, request = 0;
  const say = (text: string) => { status.textContent = text; status.hidden = !text; };
  const close = () => { list.hidden = true; shown = []; active = -1; input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); };
  const mark = (i: number) => {
    active = i;
    [...list.children].forEach((o, k) => o.setAttribute('aria-selected', String(k === i)));
    if (i >= 0) { input.setAttribute('aria-activedescendant', `place-${i}`); list.children[i].scrollIntoView({ block: 'nearest' }); } else input.removeAttribute('aria-activedescendant');
  };
  const show = (found: Place[]) => {
    shown = found;
    list.replaceChildren(...found.map((p, i) => {
      const li = Object.assign(document.createElement('li'), { id: `place-${i}` });
      li.setAttribute('role', 'option');
      li.append(Object.assign(document.createElement('span'), { textContent: p.name }), Object.assign(document.createElement('small'), { textContent: p.kind }));
      li.onpointerdown = (e) => e.preventDefault(); // keep the focus until the click lands
      li.onclick = () => choose(p);
      return li;
    }));
    list.hidden = !found.length;
    input.setAttribute('aria-expanded', String(!!found.length));
    mark(-1);
  };
  const match = (text: string) => {
    const q = plain(text);
    if (!q) return [];
    const score = (p: Place) => { const n = plain(p.name); return n === q ? 0 : n.startsWith(q) ? 1 : ` ${n}`.includes(` ${q}`) ? 2 : n.includes(q) ? 3 : 9; };
    return places.map((p) => ({ p, s: score(p) })).filter(({ s }) => s < 9).sort((a, b) => a.s - b.s || a.p.name.localeCompare(b.p.name)).slice(0, 7).map(({ p }) => p);
  };
  const choose = (p: Place) => {
    request++;
    input.value = p.name;
    say(''); close(); input.blur();
    onPlace(p);
    const to: View = { x: p.x, z: p.z, heading: nav.heading, tilt: TILT, distance: Math.min(2600, Math.max(420, p.radius * 1.35)) };
    void nav.goTo(to);
  };
  const address = async (text: string) => {
    const mine = ++request;
    say('Searching addresses');
    try {
      const found = (await geocode(text)).map((a) => { const [x, y] = project(a.lat, a.lon, origin); return { name: a.label, kind: 'Address', x, z: -y, radius: 260, inside: inCity(x, y) }; });
      if (mine !== request) return;
      const inside = found.filter((f) => f.inside);
      if (inside.length === 1) choose(inside[0]);
      else if (inside.length) { say(''); show(inside); input.focus(); }
      else say(found.length ? 'That address is outside the city limits.' : 'No address found. Try a street number and name, or a neighborhood.');
    } catch {
      if (mine === request) say('Address search is not available right now. Neighborhoods and landmarks still work.');
    }
  };
  input.oninput = () => { request++; say(''); show(match(input.value)); };
  input.onfocus = () => { input.select(); if (input.value && !shown.length) show(match(input.value)); };
  input.onblur = () => close();
  input.onkeydown = (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (shown.length) mark((active + (e.key === 'ArrowDown' ? 1 : active < 0 ? 0 : -1) + shown.length) % shown.length); }
    else if (e.key === 'Escape') { e.stopPropagation(); if (list.hidden) input.blur(); close(); say(''); }
  };
  $<HTMLFormElement>('search').onsubmit = (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    if (active >= 0) return choose(shown[active]);
    // A house number means an address. Anything else goes to the best local match first.
    const local = match(text);
    if (local.length && !/^\d+\s+\S/.test(text)) choose(local[0]); else void address(text);
  };
  nav.onKey = (k) => {
    if (k === 'home') home();
    else if (k === 'search') input.focus();
    else { close(); say(''); onEscape(); }
  };
  const needle = $('compass').querySelector('svg')!;
  return { update() { needle.style.transform = `rotate(${(-nav.heading * 180) / Math.PI}deg)`; } };
}
