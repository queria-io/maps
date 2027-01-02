"""Build the maps tileset dataset.

1. basemap: cut the Japan extent from the Protomaps daily global build (pmtiles extract)
2. boundaries: write the Queria nlftp and e_stat boundaries and make tiles that tippecanoe can color by area code.
      Also write prefecture and municipality extents to data/extents.csv
3. zoning, land_price, mesh_250m, poi: make tiles of public data to overlay on the map, from Queria's mlit, reinfolib, area_profile and places
4. <dataset>_<schema> (nlftp_hazard and so on): make one tileset of a schema of a Queria dataset, a layer per table
5. geocoder_coverage: how far the geocoder resolves the land number of each parcel of the land registry map,
      by municipality and small area (shares) and by geocoded point
6. municipal_parcel: the parcel maps published by municipalities, from Queria's municipal_chiban
7. building_population: the estimated residents of each building, from Queria's population_estimates
8. parcel and building: make zoom-8 section archives and a PMTiles archive that indexes them
   Tilesets 1 to 7 are made whole, one job each (--tileset). --plan picks those whose source tables or recipe changed
9. Put the archives in data/assets/<sha256>, list them in data/tiles.jsonl and data/tile_sections.jsonl, and build the tables with dbt

Needs pmtiles, tippecanoe and tile-join (scripts/build.sh installs them if missing).
"""

import argparse
import gzip
import hashlib
import inspect
import json
import logging
import math
import os
import shutil
import sqlite3
import subprocess
import urllib.request
from contextlib import contextmanager
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory

import duckdb
from dbt.cli.main import dbtRunner

import atlas_catalog
from section_archive import has_tiles, write_section_archive
from section_inputs import source_index, table_files

