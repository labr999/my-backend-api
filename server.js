const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const iconv = require('iconv-lite');
const { Server } = require('socket.io');
const { chromium } = require('playwright');
const zlib = require('zlib');
const crypto = require('crypto');

const APP_VERSION = '2.9.57';
const DISPLAY_VERSION = 'V2.9.57';

// 繁簡轉換對照表（涵蓋象棋大師、棋手名、棋規術語與常見字）
const T2S_MAP = {
  '許': '许', '銀': '银', '川': '川', '呂': '吕', '欽': '钦', '胡': '胡', '榮': '荣', '華': '华',
  '柳': '柳', '大': '大', '曹': '曹', '岩': '岩', '磊': '磊', '趙': '赵', '國': '国', '鑫': '鑫',
  '陶': '陶', '漢': '汉', '明': '明', '葛': '葛', '振': '振', '衣': '衣', '謝': '谢', '靖': '靖',
  '奕': '奕', '帆': '帆', '劉': '刘', '安': '安', '生': '生', '吳': '吴', '貴': '贵', '臨': '临',
  '李': '李', '思': '思', '誼': '谊', '孟': '孟', '繁': '繁', '睿': '睿', '馮': '冯', '家': '家',
  '俊': '俊', '賴': '赖', '理': '理', '楊': '杨', '官': '官', '璘': '璘', '王': '王', '天': '天',
  '一': '一', '蔣': '蒋', '汪': '汪', '洋': '洋', '鄭': '郑', '惟': '惟', '桐': '桐', '洪': '洪',
  '智': '智', '徐': '徐', '紅': '红', '孫': '孙', '勇': '勇', '征': '征', '廣': '广', '東': '东',
  '黑': '黑', '龍': '龙', '江': '江', '浙': '浙', '湖': '湖', '北': '北', '南': '南', '上': '上',
  '海': '海', '蘇': '苏', '雲': '云', '吉': '吉', '林': '林', '遼': '辽', '寧': '宁', '香': '香',
  '港': '港', '澳': '澳', '門': '门', '臺': '台', '灣': '湾', '師': '师', '特': '特', '級': '级',
  '棋': '棋', '勝': '胜', '負': '负', '和': '和', '車': '车', '馬': '马', '砲': '炮', '將': '将',
  '帥': '帅', '象': '象', '相': '相', '士': '士', '仕': '仕', '卒': '卒', '兵': '兵', '開': '开',
  '局': '局', '進': '进', '退': '退', '平': '平', '張': '张', '陳': '陈', '黃': '黄', '單': '单',
  '盤': '盘', '錄': '录', '範': '范', '陸': '陆', '葉': '叶', '賈': '贾', '閻': '阎'
};

function toSimp(str) {
  if (!str) return '';
  return str.split('').map(c => T2S_MAP[c] || c).join('');
}

function gbkEncodeUrl(str) {
  if (!str) return '';
  const buf = iconv.encode(str, 'gbk');
  return Array.from(buf).map(b => '%' + b.toString(16).toUpperCase().padStart(2, '0')).join('');
}

const DPXQ_BASE = 'http://www.dpxq.com/hldcg/search/';
const MASTER_PLAYERS = [
  ['王天一', '特級大師'], ['許銀川', '特級大師'], ['呂欽', '特級大師'], ['胡榮華', '特級大師'], ['柳大華', '特級大師'],
  ['曹岩磊', '特級大師'], ['趙國榮', '特級大師'], ['趙鑫鑫', '特級大師'], ['陶漢明', '特級大師'], ['葛振衣', '特級大師'],
  ['謝靖', '特級大師'], ['趙奕帆', '大師'], ['劉安生', '大師'], ['吳貴臨', '特級大師'], ['李思誼', '大師'],
  ['孟繁睿', '大師'], ['馮家俊', '大師'], ['賴理', '大師'], ['楊官璘', '特級大師'], ['蔣川', '特級大師'],
  ['汪洋', '特級大師'], ['鄭惟桐', '特級大師'], ['洪智', '特級大師'], ['徐天紅', '特級大師'], ['孫勇征', '特級大師']
].map(([name, title], i) => ({ id: i + 1, name, title }));

// 預設最多 20 頁、100 盤
const MAX_PLAYER_PAGES = Math.max(1, Number(process.env.DPXQ_MAX_PAGES || 20));
const MAX_PLAYER_GAMES = Math.max(1, Number(process.env.DPXQ_MAX_GAMES || 100));
const ROOT = __dirname;
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');
const DB_FILE = process.env.DATA_FILE || path.join(DATA_DIR, 'xiangqi-db.json');
const PORT = Number(process.env.PORT || 3000);

