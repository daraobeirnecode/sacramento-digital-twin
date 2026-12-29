# Sacramento at Blue Hour

The whole City of Sacramento in 3D at blue hour, in a browser: 169,970 buildings, 105,372 City trees drawn by species, 42,244 streetlights, a year of 311 calls, and SacRT's published schedule for 5:00 to 5:15 PM PST on Tuesday, December 15, 2026. It opens on the whole city and streams street detail as you move in. A 20-second vertical film (1080x1920, 30 fps) from Tower Bridge to the State Capitol uses the same scene.

## Run it

Needs Node, Python 3.13, and `ffmpeg` and `ffprobe` on PATH.

```
npm install
npx playwright install chromium
npm run data      # download, process, export to public/data, print the counts (add -- --refresh to download again)
npm run dev       # browser version. ?mode=film opens the film
npm run build     # TypeScript check and production build (makes the City files first if they are missing)
npm run check     # headless tests on the build (run build first). One part only: node scripts/check.mjs desktop
npm run render    # 600 frames, then output/sacramento-blue-hour.mp4
npm run record    # one real navigation session, output/citywide-threejs-nav.mp4 and three frames
npm run record:twin  # the streetlight and 311 layers, output/twin-v1-nav.mp4 and three frames (-- --dry rehearses without recording)
```

City of Sacramento data is never committed. `npm run build` makes the tree and streetlight tiles, 311 hexagons, canopy, city limits, neighborhoods and tile manifest when they are missing, so a fresh clone or a deployment needs the City's service to be up, and those counts can drift from the ones below. Buildings, streets and transit (OpenStreetMap, Overture, SacRT) are committed.

## Moving around

| | Mouse | Touch | Keys |
|---|---|---|---|
| Pan | left-drag | one finger | arrows, W A S D |
| Turn and tilt | right-drag or Ctrl+left-drag | twist two fingers; move two fingers up or down | Q E, R F |
| Zoom towards the pointer | wheel | pinch | + - (screen centre) |
| North, whole city, search | buttons | buttons | N, H, / |

**Layers** switches buildings, trees, transit, streetlights and 311 hotspots (off at first), and lists the source, date, count and limits of each. With 311 on, a bar picks 30 days, 90 days or 12 months and one category.

Click or tap a tree, a streetlight or a 311 column for its details. Search suggests the City's 129 neighborhoods and three landmarks as you type. Enter on a street address asks the US Census Geocoder, so that address leaves the browser. If the service is unreachable, local search still works.

## Verified numbers

All from `public/data/stats.json`. OSM between 2026-12-28 20:36 and 2026-12-29 07:28 UTC (the mirrors differ), Overture 2026-12-16.0, SacRT feed "SEP26 GTFS". `--refresh` shifts the counts slightly.

**City limits:** `City_Boundary`, `DISTRICT = 'CITY OF SACRAMENTO'`, 1 polygon, 100.63 sq mi. Buildings (by centroid), trees and transit are clipped to it.

| Buildings | Count |
|---|---:|
| Retrieved: 182,905 OSM + 262,690 Overture (source count for the box: 262,690) | 445,595 |
| Excluded: outside the city, OSM / Overture | 60,940 / 93,086 |
| Excluded: Overture row for a building OSM already has | 121,597 |
| Excluded: Overture row from OSM, since deleted there | 2 |
| **Drawn** (121,965 from OSM, 48,005 only in Overture) | **169,970** |

| Height method | Count | Share |
|---|---:|---:|
| `osm_height`: OSM `height` tag | 289 | 0.17% |
| `overture_height`: Overture `height` | 145,637 | 85.68% |
| `osm_levels`: OSM levels x 3.2 m | 292 | 0.17% |
| `overture_floors`: Overture floors x 3.2 m | 0 | 0.00% |
| `default`: fixed 6 m | 23,752 | 13.97% |

| Trees (City Maintained Trees, fetched 2026-12-29 07:30 UTC) | Count |
|---|---:|
| Service count, downloaded, unique `ASSET_ID` | 112,747 each |
| Excluded: vacant site / unplantable site | 5,352 / 609 |
| Excluded: stump / dead tree | 327 / 109 |
| Excluded: outside the city limits | 973 |
| Excluded: repeated `GISOBJID` | 5 |
| **Drawn** | **105,372** |