DATA = Path("data")
PROTOMAPS = "https://build.protomaps.com"
# South to Okinotorishima, east to Minamitorishima. Sea tiles have no content, so a wide extent adds almost nothing
BBOX = "122.5,20.2,154.1,45.7"
BASEMAP_MAXZOOM = 14
CELL_ZOOM = 8
CELL_COUNT = 1 << CELL_ZOOM
MERCATOR_MAX_LAT = math.degrees(math.atan(math.sinh(math.pi)))
TIPPECANOE_NO_DATA = 110
QUERIA = "https://data.queria.io/datasets/queria"
# Layer name, table, area code column, zoom range
BOUNDARIES = (
    ("prefecture", "nlftp.boundary.prefectures", "prefecture_code", 0, 10),
    ("city", "nlftp.boundary.municipalities", "city_code", 4, 12),
    ("small_area", "e_stat.boundary.small_area_boundaries", "key_code", 10, 13),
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
# Places the basemap labels with their place_id: stations, and public buildings by type with their icon group.
# Names in Latin letters only are left out: the basemap is labeled in Japanese
LANDMARK_TYPES = {
    "government_office": "public", "courthouse": "public", "police_station": "public", "fire_station": "public",
    "library": "public", "hospital": "medical", "elementary_school": "education", "middle_school": "education",
    "high_school": "education", "college_university": "education", "museum": "leisure",
}  # fmt: skip
LANDMARK_GROUP = (
    "CASE WHEN kind = 'station' THEN 'station' "
    + " ".join(f"WHEN primary_type = '{t}' THEN '{g}'" for t, g in LANDMARK_TYPES.items())
    + " END"
)
# Overlay layers: name, tables read, SQL, min and max zoom, extra tippecanoe arguments
OVERLAYS = (
    (
        "zoning", ["mlit.city_planning.use_districts"],
        """SELECT type_code AS type, translate(type_name, '１２', '12') AS name,
            CAST(building_coverage_ratio AS INTEGER) AS bcr, CAST(floor_area_ratio AS INTEGER) AS far,
            city_code, geometry
        FROM mlit.city_planning.use_districts WHERE type_code IS NOT NULL AND geometry IS NOT NULL
        ORDER BY city_code, type_code""",
        8, 14, ["--no-tile-size-limit", "--detect-shared-borders", "--no-tiny-polygon-reduction"],
    ),
    (
        "land_price", ["reinfolib.real_estate.land_prices"],
        """SELECT point_id AS id, land_price_type_name AS kind, year, current_price AS price, change_rate,
            use_category AS use, location AS address, ST_Point(longitude, latitude) AS geometry
        FROM reinfolib.real_estate.land_prices
        QUALIFY year = max(year) OVER (PARTITION BY land_price_type)
        ORDER BY id, kind""",
        8, 14, ["--no-tile-size-limit", "-r1"],
    ),
    (
        "mesh_250m", ["area_profile.profile.indicators_by_mesh_250m"],
        # A quarter-grid (4th-division) mesh cell is 7.5 arcsec of latitude by 11.25 arcsec of longitude. Build the shape from the center
        """SELECT mesh_code AS code, census_population AS population, census_households AS households,
            census_aged_65_over_rate AS aged_65_over_rate, facility_count,
            ST_MakeEnvelope(longitude - 1 / 640, latitude - 1 / 960, longitude + 1 / 640, latitude + 1 / 960) AS geometry
        FROM area_profile.profile.indicators_by_mesh_250m ORDER BY code""",
        9, 13, ["--no-tile-size-limit", "--no-tiny-polygon-reduction", "--no-simplification"],
    ),
    (
        "poi", ["places.search.places"],
        # The places of places.queria.io, with its place_id, so a click can ask the API for the details
        f"""SELECT place_id AS id, name, {POI_GROUP} AS "group", primary_type AS type, brand,
            CASE
                WHEN primary_type IN ({", ".join(map(repr, POI_RANK_1))}) THEN 1
                WHEN brand IS NOT NULL OR primary_type IN ({", ".join(map(repr, POI_RANK_2))}) THEN 2
                ELSE 3
            END AS rank,
            ST_Point(longitude, latitude) AS geometry
        FROM places.search.places
        WHERE kind = 'poi' AND primary_type NOT IN ({", ".join(map(repr, POI_SKIP))}) AND longitude IS NOT NULL
        ORDER BY rank, id""",
        # Up to zoom 16: at 14, a tile of a dense city center holds twice the places a tile can keep
        10, 16,
        # Keep each rank to its zooms, and drop the densest places where a tile still gets too big
        ["-r1", "--drop-densest-as-needed", "-j", json.dumps({"poi": [
            "any", [">=", "$zoom", 14], ["all", [">=", "$zoom", 12], ["<=", "rank", 2]], ["==", "rank", 1],
        ]})],
    ),
    (
        # Not an overlay: every style draws it. Government offices are those of the national list of public
        # offices and those with a Wikidata item: the municipal lists of public property also name closed roads,
        # plots and storerooms, and the other sources name rooms, desks and events as offices.
        # Rank 1 (stations) shows from zoom 12, 2 (offices, police, fire, courts, libraries, hospitals and
        # universities) from 14 and 3 (schools and museums) from 15
        "landmark", ["places.search.places"],
        f"""SELECT place_id AS id, name, kind, primary_type AS type, {LANDMARK_GROUP} AS "group", lines,
            CASE
                WHEN kind = 'station' THEN 1
                WHEN wikidata_id IS NOT NULL OR primary_type NOT IN
                    ('elementary_school', 'middle_school', 'high_school', 'museum') THEN 2
                ELSE 3
            END AS rank,
            ST_Point(longitude, latitude) AS geometry
        FROM places.search.places
        WHERE (kind = 'station' OR primary_type IN ({", ".join(map(repr, LANDMARK_TYPES))}))
            AND (primary_type <> 'government_office' OR source = 'public' OR wikidata_id IS NOT NULL)
            AND regexp_matches(name, '[\\p{{Han}}\\p{{Hiragana}}\\p{{Katakana}}]') AND longitude IS NOT NULL
        ORDER BY rank, coalesce(importance, 0) DESC, id""",
        12, 16, ["-r1", "--drop-densest-as-needed", "-j", json.dumps({"landmark": [
            "any", [">=", "$zoom", 15], ["all", [">=", "$zoom", 14], ["<=", "rank", 2]], ["==", "rank", 1],
        ]})],
    ),
    (
        # Every cell, also where liquefaction is unlikely: a place without a cell has not been assessed
        "liquefaction", ["reinfolib.disaster.liquefaction_tendency_by_mesh_250m"],
        """SELECT mesh_code AS code, liquefaction_level AS level, landform, geom AS geometry
        FROM reinfolib.disaster.liquefaction_tendency_by_mesh_250m ORDER BY code""",
        10, 13, ["--no-tile-size-limit", "--no-tiny-polygon-reduction", "--no-simplification"],
    ),
    (
        # The latest year. The source gives the passengers of an operator's lines at a station on one row of them;
        # note names the lines the number has in it. The rows without a number are left out
        "station_passengers", ["nlftp.railway.passengers_by_station_annual"],
        """SELECT station_code, station_name AS name, operator, line_name AS line, passenger_count AS passengers, year,
            note, geometry
        FROM nlftp.railway.passengers_by_station_annual
        WHERE year = (SELECT max(year) FROM nlftp.railway.passengers_by_station_annual) AND passenger_count IS NOT NULL
        ORDER BY passengers DESC, station_code, line""",
        8, 14, ["--no-tile-size-limit", "-r1"],
    ),
)  # fmt: skip
OVERLAY_SOURCES = {
    "mlit": "https://queria.io/datasets/queria/mlit",
    "reinfolib": "https://queria.io/datasets/queria/reinfolib",
    "area_profile": "https://queria.io/datasets/queria/area_profile",
    "places": "https://queria.io/datasets/queria/places",
    "nlftp": "https://queria.io/datasets/queria/nlftp",
    "gsi": "https://queria.io/datasets/queria/gsi",
}
OVERLAY_ATTRIBUTION = {
    "zoning": '<a href="https://www.mlit.go.jp/toshi/tosiko/toshi_tosiko_tk_000087.html">City Planning GIS Data (MLIT)</a>',
    "land_price": '<a href="https://www.reinfolib.mlit.go.jp/">Real Estate Information Library (MLIT)</a>',
    "mesh_250m": '<a href="https://www.e-stat.go.jp/gis">2020 Population Census (Statistics Bureau of Japan)</a>',
    "poi": '<a href="https://queria.io/datasets/queria/places">Queria Places</a>',
    "landmark": '<a href="https://queria.io/datasets/queria/places">Queria Places</a>',
    "liquefaction": '<a href="https://www.reinfolib.mlit.go.jp/">Real Estate Information Library (MLIT)</a>',
    "station_passengers": '<a href="https://nlftp.mlit.go.jp/ksj/">National Land Numerical Information (MLIT)</a>',
}
OVERLAY_TIPPECANOE = ["--force", "--no-feature-limit", "-P", "-q"]
# Where a tile of areas gets too big, the smallest areas are merged into their neighbors or dropped
AREAS = ["--coalesce-smallest-as-needed", "--drop-smallest-as-needed", "--detect-shared-borders"]
# Tilesets of whole datasets: one per source dataset, named <dataset>_<schema>. Each layer has a fixed name of its
# own, and the table it reads is given next to its columns. The attributes are those columns, named as in the table,
# so a click can look the feature up in the table. Tileset name, dataset, schema, min and max zoom, extra tippecanoe
# arguments, layers. A layer is {layer name: (table, columns)}, or (table, columns, min zoom, max zoom, tippecanoe
# arguments) to be tiled on its own and joined in
DATASET_TILESETS = (
    (
        # From zoom 10: below it the tiles of the whole country do not fit even with the smallest areas dropped
        "nlftp_hazard", "nlftp", "hazard", 10, 14,
        AREAS,
        {
            # Tens of millions of small areas: keeping each tile to 500 KB takes hours of retries from zoom 10.
            # So they are tiled on their own from zoom 12, with no tile size limit (the largest tile is about 2.6 MB)
            "flood_inundation": ("flood_inundation_areas", ["river_code", "river_name", "depth_rank"], 12, 14, ["--no-tile-size-limit", "--detect-shared-borders"]),
            # As many and as small as those of flood_inundation
            "flood_duration": ("flood_duration_areas", ["river_code", "river_name", "duration_rank"], 12, 14, ["--no-tile-size-limit", "--detect-shared-borders"]),
            # On its own, so that its areas do not add to the tiles in which the smallest areas are dropped
            "flood_collapse": ("flood_collapse_areas", ["river_code", "river_name", "hazard_class"], 10, 14, AREAS),
            "multi_stage_flood_inundation": ("multi_stage_flood_inundation_areas", [
                "river_system_code", "rainfall_probability_denominator", "depth_rank_6", "depth_min_m", "depth_max_m",
            ]),
            "pluvial_flood_inundation": ("pluvial_flood_inundation_areas", ["city_code", "depth_min_m", "depth_max_m"]),
            "tsunami_inundation": ("tsunami_inundation_areas", ["prefecture_code", "depth_min_m", "depth_max_m"]),
            "storm_surge_inundation": ("storm_surge_inundation_areas", ["prefecture_code", "depth_min_m", "depth_max_m"]),
            "landslide_hazard_area": ("landslide_hazard_areas", ["prefecture_code", "phenomenon_code", "zone_code", "zone_number", "zone_name"]),
            "steep_slope_hazard_zone": ("steep_slope_hazard_zones", ["city_code", "zone_name"]),
            "landslide_prevention_zone": ("landslide_prevention_zones", ["city_code", "zone_name"]),
            "sabo_designated_area": ("sabo_designated_areas", ["city_code", "river_name"]),
            "disaster_risk_area": ("disaster_risk_areas", ["city_code", "zone_name"]),
            "large_fill_area": ("large_fill_areas", ["city_code", "fill_type_code", "fill_number"]),
            "low_lying_area": ("low_lying_areas", ["prefecture_code", "max_inundation_depth_m"]),
        },
    ),
    (
        # The city planning decisions other than use districts, which the zoning tileset has
        "mlit_city_planning", "mlit", "city_planning", 8, 14, AREAS,
        {
            "areas": ("areas", ["layer", "type_code", "city_code"]),
            "districts": ("districts", ["layer", "type_code", "name", "city_code"]),
            "district_plans": ("district_plans", ["name", "city_code"]),
            "facilities": ("facilities", ["layer", "name", "city_code"]),
            "land_readjustment": ("land_readjustment_projects", ["name", "city_code"]),
            "location_optimization": ("location_optimization_areas", ["layer", "type_code", "city_code"]),
            "roads": ("roads", ["type_code", "city_code"]),
        },
    ),
    (
        # Sections of the road traffic census: all kept, as a road with a gap reads as one without traffic
        "mlit_road", "mlit", "road", 9, 14, ["--no-tile-size-limit"],
        {
            "traffic_volume": ("traffic_census_sections", [
                "section_id", "road_type", "route_name", "volume_24h", "volume_12h", "volume_24h_fiscal_2015",
                "congestion_degree", "large_vehicle_ratio_12h", "speed_peak_up", "speed_peak_down", "lanes",
                "sidewalk_ratio", "roadside_type", "up_observation_type", "up_observation_point",
            ]),
        },
    ),
    (
        # Points: all kept at every zoom (-r1), the densest dropped only where a tile gets too big
        "nlftp_facility", "nlftp", "facility", 10, 14, ["-r1", "--drop-densest-as-needed"],
        {
            "medical_institution": ("medical_institutions", ["medical_class_code", "institution_name", "bed_count"]),
            "public_facility": ("public_facilities", ["city_code", "facility_class_code", "facility_name"]),
            "school": ("schools", ["city_code", "school_code", "school_class_code", "school_name"]),
            "welfare": ("welfare_facilities", ["city_code", "minor_class_code", "institution_name"]),
        },
    ),
    (
        # Points, like nlftp_facility
        "gsi_disaster", "gsi", "disaster", 10, 14, ["-r1", "--drop-densest-as-needed"],
        {
            "emergency_evacuation_site": ("emergency_evacuation_sites", [
                "site_id", "site_name", "address", "for_flood", "for_landslide", "for_storm_surge", "for_earthquake",
                "for_tsunami", "for_large_fire", "for_inland_flooding", "for_volcano", "same_address_as_shelter", "note",
            ]),
            "designated_shelter": ("designated_shelters", [
                "site_id", "site_name", "address", "accepted_evacuees", "same_address_as_evacuation_site", "note",
            ]),
        },
    ),
    (
        # Bus stops, like the points of nlftp_facility, and bus routes, tiled on their own as they are lines
        "nlftp_transit", "nlftp", "transit", 10, 14, ["-r1", "--drop-densest-as-needed"],
        {
            "bus_stop": ("bus_stops", ["prefecture_code", "stop_name", "operator", "bus_classes", "route_count", "routes", "remarks"]),
            "bus_route": ("bus_routes", ["operator"], 9, 14, ["--no-tile-size-limit"]),
        },
    ),
    (
        "nlftp_education", "nlftp", "education", 8, 14, AREAS,
        {
            "elementary_school_district": ("elementary_school_districts", ["city_code", "school_code", "school_name"]),
            "junior_high_school_district": ("junior_high_school_districts", ["city_code", "school_code", "school_name"]),
        },
    ),
    (
        # Densely inhabited districts. The other boundaries of the schema are in the boundaries tileset
        "nlftp_boundary", "nlftp", "boundary", 6, 14, AREAS,
        {"did": ("densely_inhabited_districts", ["did_code", "city_code", "population", "area_km2", "census_year"])},
    ),
    (
        # Mesh cells: kept as they are, like mesh_250m
        "nlftp_population", "nlftp", "population", 9, 13,
        ["--no-tile-size-limit", "--no-tiny-polygon-reduction", "--no-simplification"],
        {
            "future_population_mesh_250m": ("future_population_by_mesh_250m", [
                "mesh_code", "city_code", "population_2025", "population_2050", "growth_rate_2025_2050",
                "elderly_ratio_2025", "elderly_ratio_2050",
            ]),
        },
    ),
    (
        "nlftp_landuse", "nlftp", "landuse", 10, 14,
        ["--no-tile-size-limit", "--no-tiny-polygon-reduction", "--no-simplification"],
        {"mesh_100m": ("land_use_by_mesh_100m", ["mesh_code", "landuse_code"])},
    ),
)  # fmt: skip
# tippecanoe attribute types (-T) by DuckDB column type
TIPPECANOE_TYPES = {"INTEGER": "int", "BIGINT": "int", "DOUBLE": "float", "BOOLEAN": "bool"}
# FlatGeobuf geometry type by ST_Dimension
MULTI = {0: "MULTIPOINT", 1: "MULTILINESTRING", 2: "MULTIPOLYGON"}
DATASET_ATTRIBUTION = {
    "nlftp": '<a href="https://nlftp.mlit.go.jp/ksj/">National Land Numerical Information (MLIT)</a>',
    "mlit": OVERLAY_ATTRIBUTION["zoning"],
    "gsi": (
        '<a href="https://www.gsi.go.jp/bousaichiri/hinanbasho.html">Emergency Evacuation Site and Shelter Data '
        "(Geospatial Information Authority of Japan)</a>"
    ),
}
# Tilesets whose source is not the one of the rest of the dataset
TILESET_ATTRIBUTION = {
    "mlit_road": '<a href="https://www.mlit.go.jp/road/census/r3/">Road Traffic Census 2021 (MLIT)</a>',
}

# The geocoder's coverage counts (geocoder_coverage.address.coverage_by_town), summed per area.
# geocoder_coverage is built apart from the geocoder dataset, from the same code (its coverage/ folder)
COVERAGE_COUNTS = (
    "parcel_count", "address_br_count", "municipal_count", "estimated_count", "parent_count", "street_address_count",
    "local_coordinates_count", "no_registry_point_count", "town_unmatched_count",
)  # fmt: skip
COVERAGE_SUMS = ", ".join(f"sum({c})::BIGINT AS {c}" for c in COVERAGE_COUNTS)
# Share of the parcels resolved to a parcel's own point, for coloring the areas
COVERAGE_SHARE = "round((address_br_count + municipal_count + estimated_count) / parcel_count, 3) AS parcel_share"
COVERAGE_ATTRIBUTION = (
    '<a href="https://queria.io/datasets/queria/geocoder_coverage">Queria Geocoder</a> '
    '<a href="https://www.moj.go.jp/MINJI/minji05_00494.html">Land registry map data (Ministry of Justice)</a>'
)
# Parcels are tiled at zoom 14 only. Two extra bits of tile detail keep the coordinate resolution of zoom 16 when overzooming
PARCEL_TIPPECANOE = ["--no-tile-size-limit", "--no-simplification-of-shared-nodes", "-Z14", "-z14", "-d14"]
MUNICIPAL_PARCEL_TABLE = "municipal_chiban.ods.parcel_numbers"
MUNICIPAL_PARCEL_SQL = f"""SELECT "全国地方公共団体コード" AS local_government_code, "町字" AS town, "地番" AS land_number, source_url,
        ST_Force2D(ST_Multi(ST_CollectionExtract(ST_GeomFromText("形状"), 3))) AS geometry
    FROM {MUNICIPAL_PARCEL_TABLE} WHERE "形状" IS NOT NULL"""
MUNICIPAL_PARCEL_ATTRIBUTION = (
    '<a href="https://queria.io/datasets/queria/municipal_chiban">Parcel maps of municipalities (processed by Queria)</a>'
)
# Layer, zoom range, extra tippecanoe arguments, SQL
COVERAGE_LAYERS = (
    (
        "city", 4, 9, AREAS,
        f"""SELECT city_code AS code, {", ".join(COVERAGE_COUNTS)}, {COVERAGE_SHARE},
            ST_Force2D(ST_Multi(ST_CollectionExtract(geometry, 3))) AS geometry
        -- The boundaries have the 5-digit municipality code; the geocoder's has the check digit
        FROM (SELECT left(local_government_code, 5) AS city_code, {COVERAGE_SUMS} FROM geocoder_coverage.address.coverage_by_town GROUP BY ALL)
        JOIN nlftp.boundary.municipalities USING (city_code)""",
    ),
    (
        "small_area", 10, 13, AREAS,
        f"""SELECT key_code AS code, {", ".join(COVERAGE_COUNTS)}, {COVERAGE_SHARE},
            ST_Force2D(ST_Multi(ST_CollectionExtract(geometry, 3))) AS geometry
        FROM (
            SELECT small_area_code AS key_code, {COVERAGE_SUMS} FROM geocoder_coverage.address.coverage_by_town
            WHERE small_area_code IS NOT NULL GROUP BY ALL
        )
        JOIN e_stat.boundary.small_area_boundaries USING (key_code)""",
    ),
    (
        "point", 14, 14, ["--no-tile-size-limit", "-r1"],
        """SELECT land_number, coverage, point_source, ST_Point(longitude, latitude) AS geometry
        FROM geocoder_coverage.address.parcel_coverages WHERE longitude IS NOT NULL""",
    ),
)  # fmt: skip
COVERAGE_TABLES = (
    "geocoder_coverage.address.coverage_by_town", "geocoder_coverage.address.parcel_coverages",
    "nlftp.boundary.municipalities", "e_stat.boundary.small_area_boundaries",
)  # fmt: skip

# Residents of each building, estimated for two census years. Zooms 3 to 12 (layer "density") have a point per grid cell
# with buildings, colored by the residents of the cell. Zoom 13 (layer "building") has every building at its own place,
# with the range its residents fall in: the tiles never hold the number of a building
BUILDING_POPULATION_TABLE = "population_estimates.buildings.population_by_building"
BUILDING_POPULATION_YEARS = (2020, 2025)
BUILDING_POPULATION_ZOOM = 13
# Zoom range and cells per side of a tile. A finer grid where the whole country is a few tiles
BUILDING_POPULATION_GRIDS = ((3, 7, 512), (8, 12, 256))
# Lower ends of ranges 1 to 4. Range 0 is a building with fewer residents, or whose number is not published (NULL)
BUILDING_POPULATION_RANGES = (10, 30, 100, 300)
# Residents that a building without a published number adds to its cell: about one household
BUILDING_POPULATION_HIDDEN = 2.5
BUILDING_POPULATION_STEPS = 8
BUILDING_POPULATION_ATTRIBUTION = (
    '<a href="https://queria.io/datasets/queria/population_estimates">Queria population estimates</a> '
    '<a href="https://www.mlit.go.jp/plateau/">3D city models (MLIT Project PLATEAU)</a> '
    '<a href="https://maps.gsi.go.jp/development/ichiran.html">GSI tiles</a> '
    '<a href="https://www.e-stat.go.jp/gis">Population Census (Statistics Bureau of Japan)</a>'
)

logging.basicConfig(level=logging.INFO, format="%(message)s", force=True)
logger = logging.getLogger("maps")


def datasets_of(tables) -> list[str]:
    return list(dict.fromkeys(table.split(".")[0] for table in tables))


def pin(datasets) -> None:
    """Copy the current catalogs of the source datasets to data/inputs, so that every job of a run reads the same versions.

    A catalog lists its data files by URL, and the files of earlier versions stay published.
    """
    inputs = DATA / "inputs"
    shutil.rmtree(inputs, ignore_errors=True)
    inputs.mkdir(parents=True)
    versions = {}
    for dataset in sorted(datasets):
        req = urllib.request.Request(f"{QUERIA}/{dataset}/metadata.db", headers={"User-Agent": "maps-build"})
        with urllib.request.urlopen(req) as res, open(inputs / f"{dataset}.db", "wb") as out:
            shutil.copyfileobj(res, out)
            versions[dataset] = res.headers.get("Last-Modified")
    logger.info("source datasets: %s", versions)
    (inputs / "versions.json").write_text(json.dumps(versions))


def attach(con: duckdb.DuckDBPyConnection, dataset: str) -> None:
    """Attach a source dataset: the version pinned in data/inputs, or the current one when nothing is pinned"""
    pinned = DATA / "inputs" / f"{dataset}.db"
    catalog = pinned if pinned.is_file() else f"{QUERIA}/{dataset}/metadata.db"
    con.sql(f"ATTACH 'ducklake:{catalog}' AS {dataset} (READ_ONLY)")


def run(*args: str, cwd: Path | None = None) -> None:
    subprocess.run(args, check=True, cwd=cwd)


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
    attach(con, "nlftp")
    attach(con, "e_stat")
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
                    SELECT prefecture_code AS code, geometry FROM nlftp.boundary.prefectures
                    UNION ALL SELECT city_code, geometry FROM nlftp.boundary.municipalities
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


def overlay(name: str, tables: list[str], sql: str, minzoom: int, maxzoom: int, args: list[str]):
    """Make a tileset to overlay on the map from a table of a Queria dataset"""

    def make() -> tuple[Path, dict]:
        con = duckdb.connect()
        con.sql("INSTALL spatial; LOAD spatial; INSTALL ducklake; INSTALL httpfs")
        datasets = datasets_of(tables)
        for dataset in datasets:
            attach(con, dataset)
        logger.info("%s: %s", name, ", ".join(tables))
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


def dataset_tileset(name: str, dataset: str, schema: str, minzoom: int, maxzoom: int, args: list[str], tables: dict):
    """Make one tileset of a schema of a Queria dataset, a layer per table read"""

    def make() -> tuple[Path, dict]:
        con = duckdb.connect()
        con.sql("INSTALL spatial; LOAD spatial; INSTALL ducklake; INSTALL httpfs")
        attach(con, dataset)
        con.sql("SET geometry_always_xy = true")
        files, types = {}, {}
        for layer, spec in tables.items():
            logger.info("%s: %s.%s.%s", name, dataset, schema, spec[0])
            table, columns = spec[:2]
            # FlatGeobuf, as GeoJSON of millions of areas takes many times the space. tippecanoe reads one geometry
            # type only, so all are made 2D multi-geometries of the table's kind (points, lines or areas, as its first
            # shape), and the parts of that kind kept from a geometry collection.
            # In the table's own order (DuckDB keeps it): sorting millions of areas with their shapes takes too much memory
            source = f"{dataset}.{schema}.{table}"
            [(dimension,)] = con.sql(
                f"SELECT ST_Dimension(geometry) FROM {source} WHERE geometry IS NOT NULL LIMIT 1"
            ).fetchall()
            fgb = DATA / f"{name}.{layer}.fgb"
            con.sql(f"""COPY (
                SELECT * FROM (
                    SELECT {", ".join(columns)}, ST_Force2D(ST_Multi(ST_CollectionExtract(geometry, {dimension + 1}))) AS geometry
                    FROM {source} WHERE geometry IS NOT NULL
                ) WHERE NOT ST_IsEmpty(geometry)
            ) TO '{fgb}' (FORMAT GDAL, DRIVER 'FlatGeobuf', SRS 'EPSG:4326', GEOMETRY_TYPE '{MULTI[dimension]}')""")
            files[layer] = fgb
            # tippecanoe reads the integers of FlatGeobuf as strings, so the numeric columns are typed again
            relation = con.sql(f"SELECT {', '.join(columns)} FROM {source} LIMIT 0")
            types.update(
                (column, TIPPECANOE_TYPES[str(kind)])
                for column, kind in zip(relation.columns, relation.types)
                if str(kind) in TIPPECANOE_TYPES
            )
        # One tippecanoe run for the tables with the tileset's zooms, and one for each table with its own
        runs = [
            (minzoom, maxzoom, args, [t for t, spec in tables.items() if len(spec) == 2]),
            *((*spec[2:], [t]) for t, spec in tables.items() if len(spec) > 2),
        ]
        parts = []
        for i, (low, high, extra, names) in enumerate(r for r in runs if r[3]):
            part = DATA / f"{name}.{i}.pmtiles"
            run(
                "tippecanoe", *OVERLAY_TIPPECANOE, *extra, "-o", str(part), f"-Z{low}", f"-z{high}",
                *(f"-T{column}:{kind}" for column, kind in sorted(types.items())),
                *(f"-L{json.dumps({'file': str(files[t]), 'layer': t})}" for t in names),
            )  # fmt: skip
            parts.append(part)
        for f in files.values():
            f.unlink()
        out = DATA / f"{name}.pmtiles"
        # Zoom ranges differ per part, so a "mismatched maxzooms" warning may appear; this is intended
        run(
            "tile-join", "--force", "-q", "--no-tile-size-limit", "-n", name, "-N", "",
            "-A", TILESET_ATTRIBUTION.get(name, DATASET_ATTRIBUTION[dataset]), "-o", str(out), *map(str, parts),
        )  # fmt: skip
        for part in parts:
            part.unlink()
        return out, {"source_date": datetime.now(timezone.utc).date().isoformat(), "source_urls": [OVERLAY_SOURCES[dataset]]}

    return make


def geocoder_coverage() -> tuple[Path, dict]:
    """Make the tileset of how far the geocoder resolves the land number of each parcel, a layer per zoom range"""
    con = duckdb.connect()
    con.sql("INSTALL spatial; LOAD spatial; INSTALL ducklake; INSTALL httpfs")
    datasets = datasets_of(COVERAGE_TABLES)
    for dataset in datasets:
        attach(con, dataset)
    con.sql("SET geometry_always_xy = true")
    parts = []
    for layer, minzoom, maxzoom, args, sql in COVERAGE_LAYERS:
        logger.info("geocoder_coverage: %s", layer)
        # FlatGeobuf, as GeoJSON of a hundred million parcels takes many times the space. One geometry type per layer
        fgb, part = DATA / f"geocoder_coverage.{layer}.fgb", DATA / f"geocoder_coverage.{layer}.pmtiles"
        kind = "POINT" if layer == "point" else "MULTIPOLYGON"
        con.sql(f"COPY (SELECT * FROM ({sql}) WHERE NOT ST_IsEmpty(geometry)) TO '{fgb}' (FORMAT GDAL, DRIVER 'FlatGeobuf', SRS 'EPSG:4326', GEOMETRY_TYPE '{kind}')")
        # tippecanoe reads the integers of FlatGeobuf as strings, so the counts are typed again
        types = [f"-T{c}:int" for c in COVERAGE_COUNTS] + ["-Tparcel_share:float"] if layer in ("city", "small_area") else []
        run(
            "tippecanoe", *OVERLAY_TIPPECANOE, *args, *types, "-o", str(part), "-l", layer,
            f"-Z{minzoom}", f"-z{maxzoom}", str(fgb),
        )  # fmt: skip
        fgb.unlink()
        parts.append(part)
    out = DATA / "geocoder_coverage.pmtiles"
    run(
        "tile-join", "--force", "-q", "--no-tile-size-limit", "-n", "geocoder_coverage", "-N", "",
        "-A", COVERAGE_ATTRIBUTION, "-o", str(out), *map(str, parts),
    )  # fmt: skip
    for part in parts:
        part.unlink()
    sources = [OVERLAY_SOURCES.get(d, f"https://queria.io/datasets/queria/{d}") for d in datasets]
    return out, {"source_date": datetime.now(timezone.utc).date().isoformat(), "source_urls": sources}


def municipal_parcel() -> tuple[Path, dict]:
    """Make the tileset of the parcel maps published by municipalities, at the same zoom and detail as the parcel tileset"""
    con = duckdb.connect()
    con.sql("INSTALL spatial; LOAD spatial; INSTALL ducklake; INSTALL httpfs")
    attach(con, "municipal_chiban")
    con.sql("SET geometry_always_xy = true")
    fgb, out = DATA / "municipal_parcel.fgb", DATA / "municipal_parcel.pmtiles"
    logger.info("municipal_parcel: %s", MUNICIPAL_PARCEL_TABLE)
    con.sql(f"""COPY (SELECT * FROM ({MUNICIPAL_PARCEL_SQL}) WHERE NOT ST_IsEmpty(geometry))
        TO '{fgb}' (FORMAT GDAL, DRIVER 'FlatGeobuf', SRS 'EPSG:4326', GEOMETRY_TYPE 'MULTIPOLYGON')""")
    run(
        "tippecanoe", *OVERLAY_TIPPECANOE, *PARCEL_TIPPECANOE, "-l", "municipal_parcel", "-n", "municipal_parcel",
        "-A", MUNICIPAL_PARCEL_ATTRIBUTION, "-o", str(out), str(fgb),
    )  # fmt: skip
    fgb.unlink()
    source = "https://queria.io/datasets/queria/municipal_chiban"
    return out, {"source_date": datetime.now(timezone.utc).date().isoformat(), "source_urls": [source]}


def building_population_tiles(con: duckdb.DuckDBPyConnection, layer: str, points: str) -> list[tuple[int, int, bytes]]:
    """Encode points (x, y of the tile, px, py in it, and a value per year) with one multipoint per set of values"""
    values = [f"y{year}" for year in BUILDING_POPULATION_YEARS]
    fields = ", ".join(f"'{v}': {v}" for v in values)
    return con.sql(f"""
        SELECT x, y, ST_AsMVT({{{fields}, 'geom': geom}}, '{layer}', 4096, 'geom' ORDER BY {", ".join(values)})
        FROM (
            SELECT x, y, {", ".join(values)}, ST_Multi(ST_Collect(list(ST_Point(px, py) ORDER BY py // 32, px, py))) AS geom
            FROM ({points}) GROUP BY ALL
        ) GROUP BY x, y ORDER BY x, y
    """).fetchall()


def building_population_archive(con: duckdb.DuckDBPyConnection, source: str, out: Path) -> None:
    """Write the tileset of the rows of source: id, year, longitude, latitude and population"""
    years = BUILDING_POPULATION_YEARS
    in_range = " + ".join(f"(coalesce(population, 0) >= {least})::INTEGER" for least in BUILDING_POPULATION_RANGES)
    # The place of a building as a share of the Web Mercator square, and its residents in each year
    con.sql(f"""CREATE TEMP TABLE places AS
        SELECT (any_value(longitude) + 180) / 360 AS mx,
            (1 - asinh(tan(radians(any_value(latitude)))) / pi()) / 2 AS my,
            {", ".join(f"max(coalesce(population, {BUILDING_POPULATION_HIDDEN})) FILTER (year = {y}) AS p{y}" for y in years)},
            {", ".join(f"max({in_range}) FILTER (year = {y}) AS r{y}" for y in years)}
        FROM ({source}) WHERE population IS NULL OR population > 0 GROUP BY id""")
    size = 2**BUILDING_POPULATION_ZOOM
    tiles = {BUILDING_POPULATION_ZOOM: building_population_tiles(con, "building", f"""
        SELECT floor(mx * {size})::INTEGER AS x, floor(my * {size})::INTEGER AS y,
            floor(mx * {size} % 1 * 4096)::INTEGER AS px, floor(my * {size} % 1 * 4096)::INTEGER AS py,
            {", ".join(f"r{y} AS y{y}" for y in years)}
        FROM places""")}
    for low, high, cells in BUILDING_POPULATION_GRIDS:
        for zoom in range(low, high + 1):
            side, step, steps = 2**zoom * cells, 4096 // cells, BUILDING_POPULATION_STEPS
            # The brightness of a cell: the log of its residents over the median cell of the zoom.
            # least() skips NULL, so a cell without a building in the year is kept NULL here
            level = """CASE WHEN p{y} IS NOT NULL THEN
                least({top}, floor({steps} * ln(1 + p{y} / middle) / ln(1 + high / middle)))::INTEGER END AS y{y}"""
            tiles[zoom] = building_population_tiles(con, "density", f"""
                WITH cells AS (
                    SELECT floor(mx * {side})::INTEGER AS cx, floor(my * {side})::INTEGER AS cy,
                        {", ".join(f"sum(p{y}) AS p{y}" for y in years)}
                    FROM places GROUP BY ALL
                )
                SELECT cx // {cells} AS x, cy // {cells} AS y,
                    cx % {cells} * {step} + {step // 2} AS px, cy % {cells} * {step} + {step // 2} AS py,
                    {", ".join(level.format(top=steps - 1, steps=steps, y=y) for y in years)}
                FROM cells, (SELECT median(p{years[0]}) AS middle, quantile_cont(p{years[0]}, 0.997) AS high FROM cells)""")
    west, south, east, north = con.sql("""SELECT min(mx) * 360 - 180, degrees(atan(sinh(pi() * (1 - 2 * max(my))))),
        max(mx) * 360 - 180, degrees(atan(sinh(pi() * (1 - 2 * min(my))))) FROM places""").fetchall()[0]
    fields = {f"y{y}": "Number" for y in years}
    lowest, highest = min(tiles), max(tiles)
    metadata = {
        "name": "building_population", "format": "pbf", "type": "overlay", "attribution": BUILDING_POPULATION_ATTRIBUTION,
        "minzoom": lowest, "maxzoom": highest, "bounds": f"{west:.4f},{south:.4f},{east:.4f},{north:.4f}",
        "center": f"{(west + east) / 2:.4f},{(south + north) / 2:.4f},{lowest}",
        "json": json.dumps({"vector_layers": [
            {"id": "density", "fields": fields, "minzoom": lowest, "maxzoom": highest - 1},
            {"id": "building", "fields": fields, "minzoom": highest, "maxzoom": highest},
        ]}),
    }  # fmt: skip
    mbtiles = out.with_suffix(".mbtiles")
    mbtiles.unlink(missing_ok=True)
    db = sqlite3.connect(mbtiles)
    db.execute("CREATE TABLE metadata (name TEXT, value TEXT)")
    db.execute("CREATE TABLE tiles (zoom_level INTEGER, tile_column INTEGER, tile_row INTEGER, tile_data BLOB)")
    db.executemany("INSERT INTO metadata VALUES (?, ?)", [(k, str(v)) for k, v in metadata.items()])
    for zoom, rows in sorted(tiles.items()):
        # MBTiles counts the rows of tiles from the south
        db.executemany("INSERT INTO tiles VALUES (?, ?, ?, ?)", (
            (zoom, x, 2**zoom - 1 - y, gzip.compress(tile, mtime=0)) for x, y, tile in rows
        ))
    db.execute("CREATE UNIQUE INDEX tile_index ON tiles (zoom_level, tile_column, tile_row)")
    db.commit()
    db.close()
    run("pmtiles", "convert", str(mbtiles), str(out))
    mbtiles.unlink()


def building_population() -> tuple[Path, dict]:
    """Make the tileset of the estimated residents of each building"""
    con = duckdb.connect(config={"temp_directory": str(DATA / "spill")})
    con.sql("INSTALL spatial; LOAD spatial; INSTALL ducklake; INSTALL httpfs")
    attach(con, "population_estimates")
    logger.info("building_population: %s", BUILDING_POPULATION_TABLE)
    out = DATA / "building_population.pmtiles"
    building_population_archive(
        con, f"SELECT gml_id AS id, year, longitude, latitude, population FROM {BUILDING_POPULATION_TABLE}", out
    )
    source = "https://queria.io/datasets/queria/population_estimates"
    return out, {"source_date": datetime.now(timezone.utc).date().isoformat(), "source_urls": [source]}


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def store_asset(path: Path) -> tuple[str, int]:
    run("pmtiles", "verify", str(path))
    digest = sha256(path)
    target = DATA / "assets" / digest
    shutil.move(path, target)
    return digest, target.stat().st_size


def store(name: str, path: Path, info: dict) -> dict:
    digest, size = store_asset(path)
    return {"name": name, "sha256": digest, "bytes": size, **info}


def store_section(name: str, section: str, path: Path) -> dict:
    digest, size = store_asset(path)
    return {"name": name, "section": section, "sha256": digest, "bytes": size}


def store_section_archive(name: str, sections: list[dict], sources: list[str]) -> dict:
    with TemporaryDirectory(prefix=f"{name}-index-", dir=DATA) as work:
        path = Path(work) / f"{name}.pmtiles"
        write_section_archive(path, {r["section"]: r["sha256"] for r in sections}, DATA / "assets", f"{QUERIA}/maps/assets")
        info = {"source_date": datetime.now(timezone.utc).date().isoformat(), "source_urls": sources}
        return store(name, path, info)


def dbt_build() -> None:
    dbt = dbtRunner()
    for args in (["deps"], ["build"], ["docs", "generate"]):
        if not dbt.invoke(args).success:
            raise SystemExit(f"dbt {args[0]} failed")


def published(only: set[str]) -> tuple[list[dict], list[dict]]:
    """Read all published sections and keep the other tilesets."""
    with duckdb.connect() as con:
        con.sql("INSTALL ducklake; INSTALL httpfs")
        con.sql(f"ATTACH 'ducklake:{QUERIA}/maps/metadata.db' AS maps (READ_ONLY)")
        tables = set(con.sql("SELECT table_schema, table_name FROM information_schema.tables WHERE table_catalog = 'maps'").fetchall())
        # Versions before the tables were renamed hold main.tiles and main.extents.
        tiles, extents = (
            ("tilesets.tilesets", "tilesets.extents") if ("tilesets", "tilesets") in tables else ("main.tiles", "main.extents")
        )
        if "part" in con.table(f"maps.{tiles}").columns:
            split = {r[0] for r in con.sql(f"SELECT DISTINCT name FROM maps.{tiles} WHERE part IS NOT NULL").fetchall()}
            if split - only:
                raise SystemExit(f"Build these tilesets to generate their section indexes: {', '.join(sorted(split - only))}")
        if "boundaries" not in only:
            con.execute(f"COPY (SELECT code, west, south, east, north FROM maps.{extents} ORDER BY code) TO ? (HEADER)",
                        [str(DATA / "extents.csv")])
        digest = "input_digest" if "input_digest" in con.table(f"maps.{tiles}").columns else "NULL"
        rows = con.sql(f"SELECT name, sha256, bytes, CAST(source_date AS VARCHAR), source_urls, {digest} FROM maps.{tiles}")
        tilesets = [
            {"name": n, "sha256": h, "bytes": b, "source_date": d, "source_urls": u, "input_digest": i}
            for n, h, b, d, u, i in rows.fetchall() if n not in only
        ]
        sections = []
        if ("tilesets", "tileset_sections") in tables:
            table = con.table("maps.tilesets.tileset_sections")
            digest = "input_digest" if "input_digest" in table.columns else "NULL"
            rows = table.project(f"name, section, sha256, bytes, {digest}")
            sections = [
                {"name": n, "section": s, "sha256": h, "bytes": b, "input_digest": d}
                for n, s, h, b, d in rows.fetchall()
            ]
    return tilesets, sections


def cell_bounds(x: int, y: int) -> tuple[float, float, float, float]:
    """Return a zoom-8 section's west, south, east and north edges in degrees."""

    def latitude(row: int) -> float:
        return math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * row / CELL_COUNT))))

    return 360 * x / CELL_COUNT - 180, latitude(y + 1), 360 * (x + 1) / CELL_COUNT - 180, latitude(y)


