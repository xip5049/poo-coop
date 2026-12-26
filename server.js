/* ============================================================
 * 房间码联机服务器（Render / 云平台部署版，Node + ws）
 * 同一端口同时跑：HTTP 健康检查 + WebSocket 联机。
 *
 * 部署后游戏里填的联机地址：wss://你的项目名.onrender.com
 * 版本编号：index70（与前端 index.html 一致）
 * ============================================================ */

const http = require('http');
const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');
// 云平台会注入 process.env.PORT；本地没注入就用 8080
const PORT = process.env.PORT || 8080;
const SERVER_VERSION = "3.100";

// 静态资源白名单（音乐 / 图片等），防止目录遍历
const MIME = {
  '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4', '.wav': 'audio/wav',
  '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml'
};
function serveStatic(req, res) {
  const urlPath = decodeURIComponent(req.url.split('?')[0]);
  if (urlPath === '/') return false;
  const ext = path.extname(urlPath).toLowerCase();
  if (!MIME[ext]) return false;
  const filePath = path.join(__dirname, path.normalize(urlPath));
  if (!filePath.startsWith(__dirname)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('forbidden');
    return true;
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': MIME[ext], 'Cache-Control': 'public, max-age=300' });
    res.end(data);
  });
  return true;
}

// 打开网址就返回游戏网页 index.html；WebSocket 走升级握手
const server = http.createServer((req, res) => {
  if (req.url.split('?')[0] === '/version') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ version: SERVER_VERSION, ok: true }));
    return;
  }
  /* ---------- 留言板 / 公告（全服共用一份，走同一份数据库） ---------- */
  if (req.url.split('?')[0].indexOf('/api/wall') === 0) {
    handleWall(req, res);
    return;
  }
  /* ---------- /admin：独立后台网页（输入密钥就能发公告、删留言，完全不用碰文件） ---------- */
  if (req.url.split('?')[0] === '/admin') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(adminPage());
    return;
  }
  /* ---------- PWA：service worker（只做“可安装”资格，不缓存任何东西，保证更新立刻生效） ---------- */
  if (req.url.split('?')[0] === '/sw.js') {
    res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8',
      'Cache-Control': 'no-cache', 'Service-Worker-Allowed': '/' });
    res.end([
      "self.addEventListener('install',e=>self.skipWaiting());",
      "self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));",
      "self.addEventListener('fetch',e=>{});"
    ].join('\n'));
    return;
  }
  /* ---------- PWA：加到桌面像 App 一样用（manifest + 图标，图标直接内嵌 base64 不用另传文件） ---------- */
  if (req.url.split('?')[0] === '/manifest.webmanifest' || req.url.split('?')[0] === '/manifest.json') {
    const manifest = {
      name: '屎命召唤：机长突围 2',
      short_name: '机长突围',
      description: '3D 丧尸搜打撤：扛油、修飞机、撤离，支持联机合作与死斗。',
      start_url: '/?src=pwa',
      scope: '/',
      display: 'standalone',
      orientation: 'any',
      background_color: '#0a0a0b',
      theme_color: '#0a0a0b',
      lang: 'zh-CN',
      icons: [
        { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
        { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
        { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }
      ]
    };
    res.writeHead(200, { 'Content-Type': 'application/manifest+json; charset=utf-8',
      'Cache-Control': 'public, max-age=600' });
    res.end(JSON.stringify(manifest));
    return;
  }
  {
    const iconMap = { '/icon-180.png': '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', '/icon-192.png': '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', '/icon-512.png': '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',
      '/apple-touch-icon.png': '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', '/favicon.ico': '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' };
    const b64 = iconMap[req.url.split('?')[0]];
    if (b64) {
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400' });
      res.end(Buffer.from(b64, 'base64'));
      return;
    }
  }
  const cleanUrl = req.url.split('?')[0];   /* 带 ?v=xxx 之类参数也照样开游戏（顺便方便破缓存） */
  if (cleanUrl === '/' || cleanUrl === '/index.html') {
    fs.readFile(path.join(__dirname, 'index.html'), (err, data) => {
      if (err) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('index.html 没找到');
        return;
      }
      /* 不给 index.html 缓存：不然手机上一直跑旧版本（地图/手都改不出来） */
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'X-Poo-Version': SERVER_VERSION,
        'Cache-Control': 'no-cache, no-store, must-revalidate', 'Pragma': 'no-cache', 'Expires': '0' });
      res.end(data);
    });
    return;
  }
  if (serveStatic(req, res)) return;
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('not found');
});

// WebSocket 挂在同一个 server 上，复用同一端口
const wss = new WebSocket.Server({ server });

/* ============ 账号系统（昵称 + 密码，落盘 accounts.json） ============
 * 用 DATA_DIR 环境变量决定存哪（Render 挂了持久盘就把 DATA_DIR 指到磁盘目录，
 * 免费层没盘就是临时目录，容器重启会丢，日志里会提示） */
const crypto = require('crypto');
const DATA_DIR = process.env.DATA_DIR || __dirname;
const ACC_FILE = path.join(DATA_DIR, 'accounts.json');
/* 云端 KV（Upstash Redis 免费层）：配了这两个环境变量就走云端，重启不丢
 * UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN */
const UP_URL = String(process.env.UPSTASH_REDIS_REST_URL || '').replace(/\/+$/, '');
const UP_TOKEN = String(process.env.UPSTASH_REDIS_REST_TOKEN || '');
const USE_KV = !!(UP_URL && UP_TOKEN);
const KV_KEY = 'poo_accounts';
/* GitHub Gist 存储：只要一个 GITHUB_TOKEN（gist 读写权限），不用管别的
 * 第一次启动会自动建一个 secret gist 叫 poo-coop-accounts.json，之后一直用它 */
