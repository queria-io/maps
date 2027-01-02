"""Build or restore Atlas through scripts/build.sh and the existing Maps models."""

import argparse
import hashlib
import json
import os
import re
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import UUID

import duckdb

import atlas_catalog
import main
from section_archive import _section_info
from tools.atlas.credits import validate_credits


def literal(path: Path) -> str:
    return str(path.resolve(strict=True)).replace("'", "''")


def export_tables(directory: Path, history: Path | None = None) -> None:
    """Use the working catalog for current rows and a frozen catalog for rollback."""
    with duckdb.connect() as db:
        if history is None:
            db.execute("LOAD sqlite")
            catalog = literal(Path(os.environ["FDL_WORKING"]))
            options = "META_TYPE 'sqlite'"
        else:
            catalog = literal(history)
            tables = literal(history.parent.parent / "tables")
            options = f"DATA_PATH '{tables}/', OVERRIDE_DATA_PATH true"
        db.execute(f"ATTACH 'ducklake:{catalog}' AS snapshot (READ_ONLY, {options})")
        for table, name, fmt in (
            ("tilesets", "tiles.jsonl", "FORMAT JSON, ARRAY false"),
            ("tileset_sections", "tile_sections.jsonl", "FORMAT JSON, ARRAY false"),
            ("extents", "extents.csv", "FORMAT CSV, HEADER true"),
        ):
            db.execute(
                f"COPY snapshot.tilesets.{table} TO ? ({fmt})", [str(directory / name)]
            )


def checked(path: Path, reference: dict) -> bytes:
    data = path.read_bytes()
    if "sha256:" + hashlib.sha256(data).hexdigest() != reference["hash"]:
        raise ValueError(f"Corrupt snapshot: {path.name}")
    return data


def rollback(store: Path, base: Path) -> None:
    """Restore only the last different pair. No independent 'current' pointer."""
    active = atlas_catalog.historical(base)[0][0]["input_digest"]
    versions = json.loads((store / "datapackage.json").read_bytes())["resources"]
    if (
        versions[-1]["fdl:commit"]
        != json.loads(Path(".fdl/parent.json").read_bytes())["fdl:commit"]
    ):
        raise ValueError("The current version changed, retry")
    with TemporaryDirectory() as tmp:
        previous = Path(tmp)
        for version in reversed(versions[:-1]):
            if "fdl:expired" in version or "fdl:withdrawn" in version:
                continue
            cid = str(UUID(version["fdl:commit"]))
            document = json.loads(checked(store / f"datapackage-{cid}.json", version))
            catalog = store / "commits" / f"{cid}.db"
            checked(catalog, document["fdl:ducklakeCatalog"])
            export_tables(previous, catalog)
            if not any(
                r["name"] in atlas_catalog.NAMES
                for r in atlas_catalog.read(previous)[0]
            ):
                continue
            rows, sections = atlas_catalog.historical(previous)
            if rows[0]["input_digest"] == active:
                continue
            for row in rows + sections:
                if not re.fullmatch("[a-f0-9]{64}", row["sha256"]):
                    raise ValueError("Invalid historical asset")
                file = store / "assets" / row["sha256"]
                if file.stat().st_size != row["bytes"]:
                    raise ValueError("Missing or incomplete rollback asset")
                if main.sha256(file) != row["sha256"]:
                    raise ValueError("Corrupt rollback asset")
                key = row.get("section", "low" if row["name"] == "atlas" else "detail")
                validate_credits(_section_info(file)[3], key)
                # The shared build only fetches its immediate parent. Present
                # older assets to fdl commit without another copy or upload.
                staged = Path(os.environ["FDL_ASSETS"]) / file.name
                if not staged.exists():
                    os.link(file, staged)
            main.restore_atlas(previous, base)
            return
    raise ValueError("No earlier distinct Atlas pair")


def build():
    parser = argparse.ArgumentParser()
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--atlas", type=Path)
    mode.add_argument("--rollback", action="store_true")
    parser.add_argument("--source-date")
    parser.add_argument(
        "--maps", type=Path, help="Pinned base in a fresh private store"
    )
    args = parser.parse_args()
    if not os.environ.get("FDL_V2_STORE") or os.environ.get("FDL_NATIVE_BUILD") != "1":
        parser.error("Atlas preview requires a local FDL v2 build")
    with TemporaryDirectory() as directory:
        base = Path(directory)
        if args.maps:
            if args.rollback or Path(".fdl/parent.json").exists():
                parser.error("--maps requires an empty destination and --atlas")
            base = args.maps.resolve(strict=True)
            rows, sections = atlas_catalog.read(base)
            if not rows or not sections:
                raise ValueError("Invalid base release")
            if any(r["name"] in atlas_catalog.NAMES for r in rows + sections):
                atlas_catalog.historical(base)
            for row in rows + sections:
                if row["name"] in atlas_catalog.NAMES:
                    continue  # Replaced as a single generation by prepare_atlas.
                sha = row["sha256"]
                if not re.fullmatch("[a-f0-9]{64}", sha):
                    raise ValueError("Invalid source digest")
                source = base / "assets" / sha
                if source.stat().st_size != row["bytes"]:
                    raise ValueError("Truncated source asset")
                dest = Path(os.environ["FDL_ASSETS"]) / sha
                if not dest.exists():
                    os.link(source, dest)
        elif Path(".fdl/parent.json").exists():
            export_tables(base)
        else:
            if args.rollback:
                parser.error("No current version to roll back")
            (base / "extents.csv").write_text("code,west,south,east,north\\n")
            (base / "tiles.jsonl").touch()
            (base / "tile_sections.jsonl").touch()
        if args.atlas and args.source_date:
            current = [
                r
                for r in atlas_catalog.read(base)[0]
                if r["name"] in atlas_catalog.NAMES
            ]
            if (
                current
                and atlas_catalog.source(args.source_date)["source_date"]
                < current[0]["source_date"]
            ):
                parser.error("An earlier date requires rollback")
            main.prepare_atlas(
                args.atlas,
                args.source_date,
                base,
                assets=Path(os.environ["FDL_ASSETS"]),
            )
        elif args.rollback and not args.source_date:
            rollback(Path(os.environ["FDL_V2_STORE"]), base)
        else:
            parser.error("Provide --atlas DIR --source-date YYYYMMDD or --rollback")
    if args.maps:
        # Pre-link the verified inputs into this local, unpublished store.
        # FDL still checks the file hashes and publishes the three tables together.
        output = Path(os.environ["FDL_V2_STORE"]) / "assets"
        output.mkdir(exist_ok=True)
        for asset in Path(os.environ["FDL_ASSETS"]).iterdir():
            dest = output / asset.name
            if not dest.exists():
                os.link(asset, dest)
    main.dbt_build()


if __name__ == "__main__":
    build()
