/**
 * TritMachineCode —— ISA 机器码：指令 ↔ 平衡三进制字（程序驻留三态内存）
 *
 * 待办（discussion-log 第 77/78 场）：真冯诺依曼闭环缺一环——指令还没编码成
 * 机器码字驻留三态内存。本模块补齐：
 * - 指令（助记符行）→ 机器码字序列（平衡三进制，存进 flat store 区块）
 * - 机器码字序列 → 指令（取指→解码→执行）
 *
 * 设计（平衡三进制，字长 9 trit，与 TernaryMem WORD_TRITS 一致）：
 * - **双字指令**：每指令 2 个 9-trit 字 = 18 trit
 *   - 字1（控制字）：opcode(3) + regA(2) + regB(2) + mode(2)
 *   - 字2（操作数字）：立即数 / 内存地址 / 行号偏移（9 trit 平衡）
 * - opcode 3 trit = 27 种，覆盖 20 条指令（LOAD/STORE/MOV/PUSH/POP/ADD/SUB/MUL/DIV/
 *   NEG/CMP/JMP/JZ/JN/JP/JMPR/CALL/RET/TESTE/MLEARN/MRECALL/HALT）
 * - mode 2 trit：0=无操作数 / 1=立即数 / 2=内存地址[addr] / 3=寄存器间接[Rx] /
 *   4=行号偏移（跳转目标，相对本指令）
 *
 * 核心：程序 = 机器码字序列，可写入 TernaryMem/flat store 的连续地址；
 * VM 的 PC = 内存地址，取指=读 2 字→解码→执行（真冯诺依曼）。
 */

import { toBalancedTernary, fromBalancedTernary } from "./ternary.js";
import { normalize } from "./ternaryArith.js";

/** 机器码字长（trit） */
export const MACH_WORD_TRITS = 9;
/** 每指令字长（双字） */
export const MACH_INST_WORDS = 2;
/** 每指令总 trit 数 */
export const MACH_INST_TRITS = MACH_WORD_TRITS * MACH_INST_WORDS;

/** 指令操作码（3 trit，平衡三进制值 -13..13 编码 0..26） */
export const OPCODES = [
  "LOAD", "STORE", "MOV", "PUSH", "POP",
  "ADD", "SUB", "MUL", "DIV", "NEG",
  "CMP", "JMP", "JZ", "JN", "JP",
  "JMPR", "CALL", "RET", "TESTE", "MLEARN",
  "MRECALL", "HALT",
] as const;
export type OpName = (typeof OPCODES)[number];

const OP_INDEX = new Map<string, number>();
OPCODES.forEach((op, i) => OP_INDEX.set(op, i));

/** 模式编码（2 trit） */
export const MODE_NONE = 0;       // 无操作数（HALT/RET/PUSH/POP...）
export const MODE_IMM = 1;        // 立即数（字2 = 立即值）
export const MODE_MEM = 2;        // 内存地址 [addr]（字2 = 地址）
export const MODE_REG_IND = 3;    // 寄存器间接 [Rx]（regB = 地址寄存器）
export const MODE_OFFSET = 4;     // 行号偏移（跳转，字2 = 偏移）
export const MODE_REG = 5;        // 寄存器操作数（字2 = 寄存器号）
export const MODE_FAR = 6;        // 基址+偏移 [Rx + off]（字2 = 9-trit 偏移；regB = 基址寄存器）
                                  // 有效地址 = R[regB] + off —— 8086 分段式：直接寻址从"9 trit 绝对"
                                  // 扩成"任意宽基址 + 9-trit 窗口"，触达 3^12+ 大池（加法式，零回归）

/** 寄存器编码（2 trit）：R0=0 R1=1 R2=2 R3=3 */
const REG_INDEX: Record<string, number> = { R0: 0, R1: 1, R2: 2, R3: 3 };

/** 把 0..n 编码成固定 n trit 平衡（前导 0 补齐，非负） */
function encodeTrit(v: number, width: number): string {
  const s = toBalancedTernary(v);
  if (s === "0") return "0".repeat(width);
  if (s.length >= width) return s.slice(-width);
  return "0".repeat(width - s.length) + s;
}
/** 解码定宽平衡 → 数值 */
function decodeTrit(s: string): number {
  return fromBalancedTernary(s);
}

/** 立即数（十进制数字字符串/数字/平衡三进制串）→ 9 trit 定宽平衡字 */
export function immToWord(v: number | string): string {
  // 支持十进制数字字符串、数字、或平衡三进制串（含 T/0/1）
  let n: number;
  if (typeof v === "number") {
    n = v;
  } else {
    const s = v.trim();
    if (/^[-+]?\d+$/.test(s)) n = Number(s);
    else n = fromBalancedTernary(s);
  }
  const raw = toBalancedTernary(n);
  const out = raw === "0" ? "0" : raw;
  return out.padStart(MACH_WORD_TRITS, "0");
}

