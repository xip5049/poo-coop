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
const SERVER_VERSION = "index79";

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
  if (req.url === '/version') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ version: SERVER_VERSION, ok: true }));
    return;
  }
  if (req.url === '/' || req.url === '/index.html') {
    fs.readFile(path.join(__dirname, 'index.html'), (err, data) => {
      if (err) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('index.html 没找到');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'X-Poo-Version': SERVER_VERSION });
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
let DB = { users: {} };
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

// rooms: 房间码 -> Set(玩家id)；players: 玩家id -> {name, room, ws}
const rooms = new Map();
const players = new Map();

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

wss.on('connection', (ws) => {
  const id = Math.random().toString(36).slice(2, 8);
  players.set(id, { name: '玩家' + id, room: null, ws, user: null });
  sockPlayer.set(ws, id);

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch (e) { return; }

    /* ================= 账号 / 好友 ================= */
    const me0 = players.get(id);
    const bad = (m) => sendWs(ws, { type: 'error', msg: m });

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
      sendWs(ws, { type: 'social', me: u.name, friends: list, requests: reqs, invites: invs });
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
      rooms.set(code, new Set([id]));
      players.get(id).room = code;
      if (msg.name) players.get(id).name = msg.name;
      roomOwner.set(code, players.get(id).user || null);
      ws.send(JSON.stringify({ type: 'created', code, id, role: 'host' }));
      return;
    }

    // 加入房间：客人为 guest
    if (msg.type === 'join') {
      const code = String(msg.code || '').trim().toUpperCase();
      if (!rooms.has(code)) {
        ws.send(JSON.stringify({ type: 'error', msg: '房间码不存在' }));
        return;
      }
      players.get(id).room = code;
      if (msg.name) players.get(id).name = msg.name;
      if (players.get(id).user && DB.users[players.get(id).user]) players.get(id).name = DB.users[players.get(id).user].name;
      inRoom(code).add(id);
      /* 把房间里现有成员一次性回传给新客人，名单秒显 */
      const members = [...inRoom(code)].filter(p => p !== id).map(pid => {
        const p = players.get(pid);
        return { id: pid, name: p ? p.name : '玩家' };
      });
      ws.send(JSON.stringify({ type: 'joined', code, id, role: 'guest', members }));
      // 房间内其他人知道有新人进来（不发给自己）
      roomBroadcast(code, { type: 'join', id, name: msg.name }, ws);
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
      inRoom(me.room).delete(id);
      roomBroadcast(me.room, { type: 'leave', id }, me.ws);
      // 房间空了就把码回收，自定义码下次还能用
      if (inRoom(me.room).size === 0) { rooms.delete(me.room); roomOwner.delete(me.room); }
    }
    dropUserSocket(ws);
    players.delete(id);
  });
});

// 只往同一个房间里的其他人转发，senderWs 不收回
function roomBroadcast(roomCode, msg, senderWs) {
  const data = JSON.stringify(msg);
  inRoom(roomCode).forEach((pid) => {
    const p = players.get(pid);
    if (p && p.ws !== senderWs && p.ws.readyState === WebSocket.OPEN) p.ws.send(data);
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