def tile_xy(lon: float, lat: float) -> tuple[int, int]:
    lat = math.radians(max(-MERCATOR_MAX_LAT, min(MERCATOR_MAX_LAT, lat)))
    x = math.floor((lon + 180) / 360 * CELL_COUNT)
    y = math.floor((1 - math.asinh(math.tan(lat)) / math.pi) * CELL_COUNT / 2)
    return max(0, min(CELL_COUNT - 1, x)), max(0, min(CELL_COUNT - 1, y))


def section_cells(con: duckdb.DuckDBPyConnection) -> dict[tuple[int, int], tuple[str, ...]]:
    """List candidate sections and the municipalities that overlap each one."""
    path = DATA / "extents.csv"
    if path.is_file():
        extent_rows = con.execute(
            "SELECT code, west, south, east, north FROM read_csv(?, types = {'code': 'VARCHAR'})", [str(path)]
        ).fetchall()
    else:
        con.sql("INSTALL ducklake; INSTALL httpfs")
        con.sql(f"ATTACH 'ducklake:{QUERIA}/maps/metadata.db' AS maps (READ_ONLY)")
        try:
            tables = con.sql("SELECT table_schema FROM information_schema.tables WHERE table_catalog = 'maps' AND table_name = 'extents'").fetchall()
            schema = "tilesets" if ("tilesets",) in tables else "main"
            extent_rows = con.sql(f"SELECT code, west, south, east, north FROM maps.{schema}.extents").fetchall()
        finally:
            con.sql("DETACH maps")
    cells: dict[tuple[int, int], set[str]] = {}
    for code, west, south, east, north in extent_rows:
        if code is None or len(code) != 5 or not code.isascii() or not code.isdecimal():
            continue
        if any(value is None or not math.isfinite(value) for value in (west, south, east, north)):
            continue
        left, top = tile_xy(west, north)
        right, bottom = tile_xy(east, south)
        for x in range(left, right + 1):
            for y in range(top, bottom + 1):
                cells.setdefault((x, y), set()).add(code)
    return {cell: tuple(sorted(codes)) for cell, codes in sorted(cells.items())}


