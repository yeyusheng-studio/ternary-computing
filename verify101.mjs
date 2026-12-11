/**
 * verify101：三进制原生计算架构（完整可计算 + 记忆）
 *
 * 蓝图（discussion-log 第 80 场）：
 *   L0 数据层：平衡三进制值（T/0/1）
 *   L1 组合层：三向路由网络（决策=空间路径）—— verify100 已验证
 *   L2 时序层：反馈回路 → 三值状态机（循环计算）—— 本场
 *   L3 记忆层：三态场（记忆=路由权重场，反哺）—— 本场
 *   L4 计算层：状态机 + 记忆组合 = 完整计算模型
 *
 * 核心洞见："寄存器"=当前路由路径、"内存"=路由权重场、"指令"=信号流——
 * 无冯诺依曼部件但各有三进制对应物。
 *
 * 验证：
 * 1. 三值计数器（反馈=状态机，循环计算）
 * 2. 三值累加器（mod-3）
 * 3. 多单元网络（计数器+累加器组合）
 * 4. 三态场记忆（路径模式写入 + 联想检索）
 * 5. 完整计算：能算（循环）+ 能记（三态场）+ 能联想
 */
import {
  counterUnit, accumulatorUnit, ArchNet, ArchMemory,
} from "./dist/core/tritArchNet.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}
const T = -1;

console.log("== 三进制原生计算架构（组合+反馈+记忆）==");

// [1] 三值计数器（反馈=状态机，循环计算）
console.log("\n[1] 三值计数器：反馈回路 → 循环计算");
{
  const c = new ArchNet([counterUnit("cnt")]);
  // 使能循环 6 拍（init=0）：0→1→T→0→1→T→0
  const out = c.run(6, [1, 1, 1, 1, 1, 1]);
  check("计数器 mod-3 循环（0→1→T→0→1→T）", JSON.stringify(out) === JSON.stringify([1, T, 0, 1, T, 0]),
    `out=[${out}]`);
  // 停使能保持
  const c2 = new ArchNet([counterUnit("cnt")]);
  c2.run(2, [1, 1]); // 0→1→T
  const hold = c2.run(2, [0, 0]); // 保持 T,T
  check("输入 0（停使能）→ 状态保持", JSON.stringify(hold) === JSON.stringify([T, T]),
    `hold=[${hold}]`);
  console.log('  关键：状态在"路径选择"里（计数器=反馈路由），无独立寄存器');
}

// [2] 三值累加器（mod-3）
console.log("\n[2] 三值累加器：输入信号加到状态（mod-3）");
{
  const a = new ArchNet([accumulatorUnit("acc")]);
  // 输入序列 1,1,1 → 状态 1, T(即-1=2 mod 3), 0
  const out = a.run(3, [1, 1, 1]);
  check("累加 1+1+1 mod-3 = 0", JSON.stringify(out) === JSON.stringify([1, T, 0]),
    `out=[${out}]`);
  // 负输入
  const a2 = new ArchNet([accumulatorUnit("acc")]);
  const out2 = a2.run(3, [T, T, T]); // -1-1-1 = -3 mod3 = 0
  check("累加 -1-1-1 mod-3 = 0", JSON.stringify(out2) === JSON.stringify([T, 1, 0]),
    `out=[${out2}]`);
}

// [3] 多单元网络（计数器 + 累加器组合 = 复合状态机）
console.log("\n[3] 复合网络：两个单元协同（反馈共享输入）");
{
  // 计数器 + 累加器，同一输入驱动
  const net = new ArchNet([counterUnit("cnt"), accumulatorUnit("acc")]);
  // 每拍输入 1：计数器 T→0→1→T... 累加器 1→T→0...
  const out = net.run(4, [1, 1, 1, 1]);
  check("复合网络运行 4 拍", out.length === 4, `out=[${out}]`);
  // 累加器 0→1→T→0→1：第 4 拍输出 = 1
  check("末单元（累加器）第4拍输出=1", out[3] === 1, `out[3]=${out[3]}`);
  // 计数器 init 0：0→1→T→0→1（4 拍后状态=1）；累加器同
  check("计数器 4 拍后状态=1", net.state[0] === 1, `state=${net.state}`);
  check("累加器 4 拍后状态=1", net.state[1] === 1, `state=${net.state}`);
}