/** 解析操作数 → { mode, regA, regB, operand(字2) } */
export function encodeInstruction(line: string): {
  op: OpName; words: string[]; mode: number; regA: number; regB: number; operand: string;
} {
  const tokens = line.trim().replace(/,/g, " ").split(/\s+/).filter(Boolean);
  const opTok = tokens[0].toUpperCase();
  if (!OP_INDEX.has(opTok)) throw new Error(`未知指令: ${opTok}`);
  const op = opTok as OpName;
  const opIdx = OP_INDEX.get(op)!;

  // 默认
  let mode = MODE_NONE, regA = 0, regB = 0, operand = immToWord(0);

  const setReg = (tok: string, slot: "A" | "B") => {
    const u = tok.toUpperCase();
    if (!(u in REG_INDEX)) throw new Error(`非法寄存器: ${tok}`);
    if (slot === "A") regA = REG_INDEX[u]; else regB = REG_INDEX[u];
  };

  switch (op) {
    case "LOAD": {
      // LOAD Rd, imm | LOAD Rd, [addr] | LOAD Rd, [Rx] | LOAD Rd, [Rx + off]（FAR）
      setReg(tokens[1], "A");
      const op2 = tokens[2];
      if (op2 && op2.includes("[")) {
        const inner = op2.replace(/[\[\]]/g, "");
        const far = inner.match(/^R([0-3])\s*([+-]?.+)$/i);
        if (far) { mode = MODE_FAR; setReg(`R${far[1]}`, "B"); operand = immToWord(far[2]); }
        else if (/^R[0-3]$/i.test(inner)) { mode = MODE_REG_IND; setReg(inner, "B"); }
        else { mode = MODE_MEM; operand = immToWord(inner); }
      } else {
        mode = MODE_IMM; operand = immToWord(op2 ?? "0");
      }
      break;
    }
    case "STORE": {
      // STORE [addr], Rs | STORE [Rx], Rs | STORE [Rx + off], Rs（FAR）
      const a = tokens[1];
      setReg(tokens[2], "A"); // 值源寄存器 → regA
      const inner = a.replace(/[\[\]]/g, "");
      const far = inner.match(/^R([0-3])\s*([+-]?.+)$/i);
      if (far) { mode = MODE_FAR; setReg(`R${far[1]}`, "B"); operand = immToWord(far[2]); }
      else if (/^R[0-3]$/i.test(inner)) { mode = MODE_REG_IND; setReg(inner, "B"); }
      else { mode = MODE_MEM; operand = immToWord(inner); }
      break;
    }
    case "MOV": case "ADD": case "SUB": case "MUL": case "DIV": case "CMP": {
      // Rd, <寄存器|立即数>
      setReg(tokens[1], "A");
      const b = tokens[2]?.toUpperCase() ?? "";
      if (/^R[0-3]$/.test(b)) {
        setReg(tokens[2], "B"); mode = MODE_REG; operand = immToWord(REG_INDEX[b]);
      } else {
        mode = MODE_IMM; operand = immToWord(tokens[2] ?? "0");
      }
      break;
    }
    case "PUSH": case "POP": case "NEG": case "MLEARN": case "JMPR": {
      // 单寄存器
      setReg(tokens[1], "A"); mode = MODE_NONE; break;
    }
    case "MRECALL": {
      setReg(tokens[1], "A"); setReg(tokens[2], "B"); mode = MODE_NONE; break;
    }
    case "JMP": case "CALL": {
      // 行号偏移（相对本指令，单位=指令数，运行时 ×2 字）
      mode = MODE_OFFSET; operand = immToWord(tokens[1] ?? "0"); break;
    }
    case "JZ": case "JN": case "JP": {
      // JZ Rd, label | JZ label（省略 Rd，隐含比较 R3）
      const isReg = /^R[0-3]$/i.test(tokens[1] ?? "");
      if (isReg) { setReg(tokens[1], "A"); operand = immToWord(tokens[2] ?? "0"); }
      else { regA = 0; operand = immToWord(tokens[1] ?? "0"); }
      mode = MODE_OFFSET; break;
    }
    case "TESTE": {
      // TESTE Rd, [addr] | TESTE Rd, [Rx] | TESTE Rd, [Rx + off]（FAR）
      setReg(tokens[1], "A");
      const a = tokens[2] ?? "";
      const inner = a.replace(/[\[\]]/g, "");
      const far = inner.match(/^R([0-3])\s*([+-]?.+)$/i);
      if (far) { mode = MODE_FAR; setReg(`R${far[1]}`, "B"); operand = immToWord(far[2]); }
      else if (/^R[0-3]$/i.test(inner)) { mode = MODE_REG_IND; setReg(inner, "B"); }
      else { mode = MODE_MEM; operand = immToWord(inner); }
      break;
    }
    case "RET": case "HALT": {
      mode = MODE_NONE; break;
    }
  }

  // 控制字：opcode(3) + regA(2) + regB(2) + mode(2) = 9 trit
  // opcode 用 opIdx-13 映射到 3 trit 平衡范围（-13..13）
  // mode 用 mode-4 映射到 2 trit 平衡范围（-4..4，支持 0..8）
  const ctrl = encodeTrit(opIdx - 13, 3) + encodeTrit(regA, 2) + encodeTrit(regB, 2) + encodeTrit(mode - 4, 2);

  return { op, words: [ctrl, operand], mode, regA, regB, operand };
}

