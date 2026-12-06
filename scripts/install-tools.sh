#!/usr/bin/env bash
# Install the pmtiles CLI and tippecanoe if missing and add their location to PATH. scripts/build.sh sources this.
# Locally, install them with brew install pmtiles tippecanoe
PMTILES_VERSION=1.31.2
PMTILES_SHA256=3ed7dbf4ec2e6dfe5e25b6f70d1ffc932729f93c86db353bf514dd71010a312f
TIPPECANOE_VERSION=2.79.0
bin="${RUNNER_TEMP:-$HOME/.local}/bin"
mkdir -p "$bin"
export PATH="$bin:$PATH"

if ! command -v pmtiles >/dev/null; then
  tarball="$(mktemp)"
  curl -sSfL -o "$tarball" \
    "https://github.com/protomaps/go-pmtiles/releases/download/v${PMTILES_VERSION}/go-pmtiles_${PMTILES_VERSION}_Linux_x86_64.tar.gz"
  echo "${PMTILES_SHA256}  ${tarball}" | sha256sum -c -
  tar xz -C "$bin" -f "$tarball" pmtiles
fi

if ! command -v tippecanoe >/dev/null; then
  sudo apt-get update -q && sudo apt-get install -yq libsqlite3-dev zlib1g-dev
  src="$(mktemp -d)"
  git clone -q --depth 1 --branch "$TIPPECANOE_VERSION" https://github.com/felt/tippecanoe.git "$src"
  make -C "$src" -j"$(nproc)" >/dev/null
  cp "$src/tippecanoe" "$src/tile-join" "$bin/"
fi