def open_sections(con: duckdb.DuckDBPyConnection, datasets: tuple[str, ...]) -> None:
    con.sql("INSTALL spatial; LOAD spatial; INSTALL ducklake; INSTALL httpfs")
    con.sql("SET geometry_always_xy = true")
    for dataset in datasets:
        attach(con, dataset)


def build_section(
    con: duckdb.DuckDBPyConnection,
    sql: str,
    name: str,
    x: int,
    y: int,
    work_dir: Path,
) -> Path | None:
    bbox = ",".join(map(str, cell_bounds(x, y)))
    fgb = work_dir / "source.fgb"
    # Sort the local input so parallel source reads do not change the PMTiles bytes.
    (count,), = con.execute(f"""
        COPY (SELECT * FROM ({sql}) WHERE geometry && ST_MakeEnvelope({bbox}) ORDER BY ALL)
        TO ? (FORMAT GDAL, DRIVER 'FlatGeobuf', SRS 'EPSG:4326',
              GEOMETRY_TYPE 'MULTIPOLYGON', LAYER_CREATION_OPTIONS ('SPATIAL_INDEX=NO'))
    """, [str(fgb)]).fetchall()
    if count == 0:
        fgb.unlink(missing_ok=True)
        return None
    return SECTION_BUILDERS[name](fgb, work_dir, bbox)