/** 指令行 → 2 个机器码字 */
export function instToWords(line: string): string[] {
  return encodeInstruction(line).words;
}

/** 机器码字对 → 指令行（解码，供反汇编/取指） */
export function wordsToInst(w1: string, w2: string): string {
  // 容错：STORE/write 归一化会剥掉定宽字的前导 0（"000000000"→"0"），
  // COPY&JUMP 拷贝的代码再取指时必须能解——先补齐到定宽（前导补 0 不改值）。
  const a = w1.padStart(MACH_WORD_TRITS, "0").slice(-MACH_WORD_TRITS);
  const b = w2.padStart(MACH_WORD_TRITS, "0").slice(-MACH_WORD_TRITS);
  const ctrl = a;
  const opIdx = decodeTrit(ctrl.slice(0, 3)) + 13;
  const regA = decodeTrit(ctrl.slice(3, 5));
  const regB = decodeTrit(ctrl.slice(5, 7));
  const mode = decodeTrit(ctrl.slice(7, 9)) + 4;
  const op = OPCODES[opIdx];
  if (!op) throw new Error(`非法操作码: ${opIdx}`);
  const R = (i: number) => `R${i}`;
  const operandVal = fromBalancedTernary(b);
  const op2 = (() => {
    if (mode === MODE_IMM) return `${operandVal}`;
    if (mode === MODE_MEM) return `[${operandVal}]`;
    if (mode === MODE_REG_IND) return `[${R(regB)}]`;
    if (mode === MODE_FAR) return `[${R(regB)}${operandVal < 0 ? operandVal : "+" + operandVal}]`;  // [R2-10] / [R2+55]（无空格）
    if (mode === MODE_OFFSET) return `${operandVal}`;
    return "";
  })();
  switch (op) {
    case "LOAD": return `LOAD ${R(regA)}, ${op2}`;
    case "STORE": {
      const addrTok = mode === MODE_REG_IND ? R(regB)
        : mode === MODE_FAR ? `${R(regB)}${operandVal < 0 ? operandVal : "+" + operandVal}`
        : `${operandVal}`;
      return `STORE [${addrTok}], ${R(regA)}`;
    }
    case "MOV": case "ADD": case "SUB": case "MUL": case "DIV": case "CMP": {
      const b = mode === MODE_REG ? R(regB) : `${operandVal}`;
      return `${op} ${R(regA)}, ${b}`;
    }
    case "PUSH": case "POP": case "NEG": case "MLEARN": case "JMPR":
      return `${op} ${R(regA)}`;
    case "MRECALL": return `MRECALL ${R(regA)}, ${R(regB)}`;
    case "JMP": case "CALL": return `${op} ${operandVal}`;
    case "JZ": case "JN": case "JP": return `${op} ${operandVal}`;
    case "TESTE": return `TESTE ${R(regA)}, ${op2}`;
    case "RET": case "HALT": return op;
    default: throw new Error(`未知指令: ${op}`);
  }
}

/** 指令行序列 → 机器码字数组（程序驻留用） */
export function programToWords(lines: string[]): string[] {
  const words: string[] = [];
  for (const l of lines) {
    const t = l.trim();
    if (!t || t.startsWith(";")) continue;
    for (const w of instToWords(t)) words.push(w);
  }
  return words;
}

/** 机器码字数组 → 指令行序列（反汇编） */
export function wordsToProgram(words: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i + 1 < words.length; i += MACH_INST_WORDS) {
    out.push(wordsToInst(words[i], words[i + 1]));
  }
  return out;
}

