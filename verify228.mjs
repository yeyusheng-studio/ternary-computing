/**
 * verify228：TC-2 自完善第二阶 —— 带标签/跳转程序的去重 + 重汇编
 *
 * 流水线（两段都是 TC-2 程序）：
 *   1. TC-2 记录压缩器：删除相邻重复的指令记录，保留标签记录
 *   2. TC-2 两遍标签汇编器（verify227）：重新汇编，跳转偏移自动重算
 *
 * 测试：
 *   - 带循环的程序里删掉一条重复 LOAD
 *   - 重汇编后与宿主“去重源码”逐字一致
 *   - 执行：R0 仍减到 0；优化后步数下降
 *   - 自检：压缩器跑汇编器自己的记录，不误删；重汇编仍等于自身机器码
 */

import { assemble } from "./dist/core/tc2asm.js";
import { TernaryFlatStore } from "./dist/core/ternaryFlatStore.js";
import { TernaryMachineFast } from "./dist/core/ternaryMachineFast.js";
import { encodeInstruction, OPCODES } from "./dist/core/tritMachineCode.js";
import { toBalancedTernary, fromBalancedTernary } from "./dist/core/ternary.js";

const w9 = (v) => toBalancedTernary(v).padStart(9, "0").slice(-9);
const num = (w) => fromBalancedTernary(w);

/* ---------------- 记录压缩器（TC-2 汇编） ---------------- */
const COMP_LINES = [
  "MOV R0, 4000",
  "MOV R1, 5000",
  "MOV R2, 1",
  "STORE [903], R2",     // firstFlag
  "MOV R2, 0",
  "STORE [904], R2",     // outCount（只数指令）
  "CLOOP:",
  "LOAD R2, [902]",
  "CMP R2, 0",
  "JZ CEND",
  // 读当前 6 字段
  "LOAD R3, [R0]",
  "STORE [920], R3",
  "LOAD R3, [R0+1]",
  "STORE [921], R3",
  "LOAD R3, [R0+2]",
  "STORE [922], R3",
  "LOAD R3, [R0+3]",
  "STORE [923], R3",
  "LOAD R3, [R0+4]",
  "STORE [924], R3",
  "LOAD R3, [R0+5]",
  "STORE [925], R3",
  // 标签记录直接复制
  "LOAD R3, [920]",
  "CMP R3, 1",
  "JZ COPY",
  // 首条指令直接复制
  "LOAD R3, [903]",
  "CMP R3, 1",
  "JZ FIRST",
  // 与上一条指令比较 6 字段
  "LOAD R2, [920]",
  "LOAD R3, [910]",
  "CMP R2, R3",
  "JN COPY",
  "JP COPY",
  "LOAD R2, [921]",
  "LOAD R3, [911]",
  "CMP R2, R3",
  "JN COPY",
  "JP COPY",
  "LOAD R2, [922]",
  "LOAD R3, [912]",
  "CMP R2, R3",
  "JN COPY",
  "JP COPY",
  "LOAD R2, [923]",
  "LOAD R3, [913]",
  "CMP R2, R3",
  "JN COPY",
  "JP COPY",
  "LOAD R2, [924]",
  "LOAD R3, [914]",
  "CMP R2, R3",
  "JN COPY",
  "JP COPY",
  "LOAD R2, [925]",
  "LOAD R3, [915]",
  "CMP R2, R3",
  "JN COPY",
  "JP COPY",
  "JMP DUP",
  "DUP:",
  "LOAD R2, [906]",
  "CMP R2, 0",
  "JZ SKIP",
  "LOAD R2, [907]",
  "ADD R2, 1",
  "STORE [907], R2",
  "LOAD R3, [906]",
  "CMP R2, R3",
  "JZ SKIP",
  "JMP COPY",
  "FIRST:",
  "MOV R3, 0",
  "STORE [903], R3",
  "COPY:",
  "LOAD R3, [920]",
  "STORE [R1], R3",
  "LOAD R3, [921]",
  "STORE [R1+1], R3",
  "LOAD R3, [922]",
  "STORE [R1+2], R3",
  "LOAD R3, [923]",
  "STORE [R1+3], R3",
  "LOAD R3, [924]",
  "STORE [R1+4], R3",
  "LOAD R3, [925]",
  "STORE [R1+5], R3",
  "ADD R1, 6",
  // 标签不更新 prev/outCount
  "LOAD R2, [920]",
  "CMP R2, 1",
  "JZ SKIP",
  // prev = current
  "LOAD R3, [920]",
  "STORE [910], R3",
  "LOAD R3, [921]",
  "STORE [911], R3",
  "LOAD R3, [922]",
  "STORE [912], R3",
  "LOAD R3, [923]",
  "STORE [913], R3",
  "LOAD R3, [924]",
  "STORE [914], R3",
  "LOAD R3, [925]",
  "STORE [915], R3",
  // outCount++
  "LOAD R2, [904]",
  "ADD R2, 1",
  "STORE [904], R2",
  "SKIP:",
  "ADD R0, 6",
  "LOAD R2, [902]",
  "SUB R2, 1",
  "STORE [902], R2",
  "JMP CLOOP",
  "CEND:",
  "HALT",
];

