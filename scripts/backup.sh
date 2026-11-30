#!/usr/bin/env bash
# Back up every Qdrant collection to $BACKUP_DIR as a snapshot file.
#
# Run on the instance from the repo folder: scripts/backup.sh
# Then copy the files off the instance (see docs/BACKUP.md).
#
#   BACKUP_DIR  where the snapshots go (default ~/movierec-backups, outside the repo)
#   KEEP        how many snapshots to keep per collection (default 7)
set -euo pipefail
cd "$(dirname "$0")/.."

BACKUP_DIR=${BACKUP_DIR:-$HOME/movierec-backups}
KEEP=${KEEP:-7}
mkdir -p "$BACKUP_DIR"

qdrant() { docker compose exec -T app python - "$@" < scripts/qdrant.py; }
# sha256sum on Linux (the instance), shasum on macOS
sha256() { if command -v sha256sum >/dev/null; then sha256sum "$@"; else shasum -a 256 "$@"; fi; }

stamp=$(date -u +%Y%m%dT%H%M%SZ)
collections=$(qdrant collections)
if [ -z "$collections" ]; then
  echo "Qdrant has no collections; nothing to back up" >&2
  exit 1
fi

for c in $collections; do
  points=$(qdrant count "$c")
  name=$(qdrant snapshot "$c")
  file="$BACKUP_DIR/$c@$stamp.snapshot"

  # Qdrant writes the snapshot inside its container, which is not a volume; copy it out, then delete it there
  docker compose cp "qdrant:/qdrant/snapshots/$c/$name" "$file"
  qdrant delete-snapshot "$c" "$name"

  sha=$(sha256 "$file" | cut -d' ' -f1)
  echo "$sha  $(basename "$file")" > "$file.sha256"
  size=$(du -h "$file" | cut -f1)
  printf '%s\t%s\t%s points\t%s\t%s\n' "$stamp" "$c" "$points" "$size" "$sha" >> "$BACKUP_DIR/backups.log"
  echo "Backed up $c: $points points, $size -> $file"

  # keep only the newest $KEEP snapshots of this collection
  ls -1t "$BACKUP_DIR/$c@"*.snapshot | tail -n +"$((KEEP + 1))" | while read -r old; do
    rm -f "$old" "$old.sha256"
    echo "Removed old backup $old"
  done
done
