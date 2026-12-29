"""Study area, sources and rules. Everything that changes the numbers lives here."""
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "raw"
OUT = ROOT / "public" / "data"

# Box around the City of Sacramento limits (the polygon itself does the clipping).
WEST, SOUTH, EAST, NORTH = -121.562, 38.436, -121.361, 38.687
# Rivers and main roads only, so they run on past the city limits into the haze.
CONTEXT = (-121.760, 38.330, -121.160, 38.790)

CRS = "EPSG:32610"
# Scene origin, fixed since the first downtown version. Moving it would move every landmark.
ORIGIN = (631525, 4271362)
TILE_M = 1500
OVERTURE_RELEASE = "2026-12-16.0"
GTFS_URL = "https://apps.sacrt.com/gtfs/srtd/google_transit.zip"
CITY = "https://services5.arcgis.com/54falWtcpty3V47Z/arcgis/rest/services"
OVERPASS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
]

LEVEL_M = 3.2
DEFAULT_M = 6.0

SERVICE_DATE = "20261215"  # a Tuesday
WINDOW = (17 * 3600, 17 * 3600 + 15 * 60)
LEAD_S = 60  # sampled before the window opens so trails exist on the first frame
STEP_S = 2
