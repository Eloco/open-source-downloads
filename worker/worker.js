/**
 * open-source-downloads — snapshot hub
 *
 * 读取 Eloco/open-source-downloads 的 download 分支登记表（catalogs.json），
 * 解析每个目标仓库 ID → owner/name，再读它 data 分支上的 status.json / items.json，
 * 对外提供 页面 + JSON API + 原始文件下载。
 */

const REGISTRY_REPO = 'Eloco/open-source-downloads';
const REGISTRY_BRANCH = 'download';
// 本仓与多数目标仓均为私有，raw.githubusercontent 对私有仓一律 404，
// 统一改走 GitHub Contents API（Accept: raw），令牌由 worker secret 注入。
const REGISTRY_URL = `https://api.github.com/repos/${REGISTRY_REPO}/contents/catalogs.json?ref=${REGISTRY_BRANCH}`;
const UA = 'open-source-downloads-worker';

const JSON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'access-control-allow-origin': '*',
};

// GH_TOKEN 由 worker secret 注入，仅用于 api.github.com（未登录配额只有 60 次/小时/机房出口）
let GH_TOKEN = '';

async function cachedText(url, ttl, accept = 'application/vnd.github.raw') {
  const cache = caches.default;
  const key = new Request(url, { method: 'GET' });
  let hit = await cache.match(key);
  if (hit) return { text: await hit.text(), cached: true };
  const headers = { accept, 'user-agent': UA };
  if (GH_TOKEN && url.startsWith('https://api.github.com/')) headers.authorization = `Bearer ${GH_TOKEN}`;
  const res = await fetch(url, { headers });
  if (!res.ok) return { text: null, status: res.status, cached: false };
  const text = await res.text();
  const out = new Response(text, { headers: { 'content-type': accept, 'cache-control': `max-age=${ttl}` } });
  if (ttl > 0) await cache.put(key, out.clone());
  return { text, cached: false };
}

async function loadRegistry() {
  const { text } = await cachedText(REGISTRY_URL, 600);
  if (!text) return null;
  try { return JSON.parse(text); } catch { return null; }
}

const repoCache = new Map();

async function repoInfo(id) {
  if (repoCache.has(id)) return repoCache.get(id);
  const { text } = await cachedText(`https://api.github.com/repositories/${id}`, 21600, 'application/vnd.github+json');
  let info = null;
  if (text) {
    try {
      const j = JSON.parse(text);
      info = { id, full_name: j.full_name, html_url: j.html_url, default_branch: j.default_branch, description: j.description, stars: j.stargazers_count, pushed_at: j.pushed_at };
    } catch { /* ignore */ }
  }
  repoCache.set(id, info);
  return info;
}

// 名字沿用 rawUrl，但返回的是 GitHub Contents API 地址：
// 私有仓 raw 不可读，API + Accept: raw 才拿得到原文。
function rawUrl(repo, branch, path) {
  const p = path.split('/').map(encodeURIComponent).join('/');
  return `https://api.github.com/repos/${repo}/contents/${p}?ref=${encodeURIComponent(branch)}`;
}

function pickTask(entry) {
  const tasks = entry?.tasks || {};
  for (const [taskId, t] of Object.entries(tasks)) {
    if (t && t.enabled) return { taskId, ...t };
  }
  return null;
}

async function catalogSummaries() {
  const reg = await loadRegistry();
  if (!reg) return { error: 'registry_unavailable' };
  const out = [];
  for (const [id, entry] of Object.entries(reg.catalogs || {})) {
    const task = pickTask(entry);
    const repo = await repoInfo(id);
    const row = {
      id,
      name: entry.name || (repo && repo.full_name) || id,
      task: task ? task.taskId : null,
      collector: task ? task.collector_entrypoint : null,
      repo: repo ? repo.full_name : null,
      repo_url: repo ? repo.html_url : null,
      branch: task ? task.target_branch : null,
      data_path: task ? task.data_path : null,
      repo_pushed_at: repo ? repo.pushed_at : null,
      status: null,
      snapshot_at: null,
    };
    if (repo && task) {
      const s = await cachedText(rawUrl(repo.full_name, task.target_branch, `${task.data_path}/status.json`), 600);
      if (s.text) {
        try { row.status = JSON.parse(s.text); row.snapshot_at = row.status.generated_at || null; } catch { /* ignore */ }
      }
    }
    out.push(row);
  }
  out.sort((a, b) => (b.snapshot_at || '').localeCompare(a.snapshot_at || ''));
  return { schema_version: reg.schema_version || 1, registry: `${REGISTRY_REPO}@${REGISTRY_BRANCH}`, catalogs: out };
}

