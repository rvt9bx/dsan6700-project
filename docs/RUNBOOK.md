# Runbook

How to operate movierec on the Jetstream2 instance (`team01-app.cis240466.projects.jetstream-cloud.org`), with the
exact commands and what they should print. Run everything on the instance, from `~/dsan6700-project`, unless a
step says "from your laptop".

| Section | Status |
|---|---|
| [Fresh install](#fresh-install) | Commands written (#91); to be run end to end on a new instance |
| [Deploy](#deploy) | Done, tested on Jetstream2 2026-12-03 with v0.2.0 (#126) |
| [Rollback](#rollback) | Done, by hand on Jetstream2 2026-12-03 (#126); automatic rollback tested locally 2026-11-30 (#91) |
| [Backup](#backup) | Done, tested on Jetstream2 2026-11-29 (#107) |
| [Restore](#restore) | Done, tested on Jetstream2 2026-11-29 (#107) |
| [Reboot](#reboot) | Done: unshelve 2026-11-30 (#91) and `sudo reboot` 2026-12-03 (#126), both on Jetstream2 |

## Fresh install

From a new instance to the app running at its hostname.

**1. In Exosphere**, create an `m3.small` Ubuntu instance named `team01-app`, so its hostname is
`team01-app.cis240466.projects.jetstream-cloud.org`. Its firewall must allow **80 and 443** (the users' way in,
through Caddy) and **22** (SSH). Docker comes with Jetstream's Ubuntu images.

**2. From your laptop**, connect (use the hostname, not the IP: the IP changes on every unshelve):

```bash
ssh exouser@team01-app.cis240466.projects.jetstream-cloud.org
```

**3. On the instance**, get the code and the settings:

```bash
git clone https://github.com/rvt9bx/dsan6700-project.git && cd dsan6700-project
cp .env.deploy.example .env
nano .env        # fill in METRICS_TOKEN and GRAFANA_ADMIN_PASSWORD; TMDB_API_KEY only to rebuild the movie data
docker compose version
```

Expected: `docker compose version` prints `Docker Compose version v2...`. Never commit `.env`: it holds the secrets.

**4. Start the app** with a published version (see [Deploy](#deploy) for which versions exist):

```bash
./scripts/deploy.sh v0.2.0
```

On a fresh install the movie collection is still empty, so this first run ends with `FAILED: ready` and "There is no
earlier deployed version in .env to roll back to". That is expected: the containers are up and `.env` now names the
version, and only the movies are missing.

**5. Load the movies**, either way:

- **From a backup (seconds):** follow [Restore](#restore).
- **From the Parquet (15 minutes or more):** from your laptop, `scp tmdb_movies.parquet
  exouser@team01-app.cis240466.projects.jetstream-cloud.org:~/dsan6700-project/data/clean/`, then on the instance
  `docker compose run --rm ingest`. It is done when the log says `Finished ingestion`.

**6. Deploy again**, so every check runs, including the known good answers:

```bash
./scripts/deploy.sh v0.2.0
```

Expected: it ends with `known-good answers: 5/5 passed` and `Deployed v0.2.0 (...)`, as in [Deploy](#deploy).

**7. From your laptop**, check what users get:

```bash
curl -I http://team01-app.cis240466.projects.jetstream-cloud.org          # 308, Location: https://...
curl https://team01-app.cis240466.projects.jetstream-cloud.org/ready      # {"status":"ready"}
curl -m 5 http://team01-app.cis240466.projects.jetstream-cloud.org:8080   # Failed to connect: only 80 and 443 answer
```

## Deploy

Ships one published version. Every merge to `main` publishes `ghcr.io/rvt9bx/dsan6700-project:sha-<full commit>`,
and every release tag publishes `:vX.Y.Z`, both from the same tested image. The script never builds on the instance:
it pulls what CI tested.

**On the instance:**

```bash
cd ~/dsan6700-project
git pull                       # the newest scripts and compose.yml
./scripts/deploy.sh v0.2.0     # or sha-<full 40-character commit>
```

It pulls the image and records its digest, saves it in `.env` as `MOVIEREC_IMAGE` (so reboots use it), restarts the
containers, waits for `/health` and `/ready`, checks the app runs the pulled image, asks the
[known good answers](../scripts/known_good.json), writes a line to `deploy.log`, and removes older app images (keeping
this one and the previous one).

Expected output (Jetstream2, 2026-12-03, the first deploy of v0.2.0; Docker's download lines left out):

```
==> Pulling ghcr.io/rvt9bx/dsan6700-project:v0.2.0
    digest sha256:8343b5c0f00cf3be662f4d460120f1d111de831f7521fbb17635f138ffd37aaf
==> Saving MOVIEREC_IMAGE in .env
==> Starting the stack with v0.2.0
==> Waiting for /health (up to 60s)
==> Waiting for /ready (up to 300s)
==> Checking known good answers (scripts/known_good.json)
PASS  1 title search         Knives Out is #1
PASS  2 plot, no title words Toy Story 2 is #1
PASS  3 horror               top pick 'Ghosthouse' ['Horror']
PASS  4 group heist          top pick 'The Maiden Heist' ['Comedy', 'Crime']
PASS  5 romance filter       top pick 'A Story About Love' ['Drama', 'Romance']
known-good answers: 5/5 passed
Deployed v0.2.0 (ghcr.io/rvt9bx/dsan6700-project:v0.2.0@sha256:8343b5c0f00cf3be662f4d460120f1d111de831f7521fbb17635f138ffd37aaf). Logged in deploy.log.
==> Removing older app images (keeping this one and the previous one)
Disk: 1.5G free of 19G
```

Every deploy adds one line to `~/dsan6700-project/deploy.log`:

```bash
tail -3 deploy.log
```

```
<UTC time> user=exouser version=v0.2.0 previous=<image before, with its digest> new=<image now, with its digest> result=ok
```

`result=` is `ok`, `failed(<the check that failed>)`, or `ok(automatic rollback from <version>)`.

If `Disk:` shows under about 2G free, clear what deploys don't remove (on 2026-12-03 this took 1.5G to 2.4G):

```bash
docker rmi movierec:latest           # an old image built on the instance, if it is there
sudo apt-get clean                   # Ubuntu's cache of downloaded packages
sudo journalctl --vacuum-size=100M   # old system logs
df -h /
```

The known good answers can also be asked any time, from anywhere:

```bash
python3 scripts/check_answers.py --url https://team01-app.cis240466.projects.jetstream-cloud.org
```

Don't run `docker compose up --build` on the instance: it deploys an image CI never tested, and every build left
~730 MB behind until the disk filled (#116).

## Rollback

**Automatic.** If the new version fails any check after the restart (`/health`, `/ready`, the running image, or the
known good answers), `deploy.sh` rolls back by itself: it runs itself with the previous version from `.env`, the same
command a person would type, and checks that one too. It tries once. Expected output ends with:

```
known-good answers: 0/3 passed
Deploy of v9.0.1 FAILED: answers
==> Rolling back automatically: ./scripts/deploy.sh v9.0.0
...
known-good answers: 3/3 passed
Rolled back to v9.0.0 (...) after v9.0.1 failed. Logged in deploy.log.
```

and `deploy.log` shows both:

```
... version=v9.0.1 ... result=failed(answers)
... version=v9.0.0 ... result=ok(automatic rollback from v9.0.1)
```

(From the local test on 2026-11-30, with a copy of the image changed to answer every request with the same wrong
movie: every status code was 200, and only the known good answers caught it.)

If the previous version fails too, it stops with "The rollback ... also FAILED, so the new image is probably not the
problem": check Qdrant and the collection with `docker compose ps` and `curl -s localhost:8080/ready`, and
[Restore](#restore) if the movies are gone.

**By hand.** To go back to an earlier version on purpose (a bug the checks don't catch), deploy it like any other:

```bash
tail -5 deploy.log                                   # the "previous=" of the last line is the version before
./scripts/deploy.sh sha-<previous full commit>       # or an older vX.Y.Z
```

Expected output: the same as [Deploy](#deploy), with that version. The previous version is still on the instance, so
this is immediate; older ones are pulled again from the registry first, which takes about a minute.

**Rollback result (Jetstream2, 2026-12-03):** v0.2.0 was deployed, then rolled back by hand to the version before it,
then deployed forward again. Each time: `Image is up to date` (no download), the app healthy in about 8 s,
`known-good answers: 5/5 passed`. `tail -3 deploy.log` (digests shortened here):

```
2026-12-03T04:34:09Z user=exouser version=v0.2.0 previous=...:sha-56b66ccb...@sha256:7600112f... new=...:v0.2.0@sha256:8343b5c0... result=ok
2026-12-03T04:36:51Z user=exouser version=sha-56b66ccb0f708edfc433ad5409dd568e71936e62 previous=...:v0.2.0@sha256:8343b5c0... new=...:sha-56b66ccb...@sha256:7600112f... result=ok
2026-12-03T04:37:59Z user=exouser version=v0.2.0 previous=...:sha-56b66ccb...@sha256:7600112f... new=...:v0.2.0@sha256:8343b5c0... result=ok
```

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

The app has to come back by itself after a reboot or an unshelve: every container has `restart: unless-stopped`, and
`.env` names the version to run.

**On the instance:**

```bash
sudo reboot
```

The SSH session drops. Wait a minute or two, connect again, then:

```bash
cd ~/dsan6700-project
docker compose ps
curl -s localhost:8080/ready
```

Expected: every container `Up`, app and qdrant `(healthy)`, and `{"status":"ready"}`. **From your laptop**,
`curl https://team01-app.cis240466.projects.jetstream-cloud.org/ready` and
`python3 scripts/check_answers.py --url https://team01-app.cis240466.projects.jetstream-cloud.org` should answer the
same as before the reboot.

**After an unshelve (2026-11-30, 19:44 UTC):** nothing was started by hand. The instance came back with a new IP
(149.165.169.84) and the hostname followed it. From a laptop: `/health` 200 `{"status":"ok"}`, `/ready` 200
`{"status":"ready"}`, the home page 200, the HTTPS certificate valid (Caddy keeps it in its volume), and the known
good answers 5/5.

**After `sudo reboot` (2026-12-03, Jetstream2):** nothing was started by hand. Two minutes later `docker compose ps`
showed all five containers `Up`, with app, qdrant, prometheus and grafana `(healthy)`, and the app on the version in
`.env`:

```
NAME                            IMAGE                                                  STATUS                   PORTS
dsan6700-project-app-1          ghcr.io/rvt9bx/dsan6700-project:v0.2.0@sha256:8343...  Up 2 minutes (healthy)   127.0.0.1:8080->8080/tcp
dsan6700-project-caddy-1        caddy:2.11.9-alpine@sha256:003a...                     Up 2 minutes             0.0.0.0:80->80/tcp, 0.0.0.0:443->443/tcp, 0.0.0.0:443->443/udp
dsan6700-project-grafana-1      grafana/grafana:12.1.0                                 Up 2 minutes (healthy)   127.0.0.1:3000->3000/tcp
dsan6700-project-prometheus-1   prom/prometheus:v3.5.0                                 Up 2 minutes (healthy)   127.0.0.1:9090->9090/tcp
dsan6700-project-qdrant-1       qdrant/qdrant:v1.20.0                                  Up 2 minutes (healthy)   6333-6334/tcp
```

Only Caddy listens on the internet (80 and 443); the app, Grafana and Prometheus are on 127.0.0.1 and Qdrant is not
published. `curl -s localhost:8080/ready` gave `{"status":"ready"}`. From a laptop: `/ready` over https 200
`{"status":"ready"}`, http answered `308 Permanent Redirect`, port 8080 did not connect, and the known good answers
5/5.

If you connected with VS Code's Remote-SSH, the window hangs after the reboot: choose **Close Remote Connection**, wait
a minute or two, then **Connect to Host** again.

If the site doesn't load from your laptop right after an unshelve, your computer may still remember the hostname from
while the instance was shelved, when it had no address. Wait a few minutes, or on a Mac clear the cache with
`sudo dscacheutil -flushcache; sudo killall -HUP mDNSResponder`.
