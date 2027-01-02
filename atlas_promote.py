"""FDL build command for a reviewed Atlas pair. Never change unrelated layers."""
import argparse
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import UUID

from section_archive import _section_info
import atlas_catalog
from atlas_build import checked, export_tables
import main


def stage(directory, generation, parent):
    if os.getenv("FDL_NATIVE_BUILD") != "1" or not os.getenv("FDL_SOURCE"):
        raise ValueError("Requires an FDL build")
    active = json.loads(Path(".fdl/parent.json").read_bytes())
    if active["fdl:commit"] != str(UUID(parent)):
        raise ValueError("Maps base changed since review")
    catalog = checked(directory / "catalog.json", {"hash": "sha256:" + generation})
    version, = json.loads(catalog)["resources"]
    manifest = json.loads(checked(directory / "manifest.json", version))
    if manifest["fdl:commit"] != version["fdl:commit"]:
        raise ValueError("Wrong private manifest")
    for name in ("atlas-files.csv", "atlas-NOTICE.md"):
        entry, = [r for r in manifest["resources"] if r["name"] == name]
        checked(directory / name, entry)
    with TemporaryDirectory() as tmp:
        base = Path(tmp)
        export_tables(base)
        rows, sections = atlas_catalog.read(base)
        prior = {r["sha256"] for r in rows + sections if r["name"] not in atlas_catalog.NAMES}
        reviewed = {r["hash"].removeprefix("sha256:") for r in manifest["resources"] if r.get("fdl:role") == "asset"}
        day = _section_info(directory / "detail.pmtiles")[3]["source_date"]
        assets = Path(os.environ["FDL_ASSETS"])
        assets.mkdir(exist_ok=True, parents=True)
        if any(assets.iterdir()):
            raise ValueError("Use an empty FDL_ASSETS directory")
        pair = atlas_catalog.stage(directory, day, assets)
        hashes = {r["sha256"] for r in pair[0] + pair[1]}
        if len(hashes) != 8 or hashes & prior or reviewed != prior | hashes:
            raise ValueError("Private and public base assets differ")
        main.write_catalog(*atlas_catalog.combine(pair, base, main.DATA))
        for name in ("atlas-files.csv", "atlas-NOTICE.md"):
            if (Path(os.environ["FDL_SOURCE"]) / name).read_bytes() != (directory / name).read_bytes():
                raise ValueError("Documents differ from the reviewed version")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("generation")
    parser.add_argument("parent")
    args = parser.parse_args()
    stage(args.directory, args.generation, args.parent)
    main.dbt_build()
