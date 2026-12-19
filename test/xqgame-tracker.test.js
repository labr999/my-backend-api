/* 影片追蹤器節點接回測試：node test/xqgame-tracker.test.js */
const assert = require('assert');
const XQ = require('../public/xqgame.js');

const rowsOf = pos => pos.b.map(r => r.map(x => x || '.').join(''));
let t = 0;
// 穩定幀：同一局面餵兩次
function feedStable(T, pos) { t += 1; const a = T.feed(rowsOf(pos), t); t += 1; const b = T.feed(rowsOf(pos), t); return b || a; }
function play(T, pos, mv) { const q = XQ.make(pos, mv); feedStable(T, q); return q; }

// 主線：炮二平五、炮8平5、馬二進三、馬8進7、車一平二、車9平8
const MAIN = [[[7,1],[7,4]], [[2,7],[2,4]], [[9,1],[7,2]], [[0,7],[2,6]], [[9,0],[9,1]], [[0,8],[0,7]]];
function startTracker() {
  const T = new XQ.Tracker(); t = 0;
  let pos = XQ.fromFen(XQ.START_FEN);
  feedStable(T, pos);
  const positions = [pos];
  return { T, positions, step(i) { pos = play(T, pos, MAIN[i]); positions.push(pos); return pos; }, get pos() { return pos; } };
}

// 1) 主線走棋
{
  const g = startTracker();
  for (let i = 0; i < 4; i++) g.step(i);
  assert.strictEqual(g.T.cur.moves.length, 4, '主線應記 4 步');
  assert.ok(g.T.nodes.length >= 5 && g.T.nodeByHash.size >= 5, '節點樹應有索引');
  const node = g.T.nodes[g.T.currentNodeId];
  assert.ok(node.fen && node.fenHash && node.move && node.parentId != null, '節點欄位齊全');
  console.log('✓ 主線走棋');
}

// 2) 走變化後跳回原節點，接回主線繼續（不中斷、不另開段）
{
  const g = startTracker();
  for (let i = 0; i < 4; i++) g.step(i);
  const mainCn = g.T.cur.moves.map(m => m.cn);
  // 跳回第 2 步後局面（多步退回，跳切）
  const ev = feedStable(g.T, g.positions[2]);
  assert.strictEqual(ev, 'resume', '跳回舊節點應 resume，實際 ' + ev);
  assert.strictEqual(g.T.cur.moves.length, 2);
  // 走一步變化（紅車九進一，座標 [9,8]->[8,8]）
  let pos = play(g.T, g.positions[2], [[9,8],[8,8]]);
  assert.strictEqual(g.T.cur.moves.length, 3, '變化應接在原節點後');
  // 再回到原節點，重走主線第 3、4 步並繼續第 5 步
  feedStable(g.T, g.positions[2]);
  pos = g.positions[2];
  for (let i = 2; i < 5; i++) pos = play(g.T, pos, MAIN[i]);
  assert.strictEqual(g.T.cur.moves.length, 5, '接回後應續走主線到 5 步');
  assert.deepStrictEqual(g.T.cur.moves.slice(0, 4).map(m => m.cn), mainCn, '主線著法應與原來一致');
  assert.strictEqual(g.T.cur.setup, false, '主線段不應變成分支/擺局');
  console.log('✓ 回退到舊節點後接回主線繼續');
}

// 3) 長變化保留成分支，主線不中斷
{
  const g = startTracker();
  for (let i = 0; i < 2; i++) g.step(i);
  // 變化連走 6 步：車九進一、車1進1、車九平八、車1平2、兵七進一、卒7進1
  const VAR = [[[9,8],[8,8]], [[0,0],[1,0]], [[8,8],[8,7]], [[1,0],[1,1]], [[6,6],[5,6]], [[3,2],[4,2]]];
  let pos = g.pos;
  for (const mv of VAR) pos = play(g.T, pos, mv);
  assert.strictEqual(g.T.cur.moves.length, 8);
  feedStable(g.T, g.positions[2]); // 回原節點
  pos = g.positions[2];
  for (let i = 2; i < 6; i++) pos = play(g.T, pos, MAIN[i]);
  assert.strictEqual(g.T.cur.moves.length, 6, '主線應完整續走');
  const games = g.T.games(6);
  assert.ok(games.some(x => x.setup && x.moves.length === 6), '變化尾段應保留成分支棋譜');
  assert.ok(games.some(x => !x.setup && x.moves.length === 6), '主線棋譜應存在');
  console.log('✓ 分支變化保留且不中斷主線');
}

// 4) 非法/中間幀被跳過：單幀不穩定、傳送門局面不入譜
{
  const g = startTracker();
  for (let i = 0; i < 2; i++) g.step(i);
  const before = g.T.cur.moves.length;
  // 單幀下一步局面（未穩定）後回到目前局面 → 不應記步
  const next = XQ.make(g.pos, MAIN[2]);
  t += 1; g.T.feed(rowsOf(next), t);
  feedStable(g.T, g.pos);
  assert.strictEqual(g.T.cur.moves.length, before, '未穩定幀不應入譜');
  // 非法局面：紅炮瞬移到黑方底線（穩定餵兩次）→ 不應入譜、不應切段
  const bad = XQ.fromFen(XQ.START_FEN); bad.b[7][1] = null; bad.b[0][4] = 'C'; bad.b[5][0] = 'R'; bad.b[5][8] = 'R'; bad.b[4][4] = 'P';
  const segsBefore = g.T.segs.length;
  feedStable(g.T, bad);
  assert.strictEqual(g.T.cur.moves.length, before, '非法局面不應入譜');
  assert.strictEqual(g.T.segs.length, segsBefore, '非法局面不應切新段');
  // 之後正常下一步仍可記
  play(g.T, g.pos, MAIN[2]);
  assert.strictEqual(g.T.cur.moves.length, before + 1, '非法幀後應能繼續');
  console.log('✓ 非法/中間幀被跳過');
}

// 5) 從擺局分支回到主線節點接回
{
  const g = startTracker();
  for (let i = 0; i < 4; i++) g.step(i);
  const mainSeg = g.T.cur;
  // 老師擺出中局局面（穩定 3 次）→ setup 段
  const setup = XQ.fromFen('3k5/9/9/9/9/9/9/9/9/4K4 w');
  setup.b[5][4] = 'R'; setup.b[4][4] = 'r';
  let ev = null;
  for (let i = 0; i < 14 && ev !== 'setup'; i++) { t += 1; ev = g.T.feed(rowsOf(setup), t) || ev; }
  assert.strictEqual(ev, 'setup', '擺局應切 setup 段，實際 ' + ev);
  // 回到主線第 4 步局面 → 接回主線段並續走
  const ev2 = feedStable(g.T, g.positions[4]);
  assert.strictEqual(ev2, 'resume', '回主線應 resume，實際 ' + ev2);
  assert.strictEqual(g.T.cur, mainSeg, '應切回主線段');
  play(g.T, g.positions[4], MAIN[4]);
  assert.strictEqual(g.T.cur.moves.length, 5, '接回主線後應續走');
  console.log('✓ 從擺局分支接回主線');
}

console.log('全部測試通過');
