#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
export PYTHONUNBUFFERED=1
python -c 'import sys; sys.exit(0 if __debug__ else 1)'
if [[ "$MODE" == rollback ]]; then
  exec python release.py rollback
fi
# Keep R2 credentials out of the download and filtering processes.
without_r2() (
  unset AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY ATLAS_ENDPOINT ATLAS_BUCKET
  "$@"
)
without_r2 python prepare.py
without_r2 python detail.py
without_r2 python audit.py
( without_r2 python convert.py || { touch work/stop; exit 1; } ) > work/conversion.log &
pid=$!
trap 'touch work/stop' EXIT
python assemble.py
wait "$pid"
tail -1 work/conversion.log
python release.py finish
trap - EXIT
