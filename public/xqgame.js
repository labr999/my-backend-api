/* 象棋規則、中文棋譜與影片追蹤器（瀏覽器／Node 共用）
 * 座標同 xq_core.py：b[r][c]，r=0 黑方底線、r=9 紅方底線；大寫紅、小寫黑。
 */
(function (root) {
  const START_FEN = 'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w';
  const RED = { K: '帥', A: '仕', B: '相', N: '馬', R: '車', C: '炮', P: '兵' };
  const BLK = { k: '將', a: '士', b: '象', n: '馬', r: '車', c: '炮', p: '卒' };
  const CN = '零一二三四五六七八九';
  const LIMIT = { K: 1, A: 2, B: 2, N: 2, R: 2, C: 2, P: 5 };
  const isUp = p => p && p === p.toUpperCase();

  function fromFen(fen) {
    const [pl, t] = fen.split(' ');
    const b = pl.split('/').map(row => { const l = []; for (const ch of row) { if (/\d/.test(ch)) for (let i = 0; i < +ch; i++) l.push(null); else l.push(ch); } return l; });
    return { b, turn: t === 'b' ? 'b' : 'w' };
  }
  function toFen(pos) {
    return pos.b.map(row => { let s = '', e = 0; for (const p of row) { if (!p) e++; else { if (e) { s += e; e = 0; } s += p; } } return s + (e ? e : ''); }).join('/') + ' ' + pos.turn + ' - - 0 1';
  }
  const copy = pos => ({ b: pos.b.map(r => r.slice()), turn: pos.turn });
  function make(pos, mv) {
    const q = copy(pos), [[r1, c1], [r2, c2]] = mv;
    q.b[r2][c2] = q.b[r1][c1]; q.b[r1][c1] = null; q.turn = pos.turn === 'w' ? 'b' : 'w'; return q;
  }
  function pseudo(pos, side) {
    const b = pos.b, mine = p => p && (side === 'w' ? isUp(p) : !isUp(p)), res = [];
    for (let r = 0; r < 10; r++) for (let c = 0; c < 9; c++) {
      const p = b[r][c]; if (!mine(p)) continue;
      const t = p.toUpperCase(), tg = [];
      if (t === 'R' || t === 'C') {
        for (const [dr, dc] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          let rr = r + dr, cc = c + dc, j = false;
          while (rr >= 0 && rr < 10 && cc >= 0 && cc < 9) {
            const q = b[rr][cc];
            if (t === 'R') { if (!q) tg.push([rr, cc]); else { if (!mine(q)) tg.push([rr, cc]); break; } }
            else if (!j) { if (!q) tg.push([rr, cc]); else j = true; }
            else if (q) { if (!mine(q)) tg.push([rr, cc]); break; }
            rr += dr; cc += dc;
          }
        }
      } else if (t === 'N') {
        for (const [dr, dc, lr, lc] of [[2, 1, 1, 0], [2, -1, 1, 0], [-2, 1, -1, 0], [-2, -1, -1, 0], [1, 2, 0, 1], [-1, 2, 0, 1], [1, -2, 0, -1], [-1, -2, 0, -1]]) {
          const rr = r + dr, cc = c + dc;
          if (rr >= 0 && rr < 10 && cc >= 0 && cc < 9 && !b[r + lr][c + lc]) tg.push([rr, cc]);
        }
      } else if (t === 'B') {
        for (const [dr, dc] of [[2, 2], [2, -2], [-2, 2], [-2, -2]]) {
          const rr = r + dr, cc = c + dc;
          if (rr < 0 || rr > 9 || cc < 0 || cc > 8) continue;
          if (side === 'w' ? rr < 5 : rr > 4) continue;
          if (!b[r + dr / 2][c + dc / 2]) tg.push([rr, cc]);
        }
      } else if (t === 'A' || t === 'K') {
        const ds = t === 'A' ? [[1, 1], [1, -1], [-1, 1], [-1, -1]] : [[1, 0], [-1, 0], [0, 1], [0, -1]];
        for (const [dr, dc] of ds) { const rr = r + dr, cc = c + dc; if (cc >= 3 && cc <= 5 && (side === 'w' ? rr >= 7 && rr <= 9 : rr >= 0 && rr <= 2)) tg.push([rr, cc]); }
      } else if (t === 'P') {
        const rr = r + (side === 'w' ? -1 : 1); if (rr >= 0 && rr < 10) tg.push([rr, c]);
        if (side === 'w' ? r <= 4 : r >= 5) for (const cc of [c - 1, c + 1]) if (cc >= 0 && cc < 9) tg.push([r, cc]);
      }
      for (const [rr, cc] of tg) if (!mine(b[rr][cc])) res.push([[r, c], [rr, cc]]);
    }
    return res;
  }
  function findKing(pos, side) { const k = side === 'w' ? 'K' : 'k'; for (let r = 0; r < 10; r++) for (let c = 3; c < 6; c++) if (pos.b[r][c] === k) return [r, c]; return null; }
  function inCheck(pos, side) {
    const kp = findKing(pos, side); if (!kp) return true;
    const other = side === 'w' ? 'b' : 'w', ok = findKing(pos, other);
    if (ok && ok[1] === kp[1]) { const lo = Math.min(ok[0], kp[0]), hi = Math.max(ok[0], kp[0]); let clear = true; for (let r = lo + 1; r < hi; r++) if (pos.b[r][kp[1]]) { clear = false; break; } if (clear) return true; }
    return pseudo(pos, other).some(m => m[1][0] === kp[0] && m[1][1] === kp[1]);
  }
  function legal(pos, side) { side = side || pos.turn; const p2 = { b: pos.b, turn: side }; return pseudo(p2, side).filter(m => !inCheck(make(p2, m), side)); }
  function moveCn(pos, mv) {
    const [[r1, c1], [r2, c2]] = mv, p = pos.b[r1][c1], red = isUp(p), name = red ? RED[p] : BLK[p];
    const fnum = c => red ? 9 - c : c + 1, num = n => red ? CN[n] : String(n);
    const same = []; for (let r = 0; r < 10; r++) if (pos.b[r][c1] === p) same.push(r);
    let prefix = null;
    if (same.length >= 2) {
      const order = red ? same : same.slice().reverse(), i = order.indexOf(r1);
      prefix = order.length === 2 ? (i === 0 ? '前' : '後') : order.length === 3 ? '前中後'[i] : (red ? CN[i + 1] : String(i + 1));
    }
    const head = prefix ? prefix + name : name + num(fnum(c1));
    let act, n;
    if (r1 === r2) { act = '平'; n = fnum(c2); }
    else { act = ((red ? r2 < r1 : r2 > r1) ? '進' : '退'); n = 'NBA'.includes(p.toUpperCase()) ? fnum(c2) : Math.abs(r2 - r1); }
    return head + act + num(n);
  }
  function isMate(pos) { return legal(pos).length === 0; }
  function sane(pos) {
    const cnt = {};
    for (let r = 0; r < 10; r++) for (let c = 0; c < 9; c++) {
      const p = pos.b[r][c]; if (!p) continue;
      if (!squareOk(p, r, c)) return false;
      cnt[p] = (cnt[p] || 0) + 1; if (cnt[p] > LIMIT[p.toUpperCase()]) return false;
    }
    return cnt.K === 1 && cnt.k === 1;
  }
  function squareOk(p, r, c) {
    const t = p.toUpperCase(), red = isUp(p);
    if (t === 'K' || t === 'A') { if (c < 3 || c > 5) return false; if (red ? r < 7 : r > 2) return false; if (t === 'A' && (r + c) % 2 !== (red ? 0 : 1) ) return false; }
    if (t === 'B') { const ok = red ? [[9, 2], [9, 6], [7, 0], [7, 4], [7, 8], [5, 2], [5, 6]] : [[0, 2], [0, 6], [2, 0], [2, 4], [2, 8], [4, 2], [4, 6]]; if (!ok.some(([a, b]) => a === r && b === c)) return false; }
    if (t === 'P') { if (red ? r > 6 : r < 3) return false; if ((red ? r >= 5 : r <= 4) && c % 2 === 1) return false; }
    return true;
  }
  function rowsToPos(rows, turn) {
    const b = rows.map(s => Array.from(s).map(ch => (ch === '.' || ch === 'x') ? null : ch));
    return { b, turn: turn || 'w' };
  }
  function mismatch(rows, pos) {
    let d = 0;
    for (let r = 0; r < 10; r++) for (let c = 0; c < 9; c++) { const o = rows[r][c]; if (o === 'x') continue; const p = pos.b[r][c] || '.'; if (o !== p) d++; }
    return d;
  }
  function morePieces(p, q) { const c = {}; for (let r = 0; r < 10; r++) for (let x = 0; x < 9; x++) { if (q.b[r][x]) c[q.b[r][x]] = (c[q.b[r][x]] || 0) + 1; if (p.b[r][x]) c[p.b[r][x]] = (c[p.b[r][x]] || 0) - 1; } return Object.values(c).some(v => v < 0); }
  const hiddenCount = rows => rows.reduce((n, s) => n + (s.match(/x/g) || []).length, 0);
  function sameObs(a, b) { if (!a || !b) return false; for (let r = 0; r < 10; r++) for (let c = 0; c < 9; c++) { const x = a[r][c], y = b[r][c]; if (x !== 'x' && y !== 'x' && x !== y) return false; } return true; }

  /* V2.9.30：從 from 局面走到 to 局面（紅先、輪流走），只動「所在格跟目標不同」的子；
   * 每步最多修正 2 格，剩餘差異 > 2×剩餘步數就剪掉。找不到或太多可能就回 null。 */
  /* V2.9.30／V2.9.31：從 from 局面推算到畫面 rows（'x'＝被擋住、不限制），side0 先走、輪流走。
   * 只動「所在格跟畫面不同（或被擋住）」的子；每步最多修正 2 格，剩餘差異 > 2×剩餘步數就剪掉。 */
  function bridge(from, rows, maxPly, side0, budget, tol) {
    side0 = side0 || 'w'; budget = budget || 150000; tol = tol || 0;
    const red = x => !!x && x === x.toUpperCase();
    let hidden = 0, tR = 0, tB = 0;
    for (let r = 0; r < 10; r++) for (let c = 0; c < 9; c++) { const o = rows[r][c]; if (o === 'x') hidden++; else if (o !== '.') { if (red(o)) tR++; else tB++; } }
    const need = q => { let wR = 0, wB = 0, nR = 0, nB = 0, d = 0;
      for (let r = 0; r < 10; r++) for (let c = 0; c < 9; c++) { const x = q.b[r][c], o = rows[r][c]; if (x) { if (red(x)) nR++; else nB++; } if (o !== 'x' && (x || '.') !== o) { d++; if (x) { if (red(x)) wR++; else wB++; } } }
      if (hidden) return { d, R: 0, B: 0 };
      if (nR < tR || nB < tB) return null; return { d, R: Math.max(0, wR - (nR - tR)), B: Math.max(0, wB - (nB - tB)) }; };
    const bad = (q, r, c) => rows[r][c] === 'x' || (q.b[r][c] || '.') !== rows[r][c];
    let nodes = 0;
    const dfs = (q, side, left, path) => {
      const n = need(q); if (!n) return null; if (n.d <= tol && (tol === 0 || path.length >= 2)) return path;
      if (left === 0 || n.d > 2 * left + tol || ++nodes > budget) return null;
      const mine = Math.ceil(left / 2), his = Math.floor(left / 2);
      if ((side === 'w' ? n.R : n.B) > mine || (side === 'w' ? n.B : n.R) > his) return null;
      for (const mv of pseudo({ b: q.b, turn: side }, side)) { // 推算用快速版（不檢查送將）
        if (!bad(q, mv[0][0], mv[0][1]) || rows[mv[1][0]][mv[1][1]] === 'x') continue; // V2.9.33：落點要看得到，避免在被擋住的地方憑空編棋步
        const r = dfs(make({ b: q.b, turn: side }, mv), side === 'w' ? 'b' : 'w', left - 1, path.concat([[mv, side]]));
        if (r) return r;
      }
      return null;
    };
    for (let ply = 1; ply <= maxPly; ply++) { const r = dfs(from, side0, ply, []); if (r) return r; if (nodes > budget) return null; }
    return null;
  }

  /* 追蹤器：每個取樣畫面餵一次 rows（模型 10 列字串）。
   * 一盤＝一個 segment：{startFen, moves:[{mv,cn,t}], branch}。
   *  - 畫面穩定（連續 2 次相同）才判斷。
   *  - 一步合法著法能解釋 → 記下；漏看一次（兩步）也能補。
   *  - 回到上一步局面 → 視為退回示範（悔棋）。
   *  - 回到開局 → 新的一盤；擺出其他合理局面（穩定 3 次）→ 分支（擺局）。
   */
  class Tracker {
    constructor() { this.segs = []; this.cur = null; this.prev = null; this.stable = 0; this.takebacks = 0; this.start = fromFen(START_FEN); this.pending = null; this.nodes = []; this.nodeByHash = new Map(); this.currentNodeId = null; this.resumes = 0; }
    /* V2.9.57 節點接回：每手存節點 {id,parentId,move,fen,fenHash,timestamp,seg,ply}，fenHash 索引。
     * 講者走變化後回到先前局面（跳切、多步退回、或從擺局分支回到主線）時，
     * 先命中舊節點切換 current 繼續，不再被前向推算誤判或切成新段中斷。 */
    _boardKey(pos) { return pos.b.map(r => r.map(x => x || '.').join('')).join('/'); }
    _recordNode(seg, ply, t) {
      const pos = seg.hist[ply]; if (!pos) return null;
      const fen = toFen(pos), fenHash = this._boardKey(pos);
      const node = { id: this.nodes.length, parentId: ply > 0 ? (seg.nodeIds && seg.nodeIds[ply - 1] != null ? seg.nodeIds[ply - 1] : null) : null,
        move: ply > 0 && seg.moves[ply - 1] ? seg.moves[ply - 1].cn : null, fen, fenHash, timestamp: t, seg, ply };
      this.nodes.push(node);
      if (!this.nodeByHash.has(fenHash)) this.nodeByHash.set(fenHash, []);
      this.nodeByHash.get(fenHash).push(node.id);
      seg.nodeIds = seg.nodeIds || []; seg.nodeIds[ply] = node.id;
      this.currentNodeId = node.id;
      return node;
    }
    _preserveTail(seg, ply) {
      // 退回時把被截掉的尾段（變化）保留成分支段，太短的由 games(minMoves) 過濾
      const tail = seg.moves.slice(ply);
      if (!tail.length) return;
      const branch = { startPos: copy(seg.hist[ply]), pos: copy(seg.hist[seg.hist.length - 1]),
        hist: seg.hist.slice(ply).map(copy), moves: tail.slice(), t0: tail[0].t, setup: true, cont: true, preserved: true, turnKnown: seg.turnKnown, nodeIds: [] };
      this.segs.push(branch);
      for (let i = 0; i < branch.hist.length; i++) this._recordNode(branch, i, i ? branch.moves[i - 1].t : branch.t0);
    }
    _resumeTo(rows, t) {
      const hid = hiddenCount(rows); if (hid > 12) return null;
      let cands;
      if (hid === 0) { const ids = this.nodeByHash.get(rows.join('/')) || []; cands = ids.slice().reverse().map(id => this.nodes[id]); }
      else cands = this.nodes.slice().reverse();
      for (const node of cands) {
        if (!node || node.ply === 0) continue; // 回到開局交給 newgame，不截掉上一盤
        const seg = node.seg;
        if (seg.preserved) continue; // 保留的變化尾段只作紀錄，不搶主線接回
        if (node.ply > seg.moves.length || !seg.hist[node.ply]) continue; // 合併/撤步留下的失效節點
        if (seg === this.cur && node.ply === seg.moves.length) continue; // 目前局面本身
        if (mismatch(rows, seg.hist[node.ply]) !== 0) continue;
        const back = seg === this.cur ? seg.moves.length - node.ply : 0;
        this._preserveTail(seg, node.ply);
        seg.hist.length = node.ply + 1; seg.moves.length = node.ply; seg.pos = copy(seg.hist[node.ply]);
        if (seg.nodeIds) seg.nodeIds.length = node.ply + 1;
        this.cur = seg; this.currentNodeId = node.id;
        this.takebacks += back; this.resumes++;
        return back === 1 ? 'takeback' : 'resume';
      }
      return null;
    }
    _newSeg(pos, t, setup) {
      if (this.cur && this.cur.moves.length === 0 && this.cur.setup === setup) { this.cur.startPos = copy(pos); this.cur.pos = copy(pos); this.cur.hist = [copy(pos)]; this.cur.t0 = t; this.cur.nodeIds = []; this._recordNode(this.cur, 0, t); return; }
      const seg = { startPos: copy(pos), pos: copy(pos), hist: [copy(pos)], moves: [], t0: t, setup, turnKnown: !setup };
      this.segs.push(seg); this.cur = seg; this._recordNode(seg, 0, t);
    }
    _apply(mv, t, side) {
      const s = this.cur; if (!s.turnKnown) { s.pos.turn = side; s.startPos.turn = side; s.hist[0].turn = side; s.turnKnown = true; }
      // V2.9.33：同一方同一顆子連動兩次（老師拿著棋子比劃、先放錯格再挪）→ 合併成一步
      const last = s.moves[s.moves.length - 1];
      if (last && last.side === side && last.mv[1][0] === mv[0][0] && last.mv[1][1] === mv[0][1] && !last.cap) {
        const before = s.hist[s.hist.length - 2], comb = [last.mv[0], mv[1]];
        if (comb[0][0] === comb[1][0] && comb[0][1] === comb[1][1]) { s.hist.pop(); s.moves.pop(); s.pos = copy(before); this.merged = (this.merged || 0) + 1; return; }
        if (legal({ b: before.b, turn: side }, side).some(m => m[0][0] === comb[0][0] && m[0][1] === comb[0][1] && m[1][0] === comb[1][0] && m[1][1] === comb[1][1])) {
          s.hist.pop(); s.moves.pop(); s.pos = copy(before); this.merged = (this.merged || 0) + 1; mv = comb;
        }
      }
      // V2.9.33：同一方連走兩步、而前兩手是同一顆子分兩次走（中間隔對方一步）→ 把那兩次合併，先後手就對回來
      else if (last && last.side === side && s.moves.length >= 3) {
        const a = s.moves[s.moves.length - 3], b2 = s.moves[s.moves.length - 2];
        if (a.side === side && b2.side !== side && last.mv[0][0] === a.mv[1][0] && last.mv[0][1] === a.mv[1][1] && !a.cap && !last.cap) {
          const base = s.hist[s.hist.length - 4], comb = [a.mv[0], last.mv[1]];
          const eq = (m, n) => m[0][0] === n[0][0] && m[0][1] === n[0][1] && m[1][0] === n[1][0] && m[1][1] === n[1][1];
          if (legal({ b: base.b, turn: side }, side).some(m => eq(m, comb))) {
            const p1 = make({ b: base.b, turn: side }, comb);
            if (legal({ b: p1.b, turn: b2.side }, b2.side).some(m => eq(m, b2.mv))) {
              const p2 = make({ b: p1.b, turn: b2.side }, b2.mv);
              s.hist.length -= 3; s.moves.length -= 3;
              s.hist.push(p1); s.moves.push({ mv: comb, cn: moveCn({ b: base.b, turn: side }, comb), t: a.t, side, cap: !!base.b[comb[1][0]][comb[1][1]] });
              s.hist.push(p2); s.moves.push(Object.assign({}, b2, { cn: moveCn({ b: p1.b, turn: b2.side }, b2.mv) }));
              s.pos = copy(p2); this.merged = (this.merged || 0) + 1;
            }
          }
        }
      }
      const cap = !!s.pos.b[mv[1][0]][mv[1][1]];
      const cn = moveCn({ b: s.pos.b, turn: side }, mv); s.pos = make({ b: s.pos.b, turn: side }, mv); s.hist.push(copy(s.pos)); s.moves.push({ mv, cn, t, side, cap }); this._recordNode(s, s.moves.length, t);
    }
    feed(rows, t) {
      const hid = hiddenCount(rows);
      if (hid > 50) return null; // V2.9.30／31：原本 >12 就整張丟掉；主播擋住半盤也要能用
      if (!this.cur && mismatch(rows, this.start) <= 4) this.sawStart = true; // V2.9.30：看過像開局的畫面（邊路常誤讀）
      if (sameObs(rows, this.prev)) this.stable++; else this.stable = 1;
      this.prev = rows;
      const s = this.cur;
      if (this.stable < 2) {
        // V2.9.57：整盤精確命中舊節點（跳切回原局面）證據夠強，先接回，
        // 否則下面的快速推算會把「回到原節點」編成前向著法而中斷主線
        if (s && mismatch(rows, s.pos) !== 0) { const r0 = this._resumeTo(rows, t); if (r0) return r0; }
        // V2.9.33：老師連續快走時畫面很少連續兩次一樣 → 只要一步合法著法能「唯一且完全」對上就先記下
        if (!s || hid > 12 || mismatch(rows, s.pos) === 0) return null;
        const sides1 = s.turnKnown ? [s.pos.turn] : ['w', 'b']; let hit = null, cnt = 0;
        for (const side of sides1) for (const mv of legal(s.pos, side)) if (mismatch(rows, make({ b: s.pos.b, turn: side }, mv)) === 0) { cnt++; hit = [mv, side]; }
        if (cnt === 1) { this._apply(hit[0], t, hit[1]); return 'move'; }
        // 幾乎整盤看得清楚、但一次差了好幾步 → 推算（完全對上才算）
        if (hid <= 8 && mismatch(rows, s.pos) >= 3) {
          const path = this._undoBetter(bridge(s.pos, rows, 8, s.turnKnown ? s.pos.turn : 'w', 4000, 0), rows, t, 8, 4000, 0);
          if (path && path.length) { for (const [mv, sd] of path) this._apply(mv, t, sd); this.bridged = path.length; return 'bridge'; }
        }
        return null;
      }
      if (!s) {
        if (mismatch(rows, this.start) <= 3) { this._newSeg(this.start, t, false); return 'start'; }
        if (this.stable >= 3 && hiddenCount(rows) === 0) {
          const p = rowsToPos(rows);
          if (sane(p)) {
            // V2.9.30：先前看過開局 → 試著從開局推算到這個局面，把沒看清楚的前幾步補回來
            const path = this.sawStart ? bridge(this.start, rows, 10, 'w') : null;
            if (path && path.length) { this._newSeg(this.start, t, false); for (const [mv, sd] of path) this._apply(mv, t, sd); this.bridged = path.length; return 'start-bridge'; }
            this._newSeg(p, t, true); return 'setup';
          }
        }
        return null;
      }
      const d0 = mismatch(rows, s.pos);
      if (d0 === 0) { if (s.moves.length) s.moves[s.moves.length - 1].seen = true; return null; } // V2.9.44：這一步的局面有穩定看到過
      // V2.9.57：先查節點接回（退回一步／多步跳回／從分支回到主線），命中舊節點就切換繼續，
      // 不要讓後面的前向著法、推算或擺局判定把「回到原節點」誤判成新局面而中斷
      const resumed = this._resumeTo(rows, t); if (resumed) return resumed;
      const sides = s.turnKnown ? [s.pos.turn] : ['w', 'b'];
      let best = null;
      for (const side of sides) for (const mv of legal(s.pos, side)) {
        const q = make({ b: s.pos.b, turn: side }, mv), d = mismatch(rows, q);
        if (!best || d < best.d) best = { d, mv, side, n: 1 }; else if (d === best.d) best.n++;
      }
      if (best && best.d === 0 && (hid <= 12 || best.n === 1)) { this._apply(best.mv, t, best.side); return 'move'; }
      // 同一方連走（老師示範、或之前漏看造成先後手錯位）：另一方一步就能完全對上
      if (s.turnKnown) {
        const other = s.pos.turn === 'w' ? 'b' : 'w';
        for (const mv of legal(s.pos, other)) if (mismatch(rows, make({ b: s.pos.b, turn: other }, mv)) === 0) {
          s.pos.turn = other; this._apply(mv, t, other); this.resync = (this.resync || 0) + 1; return 'move-resync';
        }
      }
      // 漏看：最多連續 3 步（每步的起點或落點必須是畫面與目前局面不同的格子）
      const diffCells = (q) => { const st = new Set(); for (let r = 0; r < 10; r++) for (let c = 0; c < 9; c++) { const o = rows[r][c]; if (o !== 'x' && o !== (q.b[r][c] || '.')) st.add(r * 9 + c); } return st; };
      const dfs = (q, side, depth, path) => {
        const df = diffCells(q); if (df.size === 0) return path;
        if (depth === 0) return null;
        for (const mv of legal(q, side)) {
          if (!df.has(mv[0][0] * 9 + mv[0][1]) && !df.has(mv[1][0] * 9 + mv[1][1])) continue;
          const r = dfs(make({ b: q.b, turn: side }, mv), side === 'w' ? 'b' : 'w', depth - 1, path.concat([[mv, side]]));
          if (r) return r;
        }
        return null;
      };
      for (let depth = 2; depth <= 3; depth++) for (const side of sides) {
        const path = dfs(s.pos, side, depth, []);
        if (path && path.length >= 2) { for (const [mv, sd] of path) this._apply(mv, t, sd); return 'move' + path.length; }
      }
      // 容許一格誤讀（唯一最佳、且局面差異夠大）
      if (best && best.d === 1 && best.n === 1 && d0 >= 3) { this._apply(best.mv, t, best.side); return 'move'; }
      // 新的一盤或擺局
      if (mismatch(rows, this.start) <= 3) { if (s.moves.length) { this._newSeg(this.start, t, false); return 'newgame'; } return null; }
      // V2.9.31：被主播擋住或走太快 → 畫面穩定時從目前局面推算（最多 8 步，被擋的格子不限制）
      if ((this.stable === 2 || this.stable % 3 === 0) && this.stable <= 9 && d0 >= 2 && hid <= 40) {
        // 先找完全對上的；找不到再容許 1 格誤讀（至少 2 步）
        const sd0 = s.turnKnown ? s.pos.turn : 'w';
        let path = this._undoBetter(bridge(s.pos, rows, 8, sd0, 4000, 0), rows, t, 8, 4000, 0);
        if (!path && hid <= 20) path = bridge(s.pos, rows, 8, sd0, 4000, 1);
        if (path && path.length) { for (const [mv, sd] of path) this._apply(mv, t, sd); this.bridged = path.length; return 'bridge'; }
      }
      // V2.9.41：對局中途漏看太多步（畫面切走、主播擋住）→ 先試更深的推算（最多 14 步、也試從前幾步重來），不要馬上切成「中局擺子」
      if (s.moves.length && hid <= 12 && d0 >= 3 && (this.stable === 2 || this.stable === 6 || this.stable === 11) && this.stable <= 12) {
        const r = this._recover(rows, t); if (r) return r;
      }
      if (this.stable >= 3 && hid === 0 && d0 >= 4) {
        const p = rowsToPos(rows);
        if (sane(p)) {
          // 盤面只少子、沒有多出來的子 → 多半是同一盤繼續走，不是老師擺新局面：多等幾次畫面再決定
          const cont = s.moves.length > 0 && !morePieces(p, s.pos);
          if (cont && this.stable < 12) return null;
          this._newSeg(p, t, true); if (cont) this.cur.cont = true; return 'setup';
        }
      }
      return null;
    }
    /* V2.9.44：剛記下的那一步可能是動畫滑行中途的畫面（例：炮二平五滑過三路被記成炮二平三）。
     * 最後一步的局面從沒穩定出現過、推算又讓同一顆子從剛落點走掉時，試「撤掉最後一步重推」，總步數較少就改用。 */
    _undoBetter(path, rows, t, maxPly, budget, tol) {
      const s = this.cur; if (!path || !s || !s.moves.length) return path;
      const last = s.moves[s.moves.length - 1]; if (last.seen || t - last.t > 4 || last.cap) return path;
      // 只處理「推算裡同一顆子又從剛落點走掉」的情形（滑行中途的特徵）
      if (!path.some(([mv, sd]) => sd === last.side && mv[0][0] === last.mv[1][0] && mv[0][1] === last.mv[1][1])) return path;
      const before = s.hist[s.hist.length - 2];
      const alt = bridge(before, rows, Math.min(maxPly, path.length + 1), last.side, budget, tol);
      if (!alt || !alt.length || alt.length > path.length) return path;
      s.hist.pop(); s.moves.pop(); s.pos = copy(before); this.undone = (this.undone || 0) + 1;
      return alt;
    }
    _recover(rows, t) {
      const s = this.cur;
      for (let back = 0; back <= 2 && back < s.hist.length; back++) {
        const k = s.hist.length - 1 - back, from = s.hist[k];
        const side = back === 0 ? (s.turnKnown ? s.pos.turn : 'w') : s.moves[k].side;
        const path = bridge(from, rows, 14, side, 12000, 0) || (back === 0 ? bridge(from, rows, 14, side, 6000, 1) : null);
        if (path && path.length) {
          if (back) { s.hist.length = k + 1; s.moves.length = k; s.pos = copy(s.hist[k]); }
          for (const [mv, sd] of path) this._apply(mv, t, sd);
          this.bridged = path.length; this.recovered = (this.recovered || 0) + 1; return 'recover';
        }
      }
      return null;
    }
    games(minMoves) {
      minMoves = minMoves || 4;
      return this.segs.filter(g => g.moves.length >= minMoves).map(g => {
        const mate = isMate(g.pos);
        let win = null, reason = '未知（影片版沒有引擎判定）';
        if (mate) { win = g.pos.turn === 'w' ? 'b' : 'w'; reason = '將死／困斃'; }
        return { setup: g.setup, cont: !!g.cont, startFen: toFen(g.startPos), fen: toFen(g.pos), moves: g.moves.map(m => m.cn), times: g.moves.map(m => Math.round(m.t * 10) / 10), exact: g.moves.map(m => ({ from: [m.mv[0][1], m.mv[0][0]], to: [m.mv[1][1], m.mv[1][0]], notation: m.cn })), win, reason, t0: g.t0 };
      });
    }
  }
  /* V2.9.51：兩次取樣之間差超過一步（快棋、短影片連走好幾步）→ 告訴掃描端倒回去補看中間的畫面 */
  function needRefine(T, rows) {
    const s = T.cur; if (!s || hiddenCount(rows) > 20) return false;
    return mismatch(rows, s.pos) >= 3;
  }
  const api = { needRefine, START_FEN, fromFen, toFen, make, legal, moveCn, inCheck, sane, rowsToPos, mismatch, Tracker };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.XQGame = api;
})(typeof self !== 'undefined' ? self : this);
