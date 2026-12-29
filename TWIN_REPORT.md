# City of Sacramento 3D Digital Twin, v1

Branch `citywide`, local only. `master` was not touched, nothing was pushed or deployed. This version adds two City layers, streetlights and 311 hotspots, to the citywide scene, with switches and sources for all five layers.

## Sources

| Layer | Source | Vintage |
|---|---|---|
| Streetlights | https://services5.arcgis.com/54falWtcpty3V47Z/arcgis/rest/services/Street_Lights/FeatureServer/0 | Last edited 2026-12-28 12:33 UTC, fetched 2026-12-29 08:41 UTC |
| 311 hotspots | https://services5.arcgis.com/54falWtcpty3V47Z/arcgis/rest/services/SalesForce311_View/FeatureServer/0 | Last edited 2026-12-29 08:21 UTC, fetched 2026-12-29 08:41 UTC, newest call 07:41 UTC |
| Limits used for clipping | https://services5.arcgis.com/54falWtcpty3V47Z/arcgis/rest/services/City_Boundary/FeatureServer/0 | `DISTRICT = 'CITY OF SACRAMENTO'` |

Buildings (OpenStreetMap, Overture), trees (City) and transit (SacRT) are unchanged: see `CITYWIDE_REPORT.md`.

## Streetlights

| | Count |
|---|---:|
| Service count, downloaded, unique `GISOBJID` | 42,377 each |
| Excluded: outside the city limits | 133 |
| Excluded: no geometry, or repeated id | 0 |
| **Drawn** | **42,244** |

- **Lamp:** HPS 17,089; LED 16,904; MV 6,209; not recorded 1,074; CFL 422; IND 198; MH 125; FLTU 117; GL 97; HPSC 8; MHM 1.
- **Pole:** ORN 13,734; PT 13,520; MA 9,891; SM 3,759; not recorded 543; MA2 264; GL 132; ORN2 117; F48T12 100; CAP 46; CR 45; ALHORN 27; WHARF 26; CAP2 15; HORN 15; WP 6; SOFFIT 4.
- **Owner:** DOT 41,660; Caltrans 212; Parks 172; private (HOA) 172; State 18; RT 4; County 2; Elk Grove 2; Facilities 2.

Data: position, lamp type, wattage, pole type, owner, asset ID, commission date. **Not data:** pole height and form (one per pole type), mast arm direction (towards the nearest street within 40 m; 411 lights have none that close), and the lamp being on. Every light is drawn lit. Codes whose meaning is not certain are shown as bare codes.

**Commission dates are weak.** 30,830 lights (72.98%) share 2012-01-23, which looks like the day records were loaded. The card says so.

## 311 hotspots

- **Date field:** `DateCreated`, when the call was logged, not `DateClosed`.
- **Windows:** Pacific calendar days, all ending 2026-12-29 and including that part-day. 30 days from 2026-11-30, 90 days from 2026-10-01, 12 months from 2025-12-29 (366 calendar days, because both end dates count).
- **Privacy:** `Address`, `CrossStreet` and `SFTicketID` are never requested. The app file holds only counts per hexagon and category, plus dates. No call has a position of its own, though a hexagon can hold a single call.

| | 30 days | 90 days | 12 months |
|---|---:|---:|---:|
| Downloaded | 37,911 | 130,003 | 615,782 |
| **Counted in hexagons** | **29,960** | **104,260** | **497,758** |
| Busiest hexagon | 374 | 1,077 | 7,538 |

12 months reconciled: service count 615,782 = downloaded 615,782 = 497,758 counted + 90,518 without a location + 27,506 outside the limits + 0 repeated `ReferenceNumber`.

