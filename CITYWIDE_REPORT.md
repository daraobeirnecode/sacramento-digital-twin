# Citywide report

Branch `citywide`, local only. Code commit `3be99621bfa83a4c2a04dab79f73a03785eb56a8`; this report is the commit after it. `master` was not touched and nothing was pushed.

## City limits

[City_Boundary/FeatureServer/0](https://services5.arcgis.com/54falWtcpty3V47Z/arcgis/rest/services/City_Boundary/FeatureServer/0), layer `GIS.CITIES_SAC_COUNTY`, `DISTRICT = 'CITY OF SACRAMENTO'`, source SR 2226. One polygon: an outer ring and one hole. 100.63 sq mi by its own area field, 100.60 measured in EPSG:32610. The City's service does the reprojection. Search uses the 129 features of `Neighborhoods/FeatureServer/0`.

The scene origin is unchanged, and the three landmarks are within 0.08 m of their WGS84 positions.

## Reconciled counts

| | Source count | Retrieved | Excluded | Drawn |
|---|---:|---:|---:|---:|
| Buildings, Overture 2026-12-16.0 | 262,690 in the box | 262,690 | 214,685 | 48,005 (only in Overture) |
| Buildings, OSM | no independent count | 182,905 | 60,940 | 121,965 |
| **Buildings, both** | | **445,595** | **275,625** | **169,970** |
| **Trees** | 112,747 | 112,747 | 7,375 | **105,372** |
| **Transit trips, 17:00 to 17:15** | 171 | 171 | 60 | **111** |

- **Buildings excluded:** outside the limits 60,940 (OSM) and 93,086 (Overture); Overture rows for a building OSM already has, 121,597; Overture rows from OSM since deleted there, 2. A building counts as inside by its centroid. Eight straddle the line and are drawn whole.
- **Trees excluded:** vacant site 5,352; unplantable site 609; stump 327; dead 109; outside the limits 973; repeated `GISOBJID` 5.
- **Transit:** the 60 trips never enter the city in the window. Most vehicles at once: 81 at 17:04:00.

## Tiles and payload

| | |
|---|---:|
| Tiles (1.5 km) | 163 (161 with buildings, 140 with trees), 464 files |
| Tile size, all files: min / median / max | 32 B / 56,616 B / 179,378 B |
| All tiles | 9.43 MB |
| Overview (LOD0) | 1.92 MB, 0.92 MB gzipped |
| Total | 11.36 MB |

## Speed

RTX 5060 Laptop GPU, headless Chromium, nothing else on the GPU, pixel ratio 1 on desktop.

| | On screen | Uncapped frame, median | 95th percentile |
|---|---:|---:|---:|
| Desktop 1440x900, citywide | 60 fps | 3.2 ms | 3.9 ms |
| Desktop 1440x900, street | 60 fps | 4.0 ms | 7.6 ms |
| Phone layout 390x844, citywide | 60 fps | 2.7 ms | 3.1 ms |
| Phone layout 390x844, street | 60 fps | 3.0 ms | 3.6 ms |

60 fps is the display cap. **The phone rows ran on the laptop GPU, so they say nothing about a real phone.** Phones get shorter detail distances, a lower pixel ratio and automatic resolution scaling, but none of that has been tried on one.

## Navigation

Done: left-drag pan with the grabbed point pinned; right-drag and Ctrl+left-drag orbit and tilt about the point under the cursor; wheel zoom to the cursor; one-finger pan, pinch, twist and two-finger tilt; live compass, home, zoom buttons; neighborhood, landmark and address search; all the requested keys; tilt limit 84 degrees and a 3 m floor; species card with a ring on the chosen tree.

Limits:
- Anchors are on the flat ground, not on roofs or walls. The camera can pass through buildings.
- Address search uses the US Census Geocoder by JSONP in a sandboxed frame, because it sends no CORS header. The ArcGIS geocoder answered without a token, but its documentation lists one as required, so it is not used. Census finds street addresses, not businesses.
- Detail switches by distance, so shapes can pop slightly as tiles arrive.

## Verification

| | Result |
|---|---|
| `npm run build` | Passed, no TypeScript or bundler errors. A clean checkout without City files also built and gave identical tiles |
| Data and tiles | All counts reconcile; every tile file opened and counted; all trees inside the limits |
| Desktop 1440x900 | Passed: every item in the brief. No console or page errors |
| Phone emulation 390x844 | Passed with real touch events. No console or page errors |
| Film | Passed: same time gives the same picture in two pages; no errors |
| `npm run render` | H.264, yuv420p, 1080x1920, 30 fps, 600 frames, 20.0 s |
| `output/citywide-threejs-nav.mp4` | H.264, yuv420p, 1080x1920, 30 fps, 954 frames, 31.8 s |

## What the pictures look like

- **Frame 1, whole city:** the full limits fit with a margin. Rivers, freeways and transit read clearly. House glow is a soft speckle, not individual houses, and downtown towers barely stand out from this height.
- **Frame 2, Land Park:** William Land Park is easy to read, with bare and evergreen trees distinct. A faint pale band lies near the horizon where overview dots meet the haze.
- **Frame 3, street level:** sharp, with a London plane selected. Trees are clearly brighter than before. Close up, bare crowns show a grainy twig haze, houses are plain flat-roofed boxes, and unlit ground is very dark.
- **Recording:** one continuous session of real mouse and keyboard events, with a drawn pointer. It was captured frame by frame, so it does not show real-time loading; tiles appear sooner than they would on a slow connection.
- **Film:** same shot as before with brighter trees. West Sacramento's buildings are gone because they are outside the limits.
