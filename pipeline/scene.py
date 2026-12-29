"""OSM + Overture -> projected, clipped, repaired scene geometry."""
import collections
import json
import re
import struct

import geopandas as gpd
import numpy as np
import shapely
from pyproj import Transformer
from shapely import make_valid
from shapely.geometry import LineString, MultiPolygon, Polygon, box
from shapely.ops import polygonize, transform, unary_union
from shapely.strtree import STRtree

from config import CONTEXT, CRS, DEFAULT_M, EAST, LEVEL_M, NORTH, ORIGIN, OUT, RAW, SOUTH, TILE_M, WEST
from fetch import CHUNKS, STREETS

_fwd = Transformer.from_crs("EPSG:4326", CRS, always_xy=True)
_inv = Transformer.from_crs(CRS, "EPSG:4326", always_xy=True)


def project(geom):
    """WGS84 -> UTM 10N metres relative to the local origin (x east, y north)."""
    def f(x, y):
        e, n = _fwd.transform(x, y)
        return np.asarray(e) - ORIGIN[0], np.asarray(n) - ORIGIN[1]
    return transform(f, geom)


def unproject(x, y):
    return _inv.transform(x + ORIGIN[0], y + ORIGIN[1])


def _limits():
    """The City of Sacramento polygon. Its two rings are the outer limit and an unincorporated hole."""
    doc = json.loads((RAW / "city_boundary.json").read_text(encoding="utf-8"))
    if len(doc["features"]) != 1:
        raise SystemExit("expected exactly one City of Sacramento polygon")
    g = Polygon()
    for r in doc["features"][0]["geometry"]["rings"]:
        g = g.symmetric_difference(make_valid(Polygon(np.asarray(r) - ORIGIN)))
    return g


LIMITS = _limits()
NEAR = LIMITS.buffer(40)  # streets on the line itself
shapely.prepare(LIMITS)
shapely.prepare(NEAR)
AREA = project(box(WEST, SOUTH, EAST, NORTH).segmentize(0.002))
CONTEXT_AREA = project(box(*CONTEXT).segmentize(0.01))


def load(name):
    return json.loads((RAW / f"{name}.json").read_text(encoding="utf-8"))


def polys(geom):
    """Every polygon inside any geometry."""
    if geom.is_empty:
        return []
    if geom.geom_type == "Polygon":
        return [geom]
    return [p for g in getattr(geom, "geoms", []) for p in polys(g)]


def _line(geometry):
    return [(p["lon"], p["lat"]) for p in geometry if p]


def osm_polygon(el):
    """Repaired WGS84 (multi)polygon for a closed way or multipolygon relation, else None.
    Second value: whether a repair was needed."""
    if el["type"] == "way":
        c = _line(el.get("geometry", []))
        if len(c) < 4 or c[0] != c[-1]:
            return None, False
        g = Polygon(c)
    else:
        rings = {"outer": [], "inner": []}
        for m in el.get("members", []):
            if m["type"] == "way" and len(m.get("geometry", [])) > 1:
                rings.setdefault(m["role"] or "outer", []).append(LineString(_line(m["geometry"])))
        outer = unary_union(list(polygonize(unary_union(rings["outer"])))) if rings["outer"] else None
        if outer is None or outer.is_empty:
            return None, False
        g = outer.difference(unary_union(list(polygonize(unary_union(rings["inner"]))))) if rings["inner"] else outer
    repaired = not g.is_valid
    if repaired:
        g = make_valid(g)
    p = polys(g)
    return (MultiPolygon(p) if p else None), repaired


def number(v):
    """Metres (or a level count) from an OSM tag. Handles '12', '12 m' and feet."""
    m = re.fullmatch(r"\s*([\d.]+)\s*(m|ft|')?\s*", str(v or ""))
    if not m:
        return None
    try:
        x = float(m[1]) * (0.3048 if m[2] in ("ft", "'") else 1)
    except ValueError:
        return None
    return x if x > 0 else None


