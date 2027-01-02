"""Pin one Protomaps build. Keep its z0-14 directory, not the planet file."""

import json
import os
from datetime import UTC, datetime, timedelta
from pathlib import Path

from pmtiles.tile import deserialize_header

from upstream import plan


def prepare():
    day = os.getenv("SOURCE_DAY") or (datetime.now(UTC) - timedelta(days=2)).strftime(
        "%Y%m%d"
    )
    if len(day) != 8 or not day.isascii() or not day.isdigit():
        raise ValueError("expected YYYYMMDD")
    datetime.strptime(day, "%Y%m%d")
    url = f"https://build.protomaps.com/{day}.pmtiles"
    header, tail, tag, end = plan(url, 14)
    if os.getenv("SOURCE_ETAG") and tag != os.environ["SOURCE_ETAG"]:
        raise RuntimeError("source ETag differs from plan")
    h = deserialize_header(header[:127])
    d = Path("work")
    d.mkdir()
    n = h["metadata_length"]
    (d / "metadata").write_bytes(tail[:n])
    (d / "index").write_bytes(header + tail[n:])
    manifest = {"url": url, "date": day, "etag": tag, "size": end, "zoom": 14}
    (d / "source.json").write_text(json.dumps(manifest))
    print("snapshot", day, end)


if __name__ == "__main__":
    prepare()
