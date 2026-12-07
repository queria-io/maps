"""Build the maps tileset dataset.

1. basemap: cut the Japan extent from the Protomaps daily global build (pmtiles extract)
2. boundaries: write the Queria nlftp and e_stat boundaries and make tiles that tippecanoe can color by area code.
      Also write prefecture and municipality extents to data/extents.csv
3. zoning, land_price, mesh_250m: make tiles of public data to overlay on the map, from Queria's mlit, reinfolib and area_profile
4. Put the tilesets in data/assets/<sha256>, list them in data/tiles.jsonl and make a table with dbt

Needs pmtiles, tippecanoe and tile-join (scripts/build.sh installs them if missing).
"""

import hashlib
import json
import logging
import shutil
import subprocess
import urllib.request
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import duckdb
from dbt.cli.main import dbtRunner

DATA = Path("data")
PROTOMAPS = "https://build.protomaps.com"
# South to Okinotorishima, east to Minamitorishima. Sea tiles have no content, so a wide extent adds almost nothing
BBOX = "122.5,20.2,154.1,45.7"
BASEMAP_MAXZOOM = 14
QUERIA = "https://data.queria.io/datasets/queria"
# Layer name, table, area code column, zoom range
BOUNDARIES = (
    ("prefecture", "nlftp.boundary.prefecture", "prefecture_code", 0, 10),
    ("city", "nlftp.boundary.municipality", "lg_code", 4, 12),
    ("small_area", "e_stat.boundary.small_area", "key_code", 10, 13),
)
BOUNDARY_SOURCES = ["https://queria.io/datasets/queria/nlftp", "https://queria.io/datasets/queria/e_stat"]
BOUNDARY_ATTRIBUTION = (
    '<a href="https://nlftp.mlit.go.jp/ksj/">National Land Numerical Information (MLIT)</a> '
    '<a href="https://www.e-stat.go.jp/gis">e-Stat</a>'
)
TIPPECANOE = [
    "--force", "--no-feature-limit", "--no-tile-size-limit", "--detect-shared-borders",
    "--no-tiny-polygon-reduction", "-y", "code", "-P", "-q",
]  # fmt: skip

