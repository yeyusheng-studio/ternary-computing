/**
 * verify24：三进制程序库验证——真 VM 上运行真实程序
 */

import { TernaryVM2 } from "./dist/core/ternaryVM.js";
import { fromBalancedTernary } from "./dist/core/ternary.js";
import {
  PROGRAM_ABS, PROGRAM_POW, PROGRAM_MOD, PROGRAM_GCD, PROGRAM_FIB,
} from "./dist/research/ternaryPrograms.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

function run(prog, init) {
  const vm = new TernaryVM2(prog, init);
  vm.run();
  return vm.stateSnap.regs;
}

console.log("== 三进制程序库：真 VM 运行 ==");

console.log("\n[绝对值]");
{
  for (const [input, expected] of [[-5, 5], [7, 7], [0, 0], [-1, 1]]) {
    const r = run(PROGRAM_ABS, { R0: input });
    const v = fromBalancedTernary(r.R1);
    check(`abs(${input}) = ${expected}`, v === expected, `R1=${r.R1} (三进制)`);
  }
}

console.log("\n[幂 R0^R1]");
{
  for (const [x, y, expected] of [[2, 3, 8], [3, 2, 9], [-2, 3, -8], [5, 1, 5]]) {
    const r = run(PROGRAM_POW, { R0: x, R1: y });
    const v = fromBalancedTernary(r.R2);
    check(`${x}^${y} = ${expected}`, v === expected, `R2=${r.R2}=${v}`);
  }
}

console.log("\n[取模 R0%R1]");
{
  for (const [x, y, expected] of [[10, 3, 1], [9, 3, 0], [-10, 3, -1], [7, 4, 3]]) {
    const r = run(PROGRAM_MOD, { R0: x, R1: y });
    const v = fromBalancedTernary(r.R2);
    check(`${x}%${y} = ${expected}`, v === expected, `R2=${r.R2}=${v}`);
  }
}

console.log("\n[GCD]");
{
  for (const [x, y, expected] of [[12, 8, 4], [9, 6, 3], [7, 5, 1], [10, 0, 10]]) {
    const r = run(PROGRAM_GCD, { R0: x, R1: y });
    const v = fromBalancedTernary(r.R2);
    check(`gcd(${x},${y}) = ${expected}`, v === expected, `R2=${r.R2}=${v}`);
  }
}

console.log("\n[斐波那契]");
{
  for (const [n, expected] of [[0, 0], [1, 1], [2, 1], [5, 5], [7, 13], [10, 55]]) {
    const r = run(PROGRAM_FIB, { R0: n });
    const v = fromBalancedTernary(r.R2);
    check(`fib(${n}) = ${expected}`, v === expected, `R2=${r.R2}=${v}`);
  }
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