fs.mkdirSync(DATA_DIR, { recursive: true });
function readJson(f, d) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } }
// ---- 永久儲存：有 DATABASE_URL（Neon Postgres）就把整個資料庫存一份到雲端，否則只用本機 JSON ----
// Render 免費方案的檔案會在睡眠／重啟／部署後重置，所以要靠外部資料庫保存。
let pgPool = null, pgReady = false, pgTimer = null, pgDirty = false, pgSaving = false, pgLastSave = null, pgError = '', pgLastHash = '';
if (process.env.DATABASE_URL) {
  try {
    const { Pool } = require('pg');
    pgPool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false }, max: 2, idleTimeoutMillis: 30000 });
    pgPool.on('error', e => { pgError = e.message; console.error('[pg] pool error', e.message); });
  } catch (e) { pgError = e.message; console.error('[pg] 無法載入 pg 套件', e.message); }
}
async function flushPg() {
  pgTimer = null;
  if (!pgPool || !pgReady) return;
  if (pgSaving) { pgTimer = setTimeout(flushPg, 1500); return; }
  pgSaving = true; pgDirty = false;
  try {
    const raw = JSON.stringify(db);
    const hash = crypto.createHash('sha256').update(raw).digest('hex');
    if (hash === pgLastHash) { pgLastSave = new Date().toISOString(); return; }
    const packed = 'gz:' + zlib.gzipSync(raw, { level: 9 }).toString('base64');
    await pgPool.query(
      'INSERT INTO xq_store (id, data, updated_at) VALUES ($1, $2, now()) ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()',
      ['db', packed]);
    pgLastHash = hash;
    pgLastSave = new Date().toISOString(); pgError = '';
  } catch (e) {
    pgDirty = true; pgError = e.message; console.error('[pg] 儲存失敗', e.message);
  } finally {
    pgSaving = false;
    if (pgDirty && !pgTimer) pgTimer = setTimeout(flushPg, 5000);
  }
}
async function loadPg() {
  if (!pgPool) return;
  try {
    await pgPool.query('CREATE TABLE IF NOT EXISTS xq_store (id text PRIMARY KEY, data text NOT NULL, updated_at timestamptz DEFAULT now())');
    const r = await pgPool.query('SELECT data FROM xq_store WHERE id = $1', ['db']);
    if (r.rows.length) {
      const stored = r.rows[0].data;
      const d = JSON.parse(stored.startsWith('gz:') ? zlib.gunzipSync(Buffer.from(stored.slice(3), 'base64')).toString('utf8') : stored);
      db.players = Array.isArray(d.players) ? d.players : [];
      db.games = Array.isArray(d.games) ? d.games : [];
      db.playlists = Array.isArray(d.playlists) ? d.playlists : (db.playlists || []);
      db.videoTags = (d.videoTags && typeof d.videoTags === 'object') ? d.videoTags : (db.videoTags || {});
      db.lineInbox = Array.isArray(d.lineInbox) ? d.lineInbox : (db.lineInbox || []);
      db.lineGroups = (d.lineGroups && typeof d.lineGroups === 'object') ? d.lineGroups : (db.lineGroups || {});
      db.plRemoved = Array.isArray(d.plRemoved) ? d.plRemoved : (db.plRemoved || []);
      db.nextGameId = Number(d.nextGameId) || (db.games.reduce((m, g) => Math.max(m, Number(g.id) || 0), 0) + 1);
      for (const mp of MASTER_PLAYERS) if (!db.players.some(p => p.name === mp.name)) db.players.push({ ...mp });
      console.log(`[pg] 已從雲端資料庫載入 ${db.games.length} 盤、${db.players.length} 位棋手`);
      pgReady = true;
      saveFile();
    } else {
      pgReady = true;
      console.log(`[pg] 雲端資料庫是空的，用本機 ${db.games.length} 盤當初始資料寫入`);
      await flushPg();
    }
  } catch (e) {
    pgError = e.message;
    console.error('[pg] 連不上雲端資料庫，這次只用本機 JSON（不會覆蓋雲端）：', e.message);
  }
}
function saveFile() { const t = DB_FILE + '.tmp'; fs.writeFileSync(t, JSON.stringify(db, null, 2), 'utf8'); fs.renameSync(t, DB_FILE); }
function save() {
  saveFile();
  if (pgPool && pgReady) { pgDirty = true; if (pgTimer) clearTimeout(pgTimer); pgTimer = setTimeout(flushPg, 60000); }
}
async function shutdown(sig) {
  try { if (pgTimer) { clearTimeout(pgTimer); } if (pgDirty) await flushPg(); } catch {}
  process.exit(0);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

let db = readJson(DB_FILE, { players: [], games: [], nextGameId: 1 });
if (!Array.isArray(db.players)) db.players = [];
if (!Array.isArray(db.games)) db.games = [];
if (!Array.isArray(db.playlists)) db.playlists = [];
if (!Array.isArray(db.plRemoved)) db.plRemoved = []; // V2.9.41：使用者刪掉的清單（影片覆盤自動同步不再加回）
if (!db.videoTags || typeof db.videoTags !== 'object' || Array.isArray(db.videoTags)) db.videoTags = {};
db.nextGameId = Number(db.nextGameId) || 1;
if (!Array.isArray(db.lineInbox)) db.lineInbox = [];
if (!db.lineGroups || typeof db.lineGroups !== 'object') db.lineGroups = {};
for (const mp of MASTER_PLAYERS) {
  if (!db.players.some(p => p.name === mp.name)) db.players.push({ ...mp });
}
save();

const app = express();
const server = http.createServer(app);
const io = new Server(server);
app.use(express.json({ limit: '20mb', verify: (req, res, buf) => { if (req.originalUrl && req.originalUrl.startsWith('/api/line/')) req.rawBody = buf; } }));
/* V2.9.42：Render 免費 5 GB 流量用完被停 → 所有回應 gzip 壓縮（網頁約省 75%），靜態 js 快取 1 天、網頁靠 ETag 回 304 */
app.use(require('compression')());
app.use(express.static(path.join(ROOT, 'public'), { etag: true, lastModified: true, setHeaders: (res, p) => { if (/\.js$/.test(p)) res.setHeader('Cache-Control', 'public, max-age=86400'); else res.setHeader('Cache-Control', 'no-cache'); } }));

function ensurePlayer(name, title = '') {
  name = String(name || '').trim();
  if (!name || name === '未知紅方' || name === '未知黑方') return;
  if (!db.players.some(p => p.name === name)) {
    db.players.push({ id: db.players.length + 1, name, title });
  }
}

function norm(g) {
  return {
    id: g.id || db.nextGameId++,
    red: g.red || '未知紅方',
    black: g.black || '未知黑方',
    result: g.result || '未知',
    event: g.event || '',
    year: g.year ? Number(g.year) : null,
    date: g.date || '',
    round: g.round || '',
    place: g.place || '',
    opening: g.opening || classifyOpening(g.tokens || []),
    tokens: Array.isArray(g.tokens) ? g.tokens : [],
    moves: Array.isArray(g.moves) ? g.moves : [],
    exactMoves: Array.isArray(g.exactMoves) ? g.exactMoves : [],
    source: g.source || 'user',
    sourceUrl: g.sourceUrl || '',
    detailUrl: g.detailUrl || '',
    format: g.format || '',
    fen: g.fen || '',
    dpxqBinit: g.dpxqBinit || '',
    dpxqMovelist: g.dpxqMovelist || '',
    rawExport: g.rawExport || '',
    validation: g.validation || '',
    created_at: g.created_at || new Date().toISOString()
  };
}

function addGame(g) {
  const rec = norm(g);
  const key = (rec.detailUrl || '') + '|' + rec.red + '|' + rec.black + '|' + rec.date + '|' + rec.event + '|' + rec.tokens.join(' ');
  const old = db.games.find(x => ((x.detailUrl || '') + '|' + x.red + '|' + x.black + '|' + x.date + '|' + x.event + '|' + (x.tokens || []).join(' ')) === key);
  if (old) {
    Object.assign(old, rec, { id: old.id });
    return { game: old, duplicate: true };
  }
  db.games.push(rec);
  ensurePlayer(rec.red);
  ensurePlayer(rec.black);
  save();
  return { game: rec, duplicate: false };
}



const TYPE = { R: '車', N: '馬', B: '相', A: '仕', K: '帥', C: '砲', P: '兵', r: '車', n: '馬', b: '象', a: '士', k: '將', c: '砲', p: '卒' };
const DEFAULT_BINIT = '0919293949596979891777062646668600102030405060708012720323436383';

function inB(c, r) { return c >= 0 && c < 9 && r >= 0 && r < 10; }
function palace(side, c, r) { return c >= 3 && c <= 5 && (side === 'r' ? r >= 7 && r <= 9 : r <= 2); }
function ownSide(side, r) { return side === 'r' ? r >= 5 : r <= 4; }
function crossedRiver(side, r) { return side === 'r' ? r <= 4 : r >= 5; }
function cat(t) { return { 車: 'R', 车: 'R', 馬: 'N', 马: 'N', 相: 'B', 象: 'B', 仕: 'A', 士: 'A', 帥: 'K',帅: 'K', 將: 'K', 将: 'K', 砲: 'C', 炮: 'C', 兵: 'P', 卒: 'P' }[t] || null; }

function decodeBinit(v) {
  const s = String(v || DEFAULT_BINIT).replace(/[^0-9]/g, '');
  const base = ['R', 'N', 'B', 'A', 'K', 'A', 'B', 'N', 'R', 'C', 'C', 'P', 'P', 'P', 'P', 'P'];
  const pieces = [];
  if (s.length < 64) return decodeBinit(DEFAULT_BINIT);
  for (let i = 0; i < 32; i++) {
    const c = Number(s.slice(i * 2, i * 2 + 1)), r = Number(s.slice(i * 2 + 1, i * 2 + 2));
    if (inB(c, r)) pieces.push({ side: i < 16 ? 'r' : 'b', type: TYPE[i < 16 ? base[i] : base[i - 16].toLowerCase()], col: c, row: r, alive: true });
  }
  return pieces;
}

function board(pieces) {
  const b = Array.from({ length: 10 }, () => Array(9).fill(null));
  for (const p of pieces) if (p.alive && inB(p.col, p.row)) b[p.row][p.col] = p;
  return b;
}

function legal(b, side) {
  const out = [];
  const push = (fc, fr, tc, tr) => {
    if (!inB(tc, tr) || b[tr][tc]?.side === side) return;
    out.push({ fc, fr, tc, tr });
  };
  for (let r = 0; r < 10; r++) {
    for (let c = 0; c < 9; c++) {
      const p = b[r][c];
      if (!p || p.side !== side) continue;
      const k = cat(p.type);
      if (k === 'R') {
        for (const [dC, dR] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          let x = c + dC, y = r + dR;
          while (inB(x, y)) {
            push(c, r, x, y);
            if (b[y][x]) break;
            x += dC; y += dR;
          }
        }
      } else if (k === 'C') {
        for (const [dC, dR] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          let x = c + dC, y = r + dR, screen = false;
          while (inB(x, y)) {
            if (!screen) {
              if (!b[y][x]) push(c, r, x, y);
              else screen = true;
            } else if (b[y][x]) {
              push(c, r, x, y);
              break;
            }
            x += dC; y += dR;
          }
        }
      } else if (k === 'N') {
        for (const [dC, dR, lC, lR] of [[1, 2, 0, 1], [-1, 2, 0, 1], [1, -2, 0, -1], [-1, -2, 0, -1], [2, 1, 1, 0], [2, -1, 1, 0], [-2, 1, -1, 0], [-2, -1, -1, 0]]) {
          if (inB(c + dC, r + dR) && !b[r + lR][c + lC]) push(c, r, c + dC, r + dR);
        }
      } else if (k === 'B') {
        for (const [dC, dR] of [[2, 2], [2, -2], [-2, 2], [-2, -2]]) {
          const x = c + dC, y = r + dR;
          if (inB(x, y) && ownSide(side, y) && !b[r + dR / 2][c + dC / 2]) push(c, r, x, y);
        }
      } else if (k === 'A') {
        for (const [dC, dR] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
          const x = c + dC, y = r + dR;
          if (inB(x, y) && palace(side, x, y)) push(c, r, x, y);
        }
      } else if (k === 'K') {
        for (const [dC, dR] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const x = c + dC, y = r + dR;
          if (inB(x, y) && palace(side, x, y)) push(c, r, x, y);
        }
        let y = r + (side === 'r' ? -1 : 1);
        while (inB(c, y)) {
          if (b[y][c]) {
            if (b[y][c].side !== side && cat(b[y][c].type) === 'K') push(c, r, c, y);
            break;
          }
          y += side === 'r' ? -1 : 1;
        }
      } else if (k === 'P') {
        const d = side === 'r' ? -1 : 1;
        if (inB(c, r + d)) push(c, r, c, r + d);
        if (crossedRiver(side, r)) {
          if (inB(c - 1, r)) push(c, r, c - 1, r);
          if (inB(c + 1, r)) push(c, r, c + 1, r);
        }
      }
    }
  }
  return out;
}

const redNumServer = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
function colNameServer(side, col) { const n = side === 'r' ? 9 - col : col + 1; return side === 'r' ? redNumServer[n] : String(n); }
function stepNameServer(side, k) { return side === 'r' ? redNumServer[k] : String(k); }

function genNotationServer(pieces, piece, from, to) {
  const side = piece.side, k = cat(piece.type);
  const straight = (k === 'R' || k === 'C' || k === 'P' || k === 'K');
  const sameColMates = pieces.filter(p => p.alive && p !== piece && p.side === side && cat(p.type) === k && p.col === from[0]);
  let prefix = '';
  if (sameColMates.length > 0 && (k === 'R' || k === 'C' || k === 'P' || k === 'N')) {
    const isFront = side === 'r'
      ? from[1] < Math.min(...sameColMates.map(o => o.row))
      : from[1] > Math.max(...sameColMates.map(o => o.row));
    prefix = isFront ? '前' : '後';
  }
  let body;
  if (straight) {
    if (to[1] === from[1]) body = '平' + colNameServer(side, to[0]);
    else {
      const adv = side === 'r' ? to[1] < from[1] : to[1] > from[1];
      body = (adv ? '進' : '退') + stepNameServer(side, Math.abs(to[1] - from[1]));
    }
  } else {
    const adv = side === 'r' ? to[1] < from[1] : to[1] > from[1];
    body = (adv ? '進' : '退') + colNameServer(side, to[0]);
  }
  return prefix ? prefix + piece.type + body : piece.type + colNameServer(side, from[0]) + body;
}

function decodeMoves(binit, movelist) {
  binit = binit || DEFAULT_BINIT;
  const pieces = decodeBinit(binit);
  const s = String(movelist || '').replace(/[^0-9]/g, '');
  const exact = [], tokens = [];
  let side = 'r', valid = true, reason = '';
  for (let i = 0; i + 3 < s.length; i += 4) {
    const fc = +s[i], fr = +s[i + 1], tc = +s[i + 2], tr = +s[i + 3];
    const p = pieces.find(x => x.alive && x.col === fc && x.row === fr);
    if (!p || p.side !== side) {
      valid = false;
      reason = `DhtmlXQ 起始位置與著法無法對應 (手數 ${i / 4 + 1})`;
      break;
    }
    const ok = legal(board(pieces), side).some(m => m.fc === fc && m.fr === fr && m.tc === tc && m.tr === tr);
    if (!ok) {
      valid = false;
      reason = `DhtmlXQ 著法無法通過基本棋規 (手數 ${i / 4 + 1}：${p.type} ${fc},${fr}->${tc},${tr})`;
      break;
    }
    const nota = genNotationServer(pieces, p, [fc, fr], [tc, tr]);
    const cap = pieces.find(x => x.alive && x.col === tc && x.row === tr && x !== p);
    tokens.push(nota);
    exact.push({ from: [fc, fr], to: [tc, tr], notation: nota });
    if (cap) cap.alive = false;
    p.col = tc; p.row = tr;
    side = side === 'r' ? 'b' : 'r';
  }
  return { exactMoves: exact, tokens, valid, reason, plies: exact.length };
}

// 自動將既有非中文座標格式（如 砲7,7-4,7）全面轉換為標準中文記譜（如 炮二平五）
function migrateDbToChinese() {
  let migrated = 0;
  for (const g of db.games) {
    const hasCoordTokens = Array.isArray(g.tokens) && g.tokens.some(t => /^\w?\d,\d-\d,\d$/.test(String(t)));
    const notChinese = !g.tokens || !g.tokens.length || !g.tokens.some(t => /[平進进退]/.test(String(t)));
    if (hasCoordTokens || notChinese) {
      let newTokens = [];
      let newExact = [];
      if (g.dpxqBinit && g.dpxqMovelist) {
        const dec = decodeMoves(g.dpxqBinit, g.dpxqMovelist);
        if (dec.valid && dec.tokens.length) {
          newTokens = dec.tokens;
          newExact = dec.exactMoves;
        }
      }
      if (!newTokens.length && Array.isArray(g.exactMoves) && g.exactMoves.length) {
        const pieces = decodeBinit(g.dpxqBinit || DEFAULT_BINIT);
        const exact = [];
        for (const mv of g.exactMoves) {
          const fc = mv.from ? mv.from[0] : mv.fc;
          const fr = mv.from ? mv.from[1] : mv.fr;
          const tc = mv.to ? mv.to[0] : mv.tc;
          const tr = mv.to ? mv.to[1] : mv.tr;
          const mover = pieces.find(p => p.alive && p.col === fc && p.row === fr);
          if (!mover) break;
          const nota = genNotationServer(pieces, mover, [fc, fr], [tc, tr]);
          newTokens.push(nota);
          exact.push({ from: [fc, fr], to: [tc, tr], notation: nota });
          const cap = pieces.find(p => p.alive && p.col === tc && p.row === tr && p !== mover);
          if (cap) cap.alive = false;
          mover.col = tc; mover.row = tr;
        }
        if (newTokens.length >= 2) {
          newExact = exact;
        }
      }
      if (newTokens.length >= 2) {
        g.tokens = newTokens;
        g.moves = newTokens;
        if (newExact.length) {
          g.exactMoves = newExact;
        }
        migrated++;
      }
    }
  }
  // 全面校正：確保所有棋譜的 moves 皆為標準中文記譜字串陣列（非帶座標對象）
  for (const g of db.games) {
    if (Array.isArray(g.tokens) && g.tokens.length) {
      const isMovesObj = Array.isArray(g.moves) && g.moves.length && typeof g.moves[0] === 'object';
      if (isMovesObj || !Array.isArray(g.moves) || !g.moves.length) {
        g.moves = g.tokens.map(t => typeof t === 'string' ? t : (t.notation || String(t)));
        migrated++;
      }
    }
  }
  if (migrated > 0) {
    console.log(`[DB] 已成功將 ${migrated} 盤棋譜的著法全面轉為標準中文記譜！`);
    save();
  }
}
try { migrateDbToChinese(); } catch(e) { console.error('migrateDbToChinese error:', e); }

function classifyOpening(tokens) {
  if (!Array.isArray(tokens) || !tokens.length) return '自選開局';
  const early15 = tokens.slice(0, 15).map(x => String(x || ''));
  const first = early15[0] || '';
  const isCenter = first.includes('7,7-4,7') || first.includes('1,7-4,7') || /^[砲炮][二八28]平[五5]/.test(first);

  if (isCenter) {
    const blk = early15.filter((_, i) => i % 2 === 1);
    const red = early15.filter((_, i) => i % 2 === 0);
    if (blk.some(m => m.includes('1,2-4,2') || /^[砲炮][88八]平[5五]/.test(m))) return '中砲對順手砲';
    if (blk.some(m => m.includes('7,2-4,2') || /^[砲炮][22二]平[5五]/.test(m))) return '中炮對列手砲';
    if (blk.some(m => m.includes('7,2-7,6') || m.includes('1,2-1,6') || /^[砲炮][28二八]進[4四]/.test(m))) return '左砲封車';
    if (blk.some(m => m.includes('7,2-8,2') || m.includes('1,2-0,2') || /^[砲炮][28二八]平[19一九]/.test(m))) return '中砲對三步虎';
    if (blk.some(m => m.includes('7,2-5,2') || m.includes('1,2-3,2') || /^[砲炮][28二八]平[46四六]/.test(m))) return '中砲對反宮馬';
    if (blk.some(m => m.includes('7,0-8,2') || m.includes('1,0-0,2') || /^馬[28二八]進[19一九]/.test(m))) return '中砲對單提馬';
    if (blk.some(m => m.includes('7,2-7,4') || m.includes('1,2-1,4') || /^[砲炮][28二八]進[2二]/.test(m))) return '中砲對巡河砲';
    if (blk.some(m => m.includes('6,0-4,2') || m.includes('2,0-4,2') || /^[相象][37三七]進[5五]/.test(m))) return '中砲對飛象局';
    if (blk.some(m => m.includes('7,0-6,2') || m.includes('1,0-2,2') || /^馬[28二八]進[37三七]/.test(m))) return '中砲對屏風馬';
    if (red.some(m => m.includes('1,7-2,7') || m.includes('7,7-6,7') || /^[砲炮][二八28]平[三七37]/.test(m))) return '中砲五七炮進三兵';
    return '中砲對屏風馬';
  }

  if (first.includes('6,6-6,5') || first.includes('2,6-2,5') || /^兵[三七37]進[1一]/.test(first)) {
    const second = early15[1] || '';
    if (second.includes('7,2-6,2') || second.includes('1,2-2,2') || /^[砲炮][28二八]平[37三七]/.test(second)) return '先手仙人指路對卒底炮';
    return '仙人指路（先手起手式）';
  }
  if (first.includes('6,9-4,7') || first.includes('2,9-4,7') || /^[相象][三七37]進[5五]/.test(first)) {
    const second = early15[1] || '';
    if (second.includes('1,2-4,2') || second.includes('7,2-4,2') || /^[砲炮][28二八]平[5五]/.test(second)) return '中砲對飛象局';
    return '飛相局';
  }
  if (first.includes('7,9-6,7') || first.includes('1,9-2,7') || /^馬[二八28]進[三七37]/.test(first)) return '起馬局';
  if (first.includes('7,7-5,7') || first.includes('1,7-3,7') || /^[砲炮][二八28]平[四六46]/.test(first)) return '先手反宮馬（士角砲開局）';
  if (first.includes('7,7-3,7') || first.includes('1,7-5,7') || /^[砲炮][二八28]平[六四64]/.test(first)) return '過宮砲';
  return '自選開局';
}

function htmlDecode(s) {
  return String(s || '')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));
}

