/**
 * verify46：TC-1 三进制一号机 · 表驱动（step5）
 *
 * 三进制最漂亮的特性：CMP 一次给三态（-1/0/1）→ 符号查内存表 → 三向跳转。
 * 二进制要做两次比较+标志链，三进制一次 CMP + 一次查表。
 *
 * 验证：
 * 1. .label 伪指令（函数入口行号 → 常量）
 * 2. 三态符号分发器：正数→正处理 / 负数→负处理 / 零→零处理（表驱动）
 * 3. JMPR 寄存器跳转
 * 4. 内存表存在数据区（基址+符号偏移 = 三个入口）
 * 5. 汇编器常量引用（.def A, B）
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

console.log("== TC-1 三进制一号机 · 表驱动 ==");

// 符号分发器源码：测试数存地址 10(8)，表基址 1T0(6)，表项 5,6,7 = 负/零/正入口
const SRC = [
  "; 三态符号分发器：CMP 一次给三态 → 查内存表 → 三向跳转",
  ".def TBL, 1T0",
  ".label FN_NEG",
  ".label FN_ZERO",
  ".label FN_POS",
  "",
  "; 建表：三个入口行号 → 内存 5,6,7（TBL-1/TBL/TBL+1）",
  "LOAD R0, FN_NEG",
  "STORE [1TT], R0",
  "LOAD R0, FN_ZERO",
  "STORE [1T0], R0",
  "LOAD R0, FN_POS",
  "STORE [1T1], R0",
  "",
  "; 分发：测试数（地址 8）→ CMP → 符号查表 → JMPR",
  "LOAD R0, [10]",
  "CMP R0, 0",
  "LOAD R1, TBL",
  "ADD R1, R3",
  "LOAD R0, [R1]",
  "JMPR R0",
  "",
  "FN_NEG:",
  "LOAD R2, T",
  "HALT",
  "FN_ZERO:",
  "LOAD R2, 0",
  "HALT",
  "FN_POS:",
  "LOAD R2, 1",
  "HALT",
];

// 1. .label 与汇编
console.log("\n[1] .label 与汇编");
{
  const r = assemble(SRC.join("\n"));
  check("汇编成功", r.ok, r.errors.join(";"));
  check("含 .label 常量（FN_*）", r.constantsDefined >= 3, `constants=${r.constantsDefined}`);
  // FN_NEG 行号应为 12（前 12 条有效指令后）
  const negLine = r.lines.findIndex((l) => l.includes("FN_NEG:") && l.trim().endsWith(":"));
  // 有效指令行数计算：FN_NEG 是第 12 条有效指令（0-based 12）
  const beforeNeg = r.lines.slice(0, r.lines.indexOf(r.lines[negLine])).filter((l) => { const t = l.trim(); return t && !t.startsWith(";"); }).length;
  check("FN_NEG 行号 = 12", beforeNeg === 12, `beforeNeg=${beforeNeg}`);
}

// 2. 符号分发：正数 → R2=1
console.log("\n[2] 正数分发（+5 → 正处理）");
{
  const r = assemble(SRC.join("\n"));
  const mem = new TernaryMem();
  mem.write("10", "1TT"); // +5
  const vm = new TernaryVM2(r.lines, {}, mem);
  const run = vm.run();
  check("程序正常结束", run.ok, run.msg);
  check("R2 = 1（正）", vm.stateSnap.regs.R2 === "1", `R2=${vm.stateSnap.regs.R2}`);
}

// 3. 负数分发
console.log("\n[3] 负数分发（-3 → 负处理）");
{
  const r = assemble(SRC.join("\n"));
  const mem = new TernaryMem();
  mem.write("10", "T0"); // -3
  const vm = new TernaryVM2(r.lines, {}, mem);
  const run = vm.run();
  check("程序正常结束", run.ok, run.msg);
  check("R2 = T（负）", vm.stateSnap.regs.R2 === "T", `R2=${vm.stateSnap.regs.R2}`);
}

// 4. 零分发
console.log("\n[4] 零分发（0 → 零处理）");
{
  const r = assemble(SRC.join("\n"));
  const mem = new TernaryMem();
  mem.write("10", "0"); // 0
  const vm = new TernaryVM2(r.lines, {}, mem);
  const run = vm.run();
  check("程序正常结束", run.ok, run.msg);
  check("R2 = 0（零）", vm.stateSnap.regs.R2 === "0", `R2=${vm.stateSnap.regs.R2}`);
}

// 5. 表驱动：内存表确实存了三个入口
console.log("\n[5] 内存表内容");
{
  const r = assemble(SRC.join("\n"));
  const mem = new TernaryMem();
  mem.write("10", "1TT");
  const vm = new TernaryVM2(r.lines, {}, mem);
  vm.run();
  // FN_NEG/FN_ZERO/FN_POS 行号由 .label 解析：函数在物理行中，行号应在 12/14/16 附近
  const negAddr = fromBalancedTernary(mem.read("1TT"));
  const zeroAddr = fromBalancedTernary(mem.read("1T0"));
  const posAddr = fromBalancedTernary(mem.read("1T1"));
  check("三个入口已写入内存表", negAddr > 0 && zeroAddr > 0 && posAddr > 0, `[5]=${negAddr} [6]=${zeroAddr} [7]=${posAddr}`);
  check("入口互不相同", negAddr !== zeroAddr && zeroAddr !== posAddr && negAddr !== posAddr);
}

// 6. .def 引用常量
console.log("\n[6] .def 引用已定义常量");
{
  const r = assemble(".def BASE, 1T0\n.def TBL2, BASE\nLOAD R1, TBL2\n");
  check("ok", r.ok, r.errors.join(";"));
  check("TBL2 = BASE = 1T0", r.lines[0].includes("1T0"), r.lines[0]);
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