function trimItem(it) {
  return {
    title: it.title,
    title_zh: it.title_zh || null,
    url: it.url,
    source: it.source || null,
    source_label: it.source_label || it.source || null,
    published: it.published || null,
    categories: it.categories || [],
    score: typeof it.score === 'number' ? it.score : null,
    image: it.image || null,
    summary: (it.summary_zh || it.summary || '').slice(0, 260),
  };
}

async function itemsFor(id, params) {
  const reg = await loadRegistry();
  const entry = reg?.catalogs?.[id];
  if (!entry) return { error: 'unknown_catalog', status: 404 };
  const task = pickTask(entry);
  const repo = await repoInfo(id);
  if (!task || !repo) return { error: 'catalog_unresolved', status: 502 };
  const { text } = await cachedText(rawUrl(repo.full_name, task.target_branch, `${task.data_path}/items.json`), 600);
  if (!text) return { error: 'snapshot_unavailable', status: 502 };
  let all;
  try { all = JSON.parse(text); } catch { return { error: 'snapshot_malformed', status: 502 }; }

  const q = (params.get('q') || '').trim().toLowerCase();
  const cat = (params.get('cat') || '').trim();
  const limit = Math.min(parseInt(params.get('limit') || '24', 10) || 24, 100);
  const offset = Math.max(parseInt(params.get('offset') || '0', 10) || 0, 0);

  let list = all;
  if (cat) list = list.filter((x) => (x.categories || []).includes(cat));
  if (q) list = list.filter((x) => {
    const blob = [x.title, x.title_zh, x.summary, x.summary_zh, x.source_label, (x.categories || []).join(' ')].join(' ').toLowerCase();
    return blob.includes(q);
  });
  list = list.slice().sort((a, b) => {
    const pa = Date.parse(a.published || 0) || 0;
    const pb = Date.parse(b.published || 0) || 0;
    return pb - pa;
  });

  return {
    catalog: id,
    name: entry.name,
    repo: repo.full_name,
    total: all.length,
    matched: list.length,
    offset,
    limit,
    items: list.slice(offset, offset + limit).map(trimItem),
  };
}