const GH_TOKEN = String(process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '');
const GH_API = String(process.env.GITHUB_API || 'https://api.github.com').replace(/\/+$/, '');
const USE_GIST = !USE_KV && !!GH_TOKEN;
const GH_FILE = 'accounts.json';
const GH_DESC = 'poo-coop-accounts';
let GH_GIST_ID = String(process.env.GITHUB_GIST_ID || '');
const GH_HEAD = {
  Authorization: 'token ' + GH_TOKEN,
  'User-Agent': 'poo-coop-server',
  Accept: 'application/vnd.github+json'
};
async function gistFindOrCreate() {
  if (GH_GIST_ID) return GH_GIST_ID;
  const r = await fetch(GH_API + '/gists?per_page=100', { headers: GH_HEAD });
  if (r.ok) {
    const list = await r.json();
    const hit = (list || []).find(g => g && g.description === GH_DESC);
    if (hit) { GH_GIST_ID = hit.id; return GH_GIST_ID; }
  }
  const c = await fetch(GH_API + '/gists', {
    method: 'POST',
    headers: Object.assign({ 'Content-Type': 'application/json' }, GH_HEAD),
    body: JSON.stringify({ description: GH_DESC, public: false, files: { [GH_FILE]: { content: '{"users":{}}' } } })
  });
  if (!c.ok) throw new Error('建 gist 失败 ' + c.status);
  const j = await c.json();
  GH_GIST_ID = j.id;
  console.log('[账号] 已新建 secret gist，id =', GH_GIST_ID, '（想固定可以设 GITHUB_GIST_ID）');
  return GH_GIST_ID;
}
async function gistLoad() {
  const id = await gistFindOrCreate();
  const r = await fetch(GH_API + '/gists/' + id, { headers: GH_HEAD });
  if (!r.ok) throw new Error('读 gist 失败 ' + r.status);
  const j = await r.json();
  const f = j.files && j.files[GH_FILE];
  return f && f.content ? f.content : null;
}
async function gistSave(text) {
  const id = await gistFindOrCreate();
  const r = await fetch(GH_API + '/gists/' + id, {
    method: 'PATCH',
    headers: Object.assign({ 'Content-Type': 'application/json' }, GH_HEAD),
    body: JSON.stringify({ files: { [GH_FILE]: { content: text } } })
  });
  if (!r.ok) throw new Error('写 gist 失败 ' + r.status);
}
let DB = { users: {}, wall: { ann: [], msgs: [] } };
try {
  if (fs.existsSync(ACC_FILE)) {
    const j = JSON.parse(fs.readFileSync(ACC_FILE, 'utf8'));
    if (j && j.users) DB = j;
  }
} catch (e) { console.log('[账号] 文件读不了，先当空的:', e.message); }
async function kvGet(key) {
  const r = await fetch(UP_URL + '/get/' + encodeURIComponent(key), { headers: { Authorization: 'Bearer ' + UP_TOKEN } });
  const j = await r.json();
  return j && j.result != null ? j.result : null;
}
async function kvSet(key, val) {
  await fetch(UP_URL + '/set/' + encodeURIComponent(key), {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + UP_TOKEN, 'Content-Type': 'text/plain' },
    body: val
  });
}
let accSaveT = null;
function saveDB() {
  if (accSaveT) return;
  accSaveT = setTimeout(() => {
    accSaveT = null;
    const text = JSON.stringify(DB);
    try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(ACC_FILE, text); }
    catch (e) { /* Render 上目录可能只读，别影响云端保存 */ }
    if (USE_KV) {
      kvSet(KV_KEY, text).catch(e => console.log('[账号] 云端保存失败:', e.message));
    } else if (USE_GIST) {
      gistSave(text).catch(e => console.log('[账号] gist 保存失败:', e.message));
    }
  }, 250);
}
/* ============ 留言板 / 公告（2.89） ============
 * GET  /api/wall           读公告 + 最近留言
 * POST /api/wall/post      {nick,text,key,ann} 发留言；key 对得上就是官方身份
 * POST /api/wall/del       {id,key} 官方删留言
 * 官方密钥走环境变量 WALL_ADMIN_KEY（不填就用默认值），昵称 WALL_ADMIN_NAME
 * 留言和账号存同一份数据（本地 accounts.json / Upstash / Gist 都跟着走） */
const WALL_ADMIN_KEY = String(process.env.WALL_ADMIN_KEY || 'xip-wall-2026');
const WALL_ADMIN_NAME = String(process.env.WALL_ADMIN_NAME || '官方');
function ensureWall() {
  if (!DB.wall || typeof DB.wall !== 'object') DB.wall = { ann: [], msgs: [] };
  if (!Array.isArray(DB.wall.ann)) DB.wall.ann = [];
  if (!Array.isArray(DB.wall.msgs)) DB.wall.msgs = [];
}
ensureWall();
const wallIpLast = new Map();
function wallClean(v, n) {
  return String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
}
function wallIsAdmin(k) { return !!WALL_ADMIN_KEY && String(k || '') === WALL_ADMIN_KEY; }
function sendJson(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}
function readJsonBody(req, cb) {
  let buf = '';
  let over = false;
  req.on('data', c => {
    if (over) return;
    buf += c;
    if (buf.length > 8000) { over = true; buf = ''; req.destroy(); }
  });
  req.on('end', () => {
    if (over) return cb(null);
    try { cb(JSON.parse(buf || '{}')); } catch (e) { cb(null); }
  });
}
/* ============ /admin 后台页（2.90） ============
 * 打开 https://你的域名/admin 输一次密钥，就能在手机上发公告 / 删留言。
 * 不需要改 index.html、不需要重新部署。密钥就是 WALL_ADMIN_KEY。 */
