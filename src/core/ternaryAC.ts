/**
 * ⚠️ 熵核变更警告（详见 docs/codec-versioning.md）
 *
 * 本文件定义的概率模型与编码器**决定所有码流的比特流**。
 * 任何改动（更新公式、初值、上下文、打包常数、归一化分支）都会让存量码流失效——
 * 且失效是**静默的**：解码不报错，只解出垃圾（第 124 场事故：max|Δ| 达 128843）。
 *
 * 改动流程：判定 → 全量重编 → 运行 verify216 哨兵 → 全链回归（AT2/AT3/TCV4/图片）。
 */

/**
 * TernaryAC —— 熵编码基础设施：**CACM87 二进制区间编码**（Witten–Neal–Cleary 教科书版）
 *   + 自适应二元模型 + 99 bit ↔ 63 trit 分块打包（3^63 > 2^99，无损）
 *
 * 移植原则（上次 5 种自研设计全灭的教训）：**逐行按教科书实现，先在本体上做位级
 * 往返 fuzz，通过后才允许集成**。三进制数字进制不做功——模型做功。
 *
 * 结构：
 *   BinModel：自适应位概率 p = P(0) ∈ [1, 4095]（12-bit 定点，更新步长 >>5）
 *   BitACWriter/Reader：16 位 low/high 寄存器 + pending/straddle 三分支归一化
 *     · half = 32768，quarter = 16384
 *     · 三分支：high<half → 输出 0+pending(1)；low≥half → 输出 1+pending(0)、low−=half；
 *       straddle（low≥quarter 且 high<3·quarter）→ pending++、双−quarter
 *     · finish：pending++ 后按 low<quarter 输出 0/1
 *   bits↔trits：99 bit 一块 → BigInt → 63 个三进数字 → 9-trit 格打包（3^59 > 2^93）
 *   KValue：u 的位长 k（判定树 over 19 值）+ 余位逐位（上下文 = 位深）
 */

import { toBalancedTernary, fromBalancedTernary } from "./ternary.js";

export const AC_TOP = 65536;
const AC_HALF = 32768;
const AC_QUARTER = 16384;
const AC_P_MAX = 4096;

/** 自适应二元模型：p = P(0) ∈ [1, 4095]（12-bit 定点） */
export class BinModel {
  p: number;
  constructor(p0 = 2048) { this.p = p0; }
  update(bit: number): void {
    // 第 120 场修正：原式 (4096−p)>>5 在 p≥4065 时步进为 0 → p 永久卡在 4065，
    // 概率上界只剩 99.24%，高偏斜游程每符号白付 0.011 bit（理论上界 0.00035，31× 冗余）。
    // 改为"上取整步进"（+31 再右移）：p<4095 时步进恒 ≥1，严格收敛到边界。
    if (bit === 0) this.p += ((AC_P_MAX - 1 - this.p) + 31) >> 5;
    else this.p -= ((this.p - 1) + 31) >> 5;
    if (this.p < 1) this.p = 1;
    if (this.p > AC_P_MAX - 1) this.p = AC_P_MAX - 1;
  }
}

/* ---------- CACM87 二元区间编码 ---------- */

export class BitACWriter {
  private low = 0;
  private high = AC_TOP - 1;
  private pending = 0;
  private bits: number[] = [];

  /** 按模型编码一位 */
  encodeBit(m: BinModel, bit: number): void {
    const range = this.high - this.low + 1;
    const bound = this.low + Math.floor((range * m.p) / AC_P_MAX);
    if (bit === 0) this.high = bound - 1;
    else this.low = bound;
    m.update(bit);
    for (;;) {
      if (this.high < AC_HALF) {
        this.emit(0);
      } else if (this.low >= AC_HALF) {
        this.emit(1);
        this.low -= AC_HALF;
        this.high -= AC_HALF;    // 区间 [half, top) 平移回 [0, half)——漏掉这行 high 会爆出寄存器
      } else if (this.low >= AC_QUARTER && this.high < 3 * AC_QUARTER) {
        this.pending++;
        this.low -= AC_QUARTER;
        this.high -= AC_QUARTER;
      } else break;
      this.low *= 2;
      this.high = this.high * 2 + 1;
    }
  }