function strip(s) {
  return htmlDecode(String(s || '').replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
}

function tag(text, name) {
  const re = new RegExp('\\[DhtmlXQ_' + name + '\\]([\\s\\S]*?)(?:\\[\\/DhtmlXQ_' + name + '\\]|(?=\\[DhtmlXQ_|$))', 'i');
  const m = String(text || '').match(re);
  return m ? htmlDecode(m[1].trim()) : '';
}

function parseDhtml(html) {
  const text = String(html || '');
  const blocks = [];
  const wrapped = text.match(/\[DhtmlXQ\][\s\S]*?\[\/DhtmlXQ\]/gi) || [text];

  let scriptMovelist = '';
  const moveMatch = text.match(/\[DhtmlXQ_movelist\]([0-9]+)\[\/DhtmlXQ_movelist\]/i) || text.match(/DhtmlXQ_movelist\s*=\s*['"](?:\[DhtmlXQ_movelist\])?([0-9]+)/i);
  if (moveMatch) {
    scriptMovelist = moveMatch[1];
  }

  for (const b of wrapped) {
    const get = n => tag(b, n);
    const movelist = get('movelist') || scriptMovelist;
    const binit = get('binit') || DEFAULT_BINIT;
    const red = get('redname') || get('red');
    const black = get('blackname') || get('black');
    if (!(movelist || binit || red || black)) continue;
    const d = get('date');
    const dm = d.match(/(19|20)\d{2}/);
    const dec = movelist ? decodeMoves(binit, movelist) : { exactMoves: [], tokens: [], valid: false, reason: '缺少 movelist', plies: 0 };
    blocks.push({
      red: red || '未知紅方',
      black: black || '未知黑方',
      result: get('result') || '未知',
      event: get('event') || get('class') || '',
      year: dm ? +dm[0] : null,
      date: d || '',
      round: get('round') || '',
      place: get('place') || '',
      opening: get('open') || '',
      binit,
      movelist,
      fen: get('fen') || '',
      dec
    });
  }
  return blocks;
}

function parseWxf(text) {
  const clean = strip(text);
  const m = clean.match(/(?:前|中|後)?[車车馬马炮砲相象仕士帥帅將将兵卒][一二三四五六七八九1-9](?:平|進|退)[一二三四五六七八九1-9]/g) || [];
  return [...new Set(m)];
}

function extractExport(html) {
  const blocks = parseDhtml(html);
  const wxf = parseWxf(html);
  return { blocks, wxf };
}

function normalizeDpxqUrl(url) {
  let u = String(url || '').trim();
  if (/^https:\/\/((www\.)?dpxq\.com)/i.test(u)) u = 'http://' + u.replace(/^https:\/\//i, '');
  if (!/^http:\/\/((www\.)?dpxq\.com)\//i.test(u)) throw new Error('只允許 http://www.dpxq.com/ 公開網址');
  return u;
}

const DPXQ_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  'Referer': 'http://www.dpxq.com/hldcg/search/search.htm',
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
};

/* V2.9.15：東萍棋譜倉庫 2026-11 起搜尋頁要登入（「AI爬虫机器人太多了,请先登陆」）。
   帳密放 Render 環境變數 DPXQ_USER／DPXQ_PASS，伺服器自動登入並保存 cookie。 */
let dpxqCookies = {};
const dpxqCookieHeader = () => Object.entries(dpxqCookies).map(([k, v]) => k + '=' + v).join('; ');
function dpxqTakeCookies(res, body) {
  const list = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [res.headers.get('set-cookie')].filter(Boolean);
  for (const c of list) { const m = String(c).match(/^\s*([^=;\s]+)=([^;]*)/); if (m) dpxqCookies[m[1]] = m[2]; }
  for (const m of String(body || '').matchAll(/SetCookie\(\s*['"]([^'"]+)['"]\s*,\s*['"]([^'"]*)['"]/g)) dpxqCookies[m[1]] = escape(m[2]);
}
const dpxqNeedsLogin = html => /请先登[陆录]|請先登[陸錄]/.test(html) && !/javascript:view\(/i.test(html);
function dpxqLoginError(msg) { const e = new Error(msg); e.code = 'DPXQ_LOGIN'; return e; }
async function dpxqLogin() {
  const user = process.env.DPXQ_USER, pass = process.env.DPXQ_PASS;
  if (!user || !pass) throw dpxqLoginError('東萍棋譜倉庫現在要登入才能搜尋。請到東萍註冊帳號，並在 Render 環境變數設 DPXQ_USER、DPXQ_PASS。');
  const body = 'username=' + gbkEncodeUrl(user) + '&password=' + gbkEncodeUrl(pass) + '&CookieOK=1&action=chk&owner=&id=&f=&isSave=';
  const res = await fetch('http://www.dpxq.com/hldcg/search/login.asp', {
    method: 'POST', redirect: 'manual',
    headers: { ...DPXQ_HEADERS, 'Content-Type': 'application/x-www-form-urlencoded', Cookie: dpxqCookieHeader() }, body
  });
  const html = iconv.decode(Buffer.from(await res.arrayBuffer()), 'gbk');
  dpxqTakeCookies(res, html);
  if (/用户名或密码错误|用戶名或密碼錯誤/.test(html)) throw dpxqLoginError('東萍登入失敗：DPXQ_USER／DPXQ_PASS 帳號或密碼錯誤。');
  return true;
}
let dpxqLastLogin = { ok: null, at: null, error: '' };
async function fetchDpxqHtml(url, _retried) {
  const res = await fetch(url, { headers: { ...DPXQ_HEADERS, Cookie: dpxqCookieHeader() } });
  if (!res.ok) throw new Error(`東萍伺服器回應錯誤 HTTP ${res.status}`);
  const html = iconv.decode(Buffer.from(await res.arrayBuffer()), 'gbk');
  dpxqTakeCookies(res, html);
  if (dpxqNeedsLogin(html)) {
    if (_retried) { dpxqLastLogin = { ok: false, at: new Date().toISOString(), error: '登入後仍被要求登入' }; throw dpxqLoginError('東萍已登入但搜尋仍要求登入，請確認帳號可正常使用。'); }
    try { await dpxqLogin(); dpxqLastLogin = { ok: true, at: new Date().toISOString(), error: '' }; }
    catch (e) { dpxqLastLogin = { ok: false, at: new Date().toISOString(), error: e.message }; throw e; }
    return fetchDpxqHtml(url, true);
  }
  return html;
}

async function fetchWithBrowser(url) {
  url = normalizeDpxqUrl(url);
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu'] });
  try {
    const page = await browser.newPage({ locale: 'zh-TW' });
    await page.route('**/*', route => ['image', 'media', 'font'].includes(route.request().resourceType()) ? route.abort() : route.continue());
    page.setDefaultTimeout(10000);
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 10000 });
    await page.waitForTimeout(500);
    let downloads = [];
    page.on('download', d => downloads.push(d));
    const exportLoc = page.getByText(/棋譜自動導出|棋谱自动导出|棋譜導出|棋谱导出|導出|导出/).first();
    if (await exportLoc.count()) {
      try {
        await exportLoc.click({ timeout: 3000 });
        await page.waitForTimeout(700);
      } catch { }
    }
    const content = await page.content();
    let exportText = '';
    if (downloads.length) {
      try {
        exportText = await downloads[0].createReadStream().then(async rs => {
          const chunks = [];
          for await (const c of rs) chunks.push(c);
          return Buffer.concat(chunks).toString('utf8');
        });
      } catch { }
    }
    return { content, exportText, finalUrl: page.url(), title: await page.title() };
  } finally {
    await browser.close();
  }
}

let syncJob = null;
function emitProgress(p) {
  if (syncJob) syncJob = { ...syncJob, ...p };
  io.emit('dpxq:progress', syncJob);
}

async function importOne(url) {
  url = normalizeDpxqUrl(url);
  let html = '';
  try {
    html = await fetchDpxqHtml(url);
  } catch {
    const r = await fetchWithBrowser(url);
    html = r.exportText || r.content;
  }

  const { blocks, wxf } = extractExport(html);
  if (blocks.length) {
    const results = [];
    for (const b of blocks) {
      const d = b.dec;
      const g = {
        red: b.red,
        black: b.black,
        result: b.result,
        event: b.event,
        year: b.year,
        date: b.date,
        round: b.round,
        place: b.place,
        opening: b.opening || classifyOpening(d.tokens),
        tokens: d.tokens,
        exactMoves: d.exactMoves,
        moves: d.tokens,
        source: 'dpxq-sync',
        sourceUrl: 'http://www.dpxq.com/',
        detailUrl: url,
        format: 'DhtmlXQ',
        fen: b.fen,
        dpxqBinit: b.binit,
        dpxqMovelist: b.movelist,
        rawExport: html,
        validation: d.valid ? `OK ${d.plies} plies` : d.reason
      };
      results.push(addGame(g));
    }
    return { results, blocks: blocks.length, wxf };
  }

  // 若此頁面為搜尋結果列表，擷取其中棋譜網址並載入第一盤
  const idMatches = [...html.matchAll(/javascript:view\(['"]?(owner=\w+&id=\d+)/gi)];
  if (idMatches.length) {
    const firstGameUrl = `http://www.dpxq.com/hldcg/search/view.asp?${idMatches[0][1]}`;
    return importOne(firstGameUrl);
  }

  if (wxf.length) {
    const g = {
      red: '未知紅方',
      black: '未知黑方',
      tokens: wxf,
      opening: classifyOpening(wxf),
      moves: [],
      exactMoves: [],
      source: 'dpxq-sync',
      detailUrl: url,
      format: 'WXF',
      rawExport: html,
      validation: '僅取得 WXF 文字，尚未轉成座標'
    };
    return { results: [addGame(g)], blocks: 0, wxf };
  }

  throw new Error('已開啟東萍頁面，但沒有找到 DhtmlXQ / WXF 棋譜資料');
}

app.get('/api/health', (q, s) => s.json({ ok: true, service: 'xiangqi-web-suite', version: APP_VERSION, displayVersion: DISPLAY_VERSION, storage: pgReady ? 'postgres' : 'json', pgLastSave, pgError: pgError || undefined, dpxqLogin: { configured: !!(process.env.DPXQ_USER && process.env.DPXQ_PASS), ...dpxqLastLogin }, games: db.games.length, maxPages: MAX_PLAYER_PAGES, maxGames: MAX_PLAYER_GAMES, time: new Date().toISOString() }));
app.get('/api/stats', (q, s) => s.json({ players: db.players.length, games: db.games.length, playableGames: db.games.filter(g => g.exactMoves?.length || g.moves?.length).length }));

app.get('/api/players', (q, s) => {
  const term = String(q.query.q || '').trim().toLowerCase();
  const items = db.players.filter(p => !term || p.name.toLowerCase().includes(term) || toSimp(p.name).toLowerCase().includes(toSimp(term))).map(p => ({
    ...p,
    games: db.games.filter(g => g.red === p.name || g.black === p.name || toSimp(g.red) === toSimp(p.name) || toSimp(g.black) === toSimp(p.name)).length
  })).sort((a, b) => b.games - a.games);
  s.json({ items, total: items.length });
});

function sanitizeGame(g) {
  if (!g) return g;
  const toks = Array.isArray(g.tokens) ? g.tokens : [];
  const rawMoves = Array.isArray(g.moves) ? g.moves : [];
  const cleanMoves = (toks.length ? toks : rawMoves).map(m => typeof m === 'string' ? m : (m && m.notation ? m.notation : '')).filter(Boolean);
  return {
    ...g,
    tokens: toks.length ? toks : cleanMoves,
    moves: cleanMoves
  };
}

app.get('/api/players/:name', (q, s) => {
  const name = decodeURIComponent(q.params.name);
  const p = db.players.find(x => x.name === name || toSimp(x.name) === toSimp(name));
  if (!p) return s.status(404).json({ error: '找不到棋手' });
  const games = db.games.filter(g => g.red === p.name || g.black === p.name || toSimp(g.red) === toSimp(p.name) || toSimp(g.black) === toSimp(p.name)).sort((a, b) => (b.year || 0) - (a.year || 0) || b.id - a.id);
  let wins = 0, losses = 0, draws = 0;
  for (const g of games) {
    const isRed = g.red === p.name || toSimp(g.red) === toSimp(p.name);
    if (/和/.test(g.result || '')) draws++;
    else if (/^紅|^红/.test(g.result || '')) isRed ? wins++ : losses++;
    else if (/^黑/.test(g.result || '')) !isRed ? wins++ : losses++;
  }
  s.json({ player: { ...p, games: games.length }, games: games.map(sanitizeGame), stats: { games: games.length, wins, losses, draws, winRate: (wins + losses + draws) ? Number((wins / (wins + losses + draws) * 100).toFixed(1)) : 0 } });
});

/* V2.9.14：影片覆盤棋譜依「清單標題」分先後手與開局（同 video-scan title_class） */
function titleClass(t) {
  t = String(t || '').replace(/[（(]\s*\d+\s*部\s*[)）]/g, '').trim();
  const m = t.match(/^\s*(先手|後手|后手)\s*[:：_\-－、 ]*(.*)$/);
  if (!m) return null;
  return { side: m[1] === '先手' ? '先手' : '後手', name: m[2].replace(/(專題)?清單$/, '').replace(/^[\s　_-]+|[\s　_-]+$/g, '') };
}
function videoCatIndex() {
  const idx = {};
  for (const pl of db.playlists || []) {
    const tc = titleClass(pl.title); if (!tc) continue;
    for (const it of pl.items || []) {
      const old = idx[it.videoId];
      if (!old || (!old.cat && tc.name)) idx[it.videoId] = { side: tc.side, cat: tc.name, playlist: pl.title, from: 'title' };
    }
  }
  return idx;
}
function withVideoCat(list) {
  let idx = null;
  return list.map(g => {
    if (!g || g.source !== 'video-scan' || !g.rawExport) return g;
    let vx = null; try { vx = JSON.parse(g.rawExport); } catch { return g; }
    if (!vx || !vx.videoId) return g;
    if (Number(vx.branch) > 0) return { ...g, videoBranch: Number(vx.branch) };  // 老師擺局分支：不進開局分類
    idx = idx || videoCatIndex();
    const vc = idx[vx.videoId] || (vx.host ? { side: vx.host === '黑方' ? '後手' : '先手', cat: '', from: 'board' } : null);
    return vc ? { ...g, videoCat: vc } : g;
  });
}
app.get('/api/games', (q, s) => {
  try {
    const { q: term = '', player = '', opening = '', year = '', playable = '' } = q.query;
    const termStr = String(term || '').trim();
    const playerStr = String(player || '').trim();
    const openingStr = String(opening || '').trim();
    const yearStr = String(year || '').trim();

    let a = (db.games || []).filter(g => {
      if (!g) return false;
      if (termStr) {
        const toksStr = Array.isArray(g.tokens) ? g.tokens.join(' ') : '';
        const fields = [g.red, g.black, g.event, g.opening, toksStr];
        const hit = fields.some(x => {
          const str = String(x || '');
          return str.includes(termStr) || toSimp(str).includes(toSimp(termStr));
        });
        if (!hit) return false;
      }
      if (playerStr) {
        const r = String(g.red || '');
        const b = String(g.black || '');
        const hit = (r === playerStr || b === playerStr || toSimp(r) === toSimp(playerStr) || toSimp(b) === toSimp(playerStr));
        if (!hit) return false;
      }
      if (openingStr && String(g.opening || '') !== openingStr) return false;
      if (yearStr && String(g.year || '') !== yearStr) return false;
      if (playable && (!((g.exactMoves?.length || g.moves?.length) > 0))) return false;
      return true;
    });
    const lim = Math.min(Math.max(Number(q.query.limit) || 1000, 1), 10000);  // V2.9.50：影片覆盤接中局擺子要讀全部棋譜
    s.json({ items: withVideoCat(a.sort((x, y) => (y.id || 0) - (x.id || 0)).slice(0, lim).map(sanitizeGame)), total: a.length });
  } catch(err) {
    console.error('API /api/games error:', err);
    s.status(500).json({ error: '獲取棋譜失敗：' + err.message, items: [], total: 0 });
  }
});

app.get('/api/games/:id', (q, s) => {
  try {
    const g = db.games.find(x => String(x.id) === String(q.params.id));
    if (!g) return s.status(404).json({ error: '找不到棋譜' });
    s.json(sanitizeGame(g));
  } catch(err) {
    s.status(500).json({ error: err.message });
  }
});

/* V2.9.50：影片只有中局擺子（rawExport.setupOnly）→ 影片覆盤之後接上前段，新棋譜 rawExport.replaces＝舊編號：刪掉舊的、移出辨識失敗清單 */
function replaceSetupOnly(g) {
  let vx = {}; try { vx = JSON.parse(g.rawExport || '{}'); } catch { return false; }
  const ids = [].concat(vx.replaces || []).map(Number).filter(Boolean); if (!ids.length) return false;
  let n = 0;
  for (const id of ids) {
    const old = db.games.find(x => x && x.id === id && x.id !== g.id); if (!old) continue;
    let ox = {}; try { ox = JSON.parse(old.rawExport || '{}'); } catch {}
    if (!ox.setupOnly || String(ox.videoId) !== String(vx.videoId)) continue;
    db.games = db.games.filter(x => x !== old); n++;
  }
  if (n) { removeFailed(String(vx.videoId), 'ok'); console.log('[setup] 中局擺子接上主棋譜，取代舊棋譜', ids.join(',')); }
  return n > 0;
}
/* V2.9.41：iPad 辨識頁上傳的棋譜（videoId=ipad-檔名）→ 依檔名對到清單裡同標題的影片，改用真正的影片 id（失敗清單就能移出） */
function normTitle(t) { return toSimp(String(t || '')).replace(/\.(mp4|mov|webm|mkv)$/i, '').replace(/[_ -]?\d{3,4}p$/i, '').replace(/[^0-9a-z\u3400-\u9fff]/gi, '').toLowerCase(); }
function matchVideoByName(name) {
  const n = normTitle(name); if (n.length < 6) return null;
  let best = null;
  for (const pl of db.playlists) for (const it of pl.items || []) {
    if (!it.videoId || /^(line-|ipad-)/.test(it.videoId)) continue;
    const m = normTitle(it.title); if (m.length < 6) continue;
    if (m === n) return it.videoId;
    if (!best && (m.length >= 10 && n.length >= 10) && (m.startsWith(n) || n.startsWith(m))) best = it.videoId;
  }
  return best;
}
function relinkIpadGame(g) {
  if (!g || g.source !== 'video-scan' || !g.rawExport) return false;
  let vx; try { vx = JSON.parse(g.rawExport); } catch { return false; }
  if (!vx || !/^ipad-/.test(String(vx.videoId || ''))) return false;
  const id = matchVideoByName(vx.file || String(vx.videoId).slice(5)); if (!id) return false;
  vx.ipadId = vx.videoId; vx.videoId = id; g.rawExport = JSON.stringify(vx); return true;
}
function relinkAllIpad() { let n = 0; for (const g of db.games) if (relinkIpadGame(g)) n++; if (n) { console.log('[ipad] 依檔名對到清單影片 ' + n + ' 盤'); save(); } return n; }
app.post('/api/games', (q, s) => {
  const r = addGame(q.body || {});
  if (!r.duplicate) { try { if (replaceSetupOnly(r.game)) save(); } catch (e) { console.error('[setup] replace', e.message); } }
  if (!r.duplicate && relinkIpadGame(r.game)) save();
  if (!r.duplicate) { try { sweepFailed(); } catch (e) { console.error('[fail] sweep', e.message); } }
  s.status(r.duplicate ? 200 : 201).json({ ok: true, duplicate: r.duplicate, game: sanitizeGame(r.game) });
});

/* ===== 我的清單（V2.9.8）：影片覆盤上傳的 YouTube 播放清單，棋譜依 videoId 自動對應 ===== */
function videoGamesIndex() {
  const idx = {};
  for (const g of db.games) {
    if (!g || g.source !== 'video-scan' || !g.rawExport) continue;
    let vx = null; try { vx = JSON.parse(g.rawExport); } catch { continue; }
    if (!vx || !vx.videoId) continue;
    (idx[vx.videoId] = idx[vx.videoId] || []).push({ id: g.id, result: g.result || '未知', opening: g.opening || '', steps: (g.tokens || g.moves || []).length, game: Number(vx.game) || 0, branch: Number(vx.branch) || 0, host: vx.host || '', setupOnly: !!vx.setupOnly });
  }
  for (const k in idx) idx[k].sort((a, b) => a.game - b.game || a.branch - b.branch);
  return idx;
}
function plSummary(pl, idx) {
  const items = pl.items || [];
  return { id: pl.id, title: pl.title, url: pl.url, updated_at: pl.updated_at, total: items.length, reviewed: items.filter(it => idx[it.videoId]).length, queued: items.filter(it => it.queued).length };
}
app.get('/api/playlists', (q, s) => {
  try { relinkAllIpad(); sweepFailed(); } catch {}
  const idx = videoGamesIndex();
  s.json({ items: db.playlists.map(pl => plSummary(pl, idx)) });
});
app.get('/api/playlists/:id', (q, s) => {
  const pl = db.playlists.find(x => x.id === q.params.id);
  if (!pl) return s.status(404).json({ error: '找不到清單' });
  const idx = videoGamesIndex();
  s.json({ ...plSummary(pl, idx), items: (pl.items || []).map(it => ({ ...it, games: idx[it.videoId] || [], tag: db.videoTags[it.videoId] || null })) });
});
// V2.9.49：YouTube 已刪除／私人影片（標題 [Deleted video]、[Private video]）無法播放也無法辨識，一律不放進清單
const deadTitle = t => /^\[?(deleted|private) video\]?$/i.test(String(t || '').trim());
function purgeDead() {
  let n = 0;
  for (const pl of db.playlists) {
    const dead = (pl.items || []).filter(it => deadTitle(it.title)).map(it => String(it.videoId));
    if (!dead.length) continue;
    pl.items = pl.items.filter(it => !deadTitle(it.title)); pl.items.forEach((it, i) => { it.index = i + 1; });
    if (pl.id !== IMPORT_PL && pl.id !== FAIL_PL) pl.removedIds = [...new Set([...(pl.removedIds || []), ...dead])].slice(-5000);
    n += dead.length;
  }
  if (n) { console.log('[pl] 移除已刪除／私人影片', n); save(); }
  return n;
}
function upsertPlaylist(b, force) {
  const id = String(b.id || '').trim().slice(0, 80);
  if (!id || !Array.isArray(b.items)) throw Object.assign(new Error('需要 id 與 items'), { code: 400 });
  // V2.9.41：使用者刪掉的清單，影片覆盤自動同步不再加回；手動貼網址（force）才重新加入
  if (db.plRemoved.includes(id)) { if (!force) return { id, skipped: 'removed' }; db.plRemoved = db.plRemoved.filter(x => x !== id); }
  let pl = db.playlists.find(x => x.id === id);
  const old = {}; if (pl) for (const it of pl.items || []) old[it.videoId] = it;
  const removedIds = new Set((pl && pl.removedIds) || []);
  const items = b.items.filter(it => it && it.videoId && !removedIds.has(String(it.videoId)) && !deadTitle(it.title)).slice(0, 2000).map((it, i) => ({
    videoId: String(it.videoId).slice(0, 32), title: String(it.title || it.videoId).slice(0, 200), index: i + 1,
    status: it.status != null ? String(it.status).slice(0, 40) : ((old[it.videoId] && old[it.videoId].status) || ''),
    note: (old[it.videoId] && old[it.videoId].note) || '', queued: !!(old[it.videoId] && old[it.videoId].queued), redo: !!(old[it.videoId] && old[it.videoId].redo),
    time: it.time ? String(it.time).slice(0, 40) : ((old[it.videoId] && old[it.videoId].time) || ''),
    ...((old[it.videoId] && old[it.videoId].url) ? { url: old[it.videoId].url, site: old[it.videoId].site || '', plTitle: old[it.videoId].plTitle || '' } : {})
  }));
  const rec = { id, title: String(b.title || id).slice(0, 120), url: String(b.url || '').slice(0, 300), items, removedIds: [...removedIds], updated_at: new Date().toISOString() };
  if (pl) Object.assign(pl, rec); else db.playlists.push(rec);
  save();
  return plSummary(rec, videoGamesIndex());
}
app.post('/api/playlists', (q, s) => {
  try { s.json({ ok: true, playlist: upsertPlaylist(q.body || {}) }); }
  catch (e) { s.status(e.code || 500).json({ error: e.message }); }
});
/* V2.9.11：貼清單網址，用 YouTube Data API 直接同步（公開／不公開清單；私人清單讀不到） */
async function ytGet(path, params) {
  const u = new URL('https://www.googleapis.com/youtube/v3/' + path);
  u.search = new URLSearchParams({ ...params, key: process.env.YOUTUBE_API_KEY }).toString();
  const r = await fetch(u, { signal: AbortSignal.timeout(20000) });
  const j = await r.json();
  if (!r.ok) {
    const reason = j?.error?.errors?.[0]?.reason || '';
    const msg = reason === 'playlistNotFound' ? '讀不到這個清單：私人清單請到 YouTube 改成「不公開」或「公開」'
      : reason === 'quotaExceeded' ? '今天的 YouTube 額度用完了，明天再試' : ('YouTube 回應錯誤：' + (j?.error?.message || r.status));
    throw Object.assign(new Error(msg), { code: r.status === 404 ? 404 : 502 });
  }
  return j;
}
async function importPlaylist(lid, knownTitle) {
  let title = knownTitle;
  if (!title) {
    const meta = await ytGet('playlists', { part: 'snippet', id: lid });
    if (!meta.items || !meta.items.length) throw Object.assign(new Error('讀不到這個清單：私人清單請到 YouTube 改成「不公開」或「公開」'), { code: 404 });
    title = meta.items[0].snippet?.title || lid;
  }
  const items = []; let pageToken = '';
  for (let k = 0; k < 40; k++) {
    const j = await ytGet('playlistItems', { part: 'snippet', playlistId: lid, maxResults: '50', ...(pageToken ? { pageToken } : {}) });
    for (const x of j.items || []) {
      const vid = x.snippet?.resourceId?.videoId; const t = x.snippet?.title || '';
      if (vid && !items.some(y => y.videoId === vid) && !deadTitle(t)) items.push({ videoId: vid, title: t });
    }
    pageToken = j.nextPageToken || ''; if (!pageToken) break;
  }
  return upsertPlaylist({ id: lid, title, url: 'https://www.youtube.com/playlist?list=' + lid, items }, true);
}
app.post('/api/playlists/import', async (q, s) => {
  if (!process.env.YOUTUBE_API_KEY) return s.status(503).json({ error: '小棋聖尚未設定 YOUTUBE_API_KEY' });
  const m = String((q.body || {}).url || '').match(/(?:[?&]list=|^)(PL[\w-]{10,}|[\w-]{16,})/);
  if (!m) return s.status(400).json({ error: '請貼上含 list= 的播放清單網址' });
  try { s.json({ ok: true, playlist: await importPlaylist(m[1]) }); }
  catch (e) { s.status(e.code || 500).json({ error: e.message }); }
});
/* V2.9.12：同步頻道（CHANNEL_ID）所有公開清單 */
app.post('/api/playlists/import-channel', async (q, s) => {
  if (!process.env.YOUTUBE_API_KEY || !process.env.CHANNEL_ID) return s.status(503).json({ error: '小棋聖尚未設定 YOUTUBE_API_KEY 或 CHANNEL_ID' });
  try {
    const lists = []; let pageToken = '';
    for (let k = 0; k < 10; k++) {
      const j = await ytGet('playlists', { part: 'snippet', channelId: process.env.CHANNEL_ID, maxResults: '50', ...(pageToken ? { pageToken } : {}) });
      for (const x of j.items || []) lists.push({ id: x.id, title: x.snippet?.title || x.id });
      pageToken = j.nextPageToken || ''; if (!pageToken) break;
    }
    const done = [], failed = [];
    for (const l of lists) {
      try { done.push(await importPlaylist(l.id, l.title)); } catch (e) { failed.push({ id: l.id, title: l.title, error: e.message }); }
    }
    s.json({ ok: true, found: lists.length, playlists: done, failed });
  } catch (e) { s.status(e.code || 500).json({ error: e.message }); }
});
app.post('/api/playlists/:id/status', (q, s) => {
  const pl = db.playlists.find(x => x.id === q.params.id);
  if (!pl) return s.status(404).json({ error: '找不到清單' });
  const b = q.body || {};
  const it = (pl.items || []).find(x => x.videoId === String(b.videoId || ''));
  if (!it) return s.status(404).json({ error: '清單裡沒有這支影片' });
  it.status = String(b.status || '').slice(0, 40); it.note = String(b.note || '').slice(0, 200); it.time = new Date().toISOString();
  // V2.9.10：辨識完成（含找不到開局、步數太少）就移出待辨識；下載失敗、引擎錯誤留著下次再跑
  if (it.queued && !/^(error|engine_error)/.test(it.status)) { it.queued = false; it.redo = false; }
  // V2.9.27：下載失敗／找不到開局 → 移到「辨識失敗影片」清單（原清單取消勾選）；之後辨識成功就移出
  if (isFailStatus(it.status)) { addFailed(it, pl, it.status, it.note); if (pl.id !== FAIL_PL) { it.queued = false; it.redo = false; } }
  else if (it.status === 'ok' || it.status === 'too_short') removeFailed(it.videoId, it.status);
  pl.updated_at = it.time;
  save();
  s.json({ ok: true });
});
/* V2.9.18：辨識不成功（20 步內）的影片棋譜可刪除、可重新辨識 */
const SHORT_STEPS = 20;
function videoGameInfo(g) {
  if (!g || g.source !== 'video-scan') return null;
  let vx = {}; try { vx = JSON.parse(g.rawExport || '{}') || {}; } catch {}
  return { videoId: vx.videoId || '', branch: Number(vx.branch) || 0, steps: (g.tokens || g.moves || []).length };
}
app.delete('/api/games/:id', (q, s) => {
  const i = db.games.findIndex(x => String(x.id) === String(q.params.id));
  if (i < 0) return s.status(404).json({ error: '找不到棋譜' });
  const inf = videoGameInfo(db.games[i]);
  let viaIpad = false; try { viaIpad = JSON.parse(db.games[i].rawExport || '{}').via === 'ipad-scan'; } catch {}
  if (!(viaIpad && q.query.force === '1') && (!inf || inf.steps > SHORT_STEPS)) return s.status(403).json({ error: '只能刪除 ' + SHORT_STEPS + ' 步內的影片辨識棋譜' });
  db.games.splice(i, 1); save();
  s.json({ ok: true, deleted: 1 });
});
/* V2.9.53：播放時發現辨識錯誤 → 刪除這支影片的棋譜、影片放回「辨識失敗影片」（原因：辨識錯誤）；?dry=1 只回報會刪幾盤 */
app.post('/api/games/:id/mark-failed', (q, s) => {
  const g = db.games.find(x => String(x.id) === String(q.params.id));
  if (!g) return s.status(404).json({ error: '找不到棋譜' });
  const inf = videoGameInfo(g);
  if (!inf || !inf.videoId) return s.status(400).json({ error: '只有影片辨識的棋譜可以標為辨識錯誤' });
  const vid = inf.videoId;
  const del = db.games.filter(x => { const k = videoGameInfo(x); return k && k.videoId === vid; });
  if (q.query.dry === '1') return s.json({ ok: true, videoId: vid, games: del.map(x => ({ id: x.id, steps: (x.tokens || x.moves || []).length })) });
  let vx = {}; try { vx = JSON.parse(g.rawExport || '{}') || {}; } catch {}
  let src = null, it = null;
  for (const pl of db.playlists) { if (pl.id === FAIL_PL) continue; const o = (pl.items || []).find(x => x.videoId === vid); if (o) { src = pl; it = o; break; } }
  const ipad = /^ipad-/.test(vid);
  const title = (it && it.title) || vx.file || g.event || vid;
  const note = ipad ? '辨識錯誤；iPad 本機影片檔（' + (vx.file || vid.slice(5)) + '），請在 iPad 頁重新辨識' : '辨識錯誤（使用者標記），可勾選重新辨識';
  const ids = new Set(del.map(x => x.id));
  db.games = db.games.filter(x => !ids.has(x.id));
  const f = addFailed(it ? { ...it, title } : { videoId: vid, title }, src, 'error:辨識錯誤', note);
  f.queued = false; f.redo = !ipad;
  if (it) { it.status = 'error:辨識錯誤'; it.queued = false; it.time = new Date().toISOString(); }
  save();
  console.log('[fail] 標為辨識錯誤', vid, '刪除棋譜', [...ids].join(','));
  s.json({ ok: true, videoId: vid, deleted: [...ids] });
});
app.post('/api/playlists/:id/redo', (q, s) => {
  const pl = db.playlists.find(x => x.id === q.params.id);
  if (!pl) return s.status(404).json({ error: '找不到清單' });
  const b = q.body || {};
  const ids = new Set((Array.isArray(b.videoIds) ? b.videoIds : [b.videoId]).map(String));
  let deleted = 0, queued = 0;
  db.games = db.games.filter(g => { const inf = videoGameInfo(g); if (inf && ids.has(inf.videoId) && !inf.branch && inf.steps <= SHORT_STEPS) { deleted++; return false; } return true; });
  for (const it of pl.items || []) if (ids.has(it.videoId)) { it.queued = true; it.redo = true; it.status = 'redo'; queued++; }
  save();
  s.json({ ok: true, deleted, queued, totalQueued: (pl.items || []).filter(x => x.queued).length });
});
/* V2.9.10：在小棋聖勾選要辨識的影片，影片覆盤 --queue 依序處理 */
app.post('/api/playlists/:id/queue', (q, s) => {
  const pl = db.playlists.find(x => x.id === q.params.id);
  if (!pl) return s.status(404).json({ error: '找不到清單' });
  const b = q.body || {};
  const ids = new Set((Array.isArray(b.videoIds) ? b.videoIds : [b.videoId]).map(String));
  const on = b.on !== false;
  let n = 0;
  const idx = (b.all === true && b.todoOnly && on) ? videoGamesIndex() : null;
  for (const it of pl.items || []) if (!/^(line|ipad)-/.test(it.videoId) && (ids.has(it.videoId) || (b.all === true && !(idx && idx[it.videoId])))) { if (!!it.queued !== on) n++; it.queued = on; }
  if (n) save();
  s.json({ ok: true, changed: n, queued: (pl.items || []).filter(x => x.queued).length });
});
/* V2.9.27：辨識失敗影片清單：下載失敗（error:…）、找不到開局（no_start）、LINE 群組直接上傳的影片檔 */
const FAIL_PL = 'failed-videos';
function isFailStatus(st) { return /^(error|no_start|no_main)/.test(String(st || '')); }
function failReason(st) {
  st = String(st || '');
  if (/^no_start/.test(st)) return '找不到開局（無法辨識）';
  if (/^no_main/.test(st)) return '只有中局擺子（缺主棋譜）';
  if (st === 'line_file') return '群組上傳影片檔（無網址）';
  if (/^error/.test(st)) return /下載失敗|download|HTTPS|timed out|format/i.test(st) ? '無法下載' : '辨識錯誤';
  return st;
}
function failPl() {
  let fp = db.playlists.find(x => x.id === FAIL_PL);
  if (!fp) { fp = { id: FAIL_PL, title: '辨識失敗影片', url: '', items: [], updated_at: '' }; db.playlists.push(fp); }
  return fp;
}
function addFailed(it, src, status, note) {
  const fp = failPl();
  const now = new Date().toISOString();
  let f = fp.items.find(x => x.videoId === it.videoId);
  const reason = failReason(status);
  if (!f) {
    f = { videoId: it.videoId, title: it.title || it.videoId, index: fp.items.length + 1, status: '', note: '', queued: false, redo: false, time: now };
    if (it.url) { f.url = it.url; f.site = it.site || ''; }
    else if (/^[\w-]{11}$/.test(it.videoId)) { f.url = 'https://www.youtube.com/watch?v=' + it.videoId; f.site = 'YouTube'; }
    fp.items.push(f);
  }
  if (src && src.id !== FAIL_PL) { f.srcPl = src.id; f.srcTitle = src.title; f.plTitle = it.plTitle || src.title; }
  f.status = String(status || '').slice(0, 40); f.reason = reason; f.note = String(note || reason).slice(0, 200); f.time = now;
  f.fails = (f.fails || 0) + 1;
  fp.updated_at = now;
  return f;
}
function removeFailed(videoId, status) {
  const fp = db.playlists.find(x => x.id === FAIL_PL); if (!fp) return;
  const f = fp.items.find(x => x.videoId === videoId); if (!f) return;
  fp.items = fp.items.filter(x => x.videoId !== videoId); fp.items.forEach((x, i) => { x.index = i + 1; });
  const src = f.srcPl && db.playlists.find(x => x.id === f.srcPl);
  const o = src && (src.items || []).find(x => x.videoId === videoId);
  if (o) { o.status = status; o.queued = false; o.redo = false; o.time = new Date().toISOString(); }
  fp.updated_at = new Date().toISOString();
}
/* V2.9.41：本機（電腦或 iPad）辨識成功、棋譜已上傳 → 自動移出辨識失敗清單（不必等清單狀態回報） */
function sweepFailed() {
  purgeDead();
  const fp = db.playlists.find(x => x.id === FAIL_PL); if (!fp || !fp.items.length) return 0;
  const idx = videoGamesIndex(); let n = 0;
  for (const f of [...fp.items]) {
    const gs = idx[f.videoId] || [];
    if (gs.some(g => !g.branch && !g.setupOnly && g.steps > SHORT_STEPS)) { removeFailed(f.videoId, 'ok'); n++; }
  }
  if (n) { console.log('[fail] 已辨識成功、移出辨識失敗清單 ' + n + ' 支'); save(); }
  return n;
}
function lineFileFailed(rec) {
  return addFailed({ videoId: 'line-' + rec.id, title: '（LINE ' + (rec.group || '群組') + ' 上傳影片檔 ' + rec.time.slice(0, 16).replace('T', ' ') + '）' }, null, 'line_file', '群組直接上傳的影片檔，沒有網址無法下載；請改貼影片網址');
}
function migrateFailed() {
  let n = 0;
  for (const pl of db.playlists) {
    if (pl.id === FAIL_PL) continue;
    for (const it of pl.items || []) if (isFailStatus(it.status) && !(failPl().items.some(x => x.videoId === it.videoId))) { addFailed(it, pl, it.status, it.note); it.queued = false; n++; }
  }
  for (const r of db.lineInbox) if (r.type === 'video' && !failPl().items.some(x => x.videoId === 'line-' + r.id)) { lineFileFailed(r); n++; }
  if (n) { console.log('[fail] 已移入辨識失敗影片 ' + n + ' 支'); save(); }
}

/* V2.9.23：匯入棋譜貼影片網址（YouTube、FB Reels、IG、TikTok、Bilibili…）→ 放進「匯入影片」清單並勾選，影片覆盤按 Q 下載辨識 */
const IMPORT_PL = 'import-videos';
function videoKey(raw) {
  let u; try { u = new URL(String(raw).trim()); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  const h = u.hostname.replace(/^www\.|^m\.|^mobile\./, '');
  let m;
  if (h === 'youtu.be' && (m = u.pathname.match(/^\/([\w-]{11})/))) return { id: m[1], url: 'https://www.youtube.com/watch?v=' + m[1], site: 'YouTube' };
  if (/(^|\.)youtube\.com$/.test(h)) {
    const v = u.searchParams.get('v') || ((m = u.pathname.match(/^\/(?:shorts|live|embed)\/([\w-]{11})/)) && m[1]);
    if (v && /^[\w-]{11}$/.test(v)) return { id: v, url: 'https://www.youtube.com/watch?v=' + v, site: 'YouTube' };
    return null;
  }
  const site = /facebook\.com$|fb\.watch$/.test(h) ? 'FB' : /instagram\.com$/.test(h) ? 'IG' : /tiktok\.com$/.test(h) ? 'TikTok' : /bilibili\.com$|b23\.tv$/.test(h) ? 'Bilibili' : h;
  const clean = u.origin.replace(/\/\/(m|mobile)\./, '//www.') + u.pathname.replace(/\/+$/, '') + (u.searchParams.get('v') ? '?v=' + u.searchParams.get('v') : '');
  const hash = require('crypto').createHash('sha1').update(clean).digest('hex').slice(0, 10);
  const pre = { FB: 'fb', IG: 'ig', TikTok: 'tt', Bilibili: 'bili' }[site] || 'web';
  return { id: pre + '-' + hash, url: clean, site };
}
function importVideos(urls, title) {
  const b = { title: title || '' };
  let pl = db.playlists.find(x => x.id === IMPORT_PL);
  if (!pl) { pl = { id: IMPORT_PL, title: '匯入影片', url: '', items: [], updated_at: '' }; db.playlists.push(pl); }
  const added = [], bad = [], again = [];
  const idx = videoGamesIndex();
  for (const raw of urls) {
    const k = videoKey(raw);
    if (!k) { bad.push(raw); continue; }
    let it = pl.items.find(x => x.videoId === k.id);
    if (it) { if (!it.queued) { it.queued = true; it.status = it.status || ''; } again.push({ videoId: k.id, done: !!idx[k.id] }); continue; }
    it = { videoId: k.id, url: k.url, site: k.site, title: (String(b.title || '').trim().slice(0, 200)) || (k.site + ' 影片 ' + k.id), index: pl.items.length + 1, status: '', note: '', queued: true, redo: false, time: new Date().toISOString() };
    if (/先手|後手|后手/.test(String(b.title || ''))) it.plTitle = String(b.title).trim().slice(0, 120); // 影片覆盤依標題分先後手
    pl.items.push(it); added.push({ videoId: k.id, site: k.site, url: k.url });
  }
  pl.updated_at = new Date().toISOString();
  if (added.length || again.length) save();
  return { ok: true, added, again, bad, queued: pl.items.filter(x => x.queued).length };
}
app.post('/api/video-import', (q, s) => {
  const b = q.body || {};
  const urls = (Array.isArray(b.urls) ? b.urls : String(b.url || '').split(/\s+/)).map(x => String(x).trim()).filter(Boolean).slice(0, 200);
  if (!urls.length) return s.status(400).json({ error: '請貼影片網址' });
  s.json(importVideos(urls, b.title));
});

/* ===== V2.9.26：LINE 群組機器人 =====
   LINE Developers 的 Messaging API channel → Webhook URL 設 https://<本站>/api/line/webhook
   Render 環境變數：LINE_CHANNEL_SECRET（驗簽，必填）、LINE_CHANNEL_ACCESS_TOKEN（回覆群組，選填）、LINE_INBOX_KEY（Hark 讀取收件匣用）。
   影片網址 → 直接排入「匯入影片」清單；所有文字訊息存 db.lineInbox，由 Hark 每天整理（比賽→行事曆、其他→摘要）。 */
const VIDEO_HOST_RE = /(^|\.)(youtube\.com|youtu\.be|facebook\.com|fb\.watch|instagram\.com|tiktok\.com|bilibili\.com|b23\.tv)$/i;
function lineVideoUrls(text) {
  return (String(text || '').match(/https?:\/\/[^\s<>"'）)】]+/g) || []).filter(u => { try { return VIDEO_HOST_RE.test(new URL(u).hostname); } catch { return false; } });
}
async function lineReply(token, text) {
  if (!process.env.LINE_CHANNEL_ACCESS_TOKEN || !token) return;
  try {
    await fetch('https://api.line.me/v2/bot/message/reply', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + process.env.LINE_CHANNEL_ACCESS_TOKEN }, body: JSON.stringify({ replyToken: token, messages: [{ type: 'text', text: String(text).slice(0, 4900) }] }) });
  } catch (e) { console.error('[line] 回覆失敗', e.message); }
}
async function lineGroupName(gid) {
  if (!gid || !process.env.LINE_CHANNEL_ACCESS_TOKEN) return '';
  const g = db.lineGroups[gid]; if (g && g.name) return g.name;
  try {
    const r = await fetch('https://api.line.me/v2/bot/group/' + encodeURIComponent(gid) + '/summary', { headers: { Authorization: 'Bearer ' + process.env.LINE_CHANNEL_ACCESS_TOKEN } });
    if (r.ok) { const j = await r.json(); db.lineGroups[gid] = { ...(db.lineGroups[gid] || {}), name: j.groupName || '' }; return j.groupName || ''; }
  } catch {}
  return '';
}
let lineLast = { at: null, events: 0, error: '' };
app.post('/api/line/webhook', async (q, s) => {
  const secret = process.env.LINE_CHANNEL_SECRET;
  if (!secret) return s.status(503).json({ error: 'LINE_CHANNEL_SECRET 未設定' });
  const sig = q.get('x-line-signature') || '';
  const calc = require('crypto').createHmac('sha256', secret).update(q.rawBody || Buffer.from('')).digest('base64');
  let okSig = false; try { okSig = sig.length === calc.length && require('crypto').timingSafeEqual(Buffer.from(sig), Buffer.from(calc)); } catch {}
  if (!okSig) { lineLast = { at: new Date().toISOString(), events: 0, error: '簽章不符' }; return s.status(401).json({ error: 'bad signature' }); }
  const events = Array.isArray(q.body && q.body.events) ? q.body.events : [];
  s.json({ ok: true }); // 先回 200，避免 LINE 逾時
  let changed = false;
  for (const ev of events) {
    try {
      const src = ev.source || {}; const gid = src.groupId || src.roomId || '';
      if (ev.type === 'join' && gid) { db.lineGroups[gid] = { ...(db.lineGroups[gid] || {}), joined: new Date(ev.timestamp || Date.now()).toISOString() }; await lineGroupName(gid); changed = true; continue; }
      if (ev.type !== 'message' || !ev.message) continue;
      const m = ev.message; const id = String(m.id || ev.webhookEventId || Date.now());
      if (db.lineInbox.some(x => x.id === id)) continue;
      const rec = { id, time: new Date(ev.timestamp || Date.now()).toISOString(), groupId: gid, group: await lineGroupName(gid), userId: src.userId || '', type: m.type, text: m.type === 'text' ? String(m.text || '').slice(0, 4000) : '', videos: [], done: false };
      if (m.type === 'text') {
        const urls = lineVideoUrls(m.text);
        if (urls.length) {
          const r = importVideos(urls, rec.text.replace(/https?:\/\/\S+/g, '').trim().slice(0, 120));
          rec.videos = [...r.added.map(x => x.videoId), ...r.again.map(x => x.videoId)];
          // V2.9.43：使用者要求群組不顯示「已排入辨識」回覆，靜默排入
        }
      } else if (m.type === 'video') { rec.text = '（群組內上傳影片檔，機器人無法排入辨識，已放到「辨識失敗影片」；請改貼影片網址）'; lineFileFailed(rec); }
      else if (m.type === 'image') rec.text = '（圖片）';
      else if (m.type === 'file') rec.text = '（檔案：' + (m.fileName || '') + '）';
      else if (m.type === 'sticker') continue;
      db.lineInbox.push(rec); changed = true;
    } catch (e) { console.error('[line] 事件處理失敗', e.message); lineLast.error = e.message; }
  }
  if (db.lineInbox.length > 3000) db.lineInbox = db.lineInbox.slice(-3000);
  lineLast = { at: new Date().toISOString(), events: events.length, error: lineLast.error && changed ? lineLast.error : '' };
  if (changed) save();
});
/* V2.9.28：LINE 群組上傳的影片檔，透過 LINE 內容 API 轉播（LINE 只保留一段時間，過期就讀不到） */
app.get('/api/line/video/:id', async (q, s) => {
  const id = String(q.params.id || '');
  if (!/^\d{5,30}$/.test(id) || !db.lineInbox.some(x => x.id === id && x.type === 'video')) return s.status(404).send('找不到這支影片');
  if (!process.env.LINE_CHANNEL_ACCESS_TOKEN) return s.status(503).send('LINE_CHANNEL_ACCESS_TOKEN 未設定');
  try {
    const h = { Authorization: 'Bearer ' + process.env.LINE_CHANNEL_ACCESS_TOKEN };
    if (q.get('range')) h.Range = q.get('range');
    const r = await fetch('https://api-data.line.me/v2/bot/message/' + id + '/content', { headers: h });
    if (r.status === 202) return s.status(202).send('LINE 還在處理這支影片，稍後再試');
    if (!r.ok && r.status !== 206) return s.status(r.status === 404 ? 410 : 502).send(r.status === 404 ? 'LINE 已不保留這支影片（過期）' : ('LINE 回應 ' + r.status));
    s.status(r.status);
    for (const k of ['content-type', 'content-length', 'content-range', 'accept-ranges']) { const v = r.headers.get(k); if (v) s.set(k, v); }
    const { Readable } = require('stream');
    Readable.fromWeb(r.body).pipe(s);
  } catch (e) { if (!s.headersSent) s.status(502).send('讀取失敗：' + e.message); }
});
function lineKeyOk(q) { const k = process.env.LINE_INBOX_KEY; return !!k && (q.get('x-inbox-key') === k); }
app.get('/api/line/status', (q, s) => s.json({ secret: !!process.env.LINE_CHANNEL_SECRET, token: !!process.env.LINE_CHANNEL_ACCESS_TOKEN, inboxKey: !!process.env.LINE_INBOX_KEY, groups: Object.keys(db.lineGroups).length, pending: db.lineInbox.filter(x => !x.done).length, last: lineLast }));
app.get('/api/line/inbox', (q, s) => {
  if (!lineKeyOk(q)) return s.status(401).json({ error: '需要 x-inbox-key' });
  const all = q.query.all === '1';
  const items = db.lineInbox.filter(x => all || !x.done).slice(-500);
  s.json({ items, groups: db.lineGroups });
});
app.post('/api/line/inbox/ack', (q, s) => {
  if (!lineKeyOk(q)) return s.status(401).json({ error: '需要 x-inbox-key' });
  const ids = new Set((q.body && q.body.ids || []).map(String)); let n = 0;
  for (const x of db.lineInbox) if (ids.has(x.id) && !x.done) { x.done = true; x.doneAt = new Date().toISOString(); n++; }
  if (n) save();
  s.json({ ok: true, acked: n });
});
app.get('/api/queue', (q, s) => {
  const out = [];
  for (const pl of db.playlists) for (const it of pl.items || []) if (it.queued && !/^(line|ipad)-/.test(it.videoId))
    out.push({ playlistId: pl.id, playlistTitle: it.plTitle || pl.title, videoId: it.videoId, title: it.title, index: it.index, status: it.status || '', redo: !!it.redo, url: it.url || '' });
  s.json({ items: out });
});
app.delete('/api/playlists/:id', (q, s) => {
  const id = q.params.id, n = db.playlists.length;
  db.playlists = db.playlists.filter(x => x.id !== id);
  const removed = n - db.playlists.length;
  if (removed) { if (id !== IMPORT_PL && id !== FAIL_PL && !db.plRemoved.includes(id)) db.plRemoved.push(id); save(); }
  s.json({ ok: true, removed });
});
/* V2.9.41：從清單刪除影片（只移出清單，已辨識的棋譜保留；重新同步不會再加回） */
app.post('/api/playlists/:id/remove', (q, s) => {
  const pl = db.playlists.find(x => x.id === q.params.id);
  if (!pl) return s.status(404).json({ error: '找不到清單' });
  const ids = new Set((Array.isArray((q.body || {}).videoIds) ? q.body.videoIds : []).map(String));
  if (!ids.size) return s.status(400).json({ error: '需要 videoIds' });
  const n = (pl.items || []).length;
  // V2.9.46：從「辨識失敗影片」刪除 → 回到原清單（原分類）當未覆盤影片，不再被移回失敗清單
  if (pl.id === FAIL_PL) for (const f of (pl.items || []).filter(it => ids.has(String(it.videoId)))) {
    const src = f.srcPl && db.playlists.find(x => x.id === f.srcPl); if (!src) continue;
    src.items = src.items || [];
    if (deadTitle(f.title)) { src.items = src.items.filter(x => x.videoId !== f.videoId); src.items.forEach((it, i) => { it.index = i + 1; }); src.removedIds = [...new Set([...(src.removedIds || []), f.videoId])].slice(-5000); src.updated_at = new Date().toISOString(); continue; }
    let o = src.items.find(x => x.videoId === f.videoId);
    if (!o) { o = { videoId: f.videoId, title: f.title, index: src.items.length + 1, queued: false, redo: false }; if (f.url && !/^[\w-]{11}$/.test(f.videoId)) { o.url = f.url; o.site = f.site || ''; } src.items.push(o); }
    if (src.removedIds) src.removedIds = src.removedIds.filter(x => x !== f.videoId);
    o.status = ''; o.note = ''; o.queued = false; o.redo = false; o.time = new Date().toISOString(); src.updated_at = o.time;
  }
  pl.items = (pl.items || []).filter(it => !ids.has(String(it.videoId)));
  const removed = n - pl.items.length;
  if (removed) {
    if (pl.id !== IMPORT_PL && pl.id !== FAIL_PL) pl.removedIds = [...new Set([...(pl.removedIds || []), ...ids])].slice(-5000);
    pl.items.forEach((it, i) => { it.index = i + 1; });
    pl.updated_at = new Date().toISOString(); save();
  }
  s.json({ ok: true, removed, total: pl.items.length });
});

/* ===== V2.9.9：YouTube 搜尋（整合自 xiang-video-search）與手動開局標記 ===== */
const VIDEO_OPENINGS = {
  '先手': ['中炮起手', '順炮', '列炮', '屏風馬', '反宮馬', '仙人指路', '飛相局', '起馬局', '過宮炮', '士角炮'],
  '後手': ['屏風馬應中炮', '反宮馬應中炮', '順炮應中炮', '列炮應中炮', '單提馬', '卒底炮', '後補列炮', '其他應法']
};
const ytCache = new Map();
app.get('/api/yt/config', (q, s) => s.json({ apiKey: !!process.env.YOUTUBE_API_KEY, channel: !!process.env.CHANNEL_ID, openings: VIDEO_OPENINGS }));
app.get('/api/yt/search', async (q, s) => {
  const key = process.env.YOUTUBE_API_KEY;
  if (!key) return s.status(503).json({ error: '小棋聖尚未設定 YOUTUBE_API_KEY（Render → Environment）' });
  const term = String(q.query.q || '').trim().slice(0, 100);
  const scope = q.query.scope === 'all' ? 'all' : 'channel';
  const pageToken = String(q.query.pageToken || '').slice(0, 100);
  if (!term) return s.status(400).json({ error: '請輸入關鍵字' });
  if (scope === 'channel' && !process.env.CHANNEL_ID) return s.status(503).json({ error: '小棋聖尚未設定 CHANNEL_ID（Render → Environment）' });
  const ck = scope + '|' + term + '|' + pageToken;
  const hit = ytCache.get(ck);
  const idx = videoGamesIndex();
  const decorate = d => ({ ...d, items: d.items.map(it => ({ ...it, games: idx[it.videoId] || [], tag: db.videoTags[it.videoId] || null })) });
  if (hit && Date.now() - hit.t < 3600e3) return s.json(decorate(hit.d));
  const u = new URL('https://www.googleapis.com/youtube/v3/search');
  u.search = new URLSearchParams({ part: 'snippet', type: 'video', maxResults: '25', q: term, key, ...(scope === 'channel' ? { channelId: process.env.CHANNEL_ID, order: 'date' } : {}), ...(pageToken ? { pageToken } : {}) }).toString();
  try {
    const r = await fetch(u, { signal: AbortSignal.timeout(20000) });
    const j = await r.json();
    if (!r.ok) {
      const reason = j?.error?.errors?.[0]?.reason || '';
      return s.status(r.status).json({ error: reason === 'quotaExceeded' ? '今天的 YouTube 搜尋額度用完了（每天約 100 次），明天再試' : ('YouTube 回應錯誤：' + (j?.error?.message || r.status)) });
    }
    const d = {
      nextPageToken: j.nextPageToken || '', total: j.pageInfo?.totalResults || 0,
      items: (j.items || []).filter(x => x.id?.videoId).map(x => ({
        videoId: x.id.videoId, title: x.snippet?.title || '', channel: x.snippet?.channelTitle || '',
        published: (x.snippet?.publishedAt || '').slice(0, 10), thumb: x.snippet?.thumbnails?.default?.url || ''
      }))
    };
    ytCache.set(ck, { t: Date.now(), d });
    if (ytCache.size > 300) ytCache.delete(ytCache.keys().next().value);
    s.json(decorate(d));
  } catch (e) {
    s.status(502).json({ error: '連不上 YouTube：' + e.message });
  }
});
app.get('/api/video-tags', (q, s) => {
  const idx = videoGamesIndex();
  const items = Object.entries(db.videoTags).map(([videoId, t]) => ({ videoId, ...t, games: idx[videoId] || [] }))
    .sort((a, b) => String(b.time || '').localeCompare(String(a.time || '')));
  s.json({ items, openings: VIDEO_OPENINGS });
});
app.post('/api/video-tags', (q, s) => {
  const b = q.body || {};
  const videoId = String(b.videoId || '').trim();
  if (!/^[\w-]{6,20}$/.test(videoId)) return s.status(400).json({ error: 'videoId 不正確' });
  const side = String(b.side || '').trim(), opening = String(b.opening || '').trim().slice(0, 40);
  if (!opening) { delete db.videoTags[videoId]; save(); return s.json({ ok: true, removed: true }); }
  db.videoTags[videoId] = { side: side === '後手' ? '後手' : '先手', opening, title: String(b.title || '').slice(0, 200), time: new Date().toISOString() };
  save();
  s.json({ ok: true, tag: db.videoTags[videoId] });
});

app.post('/api/import-history', (q, s) => {
  const incoming = Array.isArray(q.body?.games) ? q.body.games : [];
  let added = 0, updated = 0;
  for (const g of incoming) {
    const tokens = Array.isArray(g.tokens) ? g.tokens : (Array.isArray(g.moves) ? g.moves.map(m => typeof m === 'string' ? m : m.notation).filter(Boolean) : []);
    const r = addGame({
      red: g.red || (g.side === '先手' ? g.name : '未知紅方') || '未知紅方',
      black: g.black || (g.side === '後手' ? g.name : '未知黑方') || '未知黑方',
      tokens,
      moves: g.exactMoves || tokens,
      exactMoves: g.exactMoves || null,
      opening: g.cat || g.opening || '未分類',
      source: g.meta?.master ? 'master-sync' : 'history-import',
      event: g.name || g.event || '歷史棋譜',
      date: g.date || new Date().toISOString().slice(0, 10),
      result: g.result || g.meta?.result || ''
    });
    if (r.duplicate) updated++;
    else added++;
  }
  save();
  s.json({ ok: true, added, updated, stats: { games: db.games.length, players: db.players.length } });
});

app.patch('/api/games/:id', (q, s) => {
  const g = db.games.find(x => String(x.id) === String(q.params.id));
  if (!g) return s.status(404).json({ error: '找不到棋譜' });
  if (q.body.opening !== undefined) g.opening = String(q.body.opening || '').trim();
  if (q.body.red !== undefined) g.red = String(q.body.red || '').trim();
  if (q.body.black !== undefined) g.black = String(q.body.black || '').trim();
  if (q.body.result !== undefined) g.result = String(q.body.result || '').trim();
  if (q.body.event !== undefined) g.event = String(q.body.event || '').trim();
  if (q.body.videoId) { /* V2.9.41：手動把棋譜對到某支影片（例如 iPad 檔名 videoplayback.mp4） */
    let vx = {}; try { vx = JSON.parse(g.rawExport || '{}') || {}; } catch {}
    if (vx.videoId && vx.videoId !== q.body.videoId && !vx.ipadId) vx.ipadId = vx.videoId;
    vx.videoId = String(q.body.videoId).slice(0, 80); g.rawExport = JSON.stringify(vx);
    try { sweepFailed(); } catch {}
  }
  save();
  s.json({ ok: true, game: g });
});

app.get('/api/dpxq/source', (q, s) => s.json({ name: '東萍象棋網', url: DPXQ_BASE, policy: `只同步預設大師或使用者搜尋的棋手；不做全站同步。預設最多 ${MAX_PLAYER_PAGES} 頁、${MAX_PLAYER_GAMES} 盤。` }));
app.get('/api/dpxq/masters', (q, s) => s.json({ items: MASTER_PLAYERS, baseUrl: DPXQ_BASE, maxPages: MAX_PLAYER_PAGES, maxGames: MAX_PLAYER_GAMES }));
app.get('/api/dpxq/progress', (q, s) => s.json(syncJob || { running: false }));

async function handleDpxqTest(q, s) {
  const t0 = Date.now();
  try {
    const rawUrl = q.body?.url || q.query?.url || DPXQ_BASE;
    const url = normalizeDpxqUrl(rawUrl);
    const html = await fetchDpxqHtml(url);
    const ms = Date.now() - t0;
    const titleMatch = html.match(/<title>([\s\S]*?)<\/title>/i);
    const title = titleMatch ? htmlDecode(titleMatch[1].trim()) : '東萍象棋網';
    const indexGames = (html.match(/view\(['"]?owner=/gi) || []).length;
    const dhtmlxqBlocks = (html.match(/\[DhtmlXQ_movelist\]/gi) || []).length;
    s.json({
      ok: true,
      title,
      url,
      ms,
      indexGames,
      dhtmlxqBlocks,
      message: `連線成功 (${ms}ms)，取得頁面標題：${title}`
    });
  } catch (e) {
    s.status(502).json({ ok: false, error: e.message });
  }
}
app.get('/api/dpxq/test', handleDpxqTest);
app.post('/api/dpxq/test', handleDpxqTest);

async function discoverPlayerPages(player, maxPages = MAX_PLAYER_PAGES, maxGames = MAX_PLAYER_GAMES) {
  const simpPlayer = toSimp(player);
  const foundUrls = [];
  const seen = new Set();
  const owners = ['大师对局', ''];

  for (const owner of owners) {
    for (const side of ['red', 'black']) {
      for (let page = 1; page <= maxPages; page++) {
        if (foundUrls.length >= maxGames) break;
        const redVal = side === 'red' ? simpPlayer : '';
        const blackVal = side === 'black' ? simpPlayer : '';
        const qs = `site=www.dpxq.com&owner=${gbkEncodeUrl(owner)}&e=&p=&red=${gbkEncodeUrl(redVal)}&black=${gbkEncodeUrl(blackVal)}&result=&title=&date=&class=&event=&open=&order=&page=${page}`;
        const searchUrl = `http://www.dpxq.com/hldcg/search/search.asp?${qs}`;

        try {
          const html = await fetchDpxqHtml(searchUrl);
          const idMatches = [...html.matchAll(/javascript:view\(['"]?(owner=\w+&id=\d+)/gi)];
          if (!idMatches.length) break;

          let newCount = 0;
          for (const m of idMatches) {
            const u = `http://www.dpxq.com/hldcg/search/view.asp?${m[1]}`;
            if (!seen.has(u)) {
              seen.add(u);
              foundUrls.push(u);
              newCount++;
              if (foundUrls.length >= maxGames) break;
            }
          }
          if (newCount === 0) break;
        } catch (e) {
          if (e && e.code === 'DPXQ_LOGIN') throw e;
          break;
        }
      }
      if (foundUrls.length >= maxGames) break;
    }
    if (foundUrls.length > 0) break;
  }

  return foundUrls.slice(0, maxGames);
}

async function syncPlayer(player) {
  player = String(player || '').trim();
  if (!player) throw new Error('請提供棋手姓名');

  emitProgress({ message: `正在搜尋 ${player} 的棋譜（最多 ${MAX_PLAYER_PAGES} 頁／${MAX_PLAYER_GAMES} 盤）…` });
  const urls = await discoverPlayerPages(player, MAX_PLAYER_PAGES, MAX_PLAYER_GAMES);
  if (!urls.length) throw new Error(`東萍搜尋頁沒有找到「${player}」的可用棋譜連結`);

  let added = 0, duplicates = 0, errors = 0, processed = 0;
  const results = [];

  for (let i = 0; i < urls.length; i++) {
    if (processed >= MAX_PLAYER_GAMES) break;
    const u = urls[i];
    emitProgress({
      processed,
      total: urls.length,
      added,
      duplicates,
      errors,
      message: `同步 ${player} 中：第 ${i + 1}/${urls.length} 盤 (${added} 新增, ${duplicates} 重複)`
    });

    try {
      const r = await importOne(u);
      for (const x of r.results || []) {
        processed++;
        if (x.duplicate) duplicates++;
        else added++;
        results.push(x);
        if (processed >= MAX_PLAYER_GAMES) break;
      }
    } catch (e) {
      errors++;
      results.push({ ok: false, url: u, error: e.message });
    }
  }

  ensurePlayer(player);
  save();
  return { player, pagesChecked: MAX_PLAYER_PAGES, discovered: urls.length, processed, added, duplicates, errors, results };
}

app.post('/api/dpxq/sync/start', async (q, s) => {
  if (syncJob?.running) return s.status(409).json({ error: '已有同步工作執行中' });
  const player = String(q.body?.player || '').trim();
  const maxPages = Math.min(100, Math.max(1, Number(q.body?.maxPages || MAX_PLAYER_PAGES)));
  const url = normalizeDpxqUrl(q.body?.url || DPXQ_BASE);

  syncJob = {
    status: 'running',
    running: true,
    progress: 10,
    mode: player ? 'player' : 'url',
    player,
    url,
    maxPages,
    pagesDone: 0,
    found: 0,
    detailDone: 0,
    detailTotal: 0,
    processed: 0,
    added: 0,
    updated: 0,
    duplicates: 0,
    playable: 0,
    errors: 0,
    message: player ? `準備同步「${player}」棋譜（最多 ${maxPages} 頁）…` : '準備自動分頁同步…'
  };
  emitProgress({});
  s.json({ ok: true, stats: syncJob });

  (async () => {
    try {
      if (player) {
        const r = await syncPlayer(player);
        Object.assign(syncJob, {
          status: 'done',
          running: false,
          progress: 100,
          added: r.added,
          updated: r.duplicates,
          duplicates: r.duplicates,
          playable: r.added,
          errors: r.errors,
          processed: r.processed,
          found: r.discovered,
          detailDone: r.processed,
          detailTotal: r.discovered,
          message: `${player} 同步完成：新增 ${r.added}、重複/更新 ${r.duplicates}、失敗 ${r.errors}`
        });
      } else {
        const r = await importOne(url);
        const rr = r.results || [];
        const added = rr.filter(x => !x.duplicate).length;
        const dups = rr.filter(x => x.duplicate).length;
        Object.assign(syncJob, {
          status: 'done',
          running: false,
          progress: 100,
          added,
          updated: dups,
          duplicates: dups,
          playable: added,
          errors: 0,
          processed: rr.length,
          found: rr.length,
          detailDone: rr.length,
          detailTotal: rr.length,
          message: `同步完成：新增 ${added}、重複/更新 ${dups}`
        });
      }
      emitProgress({});
    } catch (e) {
      Object.assign(syncJob, {
        status: 'error',
        running: false,
        error: e.message,
        message: e.message
      });
      emitProgress({});
    }
  })();
});

app.get('/api/dpxq/sync/status', (q, s) => {
  if (!syncJob) return s.json({ status: 'idle', progress: 0, message: '尚未開始同步' });
  const pct = syncJob.running
    ? (syncJob.detailTotal ? Math.min(95, Math.round((syncJob.detailDone / syncJob.detailTotal) * 100)) : (syncJob.progress || 10))
    : (syncJob.status === 'done' ? 100 : 0);
  s.json({
    status: syncJob.status || (syncJob.running ? 'running' : 'idle'),
    progress: pct,
    pagesDone: syncJob.pagesDone || 0,
    maxPages: syncJob.maxPages || MAX_PLAYER_PAGES,
    found: syncJob.found || syncJob.processed || 0,
    detailDone: syncJob.detailDone || syncJob.processed || 0,
    detailTotal: syncJob.detailTotal || syncJob.processed || 0,
    added: syncJob.added || 0,
    updated: syncJob.updated || syncJob.duplicates || 0,
    playable: syncJob.playable || syncJob.added || 0,
    errors: syncJob.errors || 0,
    player: syncJob.player || '',
    currentUrl: syncJob.url || '',
    message: syncJob.message || '',
    error: syncJob.error || ''
  });
});

app.post('/api/dpxq/sync/cancel', (q, s) => {
  if (syncJob) {
    syncJob.running = false;
    syncJob.status = 'cancelled';
    syncJob.message = '使用者已手動停止同步';
    emitProgress({});
  }
  s.json({ ok: true });
});

app.post('/api/dpxq/sync-player', async (q, s) => {
  if (syncJob?.running) return s.status(409).json({ error: '已有同步工作執行中' });
  const player = String(q.body?.player || '').trim();
  if (!player) return s.status(400).json({ error: '請提供棋手姓名' });

  syncJob = {
    running: true,
    mode: 'player',
    player,
    processed: 0,
    added: 0,
    duplicates: 0,
    errors: 0,
    pages: 0,
    message: `準備同步 ${player}（最多 ${MAX_PLAYER_PAGES} 頁／${MAX_PLAYER_GAMES} 盤）`
  };
  emitProgress({});

  try {
    const r = await syncPlayer(player);
    Object.assign(syncJob, r, {
      running: false,
      message: `${player} 完成：新增 ${r.added}、重複 ${r.duplicates}、失敗 ${r.errors}`
    });
    emitProgress({});
    s.json({ ok: true, stats: syncJob, results: r.results });
  } catch (e) {
    syncJob.running = false;
    syncJob.errors = (syncJob.errors || 0) + 1;
    syncJob.message = e.message;
    emitProgress({});
    s.status(502).json({ ok: false, stats: syncJob, error: e.message });
  }
});

app.post('/api/dpxq/import', async (q, s) => {
  if (syncJob?.running) return s.status(409).json({ error: '已有同步工作執行中' });
  const url = normalizeDpxqUrl(q.body?.url);
  if (!url) return s.status(400).json({ error: '請提供東萍網址' });

  syncJob = { running: true, url, processed: 0, added: 0, duplicates: 0, errors: 0, message: '開啟東萍中…' };
  emitProgress({});

  try {
    let last;
    for (let i = 1; i <= 3; i++) {
      try {
        syncJob.message = `第 ${i}/3 次：開啟東萍並解析棋譜`;
        emitProgress({});
        last = await importOne(url);
        break;
      } catch (e) {
        syncJob.errors++;
        syncJob.message = e.message;
        if (i < 3) await new Promise(r => setTimeout(r, i * 1000));
        else throw e;
      }
    }
    const rr = last.results || [];
    syncJob.processed = rr.length;
    syncJob.added = rr.filter(x => !x.duplicate).length;
    syncJob.duplicates = rr.filter(x => x.duplicate).length;
    syncJob.running = false;
    syncJob.message = `完成：新增 ${syncJob.added}、重複 ${syncJob.duplicates}、錯誤 ${syncJob.errors}`;
    emitProgress({});
    s.json({ ok: true, stats: syncJob, results: rr });
  } catch (e) {
    syncJob.running = false;
    syncJob.message = e.message;
    emitProgress({});
    s.status(502).json({ ok: false, stats: syncJob, error: e.message });
  }
});

app.get('/api/opening/classify', (q, s) => s.json({ opening: classifyOpening(String(q.query.moves || '').split(/\s+/)) }));

// V2.9.23：/api 找不到路由或程式出錯時一律回 JSON，不再回首頁 HTML（避免前端顯示 Unexpected token '<'）
app.use('/api', (req, res) => res.status(404).json({ error: '找不到 API：' + req.method + ' ' + req.originalUrl }));
app.use((err, req, res, next) => {
  console.error('[api error]', req.method, req.originalUrl, err && err.stack || err);
  if (res.headersSent) return next(err);
  res.status(500).json({ error: '伺服器錯誤：' + (err && err.message || err) });
});

// Express 5：SPA fallback
app.use((req, res) => res.sendFile(path.join(ROOT, 'public', 'index.html')));

loadPg().finally(() => { try { migrateFailed(); purgeDead(); relinkAllIpad(); sweepFailed(); } catch (e) { console.error('[fail] 移轉失敗', e.message); } }).finally(() => server.listen(PORT, '0.0.0.0', () => console.log(`xiangqi-web-suite ${DISPLAY_VERSION} listening on ${PORT}（儲存：${pgReady ? 'Neon Postgres' : '本機 JSON'}）`)));

