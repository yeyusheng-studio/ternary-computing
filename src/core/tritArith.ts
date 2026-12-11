/**
 * TritArith —— 三态算术编码（原生三进制熵编码，非 Huffman 翻译）
 *
 * 待办（discussion-log 第 51 场）：量级分层驱动的算术编码。
 *
 * 背景：Huffman 有整数 trit 下限（每符号≥1 trit）。算术编码无此限制——
 * 用分数区间逼近熵。对**极度偏斜分布**（量级层 0 占 99%+），Huffman 每符号
 * 至少 1 trit，而算术编码给 0 约 log3(1/0.99) ≈ 0.02 trit——本质差距。
 *
 * 三态算术编码（classic low/high 形式，标准 E1/E2/E3 输出法）：
 * - 区间 [low, high) 用 BigInt，FULL = 3^K 为全区间
 * - 编码：每符号缩区间到 [low + range·cum[i]/total, low + range·cum[i+1]/total)
 * - E1 输出：low/high 最高位相同 → 输出该位，low/high 同时左移
 * - E2 缩放：区间被 FULL/3 包围（首尾位卡住）→ 缩缩放延迟输出
 * - 收尾：输出区间内唯一数（mid）
 *
 * 输出：T/0/1 trit 串（可再经 tritsToBits 打包成 bit）
 */

import { Trit } from "./tritCodec.js";

/** 符号频率表 */
export type FreqMap = Map<number, number>;

/** 归一化概率模型（有序符号 + 累积权重） */
export interface ProbModel {
  syms: number[];
  cum: bigint[];
  total: bigint;
}

/** 从频率构建概率模型 */
export function buildModel(freqs: FreqMap): ProbModel {
  if (freqs.size === 0) throw new Error("空频率表");
  const syms = [...freqs.keys()].sort((a, b) => a - b);
  const cum: bigint[] = [0n];
  let total = 0n;
  for (const s of syms) {
    const w = BigInt(freqs.get(s) ?? 0);
    total += w;
    cum.push(total);
  }
  return { syms, cum, total };
}

/** 三进制精度位数：128（第 75 场修复稀疏符号集精度 bug） */
/**
 * 修复说明（discussion-log 第 75 场）：
 * K=64 时 FULL=3^64，重归一化后 range 可能缩到 < total（符号总数），
 * 导致低频符号（count=1）区间 range*cum/total 与 range*cum_next/total 截断相等
 * → rHigh-rLow=0 → "区间坍缩"。K=128 使 range 几乎永不 < total，
 * 每个符号至少分到 1 个单位区间，消除截断歧义。编解码对称性不变。
 */
const K = 256;
const FULL = 3n ** BigInt(K);
/** E2 判定区间：low 和 high 都被包围在 [Q1, Q2) */
const Q1 = FULL / 3n;
const Q2 = (2n * FULL) / 3n;

/** 数字位 0/1/2 → trit 字符 T/0/1 */
function digitToChar(d: number): string {
  return d === 0 ? "T" : d === 1 ? "0" : "1";
}
/** trit 字符 → 数字位 */
function charToDigit(c: string): bigint {
  return c === "T" ? 0n : c === "0" ? 1n : 2n;
}

/**
 * 编码：符号数组（三态 -1/0/1）→ trit 串
 */
export function arithEncode(syms: Trit[], model: ProbModel): string {
  if (syms.length === 0) return "";
  let low = 0n;
  let high = FULL;
  const out: string[] = [];
  const total = model.total;
  // E2 计数（延迟输出）
  let e2Count = 0;

  const outputBit = (d: number) => {
    out.push(digitToChar(d));
    // 若有 E2 延迟位，补输出相反位
    while (e2Count > 0) {
      out.push(digitToChar(d === 0 ? 2 : d === 2 ? 0 : 1));
      e2Count--;
    }
  };

  const renormalize = () => {
    while (true) {
      const hd = Number(high / Q1);
      const ld = Number(low / Q1);
      if (hd === ld) {
        // E1：最高位相同，输出
        outputBit(hd);
        low = (low % Q1) * 3n;
        high = (high % Q1) * 3n;
        continue;
      }
      // E2：low ≥ Q1 且 high ≤ Q2 → 区间被包围
      if (low >= Q1 && high <= Q2) {
        e2Count++;
        low = (low - Q1) * 3n;
        high = (high - Q1) * 3n;
        continue;
      }
      break;
    }
  };

  for (const s of syms) {
    const val = s as number;
    const pos = model.syms.indexOf(val);
    if (pos < 0) throw new Error(`符号 ${val} 不在模型中`);
    const range = high - low;
    const rLow = (range * model.cum[pos]) / total;
    const rHigh = (range * model.cum[pos + 1]) / total;
    low += rLow;
    high = low + (rHigh - rLow);
    if (high <= low) throw new Error("区间坍缩");
    renormalize();
  }

  // 收尾：输出区间中点 (low+high)/2 的三进制展开（K 位）
  // 中点必然落在 [low, high) 内，且 K 位展开足够解码端唯一确定
  const mid = low + (high - low) / 2n;
  let m = mid;
  for (let i = 0; i < K; i++) {
    m *= 3n;
    const d = Number(m / FULL);
    const clamped = Math.min(2, Math.max(0, d));
    outputBit(clamped);
    m -= BigInt(clamped) * FULL;
  }
  return out.join("");
}

/**
 * 解码：trit 串 → 符号数组
 */
export function arithDecode(code: string, model: ProbModel, count: number): Trit[] {
  if (count === 0) return [];
  const total = model.total;
  const out: Trit[] = [];
  let low = 0n;
  let high = FULL;
  let codePos = 0;
  // 初始化 x：读入 K 个 trit（code 不足 K 位视为截断/非法）
  let x = 0n;
  for (let i = 0; i < K; i++) {
    if (codePos >= code.length) throw new Error("码流不足：无法初始化解码区间");
    x = x * 3n + charToDigit(code[codePos++]);
  }
  const charToD = (c: string) => (c === "T" ? 0n : c === "0" ? 1n : 2n);

  for (let k = 0; k < count; k++) {
    const range = high - low;
    const scaled = ((x - low) * total) / range;
    let chosen = model.syms.length - 1;
    for (let i = 0; i < model.syms.length; i++) {
      if (scaled < model.cum[i + 1]) { chosen = i; break; }
    }
    // 边界修正：scaled 可能恰好落在某段边界，回溯一段
    while (chosen > 0 && scaled < model.cum[chosen]) chosen--;
    out.push(model.syms[chosen] as unknown as Trit);
    const rLow = (range * model.cum[chosen]) / total;
    const rHigh = (range * model.cum[chosen + 1]) / total;
    low += rLow;
    high = low + (rHigh - rLow);
    if (high <= low) throw new Error("区间坍缩");
    // 重归一化（与编码 E1/E2 对称）
    while (true) {
      const hd = Number(high / Q1);
      const ld = Number(low / Q1);
      if (hd === ld) {
        low = (low % Q1) * 3n;
        high = (high % Q1) * 3n;
        if (codePos >= code.length) throw new Error("码流不足：重归一化读取越界");
        x = (x % Q1) * 3n + charToD(code[codePos++]);
        continue;
      }
      if (low >= Q1 && high <= Q2) {
        low = (low - Q1) * 3n;
        high = (high - Q1) * 3n;
        if (codePos >= code.length) throw new Error("码流不足：重归一化读取越界");
        x = (x - Q1) * 3n + charToD(code[codePos++]);
        continue;
      }
      break;
    }
  }
  return out;
}
