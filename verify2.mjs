import { TernaryVM, regTernary } from "./dist/core/vm.js";
import { runComparison, renderReport } from "./dist/research/compare.js";

let pass = 0, fail = 0;
function check(name, actual, expected) {
  if (actual === expected) { pass++; console.log(`  ✅ ${name} = ${actual}`); }
  else { fail++; console.log(`  ❌ ${name} = ${actual}，期望 ${expected}`); }
}

console.log("== VM 新指令测试 ==");

// MOV
let vm = new TernaryVM(["LOAD R0, 7", "MOV R1, R0", "HALT"]);
vm.run();
check("MOV R1 = R0 = 7", vm.stateSnap.regs.R1, 7);

// DIV
vm = new TernaryVM(["LOAD R0, 9", "DIV R0, 2", "HALT"]);
vm.run();
check("DIV 9/2 = 4", vm.stateSnap.regs.R0, 4);

// JP（三向分支）
vm = new TernaryVM([
  "LOAD R0, 5", "LOAD R1, 0", "LOAD R2, 0",
  "loop:",
  "ADD R1, 1", "SUB R0, 1",
  "JP R0, loop",   // R0>0 继续
  "HALT",
]);
vm.run();
check("JP 循环后 R1 = 5", vm.stateSnap.regs.R1, 5);
check("JP 循环后 R0 = 0", vm.stateSnap.regs.R0, 0);

// JN
vm = new TernaryVM(["LOAD R0, T", "JN R0, neg", "LOAD R1, 0", "JMP end", "neg:", "LOAD R1, 1", "end:", "HALT"]);
vm.run();
check("JN 负数跳转 R1 = 1", vm.stateSnap.regs.R1, 1);

console.log("\n== ISA 对比研究 ==");
const results = runComparison();
console.log(renderReport(results));
console.log("\n总节省:");
let totalSaved = 0, totalBin = 0;
for (const r of results) { totalSaved += r.savedInstructions; totalBin += r.binary.instructions; }
console.log(`二进制总指令 ${totalBin} → 三进制 ${totalBin - totalSaved}，节省 ${totalSaved} 条 (${Math.round(totalSaved / totalBin * 100)}%)`);

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