def tippecanoe_cell(work_dir: Path, bbox: str, *args: str) -> bool:
    # PMTiles metadata records the command line. Relative paths keep it independent of scratch names.
    command = ("tippecanoe", "--temporary-directory=.", f"--clip-bounding-box={bbox}", *args)
    result = subprocess.run(command, cwd=work_dir)
    # A cell covered by the bounding box may contain no geometry after clipping.
    if result.returncode == TIPPECANOE_NO_DATA:
        return False
    result.check_returncode()
    return True


# Buildings of Overture (OpenStreetMap, Microsoft ML Buildings and others) with their GERS ID, which every style draws.
# The ID is only in the tiles of zoom 16 (the map overzooms them): it is most of the bytes of a tile and nobody clicks
# a building at zoom 14. Zoom 14 to 15 has the shapes only
BUILDING_SQL = """SELECT building_id AS id, CAST(round(height) AS INTEGER) AS height,
    ST_Force2D(ST_Multi(geometry)) AS geometry
FROM overturemaps.buildings.building WHERE NOT is_underground AND geometry IS NOT NULL"""
BUILDING_ATTRIBUTION = (
    '<a href="https://docs.overturemaps.org/attribution/">Overture Maps Foundation</a>, '
    '<a href="https://www.openstreetmap.org/copyright">&copy; OpenStreetMap contributors</a>'
)


