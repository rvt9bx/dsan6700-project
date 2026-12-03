# movierec: Eenie Meenie Movies

**Authors:** Ellie Byrd, Erin Brzusek, Nkemdibe Okweye, and Noelle Martell

![overview](docs/images/ui_homepage.png)

**Pick a movie everyone's into.** Each person in a group writes what they're in the mood for, in their own words and
in secret ("a cozy mystery with a twist", "something funny, nothing too long"), and the app finds the one movie that
fits everyone best, with a few runners-up. It works for one person too.

Try it at <https://team01-app.cis240466.projects.jetstream-cloud.org>.

## Using it

1. Choose **Start a group night** (2 to 6 people) or **Just me**, and enter the names.
2. Each person writes their mood on the same device, then passes it on. Picks stay hidden until everyone is done.
   Anyone can add genre and year filters, or choose "No preference".
3. **Reveal**: the top pick, with its poster, year, genres and overview, and how well it matches each person. Tap a
   runner-up card or poster to see it instead.
4. Tap **We're watching ...** to see where to stream it, or **Copy to share** to send the pick to the group.

The same recommendations are available through the [API](#api), with a copy-pasteable `curl` command for every
endpoint.

## How it works

- **The movies.** About 30,000 movies from IMDb's public lists, with each one's overview, genres, year and poster from
  the TMDB API, saved as one Parquet file (see [Data and rebuild times](#data-and-rebuild-times)).
- **Search by meaning.** Each movie's title, genres and overview are turned into a vector (384 numbers that represent
  its meaning) by an embedding model, `BAAI/bge-small-en-v1.5`, and stored in the Qdrant vector database. A person's
  description goes through the same model, and Qdrant finds the movies whose vectors are closest to it (cosine
  similarity). So "a cozy mystery with a twist" can find *Knives Out* without sharing any words with its overview.
- **Groups.** Each person's description finds its own candidates. Every candidate is then scored against every
  person, and the scores are combined with the **Nash** rule (the geometric mean), which favors a movie everyone likes
  over one that only some love. Genre and year filters narrow each person's search.
- **The service.** A FastAPI app serves the web page and the API. A recommendation runs as a background job that the
  page polls, so a slow search never blocks other requests. It runs in Docker on our Jetstream2 instance, behind Caddy
  for HTTPS.
- **Measured.** Retrieval quality is compared against a BM25 keyword baseline on MovieLens tag queries
  ([docs/evaluation.md](docs/evaluation.md)); live health is on Prometheus and Grafana ([Monitoring](#monitoring)); load
  with Locust ([Load testing](#load-testing)).

## Repository layout

| Path | What's there |
|---|---|
| `src/movierec/api/` | The FastAPI app: endpoints, request and response models, rate and size limits, logging middleware, `/metrics` |
| `src/movierec/retrieval/` | Embedding, the Qdrant client, ingest, and the group recommendation logic (`search.py`) |
| `src/movierec/datacollection/` | `movierec-collect`: downloads IMDb's lists and adds TMDB's details, producing the Parquet |
| `src/movierec/evaluation/` | Builds the MovieLens evaluation set and compares vector search with the BM25 baseline |
| `src/movierec/ui/` | The web page (HTML, CSS, JavaScript), served by the app |
| `src/movierec/config.py` | Every setting, read from the environment and checked at startup |
| `tests/` | pytest suite; runs without Qdrant or the real model |
| `scripts/` | `deploy.sh` (deploy and roll back), `backup.sh`, `restore.sh`, and the known good answers check |
| `monitoring/`, `loadtest/` | Prometheus and Grafana configuration; the Locust load test |
| `docs/` | Architecture, runbook, postmortem, and the rest (see [Documentation](#documentation)) |
| `Dockerfile`, `compose.yml`, `Caddyfile` | The image, the six containers, and the HTTPS proxy |
| `.github/workflows/ci.yml` | CI: lint, type check, tests, secret scan, then build, smoke-test and publish the image |

## Documentation

- Architecture: [solution](docs/solution_architecture_final.png) and
  [technical](docs/technical_architecture_final.png) diagrams, explained in
  [docs/ARCHITECTURE_FINAL.md](docs/ARCHITECTURE_FINAL.md)
- [docs/RUNBOOK.md](docs/RUNBOOK.md): fresh install, deploy, rollback, backup, restore and reboot, with the exact
  commands and what they print
- [docs/BACKUP.md](docs/BACKUP.md): backups of the movie collection, and every restore test
- [docs/postmortem.pdf](docs/postmortem.pdf): a postmortem of something that broke
- [docs/discussion.pdf](docs/discussion.pdf): our discussion of the design, its limits, and our service level objective
- [docs/presentation_slides.pdf](docs/presentation_slides.pdf): the final presentation
- [docs/generative_ai_usage.pdf](docs/generative_ai_usage.pdf): how we used generative AI
- [docs/evaluation.md](docs/evaluation.md) and [docs/datacollection.md](docs/datacollection.md): how the search was
  measured and how the data was built
- [CHANGELOG.md](CHANGELOG.md): what changed for users in each release

## Running with Docker

The app runs as six containers, defined in `compose.yml`:

- **app**: FastAPI and the UI on port 8080
- **qdrant**: the vector database, reachable only by the other containers
- **ingest**: a one-off job that loads the movies into Qdrant
- **prometheus**: collects the app's `/metrics` (see [Monitoring](#monitoring)); port 9090 on this machine only
- **grafana**: the dashboard; port 3000 on this machine only
- **caddy**: on the instance only, serves the app over HTTPS on ports 80 and 443 (see
  [Deploying on Jetstream2](#deploying-on-jetstream2))

Start everything except ingest with

```bash
docker compose up -d --build
```

Qdrant starts empty. To load the movies (once per machine), put the movie Parquet at `data/clean/tmdb_movies.parquet`
and run

```bash
docker compose run --rm ingest
```

The vectors are kept in the `qdrant-storage` volume, so this does not need rerunning after restarts or rebuilds.

Configuration is read from the environment. Copy `.env.example` to `.env` to override defaults; `compose.yml` sets
`QDRANT_URL`, `EMBED_CACHE_DIR` and `MOVIES_PATH` for the containers. `.env.example` is the development profile and
`.env.deploy.example` the deployment profile; both list every setting, with no real secrets.

### Data and rebuild times

The movie data is not in git. It is rebuilt from its public sources, or restored from a backup:

| Step | Command | Needs | Time |
|---|---|---|---|
| Download and clean IMDb's lists | `uv run movierec-collect` (first part) | internet | 30 sec |
| Add each movie's details from TMDB | `uv run movierec-collect` (second part) | `TMDB_API_KEY` | 2-4 hours (TMDB's rate limit) |
| Embed the movies into Qdrant | `docker compose run --rm ingest` | the Parquet | 15-20 minutes w/ bge-small |
| **Or** restore the vectors from a backup | `scripts/restore.sh <snapshot>` | a snapshot | seconds |

`movierec-collect` writes `data/clean/tmdb_movies.parquet`; [docs/datacollection.md](docs/datacollection.md) explains
each step, and `--limit 100` builds a small sample to try it. Because a rebuild takes hours, the vectors are kept in a
volume on the instance and backed up off it ([docs/BACKUP.md](docs/BACKUP.md)).

### Changing the model

The embedding model is one setting, `EMBED_MODEL` in `.env` (any model fastembed supports). Each model gets its own
Qdrant collection, so after changing it, run ingest once to fill that collection, then restart the app:

```bash
docker compose run --rm ingest
docker compose up -d
```

No code changes: the app and ingest both read the model from the setting.

## API

Interactive docs, with every endpoint's request and response schemas, are at `http://localhost:8080/docs` while the
app is running. On Jetstream2, replace `http://localhost:8080` with `https://team01-app.cis240466.projects.jetstream-cloud.org`
in the commands below.

Recommendations run as background jobs: start one, poll its status until it is `completed`, then get the results.
These three commands run in order; the first saves the job id in `JOB_ID` for the next two (it needs `python3`):

```bash
JOB_ID=$(curl -s -X POST http://localhost:8080/recommend -H 'Content-Type: application/json' -d '{"query_texts": ["a cozy mystery with a twist", "something funny, nothing too long"], "top_k": 5}' | python3 -c 'import json, sys; print(json.load(sys.stdin)["job_id"])') && echo $JOB_ID
curl -s http://localhost:8080/recommend/$JOB_ID/status
curl -s http://localhost:8080/recommend/$JOB_ID/results
```

The other endpoints:

```bash
curl -s http://localhost:8080/health
curl -s http://localhost:8080/ready
curl -s -X POST http://localhost:8080/events/watch -H 'Content-Type: application/json' -d '{"job_id": "test", "movie_id": "546554"}' -w '%{http_code}\n'
curl -s http://localhost:8080/ -o /dev/null -w '%{http_code}\n'
```

`/metrics` is for operators only. Set `METRICS_TOKEN` on the server (16+ characters), then send it as a bearer token:

```bash
curl -s -H "Authorization: Bearer $METRICS_TOKEN" http://localhost:8080/metrics
```

Add `-i` to any command to see the status code and headers. What each status code means:

| Code | Meaning                                                         | Returned by                                    |
|------|-----------------------------------------------------------------|------------------------------------------------|
| 200  | OK                                                              | all `GET` endpoints                            |
| 202  | Job accepted; poll its status                                   | `POST /recommend`                              |
| 204  | Click recorded; no body                                         | `POST /events/watch`                           |
| 400  | The `Content-Length` header is not a whole number               | every `POST`                                   |
| 401  | Missing or wrong bearer token                                   | `/metrics`                                     |
| 403  | `METRICS_TOKEN` is not set on the server, so nobody may call it | `/metrics`                                     |
| 404  | No job with that id: finished jobs are kept for an hour, and all jobs are lost when the server restarts | `/recommend/{job_id}/status`, `/results` |
| 409  | The job has not finished; poll `/status` and ask again          | `/recommend/{job_id}/results`                  |
| 411  | A body was sent without a `Content-Length`                      | every `POST`                                   |
| 413  | The body is over `MAX_BODY_BYTES` (32 KB)                       | every `POST`                                   |
| 415  | The body is not `Content-Type: application/json`                | every `POST`                                   |
| 422  | The request was invalid; `detail` names the field and the rule  | `POST /recommend`, `/events/watch`             |
| 429  | Too many recommendations from you; wait `Retry-After` seconds   | `POST /recommend`                              |
| 500  | The job failed on the server; the details are in the app's log  | `/recommend/{job_id}/results`, any unexpected error |
| 503  | `/ready`: Qdrant is unreachable or the movies are not loaded. `POST /recommend`: too many jobs running; wait `Retry-After` seconds | `/ready`, `POST /recommend` |

`POST /recommend` takes 1 to 6 descriptions, each 1 to 1000 characters and not blank, and a `top_k` from 1 to 20.
Each client may start 5 recommendations at once (`RECOMMEND_BURST`), then 10 a minute (`RECOMMEND_RATE_PER_MINUTE`);
past that it gets a 429 with a `Retry-After` header saying how many seconds to wait. At most 8 jobs run at once
(`MAX_JOBS_IN_FLIGHT`). Every error has a JSON body, `{"detail": "..."}`, that says what went wrong.

Caching: API answers are sent with `Cache-Control: no-store`, since they can belong to one group. The page links its
files as `/static/app.js?v=<content hash>`, and those are cached for a year (`immutable`); a deploy that changes a file
changes its hash, so browsers fetch the new one.

## Logs

The app logs with [loguru](https://github.com/Delgan/loguru), one JSON object per line, to two places:

- **stdout**, which Docker keeps until the container is recreated: `docker compose logs app`
- **`app.jsonl`** in `LOG_DIR` (`logs/` when run locally, the `logs` volume in Docker), which survives redeploys. It
  rotates at 50 MB and keeps the last 5 files.

Every response has an `X-Request-ID` header, and every line written while handling that request carries the same
`request_id`, including the lines from the background job it starts. If someone reports a problem, ask for that id.
A caller can also send its own `X-Request-ID` (up to 64 letters, digits, `.`, `_` or `-`), and the app uses that one
instead.

Each request ends with one summary line:

```json
{"ts": "2026-11-13T17:35:11.052530-05:00", "level": "WARNING", "message": "Request finished", "logger": "movierec.api.middleware", "function": "log_requests", "line": 88, "request_id": "5f6ce2a5878f4ff299b50eacb2ad3f09", "method": "POST", "endpoint": "/recommend", "status": 422, "duration_ms": 1.0, "model": "BAAI/bge-small-en-v1.5"}
```

| Field                                  | On                       | Meaning                                                      |
|----------------------------------------|--------------------------|--------------------------------------------------------------|
| `request_id`                           | every line in a request  | Matches the `X-Request-ID` response header                   |
| `endpoint`, `method`, `status`         | `Request finished`       | The route template, e.g. `/recommend/{job_id}/status`        |
| `duration_ms`                          | `Request finished`, jobs | How long the request or job took                             |
| `job_id`                               | job lines, job requests  | Ties together a job's submit, status polls and results       |
| `model`                                | `/recommend*`, job lines | The embedding model (`EMBED_MODEL`)                          |
| `num_queries`, `num_results`, `top_score`, `empty_retrieval` | `Recommendation job completed` | Counts and scores for the job |
| `event: "watch_click"`, `movie_id`     | `Watch click`            | Someone tapped "We're watching ..."                          |
| `invalid_fields`                       | `Invalid request`        | Which fields a 422 was about (never their values)            |

`level` is `ERROR` when the service failed (5xx), `WARNING` when the caller sent something wrong (4xx), and `INFO`
otherwise. The app never logs what people typed, a recommendation's contents, or a secret; the tests check this.
uvicorn's own access log is turned off, because it would print query strings.

Searching the logs (needs [`jq`](https://jqlang.org/) on the host):

```bash
# everything from one request
docker compose exec app cat /logs/app.jsonl | jq 'select(.request_id == "5f6ce2a5878f4ff299b50eacb2ad3f09")'
# a whole job: its submit, its status polls and the job itself
docker compose exec app cat /logs/app.jsonl | jq 'select(.job_id == "<job id>")'
# errors only
docker compose logs app --no-log-prefix | jq -c 'select(.level == "ERROR")'
# how many times people tapped "We're watching ..."
docker compose exec app cat /logs/app.jsonl | jq -c 'select(.event == "watch_click")' | wc -l
```

`LOG_LEVEL` (default `INFO`) sets the lowest level logged. `LOG_JSON=false` prints readable text to stdout instead,
which is easier to read during development; `app.jsonl` is JSON either way.

## Monitoring

Prometheus collects the app's `/metrics` every 15 seconds and keeps 30 days of history. Grafana shows it on the
**Eenie Meenie Movies** dashboard: the SLO and its error budget, requests and errors per route,
response times, job duration and outcomes, requests turned away by the limits, and recommendation quality (the top
pick's score and how often a search finds nothing).

Both need two settings in `.env`, next to `compose.yml`:

```bash
METRICS_TOKEN=<at least 16 characters>     # the app requires it on /metrics, and Prometheus sends it
GRAFANA_ADMIN_PASSWORD=<a password>        # without it, Grafana's admin password is "admin"
```

Generate a token with `python3 -c "import secrets; print(secrets.token_urlsafe(32))"`. After changing either, run
`docker compose up -d` so the containers pick it up.

Neither port is open to the internet. From your laptop, open an SSH tunnel to the instance and leave it running:

```bash
ssh -N -L 3000:localhost:3000 -L 9090:localhost:9090 exouser@<instance-hostname>
```

Then open <http://localhost:3000> and log in as `admin` with `GRAFANA_ADMIN_PASSWORD`; the dashboard is the home
page. <http://localhost:9090/targets> shows whether Prometheus can reach the app: `movierec` should be `UP`. If it
is `DOWN` with a 401 or 403, `METRICS_TOKEN` is missing from `.env` or the containers were not restarted after
adding it.

The data source and dashboard are files in `monitoring/grafana/`, loaded when Grafana starts. Edit the JSON there
rather than in the Grafana UI, which does not save changes back to git.

## Load testing

`loadtest/locustfile.py` simulates groups using the web page with [Locust](https://locust.io/): each simulated user
opens the page, submits 1 to 6 descriptions, waits out `Retry-After` when the server is busy, polls the job every
second (giving up after a minute, like the page), and reads the results, then waits 10 to 30 seconds and goes again.
Locust lists each request, plus one **FLOW "movie night (submit to results)"** line: the whole wait a person sees.

Run it from your laptop, not the instance, so Locust doesn't compete with the app for the instance's CPU:

```bash
uv sync --group loadtest
uv run locust -f loadtest/locustfile.py --host https://<instance-hostname>
```

Open <http://localhost:8089>, enter the number of users (5 to 10 is a handful of groups) and how many to add per
second (1), and start. Watch the Grafana dashboard (see [Monitoring](#monitoring)) at the same time, set to the last
15 minutes: Locust shows what the users saw, and Grafana shows what the server did.

All Locust users come from your laptop's address, so they share one rate limit and most submissions get a 429 after
the first five. That is a fair test of the limits. To measure how much load the app itself can take, raise the
limits for the test in the instance's `.env`, then remove the lines afterwards (`docker compose up -d` after each
change):

```bash
RECOMMEND_BURST=1000
RECOMMEND_RATE_PER_MINUTE=1000
```

Every request id starts with `locust-`, so load-test lines can be found, or left out, in the logs:

```bash
docker compose exec app cat /logs/app.jsonl | jq -c 'select(.request_id | startswith("locust-")) | select(.level == "ERROR")'
```

The simulated users never tap "We're watching ...", so the click counts stay real.

## Deploying on Jetstream2

From your laptop's terminal, SSH-in using:

```
ssh exouser@<PUBLIC_IP_ADDRESS>
```

On the instance (an `m3.small` is enough):

```bash
git clone https://github.com/rvt9bx/dsan6700-project.git && cd dsan6700-project
cp .env.deploy.example .env          # then fill in METRICS_TOKEN and GRAFANA_ADMIN_PASSWORD (TMDB_API_KEY only to rebuild the data)
./scripts/deploy.sh v0.2.0           # a published version; see docs/RUNBOOK.md
```

`.env.deploy.example` sets `COMPOSE_PROFILES=proxy`, so Caddy starts too and serves the app over HTTPS at
`MOVIEREC_DOMAIN`, with a Let's Encrypt certificate it gets and renews on its own. In Exosphere, the instance's
firewall must allow ports 80 and 443.

From your laptop, copy the Parquet to the instance, then run ingest there:

```bash
scp tmdb_movies.parquet exouser@<instance>:~/dsan6700-project/data/clean/
```

```bash
docker compose run -d --name ingest-run ingest
docker logs -f ingest-run
```

Ingest takes 15 minutes or more; it is done when the log says `Finished ingestion`. To update after changes are merged
to `main`, deploy the new version with the script, never `--build` on the instance:

```bash
git pull && ./scripts/deploy.sh sha-<full commit>    # or a release, e.g. v0.2.0
```

[docs/RUNBOOK.md](docs/RUNBOOK.md) has every routine task (fresh install, deploy, rollback, backup, restore, reboot)
with the exact commands and what they print.

From outside, only ports 80 and 443 answer: the app's 8080 listens on the instance itself only (`APP_BIND=127.0.0.1`),
as do Prometheus's 9090 and Grafana's 3000, and Qdrant is not published at all. To check, on the instance:

```bash
docker ps --format 'table {{.Names}}\t{{.Ports}}'
```

You should see `0.0.0.0:80` and `0.0.0.0:443` for caddy, `127.0.0.1` for app (8080), prometheus (9090) and grafana
(3000), and nothing for qdrant. From your laptop:

```bash
curl -I http://team01-app.cis240466.projects.jetstream-cloud.org            # 308, Location: https://...
curl https://team01-app.cis240466.projects.jetstream-cloud.org/ready        # {"status":"ready"}
curl -m 5 http://team01-app.cis240466.projects.jetstream-cloud.org:8080     # Failed to connect
```

The containers restart on their own after a reboot or unshelve, but shelving releases the public IP, so use the
instance's hostname rather than its IP.

## Contributing

Clone and set up the repository with

```bash
git clone https://github.com/rvt9bx/dsan6700-project.git && cd dsan6700-project
uv sync
```

Install pre-commit hooks with

```bash
uv run pre-commit install
```

Run tests using

```
uv run pytest -v tests
```