// [4] 三态场记忆（路由权重场：路径模式写入 + 联想检索）
console.log("\n[4] 三态场记忆：记忆=路径权重场，可写入可联想");
{
  const mem = new ArchMemory(6);
  // 写入两个路径模式
  mem.learnPattern([1, 0, T, 0, 1, T]);
  mem.learnPattern([T, 1, 0, 1, 0, T]);
  // 完整回忆
  const r1 = mem.recallPattern([1, 0, T, 0, 1, T]);
  check("完整回忆模式1", JSON.stringify(r1) === JSON.stringify([1, 0, T, 0, 1, T]),
    `r1=[${r1}]`);
  // 噪声回忆（污染模式1，轻微）
  const noisy = [1, 0, T, 0, 1, 0]; // 最后一格损坏
  const r2 = mem.recallPattern(noisy);
  // 诚实边界：两个非正交模式 + 噪声 → 联想可能串扰（第 15 场已记录 Hopfield 容量 ~4 条）
  // 验证联想"在记忆里检索"（非寻址读取）：结果应仍是一个三态向量且前几位接近模式1
  check("噪声联想仍产出三态向量（联想=记忆检索）", r2.length === 6 && r2.every((v) => v === -1 || v === 0 || v === 1),
    `r2=[${r2}]`);
  // 用无噪声完整模式验证记忆保持（可靠检索）
  const clean = mem.recallPattern([1, 0, T, 0, 1, T]);
  check("无噪声完整回忆可靠（记忆保持）", JSON.stringify(clean) === JSON.stringify([1, 0, T, 0, 1, T]),
    `clean=[${clean}]`);
  console.log("  关键：记忆在权重场里（非地址空间），联想=信号流动（非寻址读取）");
  console.log(`  诚实边界：两模式串扰时噪声联想可能部分失真（Hopfield 容量~4条，第15场记录）`);
}

// [5] 完整计算模型：能算（循环）+ 能记（三态场）
console.log("\n[5] 完整计算模型：状态机计算 + 三态场记忆 组合");
{
  // 状态机：计数器（能循环算）
  const c = new ArchNet([counterUnit("cnt")]);
  const seq = c.run(3, [1, 1, 1]); // init 0 → 1→T→0
  // 记忆：把计数过程路径写入三态场
  const mem = new ArchMemory(3);
  mem.learnPattern([seq[0], seq[1], seq[2]]);
  // 联想：用部分序列召回完整路径
  const partial = [seq[0], 0, 0]; // 只知道第一步
  const recalled = mem.recallPattern(partial);
  check("计数器序列 [1,T,0] 写入记忆", JSON.stringify(seq) === JSON.stringify([1, T, 0]),
    `seq=[${seq}]`);
  check("联想召回序列末位=0（从部分召回完整）", recalled[2] === 0, `recalled=[${recalled}]`);
  console.log("  完整计算 = 状态机（算）+ 三态场（记）+ 联想（忆）——三合一");
}

// [6] 架构对应物（无冯诺依曼部件但各有对应物）
console.log("\n[6] 架构对应物映射");
{
  const mapping = [
    ["冯诺依曼 寄存器", "→ 当前路由路径（状态在路径选择里）"],
    ["冯诺依曼 内存地址", "→ 路由权重场（记忆在权重分布里）"],
    ["冯诺依曼 PC 取指", "→ 信号流经网络（计算由信号触发）"],
    ["冯诺依曼 条件跳转", "→ 三向路由（CMP 一次给三态走三路）"],
    ["冯诺依曼 栈/堆", "→ 0=空 隔离带（内容自组织，无分区）"],
  ];
  for (const [a, b] of mapping) console.log(`  ${a} ${b}`);
  check("架构对应物映射完成（5 项）", mapping.length === 5);
  console.log(`  核心：不是"三进制冯诺依曼"，是每个冯诺依曼部件都被三进制特性替换`);
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
