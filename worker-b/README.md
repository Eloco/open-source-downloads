# Snapshot Worker B

Read-only Worker: fetches a pre-rendered snapshot (`data/index.html`,
`data/data.json`) from an upstream data branch through the GitHub Contents
API, edge-caches it for 600s and adds CORS. It does not render anything
itself.

Routes: `/`, `/api/data`, `/health`.

Source repository, token, script name and site address are injected from
secrets at deploy time and are not published in this repository.
