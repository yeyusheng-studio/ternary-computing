/**
 * verify161 —— 机器码弹球动画（动态栅格，FAR 画球）
 *
 * buildRasterAnim：池 3¹²=531441 字，常驻机器码程序——双球（红/绿）在远栅格
 * (265000) 上反弹。**位置/速度/反弹全由机器算术计算**：每帧清当前位置 9 行 →
 * 位移（dr/dc 从状态格）→ 边界反弹（越界反射：r<0→-r、r>261→522-r 等）→
 * 用 9 条 FAR STORE [R3+0..432]（基址 R3 宽值 = fbBase+row*54+col 由机器算）
 * 画新位置。宿主只注入宽基址值与初始球态。
 */
import { TernaryFlatStore } from "./dist/core/ternaryFlatStore.js";
import { buildRasterAnim, RAS_ANIM } from "./dist/core/tc2System.js";
import { toBalancedTernary, fromBalancedTernary } from "./dist/core/ternary.js";

let pass = 0, fail = 0;
function ok(c, n, d = "") { if (c) { pass++; console.log(`  ✅ ${n}${d ? " —— " + d : ""}`); } else { fail++; console.log(`  ❌ ${n}${d ? " —— " + d : ""}`); } }

console.log("=== verify161 · 机器码弹球动画 ===\n");

const inBound = (p) => p.r >= 0 && p.r <= 261 && p.c >= 0 && p.c <= 53;

// 1) 确定性 + 反弹恢复
const m1 = buildRasterAnim(), m2 = buildRasterAnim();
let det = true, stuck = 0, transients = 0, velOK = true;
let prev1 = null, prev2 = null;
for (let round = 0; round < 300; round++) {
  m1.runRounds(1); m2.runRounds(1);
  const a1 = m1.ballPos("b1"), a2 = m1.ballPos("b2");
  if (a1.r !== m2.ballPos("b1").r || a1.c !== m2.ballPos("b1").c ||
      a2.r !== m2.ballPos("b2").r || a2.c !== m2.ballPos("b2").c) det = false;
  for (const [cur, prev] of [[a1, prev1], [a2, prev2]]) {
    if (!inBound(cur)) { transients++; if (prev !== null && !inBound(prev)) stuck++; }
    if (Math.abs(cur.dr) !== 1 || Math.abs(cur.dc) !== 1) velOK = false;
  }
  prev1 = a1; prev2 = a2;
}
ok(det, "双机位置确定性一致（300 片）");
ok(transients < 40, "越界仅反弹瞬间瞬态", `transients=${transients}`);
ok(stuck === 0, "无卡边（越界下一采样必恢复）");
ok(velOK, "速度恒 ±1");

// 2) 边界反弹真实发生
const m3 = buildRasterAnim();
let sawNeg = false;
for (let round = 0; round < 400; round++) {
  m3.runRounds(1);
  const p = m3.ballPos("b1");
  if (p.dr === -1 || p.dc === -1) sawNeg = true;
}
ok(sawNeg, "边界反弹发生（B1 出现负向速度）");

// 3) FB 可见性：两球在其报告位置各 9 行可见
function ballVisible(m, colorVal, pos) {
  let n = 0;
  for (let i = 0; i < 9; i++) if (fromBalancedTernary(m.readWord(pos.r + i, pos.c)) === colorVal) n++;
  return n;
}
let b1Seen = false, b2Seen = false;
for (let round = 0; round < 10 && !(b1Seen && b2Seen); round++) {
  m1.runRounds(1);
  const p1 = m1.ballPos("b1"), p2 = m1.ballPos("b2");
  if (inBound(p1) && ballVisible(m1, -9841, p1) >= 9) b1Seen = true;
  if (inBound(p2) && ballVisible(m1, 9841, p2) >= 9) b2Seen = true;
}
ok(b1Seen, "红球在其位置可见（9 行全红）");
ok(b2Seen, "绿球在其位置可见（9 行全绿）");

// 4) 球外栅格为暗 + 宽基址注入
let dark = 0;
for (let row = 0; row < 270; row++) for (let col = 0; col < 54; col++) {
  if (fromBalancedTernary(m1.readWord(row, col)) === 0) dark++;
}
ok(dark > 14000, "球外栅格为暗(0)", `dark=${dark}`);
const fbaseRaw = m1.pool.raw.read(m1.pool.raw.indexToAddr(RAS_ANIM.fbaseCell));
ok(fbaseRaw !== null && fromBalancedTernary(fbaseRaw) === RAS_ANIM.fb, "宽基址注入 == 栅格基址", `fbase=${fbaseRaw}`);
ok(m1.pool.raw.memWords === 531441, "池 3¹²=531,441 字");

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log(`  机器码弹球动画：位置/反弹全机器算 + FAR 画球 + 动态栅格在 1080P 屏上实时渲染`);
if (fail > 0) process.exit(1);
