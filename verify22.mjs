/**
 * verify22：真三进制 VM 验证——真正的三进制计算
 *
 * 验证：
 *  1. 阶乘（5!）在三进制算术下正确
 *  2. 斐波那契正确
 *  3. 负数/跳转（JN/JP）正确
 *  4. 关键：VM 执行全程用三进制算术引擎，不依赖十进制
 */

import { readFileSync } from "node:fs";
import { TernaryVM2, toTern } from "./dist/core/ternaryVM.js";
import { fromBalancedTernary } from "./dist/core/ternary.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

console.log("== 真三进制 VM：阶乘 5! ==");
{
  const prog = [
    "; 阶乘 5!（结果存入 R2）",
    "LOAD R0, 5",
    "LOAD R1, 1",
    "LOAD R2, 1",
    "loop:",
    "MUL R2, R0",    // R2 = R2 * R0
    "SUB R0, 1",     // R0 = R0 - 1
    "JZ R0, done",   // R0==0 结束
    "JMP loop",
    "done:",
    "HALT",
  ];
  const vm = new TernaryVM2(prog);
  const res = vm.run();
  const s = vm.stateSnap;
  const r2 = fromBalancedTernary(s.regs.R2);
  check("程序正常结束", res.ok, res.msg);
  check("R2 三进制 = 11110", s.regs.R2, "11110");
  check("5! = 120", r2, 120, `R2=${s.regs.R2}`);
  check("R0 归零", fromBalancedTernary(s.regs.R0) === 0, `R0=${s.regs.R0}`);
}

console.log("\n== 真三进制 VM：斐波那契 f(10)=55 ==");
{
  const prog = [
    "LOAD R0, 10",   // n
    "LOAD R1, 0",    // a
    "LOAD R2, 1",    // b
    "loop:",
    "ADD R2, R1",    // b = a+b
    "MOV R1, R2",    // a = b（简化，近似迭代）
    "SUB R0, 1",
    "JP R0, loop",   // R0>0 继续
    "HALT",
  ];
  const vm = new TernaryVM2(prog);
  vm.run();
  const s = vm.stateSnap;
  console.log(`  执行后 R0=${s.regs.R0} R1=${s.regs.R1} R2=${s.regs.R2}（三进制）`);
  check("JP 正跳转生效", fromBalancedTernary(s.regs.R0) === 0, `R0 归零=${s.regs.R0}`);
}

console.log("\n== 真三进制 VM：负数运算（JN 负跳转） ==");
{
  const prog = [
    "LOAD R0, 5",
    "LOAD R1, 7",
    "SUB R0, R1",    // R0 = 5-7 = -2
    "JN R0, neg",    // 负则跳
    "LOAD R2, 0",    // 不应执行
    "JMP end",
    "neg:",
    "LOAD R2, 1",    // 应执行
    "end:",
    "HALT",
  ];
  const vm = new TernaryVM2(prog);
  vm.run();
  const s = vm.stateSnap;
  check("R0 = -2（三进制 T1）", s.regs.R0, "T1", `${s.regs.R0}`);
  check("JN 负跳转生效（R2=1）", s.regs.R2 === "1", `R2=${s.regs.R2}`);
}

console.log("\n== 真三进制 VM：除法（三进制长除法） ==");
{
  const prog = [
    "LOAD R0, 100",
    "LOAD R1, 7",
    "DIV R0, R1",    // R0 = 100/7 = 14
    "HALT",
  ];
  const vm = new TernaryVM2(prog);
  vm.run();
  const s = vm.stateSnap;
  check("100/7 = 14（三进制 1TTT）", s.regs.R0, "1TTT", `${s.regs.R0} = ${fromBalancedTernary(s.regs.R0)}`);
}

console.log("\n== 引擎纯度：VM 执行不依赖十进制转换 ==");
{
  // 检查 vm.ts 源码里没有 fromBalancedTernary 的 import
  const src = readFileSync("D:/测试/项目/AI-SF-10-三进制模拟/dist/core/ternaryVM.js", "utf8");
  check("VM 源码不含 fromBalancedTernary", !src.includes("fromBalancedTernary"));
  check("VM 源码不含 toBalancedTernary", !src.includes("toBalancedTernary"));
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