def building_section_sql(bounds: tuple[float, float, float, float]) -> str:
    # The bounding-box operator on the source GEOMETRY column can be pushed into the DuckLake scan.
    bbox = ",".join(map(str, bounds))
    return f"{BUILDING_SQL} AND geometry && ST_MakeEnvelope({bbox})"


def building_cell(fgb: Path, work_dir: Path, bbox: str) -> Path | None:
    # Every building is kept at every zoom: no size limit, no dropping
    common = [*OVERLAY_TIPPECANOE, "--no-tile-size-limit", "-Theight:int", "-l", "building", fgb.name]
    parts = [
        filename
        for filename, options in (
            ("low.pmtiles", ["-Z14", "-z15", "-xid"]),
            ("high.pmtiles", ["-Z16", "-z16"]),
        )
        if tippecanoe_cell(work_dir, bbox, "-o", filename, *options, *common) and has_tiles(work_dir / filename)
    ]
    fgb.unlink()
    if not parts:
        return None
    run(
        "tile-join", "--force", "-q", "--no-tile-size-limit", "-n", "building", "-N", "",
        "-A", BUILDING_ATTRIBUTION, "-o", "building.pmtiles", *parts, cwd=work_dir,
    )  # fmt: skip
    return work_dir / "building.pmtiles"


# Parcels of the land registry maps with the ID of the Address Base Registry: the street address code (13 digits) and
# the land ID (15 digits), as in geocoder's address.parcels. The shapes come from public coordinate maps or
# estimated positions of maps in local coordinates (estimated is then true, and level is the reliability in
# estimated_parcels: sheet or block). The less certain estimates and those whose boundary cuts through a building are
# left out, and so are all the estimates in the municipalities whose own parcel map is in municipal_parcel.
# crosses_building is NULL where it has not been checked. A parcel may have no registry ID.
PARCEL_SQL = """SELECT p.street_address_code || p.land_id AS id, c.land_number, e.geometry IS NOT NULL AS estimated, e.level,
    c.coverage, c.point_source, c.reason,
    ST_Force2D(ST_Multi(ST_CollectionExtract(coalesce(e.geometry, g.geometry), 3))) AS geometry
FROM geocoder_coverage.address.parcel_coverages c
LEFT JOIN geospatial.cadastral_maps.parcels g
    ON g.city_code IN ({city_codes}) AND g.city_code = c.city_code AND g.file = c.file AND g.parcel_id = c.fude_id
LEFT JOIN estimated_parcels.cadastral_maps.parcels e
    ON e.city_code IN ({city_codes}) AND e.city_code = c.city_code AND e.file = c.file AND e.parcel_id = c.fude_id
    AND e.level IN ('sheet', 'block') AND e.crosses_building IS NOT TRUE AND e.city_code NOT IN (
        SELECT left("全国地方公共団体コード", 5) FROM municipal_chiban.ods.parcel_numbers
        WHERE "全国地方公共団体コード" IN ({government_codes}) AND "形状" IS NOT NULL
    )
LEFT JOIN geocoder.address.parcels p
    ON p.local_government_code IN ({government_codes}) AND p.local_government_code = c.local_government_code
    AND p.street_address_id = c.street_address_id
    AND p.land_number = c.land_number
WHERE c.city_code IN ({city_codes}) AND coalesce(e.geometry, g.geometry) IS NOT NULL"""
PARCEL_DATASETS = ("geocoder_coverage", "geospatial", "estimated_parcels", "geocoder", "municipal_chiban")
PARCEL_ATTRIBUTION = (
    '<a href="https://www.moj.go.jp/MINJI/minji05_00494.html">Land registry map data (Ministry of Justice)</a>, '
    '<a href="https://www.digital.go.jp/policies/base_registry_address">Address Base Registry (Digital Agency)</a>'
)


