/**
 * TritCodec —— trit 序列 ↔ bit 串无损编码（1AIP 协议的信息论根基）
 *
 * 猜想 P-A：N 个 trit（-1/0/1）无损承载 ⌈N×log2(3)⌉ = ⌈N×1.585⌉ bit。
 *
 * 原理：
 * - 每个 trit 有 3 种状态，N 个 trit = 3^N 种组合
 * - 3^N ≤ 2^⌈N·log2(3)⌉，所以总能放进 B = ⌈N×1.585⌉ bit
 * - 编码：trit 序列 → 普通三进制整数（BigInt）→ 二进制 bit 串
 * - 解码：反向，完全无损
 *
 * 映射：-1 → 0, 0 → 1, 1 → 2（普通三进制位）
 */

export type Trit = -1 | 0 | 1;

const TRIT_TO_DIGIT: Record<number, bigint> = { [-1]: 0n, 0: 1n, 1: 2n };
const DIGIT_TO_TRIT: Record<number, Trit> = { 0: -1, 1: 0, 2: 1 };

/** N trit 所需的最小 bit 数：⌈N × log2(3)⌉ */
export function bitsNeededForTrits(n: number): number {
  return Math.ceil(n * Math.log2(3));
}

/** trit 序列 → bit 串（'0'/'1' 字符），固定 B = ⌈N×1.585⌉ 位 */
export function tritsToBits(trits: Trit[]): string {
  const n = trits.length;
  // 转普通三进制 BigInt：数字 = Σ digit_i × 3^(n-1-i)
  let value = 0n;
  for (const t of trits) {
    value = value * 3n + TRIT_TO_DIGIT[t];
  }
  // 转二进制 bit 串（BigInt → 字符串）
  const bits = value.toString(2);
  const B = bitsNeededForTrits(n);
  return bits.padStart(B, "0");
}

/** bit 串 → trit 序列（无损解码） */
export function bitsToTrits(bits: string, n: number): Trit[] {
  const value = BigInt("0b" + bits);
  const trits: Trit[] = new Array(n);
  let v = value;
  for (let i = n - 1; i >= 0; i--) {
    const d = Number(v % 3n);
    trits[i] = DIGIT_TO_TRIT[d];
    v = v / 3n;
  }
  return trits;
}

/** round-trip 无损检查 */
export function roundTrip(trits: Trit[]): { ok: boolean; restored: Trit[] } {
  const bits = tritsToBits(trits);
  const restored = bitsToTrits(bits, trits.length);
  const ok = trits.length === restored.length && trits.every((t, i) => t === restored[i]);
  return { ok, restored };
}