# The groups of places the map colors and filters by, from the first two digits of the industry code (JSIC)
POI_GROUPS = {
    "food": ["76", "77"], "grocery": ["58"], "retail": ["56", "57", "59", "60", "61"], "medical": ["83"],
    "care": ["85"], "education": ["81", "82"], "lodging": ["75"], "beauty": ["78"], "leisure": ["80"],
    "finance": ["62", "63", "64", "65", "66", "67"], "auto": ["89"], "public": ["97", "98"],
}  # fmt: skip
# Places with no one there (ATMs, parking, lockers, vending machines and the like), as places.queria.io types them.
# They go in the "facility" group, which the map hides unless asked for
POI_UNATTENDED = ("atm", "parking", "parcel_locker", "rental_kiosk", "photo_booth", "unattended_facility")
POI_GROUP = (
    f"CASE WHEN primary_type IN ({', '.join(map(repr, POI_UNATTENDED))}) THEN 'facility' "
    + " ".join(f"WHEN left(industry_code, 2) IN ({', '.join(repr(c) for c in codes)}) THEN '{g}'" for g, codes in POI_GROUPS.items())
    + " WHEN industry_code IS NOT NULL THEN 'services' ELSE 'other' END"
)
# Places that show from zoom 10, and from 12 (with the chains). The rest show from 14
POI_RANK_1 = (
    "hospital", "college_university", "shopping_mall", "department_store", "museum", "airport",
    "stadium_arena", "zoo", "amusement_park",
)  # fmt: skip
POI_RANK_2 = (
    "elementary_school", "middle_school", "high_school", "supermarket", "hotel", "government_office",
    "post_office", "bank_or_credit_union", "gas_station", "library",
)  # fmt: skip
# Not shops or facilities: left out of the layer
POI_SKIP = ("bus_stop", "evacuation_site", "lake")
# Overlay layers: name, source dataset, SQL, min and max zoom, extra tippecanoe arguments
OVERLAYS = (
    (
        "zoning", ["mlit"],
        """SELECT type_code AS type, translate(type_name, '１２', '12') AS name,
            CAST(building_coverage_ratio AS INTEGER) AS bcr, CAST(floor_area_ratio AS INTEGER) AS far,
            city_code, geometry
        FROM mlit.city_planning.use_districts WHERE type_code IS NOT NULL AND geometry IS NOT NULL
        ORDER BY city_code, type_code""",
        8, 14, ["--no-tile-size-limit", "--detect-shared-borders", "--no-tiny-polygon-reduction"],
    ),
    (
        "land_price", ["reinfolib"],
        """SELECT point_id AS id, land_price_type_name AS kind, year, current_price AS price, change_rate,
            use_category AS use, location AS address, ST_Point(longitude, latitude) AS geometry
        FROM reinfolib.main.mart_land_prices
        QUALIFY year = max(year) OVER (PARTITION BY land_price_type)
        ORDER BY id, kind""",
        8, 14, ["--no-tile-size-limit", "-r1"],
    ),
    (
        "mesh_250m", ["area_profile"],
        # A quarter-grid (4th-division) mesh cell is 7.5 arcsec of latitude by 11.25 arcsec of longitude. Build the shape from the center
        """SELECT mesh_code AS code, census_population AS population, census_households AS households,
            census_aged_65_over_rate AS aged_65_over_rate, facility_count,
            ST_MakeEnvelope(longitude - 1 / 640, latitude - 1 / 960, longitude + 1 / 640, latitude + 1 / 960) AS geometry
        FROM area_profile.profile.mesh_250m ORDER BY code""",
        9, 13, ["--no-tile-size-limit", "--no-tiny-polygon-reduction", "--no-simplification"],
    ),
    (
        "poi", ["places"],
        # The places of places.queria.io, with its place_id, so a click can ask the API for the details
        f"""SELECT place_id AS id, name, {POI_GROUP} AS "group", primary_type AS type, brand,
            CASE
                WHEN primary_type IN ({", ".join(map(repr, POI_RANK_1))}) THEN 1
                WHEN brand IS NOT NULL OR primary_type IN ({", ".join(map(repr, POI_RANK_2))}) THEN 2
                ELSE 3
            END AS rank,
            ST_Point(lng, lat) AS geometry
        FROM places.main.place
        WHERE kind = 'poi' AND primary_type NOT IN ({", ".join(map(repr, POI_SKIP))}) AND lng IS NOT NULL
        ORDER BY rank, id""",
        # Up to zoom 16: at 14, a tile of a dense city center holds twice the places a tile can keep
        10, 16,
        # Keep each rank to its zooms, and drop the densest places where a tile still gets too big
        ["-r1", "--drop-densest-as-needed", "-j", json.dumps({"poi": [
            "any", [">=", "$zoom", 14], ["all", [">=", "$zoom", 12], ["<=", "rank", 2]], ["==", "rank", 1],
        ]})],
    ),
)  # fmt: skip
OVERLAY_SOURCES = {
    "mlit": "https://queria.io/datasets/queria/mlit",
    "reinfolib": "https://queria.io/datasets/queria/reinfolib",
    "area_profile": "https://queria.io/datasets/queria/area_profile",
    "places": "https://queria.io/datasets/queria/places",
}
OVERLAY_ATTRIBUTION = {
    "zoning": '<a href="https://www.mlit.go.jp/toshi/tosiko/toshi_tosiko_tk_000087.html">City Planning GIS Data (MLIT)</a>',
    "land_price": '<a href="https://www.reinfolib.mlit.go.jp/">Real Estate Information Library (MLIT)</a>',
    "mesh_250m": '<a href="https://www.e-stat.go.jp/gis">2020 Population Census (Statistics Bureau of Japan)</a>',
    "poi": '<a href="https://queria.io/datasets/queria/places">Queria Places</a>',
}
OVERLAY_TIPPECANOE = ["--force", "--no-feature-limit", "-P", "-q"]

logging.basicConfig(level=logging.INFO, format="%(message)s", force=True)
logger = logging.getLogger("maps")


def run(*args: str) -> None:
    subprocess.run(args, check=True)


def exists(url: str) -> bool:
    req = urllib.request.Request(url, method="HEAD", headers={"User-Agent": "maps-build"})
    try:
        with urllib.request.urlopen(req):
            return True
    except OSError:
        return False


def latest_protomaps() -> str:
    """Date (YYYYMMDD) of the newest daily build in the last 8 days. About one week is kept, and today's may not exist yet"""
    today = datetime.now(timezone.utc).date()
    days = (today - timedelta(days=i) for i in range(8))
    found = next((d for d in days if exists(f"{PROTOMAPS}/{d:%Y%m%d}.pmtiles")), None)
    if not found:
        raise SystemExit("no Protomaps build in the last 8 days")
    return f"{found:%Y%m%d}"


def basemap() -> tuple[Path, dict]:
    day = latest_protomaps()
    url = f"{PROTOMAPS}/{day}.pmtiles"
    out = DATA / "basemap.pmtiles"
    logger.info("basemap: %s", url)
    run("pmtiles", "extract", url, str(out), f"--bbox={BBOX}", f"--maxzoom={BASEMAP_MAXZOOM}", "--download-threads=8")
    return out, {"source_date": date(int(day[:4]), int(day[4:6]), int(day[6:])).isoformat(), "source_urls": [url]}


