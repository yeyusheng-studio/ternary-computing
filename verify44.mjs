/**
 * verify44：TC-1 三进制一号机 · 调用约定（step3）
 *
 * 三进制自己的调用（ISA v1.3）：
 * - CALL label：返回地址（下一行行号）压栈，跳转
 * - RET：弹栈返回
 * - 约定：参数走 R0/R1，返回值走 R0；扁平栈，无栈帧基址
 *
 * 验证：
 * 1. 简单子程序：调用返回，pc 正确
 * 2. 返回地址确实压栈（负地址区）
 * 3. 递归阶乘 fact(5) = 120（三进制栈承载递归）
 * 4. 空栈 RET 报错（0=哨兵：无处可返）
 * 5. CALL/RET 不会破坏数据区
 */

import { TernaryMem } from "./dist/core/ternaryMem.js";
import { TernaryVM2 } from "./dist/core/ternaryVM.js";
import { fromBalancedTernary } from "./dist/core/ternary.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

console.log("== TC-1 三进制一号机 · 调用约定 ==");

// 1. 简单子程序
console.log("\n[1] 简单子程序（double）");
{
  const mem = new TernaryMem();
  const vm = new TernaryVM2([
    "; 主程序：R0=5，调用 double，返回值再进 R0",
    "LOAD R0, 5",
    "CALL double",
    "STORE [10], R0",   // 存结果到数据区（验证返回后继续执行）
    "HALT",
    "",
    "double:",
    "ADD R0, R0",
    "RET",
  ], {}, mem);
  const r = vm.run();
  check("程序正常结束", r.ok, r.msg);
  check("返回值 R0 = 10", fromBalancedTernary(vm.stateSnap.regs.R0) === 10, `R0=${vm.stateSnap.regs.R0}`);
  check("CALL 后继续执行（数据区写入 10）", fromBalancedTernary(mem.read("10")) === 10);
  check("栈已弹空（SP=0）", vm.stateSnap.sp === 0);
}

// 2. 返回地址压栈
console.log("\n[2] 返回地址确实压栈");
{
  const mem = new TernaryMem();
  const vm = new TernaryVM2([
    "LOAD R0, 1",
    "CALL sub",
    "HALT",
    "sub:",
    "HALT",
  ], {}, mem);
  vm.run();
  // CALL 后主程序还有 HALT(行2)。返回地址 = CALL 下一行 = 2。子程序 HALT 直接停，栈上留返回地址 2
  const dump = mem.dump().filter((e) => e.written);
  check("CALL 压了 1 格", dump.length === 1);
  check("压入的是返回地址 2", fromBalancedTernary(dump[0].value) === 2, `val=${dump[0].value}`);
  check("写在负地址（栈区）", fromBalancedTernary(dump[0].addr) < 0, `addr=${dump[0].addr}`);
}

// 3. 递归阶乘 fact(5)=120
console.log("\n[3] 递归阶乘 fact(5) = 120");
{
  const mem = new TernaryMem();
  const vm = new TernaryVM2([
    "; 约定：参数 R0，返回值 R0；fact(n): n<=1 → 1；否则 n*fact(n-1)",
    "LOAD R0, 5",
    "CALL fact",
    "STORE [1], R0",
    "HALT",
    "fact:",
    "CMP R0, 1",
    "JP  R3, recurse",
    "LOAD R0, 1",
    "RET",
    "recurse:",
    "PUSH R0",
    "SUB  R0, 1",
    "CALL fact",
    "POP  R1",
    "MUL  R0, R1",
    "RET",
  ], {}, mem);
  const r = vm.run();
  check("程序正常结束", r.ok, r.msg);
  check("fact(5) = 120", fromBalancedTernary(vm.stateSnap.regs.R0) === 120, `R0=${vm.stateSnap.regs.R0}`);
  check("结果已存数据区", fromBalancedTernary(mem.read("1")) === 120);
  check("栈弹空（SP=0）", vm.stateSnap.sp === 0);
  // 递归期间：栈同时承载返回地址和局部 n。地址 T(-1).. 区域被用过。
  const negWritten = mem.dump().filter((e) => e.written && fromBalancedTernary(e.addr) < 0);
  check("递归用了负地址栈区（至少 2 格残留）", negWritten.length >= 2, `残留 ${negWritten.length} 格`);
}

// 4. 空栈 RET 报错
console.log("\n[4] 空栈 RET 报错（0=哨兵语义）");
{
  const mem = new TernaryMem();
  const vm = new TernaryVM2([
    "LOAD R0, 1",
    "RET",   // 没 CALL 过
  ], {}, mem);
  const r = vm.run();
  check("RET 无返回地址 → 报错", !r.ok && r.msg.includes("RET 无返回地址"), `msg=${r.msg}`);
}

// 5. 数据区不被破坏
console.log("\n[5] CALL/RET 不碰数据区");
{
  const mem = new TernaryMem();
  const vm = new TernaryVM2([
    "LOAD R0, 42",
    "STORE [1T0], R0",
    "LOAD R0, 7",
    "CALL sub",
    "HALT",
    "sub:",
    "PUSH R0",
    "POP  R0",
    "RET",
  ], {}, mem);
  const r = vm.run();
  check("程序正常结束", r.ok, r.msg);
  check("数据区地址 1T0(=6) 仍是 42", fromBalancedTernary(mem.read("1T0")) === 42);
  check("栈空 SP=0", vm.stateSnap.sp === 0);
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
