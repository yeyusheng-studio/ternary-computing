/**
 * verify17：三进制小数/定点表示验证
 *
 * 核心验证：干净分数（有限小数）在不同进制的表现
 * - 十进制（2×5）：1/2, 1/4, 1/5 干净；1/3 循环
 * - 三进制（3）：1/3, 1/9 干净；1/2 循环
 */

import { toTernaryFixed, fromTernaryFixed, isCleanFraction } from "./dist/core/ternaryFloat.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

console.log("== 三进制小数表示 ==");
{
  // 1/3 = 0.1（平衡三进制）
  const s = toTernaryFixed(1 / 3, 6);
  check("1/3 → 0.1 开头", s.startsWith("0.1"), `=${s}`);
  const v = fromTernaryFixed(s);
  check(`回转十进制 ≈ ${v.toFixed(4)}`, Math.abs(v - 1 / 3) < 0.01);

  // 0.5 = 平衡三进制 1.TTTTTT（= 1 - 1/3 - 1/9 - 1/27...）
  // 精妙性质：平衡表示倾向"1 减去小量"，比 0.1T1T 更优雅
  const s2 = toTernaryFixed(0.5, 6);
  check("0.5 → 1.TTTTTT（1-小量）", s2 === "1.TTTTTT", `=${s2}`);

  // 负小数（用足够位数保证精度）
  const s3 = toTernaryFixed(-2 / 3, 8);
  check("-2/3 → 负号开头", s3.startsWith("-"), `=${s3}`);
  const v3 = fromTernaryFixed(s3);
  check(`-2/3 回转 ≈ ${v3.toFixed(4)}`, Math.abs(v3 + 2 / 3) < 0.01, `8位小数回转=${v3.toFixed(4)}`);

  // 整数+小数混合：3.5 = 4 - 0.5 = 平衡三进制 11.TTTT（11=4）
  const s4 = toTernaryFixed(3.5, 4);
  check("3.5 → 11.TTTT", s4 === "11.TTTT", `=${s4}`);
}

console.log("\n== 干净分数检测（进制特有）==");
{
  // 十进制（base=10, 因数2,5）：1/2干净, 1/3不干净
  check("十进制 1/2 干净", isCleanFraction(2, 10), "");
  check("十进制 1/3 不干净（循环）", !isCleanFraction(3, 10), "");
  check("十进制 1/5 干净", isCleanFraction(5, 10), "");

  // 三进制（base=3, 因数3）：1/3干净, 1/2不干净
  check("三进制 1/3 干净", isCleanFraction(3, 3), "");
  check("三进制 1/2 不干净（循环）", !isCleanFraction(2, 3), "");
  check("三进制 1/9 干净", isCleanFraction(9, 3), "");
  check("三进制 1/6 不干净（含因数2）", !isCleanFraction(6, 3), "");

  // 二进制（base=2, 因数2）：1/2干净, 1/3不干净
  check("二进制 1/2 干净", isCleanFraction(2, 2), "");
  check("二进制 1/3 不干净", !isCleanFraction(3, 2), "");
}

console.log("\n== 关键洞察展示 ==");
{
  console.log("· 十进制干净分数：1/2,1/4,1/5,1/8,1/10（因数 2×5）");
  console.log("· 三进制干净分数：1/3,1/9,1/27,1/81（因数 3）");
  console.log("· 二进制干净分数：1/2,1/4,1/8,1/16（因数 2）");
  console.log("· 每种进制有自己的'干净集合'——取决于质因数");
  console.log("· 1/3 在十进制循环、三进制干净——'哪种分数常用'决定哪种进制更顺");
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
