"""Stage a complete Atlas pair in the existing Maps catalog format, without publishing."""

import csv
import errno
import hashlib
import json
import os
import re
import shutil
import subprocess
from datetime import date
from pathlib import Path
from tempfile import TemporaryDirectory

from section_archive import _section_info
from tools.atlas.credits import LICENSE_URL, OSM_URL, validate_credits

NAMES = {"atlas", "atlas_detail"}
ZOOMS = {"low": (0, 11), "z12": (12, 12), "z13": (13, 13),
         "q0": (14, 14), "q1": (14, 14), "q2": (14, 14), "q3": (14, 14), "detail": (14, 14)}


def source(day: str) -> dict:
    stamp = date.fromisoformat(day)
    return {"source_date": stamp.isoformat(), "source_urls": [f"https://build.protomaps.com/{stamp:%Y%m%d}.pmtiles"]}


def generation(info: dict, files: dict) -> str:
    # Bind the two tables to the same day and all eight immutable assets, including their sizes.
    return hashlib.sha256(json.dumps([info, files], sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def stage(directory: Path, day: str, assets: Path) -> tuple[list[dict], list[dict]]:
    info = source(day)
    assets.mkdir(parents=True, exist_ok=True)
    files, metadata = {}, {}
    with TemporaryDirectory(dir=assets.parent) as tmp:
        for key, zooms in ZOOMS.items():
            path = directory / f"{key}.pmtiles"
            size = path.stat().st_size
            if not 0 < size < 5 * 1024**3:
                raise ValueError(f"{key} outside the single-upload size limit")
            path = path.resolve(strict=True)
            staged = Path(tmp) / f"{key}.pmtiles"
            try:
                os.link(path, staged)
            except OSError as exc:
                if exc.errno != errno.EXDEV:
                    raise
                shutil.copyfile(path, staged)
            lo, hi, _, meta = _section_info(staged)
            if (lo, hi) != zooms:
                raise ValueError(f"{key} must cover zooms {zooms}")
            if (key == "detail" or "source_date" in meta) and source(meta.get("source_date", "")) != info:
                raise ValueError(f"{key} source date mismatch")
            subprocess.run(["pmtiles", "verify", str(staged)], check=True)
            with staged.open("rb") as stream:
                sha = hashlib.file_digest(stream, "sha256").hexdigest()
            files[key] = {"sha256": sha, "bytes": size}
            metadata[key] = meta
        etag = metadata["detail"].get("source_etag")
        if any(meta.get("source_etag", etag) != etag for meta in metadata.values()):
            raise ValueError("Atlas and detail snapshots have different ETags")
        for key, meta in metadata.items():
            validate_credits(meta, key)
        expected = {k: v["sha256"] for k, v in files.items() if k != "low"}
        if metadata["low"].get("atlas") != expected:
            raise ValueError("Atlas metadata does not match the six sections and detail")
        for key, item in files.items():
            (Path(tmp) / f"{key}.pmtiles").replace(assets / item["sha256"])
    token = generation(info, files)
    rows = [{"name": name, **files[key], **info, "input_digest": token}
            for name, key in (("atlas", "low"), ("atlas_detail", "detail"))]
    sections = [{"name": "atlas", "section": key, **item, "input_digest": token}
                for key, item in files.items() if key not in ("low", "detail")]
    return rows, sections


def read(directory: Path) -> tuple[list[dict], list[dict]]:
    def table(name: str):
        return [json.loads(line) for line in (directory / name).read_text().splitlines()]

    return table("tiles.jsonl"), table("tile_sections.jsonl")


def historical(directory: Path) -> tuple[list[dict], list[dict]]:
    rows, sections = read(directory)
    rows = [r for r in rows if r["name"] in NAMES]
    sections = [r for r in sections if r["name"] in NAMES]
    if (len(rows) != 2 or {r["name"] for r in rows} != NAMES or len(sections) != 6
            or any(r["name"] != "atlas" for r in sections)
            or {r["section"] for r in sections} != ZOOMS.keys() - {"low", "detail"}):
        raise ValueError("Incomplete historical Atlas pair")
    info = source(rows[0]["source_date"])
    files = {}
    for row in rows:
        if any(row[k] != v for k, v in info.items()):
            raise ValueError("Inconsistent historical Atlas source")
        files["low" if row["name"] == "atlas" else "detail"] = row
    files.update({r["section"]: r for r in sections})
    for item in files.values():
        if not re.fullmatch("[0-9a-f]{64}", item["sha256"]) or not 0 < item["bytes"] < 5 * 1024**3:
            raise ValueError("Invalid historical asset")
    token = generation(info, {k: {"sha256": r["sha256"], "bytes": r["bytes"]} for k, r in files.items()})
    if any(r["input_digest"] != token for r in files.values()):
        raise ValueError("Inconsistent historical Atlas pair")
    return rows, sections


def combine(pair: tuple[list[dict], list[dict]], base: Path | None, data: Path) -> tuple[list[dict], list[dict]]:
    """Carry forward unrelated rows and the current extents, even when rolling back."""
    rows, sections = pair
    data.mkdir(parents=True, exist_ok=True)
    if base is None:
        if (data / "tiles.jsonl").exists() or (data / "tile_sections.jsonl").exists():
            raise ValueError("Specify --base to update an existing catalog")
        (data / "extents.csv").write_text("code,west,south,east,north\n")
    else:
        previous, parts = read(base)
        rows.extend(r for r in previous if r["name"] not in NAMES)
        sections.extend(r for r in parts if r["name"] not in NAMES)
        if base.resolve() != data.resolve():
            shutil.copyfile(base / "extents.csv", data / "extents.csv")
    return rows, sections


REGIONS = {"q0": "nw", "q1": "sw", "q2": "se", "q3": "ne", "detail": "japan"}


def documents(directory: Path, destination: Path) -> None:
    """Derive both versioned resources from the same validated rows used by dbt."""
    rows, sections = historical(directory)
    files = {"low" if r["name"] == "atlas" else "detail": r for r in rows}
    files.update({r["section"]: r for r in sections})
    info = files["low"]
    day, url, token = info["source_date"], info["source_urls"][0], info["input_digest"]
    with (destination / "atlas-files.csv").open("w", encoding="utf-8", newline="") as stream:
        writer = csv.writer(stream, lineterminator="\n")
        writer.writerow(["filename", "role", "minzoom", "maxzoom", "region", "source_date", "source_url",
                         "input_digest", "bytes", "sha256", "path", "attribution", "license_url"])
        for key, (lo, hi) in ZOOMS.items():
            row = files[key]
            sha = row["sha256"]
            writer.writerow([
                f"{key}.pmtiles", row["name"], lo, hi, REGIONS.get(key, "world"), day, url, token,
                row["bytes"], sha, f"assets/{sha}", "© OpenStreetMap contributors · Protomaps · Natural Earth",
                LICENSE_URL,
            ])
    (destination / "atlas-NOTICE.md").write_text(f"""# Queria Maps — Atlas

[© OpenStreetMap contributors]({OSM_URL}) · [Protomaps](https://protomaps.com/) · [Natural Earth](https://www.naturalearthdata.com/)

[Protomaps {day}]({url}) · [Source notices](https://github.com/protomaps/basemaps/blob/main/LICENSE_DATA.md)

[{token}](atlas-files.csv)

## 日本語

世界背景7本と国内詳細1本のOpenStreetMap由来のデータベースは[ODbL 1.0]({LICENSE_URL})で提供します。
Queriaが地物・属性を選び、世界をズームと地域ごとに分割し、日本周辺の詳細を抽出しました。
目録のpathはデータセットのルートからの相対パスです。同じ版の8本を取得し、バイト数とSHA-256を照合してください。
商用利用・加工・再配布ができます。出典と権利通知を保持し、公開する派生データベースに継承・提供の条件を適用してください。
ほかのタイルセットには各原典の条件が適用されます。

## English

The OpenStreetMap-derived database in the seven world archives and the Japan detail archive is available under [ODbL 1.0]({LICENSE_URL}).
Queria selected features and attributes, split the world by zoom and region and extracted detail around Japan.
Resolve each path against the dataset root. Download all eight files from this version and verify their sizes and SHA-256 digests.
Commercial use, modification and redistribution are permitted subject to attribution, retention of notices,
share-alike and access obligations for publicly used derivative databases. Other tilesets retain their own terms.
""", encoding="utf-8")
    # FDL_SOURCE is specific to one commit. Keep generated files out of the Git checkout.
    (destination / "atlas-documents.fdl.yml").write_text(
        "table: tilesets.tilesets\ndocuments: [atlas-files.csv, atlas-NOTICE.md]\n"
    )
