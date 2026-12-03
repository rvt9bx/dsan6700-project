# Changelog

<!--next-version-placeholder-->

## v0.2.0 (12/02/2026)

### Added

- Group recommendations: each person describes what they want, and the app picks one movie for the group, with alternates
- Choose how the group's picks are combined: Nash (default, favors movies everyone likes), average, geometric mean, or least misery
- Filter recommendations by genre and release year
- A "How it works" page with an FAQ, opened from the "How it works" button
- Real movie data: about 30,000 movies from IMDb and TMDB, searched by meaning in a vector database
- Posters, release years, and genres on every recommendation
- Share or copy tonight's pick, reuse your last group, and change your pick before the search
- A busy message with a countdown that retries when the service is overloaded or starting up
- Click logging for the "We're watching…" button, plus /metrics with Prometheus and Grafana dashboards for operators
- Every merge to main publishes a tested Docker image to the GitHub Container Registry
- One-command deploys and rollbacks for operators (`scripts/deploy.sh`): each deploy checks a few questions with known good answers and rolls back by itself if any check fails
- Backups of the movie collection that can be restored in seconds (`scripts/backup.sh`, `scripts/restore.sh`)

### Changed

- New home page and UI fixes from user testing, including a "No preference" option
- Served over HTTPS through Caddy
- The match % now runs from 0% (no better than a random movie) to 100% (a great match), instead of showing the raw similarity score
- Results show each movie's rank (#1 Top pick, #2, ...); tap a card or poster to see another pick

### Security

- Only ports 80 and 443 are reachable; the database and dashboards are private
- Rate limits on recommendations (429 with Retry-After) and limits on request size
- Secrets are scanned in CI, and every GitHub Action is pinned to a commit
- The Python base image is pinned by digest, and no environment file is copied into the image

## v0.1.0 (10/15/2026)

- First release of `movierec`!
