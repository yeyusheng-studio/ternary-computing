/**
 * verify43：TC-1 三进制一号机 · 三进制自己的栈（step2）
 *
 * 验证栈语义（不抄二进制的 SP+栈帧，用 0=哨兵）：
 * 1. PUSH/POP round-trip
 * 2. 栈向负地址生长（数据区 1..40 在正方向，栈区 -1..-40 在负方向）
 * 3. 栈底 = 地址 0 的 0 哨兵（读空内存得 0 = 栈空）
 * 4. 栈空再 POP 得 0（而不是崩/未定义）
 * 5. 栈溢出检测（超过 40 层报错）
 * 6. 表达式求值：(1+2)×3-4 = 5（RPN 后缀，真程序）
 */

import { TernaryMem } from "./dist/core/ternaryMem.js";
import { TernaryVM2, toTern } from "./dist/core/ternaryVM.js";
import { fromBalancedTernary } from "./dist/core/ternary.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

console.log("== TC-1 三进制一号机 · 三进制自己的栈 ==");

// 1. PUSH/POP round-trip
console.log("\n[1] PUSH/POP round-trip");
{
  const mem = new TernaryMem();
  const vm = new TernaryVM2([
    "LOAD R0, 5",
    "PUSH R0",
    "LOAD R0, 3",
    "PUSH R0",
    "POP R1",
    "POP R2",
    "HALT",
  ], {}, mem);
  const r = vm.run();
  check("程序正常结束", r.ok, r.msg);
  const s = vm.stateSnap;
  check("POP 先出 3（后进先出）", fromBalancedTernary(s.regs.R1) === 3, `R1=${s.regs.R1}`);
  check("POP 再出 5", fromBalancedTernary(s.regs.R2) === 5, `R2=${s.regs.R2}`);
  check("栈空后 SP 回到底 0", s.sp === 0, `sp=${s.sp}`);
}

// 2. 负向生长
console.log("\n[2] 栈向负地址生长");
{
  const mem = new TernaryMem();
  const vm = new TernaryVM2([
    "LOAD R0, 7",
    "PUSH R0",
    "HALT",
  ], {}, mem);
  vm.run();
  check("第一次 PUSH 写入地址 T（-1）", fromBalancedTernary(mem.read("T")) === 7, `[T]=${mem.read("T")}（=7）`);
  check("地址 0 仍空（哨兵没被碰）", mem.read("0") === null);
  check("正地址 1 仍空（数据区没被碰）", mem.read("1") === null);
}

// 3. 0=哨兵：栈空 POP 得 0
console.log("\n[3] 栈空 POP 得 0（0=哨兵）");
{
  const mem = new TernaryMem();
  const vm = new TernaryVM2([
    "POP R0",
    "HALT",
  ], {}, mem);
  const r = vm.run();
  check("程序正常结束", r.ok, r.msg);
  check("空栈 POP → R0 = 0", vm.stateSnap.regs.R0 === "0", `R0=${vm.stateSnap.regs.R0}`);
  check("地址 0 仍是空（读空得 0，不是写入）", mem.read("0") === null);
}

// 4. 溢出检测
console.log("\n[4] 栈溢出保护");
{
  const mem = new TernaryMem();
  const lines = ["LOAD R0, 1"];
  for (let i = 0; i < 45; i++) lines.push("PUSH R0");
  const vm = new TernaryVM2(lines, {}, mem);
  const r = vm.run();
  check("压 45 层（栈区上限 40）→ 报错", !r.ok && r.msg.includes("栈溢出"), `msg=${r.msg}`);
  check("栈底哨兵未被破坏", mem.read("0") === null);
}

// 5. 表达式求值：(1+2)×3-4 = 5
console.log("\n[5] 表达式求值 (1+2)×3-4 = 5（RPN）");
{
  const mem = new TernaryMem();
  const vm = new TernaryVM2([
    "; RPN: 1 2 + 3 × 4 −",
    "LOAD R0, 1",
    "PUSH R0",
    "LOAD R0, 2",
    "PUSH R0",
    "POP R1",
    "POP R0",
    "ADD R0, R1",
    "PUSH R0",
    "LOAD R0, 3",
    "PUSH R0",
    "POP R1",
    "POP R0",
    "MUL R0, R1",
    "PUSH R0",
    "LOAD R0, 4",
    "PUSH R0",
    "POP R1",
    "POP R0",
    "SUB R0, R1",
    "PUSH R0",
    "POP R2",
    "HALT",
  ], {}, mem);
  const r = vm.run();
  check("程序正常结束", r.ok, r.msg);
  check("表达式结果 R2 = 5", fromBalancedTernary(vm.stateSnap.regs.R2) === 5, `R2=${vm.stateSnap.regs.R2}`);
  check("栈用回负区（SP=0 已弹空）", vm.stateSnap.sp === 0);
  check("中间值都在负地址栈区", mem.dump().filter((e) => e.written && fromBalancedTernary(e.addr) > 0).length === 0);
}

// 6. 负地址与数据区分工
console.log("\n[6] 正=数据区 负=栈区（0=镜子）");
{
  const mem = new TernaryMem();
  const vm = new TernaryVM2([
    "LOAD R0, 99",
    "STORE [10], R0",   // 数据区（正地址）
    "LOAD R0, 7",
    "PUSH R0",          // 栈区（负地址）
    "HALT",
  ], {}, mem);
  vm.run();
  const dump = mem.dump();
  const written = dump.filter((e) => e.written);
  check("写了 2 格", written.length === 2);
  const neg = written.filter((e) => fromBalancedTernary(e.addr) < 0);
  const pos = written.filter((e) => fromBalancedTernary(e.addr) > 0);
  check("正地址 1 格（数据）", pos.length === 1 && fromBalancedTernary(pos[0].value) === 99);
  check("负地址 1 格（栈）", neg.length === 1 && fromBalancedTernary(neg[0].value) === 7);
  check("地址 0 始终空（镜子不参与）", !mem.isWritten("0"));
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
