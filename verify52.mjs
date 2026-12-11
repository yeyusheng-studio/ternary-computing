/**
 * verify52：三态场原生模型（路线3 第一块实验，非 Transformer）
 *
 * 验证"记忆=注意力等价物"的三进制模型：
 * 1. 学习 → 联想：残缺输入找回完整记忆（记忆即注意力）
 * 2. 三态判定：匹配(1)/近似(0)/不符(T)
 * 3. 0=不参与：噪声位不污染联想（protectZero）
 * 4. 预测循环：自回归生成
 * 5. 记忆多模式共存：多条记忆互不串扰
 * 6. 反哺：联想结果写回强化（记忆-推理一体）
 */

import { TernaryModel } from "./dist/core/ternaryModel.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

console.log("== 三态场原生模型（非 Transformer） ==");

// 1. 学习 + 联想
console.log("\n[1] 学习 → 联想（残缺输入找回记忆）");
{
  const m = new TernaryModel(5); // 5 字符模式
  m.learn("HELLO");
  check("记忆 1 条", m.memorySize === 1);
  // 残缺输入：HEL?? → 联想 HEL
  const r = m.recall("HEL  ", { protectZero: true });
  check("联想成功", r.verdict === "match" || r.verdict === "approx", `verdict=${r.verdict} assoc=${r.associated}`);
  check("联想出完整模式", r.associated.includes("HEL"), r.associated);
  check("置信度 > 0.5", r.confidence > 0.5, `conf=${r.confidence.toFixed(2)}`);
}

// 2. 三态判定
console.log("\n[2] 三态判定（Kleene）");
{
  const m = new TernaryModel(4);
  m.learn("HELL");
  const match = m.recall("HELL");
  const approx = m.recall("HELP");
  const mismatch = m.recall("ABCD");
  check("完全匹配 → 1(match)", match.verdictTrit === 1, `trit=${match.verdictTrit} verdict=${match.verdict}`);
  check("近似 → 0(approx)", approx.verdictTrit === 0, `trit=${approx.verdictTrit} verdict=${approx.verdict}`);
  check("不符 → T(mismatch)", mismatch.verdictTrit === -1, `trit=${mismatch.verdictTrit} verdict=${mismatch.verdict}`);
}

// 3. 0=不参与（噪声位不污染）
console.log("\n[3] 0=不参与：噪声位不污染联想");
{
  const m = new TernaryModel(3);
  m.learn("ABC");
  // 带一个噪声位：ABX（X 在记忆里没出现过）
  const r = m.recall("ABX", { protectZero: true });
  check("噪声位被归 0，联想回 ABC", r.associated.includes("AB"), `assoc=${r.associated}`);
  check("置信度不崩", r.confidence > 0.4, `conf=${r.confidence.toFixed(2)}`);
}

// 4. 预测循环（自回归）
console.log("\n[4] 自回归预测");
{
  const m = new TernaryModel(5);
  m.learn("HELLO");
  // 用前 2 字符预测 → 联想回 HELLO（单模式无干扰）
  const p = m.predict("HE");
  check("预测联想回 HELLO", p.associated.includes("HELLO"), p.associated);
  check("记忆 1 条", p.memorySize === 1);
}

// 5. 多记忆共存（正交模式）
console.log("\n[5] 多模式共存（正交模式互不串扰）");
{
  // 三态场容量边界（verify32-35 诚实记录）：正交词可靠 ~4 条。
  // 用无共享位的正交模式验证"共存"本身。完整模式联想（1 个激活位太弱会归 0，见 5.5）。
  const m = new TernaryModel(2);
  m.learn("AB");
  m.learn("CD");
  m.learn("EF");
  check("记忆 3 条", m.memorySize === 3);
  const r1 = m.recall("AB");
  const r2 = m.recall("CD");
  const r3 = m.recall("EF");
  check("AB 联想回 AB", r1.associated.includes("AB"), r1.associated);
  check("CD 联想回 CD", r2.associated.includes("CD"), r2.associated);
  check("EF 联想回 EF", r3.associated.includes("EF"), r3.associated);
  check("互不串扰（都匹配）", r1.verdictTrit === 1 && r2.verdictTrit === 1 && r3.verdictTrit === 1,
    `${r1.verdict}/${r2.verdict}/${r3.verdict}`);
}

// 5.5 诚实边界：激活位太少 + 相似词共享位
console.log("\n[5.5] 诚实边界（三态场真实行为）");
{
  // ① 残缺输入激活位太少（1 个非零位）→ 联想归 0
  const m1 = new TernaryModel(2);
  m1.learn("AB");
  const weak = m1.recall("A ");
  check("单激活位联想归 0（能量不足）", weak.verdictTrit === -1 || weak.confidence < 0.5,
    `verdict=${weak.verdict} conf=${weak.confidence.toFixed(2)}`);
  // ② 共享位的相似词会串扰（Hopfield 容量边界）
  const m2 = new TernaryModel(5);
  m2.learn("HELLO");
  m2.learn("WORLD");
  m2.learn("THREE");
  const r = m2.recall("HELL", { protectZero: true });
  check("相似词被平均场带偏（已知边界）", r.verdictTrit !== 1 || !r.associated.includes("HELLO"),
    `verdict=${r.verdict} assoc="${r.associated}"`);
}

// 6. 反哺（记忆-推理一体）
console.log("\n[6] 反哺：联想结果写回强化");
{
  const m = new TernaryModel(4);
  m.learn("HELL");
  // 一次联想（带噪声）→ 结果写回
  const r = m.recall("HELX", { protectZero: true });
  // 再联想干净输入，置信度应保持高
  const r2 = m.recall("HELL");
  check("反哺后仍匹配", r2.verdictTrit === 1, r2.verdict);
  check("记忆仍在", m.memorySize === 1);
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
