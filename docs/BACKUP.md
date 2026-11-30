# Backups

The only data we can't rebuild quickly is the Qdrant collection: re-running ingest takes 15 minutes or more and
needs the Parquet. So we back it up as a Qdrant **snapshot**, one file holding the whole collection, vectors and
payloads included.

Everything else is in git (code, config, dashboards), rebuilt on its own (the model weights), or not backed up
on purpose: the logs (including the "We're watching" click counts) and the Prometheus history are kept in volumes,
so they survive restarts and redeploys, but we accept losing them if the instance itself is lost. The in-memory job
list lasts an hour anyway.

The runbook links here for backup and restore.

## Back up

On the instance, from the repo folder:

```bash
time scripts/backup.sh
```

(`time` is optional; it prints how long the backup took, for the restore tests table below.) For each collection
it:

1. asks Qdrant for a snapshot,
2. copies the file out of the Qdrant container to `~/movierec-backups/<collection>@<UTC time>.snapshot`, then deletes
   it inside the container (that folder is not a volume, so it would be lost anyway),
3. writes a `.sha256` checksum next to it and a line to `~/movierec-backups/backups.log` (time, collection, point
   count, size, checksum),
4. keeps the newest 7 snapshots per collection (`KEEP=7`) and deletes older ones.

`BACKUP_DIR` changes where the files go. The folder is outside the repo, so a snapshot can never be committed.

### Before a deploy

We have no schema migrations: changing `EMBED_MODEL` makes a new collection (its name includes the model) and
leaves the old one alone, so rolling back still finds its data. Still, run `scripts/backup.sh` before any deploy
that changes `EMBED_MODEL` or re-runs ingest, so there is a copy from just before the change.

## Copy it off the instance

A backup on the same disk is lost with the instance. From your laptop:

```bash
scp 'exouser@<instance-hostname>:~/movierec-backups/*' ~/movierec-backups/
```

## Restore

```bash
scripts/restore.sh ~/movierec-backups/<collection>@<time>.snapshot
```

It checks the checksum, asks before replacing the live collection (`-y` skips the question), copies the file into
the Qdrant container, tells Qdrant to recover from it, and prints the point count and how long it took. Compare
the count with the backup's line in `backups.log`. The app needs no restart: `/ready` turns `ready` as soon as the
collection is back.

To restore onto a new instance, copy the snapshot there first (`scp` it into `~/movierec-backups/`), start the
stack with `docker compose up -d`, then run `restore.sh` instead of ingest.

## Restore tests

| Date (UTC) | Where | Snapshot | Points before → after | Backup time | Restore time | Result |
|---|---|---|---|---|---|---|
| 2026-11-24 15:08 | Local Docker (test data) | `movies__bge-small-en-v1-5@20261124T150837Z` (460 KB) | 24 → 0 (collection deleted) → 24 | about 1 s | 1 s | Pass: checksum OK, `/ready` went from `not ready` back to `ready`, and a recommendation for "a cozy mystery" returned Knives Out |
| 2026-11-29 22:25 | Jetstream2 (m3.small) | `movies__bge-small-en-v1-5@20261129T222537Z` (105 MB) | 30,854 → 30,854 | 2.0 s | 1.7 s | Pass: copied to a laptop (checksum OK), restored on the instance from the laptop copy (checksum OK), `/ready` stayed `ready`, and a recommendation over https for "a cozy mystery with a twist" returned Clue (1985) |

How the Jetstream2 test was run: `time scripts/backup.sh` on the instance, `scp` the snapshot to a laptop and
check it with `shasum -a 256 -c`, `scp` it back into a separate folder (`~/restore-test`), then
`time scripts/restore.sh ~/restore-test/<file> -y`, so the restore used the copy that had left the instance.

These times justify the 60 s limit per Qdrant call in `scripts/qdrant.py`: about 30 times the slowest call
measured (2 s for the 105 MB snapshot), which leaves room for the collection to grow.

How the local test was run: `backup.sh`, then delete the collection
(`DELETE /collections/<collection>`) to simulate losing it, check `/ready` says `not ready`, run `restore.sh`, check
`/ready` and send a recommendation.
