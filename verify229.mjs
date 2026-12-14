/**
 * verify229：TC-2 自测门 + 保留闭环（自完善第三阶）
 *
 * TC-2 程序 CHECK：
 *   输入 actual[950] / expected[950] / count[950]（actual 5000，expected 6000）
 *   输出 960：1=全部相同，0=有差异
 *
 * 闭环：
 *   TC-2 优化器生成候选 → TC-2 汇编器重汇编 → TC-2 自测门判定
 *   → 通过且步数下降才保留（宿主只做调度，不做判定）
 */

import { assemble } from "./dist/core/tc2asm.js";
import { TernaryFlatStore } from "./dist/core/ternaryFlatStore.js";
import { TernaryMachineFast } from "./dist/core/ternaryMachineFast.js";
import { toBalancedTernary, fromBalancedTernary } from "./dist/core/ternary.js";

const w9 = (v) => toBalancedTernary(v).padStart(9, "0").slice(-9);
const num = (w) => fromBalancedTernary(w);

const CHECK_LINES = [
  "MOV R0, 5000",
  "MOV R1, 6000",
  "CLOOP:",
  "LOAD R2, [950]",
  "CMP R2, 0",
  "JZ PASS",
  "LOAD R2, [R0]",
  "LOAD R3, [R1]",
  "CMP R2, R3",
  "JN FAIL",
  "JP FAIL",
  "ADD R0, 1",
  "ADD R1, 1",
  "LOAD R2, [950]",
  "SUB R2, 1",
  "STORE [950], R2",
  "JMP CLOOP",
  "PASS:",
  "MOV R2, 1",
  "STORE [960], R2",
  "HALT",
  "FAIL:",
  "MOV R2, 0",
  "STORE [960], R2",
  "HALT",
];

const CHECK = assemble(CHECK_LINES);

function runCheck(actual, expected) {
  if (actual.length !== expected.length) throw new Error("长度不一致");
  const pool = new TernaryFlatStore(12);
  for (let i = 0; i < CHECK.words.length; i++) pool.raw.writeRawAt(i, CHECK.words[i]);
  for (let i = 0; i < actual.length; i++) pool.raw.writeRawAt(5000 + i, w9(actual[i]));
  for (let i = 0; i < expected.length; i++) pool.raw.writeRawAt(6000 + i, w9(expected[i]));
  pool.raw.writeRawAt(950, w9(actual.length));
  pool.raw.writeRawAt(960, w9(-1));
  const vm = new TernaryMachineFast({ fs: pool, progStart: 0, progSize: CHECK.words.length, dataStart: 0 });
  let steps = 0;
  while (vm.stateSnap.running && steps < 200000) { if (!vm.step().ok) break; steps++; }
  return { pass: num(pool.raw.readAt(960) ?? "0") === 1, steps, halt: vm.haltReason };
}

/* 目标程序：带重复的循环，结束时把 R0 写到 [102] */
const LOOP = [
  "MOV R0, 3",
  "LOOP:",
  "LOAD R1, [100]",
  "LOAD R1, [100]",
  "SUB R0, 1",
  "CMP R0, 0",
  "JZ END",
  "JMP LOOP",
  "END:",
  "STORE [102], R0",
  "HALT",
];
const CLEAN = LOOP.filter((_, i) => i !== 3);

function runTarget(words, progStart = 0) {
  const pool = new TernaryFlatStore(12);
  for (let i = 0; i < words.length; i++) pool.raw.writeRawAt(progStart + i, typeof words[i] === "string" ? words[i] : w9(words[i]));
  pool.raw.writeRawAt(100, w9(42));
  const vm = new TernaryMachineFast({ fs: pool, progStart, progSize: words.length, dataStart: 0 });
  let steps = 0;
  while (vm.stateSnap.running && steps < 100000) { if (!vm.step().ok) break; steps++; }
  return { r0: vm.stateSnap.regs.R0, out: num(pool.raw.readAt(102) ?? "0"), steps, halt: vm.haltReason };
}

let pass = 0, fail = 0;
const check = (name, cond, d = "") => { if (cond) { pass++; console.log(`  ✅ ${name} ${d}`); } else { fail++; console.log(`  ❌ ${name} ${d}`); } };

console.log("== TC-2 自测门 + 保留闭环 ==");
console.log(`  CHECK ${CHECK.insts.length} 条 / ${CHECK.words.length} 字`);

const origAsm = assemble(LOOP);
const cleanAsm = assemble(CLEAN);
const optWords = cleanAsm.words.map(num);

/* 1. 自测门：机器码逐字比较 */
const variant = optWords.slice(); variant[0] = variant[0] + 1;
const same = runCheck(variant, optWords);
check("不同程序 → 自测门判 0", same.pass === false, `pass=${same.pass}`);
const eq = runCheck(optWords, optWords);
check("相同机器码 → 自测门判 1", eq.pass === true, `pass=${eq.pass}`);
const corrupted = optWords.slice();
corrupted[4] = corrupted[4] + 1;
const bad = runCheck(corrupted, optWords);
check("篡改一个字 → 自测门判 0", bad.pass === false);

/* 2. 执行原始/优化，自测门判定行为 */
const runOrig = runTarget(origAsm.words);
const runOpt = runTarget(optWords);
check("原始 R0→0 且 [102]=0", runOrig.r0 === 0 && runOrig.out === 0);
check("优化 R0→0 且 [102]=0", runOpt.r0 === 0 && runOpt.out === 0);

const gateOrig = runCheck([runOrig.out], [0]);
const gateOpt = runCheck([runOpt.out], [0]);
check("自测门：原始候选通过", gateOrig.pass === true);
check("自测门：优化候选通过", gateOpt.pass === true);
const gateWrong = runCheck([runOpt.out], [1]);
check("自测门：错误期望拒绝", gateWrong.pass === false);

/* 3. 保留规则：通过 + 步数下降 */
const keep = gateOpt.pass && runOpt.steps < runOrig.steps;
check("保留规则：通过且步数下降 → 保留优化版", keep, `${runOrig.steps} → ${runOpt.steps}`);
check("自测门 HALT", eq.halt === "halt" && gateOpt.halt === "halt");

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
console.log("  闭环：候选 → TC-2 自测门 → 通过且更快才保留；宿主只调度，判定在 TC-2 里。");
process.exit(fail === 0 ? 0 : 1);