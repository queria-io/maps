#!/usr/bin/env bash
# Build without R2 or production credentials. Only the next step can switch storage.
set -euo pipefail
cd -P "$(dirname "$0")/.."
unset AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY ATLAS_BUCKET ATLAS_ENDPOINT FDL_TOKEN
d="${RUNNER_TEMP:?}/maps-preview"
mkdir "$d"
export SOURCE_DAY="${SOURCE_DAY:-$(python -c 'from datetime import UTC,datetime,timedelta; print((datetime.now(UTC)-timedelta(days=2)).strftime("%Y%m%d"))')}"
[[ "$SOURCE_DAY" =~ ^[0-9]{8}$ ]] || exit 2
printf '%s\n' "$SOURCE_DAY" > "$d/day"
python -c 'import shutil,sys; sys.exit(shutil.disk_usage(sys.argv[1]).free < 45 * 2**30)' "$d"
.venv/bin/python tools/atlas/import_maps.py "$d/base"
bash tools/atlas/shards.sh "$d/pair"
FDL_V2_STORE="$d/store" scripts/atlas-preview.sh --atlas "$d/pair" --source-date "$SOURCE_DAY" --maps "$d/base"
test -s "$d/store/datapackage.json"
