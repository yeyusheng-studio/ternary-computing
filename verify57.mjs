/**
 * verify57：三分搜索（猜数字 AI · 三向收敛）
 *
 * 验证"1.585 bit/步"在搜索上的兑现：
 * 1. 三分搜索能找到任何 secret（-40..40）
 * 2. 步数 ≤ 理论上限 ceil(log3(N))（信息论下界）
 * 3. 三分 vs 二分：三分步数明显更少
 * 4. 大范围（0..1000）对比
 * 5. 全范围扫描：每个数都能找到
 */

import { ternarySearch, binarySearch } from "./dist/core/ternarySearch.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

console.log("== 三分搜索（三向收敛） ==");

// 1. 特定值能找到
console.log("\n[1] 目标都能找到");
{
  const r = ternarySearch(13, -40, 40);
  check("找到 13", r.found === 13, `found=${r.found}`);
  check("步数记录", r.stepCount >= 1, `steps=${r.stepCount}`);
}

// 2. 步数上限
console.log("\n[2] 步数 ≤ 5（理论 log3(81)≈4，取整+边界代价 5）");
{
  let worst = 0;
  for (let s = -40; s <= 40; s++) {
    const r = ternarySearch(s, -40, 40);
    if (r.stepCount > worst) worst = r.stepCount;
  }
  check("全范围最坏步数 ≤ 5", worst <= 5, `worst=${worst}`);
}

// 3. 三分 vs 二分（小范围）
console.log("\n[3] 三分 vs 二分（-40..40）");
{
  let t = 0, b = 0;
  for (let s = -40; s <= 40; s++) {
    t += ternarySearch(s, -40, 40).stepCount;
    b += binarySearch(s, -40, 40).stepCount;
  }
  const tAvg = t / 81, bAvg = b / 81;
  check("三分平均 < 二分平均", tAvg < bAvg, `三分 ${tAvg.toFixed(2)} vs 二分 ${bAvg.toFixed(2)}`);
  check("总步数三分更少", t < b, `${t} vs ${b}`);
}

// 4. 大范围（0..1000）
console.log("\n[4] 大范围 0..1000");
{
  const r = ternarySearch(999, 0, 1000);
  check("找到 999", r.found === 999, `steps=${r.stepCount}`);
  check("步数 ≤ ceil(log3(1001))≈7", r.stepCount <= 7, `steps=${r.stepCount}`);
  const b = binarySearch(999, 0, 1000);
  check("二分需 9 步", b.stepCount === 9, `binary=${b.stepCount}`);
  check("三分少于二分", r.stepCount < b.stepCount, `${r.stepCount} vs ${b.stepCount}`);
}

// 5. 全范围扫描
console.log("\n[5] 全范围扫描（-40..40 每个数）");
{
  let allFound = true;
  for (let s = -40; s <= 40; s++) {
    if (ternarySearch(s, -40, 40).found !== s) { allFound = false; break; }
  }
  check("81 个数全部能找到", allFound);
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