| Archetype | Drawn | Trees |
|---|---|---:|
| Broad round | bare | 47,262 |
| Deciduous oak | bare | 14,699 |
| Small ornamental | bare | 11,447 |
| Conifer | full | 9,271 |
| Upright, columnar | bare | 7,595 |
| Broadleaf evergreen | full | 6,431 |
| Live and cork oak | full | 4,649 |
| Fan palm | full | 2,442 |
| Canary date palm | full | 893 |
| Other or unknown (fallback) | sparse | 683 |

76.87% are deciduous, 0.65% use the fallback shape, and 349 (0.33%) use a default trunk size. Most common: London plane 13,234; valley oak 8,468; Chinese pistache 6,001; Japanese zelkova 4,506; crape myrtle 4,458.

| Transit, Tuesday 2026-12-15, 17:00 to 17:15 PST | |
|---|---|
| Trips running in the whole system, all retrieved | 171 |
| Never inside the city limits in the window | 60 |
| **Drawn** | **111** (18 light rail, 93 bus) |
| Most vehicles at once | 81 at 17:04:00 (13 light rail, 68 bus) |

| Landmark | Latitude, longitude | OSM feature |
|---|---|---|
| Tower Bridge | 38.580622, -121.508519 | way/646981661 |
| Golden 1 Center | 38.580205, -121.499506 | way/313991370 |
| State Capitol | 38.576649, -121.493695 | dome of relation/20084 |

| Streetlights (Street_Lights, fetched 2026-12-29 08:41 UTC) | Count |
|---|---:|
| Service count, downloaded, unique `GISOBJID` | 42,377 each |
| Excluded: outside the city limits | 133 |
| **Drawn** (17,089 HPS, 16,904 LED, 6,209 MV, 2,042 other or not recorded) | **42,244** |

| 311 calls by `DateCreated`, to 2026-12-29 Pacific | 30 days | 90 days | 12 months |
|---|---:|---:|---:|
| Downloaded (12 months equals the service count) | 37,911 | 130,003 | 615,782 |
| **Counted**, in 4,407 hexagons about 250 m wide | **29,960** | **104,260** | **497,758** |

The 118,024 calls left out over 12 months: 90,518 without a location, 27,506 outside the limits. `npm run data -- --as-of=YYYY-MM-DD` moves the end date. Categories, payload per layer and frame times are in `TWIN_REPORT.md`.

**Tiles:** 163 of 1.5 km, 620 files, 10.11 MB. Per tile: 32 B smallest, 61.1 kB median, 186.3 kB largest. Everything together is 12.66 MB, of which streetlights are 0.93 MB and 311 is 0.36 MB, loaded on demand.

## How species become shapes

The table is `pipeline/species_archetypes.json`. The longest matching start of the botanical name wins, so *Quercus suber* beats *Quercus*.

| Archetype | Main species |
|---|---|
| Broad round | Platanus, Ulmus, Celtis, Zelkova, Pistacia, Fraxinus; also Acer, Tilia, Nyssa, Juglans, Populus, Salix |
| Deciduous oak | Quercus, including valley, red, scarlet and blue oak |
| Live and cork oak | Q. agrifolia, wislizeni, suber, virginiana, ilex |
| Upright, columnar | Ginkgo, Pyrus, Liquidambar, Liriodendron; also Taxodium and Metasequoia, which drop their needles |
| Small ornamental | Lagerstroemia, Prunus, Cercis, Malus, Cornus, Japanese and trident maple |
| Broadleaf evergreen | Magnolia grandiflora, camphor, privet, citrus, olive, eucalyptus, evergreen pear |
| Fan palm | Washingtonia, plus Syagrus and Trachycarpus |
| Canary date palm | Phoenix |
| Conifer | Sequoia, Cedrus, Pinus, Cupressus, Calocedrus; also Casuarina, which only looks like one |

