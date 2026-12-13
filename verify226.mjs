/**
 * verify226：TC-2 自完善第一阶 —— 重复指令消除优化器（TC-2 写）
 *
 * 优化器本身是 TC-2 汇编程序：
 *   输入：程序机器码字（4000 起）+ 指令数（902）
 *   输出：去重后的机器码（5000 起）+ 指令数（908）
 *   规则：相邻两条指令的控制字与操作数字完全相同 → 删掉后一条
 *
 * 只处理**无跳转的直线程序**（删指令会改变跳转偏移，跳转版留给下一阶）。
 *
 * 自完善闭环：
 *   原始程序 → 跑测试 → 优化器去重 → 再跑测试 → 输出一致且步数下降才保留。
 */

import { assemble } from "./dist/core/tc2asm.js";
import { TernaryFlatStore } from "./dist/core/ternaryFlatStore.js";
import { TernaryMachineFast } from "./dist/core/ternaryMachineFast.js";
import { toBalancedTernary, fromBalancedTernary } from "./dist/core/ternary.js";

const w9 = (v) => toBalancedTernary(v).padStart(9, "0").slice(-9);
const num = (w) => fromBalancedTernary(w);

/* ---------------- 优化器（TC-2 汇编） ---------------- */
const OPT_LINES = [
  "MOV R0, 4000",          // 输入指针
  "MOV R1, 5000",          // 输出指针
  "MOV R2, 0",
  "STORE [908], R2",       // outCount = 0
  "MOV R2, 1",
  "STORE [903], R2",       // firstFlag = 1
  "LOOP:",
  "LOAD R2, [R0]",         // curCtrl
  "STORE [906], R2",
  "LOAD R2, [R0+1]",       // curOp
  "STORE [907], R2",
  "LOAD R2, [903]",        // first?
  "CMP R2, 1",
  "JZ FIRST",
  "LOAD R2, [906]",        // curCtrl vs prevCtrl
  "LOAD R3, [904]",
  "CMP R2, R3",
  "JN WRITE",
  "JP WRITE",
  "LOAD R2, [907]",        // curOp vs prevOp
  "LOAD R3, [905]",
  "CMP R2, R3",
  "JZ SKIP",
  "JMP WRITE",
  "FIRST:",
  "MOV R2, 0",
  "STORE [903], R2",       // firstFlag = 0
  "WRITE:",
  "LOAD R2, [906]",
  "STORE [R1], R2",
  "LOAD R2, [907]",
  "STORE [R1+1], R2",
  "ADD R1, 2",
  "LOAD R2, [906]",        // prev = current
  "STORE [904], R2",
  "LOAD R2, [907]",
  "STORE [905], R2",
  "LOAD R2, [908]",        // outCount++
  "ADD R2, 1",
  "STORE [908], R2",
  "SKIP:",
  "ADD R0, 2",
  "LOAD R2, [902]",        // remaining--
  "SUB R2, 1",
  "STORE [902], R2",
  "CMP R2, 0",
  "JZ END",
  "JMP LOOP",
  "END:",
  "HALT",
];

const OPT_ASM = assemble(OPT_LINES);
const OPT_WORDS = OPT_ASM.words;

/* ---------------- 工具 ---------------- */
function runProgram(words, data = {}, maxSteps = 200000, progStart = 0) {
  const pool = new TernaryFlatStore(12);
  for (let i = 0; i < words.length; i++) pool.raw.writeRawAt(progStart + i, typeof words[i] === "string" ? words[i] : w9(words[i]));
  for (const [addr, v] of Object.entries(data)) pool.raw.writeRawAt(+addr, w9(v));
  const vm = new TernaryMachineFast({ fs: pool, progStart, progSize: words.length, dataStart: 0 });
  let steps = 0;
  while (vm.stateSnap.running && steps < maxSteps) { if (!vm.step().ok) break; steps++; }
  return { vm, pool, steps };
}