/* ---------------- 两遍标签汇编器（verify227） ---------------- */
const ASM2_LINES = [
  "MOV R0, 4000", "MOV R1, 0", "STORE [904], R1", "MOV R1, 0", "STORE [905], R1",
  "P1LOOP:", "LOAD R2, [902]", "CMP R2, 0", "JZ P1END", "LOAD R2, [R0]",
  "CMP R2, 1", "JZ P1LABEL", "LOAD R1, [904]", "ADD R1, 1", "STORE [904], R1",
  "JMP P1NEXT", "P1LABEL:", "LOAD R2, [R0+1]", "ADD R2, 920", "LOAD R1, [904]",
  "STORE [R2], R1", "P1NEXT:", "ADD R0, 6", "LOAD R2, [902]", "SUB R2, 1",
  "STORE [902], R2", "JMP P1LOOP", "P1END:", "LOAD R2, [942]", "STORE [902], R2",
  "MOV R0, 4000", "MOV R1, 5000", "MOV R2, 0", "STORE [905], R2",
  "P2LOOP:", "LOAD R2, [902]", "CMP R2, 0", "JZ P2END", "LOAD R2, [R0]",
  "CMP R2, 1", "JZ P2NEXT", "CMP R2, 2", "JZ P2LABEL", "LOAD R2, [R0+5]",
  "STORE [940], R2", "JMP P2CTRL", "P2LABEL:", "LOAD R2, [R0+5]",
  "ADD R2, 920", "LOAD R3, [R2]", "LOAD R2, [905]", "SUB R3, R2", "STORE [940], R3",
  "P2CTRL:", "LOAD R2, [R0+1]", "SUB R2, 13", "MUL R2, 729", "STORE [941], R2",
  "LOAD R2, [R0+2]", "MUL R2, 81", "LOAD R3, [941]", "ADD R3, R2", "STORE [941], R3",
  "LOAD R2, [R0+3]", "MUL R2, 9", "LOAD R3, [941]", "ADD R3, R2", "STORE [941], R3",
  "LOAD R2, [R0+4]", "SUB R2, 4", "LOAD R3, [941]", "ADD R3, R2", "STORE [941], R3",
  "LOAD R2, [941]", "STORE [R1], R2", "LOAD R2, [940]", "STORE [R1+1], R2",
  "ADD R1, 2", "LOAD R2, [905]", "ADD R2, 1", "STORE [905], R2",
  "P2NEXT:", "ADD R0, 6", "LOAD R2, [902]", "SUB R2, 1", "STORE [902], R2",
  "JMP P2LOOP", "P2END:", "HALT",
];

const COMP = assemble(COMP_LINES);
const ASM2 = assemble(ASM2_LINES);

