"""地図のタイルセットのデータセットを作る。

1. basemap: Protomaps の全球の日次ビルドから日本の範囲を切り出す (pmtiles extract)
2. boundaries: Queria の nlftp・e_stat の境界を書き出し、tippecanoe で地域コードで塗るためのタイルにする。
   あわせて都道府県・市区町村の範囲を data/extents.csv に書く
3. タイルセットを data/assets/<sha256> に置き、data/tiles.jsonl に一覧を書いて dbt で表にする

pmtiles・tippecanoe・tile-join が要る (scripts/build.sh が無ければ入れる)。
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
# 南は沖ノ鳥島、東は南鳥島まで。海のタイルは実体が無いので広く取ってもほとんど増えない
BBOX = "122.5,20.2,154.1,45.7"
BASEMAP_MAXZOOM = 14
QUERIA = "https://data.queria.io/datasets/queria"
# レイヤー名・表・地域コードの列・ズームの範囲
BOUNDARIES = (
    ("prefecture", "nlftp.boundary.prefecture", "prefecture_code", 0, 10),
    ("city", "nlftp.boundary.municipality", "lg_code", 4, 12),
    ("small_area", "e_stat.boundary.small_area", "key_code", 10, 13),
)
BOUNDARY_SOURCES = ["https://queria.io/datasets/queria/nlftp", "https://queria.io/datasets/queria/e_stat"]
BOUNDARY_ATTRIBUTION = (
    '<a href="https://nlftp.mlit.go.jp/ksj/">国土数値情報</a> '
    '<a href="https://www.e-stat.go.jp/gis">e-Stat</a>'
)
TIPPECANOE = [
    "--force", "--no-feature-limit", "--no-tile-size-limit", "--detect-shared-borders",
    "--no-tiny-polygon-reduction", "-y", "code", "-P", "-q",
]  # fmt: skip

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
    """直近 8 日で一番新しい日次ビルドの日付 (YYYYMMDD)。保持は約 1 週間で、当日分はまだ無いことがある"""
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
    # レイヤーごとにズームの幅が違うので mismatched maxzooms の警告が出るが、意図どおり
    run(
        "tile-join", "--force", "-q", "--no-tile-size-limit", "-n", "boundaries", "-N", "", "-A", BOUNDARY_ATTRIBUTION,
        "-o", str(out), *layers,
    )  # fmt: skip
    for layer in layers:
        Path(layer).unlink()
    return out, {"source_date": datetime.now(timezone.utc).date().isoformat(), "source_urls": BOUNDARY_SOURCES}


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def store(name: str, path: Path, info: dict) -> dict:
    """タイルセットをアセットに置き、main.tiles の 1 行を返す"""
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
    rows = [store(name, *make()) for name, make in (("basemap", basemap), ("boundaries", boundaries))]
    (DATA / "tiles.jsonl").write_text("".join(json.dumps(r) + "\n" for r in rows))
    dbt_build()


if __name__ == "__main__":
    main()