function optimize(inputWords, count) {
  const data = { 902: count, 903: 1, 908: 0, 900: 0, 901: 0, 904: 0, 905: 0, 906: 0, 907: 0 };
  // 输入程序写到 4000
  const pool = new TernaryFlatStore(12);
  for (let i = 0; i < OPT_WORDS.length; i++) pool.raw.writeRawAt(i, OPT_WORDS[i]);
  for (let i = 0; i < inputWords.length; i++) pool.raw.writeRawAt(4000 + i, typeof inputWords[i] === "string" ? inputWords[i] : w9(inputWords[i]));
  for (const [a, v] of Object.entries(data)) pool.raw.writeRawAt(+a, w9(v));
  const vm = new TernaryMachineFast({ fs: pool, progStart: 0, progSize: OPT_WORDS.length, dataStart: 0 });
  let steps = 0;
  while (vm.stateSnap.running && steps < 500000) { if (!vm.step().ok) break; steps++; }
  const outCount = num(pool.raw.readAt(908) ?? "0");
  const out = [];
  for (let i = 0; i < outCount * 2; i++) out.push(num(pool.raw.readAt(5000 + i) ?? "0"));
  return { out, outCount, steps, halt: vm.haltReason };
}

let pass = 0, fail = 0;
const check = (name, cond, d = "") => { if (cond) { pass++; console.log(`  ✅ ${name} ${d}`); } else { fail++; console.log(`  ❌ ${name} ${d}`); } };

console.log("== TC-2 自完善第一阶：重复指令消除 ==");
console.log(`  优化器 ${OPT_ASM.insts.length} 条指令 / ${OPT_WORDS.length} 字`);

/* ---------------- 测试 1：含重复的 SUM ---------------- */
const SUM_DUP = [
  "LOAD R0, [100]",
  "LOAD R0, [100]",     // 重复
  "LOAD R1, [101]",
  "ADD R0, R1",
  "STORE [102], R0",
  "HALT",
];
const SUM_CLEAN = SUM_DUP.filter((_, i) => i !== 1);
const dupAsm = assemble(SUM_DUP);
const cleanAsm = assemble(SUM_CLEAN);
const opt = optimize(dupAsm.words, dupAsm.insts.length);
const expected = cleanAsm.words.map(num);

console.log(`\n  原始 ${dupAsm.insts.length} 条 / 优化后 ${opt.outCount} 条（优化器 ${opt.steps} 步）`);
check("优化后指令数 -1", opt.outCount === dupAsm.insts.length - 1, `${opt.outCount}`);
check("优化后机器码 = 宿主去重汇编", JSON.stringify(opt.out) === JSON.stringify(expected));
check("优化器正常 HALT", opt.halt === "halt");

/* ---------------- 测试 2：执行原始 vs 优化后，输出与时序 ---------------- */
const runOrig = runProgram(dupAsm.words, { 100: 3, 101: 5, 102: 0 });
const runOpt = runProgram(opt.out, { 100: 3, 101: 5, 102: 0 });
const gotOrig = num(runOrig.pool.raw.readAt(102) ?? "0");
const gotOpt = num(runOpt.pool.raw.readAt(102) ?? "0");
check("原始程序 3+5=8", gotOrig === 8);
check("优化程序 3+5=8", gotOpt === 8);
check("优化后步数更少", runOpt.steps < runOrig.steps, `${runOrig.steps} → ${runOpt.steps}`);

/* ---------------- 测试 3：无重复程序，优化器不改动 ---------------- */
const clean = assemble(["LOAD R0, [100]", "LOAD R1, [101]", "ADD R0, R1", "STORE [102], R0", "HALT"]);
const noop = optimize(clean.words, clean.insts.length);
check("无重复：输出与输入逐字一致", JSON.stringify(noop.out) === JSON.stringify(clean.words.map(num)));
check("无重复：指令数不变", noop.outCount === clean.insts.length);

/* ---------------- 测试 4：首条重复（FIRST 分支） ---------------- */
const FIRST_DUP = ["LOAD R0, [100]", "LOAD R0, [100]", "HALT"];
const fd = assemble(FIRST_DUP);
const fdOpt = optimize(fd.words, fd.insts.length);
check("首条重复也能删", fdOpt.outCount === 2, `${fdOpt.outCount}`);

/* ---------------- 测试 5：优化器跑自己（自检，不应有重复） ---------------- */
const selfOpt = optimize(OPT_WORDS, OPT_ASM.insts.length);
check("自检：优化器自身无重复，输出不变", selfOpt.outCount === OPT_ASM.insts.length && JSON.stringify(selfOpt.out) === JSON.stringify(OPT_WORDS.map(num)), `${selfOpt.outCount}/${OPT_ASM.insts.length}`);

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
console.log("  第一阶自完善：TC-2 优化器 → 测试裁判 → 输出一致且步数下降才保留。");
console.log("  边界：只处理无跳转直线程序；跳转偏移重算留给下一阶。");
process.exit(fail === 0 ? 0 : 1);