  /** 输出位 b，其后跟 pending 个 1−b */
  private emit(b: number): void {
    this.bits.push(b);
    for (let i = 0; i < this.pending; i++) this.bits.push(1 - b);
    this.pending = 0;
  }

  /** 冲刷：pending++ 后按 low<quarter 输出终位 */
  finish(): number[] {
    this.pending++;
    if (this.low < AC_QUARTER) this.emit(0);
    else this.emit(1);
    return this.bits;
  }
}

export class BitACReader {
  private bits: number[];
  private pos = 0;
  private low = 0;
  private high = AC_TOP - 1;
  private code = 0;

  /** 输入为字节流（编码端 finish 的输出），内部展开为位流 */
  constructor(bytes: number[]) {
    this.bits = [];
    for (const b of bytes) for (let i = 7; i >= 0; i--) this.bits.push((b >> i) & 1);
    for (let i = 0; i < 16; i++) this.code = this.code * 2 + (i < this.bits.length ? this.bits[i] : 0);
    this.pos = Math.min(16, this.bits.length);
  }

  private nextBit(): number {
    return this.pos < this.bits.length ? this.bits[this.pos++] : 0;
  }

  /** 按模型解码一位（与编码端同序 update、同归一化节奏） */
  decodeBit(m: BinModel): number {
    const range = this.high - this.low + 1;
    const bound = this.low + Math.floor((range * m.p) / AC_P_MAX);
    let bit: number;
    if (this.code < bound) { bit = 0; this.high = bound - 1; }
    else { bit = 1; this.low = bound; }
    m.update(bit);
    for (;;) {
      if (this.high < AC_HALF) {
        // 输出过 0：无需修正
      } else if (this.low >= AC_HALF) {
        this.low -= AC_HALF;
        this.high -= AC_HALF;
        this.code -= AC_HALF;
      } else if (this.low >= AC_QUARTER && this.high < 3 * AC_QUARTER) {
        this.low -= AC_QUARTER;
        this.high -= AC_QUARTER;
        this.code -= AC_QUARTER;
      } else break;
      this.low *= 2;
      this.high = this.high * 2 + 1;
      this.code = this.code * 2 + this.nextBit();
    }
    return bit;
  }
}

/* ---------- bits ↔ trits 分块打包（99 bit → 63 trit = 恰好 7 格，3^63 > 2^99） ---------- */

const CHUNK_BITS = 99;                // 3^63 > 2^99：99 bit ↔ 63 trit ↔ 恰好 7 格（63/9=7 对齐）
const CHUNK_TRITS = 63;

/** 位流（0/1 数组）→ 9-trit 格流（59 个三进数字按 9 个一组稠密打包，值 = Σd·3^(8−i) − 9841） */
export function bitsToCells(bits: number[]): string[] {
  const cells: string[] = [];
  for (let base = 0; base < bits.length; base += CHUNK_BITS) {
    let s = "";
    for (let i = 0; i < CHUNK_BITS && base + i < bits.length; i++) s += bits[base + i] ? "1" : "0";
    let D = 0n;
    for (const c of s) D = D * 2n + BigInt(c === "1" ? 1 : 0);   // 位流按二进制组数（< 2^93 ≤ 3^59 ✓）
    D <<= BigInt(CHUNK_BITS - s.length);   // 末 chunk 位左移到字段顶部（补零在低位）
    let chunk = "";
    for (let i = 0; i < CHUNK_TRITS; i++) {
      const r = D % 3n;
      chunk = (r === 0n ? "0" : r === 1n ? "1" : "2") + chunk;
      D /= 3n;
    }
    for (let base2 = 0; base2 < CHUNK_TRITS; base2 += 9) {
      let v = 0n;
      for (let i = 0; i < 9; i++) {
        const c = base2 + i < chunk.length ? chunk[base2 + i] : "0";   // 末组补 0（低 trit，不影响高位）
        v = v * 3n + BigInt(c === "0" ? 0 : c === "1" ? 1 : 2);
      }
      cells.push(toBalancedTernary(Number(v) - 9841).padStart(9, "0"));
    }
  }
  return cells;
}

