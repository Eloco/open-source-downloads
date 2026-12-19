/**
 * quantum-threat-radar — Cloudflare Worker
 *
 * 页面本身由 Eloco/quantum-threat-radar 的 Action 预渲染到 data 分支。
 * 该仓库已设为私有，raw.githubusercontent.com 对私有仓库一律 404，
 * 因此取数改走 GitHub Contents API + 只读令牌（Worker secret: GH_TOKEN）。
 *
 * 这里只做三件事：取、缓存、加 CORS。不在 Worker 里拼 HTML，
 * 避免与仓库内的渲染逻辑两套漂移。
 *
 * 路由：
 *   GET /            -> data 分支的 index.html（边缘缓存 10 分钟）
 *   GET /api/data    -> data 分支的 data.json
 *   GET /health      -> 上游可达性（真实请求，不只报配置）
 */

const TTL = 600;
const REPO = "Eloco/quantum-threat-radar";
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
      hint: "该资源由 quantum-threat-radar 的 Action 每 6 小时刷新；刚推送时等边缘缓存过期。若持续失败，检查 Worker secret GH_TOKEN 是否仍有效",
    }, null, 2),
    { status, headers: { "content-type": "application/json; charset=utf-8", ...CORS } }
  );
}

// 取上游原文。注意：绝不给 api.github.com 加 CF 缓存（响应与令牌相关）。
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
      "user-agent": "quantum-threat-radar-worker",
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
    r.headers.set("x-radar-version", "v2.2");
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
      ? "上游 404：路径或 ref 不存在，或令牌无权读该私有仓库"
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
      "x-radar-version": "v2.2",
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
