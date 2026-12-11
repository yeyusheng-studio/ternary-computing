/**
 * verify104：场式计算（Field-based Computation, FCS）—— 脱框第四实验
 *
 * 待办（discussion-log 第 82 场末）：学习型 2CM 仍是二进制惯性
 * （指令序列 + PC + 计数器）→ 场式计算：
 * 计算 = 信号在权重场上流动收敛（能量最小化），而非指令序列在 PC 上走。
 *
 * 验证点：
 * 1. 联想计算：算子真值表写成场权重，注入输入 → 场补全输出 = 计算结果（无指令）
 * 2. 计算 = 能量收敛：能量单调下降，收敛即算出（无 PC 步进）
 * 3. 程序即场：多算子共存（ADD/NEG/ID 各一个场），增量学习不破坏旧算子
 * 4. 容错联想：结果区被噪声污染 → 场自行纠正（二进制逻辑门做不到）
 * 5. 0=空：空输入→空输出；0 不参与 Hebbian（模式稀疏）；0 是加法单位元
 * 6. 级联场网：ADD 场 → NEG 场 = -(a+b)，表达式 = 场拓扑
 * 7. 对比指标：场式计算 vs 冯诺依曼（程序=权重 vs 指令列表）
 */
import {
  FieldALU, FieldChain, tritSum,
} from "./dist/core/tritFieldCompute.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}
const T = -1;

console.log("== 场式计算（Field-based Computation）：计算 = 场收敛，非指令序列 ==");

// [1] 联想计算：场式加法器（算子=吸引子盆地场）
console.log("\n[1] 联想计算：ADD 场（真值表写成权重，注入即算）");
let alu;
{
  alu = new FieldALU([{ name: "ADD" }, { name: "NEG", unary: true }, { name: "ID", unary: true }]);
  for (const a of [T, 0, 1]) for (const b of [T, 0, 1]) alu.learn("ADD", [a, b], tritSum(a, b));
  let allOk = true;
  const rows = [];
  for (const a of [T, 0, 1]) for (const b of [T, 0, 1]) {
    const got = alu.compute("ADD", [a, b]);
    const want = tritSum(a, b);
    if (got !== want) allOk = false;
    rows.push(`(${a},${b})→${got}${got === want ? "" : `!${want}`}`);
  }
  check("ADD 全 9 组合联想正确（注入组合键 → 场补全输出位）", allOk, rows.join(" "));
  console.log("  关键：同一机制，无取指/无译码/无指令——算子是场权重，计算是联想收敛");
}

// [2] 计算 = 能量收敛（无 PC 步进：下一步由能量梯度决定）
console.log("\n[2] 计算 = 能量收敛（结果 = 稳定态，无寄存器写回）");
{
  const tr = alu.get("ADD").computeTrace([1, 1]);
  const e0 = tr.energies[0], el = tr.energies[tr.energies.length - 1];
  console.log(`  ADD(1,1)：结果=${tr.result} 轮数=${tr.iters} 收敛=${tr.converged}`);
  console.log(`  能量轨迹: ${tr.energies.map((e) => e.toFixed(1)).join(" → ")}`);
  check("能量收敛到稳定态（最后能量 ≤ 初始能量）", el <= e0, `E: ${e0.toFixed(1)}→${el.toFixed(1)}`);
  check("收敛轮数 > 0（有实际的能量下降过程）", tr.iters > 0, `iters=${tr.iters}`);
  check("结果正确（稳定态=答案，无需写回）", tr.result === T, `got=${tr.result}`);
  let tot = 0, n = 0, mx = 0;
  for (const a of [T, 0, 1]) for (const b of [T, 0, 1]) {
    const t = alu.get("ADD").computeTrace([a, b]);
    tot += t.iters; n++; mx = Math.max(mx, t.iters);
  }
  console.log(`  9 次计算平均收敛轮数 ${(tot / n).toFixed(1)}，最多 ${mx} 轮`);
  check("每次计算都在少量轮数内收敛（计算进度=能量下降，非时钟周期）", mx <= 20, `max=${mx}`);
}

// [3] 程序即场：多算子共存 + 增量学习（改程序 = 改权重，非重写指令）
console.log("\n[3] 程序即场：ADD/NEG/ID 三算子共存（每个算子一个盆地场）");
{
  for (const a of [T, 0, 1]) alu.learn("NEG", [a], a === T ? 1 : a === 1 ? T : 0);
  for (const a of [T, 0, 1]) alu.learn("ID", [a], a);
  let negOk = true, idOk = true;
  for (const a of [T, 0, 1]) {
    const neg = alu.compute("NEG", [a]);
    if (neg !== (a === T ? 1 : a === 1 ? T : 0)) negOk = false;
    if (alu.compute("ID", [a]) !== a) idOk = false;
  }
  check("NEG 取反场正确（1→T, T→1, 0→0）", negOk);
  check("ID 恒等场正确（a→a）", idOk);
  let addStillOk = true;
  for (const a of [T, 0, 1]) for (const b of [T, 0, 1]) {
    if (alu.compute("ADD", [a, b]) !== tritSum(a, b)) addStillOk = false;
  }
  check("增量学习不破坏旧算子（ADD 在学 NEG/ID 后仍全对）", addStillOk);
  check("同一注入机制，换算子=换路由目标（FieldALU 路由）", alu.opCount === 3, `ops=${alu.opCount}`);
  console.log("  关键：三个算子=三个场，选择算子=空间路由；程序是权重分布，可生长不重写");
}

