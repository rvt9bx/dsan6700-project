"""Measure the floor and ceiling the UI uses to turn cosine similarity into a match %.

A raw cosine score is not a percentage: with our model even unrelated movies score around 0.4 to 0.5, and a
perfect match rarely passes 0.85 (issue #52). The UI therefore shows

    match % = (score - FLOOR) / (CEILING - FLOOR), kept between 0% and 100%

where, measured over the eval queries (data/eval/eval_queries.jsonl) against every movie in the collection,
    FLOOR   = the typical score of a movie picked at random: the mean, over queries, of each query's median score
    CEILING = what strong matches reach: the 90th percentile of each query's best score
so 0% means "no closer than a random movie" and 100% means "as close as our best matches get".

It only reads. Run it on the instance, where the full collection is, from the repo folder:
    docker compose cp data/eval/eval_queries.jsonl app:/tmp/eval_queries.jsonl
    docker compose exec -T app python - < scripts/measure_score_range.py
Put the two numbers it prints into FLOOR and CEILING in src/movierec/ui/app.js. Rerun it after changing
EMBED_MODEL: another model has its own range of scores.
"""

import json
import sys

import numpy as np

from movierec.config import settings
from movierec.retrieval import Retriever

QUERIES_PATH = "/tmp/eval_queries.jsonl"
CEILING_PERCENTILE = 90


def out(line: str = "") -> None:
    """Write one line of the report to stdout."""
    sys.stdout.write(line + "\n")


def unit_rows(matrix: np.ndarray) -> np.ndarray:
    """Scale each row to length 1, so a dot product is the cosine similarity."""
    return matrix / np.linalg.norm(matrix, axis=1, keepdims=True)


def movie_vectors(retriever: Retriever) -> np.ndarray:
    """Every movie vector in the collection, one row per movie."""
    store = retriever.store
    rows: list[list[float]] = []
    offset = None
    while True:
        points, offset = store.client.scroll(
            store.collection,
            limit=1000,
            offset=offset,
            with_vectors=True,
            with_payload=False,
        )
        rows.extend(list(p.vector) for p in points)  # type: ignore[arg-type]
        if offset is None:
            return np.asarray(rows, dtype=np.float32)


def main() -> None:
    """Score every eval query against every movie and report the floor, the ceiling and checks on them."""
    with open(QUERIES_PATH) as f:
        queries = [json.loads(line)["query"] for line in f if line.strip()]
    retriever = Retriever.from_settings(settings)
    # The embedder directly, as searches do: it is the same in every released version of the app
    q = unit_rows(
        np.asarray(retriever.embedder.embed_queries(queries), dtype=np.float32)
    )
    m = unit_rows(movie_vectors(retriever))
    scores = q @ m.T  # one row per query, one column per movie

    medians = np.median(scores, axis=1)
    best = scores.max(axis=1)
    top5 = -np.sort(-scores, axis=1)[:, :5]
    floor = float(medians.mean())
    ceiling = float(np.percentile(best, CEILING_PERCENTILE))

    def pct(s: np.ndarray) -> np.ndarray:
        """The match % the UI would show for these scores."""
        return np.clip((s - floor) / (ceiling - floor), 0, 1) * 100

    out(
        f"{len(queries)} eval queries x {m.shape[0]} movies, model {settings.embed_model}"
    )
    out()
    out(f"FLOOR   = {floor:.3f}   (mean of each query's median score)")
    out(
        f"CEILING = {ceiling:.3f}   ({CEILING_PERCENTILE}th percentile of each query's best score)"
    )
    out()
    out("Is one floor fair to every query? Each query's median score:")
    out(
        f"  min {medians.min():.3f}   median {np.median(medians):.3f}   max {medians.max():.3f}   "
        f"std {medians.std():.3f}"
    )
    out("Each query's best score:")
    out(f"  min {best.min():.3f}   median {np.median(best):.3f}   max {best.max():.3f}")
    out()
    out(
        "What the bars would show, across queries (median, with the 10th to 90th percentile):"
    )
    for rank in range(5):
        col = pct(top5[:, rank])
        out(
            f"  result #{rank + 1}: {np.median(col):5.1f}%   ({np.percentile(col, 10):.0f}% to "
            f"{np.percentile(col, 90):.0f}%)"
        )
    out(f"  a random movie: {np.median(pct(medians)):5.1f}%")


if __name__ == "__main__":
    main()
