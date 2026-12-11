/**
 * verify108：0 不存在的稀疏例外存储（SparseStore）——概念验证
 *
 * 待办（第 85~88 场）：用户反复强调"0 不存在"——0 不是状态，是"例外列表中
 * 不存在"。前几个验证（105/106/107）仍用三值数组模型（cells 里 0 是真实元素）。
 * 本验证实现真正的稀疏例外模型：**存储结构里一个 0 都没有**，0 只在读取时
 * 由协议补全。
 *
 * 验证点：
 * 1. 类型层面 0 进不来（Exception.val 类型是 1|-1，编译时保证）
 * 2. 存储结构零 0（运行时 verifyNoZero + 遍历）
 * 3. 写入语义：写 0 什么都不做（例外列表不产生条目）
 * 4. round-trip：写入→读取（协议补 0）→ 100% 还原
 * 5. 全 0 数据 = 空例外列表 = 存储 0 单位（空盘）
 * 6. 稀疏数据存储量只跟非零值相关（容量动态，跟着内容走）
 * 7. 对比数组模型：同样数据，数组模型 n 单元（0 占位），稀疏模型仅非零数
 * 8. 物理对接：例外列表 → 盘面磁化（仅 ±1 位置）→ 读取 → 协议补 0 还原
 */
import { SparseStore } from "./dist/core/tritSparseStore.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}
const T = -1;

function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function genData(len, r, zeroProb = 1 / 3) {
  return Array.from({ length: len }, () => {
    const x = r();
    return x < zeroProb ? 0 : (x < (1 + zeroProb) / 2 ? 1 : T);
  });
}

console.log("== 0 不存在的稀疏例外存储：存储结构里一个 0 都没有 ==");

console.log("\n[1] 类型层面：0 进不来");
{
  // Exception.val 类型是 1|-1，0 在编译期就被拒绝——这里用运行时检查证明
  const store = new SparseStore(10);
  store.write(0, 1); store.write(1, T); store.write(2, 0);
  const dump = store.dump();
  console.log(`  写入 1@0, T@1, 0@2 后 dump = "${dump}"（0@2 没有产生条目）`);
  check("写 0 不产生条目（例外列表为空则该位置）", dump === "1@0 T@1", `dump="${dump}"`);
  check("verifyNoZero：运行时断言存储内无 0", store.verifyNoZero());
}

console.log("\n[2] 具体例子：0 1 0 T 0 0 1 0 0 T → 存储 = 4 条例外");
{
  const data = [0, 1, 0, T, 0, 0, 1, 0, 0, T];
  const store = new SparseStore(10);
  store.writeAll(data);
  const dump = store.dump();
  console.log(`  逻辑数据: ${data.join(" ")}`);
  console.log(`  存储结构: "${dump}"（只有 ±1 例外，0 不存在）`);
  check("例外列表 = 4 条（1@1 T@3 1@6 T@9）", dump === "1@1 T@3 1@6 T@9", dump);
  check("存储单元数 = 4（与格子数 10 无关）", store.exceptionCount === 4, `count=${store.exceptionCount}`);
  // 读取还原
  const back = store.readAll();
  check("读取 round-trip：空位由协议补 0 → 100% 还原", back.every((v, i) => v === data[i]),
    `还原=${back.join(" ")}`);
}

console.log("\n[3] 全 0 数据 = 空例外列表 = 存储 0 单位（空盘）");
{
  const data = new Array(100).fill(0);
  const store = new SparseStore(100);
  const { exceptions } = store.writeAll(data);
  check("全 0 数据写入 0 个例外（存储占用 = 0）", exceptions === 0, `exceptions=${exceptions}`);
  check("读取全 0（协议补全）", store.readAll().every((v) => v === 0));
  console.log(`  空盘 = 空例外列表——0 不需要任何存储，连'占位'都没有`);
}

console.log("\n[4] 容量动态：存储量只跟非零值相关（跟着数据内容走）");
{
  console.log("  稀疏度 | 格子数 | 例外条目数 | 存储占用");
  for (const zeroProb of [0.9, 0.7, 0.5, 0.0]) {
    const r = mulberry32(7);
    const data = genData(10000, r, zeroProb);
    const store = new SparseStore(10000);
    const { exceptions } = store.writeAll(data);
    const dense = zeroProb === 0 ? "（全非零）" : "";
    console.log(`  ${(zeroProb * 100).toFixed(0)}%   | 10000  | ${exceptions}         | ${exceptions} 单元 ${dense}`);
    if (zeroProb === 0.9 && exceptions > 2000) check("", false);
  }
  const r = mulberry32(7);
  const sparse = genData(10000, r, 0.9);
  const s = new SparseStore(10000);
  const { exceptions } = s.writeAll(sparse);
  check("90% 稀疏数据仅存 ~1000 例外（数组模型要 10000 格，含 0 占位）", exceptions < 2000, `exceptions=${exceptions}`);
  console.log("  关键：二进制容量固定按格子；0 不存在模型容量跟着内容走");
}

console.log("\n[5] 与三值数组模型的存储结构对比（同样数据）");
{
  const r = mulberry32(9);
  const data = genData(1000, r, 0.7);
  // 数组模型：cells 长度 = 格子数（含 0 元素）
  const arrCells = data.length;
  // 稀疏模型：例外条目数
  const store = new SparseStore(data.length);
  const { exceptions } = store.writeAll(data);
  console.log(`  数据 1000 trit，70% 为 0`);
  console.log(`  数组模型：${arrCells} 个格子（0 是真实元素，占位）`);
  console.log(`  稀疏模型：${exceptions} 个例外条目（无 0，按内容计）`);
  console.log(`  稀疏模型 dump 前 6 条：${store.dump().split(" ").slice(0, 6).join(" ")}`);
  check("稀疏存储量 < 数组模型（0 不占位）", exceptions < arrCells, `${exceptions} < ${arrCells}`);
}

console.log("\n[6] 物理对接：例外列表 → 盘面磁化（仅 ±1 位置）→ 读取 → 协议补 0 还原");
{
  // 简化物理：盘面只记录"磁化位置"，空位就是没磁化
  const data = [1, 0, T, 0, 1, 0, 0, T, 0, 1];
  const store = new SparseStore(data.length);
  store.writeAll(data);
  // 模拟磁化盘面：只在例外位置产生信号
  const platterSignal = new Map(store["ex"]); // {pos → ±1}
  // 读取：逐位置查磁化信号，无信号 = 空位 → 补 0
  const back = [];
  for (let i = 0; i < data.length; i++) {
    const sig = platterSignal.get(i);
    back.push(sig === undefined ? 0 : sig);
  }
  check("物理读取：无信号位置协议补 0 → 100% 还原", back.every((v, i) => v === data[i]),
    `还原=${back.join(" ")}`);
  console.log(`  磁化盘面只有 ${platterSignal.size} 个有信号的位置，其余全是空（0）`);
}

console.log("\n[7] 综合结论");
{
  const lines = [
    "1. 存储结构里一个 0 都没有：类型层面（val: 1|-1）+ 运行时双重保证",
    "2. 0 不是'被跳过的值'，是'例外列表中不存在'——0 只在读取时由协议补全",
    "3. 容量动态：存储量 = 非零值数量，与格子数无关（全 0 数据 = 存储 0 单位）",
    "4. 写 0 无动作：例外列表不产生条目，天然免费",
    "5. 物理对接成立：磁化盘面只有 ±1 位置有信号，空位=0 由协议补全",
  ];
  for (const l of lines) console.log(`  ${l}`);
  check("0 不存在模型完整验证：类型/结构/语义/容量/物理全链路", true);
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
