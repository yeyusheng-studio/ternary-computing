/**
 * 三进制程序库——在真三进制 VM 上运行的真实程序
 *
 * 每个程序都是 ISA v1 指令集（真三进制执行），
 * 展示三进制能做"真正的计算"。
 */

import { TernaryVM2 } from "../core/ternaryVM.js";
import { fromBalancedTernary } from "../core/ternary.js";

export interface ProgramResult {
  name: string;
  regs: Record<string, number>;  // 十进制解读
  ok: boolean;
  msg?: string;
}

/** 运行程序并解读结果 */
export function runProgram(program: string[], init: Record<string, number | string> = {}): ProgramResult {
  const vm = new TernaryVM2(program, init);
  const r = vm.run();
  const s = vm.stateSnap;
  const regs: Record<string, number> = {};
  for (const [k, v] of Object.entries(s.regs)) {
    try { regs[k] = fromBalancedTernary(v); } catch { regs[k] = NaN; }
  }
  return { name: "", regs, ok: r.ok, msg: r.msg };
}

/** 程序1：绝对值（R0 输入，R1 输出）——展示三进制取反=逐位翻转 */
export const PROGRAM_ABS = [
  "; 绝对值：若 R0<0 则取反（NEG=逐位翻转，无补码）",
  "JN R0, neg",
  "MOV R1, R0",
  "JMP done",
  "neg:",
  "NEG R0",
  "MOV R1, R0",
  "done:",
  "HALT",
];

/** 程序2：幂 R0^R1（简单循环） */
export const PROGRAM_POW = [
  "; 计算 R0^R1（结果入 R2）",
  "LOAD R2, 1",
  "loop:",
  "JZ R1, done",
  "MUL R2, R0",
  "SUB R1, 1",
  "JMP loop",
  "done:",
  "HALT",
];

/** 程序3：取模 R0 % R1 */
export const PROGRAM_MOD = [
  "; 计算 R0 % R1（结果入 R2）",
  "; 方法：R2 = R0 - (R0/R1)*R1",
  "MOV R2, R0",
  "DIV R2, R1",
  "MUL R2, R1",
  "SUB R2, R0",
  "NEG R2",
  "HALT",
];

/** 程序4：GCD（辗转相除：R2 = R0 mod R1，然后交换，直到 R1=0） */
export const PROGRAM_GCD = [
  "; GCD(R0, R1) → R2",
  "loop:",
  "JZ R1, done",
  "; R2 = R0 mod R1",
  "MOV R2, R0",
  "DIV R2, R1",
  "MUL R2, R1",
  "SUB R2, R0",
  "NEG R2",
  "; (R0, R1) = (R1, R2)",
  "MOV R0, R1",
  "MOV R1, R2",
  "JMP loop",
  "done:",
  "MOV R2, R0",
  "HALT",
];

/** 程序5：斐波那契 f(n) → R2（n=R0，标准迭代 f(n)=f(n-1)+f(n-2)） */
export const PROGRAM_FIB = [
  "; 斐波那契 f(R0) → R2",
  "LOAD R2, 0",
  "JZ R0, done",
  "LOAD R1, 0",
  "LOAD R2, 1",
  "loop:",
  "SUB R0, 1",
  "JZ R0, done",
  "; 暂存: 用 R3 存 a",
  "MOV R3, R1",
  "MOV R1, R2",
  "ADD R2, R3",
  "JMP loop",
  "done:",
  "HALT",
];

/** 程序库入口 */
export const PROGRAM_LIBRARY: Record<string, string[]> = {
  abs: PROGRAM_ABS,
  pow: PROGRAM_POW,
  mod: PROGRAM_MOD,
  gcd: PROGRAM_GCD,
  fib: PROGRAM_FIB,
};