function adminPage() {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>POO-COOP 后台</title>
<style>
*{box-sizing:border-box}
body{margin:0;background:#0d0d0f;color:#e9e9e9;font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;
  padding:18px 14px 60px}
.wrap{max-width:620px;margin:0 auto}
h1{font-size:22px;letter-spacing:2px;color:#c0392b;margin:0 0 4px}
.sub{font-size:12px;color:#777;margin-bottom:16px}
.card{background:#151517;border:1px solid #26262a;border-radius:10px;padding:14px;margin-bottom:14px}
.card h2{font-size:13px;color:#9fe6a0;letter-spacing:1px;margin:0 0 10px;font-weight:600}
input,textarea{width:100%;background:#0f0f11;border:1px solid #34343a;color:#eee;border-radius:7px;
  padding:10px;font-size:14px;font-family:inherit;outline:none}
textarea{min-height:86px;resize:vertical;line-height:1.55}
button{background:#c0392b;color:#fff;border:none;border-radius:7px;padding:11px 18px;font-size:14px;cursor:pointer}
button.ghost{background:transparent;border:1px solid #555;color:#ddd}
button:disabled{opacity:.5}
.row{display:flex;gap:8px;margin-top:10px;align-items:center;flex-wrap:wrap}
.msg{font-size:12.5px;color:#888;min-height:16px}
.ann{background:linear-gradient(180deg,#2a2113,#181410);border:1px solid #7a5c1f;border-radius:8px;
  padding:10px 12px;margin-bottom:8px}
.ann .t{font-size:11px;color:#e8c46a;letter-spacing:1px;margin-bottom:4px}
.ann .b{font-size:13px;line-height:1.6;color:#f1e2b6;white-space:pre-wrap;word-break:break-word}
.item{background:#141416;border:1px solid #232327;border-radius:8px;padding:9px 11px;margin-bottom:7px}
.item .h{display:flex;justify-content:space-between;gap:8px;font-size:11px;color:#7d7d81;margin-bottom:3px}
.item .n{color:#9fe6a0;font-size:12px}
.item .b{font-size:13px;line-height:1.55;white-space:pre-wrap;word-break:break-word}
.del{border:1px solid #7a2a24;color:#e06a5e;border-radius:4px;padding:1px 6px;font-size:11px;
  cursor:pointer;background:none}
.empty{color:#5d5d61;font-size:12.5px;padding:8px 0}
.on{color:#9fe6a0}
</style></head><body><div class="wrap">
<h1>POO-COOP 后台</h1>
<div class="sub">输一次官方密钥，就能发公告、删留言 —— 不用改任何文件</div>

<div class="card">
  <h2>官方密钥</h2>
  <input id="key" type="password" placeholder="WALL_ADMIN_KEY">
  <div class="row"><button id="save">保存密钥</button><span class="msg" id="keyMsg"></span></div>
</div>

<div class="card">
  <h2>发公告（玩家一打开网址就直接弹窗，主菜单也有公告栏；不会混进建议列表）</h2>
  <textarea id="annText" maxlength="200" placeholder="比如：今晚 8 点开黑，房间码 XXXX"></textarea>
  <div class="row"><button id="sendAnn">发布公告</button><span class="msg" id="annMsg"></span></div>
</div>

<div class="card">
  <h2>当前公告</h2>
  <div id="annList"><div class="empty">读取中…</div></div>
</div>

<div class="card">
  <h2>最新留言</h2>
  <div id="msgList"><div class="empty">读取中…</div></div>
  <div class="row"><button class="ghost" id="reload">刷新</button><span class="msg" id="listMsg"></span></div>
</div>
</div>
<script>
var K = localStorage.getItem('wallAdmin') || '';
var keyEl = document.getElementById('key');
if (K) { keyEl.value = K; document.getElementById('keyMsg').textContent = '已保存'; document.getElementById('keyMsg').className = 'msg on'; }
function key() { return localStorage.getItem('wallAdmin') || ''; }
function esc(t) { return String(t == null ? '' : t); }
function tm(ts) { var d = new Date(ts || Date.now()); var p = function (n) { return ('0' + n).slice(-2); }; return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()); }
document.getElementById('save').onclick = function () {
  var v = keyEl.value.trim();
  localStorage.setItem('wallAdmin', v);
  var m = document.getElementById('keyMsg'); m.textContent = v ? '已保存' : '已清空';
  m.className = 'msg' + (v ? ' on' : '');
  load();
};
function load() {
  fetch('/api/wall', { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (j) {
    var al = document.getElementById('annList'), ml = document.getElementById('msgList');
    al.innerHTML = ''; ml.innerHTML = '';
    if (!j.ann || !j.ann.length) { al.innerHTML = '<div class="empty">还没有公告</div>'; }
    (j.ann || []).forEach(function (a) {
      var d = document.createElement('div'); d.className = 'ann';
      var t = document.createElement('div'); t.className = 't'; t.textContent = '公告 · ' + tm(a.ts);
      var b = document.createElement('div'); b.className = 'b'; b.textContent = a.text;
      if (key()) {
        var ad = document.createElement('button'); ad.className = 'del'; ad.textContent = '删除';
        ad.onclick = function () { if (!confirm('删掉这条公告？')) return; post('/api/wall/del', { id: a.id, key: key() }, load); };
        t.appendChild(document.createTextNode(' ')); t.appendChild(ad);
      }
      d.appendChild(t); d.appendChild(b); al.appendChild(d);
    });
    if (!j.msgs || !j.msgs.length) { ml.innerHTML = '<div class="empty">还没有留言</div>'; }
    (j.msgs || []).forEach(function (m) {
      var d = document.createElement('div'); d.className = 'item';
      var h = document.createElement('div'); h.className = 'h';
      var n = document.createElement('span'); n.className = 'n'; n.textContent = m.nick + (m.official ? ' [官方]' : '');
      var right = document.createElement('span');
      right.appendChild(document.createTextNode(tm(m.ts) + ' '));
      if (key()) {
        var del = document.createElement('button'); del.className = 'del'; del.textContent = '删除';
        del.onclick = function () { if (!confirm('删掉这条？')) return; post('/api/wall/del', { id: m.id, key: key() }, load); };
        right.appendChild(del);
      }
      h.appendChild(n); h.appendChild(right);
      var b = document.createElement('div'); b.className = 'b'; b.textContent = m.text;
      d.appendChild(h); d.appendChild(b); ml.appendChild(d);
    });
  }).catch(function (e) { document.getElementById('listMsg').textContent = '读取失败：' + e.message; });
}
function post(url, body, cb) {
  return fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    .then(function (r) { return r.json(); }).then(function (j) {
      if (!j.ok) throw new Error(j.err || '失败');
      if (cb) cb();
      return j;
    });
}
document.getElementById('sendAnn').onclick = function () {
  var el = document.getElementById('annText'), out = document.getElementById('annMsg');
  var text = el.value.trim();
  if (!key()) { out.textContent = '先在上面保存官方密钥'; return; }
  if (!text) { out.textContent = '公告内容不能为空'; return; }
  var btn = this; btn.disabled = true;
  post('/api/wall/post', { nick: '官方', text: text, key: key(), ann: true })
    .then(function () { el.value = ''; out.textContent = '已发布，玩家打开网址就会直接弹出'; out.className = 'msg on'; load(); })
    .catch(function (e) { out.textContent = '失败：' + e.message; out.className = 'msg'; })
    .then(function () { btn.disabled = false; });
};
document.getElementById('reload').onclick = load;
load();
</script></body></html>`;
}
function handleWall(req, res) {
  const u = req.url.split('?')[0];
  ensureWall();
  if (u === '/api/wall' && req.method === 'GET') {
    sendJson(res, 200, {
      ok: true, adminName: WALL_ADMIN_NAME,
      ann: DB.wall.ann.slice(-6),
      msgs: DB.wall.msgs.filter(m => m && !m.official).slice(-120).reverse()
    });
    return;
  }
  if (u === '/api/wall/post' && req.method === 'POST') {
    readJsonBody(req, b => {
      if (!b) return sendJson(res, 400, { ok: false, err: '数据格式不对' });
      const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '?';
      const now = Date.now();
      if (now - (wallIpLast.get(ip) || 0) < 5000) return sendJson(res, 429, { ok: false, err: '发太快了，歇 5 秒' });
      const text = wallClean(b.text, 200);
      if (text.length < 1) return sendJson(res, 400, { ok: false, err: '写点东西再发' });
      const admin = wallIsAdmin(b.key);
      const nick = wallClean(b.nick, 12) || (admin ? WALL_ADMIN_NAME : '匿名幸存者');
      const m = {
        id: now.toString(36) + Math.random().toString(36).slice(2, 6),
        nick, text, ts: now, official: admin
      };
      if (admin && b.ann) {
        /* 3.86：公告只进公告区（打开网址直接弹窗 + 主菜单公告栏），不再混进建议留言里 */
        DB.wall.ann.push({ id: m.id, text, ts: now });
        if (DB.wall.ann.length > 6) DB.wall.ann = DB.wall.ann.slice(-6);
      } else {
        DB.wall.msgs.push(m);
        if (DB.wall.msgs.length > 300) DB.wall.msgs = DB.wall.msgs.slice(-300);
      }
      wallIpLast.set(ip, now);
      saveDB();
      sendJson(res, 200, { ok: true, msg: m });
    });
    return;
  }
  if (u === '/api/wall/del' && req.method === 'POST') {
    readJsonBody(req, b => {
      if (!b) return sendJson(res, 400, { ok: false, err: '数据格式不对' });
      if (!wallIsAdmin(b.key)) return sendJson(res, 403, { ok: false, err: '只有官方能删' });
      const id = String(b.id || '');
      DB.wall.msgs = DB.wall.msgs.filter(m => m.id !== id);
      DB.wall.ann = DB.wall.ann.filter(a => a.id !== id);
      saveDB();
      sendJson(res, 200, { ok: true });
    });
    return;
  }
  sendJson(res, 404, { ok: false, err: '没有这个接口' });
}
function hashPass(pass, salt) {
  return crypto.createHash('sha256').update(String(salt) + '|' + String(pass)).digest('hex');
}
function lowKey(n) { return String(n || '').trim().toLowerCase(); }
const userSockets = new Map();   /* 用户名(小写) -> Set(ws) */
const sockPlayer = new Map();    /* ws -> playerId */
const roomOwner = new Map();     /* 房间码 -> 用户名(小写) */
function sendWs(ws, o) { try { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(o)); } catch (e) {} }
function onlineRoomOf(key) {
  const socks = userSockets.get(key);
  if (!socks || !socks.size) return { online: false, room: null };
  let room = null;
  for (const s of socks) {
    const pid = sockPlayer.get(s);
    const p = pid && players.get(pid);
    if (p && p.room) { room = p.room; break; }
  }
  return { online: true, room: room };
}
function friendInfo(key) {
  const u = DB.users[key];
  if (!u) return null;
  const st = onlineRoomOf(key);
  return { name: u.name, online: st.online, room: st.room };
}
/* 房间状态变了：通知好友刷新列表，不然对面一直显示“在房 XXX”点不进去 */
function notifyFriends(key) {
  if (!key) return;
  const u = DB.users[key];
  if (!u || !u.friends) return;
  for (const f of u.friends) {
    const socks = userSockets.get(f);
    if (socks) for (const s of socks) sendWs(s, { type: 'socialPing' });
  }
}
function bindUser(ws, id, key) {
  const p = players.get(id);
  if (!p) return;
  if (p.user && userSockets.get(p.user)) {
    userSockets.get(p.user).delete(ws);
  }
  p.user = key;
  if (DB.users[key]) p.name = DB.users[key].name;
  sockPlayer.set(ws, id);
  if (!userSockets.has(key)) userSockets.set(key, new Set());
  userSockets.get(key).add(ws);
}
function dropUserSocket(ws) {
  sockPlayer.delete(ws);
  for (const [k, set] of userSockets) {
    if (set.delete(ws) && set.size === 0) userSockets.delete(k);
  }
}

// rooms: 房间码 -> Set(玩家id)；players: 玩家id -> {name, room, ws, host, lastState}
const rooms = new Map();
const players = new Map();
/* 3.88 房间元信息：房主掉线后给 45 秒宽限，期间拿着 hostKey 重连回来房间继续用 */
const roomMeta = new Map();     /* code -> { hostKey, hostId, graceTimer, graceUntil } */
const HOST_GRACE_MS = 45000;

function dissolveRoom(code, reason) {
  const meta = roomMeta.get(code);
  if (meta && meta.graceTimer) { clearTimeout(meta.graceTimer); meta.graceTimer = null; }
  const set = rooms.get(code);
  if (set) {
    for (const pid of [...set]) {
      const p = players.get(pid);
      if (!p) continue;
      p.room = null; p.host = false; p.lastState = null;
      sendWs(p.ws, { type: 'closed', msg: reason || '房主解散了房间' });
    }
  }
  rooms.delete(code); roomMeta.delete(code); roomOwner.delete(code);
}
/* 玩家自己主动换房/退房前，先把旧房关系清干净（不留下幽灵成员） */
function leaveOldRoom(id) {
  const me = players.get(id);
  if (!me || !me.room) return;
  const code = me.room, set = rooms.get(code);
  const meta = roomMeta.get(code);
  me.room = null; me.lastState = null;
  if (!set) { me.host = false; return; }
  set.delete(id);
  if (me.host && meta && meta.hostId === id) {
    me.host = false;
    if (set.size > 0) {
      /* 房主主动换房：宽限 8 秒等他可能回来，否则解散 */
      meta.hostId = null; meta.graceUntil = Date.now() + 8000;
      roomBroadcast(code, { type: 'hostGone', id, wait: 8 }, null);
      if (meta.graceTimer) clearTimeout(meta.graceTimer);
      meta.graceTimer = setTimeout(() => {
        meta.graceTimer = null;
        if (meta.hostId) return;
        dissolveRoom(code, '房主离开了，房间解散');
      }, 8000);
    } else dissolveRoom(code, null);
  } else {
    me.host = false;
    roomBroadcast(code, { type: 'leave', id }, null);
    if (set.size === 0 && !(meta && meta.graceTimer)) { rooms.delete(code); roomMeta.delete(code); roomOwner.delete(code); }
  }
}

function makeCode() {
  // 6 位大写字母数字，去掉易混的 0/O/1/I
  const chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let c = '';
  for (let i = 0; i < 6; i++) c += chars[Math.floor(Math.random() * chars.length)];
  return c;
}

function inRoom(roomCode) {
  return rooms.get(roomCode) || new Set();
}

/* 服务器主动心跳：30 秒没反应的死连接直接掐掉，免得幽灵队友占着房间 */
const hbTimer = setInterval(() => {
  wss.clients.forEach(ws => {
    if (ws.isAlive === false) { try { ws.terminate(); } catch (e) {} return; }
    ws.isAlive = false;
    try { ws.ping(); } catch (e) {}
  });
}, 25000);
wss.on('close', () => clearInterval(hbTimer));

wss.on('connection', (ws) => {
  const id = Math.random().toString(36).slice(2, 8);
  players.set(id, { name: '玩家' + id, room: null, ws, user: null });
  sockPlayer.set(ws, id);
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch (e) { return; }

    /* ================= 账号 / 好友 ================= */
    const me0 = players.get(id);
    const bad = (m) => sendWs(ws, { type: 'error', msg: m });

    if (msg.type === 'ping') {
      sendWs(ws, { type: 'pong', t: msg.t, s: Date.now() });
      return;
    }
    if (msg.type === 'leaveRoom') {
      /* 主动点“离开房间”：房主离开直接解散（不用等宽限），客人离开立刻广播 leave */
      if (me0 && me0.host && me0.room) dissolveRoom(me0.room, '房主解散了房间');
      else leaveOldRoom(id);
      notifyFriends(me0 ? me0.user : null);
      return;
    }
    if (msg.type === 'register') {
      const raw = String(msg.name || '').trim();
      const key = lowKey(raw);
      const pass = String(msg.pass || '');
      if (raw.length < 2 || raw.length > 12) return bad('昵称 2-12 个字');
      if (pass.length < 3) return bad('密码至少 3 位');
      if (DB.users[key]) return bad('「' + raw + '」被注册了，直接登录就行');
      const salt = crypto.randomBytes(8).toString('hex');
      const token = crypto.randomBytes(16).toString('hex');
      DB.users[key] = { name: raw, salt, hash: hashPass(pass, salt), friends: [], reqIn: [], token, created: Date.now() };
      saveDB();
      bindUser(ws, id, key);
      sendWs(ws, { type: 'authed', name: raw, token, guest: false });
      console.log('[账号] 注册', raw, '共', Object.keys(DB.users).length, '个');
      return;
    }

    if (msg.type === 'login') {
      const key = lowKey(msg.name);
      const u = DB.users[key];
      if (!u) return bad('没有这个账号，先点注册');
      if (u.hash !== hashPass(String(msg.pass || ''), u.salt)) return bad('密码不对');
      u.token = crypto.randomBytes(16).toString('hex');
      saveDB();
      bindUser(ws, id, key);
      sendWs(ws, { type: 'authed', name: u.name, token: u.token, guest: false });
      return;
    }

    if (msg.type === 'resume') {
      const tk = String(msg.token || '');
      if (!tk) return;
      const key = Object.keys(DB.users).find(k => DB.users[k].token === tk);
      if (!key) return sendWs(ws, { type: 'authed', name: '', guest: true, expired: true });
      bindUser(ws, id, key);
      sendWs(ws, { type: 'authed', name: DB.users[key].name, token: tk, guest: false });
      return;
    }

    if (msg.type === 'guest') {
      const nm = String(msg.name || '').trim().slice(0, 12) || '机长';
      if (me0) me0.name = nm;
      sendWs(ws, { type: 'authed', name: nm, guest: true });
      return;
    }

    if (msg.type === 'logout') {
      if (me0 && me0.user) {
        const u = DB.users[me0.user];
        if (u) u.token = '';
        saveDB();
        dropUserSocket(ws);
        me0.user = null;
      }
      sendWs(ws, { type: 'authed', name: '', guest: true });
      return;
    }

    if (msg.type === 'social') {
      if (!me0 || !me0.user || !DB.users[me0.user]) return;
      const u = DB.users[me0.user];
      const list = (u.friends || []).map(friendInfo).filter(Boolean);
      const reqs = (u.reqIn || []).map(k => (DB.users[k] ? DB.users[k].name : null)).filter(Boolean);
      const invs = (u.invites || []).map(x => ({ from: DB.users[x.from] ? DB.users[x.from].name : x.from, code: x.code }));
      const notices = (u.notices || []).map(x => ({ type: x.type, from: DB.users[x.from] ? DB.users[x.from].name : x.from }));
      sendWs(ws, { type: 'social', me: u.name, friends: list, requests: reqs, invites: invs, notices });
      return;
    }

    if (msg.type === 'friendAdd') {
      if (!me0 || !me0.user) return bad('先登录账号才能加好友');
      const tk = lowKey(msg.name);
      const tu = DB.users[tk];
      if (!tu) return bad('没有叫「' + String(msg.name || '').trim() + '」的账号');
      if (tk === me0.user) return bad('不能加自己');
      const me = DB.users[me0.user];
      if (!me.friends) me.friends = [];
      if (me.friends.indexOf(tk) >= 0) return bad('你们已经是好友了');
      if (!tu.reqIn) tu.reqIn = [];
      if (tu.reqIn.indexOf(me0.user) >= 0) return bad('请求已经发过了，等他同意');
      tu.reqIn.push(me0.user);
      saveDB();
      sendWs(ws, { type: 'ok', msg: '好友请求已发给 ' + tu.name + '，等他同意' });
      /* 在线就当场弹通知（红点） */
      const socks = userSockets.get(tk);
      if (socks) socks.forEach(s => sendWs(s, { type: 'friendAsk', from: me.name }));
      return;
    }

    if (msg.type === 'friendAccept') {
      if (!me0 || !me0.user) return bad('先登录');
      const tk = lowKey(msg.name);
      const tu = DB.users[tk];
      const me = DB.users[me0.user];
      if (!tu || !me) return bad('没有这个账号');
      if (!me.reqIn || me.reqIn.indexOf(tk) < 0) return bad('没有这个人的请求');
      me.reqIn = me.reqIn.filter(k => k !== tk);
      if (!me.friends) me.friends = [];
      if (!tu.friends) tu.friends = [];
      if (me.friends.indexOf(tk) < 0) me.friends.push(tk);
      if (tu.friends.indexOf(me0.user) < 0) tu.friends.push(me0.user);
      saveDB();
      sendWs(ws, { type: 'ok', msg: '已同意 ' + tu.name + '，现在是好友了' });
      const socks = userSockets.get(tk);
      if (socks) socks.forEach(s => sendWs(s, { type: 'friendAccepted', by: me.name }));
      return;
    }

    if (msg.type === 'friendReject') {
      if (!me0 || !me0.user) return bad('先登录');
      const tk = lowKey(msg.name);
      const me = DB.users[me0.user];
      if (!me) return bad('先登录');
      if (me.reqIn) me.reqIn = me.reqIn.filter(k => k !== tk);
      const other = DB.users[tk];
      if (other) {
        if (!other.notices) other.notices = [];
        other.notices.push({ type: 'reject', from: me0.user, ts: Date.now() });
        if (other.notices.length > 10) other.notices = other.notices.slice(-10);
      }
      saveDB();
      sendWs(ws, { type: 'ok', msg: '已拒绝' });
      const socks = userSockets.get(tk);
      if (socks) socks.forEach(s => sendWs(s, { type: 'friendRejected', by: me.name }));
      return;
    }

    if (msg.type === 'search') {
      if (!me0 || !me0.user) return bad('先登录账号');
      const q = lowKey(msg.q);
      if (q.length < 1) return bad('写点名字再搜');
      const me = DB.users[me0.user];
      const out = [];
      for (const k of Object.keys(DB.users)) {
        if (k === me0.user) continue;
        const u = DB.users[k];
        if (lowKey(u.name).indexOf(q) < 0) continue;
        const st = onlineRoomOf(k);
        out.push({
          name: u.name,
          online: st.online,
          room: st.room,
          isFriend: (me.friends || []).indexOf(k) >= 0,
          pending: (me.reqOut || []).indexOf(k) >= 0 || (u.reqIn || []).indexOf(me0.user) >= 0
        });
        if (out.length >= 20) break;
      }
      sendWs(ws, { type: 'searchResult', q: msg.q, list: out });
      return;
    }

    if (msg.type === 'invite') {
      if (!me0 || !me0.user) return bad('先登录账号才能邀人');
      /* 发邀请的连接是"账号连接"，房间可能挂在另一条连接上，所以用前端传的房码核对 */
      const code = String(msg.code || '').trim().toUpperCase() || me0.room;
      if (!code || !rooms.has(code)) return bad('先建房或进个房再邀请');
      const inIt = [...inRoom(code)].some(pid => { const q = players.get(pid); return q && q.user === me0.user; });
      if (!inIt) return bad('你不在这房间里，先建房或进房');
      if (!me0.room) me0.room = code;   /* 记一下，方便日志 */
      const tk = lowKey(msg.name);
      const tu = DB.users[tk];
      if (!tu) return bad('没有这个账号');
      if (tk === me0.user) return bad('不能邀自己');
      /* 只邀好友 */
      const me = DB.users[me0.user];
      if ((me.friends || []).indexOf(tk) < 0) return bad('先加好友再邀请');
      if (!tu.invites) tu.invites = [];
      tu.invites = tu.invites.filter(x => x.from !== me0.user);
      tu.invites.push({ from: me0.user, code: code, ts: Date.now() });
      if (tu.invites.length > 8) tu.invites = tu.invites.slice(-8);
      saveDB();
      sendWs(ws, { type: 'ok', msg: '已邀请 ' + tu.name + ' 来房间 ' + code });
      const socks = userSockets.get(tk);
      if (socks) socks.forEach(s => sendWs(s, { type: 'invite', from: me.name, code: code }));
      return;
    }

    if (msg.type === 'inviteDel') {
      if (!me0 || !me0.user) return;
      const u = DB.users[me0.user];
      if (u && u.invites) {
        const fk = lowKey(msg.from);
        u.invites = u.invites.filter(x => x.from !== fk && (DB.users[x.from] ? DB.users[x.from].name !== msg.from : true));
        saveDB();
      }
      return;
    }

    if (msg.type === 'noticeClear') {
      if (!me0 || !me0.user) return;
      const u = DB.users[me0.user];
      if (u) { u.notices = []; saveDB(); }
      sendWs(ws, { type: 'social' , me: u ? u.name : '' });
      return;
    }

    if (msg.type === 'friendDel') {
      if (!me0 || !me0.user) return bad('先登录');
      const tk = lowKey(msg.name);
      const a = DB.users[me0.user];
      if (a && a.friends) a.friends = a.friends.filter(k => k !== tk);
      const b = DB.users[tk];
      if (b && b.friends) b.friends = b.friends.filter(k => k !== me0.user);
      saveDB();
      sendWs(ws, { type: 'ok', msg: '已删掉好友' });
      return;
    }

    if (msg.type === 'friendRoom') {
      if (!me0 || !me0.user) return bad('先登录');
      const tk = lowKey(msg.name);
      const u = DB.users[tk];
      if (!u) return bad('没有这个账号');
      const a = DB.users[me0.user];
      if (!a.friends || a.friends.indexOf(tk) < 0) return bad('还不是好友，先在下面加一下');
      const st = onlineRoomOf(tk);
      if (!st.online) return bad(u.name + ' 不在线');
      if (!st.room) return bad(u.name + ' 在线，但还没开房');
      sendWs(ws, { type: 'friendRoom', name: u.name, code: st.room });
      return;
    }

    // 创建房间：生成房间码（支持前端自定义码），房主为 host（主机权威）
    if (msg.type === 'create') {
      let code = String(msg.code || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (code.length >= 4 && code.length <= 6 && !rooms.has(code)) {
        // 自定义码可用
      } else if (code && rooms.has(code)) {
        ws.send(JSON.stringify({ type: 'error', msg: '房间码 ' + code + ' 已经有人用了，换一个' }));
        return;
      } else {
        code = makeCode();
        let guard = 0;
        while (rooms.has(code) && guard++ < 50) code = makeCode();
      }
      leaveOldRoom(id);
      rooms.set(code, new Set([id]));
      players.get(id).room = code;
      players.get(id).host = true;
      players.get(id).lastState = null;
      const hostKey = crypto.randomBytes(8).toString('hex');
      roomMeta.set(code, { hostKey, hostId: id, graceTimer: null, graceUntil: 0 });

      if (msg.name) players.get(id).name = msg.name;
      roomOwner.set(code, players.get(id).user || null);
      ws.send(JSON.stringify({ type: 'created', code, id, role: 'host', hostKey }));
      notifyFriends(players.get(id).user);
      return;
    }

    // 3.88 房主断线重连：凭 hostKey 在宽限期内拿回房间，客人端不用重新进房
    if (msg.type === 'resumeHost') {
      const code = String(msg.code || '').trim().toUpperCase();
      const meta = roomMeta.get(code), set = rooms.get(code);
      if (!meta || !set || !meta.hostKey || String(msg.hostKey || '') !== meta.hostKey) {
        sendWs(ws, { type: 'hostResumeFail', code, msg: '房间已解散或房间码不对' });
        return;
      }
      if (meta.graceTimer) { clearTimeout(meta.graceTimer); meta.graceTimer = null; }
      leaveOldRoom(id);
      const me = players.get(id);
      me.room = code; me.host = true; me.lastState = null;
      if (msg.name) me.name = msg.name;
      /* 把之前那个掉线房主留下的旧连接记录清掉，避免名单里两个房主 */
      if (meta.hostId && meta.hostId !== id) {
        const oldP = players.get(meta.hostId);
        if (oldP && oldP.room === code) set.delete(meta.hostId);
      }
      set.add(id); meta.hostId = id; meta.graceUntil = 0;
      const members = [...set].filter(pid => pid !== id).map(pid => {
        const p = players.get(pid);
        return { id: pid, name: p ? p.name : '玩家' };
      });
      sendWs(ws, { type: 'hostResumed', code, id, role: 'host', members });
      /* 告诉房间里所有人：房主回来了（带新 id，客户端把旧房主替换掉） */
      roomBroadcast(code, { type: 'hostBack', id, name: me.name, members }, ws);
      /* 把房间里客人的最新状态补发给房主，重连后立刻看到队友在哪 */
      for (const pid of set) {
        if (pid === id) continue;
        const p = players.get(pid);
        if (p && p.lastState) sendWs(ws, p.lastState);
      }
      notifyFriends(me.user);
      return;
    }

    // 加入房间：客人为 guest
    if (msg.type === 'join') {
      const code = String(msg.code || '').trim().toUpperCase();
      if (!rooms.has(code)) {
        ws.send(JSON.stringify({ type: 'error', msg: '房间码不存在' }));
        return;
      }
      leaveOldRoom(id);
      const pj = players.get(id);
      pj.room = code; pj.host = false; pj.lastState = null;
      if (msg.name) pj.name = msg.name;
      if (pj.user && DB.users[pj.user]) pj.name = DB.users[pj.user].name;
      inRoom(code).add(id);
      const rejoin = !!msg.rejoin;
      const meta = roomMeta.get(code);
      /* 把房间里现有成员一次性回传给新客人，名单秒显 */
      const members = [...inRoom(code)].filter(p => p !== id).map(pid => {
        const p = players.get(pid);
        return { id: pid, name: p ? p.name : '玩家' };
      });
      ws.send(JSON.stringify({ type: 'joined', code, id, role: 'guest', members, rejoin, hostOn: !!(meta && meta.hostId) }));
      /* 新来的（或重连回来的）客人：把现有成员的最新状态补发一份，不用等下一帧 */
      for (const pid of inRoom(code)) {
        if (pid === id) continue;
        const p = players.get(pid);
        if (p && p.lastState) sendWs(ws, p.lastState);
      }
      notifyFriends(pj.user);
      // 房间内其他人知道有新人进来（不发给自己）
      roomBroadcast(code, { type: 'join', id, name: pj.name, rejoin }, ws);
      return;
    }

    // 上报自己最新状态 → 房间内广播给其他人（不发回给自己）
    if (msg.type === 'state') {
      const me = players.get(id);
      if (!me || !me.room) return;
      /* 除 type 外全部字段原样转发（角色 ch、武器 wpn、举盾 sh 等都要过去，
         否则队友颜色/盾牌/后坐力状态永远不同步） */
      const out = Object.assign({}, msg, { type: 'sync', id });
      delete out.code;
      me.lastState = out;                 /* 3.88：留一份最新状态，新进房/重连的人立刻能看见 */
      roomBroadcast(me.room, out, ws);
      return;
    }

    // 其他消息（如 hit 命中上报）：转发给房间内其他人，不发给自己，并附发送者 id
    const me2 = players.get(id);
    if (me2 && me2.room) roomBroadcast(me2.room, { ...msg, _from: id }, ws);
  });

  ws.on('close', () => {
    const me = players.get(id);

    if (me && me.room) {
      const code = me.room, set = rooms.get(code), meta = roomMeta.get(code);
      if (set) set.delete(id);
      me.lastState = null;
      if (me.host) {
        /* 3.88：房主断线不再立刻解散——给 45 秒宽限，房主带着 hostKey 重连回来房间原样继续；
           超时没回来才真的解散（通知还在房间里的客人） */
        if (set && set.size > 0 && meta) {
          meta.hostId = null; meta.graceUntil = Date.now() + HOST_GRACE_MS;
          roomBroadcast(code, { type: 'hostGone', id, wait: Math.round(HOST_GRACE_MS / 1000) }, null);
          if (meta.graceTimer) clearTimeout(meta.graceTimer);
          meta.graceTimer = setTimeout(() => {
            meta.graceTimer = null;
            if (meta.hostId) return;
            dissolveRoom(code, '房主掉线太久，房间解散了');
          }, HOST_GRACE_MS);
        } else {
          dissolveRoom(code, null);
        }
      } else {
        roomBroadcast(code, { type: 'leave', id }, null);
        // 房间空了就把码回收（房主宽限期内不算空）
        if (set && set.size === 0 && !(meta && meta.graceTimer)) { rooms.delete(code); roomMeta.delete(code); roomOwner.delete(code); }
        if (set && set.size === 0 && meta && meta.graceTimer && !meta.hostId) dissolveRoom(code, null);
      }
    }
    dropUserSocket(ws);
    if (me) notifyFriends(me.user);
    players.delete(id);
  });
});

// 只往同一个房间里的其他人转发，senderWs 不收回
function roomBroadcast(roomCode, msg, senderWs) {
  const data = JSON.stringify(msg || {});
  const droppable = msg && (msg.type === 'sync' || msg.type === 'zstate' || msg.type === 'state' || msg.type === 'vaudio');
  inRoom(roomCode).forEach((pid) => {
    const p = players.get(pid);
    if (!p || p.ws === senderWs || p.ws.readyState !== WebSocket.OPEN) return;
    /* 3.88：对方彻底卡住时丢掉高频包（位置/丧尸/语音），别把服务器内存堆爆 */
    if (droppable && p.ws.bufferedAmount > 400 * 1024) return;
    p.ws.send(data);
  });
}

(async function boot() {
  if (USE_GIST) {
    try {
      const raw = await gistLoad();
      if (raw) {
        const j = JSON.parse(raw);
        if (j && j.users) { DB = j; console.log('[账号] 已从 GitHub gist 取回', Object.keys(DB.users).length, '个账号'); }
      }
    } catch (e) {
      console.log('[账号] gist 读取失败，先用本地文件:', e.message);
    }
  }
  if (USE_KV) {
    try {
      const raw = await kvGet(KV_KEY);
      if (raw) {
        const j = JSON.parse(raw);
        if (j && j.users) { DB = j; console.log('[账号] 已从云端取回', Object.keys(DB.users).length, '个账号'); }
      } else {
        console.log('[账号] 云端还是空的，等第一次注册写上去');
      }
    } catch (e) {
      console.log('[账号] 云端读失败，先用本地文件:', e.message);
    }
  }
  server.listen(PORT, () => {
    console.log('联机服务器已启动, 端口:', PORT, '版本:', SERVER_VERSION);
    console.log('[账号] 存储:', USE_KV ? 'Upstash 云端' : (USE_GIST ? 'GitHub gist 云端' : ACC_FILE), '用户数:', Object.keys(DB.users).length);
  });
})();
