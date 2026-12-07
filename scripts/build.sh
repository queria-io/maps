#!/usr/bin/env bash
# The tileset (made by main.py) goes in data/assets. fdl push uploads what the repository lacks to assets/<sha256>
set -euo pipefail
cd "$(dirname "$0")/.."
# Adds the install location to PATH, so source it in the same shell
source scripts/install-tools.sh
mkdir -p data/assets
export FDL_ASSETS="${FDL_ASSETS:-$PWD/data/assets}"
exec shared/scripts/build-fdl.sh "$@"
