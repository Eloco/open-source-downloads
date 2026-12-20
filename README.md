# Open Source Downloads

Public workflow repository: a shared executor that runs collection tasks on
a schedule and forwards their processed snapshots to target repositories,
plus read-only Cloudflare Workers that publish those snapshots.

The `main` branch holds the schedule triggers and the Workers. The
`download` branch holds the shared executor and one small wrapper per task
(`collect-<task>.yml`). Task definitions and collector code are not in this
repository; they are checked out at runtime. This repository keeps no
collected snapshots or workflow artifacts.

Runs and logs are visible to readers of this public repository. The
workflows print only short summaries; detailed diagnostics stay in the
runner workspace and are not uploaded.

## Workers

- `worker/` — snapshot hub: browsable/downloadable catalog snapshots.
- `worker-b/`, `worker-c/` — read-only snapshot sites (fetch, edge-cache,
  CORS; no cron trigger, no KV binding).

Downloading stays in GitHub Actions; Workers only read what the collectors
already wrote. Script names, site addresses and source repositories are
injected from repository/Worker secrets at deploy time and are deliberately
not published here. `.github/workflows/deploy-worker.yml` redeploys on any
push under the worker directories.

## License

MIT — see [LICENSE](LICENSE).
