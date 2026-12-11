/**
 * verify15：三进制熵编码 vs 二进制熵编码
 *
 * 测试 4 组概率分布：
 *  1. 等概率 2 符号（基础）
 *  2. 等概率 3 符号
 *  3. 偏斜分布（真实数据常见：少数符号高频）
 *  4. 高度偏斜（量化系数分布：越接近0越常见）
 */

import { compareEntropy, entropy } from "./dist/research/ternaryEntropy.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

const cases = [
  { name: "2符号等概率", probs: [0.5, 0.5] },
  { name: "3符号等概率", probs: [1/3, 1/3, 1/3] },
  { name: "4符号偏斜", probs: [0.4, 0.3, 0.2, 0.1] },
  { name: "5符号量化分布", probs: [0.5, 0.25, 0.125, 0.08, 0.045] },
  { name: "8符号高度偏斜", probs: [0.6, 0.2, 0.1, 0.04, 0.03, 0.015, 0.01, 0.005] },
];

console.log("== 三进制 vs 二进制 熵编码对比 ==");
console.log("（三进制平均码长已换算成比特口径：×log2(3)=1.585）\n");

console.log("| 分布 | H(bits) | 二进制均码长 | 三进制均码长(trit) | 三进制(bits) | 比值 |");
console.log("|:--|:--|:--|:--|:--|:--|");

for (const c of cases) {
  const r = compareEntropy(c.probs);
  console.log(
    `| ${c.name} | ${r.H_bits.toFixed(2)} | ${r.binAvg.toFixed(2)} | ${r.terAvg.toFixed(2)} | ${r.terAvgInBits.toFixed(2)} | ${r.ratio.toFixed(3)} |`
  );
  // 三进制在比特口径下不应劣于二进制太多（比值>1.3则异常）
  check(`${c.name}: 三进制比特码长合理 (≤二进制×1.3)`, r.ratio <= 1.3, `比=${r.ratio.toFixed(2)}`);
}

console.log("\n== 关键验证：等概率3符号时，三进制单符号承载1.585比特 ==");
{
  const H = entropy([1/3, 1/3, 1/3], 2);
  check("3符号等概率熵 = 1.585 bits", Math.abs(H - 1.58496) < 0.001, `H=${H.toFixed(4)}`);
}

console.log("\n== 理论意义 ==");
console.log("· 一个三态符号等概率 = log2(3) ≈ 1.585 比特信息（二进制符号=1比特）");
console.log("· 信息密度：三态物理单元比二进制高 58.5%");
console.log("· 三进制霍夫曼在偏斜分布下用更少符号（trit）表达同样信息（但每trit价值1.585比特，比特口径反而多耗）");

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
