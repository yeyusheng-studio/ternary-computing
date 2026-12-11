/**
 * 实验：三态场增量学习
 *
 * 问题：能不能"先学 A，再学 B"，而 A 的记忆不被 B 覆盖？
 *
 * 假设：如果模式天然正交（活跃位在不同区段），则稀疏 Hebbian 的
 * 权重更新发生在不同的 (i,j) 上——学 B 不会碰 A 的权重，增量学习自动成立。
 *
 * 方法：
 *   1. 学模式 A（段1）→ 验证联想 A 成功
 *   2. 追加学模式 B（段2）→ 验证联想 B 成功 + 联想 A 依然成功（关键）
 *   3. 追加学模式 C（段3）→ 验证 A/B/C 全部联想成功
 *   4. 反哺 A 之后，A 更稳，且不伤 B/C
 */

import { TernaryField } from "./dist/field/ternaryField.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

const N = 60;
const SEG = 20; // 每段 20 位

// 三个模式：活跃区段互不重叠（段1/段2/段3），其余 0
function makeSeg(seg, pattern) {
  return Array.from({ length: N }, (_, i) => {
    const local = i - seg * SEG;
    if (local < 0 || local >= SEG) return 0;
    return pattern[local % pattern.length];
  });
}
const patA = makeSeg(0, [1, -1, 1, -1, 0]);          // 段1 交替
const patB = makeSeg(1, [1, 1, -1, -1, 0, 0, 1]);    // 段2 另一种
const patC = makeSeg(2, [-1, 0, 1, 1, 1, 0, -1]);    // 段3 再一种

function halfHidden(p) {
  return p.map((v, i) => (i % 2 === 0 ? v : 0));     // 隐藏一半
}

console.log("== 三态场增量学习实验 ==");

const field = new TernaryField(N);

console.log("\n[步骤1] 只学 A，验证 A");
field.learn(patA);
let r = field.recall(halfHidden(patA));
check("A 联想成功", r.result.every((v, i) => v === patA[i]));

console.log("\n[步骤2] 追加学 B，验证 B 与 A 同时存活");
field.learn(patB);
r = field.recall(halfHidden(patB));
check("B 联想成功", r.result.every((v, i) => v === patB[i]));
r = field.recall(halfHidden(patA));
check("A 联想依然成功（未被 B 覆盖）", r.result.every((v, i) => v === patA[i]), "← 关键");

console.log("\n[步骤3] 再学 C，验证三者共存");
field.learn(patC);
r = field.recall(halfHidden(patC));
check("C 联想成功", r.result.every((v, i) => v === patC[i]));
r = field.recall(halfHidden(patA));
check("A 仍存活（三段共存）", r.result.every((v, i) => v === patA[i]));
r = field.recall(halfHidden(patB));
check("B 仍存活（三段共存）", r.result.every((v, i) => v === patB[i]));

console.log("\n[步骤4] 反哺 A 三次，验证不伤 B/C 且 A 更稳");
for (let k = 0; k < 3; k++) {
  const rr = field.recall(halfHidden(patA));
  field.reinforce(rr.result);
}
r = field.recall(Array.from({ length: N }, (_, i) => (i % 4 === 0 ? patA[i] : 0)));
check("反哺后 A 用 1/4 残缺仍能联想", r.result.every((v, i) => v === patA[i]));
r = field.recall(halfHidden(patB));
check("反哺 A 未伤 B", r.result.every((v, i) => v === patB[i]));
r = field.recall(halfHidden(patC));
check("反哺 A 未伤 C", r.result.every((v, i) => v === patC[i]));

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
