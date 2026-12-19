# quantum-threat-radar · Cloudflare Worker

把 `Eloco/quantum-threat-radar` 的 `data` 分支快照发布成站点。页面**不在这里拼**——
HTML 由该仓的 `prepare_data.py` 预渲染，Worker 只负责取、缓存、加 CORS，
避免两套渲染逻辑漂移。

- 线上地址与脚本名不写进仓库（子域名 = 脚本名，公开即方便别人枚举）。
  CI 从 secrets 注入：`RADAR_SITE_URL` / `RADAR_WORKER_NAME`。
- 账号 ID 走 `CLOUDFLARE_ACCOUNT_ID` secret。

## 路由

| 路由 | 说明 |
|---|---|
| `/` | `data` 分支的 `data/index.html`，边缘缓存 600 s |
| `/api/data` | `data` 分支的 `data/data.json`（页面 JS 与外部调用共用） |
| `/health` | 上游两个文件的真实可达性（带令牌实拉一次，返回 200 才算 ok） |

`data.json` 会先 `JSON.parse` 校验再进缓存，坏数据不落边缘。

## 部署

由 `.github/workflows/deploy-worker.yml` 的 `deploy-radar` job 在 `worker-radar/**`
变更时自动部署，复用本仓已有的 `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID`。
手工部署：

```bash
cd worker-radar
npx wrangler deploy
```

## 已知边界

- `workers.dev` 在国内时通时不通；要稳可绑自定义域，取消 `wrangler.toml` 里
  `[[routes]]` 的注释即可（需该 zone 在同一账号），域名同样不写进仓库。
- 数据源仓 `Eloco/quantum-threat-radar` 已设为**私有**，`raw.githubusercontent.com`
  对私有仓库一律 404，所以取数走 `api.github.com/repos/.../contents?ref=data`
  并带 `accept: application/vnd.github.raw`。令牌存在 Worker secret `GH_TOKEN`，
  由 `deploy-radar` job 在部署前用 Cloudflare API 写入，不落仓库。
- 因此**令牌失效 = 页面 502**：`/health` 会直接给出 `has_token` 与上游状态码。
- `api.github.com` 的响应与令牌相关，一律不进 CF 缓存（`cacheTtl: 0`），只缓
  自有 `caches.default` 的正文副本。
- 快照不新鲜是**预期内**的：Action 每 6 小时一趟，边缘再缓存 10 分钟。
