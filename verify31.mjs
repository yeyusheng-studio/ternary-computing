/**
 * verify31：P-C 猜想验证 —— 隔离 0 稀疏性覆盖元数据成本
 *
 * 验证：
 * 1. 朴素成本 = 2 bit/trit（基准）
 * 2. 稀疏成本 < 朴素成本 的阈值（多少稀疏度开始划算）
 * 3. 稀疏成本 < 信息论下界（1.585N）的阈值（何时超越最优进制）
 * 4. N 规模影响：小 N 位置成本高，大 N 位置成本占比下降
 * 5. 高稀疏（≥80%）下元数据成本被覆盖（P-C 主猜想）
 */

import { naiveCost, sparseCost, lowerBound, entropyBound, compareAt, findThreshold, findLowerBoundThreshold } from "./dist/core/sparseTrits.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

console.log("== P-C：隔离 0 稀疏性覆盖元数据成本 ==");

// 1. 基准成本
console.log("\n[1] 基准：朴素编码 2 bit/trit，信息论下界 1.585N");
{
  check("N=100 朴素=200 bit", naiveCost(100) === 200);
  check("N=100 下界=158.5 bit", Math.abs(lowerBound(100) - 158.496) < 0.01);
  check("N=1000 朴素=2000", naiveCost(1000) === 2000);
  console.log(`  · N=1000 下界=${lowerBound(1000).toFixed(2)} bit`);
}

// 2. 稀疏成本公式
console.log("\n[2] 稀疏成本：K 个非零位 × (位置bit + 1)");
{
  check("N=1000, K=100 稀疏=1100", sparseCost(1000, 100) === 1100); // 100×(10+1)
  check("N=100, K=50 稀疏=400", sparseCost(100, 50) === 400);       // 50×(7+1)
  check("N=1000, K=0 稀疏=0", sparseCost(1000, 0) === 0);           // 全 0
  check("N=1000, K=1000 稀疏=11000（比朴素贵，退化）", sparseCost(1000, 1000) === 11000);
}

// 3. 阈值：稀疏 < 朴素（位置 bit = ⌈log2N⌉ 随 N 增长，N 越大阈值越高）
console.log("\n[3] 阈值：稀疏成本开始低于朴素成本的最小稀疏度");
{
  const t100 = findThreshold(100);
  const t1000 = findThreshold(1000);
  const t1e6 = findThreshold(1000000);
  console.log(`  · N=100: s>${(t100 * 100).toFixed(1)}%   N=1000: s>${(t1000 * 100).toFixed(1)}%   N=1e6: s>${(t1e6 * 100).toFixed(1)}%`);
  check("N=100 阈值 ≈75%", Math.abs(t100 - 0.75) < 0.02, `s=${(t100 * 100).toFixed(1)}%`);
  check("N=1000 阈值 ≈82%", Math.abs(t1000 - 0.818) < 0.02, `s=${(t1000 * 100).toFixed(1)}%`);
  // 重要发现：N 越大阈值越高（每非零位要存完整位置 ⌈log2N⌉）
  check("N 越大阈值越高（位置 bit 随 N 增长）", t1e6 > t1000, `N=1e6:${t1e6.toFixed(3)} N=1000:${t1000.toFixed(3)}`);
}

// 4. 阈值：稀疏 < 信息论下界
console.log("\n[4] 阈值：稀疏成本开始低于信息论下界（1.585N）");
{
  const t1000 = findLowerBoundThreshold(1000);
  const t1e6 = findLowerBoundThreshold(1000000);
  console.log(`  · N=1000: s>${(t1000 * 100).toFixed(1)}%   N=1e6: s>${(t1e6 * 100).toFixed(1)}%`);
  check("N=1000 下界阈值 ≈86%", Math.abs(t1000 - 0.856) < 0.02, `s=${(t1000 * 100).toFixed(1)}%`);
  check("N=1e6 下界阈值 ≈92%", Math.abs(t1e6 - 0.925) < 0.02, `s=${(t1e6 * 100).toFixed(1)}%`);
}

