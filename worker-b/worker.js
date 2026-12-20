/**
 * Read-only snapshot Worker: fetch, edge-cache, CORS.
 * Source repository and token are Worker secrets (SOURCE_REPO, GH_TOKEN),
 * injected at deploy time; nothing identifying the source is committed.
 *
 * Routes:
 *   GET /            -> data/index.html (edge cache 600s)
 *   GET /api/data    -> data/data.json
 *   GET /health      -> upstream reachability (real requests)
 */

const TTL = 600;
const REF = "data";
const FILES = {
  index: "data/index.html",
  data: "data/data.json",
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
      hint: "该资源由定时任务刷新；刚推送时等边缘缓存过期。若持续失败，检查 Worker secret 是否仍有效",
    }, null, 2),
    { status, headers: { "content-type": "application/json; charset=utf-8", ...CORS } }
  );
}

// 取上游原文。注意：绝不给 api.github.com 加 CF 缓存（响应与令牌相关）。
async function pull(env, kind) {
  if (!env || !env.GH_TOKEN || !env.SOURCE_REPO) {
    return new Response("missing worker secret", { status: 500 });
  }
  const url = `https://api.github.com/repos/${env.SOURCE_REPO}/contents/${FILES[kind]}?ref=${REF}`;
  return fetch(url, {
    headers: {
      accept: "application/vnd.github.raw",
      authorization: `Bearer ${env.GH_TOKEN}`,
      "x-github-api-version": "2022-11-28",
      "user-agent": "snapshot-worker",
    },
    cf: { cacheTtl: 0, cacheEverything: false },
  });
}

async function serve(env, ctx, kind) {
  const cache = caches.default;
  const key = new Request(`https://cache.internal/${kind}`, { method: "GET" });

  const hit = await cache.match(key);
  if (hit) {
    const r = new Response(hit.body, hit);
    r.headers.set("x-cache", "HIT");
    r.headers.set("x-worker-version", "v2.2");
    return r;
  }

  let upstream;
  try {
    upstream = await pull(env, kind);
  } catch (err) {
    return fail(kind, err);
  }
  if (!upstream.ok) {
    const detail = upstream.status === 404
      ? "上游 404：路径或 ref 不存在，或令牌无权读上游"
      : `upstream ${upstream.status}`;
    return fail(kind, detail);
  }

  const body = await upstream.text();
  if (kind === "data") {
    try { JSON.parse(body); } catch (err) { return fail(kind, "上游 data.json 不是合法 JSON"); }
  }

  const resp = new Response(body, {
    status: 200,
    headers: {
      "content-type": kind === "index"
        ? "text/html; charset=utf-8"
        : "application/json; charset=utf-8",
      "cache-control": `public, max-age=${TTL}`,
      "x-cache": "MISS",
      "x-worker-version": "v2.2",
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
    if (url.pathname === "/api/data" || url.pathname === "/api/data.json") {
      return serve(env, ctx, "data");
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
        source: "upstream",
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
