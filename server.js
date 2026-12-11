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
const SERVER_VERSION = "index70";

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
  players.set(id, { name: '玩家' + id, room: null, ws });

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch (e) { return; }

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
      if (inRoom(me.room).size === 0) rooms.delete(me.room);
    }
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

server.listen(PORT, () => {
  console.log('联机服务器已启动, 端口:', PORT, '版本:', SERVER_VERSION);
});
