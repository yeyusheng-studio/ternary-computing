/**
 * verify29：P-A 猜想验证 —— N trit 无损承载 ⌈N×1.585⌉ bit
 *
 * 验证：
 * 1. 效率：B = ⌈N×log2(3)⌉（信息论下界）
 * 2. 容量：3^N ≤ 2^B 恒成立
 * 3. 无损：随机 trit 序列 round-trip 100% 复原（多 N 值）
 * 4. 单射：不同 trit 序列 → 不同 bit 串（无碰撞）
 * 5. 边界：N=1..128 全测
 */

import { tritsToBits, bitsToTrits, bitsNeededForTrits, roundTrip } from "./dist/core/tritCodec.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

// 用 crypto 强随机（避免 LCG %3 的周期缺陷）
import { randomInt } from "node:crypto";
function randTrits(n) {
  const t = new Array(n);
  for (let i = 0; i < n; i++) {
    const r = randomInt(3);
    t[i] = r === 0 ? -1 : r === 1 ? 0 : 1;
  }
  return t;
}

console.log("== P-A：三进制无损承载信息下界 ==");

// 1. 效率下界
console.log("\n[1] 效率：B = ⌈N×log2(3)⌉");
{
  check("N=1 → B=2 (⌈1.585⌉)", bitsNeededForTrits(1) === 2);
  check("N=2 → B=4 (⌈3.17⌉)", bitsNeededForTrits(2) === 4);
  check("N=3 → B=5 (⌈4.75⌉)", bitsNeededForTrits(3) === 5);
  check("N=10 → B=16 (⌈15.85⌉)", bitsNeededForTrits(10) === 16);
  check("N=64 → B=102 (⌈101.4⌉)", bitsNeededForTrits(64) === 102);
  check("N=100 → B=159 (⌈158.5⌉)", bitsNeededForTrits(100) === 159);
}

// 2. 容量：3^N ≤ 2^B
console.log("\n[2] 容量：3^N ≤ 2^B 恒成立");
{
  let allOk = true;
  for (let n = 1; n <= 128; n++) {
    const B = bitsNeededForTrits(n);
    const cap3 = 3n ** BigInt(n);
    const cap2 = 2n ** BigInt(B);
    if (cap3 > cap2) { allOk = false; console.log(`    N=${n}: 3^N=${cap3} > 2^B=${cap2} ❌`); }
  }
  check("1≤N≤128 全部 3^N ≤ 2^B", allOk);
}

// 3. 无损 round-trip
console.log("\n[3] 无损：随机 trit 序列 round-trip 100%");
{
  let allOk = true;
  let total = 0, failed = 0;
  for (const n of [1, 2, 3, 5, 8, 13, 21, 34, 55, 89, 128]) {
    for (let i = 0; i < 200; i++) {
      const t = randTrits(n);
      const { ok } = roundTrip(t);
      total++;
      if (!ok) failed++;
    }
  }
  check(`2200 次 round-trip 全部无损（失败 ${failed}）`, failed === 0, `total=${total}`);
}

// 4. 单射：全枚举验证（N=4，3^4=81 个序列全部唯一）
console.log("\n[4] 单射：全枚举不同序列 → 不同 bit 串");
{
  function genAll(n) {
    const out = [];
    function rec(prefix) {
      if (prefix.length === n) { out.push([...prefix]); return; }
      for (const t of [-1, 0, 1]) { prefix.push(t); rec(prefix); prefix.pop(); }
    }
    rec([]);
    return out;
  }
  let allOk = true;
  for (const n of [1, 2, 3, 4]) {
    const all = genAll(n);
    const seen = new Set();
    let collisions = 0;
    for (const t of all) {
      const bits = tritsToBits(t);
      if (seen.has(bits)) collisions++;
      seen.add(bits);
    }
    if (collisions !== 0) allOk = false;
    console.log(`    N=${n}: ${all.length} 序列全部唯一（碰撞 ${collisions}）`);
  }
  check("N=1..4 全枚举零碰撞（编码单射）", allOk);
  check("N=10 bit 串长度恰为 16", tritsToBits(randTrits(10)).length === 16);
}

// 5. 确定性：同一序列 → 同一 bit 串
console.log("\n[5] 确定性");
{
  const t = [1, 0, -1, 1, -1, 0];
  const b1 = tritsToBits(t);
  const b2 = tritsToBits(t);
  check("同一序列两次编码相同", b1 === b2);
  console.log(`  · [1,0,-1,1,-1,0] → ${b1} (${b1.length} bit)`);
}

// 6. 直观：1 trit 平均 1.585 bit（按 trit 数加权）
console.log("\n[6] 信息密度可视化");
{
  let totalBits = 0, totalTrits = 0;
  for (let n = 1; n <= 100; n++) { totalBits += bitsNeededForTrits(n); totalTrits += n; }
  const avg = totalBits / totalTrits;
  console.log(`  · N=1..100 加权平均每 trit 占用 ${avg.toFixed(3)} bit（理论 1.585）`);
  check("加权平均接近 1.585（≤1.62）", avg < 1.62, `avg=${avg.toFixed(4)}`);
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
