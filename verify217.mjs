/** verify217 —— TC-2 可编程运行器：用户程序能在池上真跑
 *
 * 验证「这台计算机可编程」——不是演示固定程序，而是：
 *   汇编任意源码 → 写入池 → FastVM 执行 → 输出区读取（遇「空」即止）
 *
 * 覆盖：
 *   A. 三个内置示例的正确输出
 *   B. 「空」作输出终止符（不写长度也能正确读出）
 *   C. 立即数越界拦截（9-trit 上限 ±9841，静默环绕是真实陷阱）
 *   D. 汇编错误的清晰报错
 *   E. 与传统 VM 输出一致（黄金参考对拍）
 *   F. 池规模/输出上限/步数上限等边界
 */
import { runTc2, SAMPLES, findSample } from "./dist/core/tc2Runner.js";
import { TernaryFlatStore } from "./dist/core/ternaryFlatStore.js";
import { TernaryMachineVM } from "./dist/core/ternaryMachineVM.js";
import { assemble } from "./dist/core/tc2asm.js";
import { toBalancedTernary, fromBalancedTernary } from "./dist/core/ternary.js";

let pass = 0, fail = 0;
function ok(c, n, d = "") { if (c) { pass++; console.log(`  ✅ ${n}${d ? " —— " + d : ""}`); } else { fail++; console.log(`  ❌ ${n}${d ? " —— " + d : ""}`); } }

console.log("=== verify217 · TC-2 可编程运行器 ===\n");

/* ---------- A. 内置示例 ---------- */
console.log("--- A. 内置示例输出 ---");
{
  const sum = findSample("SUM");
  const r = runTc2(sum.source, { input: sum.input });
  ok(r.ok && r.halted, "SUM 正常停机", `${r.steps} 步`);
  ok(r.output[0] === 45, "SUM 求和正确", `5+7+9+11+13 = ${r.output[0]}`);
  ok(r.output[1] === 5, "SUM 计数正确", `${r.output[1]} 个`);

  const mm = findSample("MINMAX");
  const r2 = runTc2(mm.source, { input: mm.input });
  ok(r2.output[0] === 99 && r2.output[1] === 1, "MINMAX 正确", `max=${r2.output[0]} min=${r2.output[1]}`);

  const fib = findSample("FIB");
  const r3 = runTc2(fib.source);
  const expect = [1, 1, 2, 3, 5, 8, 13, 21, 34, 55, 89, 144, 233, 377, 610, 987];
  ok(r3.output.length === 16 && r3.output.every((v, i) => v === expect[i]),
    "FIB 前 16 项正确", r3.output.join(","));
}

/* ---------- B. 「空」作输出终止符 ---------- */
console.log("\n--- B. 「空」作输出终止符 ---");
{
  // 只写 3 个输出，不写长度；读取靠遇空停止
  const src = [
    "MOV R0, 2000",
    "MOV R1, 7", "STORE [R0], R1", "ADD R0, 1",
    "MOV R1, 8", "STORE [R0], R1", "ADD R0, 1",
    "MOV R1, 9", "STORE [R0], R1",
    "HALT",
  ];
  const r = runTc2(src);
  ok(r.output.length === 3 && r.output.join(",") === "7,8,9",
    "程序未声明长度，读取按空终止", `[${r.output.join(",")}]`);
}

/* ---------- C. 立即数越界拦截 ---------- */
console.log("\n--- C. 立即数越界拦截 ---");
{
  const r = runTc2(["MOV R0, 10000", "HALT"]);
  ok(!r.ok && /越界/.test(r.error ?? ""), "10000 被拦截（9-trit 上限 9841）", r.error?.slice(0, 40));
  const r2 = runTc2(["MOV R0, 9841", "HALT"]);
  ok(r2.ok, "9841 边界值放行");
  const r3 = runTc2(["MOV R0, -9841", "HALT"]);
  ok(r3.ok, "-9841 边界值放行");
  const r4 = runTc2(["STORE [10000], R0", "HALT"]);
  ok(!r4.ok, "直接地址 10000 也被拦截", r4.error?.slice(0, 40));
}

/* ---------- D. 汇编错误 ---------- */
console.log("\n--- D. 汇编错误报错 ---");
{
  const r = runTc2(["MOV R0", "HALT"]);
  ok(!r.ok, "残缺指令被报错", r.error?.slice(0, 40));
  const r2 = runTc2(["FOOBAR R0, 1"]);
  ok(!r2.ok, "未知指令被报错", r2.error?.slice(0, 40));
}

/* ---------- E. 与传统 VM 对拍 ---------- */
console.log("\n--- E. 与传统 VM 对拍（FIB） ---");
{
  const fib = findSample("FIB");
  const fast = runTc2(fib.source);

  // 用原 VM 跑同一程序
  const asm = assemble(fib.source);
  const pool = new TernaryFlatStore(12);
  for (let i = 0; i < asm.words.length; i++) pool.raw.writeRawAt(i, asm.words[i]);
  const vm = new TernaryMachineVM({ fs: pool, progStart: 0, progSize: asm.words.length, dataStart: 0 });
  vm.setTrace(false);
  let steps = 0;
  while (vm.stateSnap.running && steps < 1_000_000) {
    const r = vm.step();
    if (r.ok) steps++; else break;
    if (steps % 400 === 0) vm.clearTrace();
  }
  const out = [];
  for (let i = 0; i < 64; i++) {
    const s = pool.raw.readAt(2000 + i);
    if (s === null || s === undefined) break;
    out.push(fromBalancedTernary(s));
  }
  ok(steps === fast.steps, "步数一致", `${steps} vs ${fast.steps}`);
  ok(out.join(",") === fast.output.join(","), "输出一致", out.join(","));
}

/* ---------- F. 边界 ---------- */
console.log("\n--- F. 边界 ---");
{
  const r = runTc2(["LOOP:", "JMP LOOP"], { maxSteps: 1000 });
  ok(r.steps >= 1000 || !r.halted, "死循环被步数上限截断", `${r.steps} 步（上限 1000）`);

  const r2 = runTc2(["MOV R0, 2000", "MOV R1, 1", "STORE [R0], R1", "HALT"], { outLimit: 1 });
  ok(r2.output.length === 1, "outLimit 生效", `${r2.output.length} 个`);

  const r3 = runTc2(["HALT"]);
  ok(r3.ok && r3.halted && r3.output.length === 0, "空程序（只 HALT）安全");

  const r4 = runTc2(["MOV R0, 1"]);   // 无 HALT
  ok(!r4.halted, "无 HALT 时以越界结束", `halted=${r4.halted} steps=${r4.steps}`);
}

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log("  TC-2 可编程：任意源码 → 池上执行 → 输出（遇空止）");
if (fail > 0) process.exit(1);