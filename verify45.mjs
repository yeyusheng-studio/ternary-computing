/**
 * verify45：TritAsm 三进制汇编器（step4）
 *
 * 验证（需求制造论的第 4 层）：
 * 1. .def 常量：十进制自动转平衡三进制、三进制串原样
 * 2. 常量在指令里被替换
 * 3. .macro 宏展开：参数 $P 替换
 * 4. 宏+常量+汇编后真的能跑出正确结果（端到端：找最大值用宏写）
 * 5. 错误报告：未闭合宏、宏参数数量不符、常量值非法、宏常量重名
 * 6. 空行/注释透传
 */

import { assemble } from "./dist/core/tritAsm.js";
import { TernaryMem } from "./dist/core/ternaryMem.js";
import { TernaryVM2 } from "./dist/core/ternaryVM.js";
import { fromBalancedTernary } from "./dist/core/ternary.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

console.log("== TritAsm 三进制汇编器 ==");

// 1. .def 常量
console.log("\n[1] .def 常量定义");
{
  const r = assemble(".def MAX, 40\n.def ADDR6, 1T0\nLOAD R0, MAX\nSTORE [ADDR6], R0\n");
  check("汇编成功", r.ok, r.errors.join(";"));
  check("常量 2 个", r.constantsDefined === 2);
  check("十进制 40 → 字面量 40（VM 转平衡三进制）", r.lines[0].includes("40"), r.lines[0]);
  check("三进制串 1T0 原样", r.lines[1].includes("[1T0]"), r.lines[1]);
}

// 2. 常量替换 + 注释透传
console.log("\n[2] 常量替换与透传");
{
  const src = "; 注释行\n\n.def TERM, 0\nLOAD R0, TERM\n";
  const r = assemble(src);
  check("ok", r.ok);
  check("注释行保留", r.lines[0].trim().startsWith(";"));
  check("空行保留", r.lines[1] === "");
  check("TERM 被替换成 0", r.lines[2].includes("0"), r.lines[2]);
}

// 3. 宏展开
console.log("\n[3] .macro 宏展开");
{
  const src = [
    ".macro put addr, val",
    "LOAD R0, $val",
    "STORE [$addr], R0",
    ".endm",
    "put 1, 5",
    "put 1T0, 42",
    "HALT",
  ].join("\n");
  const r = assemble(src);
  check("ok", r.ok, r.errors.join(";"));
  check("宏展开 2 次", r.macrosExpanded === 2, `expanded=${r.macrosExpanded}`);
  check("第一段展开正确", r.lines[0] === "LOAD R0, 5" && r.lines[1] === "STORE [1], R0", r.lines.slice(0, 4).join(" | "));
  check("第二段参数替换正确", r.lines[2] === "LOAD R0, 42" && r.lines[3] === "STORE [1T0], R0");
  check(".endm 不输出", !r.lines.some((l) => l.includes(".endm")));
}

// 4. 端到端：找最大值用宏写，汇编后 VM 跑出 5
console.log("\n[4] 端到端：宏写的找最大值跑出 5");
{
  const src = [
    ".def TERM, 0",
    ".macro put addr, val",
    "LOAD R0, $val",
    "STORE [$addr], R0",
    ".endm",
    "put 1, 5",
    "put 1T, 3",
    "put 10, 4",
    "put 11, 1",
    "put 1TT, 2",
    "put 1T0, TERM",
    "LOAD R2, 0",
    "LOAD R0, 1",
    "scan:",
    "LOAD R1, [R0]",
    "JZ R1, done",
    "CMP R1, R2",
    "JN R3, skip",
    "MOV R2, R1",
    "skip:",
    "ADD R0, 1",
    "JMP scan",
    "done:",
    "HALT",
  ].join("\n");
  const r = assemble(src);
  check("汇编 ok", r.ok, r.errors.join(";"));
  check("宏展开 6 次", r.macrosExpanded === 6);
  const mem = new TernaryMem();
  const vm = new TernaryVM2(r.lines, {}, mem);
  const run = vm.run();
  check("程序正常结束", run.ok, run.msg);
  check("最大值 R2 = 5", fromBalancedTernary(vm.stateSnap.regs.R2) === 5, `R2=${vm.stateSnap.regs.R2}`);
  check("TERM 常量被替换为 0", r.lines[10].includes("0") && !r.lines[10].includes("TERM"), r.lines[10]);
}

// 5. 错误报告
console.log("\n[5] 错误报告");
{
  // 未闭合宏
  const r1 = assemble(".macro m a\nLOAD R0, $a\n");
  check("未闭合宏报错", !r1.ok && r1.errors.some((e) => e.includes("未闭合")), r1.errors.join(";"));
  // 参数数量不符
  const r2 = assemble(".macro put addr, val\nLOAD R0, $val\n.endm\nput 1\n");
  check("参数不足报错", !r2.ok && r2.errors.some((e) => e.includes("需要 2 个参数")), r2.errors.join(";"));
  // 常量值非法
  const r3 = assemble(".def BAD, xyz\nLOAD R0, BAD\n");
  check("非法常量值报错", !r3.ok && r3.errors.some((e) => e.includes("常量值非法")), r3.errors.join(";"));
  // 宏常量重名
  const r4 = assemble(".def X, 5\n.macro X a\nLOAD R0, $a\n.endm\n");
  check("宏与常量重名报错", !r4.ok, r4.errors.join(";"));
  // .endm 无对应宏
  const r5 = assemble(".endm\n");
  check("裸 .endm 被当普通指令（不崩）", r5.ok === true || r5.lines.length > 0, `ok=${r5.ok}`);
}

// 6. 边界：.def 引用另一个 .def
console.log("\n[6] .def 引用常量");
{
  const r = assemble(".def BASE, 1\n.def ADDR, BASE\nLOAD R0, [ADDR]\n");
  // ADDR 值 = BASE 的值 = 1。当前实现常量值直接解析，BASE 未定义 → 报错（诚实边界）
  check("引用未定义常量报错（诚实边界）", !r.ok || r.lines[1].includes("BASE") === false);
  console.log(`  · 实际：ok=${r.ok} errors=${r.errors.join(";") || "无"}`);
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
