#!/usr/bin/env bash
# タイルセット (main.py が作る) は data/assets に置く。fdl push がリポジトリに無いものを assets/<sha256> に上げる
set -euo pipefail
cd "$(dirname "$0")/.."
scripts/install-tools.sh
mkdir -p data/assets
export FDL_ASSETS="${FDL_ASSETS:-$PWD/data/assets}"
exec shared/scripts/build-fdl.sh "$@"
