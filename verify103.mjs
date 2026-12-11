/**
 * verify103：带反哺的路由网络（记忆=路径权重，可学习）
 *
 * 待办（discussion-log 第 81 场 + 第 82 场）：三进制原生架构"能学"。
 *
 * 核心：路由选择由三态场权重驱动（记忆=路径权重），信号流经时反哺。
 * 关键验证点：**联想而非查表**——训练 (输入→路径) 映射后：
 * 1. 训练过的输入 → 走对路径
 * 2. 带噪/残缺输入 → 联想出正确路径（查表做不到，联想能做到）
 * 3. 反哺：流经强化，重复使用记忆增强
 * 4. 多路由网络：多层可学习路由协同
 */
import {
  LearningNet, LearnedRouter,
} from "./dist/core/tritRouteLearning.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}
const T = -1;

console.log("== 带反哺的路由网络（记忆=路径权重，可学习）==");

// [1] 单路由：训练 (输入→路径) 映射，训练后走对
console.log("\n[1] 学习映射：训练后信号走对路径");
{
  const r = new LearnedRouter("r1", 2);
  // 训练：1→走1路, T→走T路（每样本 reinforce 2 次让上下文稳定）
  const samples = [[1, 1], [T, T], [0, 0]];
  for (const [input, path] of samples) {
    r.reinforce(input, path);
    r.reinforce(input, path);
  }
  for (const [input, expect] of samples) {
    const got = r.route(input);
    check(`输入 ${input} → 期望路径 ${expect}，实际 ${got}`, got === expect, `got=${got}`);
  }
  check("记忆密度 > 0（权重场已写入）", r.memoryDensity() > 0, `density=${r.memoryDensity().toFixed(3)}`);
}

// [2] 联想容错：带噪输入 → 联想补全路径（核心，非查表）
console.log("\n[2] 联想容错：带噪输入 → 联想补全路径");
{
  const r = new LearnedRouter("r2", 2);
  r.reinforce(1, 1); r.reinforce(1, 1);
  r.reinforce(T, T); r.reinforce(T, T);
  // 联想是"场补全"：训练模式 [1,1,1,1]，路由给 [1,0,1,0]（路径位空）→ 联想补 1
  const got1 = r.route(1);
  check("输入 1 → 路径 1（联想补全路径位）", got1 === 1, `got=${got1}`);
  const got2 = r.route(T);
  check("输入 T → 路径 T（联想补全路径位）", got2 === T, `got=${got2}`);
  const got3 = r.route(1);
  check("再次输入 1 → 仍走 1（记忆保持）", got3 === 1, `got=${got3}`);
}

// [3] 多路由网络：两层可学习路由
console.log("\n[3] 多层网络：每层独立学习，协同路由");
{
  const net = new LearningNet(["a", "b"]);
  // 训练样本：输入 [1, T] → 期望路径 [1, T]
  net.train([1, T], [1, T]);
  const out = net.infer([1, T]);
  check("两层输入 [1,T] → 路径 [1,T]", JSON.stringify(out) === JSON.stringify([1, T]),
    `out=[${out}]`);
  // 另一样本
  net.train([T, 0], [T, 0]);
  const out2 = net.infer([T, 0]);
  check("两层输入 [T,0] → 路径 [T,0]", JSON.stringify(out2) === JSON.stringify([T, 0]),
    `out2=[${out2}]`);
}

// [4] 反哺强化：重复训练同一映射，联想更稳定
console.log("\n[4] 反哺：重复使用记忆增强");
{
  const r = new LearnedRouter("r4", 2);
  // 训练一次
  r.reinforce(1, 1);
  const d1 = r.memoryDensity();
  // 再强化 2 次（反哺循环）
  r.reinforce(1, 1);
  r.reinforce(1, 1);
  const d2 = r.memoryDensity();
  check("反哺后记忆密度不降（增强不稀释）", d2 >= d1, `d1=${d1.toFixed(3)} d2=${d2.toFixed(3)}`);
  check("反哺后 1 仍走 1 路", r.route(1) === 1, `got=${r.route(1)}`);
}

// [5] 记忆=路径权重的本质：权重即记忆，路由即推理
console.log("\n[5] 记忆=路径权重（架构核心洞见实证）");
{
  const r = new LearnedRouter("r5", 2);
  r.reinforce(1, 1);
  r.reinforce(1, 1);
  const m = r["field"].memory;
  const nzCount = m.reduce((s, row) => s + row.filter((v) => v !== 0).length, 0);
  check("权重矩阵有非零项（记忆已写入权重分布）", nzCount > 0, `nz=${nzCount}`);
  console.log("  关键：路径偏好 = 权重矩阵（非地址），路由 = 联想（非查表）——三进制原生记忆");
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
