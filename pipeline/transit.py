"""SacRT GTFS -> vehicle positions every STEP_S seconds, along shapes, between scheduled stops."""
import datetime as dt
import io
import zipfile

import numpy as np
import pandas as pd
import shapely
from shapely.geometry import LineString

from config import LEAD_S, ORIGIN, RAW, SERVICE_DATE, STEP_S, WINDOW
from scene import LIMITS, _fwd

HIDDEN = -32768
SCALE = 0.5  # metres per unit, so that int16 reaches both ends of the city


def _secs(s):
    h, m, x = s.split(":")
    return int(h) * 3600 + int(m) * 60 + int(x)


def _stops_on_shape(line, pts):
    """Distance along the shape for each stop, never going backwards even where the route
    loops or doubles back. Dynamic programme over the near segments of every stop."""
    xy = np.asarray(line.coords)
    a, d = xy[:-1], np.diff(xy, axis=0)
    seg = np.hypot(*d.T)
    start = np.concatenate([[0], np.cumsum(seg)[:-1]])
    cands = []
    for p in pts:
        u = np.clip(((p - a) * d).sum(1) / np.maximum(seg, 1e-9) ** 2, 0, 1)
        off = np.hypot(*(a + d * u[:, None] - p).T)
        keep = np.flatnonzero(off <= off.min() + 40)
        cands.append((start[keep] + u[keep] * seg[keep], off[keep]))
    cost, back = cands[0][1] ** 2, []
    for (s0, _), (s1, o1) in zip(cands, cands[1:]):
        m = np.where(s0[None, :] <= s1[:, None] + 1e-6, cost[None, :], np.inf)
        back.append(m.argmin(1))
        cost = m.min(1) + o1 ** 2
    if not np.isfinite(cost).any():
        return None, None
    k = int(cost.argmin())
    path = [k]
    for b in reversed(back):
        path.append(int(b[path[-1]]))
    path.reverse()
    return (np.array([c[0][i] for c, i in zip(cands, path)]),
            np.array([c[1][i] for c, i in zip(cands, path)]))


def _spread(t, s):
    """The feed gives whole minutes, so neighbouring stops often share a time. Keep the first
    stop of each minute at its scheduled time and place the others by distance to the next one."""
    first = np.concatenate([[True], np.diff(t) > 0])
    first[-1] = True
    tk, sk = t[first].astype(float), s[first]
    if len(tk) > 1 and tk[-1] <= tk[-2]:
        tk[-1] = tk[-2] + 30  # last stop shares its minute with the one before
    return tk, sk


