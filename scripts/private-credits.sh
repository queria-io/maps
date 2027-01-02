#!/usr/bin/env bash
# Two independent FDL commits sharing one immutable Maps base, on a single runner.
set -euo pipefail
cd -P "$(dirname "$0")/.."
: "${RUNNER_TEMP:?}"
d="$RUNNER_TEMP/maps-preview"
case "$1" in
  first|second)
    unset AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY ATLAS_BUCKET ATLAS_ENDPOINT FDL_TOKEN
    export FDL_V2="$RUNNER_TEMP/fdl/bin/fdl" ATLAS_PRIVATE_BUILD=1
    source scripts/install-tools.sh
    if [[ "$1" == first ]]; then
      SOURCE_DAY=$(python -c 'import datetime as d,os; print((d.datetime.strptime(os.environ["SOURCE_DAY"],"%Y%m%d")-d.timedelta(days=1)).strftime("%Y%m%d"))')
      export SOURCE_DAY
      bash scripts/private-maps.sh
    else
      [[ "$SOURCE_DAY" =~ ^[0-9]{8}$ && -f "$d/verified" && -f "$d/base/snapshot.json" ]]
      rm -rf -- "$d/store" "$d/pair"
      printf '%s\n' "$SOURCE_DAY" > "$d/day"
      bash tools/atlas/shards.sh "$d/pair"
      FDL_V2_STORE="$d/store" scripts/atlas-preview.sh --atlas "$d/pair" --source-date "$SOURCE_DAY" --maps "$d/base"
    fi
    ;;
  save|exercise)
    mode=build
    if [[ "$1" == exercise ]]; then mode=exercise; fi
    ATLAS_DIRECT=1 python tools/atlas/private_maps.py "$mode" --store "$d/store" --snapshot "$d/base/snapshot.json" --day "$(cat "$d/day")"
    touch "$d/verified"
    ;;
  *) exit 2 ;;
esac
