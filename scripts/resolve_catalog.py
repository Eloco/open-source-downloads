#!/usr/bin/env python3
"""Resolve one task from the registry into GitHub Actions outputs.

The registry itself is not in this public repository; the workflow checks
it out at runtime and passes its path in.
"""
from __future__ import annotations

import json
import os
import sys
import urllib.error
import urllib.request


def write_output(name: str, value: str) -> None:
    output_path = os.environ.get("GITHUB_OUTPUT")
    if not output_path:
        raise RuntimeError("GITHUB_OUTPUT is not set")
    with open(output_path, "a", encoding="utf-8") as output:
        output.write(f"{name}={value}\n")


def main() -> int:
    if len(sys.argv) != 3:
        raise SystemExit("usage: resolve_catalog.py REGISTRY TASK_ID")
    registry_path, task_id = sys.argv[1], sys.argv[2]
    with open(registry_path, encoding="utf-8") as fh:
        registry = json.load(fh)
    repository_id = entry = task = None
    for rid, ent in registry["catalogs"].items():
        if task_id in ent.get("tasks", {}):
            repository_id, entry, task = rid, ent, ent["tasks"][task_id]
            break
    if task is None:
        raise KeyError(f"unknown task {task_id}")

    if not task.get("enabled", True):
        write_output("enabled", "false")
        print(f"[skip] task {task_id} is disabled")
        return 0
    token = os.environ.get("TARGET_WRITE_TOKEN") or os.environ.get("GITHUB_TOKEN")
    if not token or not os.environ.get("TARGET_WRITE_TOKEN") or not os.environ.get(
            "SOURCE_READ_KEY"):
        write_output("enabled", "false")
        print("[skip] required repository credentials are not configured")
        return 0

    request = urllib.request.Request(
        f"https://api.github.com/repositories/{repository_id}",
        headers={
            "Accept": "application/vnd.github+json",
            "Authorization": f"Bearer {token}",
            "X-GitHub-Api-Version": "2022-11-28",
        },
    )
    with urllib.request.urlopen(request, timeout=20) as response:
        target = json.load(response)
    if str(target.get("id")) != repository_id:
        raise ValueError("GitHub returned a different repository ID")
    if target.get("archived") or target.get("disabled"):
        raise ValueError("Target repository is archived or disabled")

    task.setdefault("history", "append")
    values = {"enabled": "true", "task_id": task_id,
              "target_repository": target["full_name"], **task}
    for key, value in values.items():
        write_output(key, str(value))
    print(f"[registry] resolved task {task_id}")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (OSError, ValueError, KeyError, json.JSONDecodeError, urllib.error.URLError) as exc:
        print(f"[error] catalog could not be resolved: {type(exc).__name__}",
              file=sys.stderr)
        raise SystemExit(1)
