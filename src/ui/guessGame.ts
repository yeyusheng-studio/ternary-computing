/**
 * 猜数字游戏（三进制真实应用 C）
 *
 * TC-1 上跑真东西：秘密数字存内存地址，猜数放输入地址，
 * 程序比较后给三态反馈：太大=1 / 太小=T / 猜中=0。
 * 用 CMP 三向 + JZ/JN/JP 三态分支——三进制自己的猜数字。
 *
 * 运行说明（面板展示 + verify56 验证）：
 * - secret: 秘密数（地址 8，十进制 = 平衡三进制）
 * - guess:  玩家猜的数（地址 9）
 * - 反馈:   地址 10 存 1/0/T（太大/猜中/太小）
 */

import { TernaryVM2, toTern } from "../core/ternaryVM.js";
import { TernaryMem } from "../core/ternaryMem.js";
import { assemble } from "../core/tritAsm.js";
import { fromBalancedTernary } from "../core/ternary.js";

/** 猜数字程序源码（TC-1 汇编） */
export const GUESS_SRC = [
  "; 猜数字：secret@8, guess@9, 反馈->10",
  "; 反馈：1=太大 T=太小 0=猜中",
  "LOAD R0, [10]",   // R0 = secret
  "LOAD R1, [11]",   // R1 = guess
  "CMP  R0, R1",     // R3 = sign(secret - guess)
  "JP   R3, guess_small",  // secret > guess → 猜太小
  "JN   R3, guess_big",    // secret < guess → 猜太大
  "LOAD R2, 0",            // secret == guess → 猜中
  "STORE [1T], R2",
  "HALT",
  "guess_big:",
  "LOAD R2, 1",      // 猜太大 = 1
  "STORE [1T], R2",
  "HALT",
  "guess_small:",
  "LOAD R2, T",      // 猜太小 = T
  "STORE [1T], R2",
  "HALT",
];

export interface GuessResult {
  secret: string;
  guess: string;
  /** 反馈 trit：1=太大 / T=太小 / 0=猜中 */
  feedback: string;
  feedbackText: string;
}

/** 跑一局猜数字 */
export function playGuess(secret: number, guess: number): GuessResult {
  const mem = new TernaryMem();
  mem.write("10", toTern(secret));  // 地址 8 = 秘密数
  mem.write("11", toTern(guess));   // 地址 9 = 猜数
  const asm = assemble(GUESS_SRC.join("\n"));
  if (!asm.ok) throw new Error(`汇编错误：${asm.errors.join(";")}`);
  const vm = new TernaryVM2(asm.lines, {}, mem);
  const run = vm.run();
  if (!run.ok) throw new Error(`运行错误：${run.msg}`);
  const fb = mem.read("1T") ?? "0"; // 地址 3 = 反馈
  const feedbackText = fb === "1" ? "太大了 ↑" : fb === "T" ? "太小了 ↓" : "猜中了 ✓";
  return { secret: toTern(secret), guess: toTern(guess), feedback: fb, feedbackText };
}
