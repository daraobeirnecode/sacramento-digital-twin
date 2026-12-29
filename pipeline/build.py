"""npm run data: fetch, process, export and report. Use --refresh to download again."""
import json
import sys
import time
from concurrent.futures import ProcessPoolExecutor

import numpy as np

import fetch
from config import CRS, DEFAULT_M, EAST, LEAD_S, LEVEL_M, NORTH, ORIGIN, OUT, OVERTURE_RELEASE, SOUTH, STEP_S, WEST


def main():
    t0 = time.time()
    print("Fetching sources")
    fetch.fetch("--refresh" in sys.argv)
    import scene
    import transit

    print("Processing")
    OUT.mkdir(parents=True, exist_ok=True)
    # Three independent jobs: buildings, base map, transit.
    with ProcessPoolExecutor(3) as ex:
        a, b, c = ex.submit(scene.buildings), ex.submit(scene.base), ex.submit(transit.transit)
        blds, prims, info, stamp, bcounts, everything = a.result()
        base, bridge, water, counts, streets = b.result()
        rows, track, tstats = c.result()
    print(f"  geometry ready after {time.time() - t0:.0f}s", flush=True)
    marks, tower_bridge = scene.landmarks(blds, bridge, everything)
    n_massing, n_cells = scene.tiles(blds, prims, streets)

    dump = lambda name, d: (OUT / name).write_text(json.dumps(d, separators=(",", ":")), encoding="utf-8")
    dump("base.json", {**base, "bridge": tower_bridge})
    dump("transit.json", {"start": 17 * 3600 - LEAD_S, "step": STEP_S, "samples": int(track.shape[1]),
                          "scale": transit.SCALE, "rail": [int(r["rail"]) for r in rows]})
    track.astype("<i2").tofile(OUT / "transit.bin")

    table = scene.height_table(blds)
    h = np.array([b["h"] for b in blds])
    measured = table["osm_height"]["count"] + table["overture_height"]["count"]
    stats = {
        "bbox_wgs84": [WEST, SOUTH, EAST, NORTH], "crs": CRS, "origin_utm": list(ORIGIN),
        "sources": {"osm_timestamp": stamp, "overture_release": OVERTURE_RELEASE},
        "buildings": {"total": len(blds), **bcounts, "height_methods": table,
                      "height_attribute": measured, "height_attribute_pct": round(100 * measured / len(blds), 2),
                      "height_m": {"median": round(float(np.median(h)), 2), "max": float(h.max())},
                      "level_height_m": LEVEL_M, "default_height_m": DEFAULT_M,
                      "solids_drawn": len(prims), "overview_boxes": n_massing, "overview_light_cells": n_cells, "notes": dict(sorted(info.items()))},
        "base": dict(counts), "landmarks": marks, "transit": tstats,
    }
    if sum(m["count"] for m in table.values()) != len(blds):
        raise SystemExit("height methods do not add up to the building count")
    (OUT / "stats.json").write_text(json.dumps(stats, indent=2), encoding="utf-8")

    print(f"\nBuildings: {len(blds):,}")
    for k, v in bcounts.items():
        print(f"    {k}: {v}")
    for m, v in table.items():
        print(f"  {m:<16}{v['count']:>7,}  {v['share_pct']:6.2f}%")
    for k, v in stats["buildings"]["notes"].items():
        print(f"    {k}: {v}")
    print("Base:", dict(counts))
    for m in marks:
        print(f"Landmark {m['name']}: {m['lat']}, {m['lon']} -> x {m['x']} y {m['y']}, top {m['top_m']} m")
    print("Transit:")
    for k, v in tstats.items():
        print(f"  {k}: {v}")
    for f in sorted(OUT.iterdir()):
        if f.is_file():
            print(f"  {f.name}: {f.stat().st_size / 1e6:.2f} MB")
    print(f"Done in {time.time() - t0:.0f}s")


if __name__ == "__main__":
    main()
