/**
 * Tc2Asm —— TC-2 机器码汇编工具（符号解析 + 高频序列宏）
 *
 * 来源：verify135~154 反复手写的模式提炼。三类痛点各给一个解法：
 *
 * 1. **符号解析**（assemble）：operand token 按序解析——
 *    label → 相对行偏移（跳转语义）；defs 符号 → 绝对数值（地址/常量语义）。
 *    两遍法 = 同一模板 assemble 两次：第一遍拿 labels/length 算布局，
 *    第二遍把真实地址经 defs 传入。**第二遍必须真的做**（verify153 踩坑）。
 *
 * 2. **高频序列宏**（M）：自旋锁 acquire/release、FS 调用填参、yield 回内核、
 *    worker 终态退出、寄存器存取——verify149/152/154 手写≥5 次的序列。
 *
 * 3. **约定固化**：R3 = 旗标寄存器不跨切换（PC 复用 R3 传入）；TCB 槽位
 *    0=状态 1-3=R0-R2 5=PC 6=SP 7=调用者私有；yield = 槽5←CURPROG+偏移 + JMPR [KRES]。
 *
 * 历史 verify 的本地 asm() 冻结不动；新实验一律用本模块。
 */

import { programToWords } from "./tritMachineCode.js";
import { toBalancedTernary } from "./ternary.js";

export interface AsmResult {
  insts: string[];
  labels: Record<string, number>;
  words: string[];
  /** 字数（= 池内占格数） */
  length: number;
}

/** token 正则：字母/下划线开头的符号（标签或 def） */
const SYM_RE = /^[A-Z_][A-Z0-9_]*$/;

/**
 * 汇编：标签解析 + 符号替换 → 机器码字。
 * - label token（跳转目标）→ 相对行偏移（labels[tok] - 当前行）
 * - defs 符号 token → 绝对数值（含方括号内：[SYMBOL] 同样替换）
 * - 其余 token 原样（寄存器名、数字、T、标点结构原样保留）
 * 注意：符号名不得与寄存器名（R0-R3）、T 冲突。
 */
export function assemble(lines: string[], defs: Record<string, number> = {}): AsmResult {
  const insts: string[] = [];
  const labels: Record<string, number> = {};
  for (const raw of lines) {
    const l = raw.trim();
    if (!l) continue;
    const m = l.match(/^([A-Z_][A-Z0-9_]*):(.*)$/);
    if (m) {
      labels[m[1]] = insts.length;
      if (!m[2].trim()) continue;
    }
    insts.push((m ? m[2] : l).trim());
  }
  const resolved = insts.map((l, i) =>
    l.replace(/[A-Z_][A-Z0-9_]*/g, (t) => {
      if (t in labels) return String(labels[t] - i);      // 跳转语义：相对偏移
      if (t in defs) return String(defs[t]);              // 符号语义：十进制数值（immToWord 兼容）
      return t;
    }));
  // 操作数完整性 lint：STORE/LOAD 必须双操作数（verify155 教训的制度化——
  // 符号化书写时反复出现 "STORE [X]" 丢源寄存器，在此立即精确报错）
  for (let i = 0; i < resolved.length; i++) {
    const t = resolved[i].split(/[\s,]+/).filter(Boolean);
    if (t[0] === "STORE" && t.length < 3) {
      throw new Error(`汇编错误 @${i}: "${resolved[i]}" —— STORE 需要两个操作数：STORE [addr], reg`);
    }
    if (t[0] === "LOAD" && t.length < 3) {
      throw new Error(`汇编错误 @${i}: "${resolved[i]}" —— LOAD 需要两个操作数：LOAD reg, [addr]`);
    }
    // 二元算术/比较/传送：必须 reg + 操作数（第 126 场补：此前 MOV R0 会静默通过）
    if (["MOV", "ADD", "SUB", "MUL", "DIV", "CMP"].includes(t[0]) && t.length < 3) {
      throw new Error(`汇编错误 @${i}: "${resolved[i]}" —— ${t[0]} 需要两个操作数：${t[0]} reg, 值/寄存器`);
    }
  }
  let words: string[];
  try {
    words = programToWords(resolved);
  } catch (e) {
    // 定位失败行：逐行试编，找到抛错的那条
    const bad: string[] = [];
    for (let i = 0; i < resolved.length; i++) {
      try { programToWords([resolved[i]]); } catch { bad.push(`${i}: ${resolved[i]}`); }
    }
    throw new Error(`汇编失败 @行 ${bad.join(" ; ")}：${(e as Error).message}`);
  }
  return { insts: resolved, labels, words, length: words.length };
}

