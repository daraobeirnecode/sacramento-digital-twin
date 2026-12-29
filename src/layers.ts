import { callColour, type Calls311, type WindowKey } from './calls311';
import type { Stats } from './data';
import { rangeText } from './explore';

export const LAYERS = ['buildings', 'trees', 'transit', 'lights', 'calls'] as const;
export type LayerName = (typeof LAYERS)[number];
export type Switches = Record<LayerName, boolean>;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = '', className = '') => Object.assign(document.createElement(tag), { textContent: text, className });
const number = (n: number) => n.toLocaleString('en-US');
const short = (n: number) => (n < 1000 ? String(n) : n < 99950 ? `${(n / 1000).toFixed(1)}k` : `${Math.round(n / 1000)}k`);
/** Date and time of a service edit, in Sacramento. */
const edited = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/Los_Angeles' });
const day = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

interface Row { key: LayerName; name: string; colour: string; count: string; source: string; link?: string; vintage: string; drawn: string; note: string }
function rows(s: Stats): Row[] {
  const { buildings: b, trees: t, transit: r, streetlights: l, calls311: c } = s, osm = [...s.sources.osm_timestamp].sort();
  return [
    { key: 'buildings', name: 'Buildings', colour: '#8ea3d6', count: number(b.drawn), source: 'OpenStreetMap contributors and Overture Maps Foundation', link: 'https://www.openstreetmap.org/copyright',
      vintage: `OpenStreetMap ${edited(osm[osm.length - 1])}, Overture release ${s.sources.overture_release}`, drawn: `${number(b.drawn)} buildings`, note: 'Most heights are machine-learned estimates, not surveyed.' },
    { key: 'trees', name: 'Trees', colour: '#7fae7a', count: number(t.drawn), source: 'City of Sacramento, City Maintained Trees', link: t.layer, vintage: `Last edited ${edited(t.layer_edited)}`, drawn: `${number(t.drawn)} trees`,
      note: 'City-maintained trees only. Shape and height are estimated from species and trunk size.' },
    { key: 'transit', name: 'Transit', colour: '#ff5fae', count: number(r.trips_drawn), source: 'Sacramento Regional Transit, GTFS schedule', link: 'https://www.sacrt.com', vintage: `Feed ${r.feed_version}, service of ${day(r.service_date)}`,
      drawn: `${number(r.trips_drawn)} trips (${r.light_rail_trips_in_city} light rail, ${r.bus_trips_in_city} bus)`, note: 'Scheduled positions from 5:00 to 5:15 PM, not live vehicles.' },
    { key: 'lights', name: 'Streetlights', colour: '#ffaa44', count: number(l.drawn), source: 'City of Sacramento, Street Lights', link: l.layer, vintage: `Last edited ${edited(l.layer_edited)}`, drawn: `${number(l.drawn)} lights`,
      note: 'Position, lamp and wattage are City records. Pole heights, arm directions and glow are illustrative, and every light is shown lit.' },
    { key: 'calls', name: '311 hotspots', colour: '#c884f2', count: number(c.aggregated_count), source: 'City of Sacramento, 311 requests (SalesForce311_View)', link: c.layer, vintage: `Last edited ${edited(c.layer_edited)}`,
      drawn: `${number(c.aggregated_count)} calls in ${number(c.hexes)} hexagons over 12 months`,
      note: `Dated by DateCreated, not DateClosed, and added up in hexagons ${c.hex_spacing_m} m apart. ${number(c.excluded.no_geometry)} calls without a location are left out. No addresses are kept. Calls show what was reported, not everything that happened.` },
  ];
}

/** The Layers panel, its credits, and the 311 filter bar. */
export function layerPanel(stats: Stats, on: Switches, change: (key: LayerName) => void, filter: (w: WindowKey, category: number) => void) {
  const button = $<HTMLButtonElement>('layers-button'), panel = $('layers-panel'), quick = $<HTMLButtonElement>('calls-button'), bar = $('calls-bar');
  const list = rows(stats), switches = new Map<LayerName, HTMLButtonElement>();
  const open = (yes: boolean): void => { panel.hidden = !yes; button.setAttribute('aria-expanded', String(yes)); };
  button.onclick = () => open(!!panel.hidden);
  panel.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); open(false); button.focus(); } });
  for (const r of list) {
    const b = el('button', '', 'layer'), mark = el('i', '', 'dot');
    b.type = 'button';
    b.dataset.layer = r.key;
    b.setAttribute('role', 'switch');
    b.setAttribute('aria-label', `${r.name}, ${r.count}`);
    mark.style.background = r.colour;
    b.append(mark, el('span', r.name), el('small', r.count), el('span', '', 'switch'));
    b.onclick = () => change(r.key);
    switches.set(r.key, b);
    $('layer-list').append(b);
    const item = el('section'), facts = el('dl');
    for (const [k, v] of [['Vintage', r.vintage], ['Drawn', r.drawn], ['Note', r.note]]) facts.append(el('dt', k), el('dd', v));
    const from = el('p');
    if (r.link) from.append(Object.assign(el('a', r.source), { href: r.link, target: '_blank', rel: 'noopener' })); else from.textContent = r.source;
    item.append(el('h3', r.name), from, facts);
    $('source-list').append(item);
  }
  quick.onclick = () => change('calls');

  // 311 filter bar. Built once the counts have arrived.
  let calls: Calls311 | null = null;
  const spans: [WindowKey, string][] = [['30d', '30 d'], ['90d', '90 d'], ['12m', '12 mo']];
  const times = spans.map(([w, text]) => { const b = el('button', text); b.type = 'button'; b.dataset.window = w; b.onclick = () => filter(w, calls!.category); return b; });
  $('calls-window').append(...times);
  $('calls-close').onclick = () => change('calls');
  const pills: HTMLButtonElement[] = [];
  const update = () => {
    for (const [k, b] of switches) b.setAttribute('aria-checked', String(on[k]));
    quick.setAttribute('aria-pressed', String(on.calls));
    $('layers-count').textContent = `${LAYERS.filter((k) => on[k]).length} of ${LAYERS.length}`;
    bar.hidden = !on.calls;
    document.body.classList.toggle('calls', on.calls);
    if (!calls) { $('calls-note').textContent = 'Loading 311 calls'; return; }
    const { window: w, category, data } = calls;
    times.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.window === w)));
    pills.forEach((b, i) => { b.setAttribute('aria-pressed', String(i - 1 === category)); b.querySelector('small')!.textContent = short(calls!.total(w, i - 1)); });
    $('calls-note').replaceChildren(el('b', `${number(calls.total())} calls`), el('span', ` ${rangeText(data.first[w], data.last)}`));
  };
  return {
    open, update,
    setCalls(c: Calls311) {
      calls = c;
      const names = ['All', ...c.data.categories.slice(0, -1).map((k) => k.name)];
      pills.push(...names.map((name, i) => {
        const b = el('button'), mark = el('i', '', i ? 'dot' : 'dot all');
        b.type = 'button';
        b.dataset.category = String(i - 1);
        if (i) mark.style.background = callColour(name);
        b.append(mark, el('span', name), el('small'));
        b.onclick = () => { filter(calls!.window, i - 1); b.scrollIntoView({ block: 'nearest', inline: 'nearest' }); };
        return b;
      }));
      $('calls-pills').append(...pills);
      update();
    },
    failed() { $('calls-note').textContent = '311 calls could not be loaded. Switch the layer off and on to try again.'; },
    /** Space the filter bar takes at the bottom of the scene. */
    height: () => (bar.hidden ? 0 : bar.offsetHeight + 8),
  };
}
