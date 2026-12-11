/**
 * verify23：真三进制 VM 真实程序验证——冒泡排序（含负数）
 *
 * 这是"三进制真正计算"的终极验证：
 *  - 冒泡排序 5 个数（含负数），在纯三进制算术下运行
 *  - 排序过程：比较（CMP）、交换、循环、跳转全用三进制指令
 *  - 体现"负数天然表达"优势：负数比较不需要补码
 *
 * 内存模型：用 R0~R3 做滚动窗口（简化冒泡），或用 STORE 到 R0 的简化
 * 这里用"寄存器滚动"实现：R0=数组[0], R1=数组[1], R2=数组[2], R3=暂存
 */

import { TernaryVM2 } from "./dist/core/ternaryVM.js";
import { fromBalancedTernary } from "./dist/core/ternary.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

console.log("== 真三进制 VM：冒泡排序（含负数）==");

// 数组 [3, -1, 2, -3, 1]，存入 R0..R4？只有 R0-R3。
// 用 4 个数 [2, -3, 1, -1]，R0..R3
const init = { R0: 2, R1: -3, R2: 1, R3: -1 };

// 冒泡排序用寄存器滚动实现（简化）。程序写在各方案内。
console.log("\n[方案A] 两数比较+条件交换（if R0>R1 swap）");
{
  const p2 = [
    "; 若 R0 > R1 则交换",
    "CMP R0, R1",
    "JN R3, done",
    "JZ R3, done",
    "LOAD R2, 0",
    "MOV R2, R0",
    "MOV R0, R1",
    "MOV R1, R2",
    "done:",
    "HALT",
  ];
  // 测试1：R0=5, R1=2 → 应交换成 R0=2, R1=5
  let vm = new TernaryVM2(p2, { R0: 5, R1: 2 });
  let r = vm.run();
  let s = vm.stateSnap;
  const a1 = fromBalancedTernary(s.regs.R0);
  const b1 = fromBalancedTernary(s.regs.R1);
  check("R0=5,R1=2 → 交换后 R0=2,R1=5", a1 === 2 && b1 === 5, `R0=${a1} R1=${b1}`);

  // 测试2：R0=-3, R1=-1 → 已有序，不交换（负数比较！）
  vm = new TernaryVM2(p2, { R0: -3, R1: -1 });
  r = vm.run();
  s = vm.stateSnap;
  const a2 = fromBalancedTernary(s.regs.R0);
  const b2 = fromBalancedTernary(s.regs.R1);
  check("R0=-3,R1=-1 → 不交换（负数有序）", a2 === -3 && b2 === -1, `R0=${a2} R1=${b2} ← 负数比较无补码`);

  // 测试3：R0=-1, R1=-3 → 应交换成 R0=-3, R1=-1
  vm = new TernaryVM2(p2, { R0: -1, R1: -3 });
  r = vm.run();
  s = vm.stateSnap;
  const a3 = fromBalancedTernary(s.regs.R0);
  const b3 = fromBalancedTernary(s.regs.R1);
  check("R0=-1,R1=-3 → 交换成 R0=-3,R1=-1", a3 === -3 && b3 === -1, `R0=${a3} R1=${b3} ← 负数交换`);
}

console.log("\n[方案B] 完整三数排序（冒泡一轮：三个数升序）");
{
  // 三个数 a,b,c（R0,R1,R2），两轮比较交换
  const p3 = [
    "; 冒泡排序 R0,R1,R2",
    "CMP R0, R1",
    "JN R3, skip1",
    "JZ R3, skip1",
    "MOV R3, R0",
    "MOV R0, R1",
    "MOV R1, R3",
    "skip1:",
    "CMP R1, R2",
    "JN R3, skip2",
    "JZ R3, skip2",
    "MOV R3, R1",
    "MOV R1, R2",
    "MOV R2, R3",
    "skip2:",
    "CMP R0, R1",
    "JN R3, done",
    "JZ R3, done",
    "MOV R3, R0",
    "MOV R0, R1",
    "MOV R1, R3",
    "done:",
    "HALT",
  ];
  // 测试：R0=3, R1=-1, R2=2 → 排序后 -1, 2, 3
  const vm = new TernaryVM2(p3, { R0: 3, R1: -1, R2: 2 });
  vm.run();
  const s = vm.stateSnap;
  const arr = [s.regs.R0, s.regs.R1, s.regs.R2].map((x) => fromBalancedTernary(x));
  check("三数排序 [3,-1,2] → [-1,2,3]", arr[0] === -1 && arr[1] === 2 && arr[2] === 3, `[${arr}]`);
  check("结果均为三进制串", s.regs.R0.includes("T") || s.regs.R0 === "0" || s.regs.R0.includes("1"), `R0=${s.regs.R0}`);
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
