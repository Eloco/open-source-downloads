# Open Source Downloads

Public workflow repository for running private collection adapters and forwarding their output
directly to the corresponding public catalog repositories.

Collector code lives in the private `Eloco/open-source-collector` repository. This repository
does not keep collected snapshots or workflow artifacts. Each task writes its processed result
directly to the `data` branch of its own target repository.

The `main` branch has one small `schedule-downloads.yml` trigger. On the `download` branch,
`catalog-download.yml` contains the shared executor and each task has a small wrapper named
`collect-<repository-id>-<task>.yml`, such as `collect-1502199766-postings.yml`. Entries in
`catalogs.json` are keyed by the target's numeric GitHub repository ID, so renaming the repository
does not change the ID. The task wrapper passes that ID and task marker to the shared executor;
the executor resolves the ID to its current `owner/name` and verifies it. Adding a task requires a
registry entry, a small wrapper, and one caller job in `schedule-downloads.yml`; the download logic
stays shared.

Runs and logs are visible to readers of this public repository. The workflow prints only a short
summary; detailed collector diagnostics stay in the runner workspace and are not uploaded.

## Snapshot site (Cloudflare Worker)

`worker/` holds the read-only site that turns the registry into something browsable and
downloadable: it reads `catalogs.json` from the `download` branch, resolves each numeric ID to its
current `owner/name`, then serves the `status.json` / `items.json` snapshots from that repository's
data branch.

Routes: `/api/index`, `/api/items?catalog=<id>&q=`, `/download?catalog=<id>&file=items.json`.

The site address is deliberately not published in this repository. The Worker subdomain is also the
deploy target name, so printing it here only makes subdomain enumeration cheaper; the URL lives in
repository secrets (`SNAPSHOT_SITE_URL`, `SNAPSHOT_WORKER_NAME`) and the maintainer shares it on
request.

Downloading stays in GitHub Actions; the Worker only reads what the collectors already wrote.
`.github/workflows/deploy-worker.yml` redeploys it on any push under `worker/`, using the
`CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` repository secrets. The GitHub token used to
resolve repository IDs is a Worker secret (`wrangler secret put GH_TOKEN`), not a file in this
repository.

### Quantum threat radar worker

`worker-radar/` is a second, independent Worker that publishes
the site built by `Eloco/quantum-threat-radar`. It does not render anything itself: that
repository's `prepare_data.py` writes a pre-rendered `index.html` plus `data.json` to its `data`
branch, and this Worker only fetches, edge-caches for 10 minutes and adds CORS. Keeping rendering
in one place avoids two divergent HTML generators.

`/api/data` returns the same `data.json` the page renders from. Its address is kept out of this
repository for the same reason (secrets `RADAR_SITE_URL`, `RADAR_WORKER_NAME`).

The same `deploy-worker.yml` deploys it as a separate job, reusing the existing Cloudflare
secrets — that is the reason the Worker source lives here rather than in the radar repository.

### Aviation/marine radar worker

`worker-aviation/` is a read-only Worker for the aviation/marine warning
radar. Actions fetches the sources every 5 minutes (see
`schedule-aviation.yml`) and publishes the snapshot to the source
repository's `data` branch; the Worker only reads it. It replaces a
cron-driven Worker that wrote KV on every run and exceeded the free
daily KV write quota, so it deliberately has no cron trigger and no KV
binding. Deployment is not wired into `deploy-worker.yml` yet.

## Tasks

| Repository ID | Target | Task | What it collects |
|---|---|---|---|
| `1501915239` | `Eloco/vn-gov-radar` | `documents` | Vietnam government document radar |
| `1501937127` | `Eloco/quantum-threat-radar` | `paperwatch` | arXiv preprints on the ECDLP quantum threat |
| `1502199766` | `Eloco/leak-sentinel` | `postings` | Leak-site posting index |
| `1502251680` | `Eloco/wiki-leak-sentinel` | `archives` | Wiki-based leak archive index |
| `1500056286` | `Eloco/aviation-marine-radar-src` | `events` | Aviation/marine warning radar (every 5 minutes, squash history) |

> `Eloco/esp32-playground` is deliberately **not** registered here: that repository already
> collects, ranks, renders and deploys its own index from `.github/workflows/update.yml`, and a
> second writer pushing the same `data` branch would collide with it.

Adding a task still means three edits: a `catalogs.json` entry, a `collect-<id>-<task>.yml`
wrapper on the `download` branch, and one caller job in `schedule-downloads.yml` on `main`.

## License

MIT — see [LICENSE](LICENSE).
