#!/usr/bin/env bash
# Explicit local destination only. Never inherit the public Apply target.
set -euo pipefail
cd -P "$(dirname "$0")/.."
: "${FDL_V2:?set FDL_V2 to the absolute path of the fdl executable}"
: "${FDL_V2_STORE:?set FDL_V2_STORE to a local folder outside this checkout}"
[[ "$FDL_V2_STORE" = /* ]] || exit 2
if [[ -n "${GITHUB_ACTIONS:-}" ]]; then
  [[ "${ATLAS_PRIVATE_BUILD:-}" == 1 && "$FDL_V2_STORE" == "$RUNNER_TEMP/maps-preview/store" ]] || exit 2
fi
export FDL_REMOTE=http://127.0.0.1:8743/datasets/queria/maps/
unset AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY ATLAS_BUCKET ATLAS_ENDPOINT
unset FDL_CREATE FDL_TOKEN FDL_PUSH_VERSION SYNC_MODE MAPS_TILESETS
mkdir -p "$FDL_V2_STORE" data
FDL_V2_STORE=$(cd -P "$FDL_V2_STORE" && pwd -P)
[[ "$FDL_V2_STORE/" != "$PWD/"* && "$FDL_V2_STORE" != / ]] || exit 2
export RUNNER_TEMP="$(cd -P "${RUNNER_TEMP:-${TMPDIR:-/tmp}}" && pwd -P)"
# Serialize writes to the workspace and store. FDL also guards the publish step.
mkdir data/atlas.lock
trap 'rmdir data/atlas.lock' EXIT
mkdir "$FDL_V2_STORE/.atlas.lock"
trap 'rmdir data/atlas.lock "$FDL_V2_STORE/.atlas.lock"' EXIT
stage=$(mktemp -d "$PWD/data/atlas.XXXXXXXX")
trap 'rm -rf -- "$stage"; rmdir data/atlas.lock "$FDL_V2_STORE/.atlas.lock"' EXIT
export FDL_ASSETS="$stage/assets"
mkdir "$FDL_ASSETS"
if [[ "${1:-}" == --generate ]]; then
  [[ $# == 2 && "$2" =~ ^[0-9]{8}$ ]] || exit 2
  SOURCE_DAY="$2" bash tools/atlas/shards.sh "$stage/pair"
  set -- --atlas "$stage/pair" --source-date "$2"
fi
scripts/build.sh python atlas_build.py "$@"