def parcel_section_sql(codes: tuple[str, ...]) -> str:
    def government_code(code: str) -> str:
        remainder = sum(int(digit) * weight for digit, weight in zip(code, range(6, 1, -1))) % 11
        return code + str((11 - remainder) % 10)

    city_codes = ", ".join(map(repr, codes))
    government_codes = ", ".join(repr(government_code(code)) for code in codes)
    # Put the code restriction on each source column to let DuckLake prune its files.
    return PARCEL_SQL.format(city_codes=city_codes, government_codes=government_codes)


def parcel_cell(fgb: Path, work_dir: Path, bbox: str) -> Path | None:
    # Two extra bits of tile detail keep the coordinate resolution of zoom 16 when overzooming from 14.
    made = tippecanoe_cell(
        work_dir, bbox, *OVERLAY_TIPPECANOE, "--no-tile-size-limit", "--no-simplification-of-shared-nodes",
        "-Testimated:bool", "-l", "parcel", "-n", "parcel", "-A", PARCEL_ATTRIBUTION,
        "-o", "parcel.pmtiles", "-Z14", "-z14", "-d14", fgb.name,
    )  # fmt: skip
    fgb.unlink()
    out = work_dir / "parcel.pmtiles"
    return out if made and has_tiles(out) else None


SECTION_BUILDERS = {"parcel": parcel_cell, "building": building_cell}
DATASETS = {"parcel": PARCEL_DATASETS, "building": ("overturemaps",)}
# Minutes per section, using the Tokyo/Saitama cell for both layers.
MINUTES = {"parcel": 45, "building": 11}


def digest(value) -> str:
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def section_sql(name, codes, x, y):
    return parcel_section_sql(codes) if name == "parcel" else building_section_sql(cell_bounds(x, y))


@contextmanager
def section_connection(name):
    with TemporaryDirectory(prefix=f"{name}-duckdb-", dir=DATA) as spill:
        with duckdb.connect(config={"temp_directory": spill}) as con:
            open_sections(con, DATASETS[name])
            yield con


def input_digests(con, name, cells):
    sources = source_index(con, name)
    # Include the actual command definitions (including tile-join) and their global arguments.
    recipe = digest([
        subprocess.check_output(["tippecanoe", "--version"], stderr=subprocess.STDOUT, text=True).strip(),
        duckdb.__version__, OVERLAY_TIPPECANOE, TIPPECANOE_NO_DATA,
        PARCEL_ATTRIBUTION if name == "parcel" else BUILDING_ATTRIBUTION,
        *map(inspect.getsource, (build_section, tippecanoe_cell, SECTION_BUILDERS[name], has_tiles)),
    ])
    return {
        section: digest([name, section, cell_bounds(x, y), codes if name == "parcel" else (),
                         sources(codes), section_sql(name, codes, x, y), recipe])
        for section, (x, y, codes) in cells.items()
    }


# Tilesets made whole: name, function that makes it, tables read
WHOLE = {
    "basemap": (basemap, ()),
    "boundaries": (boundaries, tuple(b[1] for b in BOUNDARIES)),
    **{o[0]: (overlay(*o), tuple(o[1])) for o in OVERLAYS},
    **{t[0]: (dataset_tileset(*t), tuple(f"{t[1]}.{t[2]}.{spec[0]}" for spec in t[-1].values())) for t in DATASET_TILESETS},
    "geocoder_coverage": (geocoder_coverage, COVERAGE_TABLES),
    "municipal_parcel": (municipal_parcel, (MUNICIPAL_PARCEL_TABLE,)),
    "building_population": (building_population, (BUILDING_POPULATION_TABLE,)),
}


def whole_recipe(name: str) -> list:
    """What makes the tiles besides the source tables: the settings, the code and the tool versions"""
    settings = next((x for x in (*OVERLAYS, *DATASET_TILESETS) if x[0] == name), None) or {
        "basemap": (BBOX, BASEMAP_MAXZOOM),
        "boundaries": (BOUNDARIES, TIPPECANOE, BOUNDARY_ATTRIBUTION),
        "geocoder_coverage": (COVERAGE_LAYERS, COVERAGE_COUNTS, COVERAGE_ATTRIBUTION, OVERLAY_TIPPECANOE),
        "municipal_parcel": (MUNICIPAL_PARCEL_SQL, PARCEL_TIPPECANOE, MUNICIPAL_PARCEL_ATTRIBUTION),
        "building_population": (
            BUILDING_POPULATION_YEARS, BUILDING_POPULATION_ZOOM, BUILDING_POPULATION_GRIDS, BUILDING_POPULATION_RANGES,
            BUILDING_POPULATION_HIDDEN, BUILDING_POPULATION_STEPS, BUILDING_POPULATION_ATTRIBUTION,
            inspect.getsource(building_population_archive), inspect.getsource(building_population_tiles),
        ),
    }[name]
    attribution = (OVERLAY_ATTRIBUTION.get(name), TILESET_ATTRIBUTION.get(name), DATASET_ATTRIBUTION)
    tool = ["pmtiles", "version"] if name in ("basemap", "building_population") else ["tippecanoe", "--version"]
    version = subprocess.check_output(tool, stderr=subprocess.STDOUT, text=True).strip()
    return [settings, OVERLAY_TIPPECANOE, attribution, version, duckdb.__version__, inspect.getsource(WHOLE[name][0])]


def whole_digests(names) -> dict[str, str]:
    """Digest of the inputs of each tileset: the current files of its source tables and its recipe"""
    names = sorted(names)
    with duckdb.connect() as con:
        con.sql("INSTALL ducklake; INSTALL httpfs")
        for dataset in datasets_of(table for name in names for table in WHOLE[name][1]):
            attach(con, dataset)
        return {
            name: digest([
                name, latest_protomaps() if name == "basemap" else None,
                {table: table_files(con, table) for table in WHOLE[name][1]}, whole_recipe(name),
            ])
            for name in names
        }  # fmt: skip


def build_whole(name: str) -> dict:
    # The digest is read before the tables. If a table changes meanwhile, the next run makes the tileset again.
    inputs = whole_digests([name])[name]
    return {**store(name, *WHOLE[name][0]()), "input_digest": inputs}


def collect_whole(name: str, directory: Path) -> dict:
    row = json.loads((directory / "result.json").read_text())
    source, target = directory / "assets" / row["sha256"], DATA / "assets" / row["sha256"]
    if row["name"] != name or source.stat().st_size != row["bytes"] or sha256(source) != row["sha256"]:
        raise ValueError(f"Invalid tileset artifact: {name}")
    source.replace(target)
    if name == "boundaries":
        (directory / "extents.csv").replace(DATA / "extents.csv")
    return row


def candidates():
    with duckdb.connect() as con:
        return {f"{CELL_ZOOM}/{x}/{y}": (x, y, codes) for (x, y), codes in section_cells(con).items()}


def plan(names, cells, published_sections, force):
    previous = {(r["name"], r["section"]): r for r in published_sections}
    keep, jobs = [], []
    for name in sorted(names):
        with section_connection(name) as con:
            inputs = input_digests(con, name, cells)
        changed = []
        for section, value in inputs.items():
            row = previous.get((name, section))
            if not force and row and row["input_digest"] == value:
                keep.append(row)
            else:
                changed.append((section, value))
        size = 300 // MINUTES[name]
        for offset in range(0, len(changed), size):
            batch = dict(changed[offset:offset + size])
            jobs.append({"name": name, "sections": " ".join(batch), "key": digest(batch),
                         "minutes": len(batch) * MINUTES[name]})
    return keep, jobs


