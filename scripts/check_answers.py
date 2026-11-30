"""Ask the running app a few questions with known good answers, so a deploy that makes answers worse is caught.

/health, /ready and status codes only show the app is up: a broken filter or the wrong model still answers 200.
Each case in scripts/known_good.json is a real request through the API, the same way the UI makes it, and a
loose expectation a good answer meets:
    title_in_results     a result's title contains this ("Toy Story" accepts Toy Story 2)
    top_pick_genre       the top pick has at least one of these genres
    every_result_genre   every result has at least one of these genres (checks that filters work)

    python3 scripts/check_answers.py                       # the app on this machine, port 8080
    python3 scripts/check_answers.py --url https://<host>  # any running copy

Exits 0 when every case passes and 1 otherwise. scripts/deploy.sh runs it after each deploy and rolls back
when it fails. Only the standard library, so it runs on the instance or a laptop with nothing to install.
Its request ids start with known-good-, so its traffic can be told apart in the logs.
"""

import argparse
import json
import sys
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path

CASES_PATH = Path(__file__).with_name("known_good.json")
TIMEOUT_S = 10  # per HTTP call; the app answers these in milliseconds
POLL_EVERY_S = 1
JOB_DEADLINE_S = 60  # the UI gives up after a minute too
BUSY_RETRIES = 3  # times to wait out a 429 or 503 Retry-After


def out(line: str) -> None:
    """Write one line of the report to stdout."""
    sys.stdout.write(line + "\n")


def call(
    base: str, method: str, path: str, request_id: str, body: dict | None = None
) -> dict:
    """Send one request to the app and return its JSON reply, waiting out 429 and 503 Retry-After."""
    data = None if body is None else json.dumps(body).encode()
    for attempt in range(BUSY_RETRIES + 1):
        request = urllib.request.Request(
            base + path,
            data=data,
            method=method,
            headers={"Content-Type": "application/json", "X-Request-ID": request_id},
        )
        try:
            with urllib.request.urlopen(request, timeout=TIMEOUT_S) as response:
                return json.load(response)
        except urllib.error.HTTPError as error:
            if error.code in (429, 503) and attempt < BUSY_RETRIES:
                time.sleep(float(error.headers.get("Retry-After", "1")))
                continue
            raise
    raise RuntimeError("unreachable")


def recommend(base: str, case: dict, request_id: str) -> list[dict]:
    """Run one recommendation like the UI does (submit, poll, read) and return the movies, top pick first."""
    body: dict = {"query_texts": case["query_texts"]}
    if "filters" in case:
        body["filters"] = case["filters"]
    job = call(base, "POST", "/recommend", request_id, body)["job_id"]
    deadline = time.monotonic() + JOB_DEADLINE_S
    while True:
        status = call(base, "GET", f"/recommend/{job}/status", request_id)
        if status["status"] == "completed":
            break
        if status["status"] == "failed":
            raise RuntimeError(f"the job failed: {status.get('error')}")
        if time.monotonic() > deadline:
            raise RuntimeError(f"no result after {JOB_DEADLINE_S} s")
        time.sleep(POLL_EVERY_S)
    results = call(base, "GET", f"/recommend/{job}/results", request_id)
    return [results["top_pick"], *results.get("alternates", [])]


def judge(expect: dict, movies: list[dict]) -> str | None:
    """Return None when the movies meet the expectation, otherwise what is wrong."""
    if not movies or not movies[0].get("id"):
        return "no movies came back"
    titles = [m["title"] for m in movies]
    if "title_in_results" in expect:
        wanted = expect["title_in_results"]
        if not any(wanted in t for t in titles):
            return f"no title with {wanted!r} in the results {titles}"
    if "top_pick_genre" in expect:
        wanted_genres = set(expect["top_pick_genre"])
        if not wanted_genres & set(movies[0].get("genres") or []):
            return f"the top pick {titles[0]!r} has genres {movies[0].get('genres')}, none of {sorted(wanted_genres)}"
    if "every_result_genre" in expect:
        wanted_genres = set(expect["every_result_genre"])
        for m in movies:
            if not wanted_genres & set(m.get("genres") or []):
                return f"{m['title']!r} has genres {m.get('genres')}, none of {sorted(wanted_genres)}"
    return None


def summary(expect: dict, movies: list[dict]) -> str:
    """A short description of a passing answer, for the report."""
    titles = [m["title"] for m in movies]
    if "title_in_results" in expect:
        rank, title = next(
            (i, t) for i, t in enumerate(titles, 1) if expect["title_in_results"] in t
        )
        return f"{title} is #{rank}"
    return f"top pick {titles[0]!r} {movies[0].get('genres', [])}"


def main(argv: list[str] | None = None) -> int:
    """Run every case against the app and report each one; return 0 only when all pass."""
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument(
        "--url", default="http://127.0.0.1:8080", help="the running app"
    )
    parser.add_argument(
        "--cases", type=Path, default=CASES_PATH, help="the known good answers"
    )
    args = parser.parse_args(argv)
    base = args.url.rstrip("/")
    cases = json.loads(args.cases.read_text())

    passed = 0
    for n, case in enumerate(cases, start=1):
        request_id = f"known-good-{n}-{uuid.uuid4().hex[:8]}"
        try:
            movies = recommend(base, case, request_id)
            problem = judge(case["expect"], movies)
        except (OSError, RuntimeError, KeyError, ValueError) as error:
            movies, problem = [], f"{type(error).__name__}: {error}"
        if problem is None:
            passed += 1
            out(f"PASS  {n} {case['name']:<20} {summary(case['expect'], movies)}")
        else:
            out(f"FAIL  {n} {case['name']:<20} {problem}")
    out(f"known-good answers: {passed}/{len(cases)} passed")
    return 0 if passed == len(cases) else 1


if __name__ == "__main__":
    raise SystemExit(main())
