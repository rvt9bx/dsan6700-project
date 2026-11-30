"""Small Qdrant API client for the backup scripts, run inside the app container.

Qdrant has no published port, so backup.sh and restore.sh pipe this file to
`python -` in the app container, which can reach it at QDRANT_URL.

Usage: python - collections | count C | snapshot C | delete-snapshot C NAME | recover C URL
"""

import json
import os
import sys
import urllib.request

BASE = os.environ.get("QDRANT_URL", "http://qdrant:6333")
# Seconds per request. A snapshot or restore of the full collection is the slowest call:
# 2 s for the 105 MB collection on Jetstream2 (docs/BACKUP.md), so 60 s is about 30 times
# that, with room for the collection to grow
TIMEOUT = 60


def call(method: str, path: str, body: dict | None = None):
    """Send one request to Qdrant and return the `result` field of its reply."""
    data = None if body is None else json.dumps(body).encode()
    request = urllib.request.Request(
        BASE + path,
        data=data,
        method=method,
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(request, timeout=TIMEOUT) as response:
        return json.load(response)["result"]


def out(value: object) -> None:
    """Write one value per line to stdout, for the calling script to read."""
    sys.stdout.write(f"{value}\n")


def main(command: str, *args: str) -> None:
    """Run one command and write its result to stdout, one value per line."""
    if command == "collections":
        for c in call("GET", "/collections")["collections"]:
            out(c["name"])
    elif command == "count":
        body = {"exact": True}
        out(call("POST", f"/collections/{args[0]}/points/count", body)["count"])
    elif command == "snapshot":
        out(call("POST", f"/collections/{args[0]}/snapshots?wait=true")["name"])
    elif command == "delete-snapshot":
        call("DELETE", f"/collections/{args[0]}/snapshots/{args[1]}")
    elif command == "recover":
        call(
            "PUT",
            f"/collections/{args[0]}/snapshots/recover?wait=true",
            {"location": args[1], "priority": "snapshot"},
        )
    else:
        sys.exit(f"unknown command {command!r}")


if __name__ == "__main__":
    main(*sys.argv[1:])
