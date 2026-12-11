/**
 * 三进制 ALU（算术逻辑单元）
 * 操作数用平衡三进制字符串表示（如 "1T0" = 1*9 -1*3 +0 = 6）
 */

import {
  add, subtract, multiply, divide,
  fromBalancedTernary, toBalancedTernary, Trit, TRIT_CHARS,
} from "./ternary.js";
import { tAnd, tOr, tNot } from "./logic.js";

export type ALUOp = "add" | "sub" | "mul" | "div" | "and" | "or" | "not" | "cmp";

export interface ALUResult {
  op: ALUOp;
  a: string;
  b: string;
  result: string;      // 结果（平衡三进制串）
  decimal: number;     // 十进制结果
  carry?: string;      // 进位（教学展示用）
  step?: string[];     // 逐位过程展示
}

/** 将十进制操作数规范为平衡三进制串 */
export function normalize(a: number | string): string {
  return typeof a === "number" ? toBalancedTernary(a) : a;
}

/** 执行 ALU 操作 */
export function alu(op: ALUOp, a: number | string, b?: number | string): ALUResult {
  const sa = normalize(a);
  const sb = b === undefined ? "" : normalize(b);
  let result = "";
  let carry: string | undefined;
  let step: string[] | undefined;

  switch (op) {
    case "add":
      result = add(sa, sb);
      break;
    case "sub":
      result = subtract(sa, sb);
      break;
    case "mul":
      result = multiply(sa, sb);
      break;
    case "div": {
      const divisor = fromBalancedTernary(sb);
      if (divisor === 0) throw new Error("除数为零");
      result = divide(sa, sb);
      break;
    }
    case "and":
      result = tritwise(sa, sb, (x, y) => tAnd(x, y));
      break;
    case "or":
      result = tritwise(sa, sb, (x, y) => tOr(x, y));
      break;
    case "not":
      result = tritwiseUnary(sa, tNot);
      break;
    case "cmp": {
      const diff = fromBalancedTernary(sa) - fromBalancedTernary(sb);
      result = diff > 0 ? "1" : diff < 0 ? "T" : "0";
      break;
    }
    default:
      throw new Error(`未知操作: ${op}`);
  }

  return {
    op,
    a: sa,
    b: sb || "0",
    result,
    decimal: fromBalancedTernary(result),
    carry,
    step,
  };
}

function tritwise(a: string, b: string, fn: (x: Trit, y: Trit) => Trit): string {
  const maxLen = Math.max(a.length, b.length);
  const ra = a.padStart(maxLen, "0").split("").reverse();
  const rb = b.padStart(maxLen, "0").split("").reverse();
  const out: Trit[] = [];
  for (let i = 0; i < maxLen; i++) {
    out.push(fn(parseTrit(ra[i]), parseTrit(rb[i])));
  }
  return out.reverse().map((d) => TRIT_CHARS[d]).join("");
}

function tritwiseUnary(a: string, fn: (x: Trit) => Trit): string {
  const out: Trit[] = [];
  for (const ch of a) out.push(fn(parseTrit(ch)));
  return out.map((d) => TRIT_CHARS[d]).join("");
}

function parseTrit(ch: string): Trit {
  if (ch === "T" || ch === "t") return -1;
  if (ch === "0") return 0;
  if (ch === "1") return 1;
  throw new Error(`非法 trit: ${ch}`);
}
