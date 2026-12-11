/**
 * verify47：TC-1 三进制一号机 · 三态符号 FSM（step6）
 *
 * 三进制状态机最自然的样子：
 * - 状态 = 三态（负/零/正），CMP/符号天然三分支
 * - 转移表 = 内存表（表驱动），9 槽 = 3 状态 × 3 输入
 * - 输入串终止 = 「空」而非「0」：TESTE 检测内存格空/已写，
 *   串里的 0 是合法 trit，不受终止符影响——二进制内存做不到
 *
 * 验证：
 * 1. TESTE 指令：空 → T，已写 → 1
 * 2. FSM 转移表建表正确（槽内容）
 * 3. 正数 "1T0T"（=17）→ 状态 1（正）
 * 4. 负数 "T01"（=-8）→ 状态 T（负）
 * 5. 零 "0" → 状态 0（零）
 * 6. 0 是合法值：输入串含 0 不影响判断（"1T0T" 中间就有 0）
 * 7. 空终止：地址 24 不写，TESTE 检测到空结束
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

const FSM = [
  "; 三态符号 FSM：读一串 trit，判断整体符号（负/零/正）",
  "; 状态编码：T=负 0=零 1=正；初始 0（零）",
  "; 转移表 9 槽（状态×输入）：槽=(s+1)*3+(x+1)",
  "; 槽内容：T T T T 0 1 1 1 1",
  ".def TBL, 1T0",
  ".def S0, 1T0",
  ".def S1, 1T1",
  ".def S2, 10T",
  ".def S3, 100",
  ".def S4, 101",
  ".def S5, 11T",
  ".def S6, 110",
  ".def S7, 111",
  ".def S8, 1TTT",
  ".macro put v, addr",
  "LOAD R0, $v",
  "STORE [$addr], R0",
  ".endm",
  "put T, S0",
  "put T, S1",
  "put T, S2",
  "put T, S3",
  "put 0, S4",
  "put 1, S5",
  "put 1, S6",
  "put 1, S7",
  "put 1, S8",
  "",
  "; 主循环：状态在 R0，指针 R1=1T1T(20)",
  "LOAD R0, 0",
  "LOAD R1, 1T1T",
  "loop:",
  "TESTE R2, [R1]",
  "JN   R2, done",
  "LOAD R2, [R1]",
  "LOAD R3, 3",
  "ADD  R0, 1",
  "MUL  R0, R3",
  "ADD  R0, 1",
  "ADD  R0, R2",
  "LOAD R3, TBL",
  "ADD  R0, R3",
  "LOAD R0, [R0]",
  "ADD  R1, 1",
  "JMP  loop",
  "done:",
  "HALT",
];

function runFsm(trits) {
  const r = assemble(FSM.join("\n"));
  const mem = new TernaryMem();
  // 输入串写进地址 20(1T1T) 起；末尾不写 = 空终止符
  const addrStart = 20;
  trits.forEach((t, i) => mem.write(TernaryMem.indexToAddr(TernaryMem.addrToIndex(toTern(addrStart + i))), t));
  const vm = new TernaryVM2(r.lines, {}, mem);
  const run = vm.run();
  return { asm: r, vm, mem, run };
}

// 简易十进制→平衡三进制
function toTern(n) {
  if (n === 0) return "0";
  let x = Math.trunc(n), d = "";
  while (x !== 0) {
    let rem = x % 3, q = Math.trunc(x / 3);
    if (rem === 2) { rem = -1; q += 1; }
    else if (rem === -2) { rem = 1; q -= 1; }
    d = (rem === -1 ? "T" : rem === 1 ? "1" : "0") + d;
    x = q;
  }
  return d;
}

console.log("== TC-1 三进制一号机 · 三态符号 FSM ==");

// 1. TESTE 指令
console.log("\n[1] TESTE 存在性检测");
{
  const mem = new TernaryMem();
  mem.write("1T0", "1"); // 地址 6 已写
  const vm = new TernaryVM2([
    "TESTE R0, [1T0]",  // 已写 → 1
    "TESTE R1, [10]",   // 地址 3 空 → T
    "HALT",
  ], {}, mem);
  const run = vm.run();
  check("程序正常结束", run.ok, run.msg);
  check("已写格 → R0 = 1", vm.stateSnap.regs.R0 === "1", `R0=${vm.stateSnap.regs.R0}`);
  check("空格 → R1 = T", vm.stateSnap.regs.R1 === "T", `R1=${vm.stateSnap.regs.R1}`);
}

// 2. FSM 建表正确
console.log("\n[2] 转移表建表");
{
  const { asm, mem } = runFsm([]);
  check("汇编 ok", asm.ok, asm.errors.join(";"));
  // 槽 0-8 内容 = T T T T 0 1 1 1 1
  const expect = ["T","T","T","T","0","1","1","1","1"];
  const got = [];
  for (let i = 0; i < 9; i++) got.push(mem.read(toTern(6 + i)));
  check("槽内容 T T T T 0 1 1 1 1", expect.every((v, i) => got[i] === v), got.join(" "));
}

// 3. 正数 "1T0T"（=17）
console.log("\n[3] 正数 1T0T (=17) → 正");
{
  const { run, vm } = runFsm(["1", "T", "0", "T"]);
  check("程序正常结束", run.ok, run.msg);
  check("最终状态 R0 = 1（正）", vm.stateSnap.regs.R0 === "1", `R0=${vm.stateSnap.regs.R0}`);
}

// 4. 负数 "T01"（=-8）
console.log("\n[4] 负数 T01 (=-8) → 负");
{
  const { run, vm } = runFsm(["T", "0", "1"]);
  check("程序正常结束", run.ok, run.msg);
  check("最终状态 R0 = T（负）", vm.stateSnap.regs.R0 === "T", `R0=${vm.stateSnap.regs.R0}`);
}

// 5. 零 "0"
console.log("\n[5] 零 0 → 零");
{
  const { run, vm } = runFsm(["0"]);
  check("程序正常结束", run.ok, run.msg);
  check("最终状态 R0 = 0（零）", vm.stateSnap.regs.R0 === "0", `R0=${vm.stateSnap.regs.R0}`);
}

// 6. 0 合法值 + 空终止
console.log("\n[6] 0 是合法值（不误当终止符）+ 空终止");
{
  const { run, vm, mem } = runFsm(["1", "T", "0", "T"]);
  // 输入串地址 20,21,22,23 已写；24 空
  check("地址 20-23 已写", mem.isWritten("1T1T") && mem.isWritten("1T10") && mem.isWritten("1T11") && mem.isWritten("10TT"));
  check("地址 24 保持空（终止符）", !mem.isWritten("1000"), "1000=" + toTern(24));
  check("程序正常结束（空终止触发）", run.ok, run.msg);
  const trace = vm.stateSnap.trace;
  const testeHits = trace.filter((t) => t.includes("TESTE")).length;
  check("TESTE 扫描了 5 格（4 trit + 1 空）", testeHits === 5, `hits=${testeHits}`);
  const jnJump = trace.filter((t) => t.includes("JN") && t.includes("（跳转）")).length;
  check("JN 在检测到空时跳转 1 次", jnJump === 1, `jump=${jnJump}`);
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