def flat(poly):
    """[[x,y,x,y,...] outer, hole, ...] in decimetres, unclosed rings."""
    return [[int(round(v * 10)) for xy in r.coords[:-1] for v in xy]
            for r in (poly.exterior, *poly.interiors)]


def delta(ring):
    """Differences between points. Small numbers gzip far better than coordinates."""
    return ring[:2] + [ring[i] - ring[i - 2] for i in range(2, len(ring))]


def merged(names):
    """Elements of several downloads, once each. Features on a chunk edge arrive twice."""
    seen, stamps = {}, []
    for n in names:
        doc = load(n)
        stamps.append(doc["osm3s"]["timestamp_osm_base"])
        for el in doc["elements"]:
            seen.setdefault((el["type"], el["id"]), el)
    return list(seen.values()), [min(stamps), max(stamps)]


# ---------------------------------------------------------------- buildings

def _rule(h, oh, lv, of):
    """The height rule: measured height -> levels x 3.2 m -> fixed default."""
    return ((h, "osm_height") if h else (oh, "overture_height") if oh else
            (lv * LEVEL_M, "osm_levels") if lv else (of * LEVEL_M, "overture_floors") if of else
            (DEFAULT_M, "default"))


def buildings():
    elements, stamp = merged(CHUNKS)
    info, excluded = collections.Counter(), collections.Counter()
    everything, blds, parts = {}, [], []
    osm_total = 0
    for el in elements:
        t = el.get("tags", {})
        is_building = t.get("building", "no") != "no"
        is_part = not is_building and t.get("building:part", "no") != "no"
        osm_total += is_building
        if not (is_building or is_part):
            continue
        g, repaired = osm_polygon(el)
        if g is None:
            if is_building:
                excluded["osm_no_polygon"] += 1
            continue
        g = project(g)
        if repaired:
            info["repaired"] += 1
            g = make_valid(g)
        rec = {"id": f"{el['type'][0]}{el['id']}", "tags": t, "geom": g}
        if is_part:
            parts.append(rec)
            continue
        everything[rec["id"]] = rec
    recs = list(everything.values())
    geoms = np.array([r["geom"] for r in recs])
    inside = shapely.contains_properly(LIMITS, shapely.centroid(geoms))
    for r, ok in zip(recs, inside):
        if ok:
            blds.append(r)
        else:
            excluded["osm_outside_city_limits"] += 1

    # Overture: same OSM id first, otherwise the footprint covering most of the building.
    counted = json.loads((RAW / "overture_count.json").read_text())["count"]
    ov = gpd.read_parquet(RAW / "overture_buildings.parquet").to_crs(CRS)
    ov["geometry"] = ov.geometry.translate(-ORIGIN[0], -ORIGIN[1]).make_valid()
    if len(ov) != counted or ov.id.nunique() != counted:
        raise SystemExit(f"Overture: retrieved {len(ov)} rows, the source counted {counted}")
    by_osm, from_osm = {}, np.zeros(len(ov), bool)
    names = []
    for i, src in enumerate(ov.sources):
        whole = [s for s in src if not s["property"]]
        names.append((whole or list(src))[0]["dataset"])
        for s in src:
            if s["dataset"] == "OpenStreetMap" and s.get("record_id"):
                by_osm[s["record_id"].split("@")[0]] = i
                from_osm[i] = True
    ov_geom, tree = ov.geometry.values, STRtree(ov.geometry.values)
    ov_h, ov_f = ov.height.to_numpy(float), ov.num_floors.to_numpy(float)

    def overture_match(b):
        if b["id"] in by_osm:
            return by_osm[b["id"]], "id"
        best, share = None, 0.5
        for i in tree.query(b["geom"]):
            inter = b["geom"].intersection(ov_geom[i]).area
            s = min(inter / b["geom"].area, inter / ov_geom[i].area)
            if s > share:
                best, share = i, s
        return best, "overlap" if best is not None else "none"

    positive = lambda v: float(v) if v > 0 else None

    def height_source(i):
        src = [s["dataset"] for s in ov.sources.iloc[i] if s["property"] == "/properties/height"]
        info["overture_height_from " + (src[0] if src else ov.sources.iloc[i][0]["dataset"])] += 1

    used_ov = set()
    for b in blds:
        i, how = overture_match(b)
        info[f"overture_match_{how}"] += 1
        t = b["tags"]
        lv = number(t.get("building:levels"))
        if i is not None:
            used_ov.add(int(i))
        b["h"], b["method"] = _rule(number(t.get("height")), positive(ov_h[i]) if i is not None else None,
                                    lv, positive(ov_f[i]) if i is not None else None)
        if b["method"] == "overture_height":
            height_source(i)
            if lv and lv * LEVEL_M > 1.5 * b["h"]:
                info["overture_height_well_below_osm_levels"] += 1
    n_osm = len(blds)

    # Footprints that only Overture has, wherever OSM shows nothing. An OSM-derived row whose building is
    # gone from OSM today is left out, and so is anything standing on a current OSM building.
    gx = shapely.centroid(np.asarray(ov_geom))
    ov_in = shapely.contains_properly(LIMITS, gx)
    otree = STRtree(geoms)
    pairs = otree.query(np.asarray(ov_geom), predicate="intersects")
    cover = np.zeros(len(ov))
    np.add.at(cover, pairs[0], shapely.area(shapely.intersection(np.asarray(ov_geom)[pairs[0]], geoms[pairs[1]])))
    share = cover / np.maximum(shapely.area(np.asarray(ov_geom)), 1e-6)
    for i in range(len(ov)):
        osm_id = from_osm[i]
        if not ov_in[i]:
            excluded["overture_outside_city_limits"] += 1
        elif i in used_ov or share[i] > 0.2:
            excluded["overture_same_as_osm_building"] += 1
        elif osm_id:
            excluded["overture_from_osm_but_gone_from_osm"] += 1
        else:
            h, m = _rule(None, positive(ov_h[i]), None, positive(ov_f[i]))
            if m == "overture_height":
                height_source(i)
            blds.append({"id": f"ov:{ov.id.iloc[i]}", "tags": {}, "geom": ov_geom[i], "h": h, "method": m})
            info[f"overture_only_from {names[i]}"] += 1
    counts = {
        "osm_retrieved": osm_total, "overture_source_bbox_count": counted, "overture_retrieved": len(ov),
        "retrieved": osm_total + len(ov), "drawn": len(blds), "drawn_from_osm": n_osm, "drawn_from_overture_only": len(blds) - n_osm,
        "excluded": dict(sorted(excluded.items())), "excluded_total": sum(excluded.values()),
    }
    if counts["drawn"] + counts["excluded_total"] != counts["retrieved"]:
        raise SystemExit(f"buildings do not reconcile: {counts}")
    info["drawn_across_the_city_line"] = int((~shapely.covers(LIMITS, np.array([b["geom"] for b in blds]))).sum())

    # Where OSM maps 3D parts, draw those instead of one box. Counts stay per building.
    ptree = STRtree([p["geom"] for p in parts])
    prims, used = [], set()
    for bi, b in enumerate(blds):
        if b["id"] in BRIDGE_TOWERS:
            continue  # drawn as open portals, see landmarks()
        mine = [k for k in ptree.query(b["geom"]) if k not in used
                and parts[k]["geom"].intersection(b["geom"]).area > 0.6 * parts[k]["geom"].area] if bi < n_osm else []
        solids = []
        for k in mine:
            t = parts[k]["tags"]
            lv = number(t.get("building:levels"))
            top = number(t.get("height")) or (lv * LEVEL_M if lv else b["h"])
            low = number(t.get("min_height")) or 0
            if top > low:
                solids.append((parts[k]["geom"], low, top, t.get("roof:shape") == "dome"))
                used.add(k)
        if solids:
            ground = unary_union([s[0] for s in solids if s[1] == 0] or [Polygon()])
            rest = b["geom"].difference(ground.buffer(0.3)).buffer(-0.5).buffer(0.5)
            if rest.area > 0.05 * b["geom"].area:
                lows = [s[2] for s in solids if s[1] == 0]
                solids.append((rest, 0, min([b["h"], *lows]), False))
            info["buildings_drawn_from_parts"] += 1
        else:
            solids = [(b["geom"], 0, b["h"], False)]
        for g, low, top, dome in solids:
            for p in polys(g.simplify(0.15)):
                if p.area > 1:
                    prims.append((low, top, dome, bi, p))
    info["osm_parts_used"] = len(used)
    return blds, prims, info, stamp, counts, everything