// 5. 主猜想：高稀疏下元数据成本被覆盖（阈值随 N 变，90%+ 全面占优）
console.log("\n[5] P-C 主猜想：稀疏度越高，元数据成本越被覆盖");
{
  const table = [];
  for (const s of [0.5, 0.6, 0.7, 0.8, 0.9, 0.95]) {
    const r = compareAt(1000, s);
    table.push(`s=${(s * 100).toFixed(0)}%: 稀疏=${r.sparse}bit(=${r.perTrit.toFixed(2)}/trit) ${r.sparseWins ? "🟢<朴素" : "🔴>朴素"} ${r.beatsBound ? "⚡<均匀下界" : "→下界"}`);
    console.log(`  · ${table[table.length - 1]}`);
  }
  // 断言：s=90% 时稀疏 < 朴素；N=100 时 80% 已够
  check("s=90% 稀疏成本 < 朴素成本（N=1000）", compareAt(1000, 0.9).sparseWins);
  check("N=100 时 s=80% 已 < 朴素", compareAt(100, 0.8).sparseWins);
  check("s=95% 每 trit < 1 bit", compareAt(1000, 0.95).perTrit < 1);
}

// 5b. 修正表述：稀疏编码逼近"真实熵下界"（非均匀分布的下界），不是突破均匀极限
console.log("\n[5b] 正确的尺子：真实熵下界（按实际分布算）");
{
  for (const s of [0.8, 0.9, 0.95]) {
    const r = compareAt(1000, s);
    const eb = entropyBound(1000, s);
    const gap = r.sparse - eb; // 稀疏成本离真实下界多远
    console.log(`  · s=${(s * 100).toFixed(0)}%: 稀疏=${r.perTrit.toFixed(2)}/trit 真实熵下界=${(eb / 1000).toFixed(2)}/trit 差距=${(gap / 1000).toFixed(2)}/trit`);
  }
  const r9 = compareAt(1000, 0.9);
  const eb9 = entropyBound(1000, 0.9);
  const r95 = compareAt(1000, 0.95);
  const eb95 = entropyBound(1000, 0.95);
  // 稀疏成本应在真实下界的合理范围内（≤2×真实下界），且远低于均匀下界 1.585
  check("s=90% 稀疏成本 ≤ 2×真实熵下界", r9.sparse <= 2 * eb9, `稀疏=${(r9.perTrit).toFixed(2)} 真实=${(eb9 / 1000).toFixed(2)}`);
  check("s=90% 稀疏成本 < 均匀下界 1.585（尺子不对：均匀假设不适用）", r9.perTrit < 1.585);
  // 诚实边界：简单稀疏编码仍高于真实熵下界（位置 bit 开销），差距随稀疏度增大而缩小
  const gap9 = (r9.sparse - eb9) / eb9;
  const gap95 = (r95.sparse - eb95) / eb95;
  check("差距随稀疏度增大而缩小（95%差距 < 90%差距）", gap95 < gap9, `90%:${gap9.toFixed(2)}x 95%:${gap95.toFixed(2)}x`);
  check("s=95% 稀疏成本是真实下界的 ≤2 倍（位置bit开销是主要gap）", r95.sparse <= 2 * eb95, `稀疏=${r95.perTrit.toFixed(2)} 真实=${(eb95 / 1000).toFixed(2)}`);
}

// 6. 单调性：稀疏度越高，成本越低
console.log("\n[6] 单调性");
{
  let mono = true;
  let prev = Infinity;
  for (let s = 0.5; s <= 0.98; s += 0.02) {
    const perTrit = compareAt(1000, s).perTrit;
    if (perTrit > prev) mono = false;
    prev = perTrit;
  }
  check("稀疏度单调递减成本", mono);
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
