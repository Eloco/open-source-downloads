#!/usr/bin/env python3
"""Resolve one stable repository ID and task into GitHub Actions outputs."""
from __future__ import annotations

import json
import os
import sys
import urllib.error
import urllib.request
from pathlib import Path


def write_output(name: str, value: str) -> None:
    output_path = os.environ.get("GITHUB_OUTPUT")
    if not output_path:
        raise RuntimeError("GITHUB_OUTPUT is not set")
    with open(output_path, "a", encoding="utf-8") as output:
        output.write(f"{name}={value}\n")


def main() -> int:
    if len(sys.argv) != 4:
        raise SystemExit("usage: resolve_catalog.py REGISTRY REPOSITORY_ID TASK_ID")
    registry_path = Path(sys.argv[1])
    repository_id, task_id = sys.argv[2], sys.argv[3]
    registry = json.loads(registry_path.read_text(encoding="utf-8"))
    entry = registry["catalogs"][repository_id]
    task = entry["tasks"][task_id]
    # 解析目标仓需要读私有仓的权限：调度仓自带的 GITHUB_TOKEN 只覆盖本仓，
    # 对私有目标仓会 404/403。优先用 TARGET_WRITE_TOKEN，没有才回退。
    token = os.environ.get("TARGET_WRITE_TOKEN") or os.environ.get("GITHUB_TOKEN", "")

    if not task.get("enabled", True):
        write_output("enabled", "false")
        print(f"[skip] task {repository_id}-{task_id} is disabled")
        return 0
    if not token or not os.environ.get("TARGET_WRITE_TOKEN") or not os.environ.get(
            "OPEN_SOURCE_COLLECTOR_READ_KEY"):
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
    values = {
        "enabled": "true",
        "repository_id": repository_id,
        "task_id": task_id,
        "target_repository": target["full_name"],
        "collector_repository": registry["collector_repository"],
        **task,
    }
    for key, value in values.items():
        write_output(key, str(value))
    print(f"[registry] resolved target ID {repository_id}, task {task_id}")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (OSError, ValueError, KeyError, json.JSONDecodeError, urllib.error.URLError) as exc:
        print(f"[error] catalog could not be resolved: {type(exc).__name__}",
              file=sys.stderr)
        raise SystemExit(1)
