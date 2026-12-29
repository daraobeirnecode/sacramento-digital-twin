/**
 * Address search with the US Census Geocoder (https://geocoding.geo.census.gov/geocoder/): a free public US government
 * service, no key and no storage terms. Checked on 2026-12-28: it sends no CORS header but does offer JSONP. JSONP runs the
 * reply as a script, so it runs in a sandboxed frame with an opaque origin that can only post one message back.
 * The ArcGIS World Geocoder also answers without a token, but its documentation lists a token as required, so it is not used.
 * Only the typed address leaves the browser, and only when Enter is pressed. Offline or slow: the caller keeps the local results.
 */
export interface Address { label: string; lat: number; lon: number }

export function geocode(text: string, timeout = 9000): Promise<Address[]> {
  const address = /sacramento|\b\d{5}\b/i.test(text) ? text : `${text}, Sacramento, CA`;
  const query = new URLSearchParams({ address, benchmark: 'Public_AR_Current', format: 'jsonp', callback: 'done' });
  const url = `https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?${query}`;
  return new Promise((resolve, reject) => {
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.hidden = true;
    const finish = (f: () => void) => { clearTimeout(timer); removeEventListener('message', hear); frame.remove(); f(); };
    const timer = setTimeout(() => finish(() => reject(new Error('timeout'))), timeout);
    const hear = (e: MessageEvent) => {
      if (e.source !== frame.contentWindow) return;
      const found = (e.data as { matches?: unknown })?.matches;
      if (!Array.isArray(found)) return finish(() => reject(new Error('unavailable')));
      finish(() => resolve(found.slice(0, 5).flatMap((m) => {
        const [label, lon, lat] = [String(m?.[0]), Number(m?.[1]), Number(m?.[2])];
        return Number.isFinite(lat) && Number.isFinite(lon) ? [{ label, lat, lon }] : [];
      })));
    };
    addEventListener('message', hear);
    const safe = url.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
    frame.srcdoc = `<script>function done(r){parent.postMessage({matches:((r&&r.result&&r.result.addressMatches)||[]).map(function(m){return[m.matchedAddress,m.coordinates.x,m.coordinates.y]})},'*')}</script>`
      + `<script src="${safe}" onerror="parent.postMessage({},'*')"></script>`;
    document.body.append(frame);
  });
}

/** WGS84 to UTM zone 10N (Kruger series), relative to the scene origin: [east, north] in metres. */
export function project(lat: number, lon: number, [e0, n0]: [number, number]): [number, number] {
  const f = 1 / 298.257223563, n = f / (2 - f), rad = Math.PI / 180, e = (2 * Math.sqrt(n)) / (1 + n);
  const A = (6378137 / (1 + n)) * (1 + n ** 2 / 4 + n ** 4 / 64);
  const s = Math.sin(lat * rad), l = (lon + 123) * rad, t = Math.sinh(Math.atanh(s) - e * Math.atanh(e * s));
  const xi = Math.atan2(t, Math.cos(l)), eta = Math.atanh(Math.sin(l) / Math.sqrt(1 + t * t));
  let E = eta, N = xi;
  [n / 2 - (2 / 3) * n ** 2 + (5 / 16) * n ** 3, (13 / 48) * n ** 2 - (3 / 5) * n ** 3, (61 / 240) * n ** 3].forEach((k, i) => {
    const j = 2 * (i + 1); E += k * Math.cos(j * xi) * Math.sinh(j * eta); N += k * Math.sin(j * xi) * Math.cosh(j * eta);
  });
  return [500000 + 0.9996 * A * E - e0, 0.9996 * A * N - n0];
}
