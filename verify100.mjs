/**
 * verify100：三向值驱动架构（脱框实验）
 *
 * 命题（discussion-log 第 21/79 场）：冯诺依曼把"决策"变成时间上的跳转序列；
 * 三进制信号天然携带三向路由信息，可把"决策"变成空间上的路径选择。
 *
 * 验证：
 * 1. 三值信号 → 决策即路径：信号注入网络，沿值路由到叶子，无 PC/寄存器/指令
 * 2. 三值比较（a vs b）决策树：9 叶子，与冯诺依曼指令序列对比
 * 3. Kleene 三值 AND/OR 决策树（2 输入）
 * 4. 0=空 隔离带：未定义路径 → null（该路无结果）
 * 5. 复杂度对比表：同函数 深度/单元数（空间） vs 指令数（时间）
 * 6. 泛化性：任意三值函数都能用满决策树表达（决策树完备性）
 */
import { TritRouteNet, router, leaf, buildDecisionTree, sigKey, compareCosts } from "./dist/core/tritRouteNet.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}
const T = -1;

console.log("== 三向值驱动架构（决策=空间路径选择）==");

// [1] 三值符号路由：一个信号 → 直接路由到结果（无指令）
console.log("\n[1] 三值符号路由：决策即路径（无 PC/寄存器/指令）");
{
  // 输入 x ∈ {T,0,1} → 输出 x 本身（恒等路由）
  const root = router("x", [leaf("T路", T), leaf("0路", 0), leaf("1路", 1)]);
  const net = new TritRouteNet(root);
  for (const x of [T, 0, 1]) {
    const r = net.run([x]);
    check(`信号 ${x} → 结果 ${r.value}（路径 ${r.path.join("→")}）`, r.value === x,
      r.path.join("→"));
  }
  // 无寄存器/无 PC：路径即结果，一次路由
  console.log("  关键：1 个路由单元，0 条指令，0 个寄存器——决策就是信号选择路径");
}

// [2] 三值比较 a vs b（决策树 2 层，9 叶子）
console.log("\n[2] 三值比较 a vs b：决策树（空间路由）vs 冯诺依曼（时间跳转）");
{
  // 构造真值表：key=a+b，value = sign(a-b)
  const table = new Map();
  for (const a of [T, 0, 1]) {
    for (const b of [T, 0, 1]) {
      table.set(sigKey([a, b]), (a - b > 0 ? 1 : a - b < 0 ? T : 0));
    }
  }
  const { net, depth, nodes } = buildDecisionTree(2, table);
  check("决策树深度 = 2（信号流经 2 层路由）", depth === 2, `depth=${depth}`);
  check("决策树单元数 = 13（满 3 叉 2 层 + 9 叶子）", nodes === 13, `nodes=${nodes}`);
  // 全 9 组合验证
  let allOk = true;
  for (const a of [T, 0, 1]) {
    for (const b of [T, 0, 1]) {
      const expect = a - b > 0 ? 1 : a - b < 0 ? T : 0;
      const r = net.run([a, b]);
      if (r.value !== expect) { allOk = false; console.log(`  ❌ a=${a} b=${b}: 期望${expect} 得${r.value}`); }
    }
  }
  check("三值比较 9 组合全对（空间路由无指令）", allOk);
}

// [3] Kleene 三值 AND（min）/ OR（max）：决策树
console.log("\n[3] Kleene 三值 AND/OR：决策树（空间）vs 门电路（代数）");
{
  const mkAndTable = () => {
    const t = new Map();
    for (const a of [T, 0, 1]) for (const b of [T, 0, 1]) t.set(sigKey([a, b]), Math.min(a, b));
    return t;
  };
  const mkOrTable = () => {
    const t = new Map();
    for (const a of [T, 0, 1]) for (const b of [T, 0, 1]) t.set(sigKey([a, b]), Math.max(a, b));
    return t;
  };
  for (const [name, mk] of [["AND(min)", mkAndTable], ["OR(max)", mkOrTable]]) {
    const { net, depth, nodes } = buildDecisionTree(2, mk());
    check(`${name} 决策树深度=${depth} 单元=${nodes}`, depth === 2 && nodes === 13);
    // 全 9 组合验证（min/max 定义）
    let ok = true;
    for (const a of [T, 0, 1]) for (const b of [T, 0, 1]) {
      const expect = name.includes("AND") ? Math.min(a, b) : Math.max(a, b);
      const r = net.run([a, b]);
      if (r.value !== expect) { ok = false; console.log(`  ❌ ${name} a=${a} b=${b}: 期望${expect} 得${r.value}`); }
    }
    check(`${name} 9 组合全对`, ok);
  }
}

// [4] 0=空 隔离带：未定义路径 → null
console.log("\n[4] 0=空 隔离带（该路无结果）");
{
  // 部分函数：只定义 1 路，其余为 null
  const root = router("x", [leaf("T路", T), null, leaf("1路", 1)]);
  const net = new TritRouteNet(root);
  const rT = net.run([T]), r0 = net.run([0]), r1 = net.run([1]);
  check("T 路 → 结果", rT.value === T, `value=${rT.value}`);
  check("0 路 → null（隔离带：无结果）", r0.value === null, `value=${r0.value}`);
  check("1 路 → 结果", r1.value === 1, `value=${r1.value}`);
  console.log("  关键：0=空 既是信号值又是隔离带——未定义路径不占资源，天然稀疏");
}

// [5] 决策树完备性：任意三值函数（n 输入）都能表达
console.log("\n[5] 决策树完备性：任意三值函数 → 满决策树可表达");
{
  const n = 3; // 3 输入，3^3=27 种输入
  // 随机一个 3 输入函数
  const table = new Map();
  for (let i = 0; i < 27; i++) {
    const key = i.toString(3).padStart(n, "0");
    table.set(key, ([T, 0, 1])[i % 3]);
  }
  const { net, depth, nodes } = buildDecisionTree(n, table);
  check(`3 输入决策树深度=${depth}（${n} 层）`, depth === n);
  check(`满 3 叉树单元数 = ${nodes}（(3^4-1)/2）`, nodes === 40);
  console.log(`  完备性：任何 3 输入三值函数都能用深度 ${depth} 的满决策树表达——` +
    `因为每个输入贡献 3 路，穷尽所有组合（${3 ** n} 叶子）`);
}

// [6] 复杂度对比表：三向值驱动（空间）vs 冯诺依曼（时间）
console.log("\n[6] 复杂度对比：三向值驱动（深度/空间）vs 冯诺依曼（指令/时间）");
{
  console.log("  输入数 | 决策深度 | 空间(单元数) | 冯诺依曼指令数 | 指令:深度比");
  for (const n of [1, 2, 3, 4, 5]) {
    const c = compareCosts(n);
    const ratio = (c.vonNeumannInsts / c.decisionTree.depth).toFixed(1);
    console.log(`   ${n}      |   ${c.decisionTree.depth}     |   ${c.decisionTree.nodes}      |   ${c.vonNeumannInsts}         |   ${ratio}`);
  }
  check("决策深度 = 输入数（每输入 1 次路由，无额外跳转）", compareCosts(3).decisionTree.depth === 3);
  console.log("  关键：冯诺依曼的决策深度 ≈ 2×输入数（CMP+跳转），三向值驱动 = 输入数（直接路由）");
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
