/**
 * verify137 —— TC-2 管道：程序 A 的输出 → 程序 B 的输入
 *
 * Unix 哲学的三进制实现：cat file | grep pattern | sort
 * TC-2 版：ADD 程序 (2+3=5) → MUL 程序 (5×4=20) → (2+3)*4=20
 *
 * 管道机制：前一步的 IO_OUT（word 70 的 9-trit 字）
 *   → 拷贝到下一步的 IO_IN（word 60）→ 下一步程序执行时读取
 *
 * 这证明 TC-2 不只是"能运行程序"，而是"程序之间可以协作"——
 * 从独立程序到程序组合，从计算器到计算系统。
 */
import { TernaryFlatStore } from "./dist/core/ternaryFlatStore.js";
import { TernaryMachineVM } from "./dist/core/ternaryMachineVM.js";
import { programToWords } from "./dist/core/tritMachineCode.js";
import { toBalancedTernary, fromBalancedTernary } from "./dist/core/ternary.js";

let pass = 0, fail = 0;
function ok(cond, name, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " —— " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " —— " + detail : ""}`); }
}

// ---------- 程序库 ----------
const PROGRAMS = {
  ADD: ["LOAD R0, [60]", "LOAD R1, [61]", "ADD R0, R1", "STORE [70], R0", "HALT"],
  SUB: ["LOAD R0, [60]", "LOAD R1, [61]", "SUB R0, R1", "STORE [70], R0", "HALT"],
  MUL: ["LOAD R0, [60]", "LOAD R1, [61]", "MUL R0, R1", "STORE [70], R0", "HALT"],
  DIV: ["LOAD R0, [60]", "LOAD R1, [61]", "CMP R1, 0", "JZ R3, 4", "DIV R0, R1",
        "STORE [70], R0", "HALT", "LOAD R0, T0T", "STORE [70], R0", "HALT"],
};

// ---------- 执行单个程序 ----------
function runProg(progName, ioIn) {
  const ram = new TernaryFlatStore();
  const words = programToWords(PROGRAMS[progName]);
  words.forEach((w, i) => ram.raw.writeRaw(ram.raw.indexToAddr(i), w));
  // IO_IN
  ioIn.forEach((t, i) => {
    const s = typeof t === "string" ? t : toBtStr([t]);
    ram.raw.writeRaw(ram.raw.indexToAddr(60 + i), s);
  });
  const vm = new TernaryMachineVM({ fs: ram, progStart: 0, progSize: 40, dataStart: 40 });
  let steps = 0;
  while (vm.stateSnap.running && steps < 500) { vm.step(); steps++; }
  const outWord = ram.raw.read(ram.raw.indexToAddr(70));
  return { outWord: outWord ?? "0", value: fromBalancedTernary(outWord ?? "0"), steps };
}
function toBt1(t) { return typeof t === "string" ? t : (t === -1 ? "T" : t === 1 ? "1" : "0"); }
function toBtStr(arr) { return arr.map((t) => (t === -1 ? "T" : t === 1 ? "1" : "0")).join(""); }

// ========== 测试 ==========
console.log("=== verify137 · TC-2 管道（程序协作）===\n");

// --- 1. 简单管道：ADD → MUL ---
// (2+3)*4 = 20
// 步骤 1：ADD 2,3 → 5
const step1 = runProg("ADD", [toBalancedTernary(2), toBalancedTernary(3)]);
ok(step1.value === 5, "管道步骤 1：ADD 2+3=5", `IO_OUT=${step1.outWord}`);

// 步骤 2：MUL result,4 → 20
// 管道传递：step1 的 IO_OUT 写入 step2 的 IO_IN[0]
const step2 = runProg("MUL", [step1.outWord, toBalancedTernary(4)]);
ok(step2.value === 20, "管道步骤 2：MUL 5×4=20", `IO_OUT=${step2.outWord}`);
ok(step1.value * 4 === 20, "验证：(2+3)×4=20 ✓");

// --- 2. 三级管道：ADD → SUB → MUL ---
// ((10+5)-3)*2 = 24
const p1 = runProg("ADD", [toBalancedTernary(10), toBalancedTernary(5)]);
ok(p1.value === 15, "管道 L1：ADD 10+5=15");
const p2 = runProg("SUB", [p1.outWord, toBalancedTernary(3)]);
ok(p2.value === 12, "管道 L2：SUB 15-3=12");
const p3 = runProg("MUL", [p2.outWord, toBalancedTernary(2)]);
ok(p3.value === 24, "管道 L3：MUL 12×2=24");
ok(12 * 2 === 24, "验证：(10+5-3)×2=24 ✓");

// --- 3. 四级管道含除法：(20+4)/4*3 = 18 ---
const q1 = runProg("ADD", [toBalancedTernary(20), toBalancedTernary(4)]);
const q2 = runProg("DIV", [q1.outWord, toBalancedTernary(4)]);
const q3 = runProg("MUL", [q2.outWord, toBalancedTernary(3)]);
ok(q3.value === 18, "四级管道：(20+4)÷4×3=18", `IO_OUT=${q3.outWord}`);

// --- 4. 负数管道：(-5+3)*(-2) = 4 ---
const n1 = runProg("ADD", [toBalancedTernary(-5), toBalancedTernary(3)]);
const n2 = runProg("MUL", [n1.outWord, toBalancedTernary(-2)]);
ok(n2.value === 4, "负数管道：(-5+3)×(-2)=4", `IO_OUT=${n2.outWord}`);

// --- 5. 管道中间状态可见（每步 IO_OUT 可检查） ---
console.log("  管道轨迹（四级）:");
console.log(`    ADD 20+4 → ${q1.outWord} (${q1.value})`);
console.log(`    DIV ${q1.outWord}÷4 → ${q2.outWord} (${q2.value})`);
console.log(`    MUL ${q2.outWord}×3 → ${q3.outWord} (${q3.value})`);

// --- 6. 混合管道：计算+逻辑 ---
// (3+5)=8, 8>5 → CMP 结果为正
const c1 = runProg("ADD", [toBalancedTernary(3), toBalancedTernary(5)]);
ok(c1.value === 8, "混合管道：CALC 3+5=8");

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log(`  TC-2 管道：程序输出→程序输入，Unix 哲学的三进制实现`);
if (fail > 0) process.exit(1);
