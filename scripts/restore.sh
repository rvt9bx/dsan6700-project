#!/usr/bin/env bash
# Restore one Qdrant collection from a snapshot made by backup.sh.
#
# Run on the instance from the repo folder: scripts/restore.sh <file.snapshot> [-y]
# This REPLACES the live collection with the one in the file. -y skips the question.
set -euo pipefail

file=${1:?usage: scripts/restore.sh <collection@time.snapshot> [-y]}
[ -f "$file" ] || { echo "No such file: $file" >&2; exit 1; }
file="$(cd "$(dirname "$file")" && pwd)/$(basename "$file")"  # full path, before the cd below
cd "$(dirname "$0")/.."
c=$(basename "$file")
c=${c%%@*}  # backup.sh names files <collection>@<time>.snapshot

qdrant() { docker compose exec -T app python - "$@" < scripts/qdrant.py; }
# sha256sum on Linux (the instance), shasum on macOS
sha256() { if command -v sha256sum >/dev/null; then sha256sum "$@"; else shasum -a 256 "$@"; fi; }

if [ -f "$file.sha256" ]; then
  (cd "$(dirname "$file")" && sha256 -c "$(basename "$file").sha256" >/dev/null) \
    || { echo "Checksum does not match; the file is damaged" >&2; exit 1; }
  echo "Checksum OK"
fi

if [ "${2:-}" != "-y" ]; then
  read -r -p "Replace collection $c with $file? [y/N] " answer
  [ "$answer" = y ] || exit 1
fi

start=$(date +%s)
upload=/qdrant/snapshots/restore-upload.snapshot
docker compose exec -T qdrant mkdir -p /qdrant/snapshots
docker compose cp "$file" "qdrant:$upload"
qdrant recover "$c" "file://$upload"
docker compose exec -T qdrant rm -f "$upload"

echo "Restored $c: $(qdrant count "$c") points in $(( $(date +%s) - start )) s"
