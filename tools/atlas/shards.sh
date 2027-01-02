#!/usr/bin/env bash
# Usage: SOURCE_DAY=YYYYMMDD bash tools/atlas/shards.sh new-directory
set -euo pipefail
unset AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY ATLAS_ENDPOINT ATLAS_BUCKET
export PYTHONUNBUFFERED=1
python -c 'import sys; sys.exit(0 if __debug__ else 1)'
base=$(cd "$(dirname "$0")" && pwd)
dest=${1:?expected new output directory}
[[ ! -e "$dest" ]] || { echo "output exists" >&2; exit 1; }
stage=$(mktemp -d "${dest}.build.XXXXXXXX")
stage=$(cd "$stage" && pwd)
pid=""
cleanup() {
  if [[ -n "$pid" ]]; then
    touch "$stage/work/stop"
    wait "$pid" || true
  fi
  rm -rf -- "$stage"
}
trap cleanup EXIT
(
  cd "$stage"
  python "$base/prepare.py"
  python "$base/detail.py"
  python "$base/audit.py"
  mkdir assets
  mv domestic-detail.pmtiles assets/detail.pmtiles
)
(
  cd "$stage"
  python "$base/convert.py" > work/conversion.log || { touch work/stop; exit 1; }
) &
pid=$!
(cd "$stage" && python "$base/shards.py" assets)
wait "$pid"
pid=""
tail -1 "$stage/work/conversion.log"
for file in "$stage"/assets/*.pmtiles; do
  pmtiles verify "$file"
done
mv "$stage/assets" "$dest"
