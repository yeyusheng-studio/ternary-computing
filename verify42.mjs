/**
 * verify42：TC-1 三进制一号机 · 第一个真实程序（step1）
 *
 * "找最大值"：数组存于内存（LD/STORE + 寄存器间接寻址），
 * 用 0 作终止符——三进制内存"0=空"语义让循环天然结束。
 *
 * 验证：
 * 1. 程序跑出正确最大值 5
 * 2. 内存写入 6 格（5 元素 + 1 终止符）
 * 3. 0 终止符确实生效（读空内存得 0 → JZ 跳出）
 * 4. 单步执行路径正确（trace 里出现 JZ 跳转）
 */

import { TernaryMem } from "./dist/core/ternaryMem.js";
import { TernaryVM2 } from "./dist/core/ternaryVM.js";
import { fromBalancedTernary } from "./dist/core/ternary.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

const PROG = [
  "; 找最大值：数组存于地址 1..1TT（1,2,3,4,5），0 终止符在 1T0（6）",
  "LOAD R0, 5",
  "STORE [1], R0",
  "LOAD R0, 3",
  "STORE [1T], R0",
  "LOAD R0, 4",
  "STORE [10], R0",
  "LOAD R0, 1",
  "STORE [11], R0",
  "LOAD R0, 2",
  "STORE [1TT], R0",
  "LOAD R0, 0",
  "STORE [1T0], R0",
  "LOAD R2, 0",
  "LOAD R0, 1",
  "scan:",
  "LOAD R1, [R0]",
  "JZ  R1, done",
  "CMP R1, R2",
  "JN  R3, skip",
  "MOV R2, R1",
  "skip:",
  "ADD R0, 1",
  "JMP scan",
  "done:",
  "HALT",
];

console.log("== TC-1 三进制一号机 · 第一个真实程序（找最大值） ==");

const mem = new TernaryMem();
const vm = new TernaryVM2(PROG, {}, mem);
const r = vm.run();
check("程序正常结束", r.ok, r.msg);

const s = vm.stateSnap;
console.log("\n[1] 结果");
check("最大值 R2 = 5", fromBalancedTernary(s.regs.R2) === 5, `R2=${s.regs.R2}`);
check("扫描指针 R0 停在 1T0 处（地址 6）", s.regs.R0 === "1T0", `R0=${s.regs.R0}`);

console.log("\n[2] 内存状态");
check("写入 6 格", mem.writtenCount === 6, `written=${mem.writtenCount}`);
check("数组格已写", mem.isWritten("1") && mem.isWritten("1TT"));
check("终止符格已写 0（0≠空）", mem.isWritten("1T0") && mem.read("1T0") === "0");

console.log("\n[3] 0=终止符 语义");
const trace = s.trace;
// trace 里精确匹配"（跳转）"，排除"（不跳转）"
const jzJump = trace.filter((t) => t.includes("JZ") && t.includes("（跳转）"));
check("JZ 在读到 0 时真正跳转 1 次", jzJump.length === 1, `jump=${jzJump.length}`);
const loadCount = trace.filter((t) => t.includes("LOAD R1, [R0]")).length;
check("扫描了 6 格（5 元素 + 1 终止符）", loadCount === 6, `load=${loadCount}`);
const loopCount = trace.filter((t) => t.includes("JMP scan")).length;
check("JMP scan 执行 5 次（第 6 格由 JZ 退出）", loopCount === 5, `loop=${loopCount}`);

console.log("\n[4] 逐元素比较路径");
// 手动模拟：5→max, 3→skip, 4→skip, 1→skip, 2→skip, 0→done
// 只有 5 更新 max（5 是最大，4 不更新）
const movHits = trace.filter((t) => t.includes("MOV R2")).length;
check("max 仅更新 1 次（5）", movHits === 1, `MOV=${movHits}`);

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
