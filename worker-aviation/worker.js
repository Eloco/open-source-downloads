/**
 * aviation-marine-radar — Cloudflare Worker (read-only)
 *
 * Data is fetched by GitHub Actions (open-source-downloads catalog executor)
 * and published to the `data` branch of the private source repository.
 * This Worker only fetches, edge-caches and adds CORS: no cron trigger,
 * no KV writes. The previous version fetched on a 5-minute cron and wrote
 * KV ~4 times per run, which exceeded the free daily KV write quota.
 *
 * The source repository is private, so files are read through the GitHub
 * Contents API with a read token (Worker secret: GH_TOKEN), the same
 * pattern as worker-radar/.
 *
 * Routes:
 *   GET /                 -> data/index.html (edge cache 60s)
 *   GET /data/events.json -> data/events.json
 *   GET /health           -> upstream reachability (real requests)
 */

const TTL = 60;
const REPO = "Eloco/aviation-marine-radar-src";
const REF = "data";
const FILES = {
  index: "data/index.html",
  events: "data/events.json",
};
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, HEAD, OPTIONS",
};

function fail(what, detail, status = 502) {
  return new Response(
    JSON.stringify({
      ok: false,
      error: "upstream_unavailable",
      resource: what,
      detail: String(detail && detail.message ? detail.message : detail),
      hint: "Data is refreshed by GitHub Actions every 5 minutes; if this persists, check the Worker secret GH_TOKEN.",
    }, null, 2),
    { status, headers: { "content-type": "application/json; charset=utf-8", ...CORS } }
  );
}

async function pull(env, kind) {
  if (!env || !env.GH_TOKEN) {
    return new Response("missing GH_TOKEN secret", { status: 500 });
  }
  const url = `https://api.github.com/repos/${REPO}/contents/${FILES[kind]}?ref=${REF}`;
  return fetch(url, {
    headers: {
      accept: "application/vnd.github.raw",
      authorization: `Bearer ${env.GH_TOKEN}`,
      "x-github-api-version": "2022-11-28",
      "user-agent": "aviation-marine-radar-worker",
    },
    cf: { cacheTtl: 0, cacheEverything: false },
  });
}

async function serve(env, ctx, kind) {
  const cache = caches.default;
  const key = new Request(`https://cache.internal/aviation/${kind}`, { method: "GET" });
  const hit = await cache.match(key);
  if (hit) {
    const r = new Response(hit.body, hit);
    r.headers.set("x-cache", "HIT");
    return r;
  }
  let upstream;
  try {
    upstream = await pull(env, kind);
  } catch (err) {
    return fail(kind, err);
  }
  if (!upstream.ok) {
    return fail(kind, upstream.status === 404
      ? "upstream 404: path/ref missing or token cannot read the private repository"
      : `upstream ${upstream.status}`);
  }
  const body = await upstream.text();
  if (kind === "events") {
    try { JSON.parse(body); } catch (err) { return fail(kind, "upstream events.json is not valid JSON"); }
  }
  const resp = new Response(body, {
    status: 200,
    headers: {
      "content-type": kind === "index"
        ? "text/html; charset=utf-8"
        : "application/json; charset=utf-8",
      "cache-control": `public, max-age=${TTL}`,
      "x-cache": "MISS",
      ...CORS,
    },
  });
  ctx.waitUntil(cache.put(key, resp.clone()));
  return resp;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS });
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method Not Allowed", { status: 405, headers: CORS });
    }
    if (url.pathname === "/" || url.pathname === "/index.html") {
      return serve(env, ctx, "index");
    }
    if (url.pathname === "/data/events.json") {
      return serve(env, ctx, "events");
    }
    if (url.pathname === "/health") {
      const results = {};
      for (const k of Object.keys(FILES)) {
        try {
          const r = await pull(env, k);
          results[k] = r.status;
        } catch (err) {
          results[k] = String(err.message || err);
        }
      }
      const ok = Object.values(results).every((v) => v === 200);
      return new Response(JSON.stringify({
        ok,
        ts: new Date().toISOString(),
        source: `api.github.com ${REPO}@${REF}`,
        has_token: Boolean(env && env.GH_TOKEN),
        upstream: results,
      }, null, 2), {
        status: ok ? 200 : 502,
        headers: { "content-type": "application/json; charset=utf-8", ...CORS },
      });
    }
    return new Response("Not Found", { status: 404, headers: CORS });
  },
};
