/**
 * verify227：TC-2 自举第二阶 —— 标签两遍汇编（TC-2 自己解析 LOOP/END）
 *
 * 记录格式（每指令/标签 6 格）：
 *   kind=0 指令：[0, opIdx, regA, regB, mode, operand]
 *   kind=1 标签：[1, labelId, 0, 0, 0, 0]
 *   跳转操作数 = 1000 + labelId（TC-2 在两遍里解析成相对偏移）
 *
 * 第一遍：扫记录，指令计数；标签 → 其后的指令索引
 * 第二遍：编码指令；operand≥1000 时用标签表解析成 target - current
 *
 * 测试：
 *   1. 带标签的循环程序，与宿主 assemble() 逐字一致
 *   2. **自汇编**：TC-2 汇编器解析自己的 LOOP/END 标签，输出与自身机器码逐字一致
 */

import { assemble } from "./dist/core/tc2asm.js";
import { TernaryFlatStore } from "./dist/core/ternaryFlatStore.js";
import { TernaryMachineFast } from "./dist/core/ternaryMachineFast.js";
import { encodeInstruction, OPCODES } from "./dist/core/tritMachineCode.js";
import { toBalancedTernary, fromBalancedTernary } from "./dist/core/ternary.js";

const w9 = (v) => toBalancedTernary(v).padStart(9, "0").slice(-9);
const num = (w) => fromBalancedTernary(w);

const ASM2_LINES = [
  "MOV R0, 4000",
  "MOV R1, 0",
  "STORE [904], R1",
  "MOV R1, 0",
  "STORE [905], R1",
  "P1LOOP:",
  "LOAD R2, [902]",
  "CMP R2, 0",
  "JZ P1END",
  "LOAD R2, [R0]",
  "CMP R2, 1",
  "JZ P1LABEL",
  "LOAD R1, [904]",
  "ADD R1, 1",
  "STORE [904], R1",
  "JMP P1NEXT",
  "P1LABEL:",
  "LOAD R2, [R0+1]",
  "ADD R2, 920",
  "LOAD R1, [904]",
  "STORE [R2], R1",
  "P1NEXT:",
  "ADD R0, 6",
  "LOAD R2, [902]",
  "SUB R2, 1",
  "STORE [902], R2",
  "JMP P1LOOP",
  "P1END:",
  "LOAD R2, [942]",
  "STORE [902], R2",
  "MOV R0, 4000",
  "MOV R1, 5000",
  "MOV R2, 0",
  "STORE [905], R2",
  "P2LOOP:",
  "LOAD R2, [902]",
  "CMP R2, 0",
  "JZ P2END",
  "LOAD R2, [R0]",
  "CMP R2, 1",
  "JZ P2NEXT",
  "CMP R2, 2",
  "JZ P2LABEL",
  "LOAD R2, [R0+5]",
  "STORE [940], R2",
  "JMP P2CTRL",
  "P2LABEL:",
  "LOAD R2, [R0+5]",
  "ADD R2, 920",
  "LOAD R3, [R2]",
  "LOAD R2, [905]",
  "SUB R3, R2",
  "STORE [940], R3",
  "P2CTRL:",
  "LOAD R2, [R0+1]",
  "SUB R2, 13",
  "MUL R2, 729",
  "STORE [941], R2",
  "LOAD R2, [R0+2]",
  "MUL R2, 81",
  "LOAD R3, [941]",
  "ADD R3, R2",
  "STORE [941], R3",
  "LOAD R2, [R0+3]",
  "MUL R2, 9",
  "LOAD R3, [941]",
  "ADD R3, R2",
  "STORE [941], R3",
  "LOAD R2, [R0+4]",
  "SUB R2, 4",
  "LOAD R3, [941]",
  "ADD R3, R2",
  "STORE [941], R3",
  "LOAD R2, [941]",
  "STORE [R1], R2",
  "LOAD R2, [940]",
  "STORE [R1+1], R2",
  "ADD R1, 2",
  "LOAD R2, [905]",
  "ADD R2, 1",
  "STORE [905], R2",
  "P2NEXT:",
  "ADD R0, 6",
  "LOAD R2, [902]",
  "SUB R2, 1",
  "STORE [902], R2",
  "JMP P2LOOP",
  "P2END:",
  "HALT",
];

const ASM2 = assemble(ASM2_LINES);
const ASM2_WORDS = ASM2.words;

