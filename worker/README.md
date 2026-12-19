# open-source-downloads · Cloudflare Worker

把 `Eloco/open-source-downloads`（download 分支的登记表）跑出来的目录快照，直接发布成一个可浏览、可下载的站点。

- 线上地址与脚本名不写进仓库：子域名等于脚本名，公开即等于把可枚举的名字送出去。
  CI 从 secrets 注入（`SNAPSHOT_SITE_URL` / `SNAPSHOT_WORKER_NAME`），需要地址找维护者。
- 账号 ID 走 `CLOUDFLARE_ACCOUNT_ID` secret，不在文档里留值。

## 它读什么

1. `https://raw.githubusercontent.com/Eloco/open-source-downloads/download/catalogs.json` —— 登记表，按目标仓库数字 ID 索引，取其中 `enabled` 的任务（`target_branch` / `data_path` / `collector_entrypoint`）。
2. `https://api.github.com/repositories/<id>` —— 把数字 ID 解析成当前 `owner/name`（改名不影响）。
3. `https://raw.githubusercontent.com/<owner>/<name>/<branch>/<data_path>/status.json|items.json` —— 目标仓库 data 分支上的采集快照。

三个来源都在 Cloudflare 边缘缓存（登记表 10 min、仓库解析 6 h、快照 10 min），加新目录不用改代码。

## 路由

| 路由 | 说明 |
|---|---|
| `/` | 目录卡片 + 详情浏览（搜索、分类筛选、翻页） |
| `/api/index` | 全部登记目录 + 最新 status |
| `/api/items?catalog=<id>&q=&cat=&limit=&offset=` | 条目查询 |
| `/download?catalog=<id>&file=items.json\|status.json\|history.jsonl\|translations.json` | 原始文件下载 |
| `/health` | 登记表可达性 |

## 部署

```bash
export CLOUDFLARE_API_TOKEN=...        # Workers Scripts:Edit
export CLOUDFLARE_ACCOUNT_ID=...       # 从密钥管理工具取，勿提交
export WORKER_NAME=...                 # 脚本名，同上
python3 - <<'EOF'                      # 把占位符换成真实脚本名，只改本地工作副本
import pathlib, os, re
p = pathlib.Path('wrangler.toml')
p.write_text(re.sub(r'^name = .*$', f'name = "{os.environ["WORKER_NAME"]}"', p.read_text(), count=1, flags=re.M))
EOF
wrangler secret put GH_TOKEN           # GitHub PAT，只用于 api.github.com，避免 60 次/小时的匿名配额
wrangler deploy                        # 记得别把改过 name 的 wrangler.toml 提交回去
```

## 已知边界

- `workers.dev` 在国内时通时不通；要稳可绑自定义域（需改 DNS，未擅自做）。自定义域同样别写进仓库。
- 未登录 GitHub API 只有 60 次/小时（按机房出口共享），所以 `GH_TOKEN` 必须注入，否则 `/api/index` 里 `repo` 会是 `null`。
- 目标仓库若为私有，Worker 读不到 raw，需要换成带 token 的接口，届时改 `rawUrl()`。