/* ---------------- 记录生成 ---------------- */
function recordsOf(lines) {
  const labels = new Map(); let id = 0;
  for (const raw of lines) {
    const m = raw.trim().match(/^([A-Z_][A-Z0-9_]*):(.*)$/);
    if (m) labels.set(m[1], id++);
  }
  const recs = [];
  for (const raw of lines) {
    const l = raw.trim();
    const m = l.match(/^([A-Z_][A-Z0-9_]*):(.*)$/);
    if (m) { recs.push(1, labels.get(m[1]), 0, 0, 0, 0); if (!m[2].trim()) continue; }
    let inst = (m ? m[2] : l).trim();
    let kind = 0, lab = null;
    for (const [name, lid] of labels) {
      if (inst.split(/\s+/).includes(name)) { kind = 2; lab = lid; inst = inst.split(name).join("0"); }
    }
    const e = encodeInstruction(inst);
    recs.push(kind, OPCODES.indexOf(e.op), e.regA, e.regB, e.mode, lab ?? fromBalancedTernary(e.operand));
  }
  return recs;
}

/* ---------------- 压缩器 ---------------- */
function compact(records, target = 0) {
  const pool = new TernaryFlatStore(12);
  for (let i = 0; i < COMP.words.length; i++) pool.raw.writeRawAt(i, COMP.words[i]);
  for (let i = 0; i < records.length; i++) pool.raw.writeRawAt(4000 + i, w9(records[i]));
  const recCount = records.length / 6;
  pool.raw.writeRawAt(902, w9(recCount));
  pool.raw.writeRawAt(903, w9(1));
  pool.raw.writeRawAt(904, w9(0));
  pool.raw.writeRawAt(906, w9(target));
  pool.raw.writeRawAt(907, w9(0));
  const vm = new TernaryMachineFast({ fs: pool, progStart: 0, progSize: COMP.words.length, dataStart: 0 });
  let steps = 0;
  while (vm.stateSnap.running && steps < 2_000_000) { if (!vm.step().ok) break; steps++; }
  const outPtr = vm.stateSnap.regs.R1;
  const outInstr = num(pool.raw.readAt(904) ?? "0");
  const outRecs = [];
  const outRecCount = (outPtr - 5000) / 6;
  for (let i = 0; i < outRecCount * 6; i++) outRecs.push(num(pool.raw.readAt(5000 + i) ?? "0"));
  return { outRecs, outRecCount, outInstr, steps, halt: vm.haltReason };
}

function assembleRecords(records) {
  const pool = new TernaryFlatStore(12);
  for (let i = 0; i < ASM2.words.length; i++) pool.raw.writeRawAt(i, ASM2.words[i]);
  for (let i = 0; i < records.length; i++) pool.raw.writeRawAt(4000 + i, w9(records[i]));
  const recCount = records.length / 6;
  pool.raw.writeRawAt(942, w9(recCount));
  pool.raw.writeRawAt(902, w9(recCount));
  pool.raw.writeRawAt(904, w9(0));
  pool.raw.writeRawAt(905, w9(0));
  const vm = new TernaryMachineFast({ fs: pool, progStart: 0, progSize: ASM2.words.length, dataStart: 0 });
  let steps = 0;
  while (vm.stateSnap.running && steps < 3_000_000) { if (!vm.step().ok) break; steps++; }
  const outInstr = num(pool.raw.readAt(904) ?? "0");
  const out = [];
  for (let i = 0; i < outInstr * 2; i++) out.push(num(pool.raw.readAt(5000 + i) ?? "0"));
  return { out, outInstr, steps, halt: vm.haltReason };
}

let pass = 0, fail = 0;
const check = (name, cond, d = "") => { if (cond) { pass++; console.log(`  ✅ ${name} ${d}`); } else { fail++; console.log(`  ❌ ${name} ${d}`); } };

console.log("== TC-2 自完善第二阶：带标签循环去重 + 重汇编 ==");
console.log(`  压缩器 ${COMP.insts.length} 条 / ${COMP.words.length} 字 · 汇编器 ${ASM2.insts.length} 条 / ${ASM2.words.length} 字`);

