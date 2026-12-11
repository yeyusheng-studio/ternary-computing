/**
 * verify55：真自回归预测（模型层深化 B）
 *
 * TernaryLayeredModel.generate：循环"联想→取下一字符→滑动窗口"，
 * 从种子续写出完整记忆——不是"找回"是"续写"。
 *
 * 验证：
 * 1. 种子 "HE" → 续写出 "HELLO"
 * 2. 种子 "WORL" → 续写出 "WORLD"
 * 3. 生成步数与窗口滑动正确
 * 4. 无记忆时返回空
 * 5. 联想置信度在步骤里记录
 */

import { TernaryLayeredModel } from "./dist/core/ternaryModel.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

console.log("== 真自回归预测 ==");

// 1. 种子 HE → HELLO
console.log("\n[1] 种子 HE → 续写 HELLO");
{
  const m = new TernaryLayeredModel(5);
  m.learn("HELLO");
  const g = m.generate("HE", 5);
  check("生成出 HELLO", g.text.includes("HELLO"), g.text);
  check("有生成步骤", g.steps.length >= 3, `steps=${g.steps.length}`);
  check("第一步骤续 L", g.steps[0]?.next === "L", `next=${g.steps[0]?.next}`);
}

// 2. 种子 WORL → WORLD
console.log("\n[2] 种子 WORL → 续写 WORLD");
{
  const m = new TernaryLayeredModel(5);
  m.learn("WORLD");
  const g = m.generate("WORL", 5);
  check("生成出 WORLD", g.text.includes("WORLD"), g.text);
}

// 3. 多记忆共存下仍能续写
console.log("\n[3] 多记忆共存续写");
{
  const m = new TernaryLayeredModel(5);
  m.learn("HELLO");
  m.learn("WORLD");
  m.learn("THREE");
  const g1 = m.generate("HE", 5);
  const g2 = m.generate("WORL", 5);
  check("HE → HELLO", g1.text.includes("HELLO"), g1.text);
  check("WORL → WORLD", g2.text.includes("WORLD"), g2.text);
}

// 4. 无记忆
console.log("\n[4] 无记忆生成返回空");
{
  const m = new TernaryLayeredModel(5);
  const g = m.generate("AB", 3);
  check("text 空", g.text === "");
  check("steps 空", g.steps.length === 0);
}

// 5. 置信度记录
console.log("\n[5] 步骤记录置信度");
{
  const m = new TernaryLayeredModel(4);
  m.learn("HELL");
  const g = m.generate("HE", 4);
  check("有步骤", g.steps.length > 0);
  check("置信度有效", g.steps.every((s) => s.conf >= 0 && s.conf <= 1), g.steps.map((s) => s.conf.toFixed(2)).join(","));
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