def boundaries() -> tuple[Path, dict]:
    con = duckdb.connect()
    con.sql("INSTALL spatial; LOAD spatial; INSTALL ducklake; INSTALL httpfs")
    con.sql(f"ATTACH 'ducklake:{QUERIA}/nlftp/metadata.db' AS nlftp (READ_ONLY)")
    con.sql(f"ATTACH 'ducklake:{QUERIA}/e_stat/metadata.db' AS e_stat (READ_ONLY)")
    layers = []
    for layer, table, key, minzoom, maxzoom in BOUNDARIES:
        logger.info("boundaries: %s", table)
        lines, tiles = DATA / f"{layer}.geojsonl", DATA / f"{layer}.pmtiles"
        con.sql(f"""COPY (SELECT CAST({key} AS VARCHAR) AS code, geometry FROM {table} ORDER BY code)
            TO '{lines}' (FORMAT GDAL, DRIVER 'GeoJSONSeq')""")
        run("tippecanoe", *TIPPECANOE, "-o", str(tiles), "-l", layer, f"-Z{minzoom}", f"-z{maxzoom}", str(lines))
        lines.unlink()
        layers.append(str(tiles))
    con.sql(f"""
        COPY (
            SELECT code, ST_XMin(e) AS west, ST_YMin(e) AS south, ST_XMax(e) AS east, ST_YMax(e) AS north
            FROM (
                SELECT CAST(code AS VARCHAR) AS code, ST_Extent_Agg(geometry) AS e FROM (
                    SELECT prefecture_code AS code, geometry FROM nlftp.boundary.prefecture
                    UNION ALL SELECT lg_code, geometry FROM nlftp.boundary.municipality
                ) GROUP BY ALL
            ) ORDER BY code
        ) TO '{DATA / "extents.csv"}' (HEADER)
    """)
    out = DATA / "boundaries.pmtiles"
    # Zoom ranges differ per layer, so a "mismatched maxzooms" warning appears; this is intended
    run(
        "tile-join", "--force", "-q", "--no-tile-size-limit", "-n", "boundaries", "-N", "", "-A", BOUNDARY_ATTRIBUTION,
        "-o", str(out), *layers,
    )  # fmt: skip
    for layer in layers:
        Path(layer).unlink()
    return out, {"source_date": datetime.now(timezone.utc).date().isoformat(), "source_urls": BOUNDARY_SOURCES}


def overlay(name: str, datasets: list[str], sql: str, minzoom: int, maxzoom: int, args: list[str]):
    """Make a tileset to overlay on the map from a table of a Queria dataset"""

    def make() -> tuple[Path, dict]:
        con = duckdb.connect()
        con.sql("INSTALL spatial; LOAD spatial; INSTALL ducklake; INSTALL httpfs")
        for dataset in datasets:
            con.sql(f"ATTACH 'ducklake:{QUERIA}/{dataset}/metadata.db' AS {dataset} (READ_ONLY)")
        logger.info("%s: %s", name, ", ".join(datasets))
        lines, out = DATA / f"{name}.geojsonl", DATA / f"{name}.pmtiles"
        con.sql(f"COPY ({sql}) TO '{lines}' (FORMAT GDAL, DRIVER 'GeoJSONSeq')")
        run(
            "tippecanoe", *OVERLAY_TIPPECANOE, *args, "-o", str(out), "-l", name, "-n", name,
            "-A", OVERLAY_ATTRIBUTION[name], f"-Z{minzoom}", f"-z{maxzoom}", str(lines),
        )  # fmt: skip
        lines.unlink()
        sources = [OVERLAY_SOURCES[d] for d in datasets]
        return out, {"source_date": datetime.now(timezone.utc).date().isoformat(), "source_urls": sources}

    return make


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def store(name: str, path: Path, info: dict) -> dict:
    """Put the tileset in assets and return one main.tiles row"""
    run("pmtiles", "verify", str(path))
    digest = sha256(path)
    target = DATA / "assets" / digest
    shutil.move(path, target)
    return {"name": name, "sha256": digest, "bytes": target.stat().st_size, **info}


def dbt_build() -> None:
    dbt = dbtRunner()
    for args in (["deps"], ["build"], ["docs", "generate"]):
        if not dbt.invoke(args).success:
            raise SystemExit(f"dbt {args[0]} failed")


def main() -> None:
    (DATA / "assets").mkdir(parents=True, exist_ok=True)
    makers = [("basemap", basemap), ("boundaries", boundaries), *((o[0], overlay(*o)) for o in OVERLAYS)]
    rows = [store(name, *make()) for name, make in makers]
    (DATA / "tiles.jsonl").write_text("".join(json.dumps(r) + "\n" for r in rows))
    dbt_build()


if __name__ == "__main__":
    main()