const LOOP = [
  "MOV R0, 3",
  "LOOP:",
  "LOAD R1, [100]",
  "LOAD R1, [100]",   // 重复
  "SUB R0, 1",
  "CMP R0, 0",
  "JZ END",
  "JMP LOOP",
  "END:",
  "HALT",
];
const CLEAN = LOOP.filter((_, i) => i !== 3);
const loopRecs = recordsOf(LOOP);
const comp = compact(loopRecs);
const asmOpt = assembleRecords(comp.outRecs);
const cleanAsm = assemble(CLEAN);
const expected = cleanAsm.words.map(num);

console.log(`\n  记录 ${loopRecs.length / 6} → ${comp.outRecCount}（指令 ${comp.outInstr} 条，压缩器 ${comp.steps} 步）`);
check("去重后少 1 条指令", comp.outInstr === 8 - 1, `${comp.outInstr}`);
check("重汇编结果 = 宿主去重源码", JSON.stringify(asmOpt.out) === JSON.stringify(expected), `${asmOpt.outInstr} 条`);
check("压缩器 HALT", comp.halt === "halt");
check("汇编器 HALT", asmOpt.halt === "halt");

/* ---------------- 执行：原始 vs 优化 ---------------- */
function runWords(words, progStart = 0) {
  const pool = new TernaryFlatStore(12);
  for (let i = 0; i < words.length; i++) pool.raw.writeRawAt(progStart + i, typeof words[i] === "string" ? words[i] : w9(words[i]));
  pool.raw.writeRawAt(100, w9(42));
  const vm = new TernaryMachineFast({ fs: pool, progStart, progSize: words.length, dataStart: 0 });
  let steps = 0;
  while (vm.stateSnap.running && steps < 100000) { if (!vm.step().ok) break; steps++; }
  return { r0: vm.stateSnap.regs.R0, steps, halt: vm.haltReason };
}
const origAsm = assemble(LOOP);
const runOrig = runWords(origAsm.words);
const runOpt = runWords(asmOpt.out);

check("原始循环 R0→0", runOrig.r0 === 0 && runOrig.halt === "halt");
check("优化循环 R0→0", runOpt.r0 === 0 && runOpt.halt === "halt");
check("优化后步数下降", runOpt.steps < runOrig.steps, `${runOrig.steps} → ${runOpt.steps}`);

/* ---------------- 自检：压缩器跑汇编器自己的记录 ---------------- */
const selfRecs = recordsOf(ASM2_LINES);
const selfComp = compact(selfRecs);
const selfAsm = assembleRecords(selfComp.outRecs);
check("自检：汇编器自身记录无重复", selfComp.outRecCount === selfRecs.length / 6, `${selfComp.outRecCount}/${selfRecs.length / 6}`);
check("自检：重汇编仍等于自身机器码", JSON.stringify(selfAsm.out) === JSON.stringify(ASM2.words.map(num)), `${selfAsm.outInstr}/${ASM2.insts.length}`);

/* ---------------- 多候选：循环外去重 vs 循环内去重 ---------------- */
const MULTI = [
  "MOV R0, 3",
  "MOV R1, 7",
  "MOV R1, 7",
  "LOOP:",
  "LOAD R2, [100]",
  "LOAD R2, [100]",
  "SUB R0, 1",
  "CMP R0, 0",
  "JZ END",
  "JMP LOOP",
  "END:",
  "STORE [102], R0",
  "HALT",
];
const mr = recordsOf(MULTI);
const cand1 = compact(mr, 1);   // 删循环外重复
const cand2 = compact(mr, 2);   // 删循环内重复
const asm1 = assembleRecords(cand1.outRecs);
const asm2 = assembleRecords(cand2.outRecs);
const run1 = runWords(asm1.out);
const run2 = runWords(asm2.out);
check("多候选 K=1（循环外去重）执行正确", run1.r0 === 0 && run1.halt === "halt", "steps=" + run1.steps);
check("多候选 K=2（循环内去重）执行正确", run2.r0 === 0 && run2.halt === "halt", "steps=" + run2.steps);
check("多候选选优：循环内去重步数更少", run2.steps < run1.steps, run1.steps + " → " + run2.steps);

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
console.log("  第二阶：TC-2 去重记录 → TC-2 标签重汇编 → 跳转偏移自动重算，测试裁判保留。");
process.exit(fail === 0 ? 0 : 1);