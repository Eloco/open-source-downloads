# Snapshot Worker C

Read-only Worker: fetches a published snapshot (`data/index.html`,
`data/events.json`) from an upstream data branch through the GitHub
Contents API, edge-caches it for 60 seconds and adds CORS.

No cron trigger and no KV binding: a scheduled job fetches the data, this
Worker only reads it.

Routes: `/`, `/data/events.json`, `/health`.

Source repository, token, script name and site address are injected from
secrets at deploy time and are not published in this repository.
