"""Download raw inputs in parallel into data/raw. Existing files are reused unless refresh."""
import json
import sys
import time
import zipfile
from concurrent.futures import ThreadPoolExecutor

import requests

from config import (CITY, CONTEXT, EAST, GTFS_URL, NORTH, OVERPASS, OVERTURE_RELEASE, RAW, SOUTH, WEST)

UA = {"User-Agent": "osm-scene-builder/1.0"}
COLS, ROWS = 3, 4
CHUNKS = [f"osm_buildings_{r}{c}" for r in range(ROWS) for c in range(COLS)]
STREETS = ["osm_streets_0", "osm_streets_1"]


def _overpass(name, body, first=0):
    path = RAW / f"{name}.json"
    query = f"[out:json][timeout:170][maxsize:1073741824];({body});out geom;"
    err = None
    for attempt in range(4):
        for k in range(len(OVERPASS)):
            host = OVERPASS[(first + k) % len(OVERPASS)]
            try:
                r = requests.post(host, data={"data": query}, headers=UA, timeout=(15, 200))
                r.raise_for_status()
                doc = r.json()
                if doc.get("remark") or not doc["elements"]:
                    raise RuntimeError(f"incomplete response: {doc.get('remark')}")
                path.write_text(json.dumps(doc), encoding="utf-8")
                return
            except Exception as e:  # try the next mirror
                err = e
                print(f"  {name}: {host} failed ({str(e)[:120]})", flush=True)
        time.sleep(10 * (attempt + 1))
    raise SystemExit(f"Overpass failed for {name}: {err}")


def _osm_buildings(i):
    r, c = divmod(i, COLS)
    dx, dy = (EAST - WEST) / COLS, (NORTH - SOUTH) / ROWS
    b = f"({SOUTH + r * dy:.6f},{WEST + c * dx:.6f},{SOUTH + (r + 1) * dy:.6f},{WEST + (c + 1) * dx:.6f})"
    _overpass(CHUNKS[i], "".join(
        f'{t}["{k}"]{b};' for t in ("way", "relation") for k in ("building", "building:part")), 0 if i % 3 else 1)


def _osm_streets(i):
    mid = (SOUTH + NORTH) / 2
    lo, hi = (SOUTH, mid) if i == 0 else (mid, NORTH)
    _overpass(STREETS[i], f'way["highway"~"^(residential|unclassified|living_street|busway)$"]({lo},{WEST},{hi},{EAST});', i)


def _osm_base():
    b = f"({SOUTH},{WEST},{NORTH},{EAST})"
    w, s, e, n = CONTEXT
    c = f"({s},{w},{n},{e})"
    green = '["leisure"~"^(park|garden|golf_course|nature_reserve)$"]'
    grass = '["landuse"~"^(grass|recreation_ground|cemetery)$"]'
    _overpass("osm_base", (
        f'way["highway"~"^tertiary(_link)?$"]{b};'
        f'way["highway"~"^(motorway|trunk|primary|secondary)(_link)?$"]{c};'
        f'way["railway"~"^(rail|light_rail)$"]{b};'
        f'way["natural"="water"]{c};relation["natural"="water"]{c};'
        f'way{green}{b};relation{green}{b};way{grass}{b};'
        f'way["man_made"="bridge"]["name"="Tower Bridge"]{b};'), 2)


def _overture():
    """Reads the release files directly. The CLI also asks a catalog host that rate-limits, which we do not need
    because the release is pinned. Rows are counted at the source first, separately from what is downloaded."""
    import pyarrow as pa
    import pyarrow.compute as pc
    import pyarrow.dataset as ds
    import pyarrow.fs as fs
    import pyarrow.parquet as pq
    pa.set_io_thread_count(64)  # mostly waiting on small footer reads
    s3 = fs.S3FileSystem(anonymous=True, region="us-west-2")
    root = f"overturemaps-us-west-2/release/{OVERTURE_RELEASE}/theme=buildings/type=building/"
    f = lambda *p: pc.field("bbox", *p)
    box = (f("xmin") < EAST) & (f("xmax") > WEST) & (f("ymin") < NORTH) & (f("ymax") > SOUTH)
    files = list(ds.dataset(root, filesystem=s3).get_fragments())

    def rows(frag):  # footer statistics decide whether a file can hold anything in the box
        part = frag.subset(box)
        return (part.count_rows(filter=box), part) if part.row_groups else (0, None)
    with ThreadPoolExecutor(32) as ex:
        found = [(n, p) for n, p in ex.map(rows, files) if n]
    with ThreadPoolExecutor(8) as ex:
        table = pa.concat_tables(ex.map(lambda x: x[1].to_table(filter=box), found))
    # Written to a temporary name first so an interrupted download is never mistaken for a full one.
    tmp = RAW / "overture_buildings.part.parquet"
    pq.write_table(table, tmp)
    (RAW / "overture_count.json").write_text(json.dumps({
        "release": OVERTURE_RELEASE, "bbox": [WEST, SOUTH, EAST, NORTH], "count": sum(n for n, _ in found), "files": len(found)}))
    tmp.replace(RAW / "overture_buildings.parquet")


def _gtfs():
    r = requests.get(GTFS_URL, headers=UA, timeout=120)
    r.raise_for_status()
    path = RAW / "google_transit.zip"
    path.write_bytes(r.content)
    zipfile.ZipFile(path).testzip()


def _city(layer, where, name):
    """City layers, projected to UTM 10N by the City's own service (the trees are fetched the same way)."""
    r = requests.get(f"{CITY}/{layer}/FeatureServer/0/query", headers=UA, timeout=90, params={
        "where": where, "outFields": "*", "outSR": "32610", "f": "json"})
    r.raise_for_status()
    doc = r.json()
    if doc.get("error") or doc.get("exceededTransferLimit") or not doc.get("features"):
        raise SystemExit(f"{layer}: incomplete response {doc.get('error')}")
    doc["fetched"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    (RAW / f"{name}.json").write_text(json.dumps(doc), encoding="utf-8")


def fetch(refresh=False):
    RAW.mkdir(parents=True, exist_ok=True)
    slow = {**{f"{n}.json": (lambda i=i: _osm_buildings(i)) for i, n in enumerate(CHUNKS)},
            **{f"{n}.json": (lambda i=i: _osm_streets(i)) for i, n in enumerate(STREETS)}, "osm_base.json": _osm_base}
    fast = {"overture_buildings.parquet": _overture, "google_transit.zip": _gtfs,
            "city_boundary.json": lambda: _city("City_Boundary", "DISTRICT='CITY OF SACRAMENTO'", "city_boundary"),
            "city_neighborhoods.json": lambda: _city("Neighborhoods", "1=1", "city_neighborhoods")}

    def go(item):
        name, fn = item
        if (RAW / name).exists() and not refresh:
            print(f"  cached      {name}", flush=True)
            return
        t = time.time()
        fn()
        print(f"  downloaded  {name}  {(RAW / name).stat().st_size / 1e6:.1f} MB in {time.time() - t:.0f}s", flush=True)

    # Overpass is a shared free service, so it gets few requests at a time. The rest run beside it.
    with ThreadPoolExecutor(4) as osm, ThreadPoolExecutor(5) as rest:
        jobs = [osm.submit(go, i) for i in slow.items()] + [rest.submit(go, i) for i in fast.items()]
        for j in jobs:
            j.result()


if __name__ == "__main__":
    fetch("--refresh" in sys.argv)
