# Snapshot hub Worker

Read-only site that publishes catalog snapshots for browsing and download.
It reads a registry (`catalogs.json`) whose location is injected as a
Worker secret, resolves each entry, and serves the `status.json` /
`items.json` snapshots from the target data branches through the GitHub
Contents API (Worker secret `GH_TOKEN`).

Routes: `/`, `/api/index`, `/api/items?catalog=<id>&q=`,
`/download?catalog=<id>&file=items.json`, `/health`.

Script name, site address and registry location are not published in this
repository; CI injects them from secrets at deploy time.
