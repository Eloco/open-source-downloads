#!/usr/bin/env python3
"""Build a credential-free public digest of the radar snapshots.

Reads source repositories with a token taken from the environment and writes a
slim, sanitized snapshot to docs/radar/digest.json so that any machine can read
the daily state without holding a token.
"""
import datetime
import json
import os
import pathlib
import urllib.request

API = "https://api.github.com/repos/{repo}/contents/{path}?ref={ref}"
OUT = pathlib.Path("docs/radar/digest.json")

ARXIV_FIELDS = ("id", "url", "title", "published", "summary", "authors")
ITEM_FIELDS = (
    "id", "title", "url", "slug", "status", "published", "first_seen",
    "size_bytes", "embargo_until", "download_url", "tags", "description",
)


def fetch(repo, ref, path, token):
    req = urllib.request.Request(
        API.format(repo=repo, ref=ref, path=path),
        headers={
            "Authorization": "Bearer " + token,
            "Accept": "application/vnd.github.raw",
            "User-Agent": "radar-digest",
        },
    )
    with urllib.request.urlopen(req, timeout=90) as resp:
        return json.loads(resp.read().decode("utf-8"))


def slim_quantum(q):
    if not isinstance(q, dict) or not q:
        return {"error": "quantum source unavailable"}
    arxiv = q.get("arxiv") or {}
    return {
        "checked_at": q.get("checked_at"),
        "baseline_date": q.get("baseline_date"),
        "version": q.get("version"),
        "verdict": q.get("verdict"),
        "tracks": q.get("tracks"),
        "axes": q.get("axes"),
        "signals": q.get("signals"),
        "arxiv": {
            "query": arxiv.get("query"),
            "last_run": arxiv.get("last_run"),
            "last_run_ok": arxiv.get("last_run_ok"),
            "total_seen": arxiv.get("total_seen"),
            "new_since_last": arxiv.get("new_since_last"),
            "error": arxiv.get("error"),
            "items": [
                {k: it.get(k) for k in ARXIV_FIELDS}
                for it in (arxiv.get("items") or [])
            ],
        },
    }


def slim_wiki(status, items):
    out = {"status": status if isinstance(status, dict) else None, "items": []}
    if isinstance(items, list):
        out["items"] = [
            {k: it.get(k) for k in ITEM_FIELDS}
            for it in items
            if isinstance(it, dict)
        ]
    return out


def main():
    token = os.environ["TOKEN"]
    raw = os.environ["SOURCES"]
    got = {}
    for chunk in raw.split(";"):
        chunk = chunk.strip()
        if not chunk:
            continue
        name, repo, ref, path = chunk.split("|")
        got[name] = fetch(repo, ref, path, token)

    digest = {
        "generated_at": datetime.datetime.now(datetime.timezone.utc)
        .replace(microsecond=0)
        .isoformat()
        .replace("+00:00", "Z"),
        "note": "Public read-only mirror of two private radar snapshots. "
                "No credentials required to read this file.",
        "quantum": slim_quantum(got.get("quantum")),
        "wiki": slim_wiki(got.get("wiki_status"), got.get("wiki_items")),
    }

    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(
        json.dumps(digest, ensure_ascii=False, indent=1) + "\n", encoding="utf-8"
    )
    print(
        "wrote",
        OUT,
        "quantum_checked_at=",
        digest["quantum"].get("checked_at"),
        "wiki_items=",
        len(digest["wiki"]["items"]),
    )


if __name__ == "__main__":
    main()
