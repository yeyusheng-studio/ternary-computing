import { TernaryField, randomTritPattern } from "./dist/field/ternaryField.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

console.log("== 三态场 v1：记忆→推理→反哺 闭环验证 ==");

// 训练 3 个固定模式：每个模式使用互不重叠的区段（正交设计），
// 这是 Hopfield 联想记忆能可靠工作的条件——也是三进制"0=不参与"语义的体现：
// 模式间通过 0 位天然隔离，互不干扰。
const P = 3;
const N = 36;
const patterns = [
  // 模式1：活跃在 [0..11)，模式2：活跃在 [12..23)，模式3：活跃在 [24..35)
  Array.from({ length: N }, (_, i) =>
    i < 12 ? (i % 2 === 0 ? 1 : -1) : 0),      // 段1：交替 1/T，其余 0
  Array.from({ length: N }, (_, i) =>
    i >= 12 && i < 24 ? (i % 3 === 0 ? 1 : i % 3 === 1 ? -1 : 1) : 0), // 段2
  Array.from({ length: N }, (_, i) =>
    i >= 24 ? (i % 4 === 0 ? -1 : i % 4 === 2 ? 1 : 0) : 0),            // 段3：稀疏
];

const field = new TernaryField(N);

console.log("\n[1] 记住（学习三个模式）");
for (let p = 0; p < P; p++) field.learn(patterns[p]);
const mem = field.memory;
const nonZero = mem.flat().filter((v) => v !== 0).length;
check("权重矩阵形成（N×N 三态）", mem.length === N && mem[0].length === N);
check(`存在非零关联（${nonZero} 个非零位）`, nonZero > 0);
const zeroCount = mem.flat().filter((v) => v === 0).length;
check(`三态 0 位分离了"无关"（${zeroCount}/${N*N} 个零位）`, zeroCount > 0);

console.log("\n[2] 推理（给残缺模式，联想出完整记忆）");
// 每个模式去掉一半位（残缺）
for (let p = 0; p < P; p++) {
  const partial = patterns[p].map((v, i) => (i % 2 === 0 ? v : 0));
  const r = field.recall(partial);
  const match = r.result.every((v, i) => v === patterns[p][i]);
  check(`模式${p+1} 残缺联想成功（收敛 ${r.iters} 次）`, match, `→ ${TernaryField.toTrits(r.result).slice(0,16)}...`);
}

console.log("\n[3] 反哺（推理结果写回，场越用越懂）");
// 对模式1做两次"联想+反哺"
for (let round = 0; round < 3; round++) {
  const partial = patterns[0].map((v, i) => (i % 2 === 0 ? v : 0));
  const r = field.recall(partial);
  field.reinforce(r.result);
}
// 反哺后，用更残缺的模式（只留 1/4）再联想
const morePartial = patterns[0].map((v, i) => (i % 4 === 0 ? v : 0));
const r2 = field.recall(morePartial);
const match2 = r2.result.every((v, i) => v === patterns[0][i]);
check(`反哺后 1/4 残缺仍能联想成功（收敛 ${r2.iters} 次）`, match2);

console.log("\n[4] 能量验证（联想结果能量最低=稳定记忆）");
for (let p = 0; p < P; p++) {
  const ePartial = field.energy(patterns[p].map((v, i) => (i % 2 === 0 ? v : 0)));
  const eFull = field.energy(patterns[p]);
  check(`模式${p+1}：完整记忆能量(${eFull.toFixed(1)}) <= 残缺能量(${ePartial.toFixed(1)})`, eFull <= ePartial + 1e-9);
}

console.log("\n[5] 随机模式对比（对照组）");
const rand = randomTritPattern(N, 999);
const rRand = field.recall(rand);
// 随机模式不应稳定收敛到某个训练模式（应该能量高、或收敛次数少即改变大）
check("随机输入未伪装成训练模式（仍非全匹配）", !patterns.some((p) => rRand.result.every((v, i) => v === p[i])));

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
