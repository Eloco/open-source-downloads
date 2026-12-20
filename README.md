# Open Source Downloads — download branch

Shared catalog download executor. Each task has a small wrapper workflow
(`collect-<task>.yml`) that calls `catalog-download.yml` with a task marker;
the executor resolves the task from a registry checked out at runtime,
runs the collector, and forwards the processed snapshot to the target
repository's data branch. This branch keeps no registry, no snapshots and
no workflow artifacts.

Runs and logs are visible to readers of this public repository. The
workflow prints only a short summary; detailed collector diagnostics stay
in the runner workspace and are not uploaded.