def build_batch(job, cells):
    name = job["name"]
    selected = {key: cells[key] for key in job["sections"].split()}
    with section_connection(name) as con:
        inputs = input_digests(con, name, selected)
        if job.get("key") and digest(inputs) != job["key"]:
            raise ValueError(f"{name}: inputs changed since planning")
        rows, empty = [], []
        for section, (x, y, codes) in selected.items():
            logger.info("%s: %s", name, section)
            with TemporaryDirectory(prefix=f"{name}-", dir=DATA) as work:
                out = build_section(con, section_sql(name, codes, x, y), name, x, y, Path(work))
                if out is not None:
                    rows.append({**store_section(name, section, out), "input_digest": inputs[section]})
                else:
                    empty.append(section)
        return {"inputs": inputs, "rows": rows, "empty": empty}


def collect(job, directory):
    result = json.loads((directory / "result.json").read_text())
    inputs = result["inputs"]
    if digest(inputs) != job["key"] or set(inputs) != set(job["sections"].split()):
        raise ValueError("Section inputs do not match the plan")
    # Every requested section has an input digest, even when clipping produced no tiles.
    seen = set(result["empty"])
    for row in result["rows"]:
        section = row["section"]
        if row["name"] != job["name"] or section in seen or inputs.get(section) != row["input_digest"]:
            raise ValueError(f"Unexpected section: {section}")
        seen.add(section)
        key = row["sha256"]
        if len(key) != 64 or any(c not in "0123456789abcdef" for c in key):
            raise ValueError("Invalid asset name")
        path = directory / "assets" / key
        target = DATA / "assets" / key
        if path.exists():
            path.replace(target)
        if target.stat().st_size != row["bytes"] or sha256(target) != key:
            raise ValueError(f"Invalid section asset: {section}")
    if seen != set(inputs):
        raise ValueError("Incomplete section results")
    return result["rows"]


def collect_inputs(directory: Path) -> None:
    shutil.rmtree(DATA / "inputs", ignore_errors=True)
    shutil.copytree(directory, DATA / "inputs")


def download(key, token, read):
    """Read the artifact maps-<key> of this run"""
    with TemporaryDirectory(dir=DATA) as work:
        subprocess.run([
            "gh", "run", "download", os.environ["GITHUB_RUN_ID"], "--repo", os.environ["GITHUB_REPOSITORY"],
            "--name", f"maps-{key}", "--dir", work,
        ], check=True, env={**os.environ, "GH_TOKEN": token})
        return read(Path(work))


def write_catalog(rows: list[dict], sections: list[dict]) -> None:
    rows.sort(key=lambda row: row["name"])
    sections.sort(key=lambda row: (row["name"], row["section"]))
    (DATA / "tiles.jsonl").write_text("".join(json.dumps(r) + "\n" for r in rows))
    (DATA / "tile_sections.jsonl").write_text("".join(json.dumps(r) + "\n" for r in sections))
    if os.environ.get("FDL_SOURCE") and any(r["name"] in atlas_catalog.NAMES for r in rows + sections):
        atlas_catalog.documents(DATA, Path(os.environ["FDL_SOURCE"]))


def prepare_atlas(directory: Path, source_date: str, base: Path | None = None, *, assets: Path | None = None) -> None:
    pair = atlas_catalog.stage(directory, source_date, assets or DATA / "assets")
    write_catalog(*atlas_catalog.combine(pair, base, DATA))


def restore_atlas(directory: Path, base: Path) -> None:
    pair = atlas_catalog.historical(directory)
    write_catalog(*atlas_catalog.combine(pair, base, DATA))


def main() -> None:
    token = os.environ.pop("MAPS_ARTIFACT_TOKEN", "")
    parser = argparse.ArgumentParser()
    command = parser.add_mutually_exclusive_group()
    command.add_argument("--plan", action="store_true")
    command.add_argument("--sections", help="Space-separated zoom-8 cells for one MAPS_TILESETS name")
    command.add_argument("--tileset", choices=sorted(WHOLE), help="Make one tileset for --assemble")
    command.add_argument("--assemble", type=Path, help="Directory containing maps-<key> artifact directories")
    command.add_argument("--atlas", type=Path, help="Stage the local seven-file Atlas and Japan detail")
    command.add_argument("--restore-atlas", type=Path, help="Restore the Atlas pair from a previous data directory")
    parser.add_argument("--base", type=Path, help="Current data directory with Maps catalog rows and extents")
    parser.add_argument("--source-date", help="Protomaps snapshot date (YYYYMMDD)")
    parser.add_argument("--force", action="store_true")
    parser.add_argument("--key", help="Expected batch digest for --sections")
    args = parser.parse_args()
    mode = os.environ.get("SYNC_MODE", "")
    if args.atlas or args.restore_atlas:
        if mode or os.environ.get("MAPS_TILESETS") or args.force or args.key:
            parser.error("Local Atlas staging cannot run as part of Apply")
        if args.atlas and args.source_date:
            prepare_atlas(args.atlas, args.source_date, args.base)
        elif args.restore_atlas and args.base and not args.source_date:
            restore_atlas(args.restore_atlas, args.base)
        else:
            parser.error("Use --atlas with --source-date, or --restore-atlas with --base")
        return
    if args.base or args.source_date:
        parser.error("--base and --source-date are only for Atlas")
    remote = mode.startswith("maps-assemble:")
    if remote:
        if not token:
            raise ValueError("Missing artifact download credentials")
        _, names, force, expected = mode.split(":")
        args.force = force == "1"
        only = set(names.split(","))
    else:
        only = set(os.environ.get("MAPS_TILESETS", "").split())
    (DATA / "assets").mkdir(parents=True, exist_ok=True)
    known = WHOLE.keys() | DATASETS.keys()
    if unknown := only - known:
        parser.error(f"Unknown tilesets: {sorted(unknown)}")
    if remote and not only:
        parser.error("SYNC_MODE names no tilesets")
    if args.tileset:
        (DATA / "result.json").write_text(json.dumps(build_whole(args.tileset)))
        return
    if args.sections is not None:
        if len(only) != 1 or only - DATASETS.keys() or not args.sections.split():
            parser.error("Select one tileset and at least one section")
        job = {"name": only.pop(), "sections": args.sections, "key": args.key}
        result = build_batch(job, candidates())
        (DATA / "result.json").write_text(json.dumps(result))
        return

    names = only or set(known)
    selected, whole = names & DATASETS.keys(), names & WHOLE.keys()
    prebuilt = remote or args.assemble
    if remote:
        download("inputs", token, collect_inputs)
    elif not args.assemble:
        pin({d for name in selected for d in DATASETS[name]} | set(datasets_of(t for name in whole for t in WHOLE[name][1])))
    if args.plan:
        rows, previous = published(selected)
        if not args.force:
            current = {row["name"]: row["input_digest"] for row in rows}
            whole = {name for name, value in whole_digests(whole).items() if current.get(name) != value}
    else:
        rows, previous = published(names)
        if not prebuilt:
            rows.extend(build_whole(name) for name in WHOLE if name in whole)
    cells = candidates() if selected else {}
    if selected and not cells:
        raise ValueError("No municipality extents found")
    kept, jobs = plan(selected, cells, previous, args.force)
    signature = digest([jobs, kept])
    if args.plan:
        # A shrinking candidate set can require publication even without a build job.
        removed = not jobs and len(kept) < sum(row["name"] in selected for row in previous)
        mode = f"maps-assemble:{','.join(sorted(selected | whole))}:{int(args.force)}:{signature}"
        builds = [*jobs, *({"name": name, "sections": "", "key": name} for name in sorted(whole))]
        matrix = json.dumps({"include": builds}, separators=(",", ":"))
        print(matrix)
        if output := os.environ.get("GITHUB_OUTPUT"):
            with open(output, "a") as stream:
                print(f"matrix={matrix}", f"count={len(builds)}", f"mode={mode}",
                      f"removed={int(removed)}", sep="\n", file=stream)
        return
    if remote and signature != expected:
        raise ValueError("Plan changed before publication. Start a new run.")
    sections = [r for r in previous if r["name"] not in selected] + kept
    for job in jobs:
        if remote:
            sections.extend(download(job["key"], token, lambda path, job=job: collect(job, path)))
        elif args.assemble:
            sections.extend(collect(job, args.assemble / f"maps-{job['key']}"))
        else:
            sections.extend(build_batch(job, cells)["rows"])
    # After the sections: a new boundaries tileset replaces extents.csv, which the plan was made from.
    if prebuilt:
        for name in sorted(whole):
            rows.append(
                download(name, token, lambda path, name=name: collect_whole(name, path))
                if remote else collect_whole(name, args.assemble / f"maps-{name}")
            )
    for name in selected:
        built = [r for r in sections if r["name"] == name]
        if built:
            sources = [f"https://queria.io/datasets/queria/{d}" for d in DATASETS[name]]
            rows.append(store_section_archive(name, built, sources))
    write_catalog(rows, sections)
    if not args.assemble:
        dbt_build()


if __name__ == "__main__":
    main()
