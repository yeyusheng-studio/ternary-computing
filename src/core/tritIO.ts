/**
 * TritIO —— 统一 trit 记法编解码层（verify135 提炼，核心模块化 2026-09-10）
 *
 * 背景（verify122 发现的记法冲突）：自有协议串用 T=-1（平衡记法），
 * tritCharsetCjk 用 2=-1（正记法）——两套记法的字符串互转必须经过统一层。
 *
 * 本模块是唯一权威实现。历史 verify（150+ 文件）各自的 toArr/toBtStr 作为
 * 冻结工件保持原样；**新代码与核心模块一律 import 本模块**，新实验不得再写
 * 本地转换函数。
 *
 * 双记法：balanced（T/0/1，机器字/协议串）与 positive（2/0/1，字符集编码）。
 */

import { toBalancedTernary } from "./ternary.js";

export type Trit = -1 | 0 | 1;

/** 任意记法 trit 串 → Trit 数组（兼容 T/t/1/0/2；2 与 T 同为 -1） */
export function parse(s: string): Trit[] {
  return s.split("").map((ch) => {
    if (ch === "T" || ch === "t" || ch === "2") return -1;
    if (ch === "1") return 1;
    if (ch === "0") return 0;
    throw new Error(`非法 trit 字符: "${ch}"`);
  });
}

/** Trit 数组 → 平衡记法串（T/0/1，机器字/协议串记法） */
export function toBalanced(arr: Trit[]): string {
  return arr.map((t) => (t === -1 ? "T" : t === 1 ? "1" : "0")).join("");
}

/** Trit 数组 → 正记法串（2/0/1，tritCharsetCjk 记法） */
export function toPositive(arr: Trit[]): string {
  return arr.map((t) => (t === -1 ? "2" : t === 1 ? "1" : "0")).join("");
}

/** 数值 → 定宽平衡三进制串 */
export function fixedW(v: number, w: number): string {
  return toBalancedTernary(v).padStart(w, "0");
}

/** 检测字符串记法：含 T = balanced；含 2 = positive；纯 0/1 = ambiguous */
export function detectNotation(s: string): "balanced" | "positive" | "ambiguous" {
  if (s.includes("T") || s.includes("t")) return "balanced";
  if (s.includes("2")) return "positive";
  return "ambiguous";
}

/**
 * 任意记法 trit 串 → 平衡三进制数值（双记法桥接取值）。
 * 来源：verify149 教训——FS 写路径 normalize 后字符串比较失效，
 * 跨记法/跨 normalize 的比较必须按值。正记法串（含 2）fromBalancedTernary
 * 拒收，经本函数桥接后与对应平衡串同值。
 */
export function value(s: string): number {
  let n = 0;
  for (const t of parse(s)) n = n * 3 + t;
  return n;
}