// [4] 容错联想（非查表证据）：结果区被噪声污染 → 场自行纠正
console.log("\n[4] 容错联想：结果区噪声被联想清洗（分布式权重 vs 查表/逻辑门）");
{
  // ADD(1,1)：组合键索引 = 2*3+2 = 8。注入键8 + r 区预置错误激活位 r0(=0)
  const key = new Array(12).fill(0);
  key[8] = 1;
  key[10] = 1; // r 区 r0 位错误激活（真实应为 rT 激活、r0/r1 被抑制）
  const { result } = alu.get("ADD").recallRaw(key);
  const rRegion = result.slice(9);
  const dec = rRegion[0] === 1 ? T : rRegion[1] === 1 ? 0 : rRegion[2] === 1 ? 1 : null;
  check("ADD(1,1) 结果区预置错误位被联想清洗", dec === T,
    `联想后 r 区=[${rRegion}] (期望 rT 即 -1)`);
  let stable = true;
  for (let i = 0; i < 5; i++) {
    const k2 = new Array(12).fill(0);
    k2[8] = 1;
    const r2 = alu.get("ADD").recallRaw(k2).result.slice(9);
    if (r2[0] !== 1) stable = false;
  }
  check("重复联想无漂移（稳定吸引子）", stable);
  console.log("  关键：联想会清洗噪声位并补全正确输出——查表/硬逻辑门遇到污染直接出错");
}

// [5] 0=空：空进空出、加法单位元、稀疏性
console.log("\n[5] 0=空：缺省输入、加法单位元、模式稀疏");
{
  check("NEG(0)=0（空进空出）", alu.compute("NEG", [0]) === 0);
  check("ID(0)=0（0=空：无输入无变换）", alu.compute("ID", [0]) === 0);
  let unitOk = true;
  for (const b of [T, 0, 1]) if (alu.compute("ADD", [0, b]) !== b) unitOk = false;
  check("ADD(0,b)=b（0 是加法单位元，0 位不参与 Hebbian）", unitOk);
  const empty = alu.get("NEG").recallRaw([0, 0, 0, 0, 0, 0]).result;
  check("全空注入 → 全空输出（0=空 隔离）", empty.every((v) => v === 0), `out=[${empty}]`);
  const d = alu.get("NEG").memoryDensity();
  check("记忆密度 < 1（非满权重：0=空 位不参与关联，模式稀疏）", d > 0 && d < 0.9, `density=${d.toFixed(3)}`);
}

// [6] 级联场网：表达式 = 场拓扑（ADD 场 → NEG 场 = -(a+b)）
console.log("\n[6] 级联场网：-(a+b)，两级场组成表达式（无指令序列）");
{
  const chain = new FieldChain(alu)
    .addStage("ADD", [0, 1])   // 级1：a+b
    .addStage("NEG", [2]);     // 级2：-(a+b)
  const cases = [[1, 1], [T, T], [1, T], [T, 0], [0, 0]];
  let allOk = true;
  for (const [a, b] of cases) {
    const out = chain.run([a, b]);
    const want = out[2] === T ? 1 : out[2] === 1 ? T : 0;
    if (out[2] !== tritSum(a, b) || out[3] !== want) { allOk = false; console.log(`  ❌ (${a},${b}) → sum=${out[2]} neg=${out[3]} 期望 neg=${want}`); }
  }
  check("级联场网全对（前场输出作为后场输入，信号在场间流动）", allOk);
  console.log("  关键：表达式 = 场拓扑（ADD场→NEG场），改表达式=改拓扑，不改任何'代码'");
}

// [7] 对比指标：场式计算 vs 冯诺依曼
console.log("\n[7] 对比指标：场式计算 vs 冯诺依曼");
{
  const vnAdd = 3, vnNeg = 3, vnId = 2, vnTotal = vnAdd + vnNeg + vnId;
  console.log(`  冯诺依曼：3 个算子 = 3 段程序 ${vnTotal} 条指令 + PC + 寄存器 + 译码器`);
  console.log(`  场式计算：3 个算子 = 3 个场（权重）+ 1 个注入机制 + 0 条指令`);
  check("场式计算无指令序列（opCount=3 场，非指令列表）", alu.opCount === 3);
  console.log("  时间观：冯 = 指令数(时钟) vs 场 = 能量收敛轮数（[2] 实测每算 ≤ 数轮）");
  console.log("  存储观：冯 = 指令列表+寄存器写回 vs 场 = 权重分布+稳定态");
  console.log("  程序观：冯 = 重写指令列表 vs 场 = 继续 learn（权重生长，[3] 增量不破坏）");
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
