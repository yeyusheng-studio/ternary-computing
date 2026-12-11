/**
 * 实验：三态场活跃度（检索层淡出，不删权重）
 *
 * 哲学：引擎"明确拒绝遗忘，不检索=不存在"
 * 验证：
 *  1. 权重永不删（存储层完整）
 *  2. 低频记忆淡出视野（检索层不参与联想）
 *  3. 外部线索唤醒休眠记忆（重新参与联想）
 *  4. 淡出不损伤任何已有记忆
 */

import { TernaryField } from "./dist/field/ternaryField.js";
import { ActivityTracker } from "./dist/field/activity.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

const N = 60, SEG = 20;
function makeSeg(seg, pattern) {
  return Array.from({ length: N }, (_, i) => {
    const local = i - seg * SEG;
    if (local < 0 || local >= SEG) return 0;
    return pattern[local % pattern.length];
  });
}
const patA = makeSeg(0, [1, -1, 1, -1, 0]);
const patB = makeSeg(1, [1, 1, -1, -1, 0, 0, 1]);
const patC = makeSeg(2, [-1, 0, 1, 1, 1, 0, -1]);
const halfHidden = (p) => p.map((v, i) => (i % 2 === 0 ? v : 0));

console.log("== 三态场活跃度实验（检索层淡出，不删权重）==");

const field = new TernaryField(N);
const act = new ActivityTracker(3, { decay: 0.04, threshold: 0.25 }); // 3 个模式

// 学习三个模式
field.learn(patA); field.learn(patB); field.learn(patC);

// 记忆权重快照（用于证明"永不删"）
const snapMem = JSON.stringify(field.memory);

console.log("\n[1] 权重永不删（存储层完整）");
check("学习后权重非零", field.memory.flat().some((v) => v !== 0));

console.log("\n[2] 活跃度：三个模式都活跃（初始）");
check("A/B/C 均活跃", act.activeIndices().length === 3);

console.log("\n[3] 低频淡出：只反复用 A，B/C 的活跃度下降");
for (let i = 0; i < 10; i++) {
  act.hit(0);            // A 被频繁联想
  act.tick();            // 时间流逝
}
check("A 仍活跃（用进）", act.isActive(0));
check("B 已淡出（不活跃）", !act.isActive(1), `B活跃度=${act.scores[1].toFixed(2)}`);
check("C 已淡出（不活跃）", !act.isActive(2), `C活跃度=${act.scores[2].toFixed(2)}`);
check("活跃度未归零（地板兜底）", act.scores[1] > 0 && act.scores[2] > 0);

console.log("\n[4] 淡出=检索层屏蔽，权重未删");
check("权重快照与学习后完全一致", JSON.stringify(field.memory) === snapMem, "← 记忆永存");
// 即便 B 淡出，用完整 B 输入仍然能联想（权重还在，只是不主动检索）
let rB = field.recall(patB);
check("直接给完整 B 仍能识别（权重未删）", rB.result.every((v, i) => v === patB[i]));

console.log("\n[5] 唤醒：外部线索命中 B → B 重新活跃");
act.wake(1);
check("唤醒后 B 恢复活跃", act.isActive(1), `B活跃度=${act.scores[1].toFixed(2)}`);

console.log("\n[6] 淡出/唤醒全程，A 的记忆不受影响");
let rA = field.recall(halfHidden(patA));
check("A 联想依然成功", rA.result.every((v, i) => v === patA[i]));

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
