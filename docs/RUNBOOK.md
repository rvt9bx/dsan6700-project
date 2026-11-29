# Runbook

How to operate movierec on the Jetstream2 instance (`team01-app.cis240466.projects.jetstream-cloud.org`), with the
exact commands and what they should print. Run everything on the instance, from `~/dsan6700-project`, unless a
step says "from your laptop".

| Section | Status |
|---|---|
| [Fresh install](#fresh-install) | To do (#91) |
| [Deploy](#deploy) | To do (#91) |
| [Rollback](#rollback) | To do (#91) |
| [Backup](#backup) | Done, tested on Jetstream2 2026-11-29 (#107) |
| [Restore](#restore) | Done, tested on Jetstream2 2026-11-29 (#107) |
| [Reboot](#reboot) | To do (#91) |

## Fresh install

*To do (Noelle, #91): new instance to a running app: clone, `.env` from `.env.deploy.example`, open ports 80 and 443
in Exosphere, first deploy, load the movies (ingest, or [Restore](#restore) from a backup instead).*

## Deploy

*To do (Noelle, #91): `scripts/deploy.sh <version>`, what it prints, and where `deploy.log` is.*

## Rollback

*To do (Noelle, #91): `scripts/deploy.sh <older version>`, and the automatic rollback when a check fails.*

## Backup

Backs up the Qdrant movie collection, the one piece of data we can't rebuild from git quickly. Full details:
[BACKUP.md](BACKUP.md).

**1. On the instance**, make a snapshot:

```bash
time scripts/backup.sh
```

Expected output (2026-11-29, Docker's copy progress lines left out):

```
Backed up movies__bge-small-en-v1-5: 30854 points, 105M -> /home/exouser/movierec-backups/movies__bge-small-en-v1-5@20261129T222537Z.snapshot

real    0m2.014s
```

The snapshot, its `.sha256` checksum and `backups.log` are in `~/movierec-backups/`, outside the repo. The newest 7
are kept.

**2. From your laptop**, copy it off the instance and check it arrived whole:

```bash
mkdir -p ~/movierec-backups/jetstream
scp 'exouser@team01-app.cis240466.projects.jetstream-cloud.org:~/movierec-backups/*' ~/movierec-backups/jetstream/
cd ~/movierec-backups/jetstream && shasum -a 256 -c *.sha256
```

Expected output:

```
movies__bge-small-en-v1-5@20261129T222537Z.snapshot: OK
```

Run a backup before any deploy that changes `EMBED_MODEL` or re-runs ingest.

## Restore

Replaces the live movie collection with a backup. The app keeps running; `/ready` answers `ready` once the
collection is back.

**1. From your laptop**, if the instance doesn't have the snapshot (a new instance, or a lost disk), send it there:

```bash
ssh exouser@team01-app.cis240466.projects.jetstream-cloud.org 'mkdir -p ~/restore-test'
scp ~/movierec-backups/jetstream/<file>.snapshot ~/movierec-backups/jetstream/<file>.snapshot.sha256 \
  exouser@team01-app.cis240466.projects.jetstream-cloud.org:~/restore-test/
```

**2. On the instance**, restore and check:

```bash
time scripts/restore.sh ~/restore-test/<file>.snapshot     # asks before replacing; add -y to skip the question
curl -s localhost:8080/ready
```

Expected output (2026-11-29):

```
Checksum OK
Restored movies__bge-small-en-v1-5: 30854 points in 1 s

real    0m1.716s
{"status":"ready"}
```

The point count must match the backup's line in `backups.log`. Then send one recommendation (the README's curl
commands, or the web page) to check the movies come back.

**Restore result (2026-11-29, Jetstream2):** restored from the copy that had been on a laptop. 30,854 points
before and after, backup 2.0 s, restore 1.7 s, `/ready` stayed `ready`, and a recommendation over https for "a cozy
mystery with a twist" returned Clue (1985). Every restore test is listed in [BACKUP.md](BACKUP.md#restore-tests).

## Reboot

*To do (Noelle, #91): run `sudo reboot` once, then record what came back on its own: `docker compose ps` (all
containers `Up`, app and qdrant `healthy`), `curl -s localhost:8080/ready`, and the https site.*