async function rawDownload(id, file) {
  const reg = await loadRegistry();
  const entry = reg?.catalogs?.[id];
  if (!entry) return new Response('unknown catalog', { status: 404 });
  const task = pickTask(entry);
  const repo = await repoInfo(id);
  if (!task || !repo) return new Response('catalog unresolved', { status: 502 });
  const allowed = new Set(['items.json', 'status.json', 'history.jsonl', 'translations.json']);
  const name = (file || 'items.json').replace(/^.*\//, '');
  if (!allowed.has(name)) return new Response('file not allowed', { status: 400 });
  const dlHeaders = { accept: 'application/vnd.github.raw', 'user-agent': UA };
  if (GH_TOKEN) dlHeaders.authorization = `Bearer ${GH_TOKEN}`;
  const res = await fetch(rawUrl(repo.full_name, task.target_branch, `${task.data_path}/${name}`), { headers: dlHeaders });
  if (!res.ok) return new Response('snapshot unavailable', { status: 502 });
  return new Response(res.body, {
    headers: {
      'content-type': name.endsWith('.jsonl') ? 'application/x-ndjson; charset=utf-8' : 'application/json; charset=utf-8',
      'content-disposition': `attachment; filename="${repo.full_name.replace('/', '-')}-${name}"`,
      'access-control-allow-origin': '*',
    },
  });
}

const HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>开源目录快照站 · open-source-downloads</title>
<style>
  :root{--bg:#0a0c10;--panel:#11151c;--line:#1e2530;--text:#e6edf3;--dim:#8b98a9;--lime:#b7f171;--blue:#6ea8fe;--orange:#f7b955}
  *{box-sizing:border-box}
  body{margin:0;background:radial-gradient(1200px 600px at 12% -10%,#16202b 0%,#0a0c10 55%) no-repeat,var(--bg);color:var(--text);font:14px/1.6 -apple-system,BlinkMacSystemFont,"SF Pro SC","PingFang SC",system-ui,sans-serif}
  a{color:inherit;text-decoration:none}
  .wrap{max-width:1080px;margin:0 auto;padding:28px 20px 64px}
  header{display:flex;flex-wrap:wrap;align-items:end;justify-content:space-between;gap:12px;padding-bottom:18px;border-bottom:1px solid var(--line)}
  h1{margin:0;font-size:20px;letter-spacing:.3px}
  h1 span{color:var(--lime)}
  .sub{color:var(--dim);font-size:12.5px;margin-top:6px}
  .pill{display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border:1px solid var(--line);border-radius:999px;color:var(--dim);font-size:12px}
  .dot{width:7px;height:7px;border-radius:50%;background:var(--lime);box-shadow:0 0 8px var(--lime)}
  .cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(340px,1fr));gap:14px;margin-top:16px}
  .stats{display:grid;grid-template-columns:repeat(4,1fr);margin-top:20px;border:1px solid var(--line);border-radius:14px;overflow:hidden;background:#0e131a}
  .stats div{padding:14px 16px;border-right:1px solid var(--line)}
  .stats div:last-child{border-right:none}
  .stats b{display:block;font-size:19px;font-variant-numeric:tabular-nums}
  .stats small{color:var(--dim);font-size:11.5px}
  .usage{margin-top:26px;border:1px solid var(--line);border-radius:14px;background:#0e131a;padding:14px 16px}
  .usage h4{margin:0 0 8px;font-size:12.5px;color:var(--dim);font-weight:500;letter-spacing:.4px}
  .usage code{display:block;font:12px/1.9 ui-monospace,SFMono-Regular,Menlo,monospace;color:#9fb3c8;white-space:nowrap;overflow:auto}
  @media(max-width:640px){.stats{grid-template-columns:repeat(2,1fr)}.stats div{border-bottom:1px solid var(--line)}.stats div:nth-child(2n){border-right:none}}
  @media(max-width:520px){.wrap{padding:16px 12px 44px}.usage code{white-space:pre-wrap;word-break:break-word}}
  .card{background:linear-gradient(180deg,#121821,#0e131a);border:1px solid var(--line);border-radius:14px;padding:16px 16px 14px;cursor:pointer;transition:.18s;position:relative;overflow:hidden}
  .card:hover{transform:translateY(-2px);border-color:#2c3a4d;box-shadow:0 12px 28px rgba(0,0,0,.45)}
  .card h2{margin:0 0 2px;font-size:15px}
  .card .repo{font:11.5px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--dim)}
  .nums{display:flex;gap:18px;margin:14px 0 10px}
  .num b{display:block;font-size:20px;font-variant-numeric:tabular-nums;line-height:1.2}
  .num small{color:var(--dim);font-size:11px}
  .num .up{color:var(--lime)}
  .bar{display:flex;height:6px;border-radius:99px;overflow:hidden;background:#1a212b;margin:10px 0 8px}
  .bar i{display:block;height:100%}
  .meta{display:flex;justify-content:space-between;color:var(--dim);font-size:11.5px}
  .badge{position:absolute;top:14px;right:14px;font-size:11px;padding:2px 8px;border-radius:99px;background:rgba(183,241,113,.12);color:var(--lime);border:1px solid rgba(183,241,113,.3)}
  .detail{display:none}
  .detail.on{display:block}
  .back{display:inline-flex;gap:6px;align-items:center;color:var(--dim);font-size:12.5px;cursor:pointer;margin-bottom:14px}
  .back:hover{color:var(--text)}
  .toolbar{display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin:6px 0 14px}
  input[type=search]{flex:1;min-width:200px;background:#0f141b;border:1px solid var(--line);border-radius:10px;color:var(--text);padding:10px 12px;font-size:13px;outline:none}
  input[type=search]:focus{border-color:#2f4a63}
  .chips{display:flex;flex-wrap:wrap;gap:6px}
  .chip{font-size:12px;padding:5px 11px;border-radius:99px;border:1px solid var(--line);color:var(--dim);cursor:pointer;background:#0f141b}
  .chip.on{color:#0a0c10;background:var(--lime);border-color:var(--lime)}
  .dl{display:flex;gap:8px;flex-wrap:wrap;margin:2px 0 16px}
  .btn{font-size:12.5px;padding:7px 12px;border-radius:9px;border:1px solid var(--line);color:var(--dim);background:#0f141b}
  .btn:hover{color:var(--text);border-color:#2f4a63}
  .list{display:flex;flex-direction:column;gap:10px}
  .item{display:flex;gap:14px;padding:13px;border:1px solid var(--line);border-radius:12px;background:#0f141b}
  .item:hover{border-color:#2c3a4d}
  .thumb{width:92px;height:66px;flex:0 0 auto;border-radius:8px;object-fit:cover;background:#161d26}
  .item h3{margin:0 0 4px;font-size:13.8px;font-weight:600}
  .item p{margin:0;color:var(--dim);font-size:12px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
  .item .tags{margin-top:6px;display:flex;gap:6px;flex-wrap:wrap;font-size:11px;color:#7f8ea3}
  .item .tags em{font-style:normal;padding:1px 7px;border-radius:99px;background:#182231;color:#93a5bb}
  .empty{padding:40px 0;text-align:center;color:var(--dim)}
  .more{display:block;margin:18px auto 0;padding:10px 18px;border-radius:10px;border:1px solid var(--line);background:#0f141b;color:var(--dim);cursor:pointer;font-size:13px}
  footer{margin-top:44px;color:#586574;font-size:11.5px;border-top:1px solid var(--line);padding-top:16px;display:flex;flex-wrap:wrap;gap:10px;justify-content:space-between}
  @media(max-width:600px){.thumb{display:none}.wrap{padding:18px 14px 48px}}
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div>
      <h1>开源目录<span>快照站</span></h1>
      <div class="sub">catalogs.json 登记 → 采集器定时下载 → 目标仓库 data 分支 → 这里直读</div>
    </div>
    <span class="pill"><i class="dot"></i><span id="health">读取中</span></span>
  </header>

  <section class="stats" id="stats"></section>
  <section class="cards" id="cards"></section>

  <section class="detail" id="detail">
    <div class="back" id="back">← 返回目录</div>
    <h1 id="dTitle" style="font-size:17px"></h1>
    <div class="sub" id="dSub"></div>
    <div class="dl" id="dl"></div>
    <div class="toolbar">
      <input type="search" id="q" placeholder="搜索标题、来源、分类…">
      <div class="chips" id="chips"></div>
    </div>
    <div class="list" id="list"></div>
    <button class="more" id="more" style="display:none">加载更多</button>
  </section>

  <div class="usage" id="usageBox">
    <h4>API · 直接接走这份目录</h4>
    <code>GET /api/index                        全部目录 + 最新状态</code>
    <code>GET /api/items?catalog=1498013108&q=display&limit=50</code>
    <code>GET /download?catalog=1498013108&file=items.json</code>
  </div>

  <footer>
    <span>数据源：GitHub · open-source-downloads@download 登记表</span>
    <span id="stamp"></span>
  </footer>
</div>
<script>
const PALETTE=['#b7f171','#6ea8fe','#f7b955','#c79bff','#5fd4c4','#ff8f8f','#8ab4ff','#d5e06a'];
let CATS=[],CUR=null,STATE={q:'',cat:'',limit:24};

const $=s=>document.querySelector(s);
const fmt=n=>Number(n||0).toLocaleString('en-US');
const ago=iso=>{if(!iso)return '—';const d=(Date.now()-Date.parse(iso))/3600e3;if(d<1)return Math.round(d*60)+' 分钟前';if(d<48)return Math.round(d)+' 小时前';return Math.round(d/24)+' 天前';};

async function boot(){
  const r=await fetch('/api/index',{headers:{accept:'application/json'}});
  const j=await r.json();
  CATS=j.catalogs||[];
  $('#health').textContent=CATS.length?CATS.length+' 个目录在线':'暂无目录';
  $('#stamp').textContent='更新于 '+new Date().toISOString().slice(0,16).replace('T',' ');
  $('#cards').innerHTML=CATS.map(card).join('')||'<div class="empty">登记表里还没有启用的任务</div>';
  const totals=CATS.reduce((a,c)=>a+((c.status&&c.status.total_count)||0),0);
  const latest=CATS.map(c=>c.snapshot_at||'').sort().pop();
  $('#stats').innerHTML=[
    [CATS.length,'登记目录'],
    [fmt(totals),'条目总数'],
    [ago(latest),'最近一次快照'],
    ['每 6 小时','采集节奏'],
  ].map(([v,k])=>\`<div><b>\${v}</b><small>\${k}</small></div>\`).join('');
  document.querySelectorAll('.card').forEach(el=>el.onclick=()=>open(el.dataset.id));
  const hash=new URLSearchParams(location.hash.slice(1)).get('c'); if(hash) open(hash);
}

function card(c){
  const s=c.status||{};
  const cats=Object.entries(s.categories||{}).sort((a,b)=>b[1]-a[1]).slice(0,6);
  const sum=cats.reduce((a,[,v])=>a+v,0)||1;
  const bars=cats.map(([k,v],i)=>\`<i style="width:\${(v/sum*100).toFixed(1)}%;background:\${PALETTE[i%PALETTE.length]}"></i>\`).join('');
  const added=(s.delta&&s.delta.added)||0;
  return \`<article class="card" data-id="\${c.id}">
    \${s.level_zh?\`<span class="badge">\${s.level_zh}</span>\`:''}
    <h2>\${esc(c.name)}</h2>
    <div class="repo">\${esc(c.repo||'未解析')} · \${esc(c.branch||'')}/\${esc(c.data_path||'')}</div>
    <div class="nums">
      <div class="num"><b>\${fmt(s.total_count)}</b><small>条目总数</small></div>
      <div class="num"><b>\${fmt(added)}</b><small>本轮新增</small></div>
      <div class="num"><b>\${fmt(s.fresh_count)}</b><small>近期待更</small></div>
    </div>
    <div class="bar">\${bars}</div>
    <div class="meta"><span>\${cats.slice(0,3).map(([k])=>k).join(' · ')||'—'}</span><span>\${ago(c.snapshot_at)}</span></div>
  </article>\`;
}

async function open(id){
  const c=CATS.find(x=>x.id===id); if(!c)return;
  CUR=c; STATE={q:'',cat:'',limit:24};
  $('#cards').style.display='none'; $('#stats').style.display='none'; $('#usageBox').style.display='none'; $('#detail').classList.add('on');
  $('#dTitle').textContent=c.name;
  $('#dSub').innerHTML=\`\${esc(c.repo||'')} · 分支 <code>\${esc(c.branch||'')}</code> · 快照 \${ago(c.snapshot_at)}（\${esc((c.snapshot_at||'').slice(0,16).replace('T',' '))}）\`;
  const files=[['items.json','条目 JSON'],['status.json','状态 JSON'],['history.jsonl','历史 JSONL']];
  $('#dl').innerHTML=files.map(([f,l])=>\`<a class="btn" href="/download?catalog=\${id}&file=\${f}">⬇ \${l}</a>\`).join('')
    + (c.repo_url?\`<a class="btn" href="\${c.repo_url}" target="_blank" rel="noopener">↗ 仓库</a>\`:'')
    + \`<a class="btn" href="/api/items?catalog=\${id}&limit=24" target="_blank" rel="noopener">{ } API</a>\`;
  const cats=Object.entries((c.status&&c.status.categories)||{}).sort((a,b)=>b[1]-a[1]);
  $('#chips').innerHTML=[['','']].concat(cats).map(([k,v])=>\`<span class="chip\${k===''?' on':''}" data-cat="\${k}">\${esc(k||'全部')}\${v?' '+fmt(v):''}</span>\`).join('');
  document.querySelectorAll('.chip').forEach(el=>el.onclick=()=>{
    document.querySelectorAll('.chip').forEach(x=>x.classList.remove('on'));
    el.classList.add('on'); STATE.cat=el.dataset.cat; STATE.limit=24; load();
  });
  history.replaceState(null,'','#'+new URLSearchParams({c:id}));
  await load();
}

async function load(){
  const p=new URLSearchParams({catalog:CUR.id,q:STATE.q,cat:STATE.cat,limit:STATE.limit});
  const j=await (await fetch('/api/items?'+p)).json();
  if(j.error){$('#list').innerHTML=\`<div class="empty">快照读取失败：\${esc(j.error)}</div>\`;$('#more').style.display='none';return;}
  $('#list').innerHTML=j.items.map(item).join('')||'<div class="empty">没有匹配的条目</div>';
  $('#more').style.display=j.offset+j.limit<j.matched?'block':'none';
  $('#more').textContent=\`加载更多（\${fmt(j.offset+j.limit)} / \${fmt(j.matched)}）\`;
}

function item(it){
  const title=it.title_zh&&it.title_zh!==it.title?\`\${esc(it.title_zh)} <span style="color:#5c6b7d;font-weight:400">· \${esc(it.title)}</span>\`:esc(it.title);
  const img=it.image?\`<img class="thumb" loading="lazy" src="\${esc(it.image)}" alt="" onerror="this.style.display='none'">\`:'';
  return \`<a class="item" href="\${esc(it.url)}" target="_blank" rel="noopener">
    \${img}
    <div style="min-width:0">
      <h3>\${title}</h3>
      <p>\${esc(it.summary||'')}</p>
      <div class="tags"><em>\${esc(it.source_label||it.source||'')}</em>\${(it.categories||[]).map(c=>\`<em>\${esc(c)}</em>\`).join('')}<span>\${(it.published||'').slice(0,10)}</span>\${it.score!=null?\`<span>· \${it.score}</span>\`:''}</div>
    </div>
  </a>\`;
}

function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,m=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));}

let timer;
$('#q').addEventListener('input',e=>{clearTimeout(timer);const v=e.target.value;timer=setTimeout(()=>{STATE.q=v;STATE.limit=24;load();},250)});
$('#more').addEventListener('click',()=>{STATE.limit+=24;load()});
$('#back').addEventListener('click',()=>{$('#detail').classList.remove('on');$('#cards').style.display='grid';$('#stats').style.display='grid';$('#usageBox').style.display='block';history.replaceState(null,'',location.pathname)});

boot();
</script>
</body>
</html>`;

export default {
  async fetch(request, env) {
    GH_TOKEN = (env && env.GH_TOKEN) || '';
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    try {
      if (path === '/') {
        return new Response(HTML, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=300' } });
      }
      if (path === '/api/index') {
        const data = await catalogSummaries();
        return new Response(JSON.stringify(data, null, 1), { headers: { ...JSON_HEADERS, 'cache-control': 'public, max-age=300' } });
      }
      if (path === '/api/items') {
        const id = url.searchParams.get('catalog');
        if (!id) return new Response(JSON.stringify({ error: 'catalog_required' }), { status: 400, headers: JSON_HEADERS });
        const data = await itemsFor(id, url.searchParams);
        return new Response(JSON.stringify(data), { status: data.status || 200, headers: { ...JSON_HEADERS, 'cache-control': 'public, max-age=300' } });
      }
      if (path === '/download') {
        return await rawDownload(url.searchParams.get('catalog'), url.searchParams.get('file'));
      }
      if (path === '/health') {
        const reg = await loadRegistry();
        const n = reg ? Object.keys(reg.catalogs || {}).length : 0;
        // 登记表读不到就返回 502：健康检查必须靠状态码就能判，别让人去读 JSON 猜
        return new Response(JSON.stringify({
          ok: !!reg, catalogs: n, source: `api.github.com ${REGISTRY_REPO}@${REGISTRY_BRANCH}`, has_token: !!GH_TOKEN,
        }), { status: reg ? 200 : 502, headers: JSON_HEADERS });
      }
      return new Response('Not Found', { status: 404 });
    } catch (err) {
      return new Response(JSON.stringify({ error: 'internal', detail: String(err && err.message || err) }), { status: 500, headers: JSON_HEADERS });
    }
  },
};