- **Names.** 5,269 records without a proper botanical name were matched to another record's common name, 1,042 by a word in the common name, and 395 not at all.
- **Size.** The City records trunk diameter (DBH) as a range, such as "13 to 18" inches. The class midpoint goes into a height and a crown-width curve per archetype. Missing values use the median class of the same archetype. The curves are illustrative, not measured heights.
- **Reuse.** The common-name matching, the DBH classes, the site and stump filter and the genus groups started from Dara's [sac-city-of-trees](https://github.com/daraobeirnecode/sac-city-of-trees).

## What is measured and what is not

- **Only City-maintained trees are drawn.** Trees on State, county and private land are not in the inventory, so Capitol Park looks emptier than it is.
- **Tree positions, species and DBH class are data. Height, crown, branches and bareness are not.** Every deciduous tree is drawn bare, though some still hold leaves in mid-December. 53 riverbank trees fall inside the simplified water outline and stand at water level.

- **Streetlight position, lamp, wattage, pole type and owner are data.** Pole height and shape, arm direction and every lamp being on are not. 73% share one commission date, 2012-01-23, probably a bulk load.
- **311 shows where calls were logged, not how common a problem is.** One in seven has no location. Some columns are mostly one point, which may be a default location. Column height is the square root of the count. No addresses or ticket numbers are downloaded.
- **Overture heights are estimates.** All 145,637 come from Microsoft's machine-learned building data, not a survey. They run low on some towers: 45 buildings have an Overture height far below what their OSM level count implies (Plaza Five Fifty Five is 30 m with 16 levels). The rule puts a height ahead of levels, so those are drawn too short.
- **Vehicles follow the timetable, not GPS.** Positions are interpolated along the route shape between scheduled stops. The feed gives whole minutes, so stops sharing a minute are spread by distance. One second of video is 45 seconds of service. Vehicles and their glow are drawn larger than life.
- **Nothing outside the city limits but context.** West Sacramento and the county pockets show rivers and main roads only. Eight buildings that straddle the line are drawn whole.
- **48,005 footprints are Microsoft's**, detected from imagery and present only in Overture.
- **33 buildings are drawn from OSM 3D parts** (Capitol, Ziggurat and others), but each still counts once.
- **Illustrative, not data:** the citywide glow dots (one per 75 m cell with buildings or trees), which windows are lit, lighting and sky colours, Tower Bridge truss and portal detail (footprint and 49 m height are from OSM), and the Capitol cupola between the mapped 46 m dome and the tagged 64 m height. The ground is flat.

## How it works

- **Overview first.** Limits, rivers, main roads, transit, the 15,104 largest or tallest buildings as boxes, and soft dots for house glow and tree cover load at once.
- **Then tiles** (`src/tiles.ts`): nearest and visible first, six requests at a time, least recently used dropped. Each has up to four files: boxes and local streets, full footprints, trees, and streetlights. A web worker (`src/tile.worker.ts`) builds the meshes.
- **Reach.** Boxes and simple crowns load within 7 km, footprints within 2.4 km, and species-shaped trees are drawn within 1 km. On phones: 3.8 km, 1.1 km and 420 m. If frames are slow, the resolution drops.
- `src/navigate.ts` is the camera, `src/hud.ts` the buttons and search, `src/geocode.ts` the address lookup, `src/explore.ts` the tree legend and the cards, `src/layers.ts` the Layers panel and 311 bar, `src/streetlights.ts` and `src/calls311.ts` the two City layers.
- `src/timeline.ts` holds the one time value that drives the film's camera, clock and vehicles. The film loads every tile in reach first, so a frame depends only on its own time.
- `pipeline/` is Python for buildings, base map and transit, then `trees.mjs`, `streetlights.mjs` and `calls311.mjs`, plain Node so that a deployment can run them without Python.

## Credits

Data: OpenStreetMap contributors (ODbL), Overture Maps Foundation, Sacramento Regional Transit GTFS, City of Sacramento (city limits, neighborhoods, City Maintained Trees, Street Lights and 311 requests, [data.cityofsacramento.org](https://data.cityofsacramento.org)). Address search: US Census Geocoder. Style inspired by Milan Janosov's blue-hour city videos. Typeface: Barlow (OFL).
