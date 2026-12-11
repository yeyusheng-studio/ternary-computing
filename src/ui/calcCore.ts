/**
 * CalcCore —— 三进制计算器核心（连算+浮点档）
 *
 * 分层：表达式解析（双记法字面量/优先级/括号，Shunting-yard）在宿主编译层；
 * 原子四则通过注入的 calcFn 执行（浏览器=TC-2 真机 TernaryMachineVM；测试=同一实现）。
 * 中间结果全程平衡三进制字（真机路径）或 TFF（浮点路径），无 JS number 参与运算。
 *
 * 记法约定：字面量含 T = 平衡三进制（T=-1）；纯数字 = 十进制。
 */
import {
  fromNumber as tffFrom, toNumber as tffTo,
  divide as tffDiv, add as tffAdd, subtract as tffSub, multiply as tffMul,
  toString as tffToString,
} from "../core/tff.js";
import { toBalancedTernary, fromBalancedTernary } from "../core/ternary.js";

export type Op = "+" | "-" | "*" | "/" | "(" | ")";
export interface Token { t: string; bt?: string; num?: number }
export interface AtomResult { bt: string; value: number }
export type CalcFn = (op: "ADD" | "SUB" | "MUL" | "DIV", a: number, b: number) => AtomResult;
export interface EvalStep { expr: string; bt: string; route: "machine" | "tff" }
export interface EvalResult {
  bt?: string;               // 平衡三进制结果（整数真机路线）
  value: number;             // 十进制
  isTFF: boolean;
  tffStr?: string;
  steps: EvalStep[];
  machineOps: number;
  tffOps: number;
}

/** 词法：字面量（连续 [0-9Tt]+，含 T 即平衡记法，纯数字为十进制）/ 运算符 / 括号 */
export function lex(expr: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (ch === " ") { i++; continue; }
    if ("+-*/()".includes(ch)) { tokens.push({ t: ch }); i++; continue; }
    if (/[0-9]/.test(ch) || ch === "T" || ch === "t") {
      let j = i;
      while (j < expr.length && /[0-9Tt]/.test(expr[j])) j++;
      const s = expr.slice(i, j).toUpperCase();
      const hasT = /T/.test(s);
      tokens.push({ t: "num", bt: hasT ? s : toBalancedTernary(parseInt(s, 10)),
                    num: hasT ? fromBalancedTernary(s) : parseInt(s, 10) });
      i = j; continue;
    }
    throw new Error(`非法字符: ${ch}`);
  }
  return tokens;
}

/** Shunting-yard → RPN（优先级 * / > + -，支持括号） */
export function toRPN(tokens: Token[]): Token[] {
  const prec: Record<string, number> = { "+": 1, "-": 1, "*": 2, "/": 2 };
  const out: Token[] = [], ops: Token[] = [];
  for (const tk of tokens) {
    if (tk.t === "num") out.push(tk);
    else if (tk.t === "(") ops.push(tk);
    else if (tk.t === ")") {
      while (ops.length && ops[ops.length - 1].t !== "(") out.push(ops.pop()!);
      if (!ops.length) throw new Error("括号不匹配");
      ops.pop();
    } else {
      while (ops.length && prec[ops[ops.length - 1].t!] >= prec[tk.t!]) out.push(ops.pop()!);
      ops.push(tk);
    }
  }
  while (ops.length) {
    const o = ops.pop()!;
    if (o.t === "(") throw new Error("括号不匹配");
    out.push(o);
  }
  return out;
}

/** RPN 求值：原子走注入的 calcFn（真机），除法不整除自动切 TFF */
export function evalRPN(rpn: Token[], calcFn: CalcFn): EvalResult {
  const st: Array<Token | { tff: unknown; num: number; isTFF: true }> = [];
  const steps: EvalStep[] = [];
  let machineOps = 0, tffOps = 0;
  for (const tk of rpn) {
    if (tk.t === "num") { st.push(tk); continue; }
    const b = st.pop() as Token, a = st.pop() as Token;
    if (tk.t === "/" && b.num === 0) throw new Error("除零");
    if ((a as { isTFF?: boolean }).isTFF || (b as { isTFF?: boolean }).isTFF ||
        (tk.t === "/" && a.num! % b.num! !== 0)) {
      const ta = (a as { isTFF?: boolean }).isTFF ? (a as unknown as { tff: never }).tff : tffFrom(a.num!);
      const tb = (b as { isTFF?: boolean }).isTFF ? (b as unknown as { tff: never }).tff : tffFrom(b.num!);
      const tf = tk.t === "+" ? tffAdd(ta as never, tb as never)
               : tk.t === "-" ? tffSub(ta as never, tb as never)
               : tk.t === "*" ? tffMul(ta as never, tb as never)
               : tffDiv(ta as never, tb as never);
      const num = tffTo(tf as never);
      st.push({ tff: tf, num, isTFF: true });
      steps.push({ expr: `${fmtN(a.num!)} ${sym(tk.t!)} ${fmtN(b.num!)}`, bt: tffToString(tf as never), route: "tff" });
      tffOps++;
    } else {
      const opName = { "+": "ADD", "-": "SUB", "*": "MUL", "/": "DIV" }[tk.t!] as "ADD" | "SUB" | "MUL" | "DIV";
      const r = calcFn(opName, a.num!, b.num!);
      if (r.bt === "T0T") throw new Error("除零");
      st.push({ t: "num", bt: r.bt, num: r.value });
      steps.push({ expr: `${fmtN(a.num!)} ${sym(tk.t!)} ${fmtN(b.num!)}`, bt: r.bt, route: "machine" });
      machineOps++;
    }
  }
  const top = st.pop() as Token & { isTFF?: boolean; tff?: unknown };
  if ((top as { isTFF?: boolean }).isTFF) {
    return { value: top.num!, isTFF: true, tffStr: tffToString(top.tff as never), steps, machineOps, tffOps };
  }
  return { bt: top.bt!, value: top.num!, isTFF: false, steps, machineOps, tffOps };
}

export function evalExpr(expr: string, calcFn: CalcFn): EvalResult {
  return evalRPN(toRPN(lex(expr)), calcFn);
}

function sym(t: string): string { return t === "*" ? "×" : t === "/" ? "÷" : t; }
function fmtN(n: number): string { return n > 1e6 || n < -1e6 ? String(n) : toBalancedTernary(n); }
