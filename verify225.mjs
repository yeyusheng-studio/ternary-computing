/**
 * verify225：TC-2 自举（第一阶）——TC-2 自己编码 TC-2 指令
 *
 * 不是文本解析器，而是"汇编器的编码核心"：
 *   输入：token 表，每条指令 5 格 [opIdx, regA, regB, mode, operand]
 *   输出：每条指令 2 个机器码字（控制字 + 操作数字）
 *
 * 控制字公式（与 tritMachineCode.ts 一致）：
 *   ctrl = (opIdx-13)·729 + regA·81 + regB·9 + (mode-4)
 *
 * 测试：
 *   1. 汇编 SUM 程序，与宿主 assemble() 逐字一致
 *   2. 执行汇编出的 SUM，结果正确
 *   3. **汇编它自己**：把编码器程序的 token 表喂给它，输出与宿主汇编逐字一致
 */

import { assemble } from "./dist/core/tc2asm.js";
import { TernaryFlatStore } from "./dist/core/ternaryFlatStore.js";
import { TernaryMachineFast } from "./dist/core/ternaryMachineFast.js";
import { encodeInstruction, OPCODES } from "./dist/core/tritMachineCode.js";
import { toBalancedTernary, fromBalancedTernary } from "./dist/core/ternary.js";

const w9 = (v) => toBalancedTernary(v).padStart(9, "0").slice(-9);

/* ---------------- 编码器程序（TC-2 汇编，宿主先汇编它） ---------------- */
const ASM_LINES = [
  "LOOP:",
  "LOAD R0, [900]",       // R0 = token 指针
  "LOAD R1, [R0]",        // opIdx
  "SUB R1, 13",
  "MUL R1, 729",
  "STORE [903], R1",      // acc
  "LOAD R1, [R0+1]",      // regA
  "MUL R1, 81",
  "LOAD R2, [903]",
  "ADD R2, R1",
  "STORE [903], R2",
  "LOAD R1, [R0+2]",      // regB
  "MUL R1, 9",
  "LOAD R2, [903]",
  "ADD R2, R1",
  "STORE [903], R2",
  "LOAD R1, [R0+3]",      // mode
  "SUB R1, 4",
  "LOAD R2, [903]",
  "ADD R2, R1",
  "STORE [903], R2",
  "LOAD R1, [901]",       // out 指针
  "STORE [R1], R2",       // 控制字
  "LOAD R2, [R0+4]",      // operand
  "STORE [R1+1], R2",     // 操作数字
  "LOAD R1, [900]",       // token += 5
  "ADD R1, 5",
  "STORE [900], R1",
  "LOAD R1, [901]",       // out += 2
  "ADD R1, 2",
  "STORE [901], R1",
  "LOAD R1, [902]",       // count--
  "SUB R1, 1",
  "STORE [902], R1",
  "CMP R1, 0",
  "JZ END",
  "JMP LOOP",
  "END:",
  "HALT",
];

const asm = assemble(ASM_LINES);
const ASM_WORDS = asm.words;

/* ---------------- token 表生成 ---------------- */
function tokensOf(lines) {
  const out = [];
  for (const line of lines) {
    const { op, mode, regA, regB, operand } = encodeInstruction(line);
    const opIdx = OPCODES.indexOf(op);
    out.push(opIdx, regA, regB, mode, fromBalancedTernary(operand));
  }
  return out;
}

/* ---------------- 跑编码器 ---------------- */
function runEncoder(tokens, tokenBase, outBase, count) {
  const pool = new TernaryFlatStore(12);
  for (let i = 0; i < ASM_WORDS.length; i++) pool.raw.writeRawAt(i, ASM_WORDS[i]);
  const scratch = [[900, tokenBase], [901, outBase], [902, count], [903, 0]];
  for (const [a, v] of scratch) pool.raw.writeRawAt(a, w9(v));
  for (let i = 0; i < tokens.length; i++) pool.raw.writeRawAt(tokenBase + i, w9(tokens[i]));
  const vm = new TernaryMachineFast({ fs: pool, progStart: 0, progSize: ASM_WORDS.length, dataStart: 0 });
  let steps = 0;
  while (vm.stateSnap.running && steps < 2_000_000) { if (!vm.step().ok) break; steps++; }
  const out = [];
  for (let i = 0; i < count * 2; i++) {
    const s = pool.raw.readAt(outBase + i);
    out.push(s === null ? null : fromBalancedTernary(s));
  }
  return { out, steps, halt: vm.haltReason, pool };
}

let pass = 0, fail = 0;
const check = (name, cond, d = "") => { if (cond) { pass++; console.log(`  ✅ ${name} ${d}`); } else { fail++; console.log(`  ❌ ${name} ${d}`); } };

console.log("== TC-2 自举：指令编码器 ==");
console.log(`  编码器 ${asm.insts.length} 条指令 / ${ASM_WORDS.length} 字`);

/* 1. 汇编 SUM */
const SUM = [
  "LOAD R0, [100]",
  "LOAD R1, [101]",
  "ADD R0, R1",
  "STORE [102], R0",
  "HALT",
];
const sumAsm = assemble(SUM);
const sumTokens = tokensOf(sumAsm.insts);
const sumRun = runEncoder(sumTokens, 2000, 3000, sumAsm.insts.length);
const sumExpected = sumAsm.words.map(w => fromBalancedTernary(w));
check("SUM：编码器输出与宿主汇编逐字一致", JSON.stringify(sumRun.out) === JSON.stringify(sumExpected), `${sumRun.out.length} 字`);
check("SUM：编码器正常 HALT", sumRun.halt === "halt", `steps=${sumRun.steps}`);

/* 2. 执行汇编出的 SUM */
{
  const pool = new TernaryFlatStore(12);
  for (let i = 0; i < sumRun.out.length; i++) pool.raw.writeRawAt(3000 + i, w9(sumRun.out[i]));
  pool.raw.writeRawAt(100, w9(3));
  pool.raw.writeRawAt(101, w9(5));
  const vm = new TernaryMachineFast({ fs: pool, progStart: 3000, progSize: sumRun.out.length, dataStart: 0 });
  let steps = 0;
  while (vm.stateSnap.running && steps < 10000) { if (!vm.step().ok) break; steps++; }
  const got = fromBalancedTernary(pool.raw.readAt(102) ?? "0");
  check("执行汇编出的 SUM：3+5=8", got === 8 && vm.haltReason === "halt", `[102]=${got} steps=${steps}`);
}

/* 3. 自汇编：把编码器自己的 token 表喂给它 */
const selfTokens = tokensOf(asm.insts);
const selfRun = runEncoder(selfTokens, 2000, 3000, asm.insts.length);
const selfExpected = ASM_WORDS.map(w => fromBalancedTernary(w));
check("自汇编：输出与编码器自身机器码逐字一致", JSON.stringify(selfRun.out) === JSON.stringify(selfExpected), `${selfRun.out.length} 字`);
check("自汇编：正常 HALT", selfRun.halt === "halt", `steps=${selfRun.steps}`);

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
console.log("  这是第一阶自举：TC-2 能编码自己的指令（token 表 → 机器码字）；文本解析/标签留给下一阶。");
process.exit(fail === 0 ? 0 : 1);