/** FS 服务/调用的系统格地址包（对应 verify149~154 的参数块布局） */
export interface FsCells {
  op: number; inodeA: number; buf: number; count: number; offset: number;
  status: number; stashV: number; stashS: number; stashL: number; busy: number;
  fsvec: number; retcell: number; fsinit: number; curprog: number; kres: number;
}

/** 高频序列宏（全部用 R1 做主暂存，R3 仅旗标——与 ABI 一致） */
export const M = {
  /** 自旋等锁并拿锁：等 [busy]≠1 → busy=1。自循环节由 JZ 相对偏移回 SPIN。 */
  acquire(busy: number): string[] {
    return [
      "SPIN:", `LOAD R1, [${busy}]`, "CMP R1, 1", "JZ R3, SPIN",
      "MOV R1, 1", `STORE [${busy}], R1`,
    ];
  },
  /** 还锁：busy=0 */
  release(busy: number): string[] {
    return ["MOV R1, 0", `STORE [${busy}], R1`];
  },
  /**
   * FS 调用填参 + 进服务：op 必填；inode（op1/2）/offset（op2 追加）可选；
   * RETCELL ← CURPROG + contOff（调用者续跑行偏移；两遍法时传符号名，经 defs 解析）；
   * JMPR [FSVEC]。
   */
  fsCall(c: FsCells, a: { op: number; inode?: number; buf: number; count: number; offset?: number; contOff: number | string }): string[] {
    const L: string[] = [`MOV R1, ${a.op}`, `STORE [${c.op}], R1`];
    if (a.inode !== undefined) L.push(`MOV R1, ${a.inode}`, `STORE [${c.inodeA}], R1`);
    L.push(`MOV R1, ${a.buf}`, `STORE [${c.buf}], R1`);
    L.push(`MOV R1, ${a.count}`, `STORE [${c.count}], R1`);
    if (a.offset !== undefined) L.push(`MOV R1, ${a.offset}`, `STORE [${c.offset}], R1`);
    L.push(`LOAD R1, [${c.curprog}]`, `ADD R1, ${a.contOff}`, `STORE [${c.retcell}], R1`);
    L.push(`LOAD R1, [${c.fsvec}]`, "JMPR R1");
    return L;
  },
  /** yield 回内核：TCB 槽 5 ← CURPROG + loopOff（续跑行偏移，可传符号名）→ JMPR [KRES] */
  yieldBack(curprog: number, kres: number, tcb: number, loopOff: number | string): string[] {
    return [
      `LOAD R1, [${curprog}]`, `ADD R1, ${loopOff}`, `STORE [${tcb + 5}], R1`,
      `LOAD R1, [${kres}]`, "JMPR R1",
    ];
  },
  /** worker 终态退出：TCB 槽 0 = T → JMPR [KRES] */
  workerExit(tcb: number, kres: number): string[] {
    return ["MOV R1, T", `STORE [${tcb}], R1`, `LOAD R1, [${kres}]`, "JMPR R1"];
  },
  /** 保存 R0-R2 → TCB 槽 1-3（R3 旗标不保存——ABI） */
  saveR0R2(tcb: number): string[] {
    return [`STORE [${tcb + 1}], R0`, `STORE [${tcb + 2}], R1`, `STORE [${tcb + 3}], R2`];
  },
  /** 载入 TCB 槽 1-3 → R0-R2（PC 走槽 5 经 R3，由切换方负责） */
  loadR0R2(tcb: number): string[] {
    return [`LOAD R0, [${tcb + 1}]`, `LOAD R1, [${tcb + 2}]`, `LOAD R2, [${tcb + 3}]`];
  },
  /** FS op2 追加写一字：vCell 值 → 文件块起始+offset（调用者先拿锁） */
  fsWriteOffset(cells: FsCells, inode: number, vcell: number, tcbJ: number): string[] {
    return [
      `MOV R1, 2`, `STORE [${cells.op}], R1`,
      `MOV R1, ${inode}`, `STORE [${cells.inodeA}], R1`,
      `MOV R1, ${vcell}`, `STORE [${cells.buf}], R1`,
      "MOV R1, 1", `STORE [${cells.count}], R1`,
      `LOAD R1, [${tcbJ}]`, `STORE [${cells.offset}], R1`,
    ];
  },
};