/** 源码行 → 记录（宿主做 tokenize；标签解析由 TC-2 完成） */
function recordsOf(lines) {
  const labels = new Map();
  let id = 0;
  for (const raw of lines) {
    const m = raw.trim().match(/^([A-Z_][A-Z0-9_]*):(.*)$/);
    if (m) { labels.set(m[1], id++); }
  }
  const recs = [];
  for (const raw of lines) {
    const l = raw.trim();
    const m = l.match(/^([A-Z_][A-Z0-9_]*):(.*)$/);
    if (m) {
      recs.push(1, labels.get(m[1]), 0, 0, 0, 0);
      if (!m[2].trim()) continue;
    }
    let inst = (m ? m[2] : l).trim();
    let kind = 0;
    let labelOperand = null;
    for (const [name, lid] of labels) {
      if (inst.split(/\s+/).includes(name)) {
        kind = 2;
        labelOperand = lid;
        inst = inst.split(name).join("0");   // 只为让 encodeInstruction 解析字段
      }
    }
    const e = encodeInstruction(inst);
    recs.push(kind, OPCODES.indexOf(e.op), e.regA, e.regB, e.mode, labelOperand ?? fromBalancedTernary(e.operand));
  }
  return recs;
}

function runTwoPass(records) {
  const pool = new TernaryFlatStore(12);
  for (let i = 0; i < ASM2_WORDS.length; i++) pool.raw.writeRawAt(i, ASM2_WORDS[i]);
  for (let i = 0; i < records.length; i++) pool.raw.writeRawAt(4000 + i, w9(records[i]));
  const recCount = records.length / 6;
  pool.raw.writeRawAt(942, w9(recCount));
  pool.raw.writeRawAt(902, w9(recCount));
  pool.raw.writeRawAt(904, w9(0));
  pool.raw.writeRawAt(905, w9(0));
  pool.raw.writeRawAt(940, w9(0));
  pool.raw.writeRawAt(941, w9(0));
  const vm = new TernaryMachineFast({ fs: pool, progStart: 0, progSize: ASM2_WORDS.length, dataStart: 0 });
  let steps = 0;
  while (vm.stateSnap.running && steps < 3_000_000) { if (!vm.step().ok) break; steps++; }
  const outCount = num(pool.raw.readAt(904) ?? "0");
  const out = [];
  for (let i = 0; i < outCount * 2; i++) out.push(num(pool.raw.readAt(5000 + i) ?? "0"));
  return { out, outCount, steps, halt: vm.haltReason };
}

let pass = 0, fail = 0;
const check = (name, cond, d = "") => { if (cond) { pass++; console.log(`  ✅ ${name} ${d}`); } else { fail++; console.log(`  ❌ ${name} ${d}`); } };

console.log("== TC-2 自举第二阶：标签两遍汇编 ==");
console.log(`  汇编器 ${ASM2.insts.length} 条指令 / ${ASM2_WORDS.length} 字`);

/* 1. 带标签的循环程序 */
const LOOP = [
  "MOV R0, 3",
  "LOOP:",
  "SUB R0, 1",
  "CMP R0, 0",
  "JZ END",
  "JMP LOOP",
  "END:",
  "HALT",
];
const loopAsm = assemble(LOOP);
const loopRun = runTwoPass(recordsOf(LOOP));
const loopExp = loopAsm.words.map(num);
check("循环程序：输出与宿主汇编逐字一致", JSON.stringify(loopRun.out) === JSON.stringify(loopExp), `${loopRun.outCount} 条`);
check("循环程序：正常 HALT", loopRun.halt === "halt", `steps=${loopRun.steps}`);

/* 2. 执行两遍汇编出的循环：R0 3→0 */
{
  const pool = new TernaryFlatStore(12);
  for (let i = 0; i < loopRun.out.length; i++) pool.raw.writeRawAt(3000 + i, w9(loopRun.out[i]));
  const vm = new TernaryMachineFast({ fs: pool, progStart: 3000, progSize: loopRun.out.length, dataStart: 0 });
  let steps = 0;
  while (vm.stateSnap.running && steps < 10000) { if (!vm.step().ok) break; steps++; }
  check("执行：R0 减到 0 并 HALT", vm.stateSnap.regs.R0 === 0 && vm.haltReason === "halt", `R0=${vm.stateSnap.regs.R0} steps=${steps}`);
}

/* 3. 自汇编：把汇编器自己的标签记录喂给它 */
const selfRun = runTwoPass(recordsOf(ASM2_LINES));
check("自汇编：解析自身 LOOP/END 标签，输出与自身机器码一致", JSON.stringify(selfRun.out) === JSON.stringify(ASM2_WORDS.map(num)), `${selfRun.outCount}/${ASM2.insts.length}`);
check("自汇编：正常 HALT", selfRun.halt === "halt", `steps=${selfRun.steps}`);

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
console.log("  第二阶：TC-2 两遍解析标签并回填跳转；文本 tokenizer 仍是宿主侧。");
process.exit(fail === 0 ? 0 : 1);