def transit():
    z = zipfile.ZipFile(RAW / "google_transit.zip")
    rd = lambda n: pd.read_csv(io.BytesIO(z.read(n)), encoding="utf-8-sig", dtype=str)
    cal, exc = rd("calendar.txt"), rd("calendar_dates.txt")
    feed = rd("feed_info.txt").iloc[0]
    day = dt.datetime.strptime(SERVICE_DATE, "%Y%m%d")
    if day.weekday() > 4:
        raise SystemExit("SERVICE_DATE must be a weekday")
    on = cal[(cal[day.strftime("%A").lower()] == "1") & (cal.start_date <= SERVICE_DATE) & (cal.end_date >= SERVICE_DATE)]
    today = exc[exc.date == SERVICE_DATE]
    services = (set(on.service_id) | set(today[today.exception_type == "1"].service_id)) \
        - set(today[today.exception_type == "2"].service_id)
    if not services:
        raise SystemExit(f"feed has no service on {SERVICE_DATE}")

    trips = rd("trips.txt").merge(rd("routes.txt"), on="route_id")
    trips = trips[trips.service_id.isin(services)].set_index("trip_id")
    st = rd("stop_times.txt")
    st = st[st.trip_id.isin(trips.index)].copy()
    st["t"] = st.departure_time.map(_secs)
    st["seq"] = st.stop_sequence.astype(int)
    span = st.groupby("trip_id").t.agg(["min", "max"])
    # In the window by the timetable. A trip that ends at 17:00 or starts at 17:15 sharp is not.
    live = span[(span["min"] < WINDOW[1]) & (span["max"] > WINDOW[0])].index
    in_window = len(live)

    stops = rd("stops.txt").set_index("stop_id")
    sx, sy = _fwd.transform(stops.stop_lon.astype(float).values, stops.stop_lat.astype(float).values)
    stops["x"], stops["y"] = sx - ORIGIN[0], sy - ORIGIN[1]
    shp = rd("shapes.txt")
    shp = shp[shp.shape_id.isin(trips.loc[live].shape_id)].copy()
    shp["seq"] = shp.shape_pt_sequence.astype(int)
    px, py = _fwd.transform(shp.shape_pt_lon.astype(float).values, shp.shape_pt_lat.astype(float).values)
    shp["x"], shp["y"] = px - ORIGIN[0], py - ORIGIN[1]
    lines = {k: LineString(g.sort_values("seq")[["x", "y"]].values) for k, g in shp.groupby("shape_id")}

    times = np.arange(WINDOW[0] - LEAD_S, WINDOW[1] + STEP_S, STEP_S)
    inwin = times >= WINDOW[0]
    rows, tracks, offsets, dropped, speeds = [], [], [], 0, []
    outside = 0
    for tid, g in st[st.trip_id.isin(live)].groupby("trip_id"):
        g = g.sort_values("seq")
        trip = trips.loc[tid]
        line = lines[trip.shape_id]
        s, off = _stops_on_shape(line, stops.loc[g.stop_id, ["x", "y"]].values)
        if s is None:
            dropped += 1
            continue
        tk, sk = _spread(g.t.values, s)
        pts = shapely.get_coordinates(shapely.line_interpolate_point(line, np.interp(times, tk, sk)))
        ok = (times >= tk[0]) & (times <= tk[-1]) & shapely.contains_xy(LIMITS, pts[:, 0], pts[:, 1])
        if not (ok & inwin).any():
            outside += 1
            continue
        if np.abs(pts[ok]).max() / SCALE > 32000:
            raise SystemExit("a vehicle is outside the int16 range")
        offsets.extend(off)
        both = ok[1:] & ok[:-1]
        speeds.extend((np.hypot(*np.diff(pts, axis=0).T) / STEP_S)[both])
        q = np.full((len(times), 2), HIDDEN, np.int16)
        q[ok] = np.round(pts[ok] / SCALE).astype(np.int16)
        rail = trip.route_type in ("0", "1", "2")
        rows.append({"trip": tid, "route": trip.route_short_name, "rail": rail, "block": trip.block_id})
        tracks.append(q)
    order = sorted(range(len(rows)), key=lambda i: (not rows[i]["rail"], rows[i]["trip"]))
    if len(rows) + outside + dropped != in_window:
        raise SystemExit(f"trips do not reconcile: {len(rows)} drawn, {outside} outside, {dropped} unmatched, {in_window} in window")
    rows, track = [rows[i] for i in order], np.stack([tracks[i] for i in order])
    vis = (track[:, :, 0] != HIDDEN)[:, inwin]
    rail = np.array([r["rail"] for r in rows])
    n = vis.sum(0)
    peak = int(n.argmax())
    at = WINDOW[0] + peak * STEP_S
    active = [r for r, v in zip(rows, vis[:, peak]) if v]
    stats = {
        "service_date": day.strftime("%Y-%m-%d"), "weekday": day.strftime("%A"),
        "service_ids": sorted(services), "feed_version": feed.feed_version,
        "feed_covers": [feed.feed_start_date, feed.feed_end_date],
        "window": "17:00-17:15 PST", "sample_step_s": STEP_S,
        "trips_in_window_systemwide": in_window, "trips_retrieved": in_window,
        "trips_drawn": len(rows), "trips_outside_city_limits": outside,
        "trips_in_window_in_city": len(rows),
        "light_rail_trips_in_city": int(rail.sum()), "bus_trips_in_city": int((~rail).sum()),
        "routes_in_city": {"light_rail": sorted({r["route"] for r in rows if r["rail"]}),
                           "bus": sorted({r["route"] for r in rows if not r["rail"]}, key=lambda r: r.zfill(5))},
        "peak_vehicles": int(n[peak]), "peak_time": f"{at // 3600:02d}:{at % 3600 // 60:02d}:{at % 60:02d}",
        "peak_light_rail": int(vis[rail].sum(0)[peak]), "peak_bus": int(vis[~rail].sum(0)[peak]),
        "peak_distinct_blocks": len({r["block"] for r in active}),
        "min_vehicles": int(n.min()), "trips_dropped_unmatched": dropped,
        "stop_to_shape_offset_m": {"median": round(float(np.median(offsets)), 1), "max": round(float(np.max(offsets)), 1)},
        "speed_mps": {"median": round(float(np.median(speeds)), 1), "p99": round(float(np.percentile(speeds, 99)), 1),
                      "max": round(float(np.max(speeds)), 1)},
    }
    return rows, track, stats
