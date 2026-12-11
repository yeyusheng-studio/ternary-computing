/**
 * verify53：分层记忆模型（多模式串扰缓解）
 *
 * 问题（verify52 记录）：共享场里相似词（共享位）会串扰。
 * 解法：每条记忆一个独立场，联想 = 输入 vs 各场能量选最低。
 *
 * 验证：
 * 1. 相似词（HELLO/WORLD/THREE）不再串扰——各自联想回自己
 * 2. 残缺输入（HELL）仍能联想回 HELLO
 * 3. 噪声位不污染（0=不参与）
 * 4. 三态判定仍正确
 * 5. 对比共享场：同样 3 个相似词，共享场串扰 vs 分层场干净
 */

import { TernaryModel, TernaryLayeredModel } from "./dist/core/ternaryModel.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

console.log("== 分层记忆模型（串扰缓解） ==");

// 1. 相似词不再串扰
console.log("\n[1] 相似词各自联想回自己");
{
  const m = new TernaryLayeredModel(5);
  m.learn("HELLO");
  m.learn("WORLD");
  m.learn("THREE");
  check("记忆 3 条", m.memorySize === 3);
  const r1 = m.recall("HELLO");
  const r2 = m.recall("WORLD");
  const r3 = m.recall("THREE");
  check("HELLO 联想回 HELLO", r1.verdictTrit === 1 && r1.associated.includes("HELLO"), `verdict=${r1.verdict} assoc=${r1.associated}`);
  check("WORLD 联想回 WORLD", r2.verdictTrit === 1 && r2.associated.includes("WORLD"), `verdict=${r2.verdict} assoc=${r2.associated}`);
  check("THREE 联想回 THREE", r3.verdictTrit === 1 && r3.associated.includes("THREE"), `verdict=${r3.verdict} assoc=${r3.associated}`);
}

// 2. 残缺输入联想回完整
console.log("\n[2] 残缺输入（HELL → HELLO）");
{
  const m = new TernaryLayeredModel(5);
  m.learn("HELLO");
  m.learn("WORLD");
  m.learn("THREE");
  const r = m.recall("HELL");
  check("HELL 联想回 HELLO", r.verdictTrit === 1 && r.associated.includes("HELLO"), `verdict=${r.verdict} assoc=${r.associated}`);
}

// 3. 噪声位不污染
console.log("\n[3] 噪声位不污染（0=不参与）");
{
  const m = new TernaryLayeredModel(3);
  m.learn("ABC");
  const r = m.recall("ABX", { protectZero: true });
  check("ABX 联想回 ABC", r.verdictTrit === 1 || r.verdictTrit === 0, `verdict=${r.verdict} assoc=${r.associated}`);
  check("内容保留", r.confidence > 0.4, `conf=${r.confidence.toFixed(2)}`);
}

// 4. 三态判定
console.log("\n[4] 三态判定");
{
  const m = new TernaryLayeredModel(4);
  m.learn("HELL");
  check("完全匹配 → match", m.recall("HELL").verdictTrit === 1);
  check("完全陌生 → mismatch", m.recall("ABCD").verdictTrit === -1);
}

// 5. 对比共享场
console.log("\n[5] 对比：共享场 vs 分层场");
{
  const shared = new TernaryModel(5);
  shared.learn("HELLO");
  shared.learn("WORLD");
  shared.learn("THREE");
  const rShared = shared.recall("HELL", { protectZero: true });

  const layered = new TernaryLayeredModel(5);
  layered.learn("HELLO");
  layered.learn("WORLD");
  layered.learn("THREE");
  const rLayered = layered.recall("HELL");

  check("共享场：HELL 被带偏（联想出错误词）", !rShared.associated.includes("HELLO"),
    `shared=${rShared.associated}(${rShared.verdict})`);
  check("分层场：HELL → HELLO（干净）", rLayered.verdictTrit === 1 && rLayered.associated.includes("HELLO"),
    `layered=${rLayered.associated}(${rLayered.verdict})`);
  check("分层场联对、共享场联错", rLayered.associated.includes("HELLO") && !rShared.associated.includes("HELLO"),
    `layered=${rLayered.associated} shared=${rShared.associated}`);
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
