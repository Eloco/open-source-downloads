# Aviation/marine radar worker

Read-only Cloudflare Worker for the aviation/marine warning radar.
GitHub Actions (the catalog executor in this repository) fetches the
sources every 5 minutes and publishes `data/index.html` +
`data/events.json` to the `data` branch of the private source repository.
This Worker fetches those files through the GitHub Contents API
(Worker secret `GH_TOKEN`), edge-caches them for 60 seconds and adds CORS.

It replaces a cron-driven Worker that fetched and wrote KV on every run
and exceeded the free daily KV write quota. There is deliberately no
cron trigger and no KV binding here.

The script name and site address are not published in this repository;
they live in repository secrets, like the other Workers here.