| Top categories (`CategoryLevel1`, ranked over 12 months) | 30 days | 90 days | 12 months |
|---|---:|---:|---:|
| Solid Waste | 7,388 | 29,366 | 151,460 |
| Homeless Camp - Primary | 6,627 | 20,360 | 95,064 |
| Animal Control | 3,161 | 9,981 | 46,646 |
| Code Enforcement | 2,469 | 9,063 | 46,190 |
| Homeless Camp | 2,027 | 6,712 | 32,733 |
| Parking | 1,752 | 5,931 | 25,315 |
| Other (the City's own category) | 1,796 | 5,541 | 24,813 |
| Streets | 1,334 | 4,609 | 19,142 |
| Water | 658 | 2,164 | 10,985 |
| Facilities | 536 | 1,710 | 7,636 |
| All remaining categories | 2,212 | 8,823 | 37,774 |

4,407 hexagons, centres 250 m apart: 4,266 centred inside the limits, 141 only touching them.

**Read with care:**
- The map shows where calls were logged, not how common a problem is. Calls depend on who calls.
- 14.7% of calls have no location and are missing from the map, mostly Other (44,145), Review (17,135) and Animal Control (12,223).
- In 50 hexagons most calls share one identical point. The tallest column is one of these: 7,392 Animal Control calls at a single point in 12 months, either a busy site or a default location. The card says so.

## Payload

| Layer | Overview | Tiles | Total |
|---|---:|---:|---:|
| Base map | 1,199,772 B | | 1,199,772 B |
| Buildings and local streets | 423,620 B | 8,589,484 B | 9,013,104 B |
| Trees | 90,959 B | 842,976 B | 933,935 B |
| Transit | 213,845 B | | 213,845 B |
| **Streetlights** | 255,821 B | 675,904 B | **931,725 B** |
| **311**, loaded only when switched on or in the film | | | **363,982 B** (86,533 gzipped) |
| **Everything** | | | **12,656,363 B** |

163 tiles, 620 files, 10.11 MB. The same figures are in `public/data/stats.json` under `payload.layers`.

## Speed

RTX 5060 Laptop GPU, headless Chromium, nothing else running. Milliseconds per frame, uncapped; every view held 60 fps on screen, the display cap.

| | Desktop 1440x900: median / 95th percentile | Phone layout 390x844: median / 95th percentile |
|---|---:|---:|
| Citywide | 3.2 / 4.1 | 2.7 / 4.9 |
| Neighborhood | 4.8 / 5.4 | 3.2 / 3.6 |
| Street | 4.1 / 6.2 | 3.0 / 6.7 |
| Citywide with 311 | 3.6 / 5.6 | 2.8 / 3.8 |
| Street with 311 | 4.4 / 5.6 | 3.3 / 5.3 |

**The phone column ran on the laptop GPU. No real phone has been tested.**

## Verification

| | Result |
|---|---|
| `npm run build` | Passed, no TypeScript errors. A copy without any City files also built, in 26 s, fetching them itself, with the same streetlight and 311 counts |
| `npm run data` | Passed from cached downloads; every output file identical |
| `npm run check` | All parts passed: data, film, desktop, phone emulation, layers on both, speed. No console or page errors |
| `npm run render` | H.264, yuv420p, 1080x1920, 30 fps, 600 frames, 20.0 s |
| `npm run record:twin` | H.264, yuv420p, 1080x1920, 30 fps, 1,130 frames, 37.7 s |
| `npm run record` | Still works, run in a scratch copy so the earlier video was kept |

The checks cover: counts and file contents, no address or ticket text in the 311 file, each switch changing the state and the picture, sources for all five layers, the three windows, a category filter, both cards, touch targets of at least 40 px, and no overlap between panels.

Testing found two bugs, both fixed:
- **A tap exactly on a pole's axis did nothing.** A rounding error made the distance not a number.
- **The film was not fully repeatable.** Overlapping twigs, lamps and roof edges could draw in a different order from one run to the next. The order is now fixed. What remains is GPU rounding: in the final run 9 of 8,294,400 values differed, by one level. The check allows 24, up from 6, because one page drawing the same frame twice already differs by up to 7.

One unexplained result: "compass turns the view north" failed once while several tests shared the GPU. It passed in the three desktop runs after that, and I did not find the cause.

## What the pictures look like

- **Frame 1, whole city with 311:** hot areas and the leading category in each are clear at a glance. Downtown is the weak spot: pale Parking columns, lights and transit pile up there and wash out. Under the columns the streetlights are only fine dots.
- **Frame 2, Midtown:** white LED at one crossing, amber sodium on the next streets. The difference is obvious. Many blocks have no light nearby and are very dark.
- **Frame 3, street level:** the lamp, its pool, the ground ring and the card are all clear. Trees up close are visibly low-polygon and the ground is empty.
- **Column height** is the square root of the count, so ten times the calls is about three times the height. It is scaled to the busiest column on show and to the camera height, so do not compare heights between windows or filters. Use the card.
- **Colours:** ten categories are too many to tell apart by colour alone, above all with colour-blind vision. The card and filter always name the category.
- **Film:** the 311 wave crosses the horizon late in the shot. From that low camera it reads as coloured haze more than as columns.
- **Recording:** real mouse and keyboard input with a drawn pointer, captured frame by frame, so it does not show real loading times.