/** 9-trit 格流 → 位流（bitCount = 有效位数，超出部分忽略）。每格稠密承载 9 个三进数字 */
export function cellsToBits(cells: string[], bitCount: number): number[] {
  const digits: number[] = [];
  for (const cell of cells) {
    let v = BigInt(fromBalancedTernary(cell)) + 9841n;
    const ds: number[] = [];
    for (let i = 0; i < 9; i++) { ds.unshift(Number(v % 3n)); v /= 3n; }
    digits.push(...ds);
  }
  const bits: number[] = [];
  for (let base = 0; base < digits.length && bits.length < bitCount; base += CHUNK_TRITS) {
    let D = 0n;
    for (let i = 0; i < CHUNK_TRITS && base + i < digits.length; i++) D = D * 3n + BigInt(digits[base + i]);
    let bs = "";
    for (let i = 0; i < CHUNK_BITS; i++) { bs = (D & 1n ? "1" : "0") + bs; D >>= 1n; }
    for (const c of bs) { if (bits.length >= bitCount) break; bits.push(c === "1" ? 1 : 0); }
  }
  return bits;
}

/* ---------- 位流 → 字节流（BitACReader 输入） ---------- */

export function bitsToBytes(bits: number[]): number[] {
  const bytes: number[] = [];
  for (let base = 0; base < bits.length; base += 8) {
    let b = 0;
    for (let i = 0; i < 8; i++) b = b * 2 + (base + i < bits.length ? bits[base + i] : 0);
    bytes.push(b);
  }
  return bytes;
}

/* ---------- KValue：k = 位长（判定树 over 19 值）+ 余位逐位（上下文 = 位深） ---------- */

export const KVAL_BITS = 18;          // u < 2^18 = 262144（音频 zigzag ≤ 131070 ✓ · 视频游程 ≤ 9840 ✓）
const KVAL_TREE = KVAL_BITS + 1;      // k ∈ 0..18 → 19 个值

/** 一棵覆盖 [0, N) 的自适应二元判定树（节点模型 lazily 由调用方数组承载） */
export function encTree(w: BitACWriter, models: BinModel[], u: number, N: number): void {
  let lo = 0, hi = N, node = 0;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    const bit = u >= mid ? 1 : 0;
    if (!models[node]) models[node] = new BinModel();
    w.encodeBit(models[node], bit);
    if (bit) lo = mid; else hi = mid;
    node = node * 2 + 1 + bit;
  }
}

export function decTree(r: BitACReader, models: BinModel[], N: number): number {
  let lo = 0, hi = N, node = 0;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (!models[node]) models[node] = new BinModel();
    const bit = r.decodeBit(models[node]);
    if (bit) lo = mid; else hi = mid;
    node = node * 2 + 1 + bit;
  }
  return lo;
}

/** u ≥ 0 的自适应编码：k = 位长（判定树）+ 余位逐位（上下文 = 位深） */
export function encKValue(w: BitACWriter, km: BinModel[], dm: BinModel[], u: number): void {
  if (u < 0 || u >= 2 ** KVAL_BITS) throw new Error(`KValue 越界 ${u}`);
  let k = 0, x = u;
  while (x > 0) { k++; x = Math.floor(x / 2); }
  encTree(w, km, k, KVAL_TREE);
  for (let d = k - 2; d >= 0; d--) w.encodeBit(dm[d], Math.floor(u / 2 ** d) % 2);
}

export function decKValue(r: BitACReader, km: BinModel[], dm: BinModel[]): number {
  const k = decTree(r, km, KVAL_TREE);
  let u = k > 0 ? 2 ** (k - 1) : 0;
  for (let d = k - 2; d >= 0; d--) u += r.decodeBit(dm[d]) * 2 ** d;
  return u;
}

/** 建 KValue 模型组（km: 判定树节点；dm: 每位深一个二元模型） */
export function makeKModels(): { km: BinModel[]; dm: BinModel[] } {
  return { km: [], dm: Array.from({ length: KVAL_BITS }, () => new BinModel()) };
}