BRIDGE_TOWERS = ("w437915839", "w437915856")
CAPITOL = "r20084"


def _coords(c, cx, cy):
    q = np.round((np.asarray(c) - (cx, cy)) * 10).astype(int)
    if np.abs(q).max() > 32767:
        raise SystemExit("a feature reaches too far outside its tile")
    return q.astype("<i2").tobytes()


def _box(geom):
    """Centre, sides and turn of the smallest rectangle around a footprint, shrunk to the footprint's own area."""
    r = geom.minimum_rotated_rectangle
    if r.geom_type != "Polygon" or r.area < 1:
        return None
    c = np.asarray(r.exterior.coords)[:3]
    a, b = c[1] - c[0], c[2] - c[1]
    k = max(0.6, min(1.0, geom.area / r.area)) ** 0.5
    m = r.centroid
    return m.x, m.y, np.hypot(*a) * k, np.hypot(*b) * k, np.arctan2(a[1], a[0]) % np.pi


def tiles(blds, prims, streets):
    """public/data/tiles: <id>.lo.bin (boxes and local streets) and <id>.full.bin (footprints)."""
    folder = OUT / "tiles"
    folder.mkdir(parents=True, exist_ok=True)
    for f in [*folder.glob("*.lo.bin"), *folder.glob("*.full.bin")]:
        f.unlink()
    key = lambda x, y: (int(x // TILE_M), int(y // TILE_M))
    home = [key(b["geom"].centroid.x, b["geom"].centroid.y) for b in blds]
    solids, boxes, lines = collections.defaultdict(list), collections.defaultdict(list), collections.defaultdict(list)
    for p in prims:
        solids[home[p[3]]].append(p)
    count = collections.Counter(home)
    massing, cells = [], collections.Counter()
    for bi, (b, k) in enumerate(zip(blds, home)):
        c = b["geom"].centroid
        cells[(int(c.x // 75), int(c.y // 75))] += 1
        q = None if b["id"] in BRIDGE_TOWERS else _box(b["geom"])
        if q is None:
            continue
        boxes[k].append((bi, q, b["h"], b["id"] == CAPITOL))
        if b["geom"].area > 350 or b["h"] > 12:  # the overview draws the large and the tall
            massing.append((bi, q, b["h"], k))
    for width, ln in streets:
        # Cut at tile edges so that a street belongs to the tile it is seen in.
        x0, y0, x1, y1 = ln.bounds
        for tx in range(int(x0 // TILE_M), int(x1 // TILE_M) + 1):
            for ty in range(int(y0 // TILE_M), int(y1 // TILE_M) + 1):
                g = shapely.clip_by_rect(ln, tx * TILE_M, ty * TILE_M, (tx + 1) * TILE_M, (ty + 1) * TILE_M)
                for q in getattr(g, "geoms", [g]):
                    if q.geom_type == "LineString" and q.length > 1:
                        lines[(tx, ty)].append((width, q))
    seed = lambda bi: int(bi * 40503) % 65536
    dm = lambda v: max(0, min(65535, int(round(v * 10))))
    index = {}
    for k in sorted(set(boxes) | set(lines) | set(solids)):
        cx, cy = (k[0] + 0.5) * TILE_M, (k[1] + 0.5) * TILE_M
        lo = [struct.pack("<II", len(boxes[k]), len(lines[k]))]
        for bi, (x, y, w, d, a), h, cap in boxes[k]:  # 14 bytes
            lo.append(struct.pack("<hhHHHHH", round((x - cx) * 10), round((y - cy) * 10), dm(w), dm(d),
                                  min(65535, int(a / np.pi * 65536)), dm(h) | (32768 if cap else 0), seed(bi)))
        for width, q in lines[k]:
            c = q.coords
            lo.append(struct.pack("<HH", width, len(c)) + _coords(c, cx, cy))
        full = [struct.pack("<I", len(solids[k]))]
        for low, top, dome, bi, p in solids[k]:
            rings = [r.coords[:-1] for r in (p.exterior, *p.interiors)]
            full.append(struct.pack("<HHHBB", dm(low), dm(top), seed(bi), int(dome) | (2 if blds[bi]["id"] == CAPITOL else 0), min(255, len(rings))))
            for r in rings[:255]:
                full.append(struct.pack("<H", len(r)) + _coords(r, cx, cy))
        name = f"{k[0]}_{k[1]}"
        sizes = {}
        for kind, blob in (("lo", b"".join(lo)), ("full", b"".join(full) if solids[k] else b"")):
            if blob:
                (folder / f"{name}.{kind}.bin").write_bytes(blob)
            sizes[kind] = len(blob)
        index[name] = {"buildings": count[k], **sizes, "top": round(max((b[2] for b in boxes[k]), default=0), 1)}
    (folder / "index.json").write_text(json.dumps({"size": TILE_M, "tiles": index}, separators=(",", ":")), encoding="utf-8")

    # Overview massing, 16 bytes a box: x, y, sides, height, turn in metres or decimetres, seed, tile column and row.
    out = [struct.pack("<hhHHHHHbb", round(x), round(y), dm(w), dm(d), min(65535, int(a / np.pi * 65536)), dm(h), seed(bi), *k)
           for bi, (x, y, w, d, a), h, k in massing]
    (OUT / "massing.bin").write_bytes(b"".join(out))
    # Building density, 6 bytes a 75 m cell.
    (OUT / "lights.bin").write_bytes(b"".join(struct.pack("<hhH", x, y, n) for (x, y), n in sorted(cells.items())))
    return len(massing), len(cells)


def height_table(blds):
    n = collections.Counter(b["method"] for b in blds)
    order = ["osm_height", "overture_height", "osm_levels", "overture_floors", "default"]
    return {m: {"count": n[m], "share_pct": round(100 * n[m] / len(blds), 2)} for m in order}


# ---------------------------------------------------------------- base map

WIDTH = {"motorway": 22, "trunk": 18, "primary": 16, "secondary": 14, "tertiary": 12,
         "residential": 9, "unclassified": 9, "living_street": 7, "busway": 8}
RANK = {"motorway": 0, "trunk": 0, "primary": 1, "secondary": 1, "tertiary": 2}


def base():
    doc = load("osm_base")
    water, parks, roads, rails, streets = [], [], [], [], []
    counts = collections.Counter()
    bridge = None
    local, _ = merged(STREETS)
    for el in [*doc["elements"], *local]:
        t = el.get("tags", {})
        if "highway" in t or "railway" in t:
            c = _line(el["geometry"])
            if len(c) < 2 or t.get("tunnel") == "yes" or t.get("area") == "yes":
                continue
            line = project(LineString(c))
            if "railway" in t:
                g = line.intersection(AREA)
                out, kind = rails, int(t["railway"] == "light_rail")
                counts["rail_ways"] += 1
            else:
                kind = t["highway"]
                link = kind.endswith("_link")
                kind = kind.removesuffix("_link")
                rank, width = RANK.get(kind, 3), 8 if link else WIDTH[kind]
                within = line.intersection(LIMITS) if LIMITS.intersects(line) else None
                if within is not None and within.length:
                    counts["road_ways_in_city"] += 1
                    counts["road_km_in_city"] += within.length / 1000
                else:
                    counts["road_ways_context"] += rank <= 1
                if rank == 3:  # local streets stream with the tiles, inside the city only
                    if NEAR.intersects(line):
                        g = line.intersection(NEAR)
                        streets += [(width, ln.simplify(0.4)) for ln in getattr(g, "geoms", [g])
                                    if ln.geom_type == "LineString" and ln.length > 1]
                    continue
                g = line.intersection(CONTEXT_AREA if rank <= 1 else AREA)
                kind = [rank, width]
                out = roads
            fine = 0.5 if g.distance(LIMITS) < 500 else 3
            for ln in getattr(g, "geoms", [g]):
                if ln.geom_type == "LineString" and ln.length > 1:
                    pts = delta([int(round(v * 10)) for xy in ln.simplify(fine).coords for v in xy])
                    out.append([kind, pts] if isinstance(kind, int) else [*kind, pts])
        elif t.get("man_made") == "bridge":
            bridge = project(osm_polygon(el)[0])
        else:
            g, _ = osm_polygon(el)
            if g is None:
                continue
            g = make_valid(project(g))
            if t.get("natural") == "water":
                g = g.intersection(CONTEXT_AREA)
                if g.area > (1500 if g.distance(LIMITS) < 300 else 20000):
                    water.append(g)
                    counts["water_polygons"] += 1
            else:
                g = g.intersection(AREA)
                if g.area > 600:
                    parks.append(g)
                    counts["green_polygons"] += 1
    w = unary_union(water).buffer(1).buffer(-1).simplify(1.0)
    p = unary_union(parks).difference(w).simplify(1.0)
    counts["road_km_in_city"] = round(counts["road_km_in_city"], 1)
    ring = lambda q: [delta(r) for r in flat(q)]
    out = {"water": [ring(q) for q in polys(w) if q.area > 1500],
           "parks": [ring(q) for q in polys(p) if q.area > 300], "roads": roads, "rails": rails}
    return out, bridge, w, counts, streets


def landmarks(blds, bridge, everything):
    """Label anchors: centroids of the actual OSM features, never typed-in positions."""
    byid = {**everything, **{b["id"]: b for b in blds}}
    capitol, arena = byid["r20084"], byid["w313991370"]
    towers = [byid[k] for k in BRIDGE_TOWERS]
    tall = lambda t: t["h"] if "h" in t else number(t["tags"]["height"])
    dome = next(p for el in merged(CHUNKS)[0] if el["id"] == 457738151
                for p in [project(osm_polygon(el)[0])])
    out = []
    for name, osm, geom, inside, top in [
        ("Tower Bridge", "way/646981661", bridge, bridge.convex_hull, max(map(tall, towers))),
        ("Golden 1 Center", "way/313991370", arena["geom"], arena["geom"].convex_hull, arena["h"]),
        ("State Capitol", "relation/20084 (dome way/457738151)", dome, capitol["geom"].convex_hull, capitol["h"]),
    ]:
        c = geom.centroid
        lon, lat = unproject(c.x, c.y)
        e, n = _fwd.transform(lon, lat)  # round trip back to scene coordinates
        err = float(np.hypot(e - ORIGIN[0] - c.x, n - ORIGIN[1] - c.y))
        if err > 0.01 or not inside.contains(c):
            raise SystemExit(f"landmark check failed: {name}")
        out.append({"name": name, "osm": osm, "lon": round(lon, 6), "lat": round(lat, 6),
                    "x": round(c.x, 1), "y": round(c.y, 1), "top_m": round(top, 1)})
    rects = []
    for t in towers:
        r = t["geom"].minimum_rotated_rectangle
        rects.append({"h": tall(t), "ring": flat(r)[0]})
    return out, {"deck": [flat(p) for p in polys(bridge)], "towers": rects}
