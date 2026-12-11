/**
 * TernaryMem —— 三进制内存（TC-1 三进制一号机的存储层）
 *
 * 三进制自己的内存语义，不抄二进制的"初始化全 0"：
 * - 单元初始为「空」EMPTY，不是 0
 * - 0 = 已写入的零（内容是零，但这一格被写过）
 * - EMPTY = 未写入（没人碰过这一格）
 * - 二进制内存分不清"数值 0"与"没写过"；三态内存的 0 天然承载"空/未初始化"
 *   ——这就是三进制自己的路：空是一种状态，不是一种数值
 *
 * 地址空间：3^4 = 81 字，平衡三进制地址 -40..40，0 在正中
 * （三进制量纲：地址有正有负、向两侧展开，不是从 0 单向编号）
 *
 * 字长：9 trit（ISA v1 草案，能表示 -9841..9841）
 */

import { toBalancedTernary, fromBalancedTernary } from "./ternary.js";
import { normalize } from "./ternaryArith.js";

/** 寻址 trit 数：3^4 = 81 字 */
export const ADDR_TRITS = 4;
/** 内存字数：3^4 = 81 */
export const MEM_WORDS = 3 ** ADDR_TRITS;
/** 地址对称中心：±40 */
export const ADDR_HALF = (MEM_WORDS - 1) / 2;
/** 字长：9 trit */
export const WORD_TRITS = 9;

/** 内存单元：null = EMPTY（未写入），字符串 = 平衡三进制字 */
export type MemValue = string | null;

/** EMPTY 的可视化标记（渲染/统计用） */
export const EMPTY = null;

export class TernaryMem {
  private cells: MemValue[];
  /** 本实例寻址 trit 数（默认 4 = 81 字；可自定义如 5 = 243 字） */
  readonly addrTrits: number;
  /** 本实例字数 */
  readonly memWords: number;
  /** 本实例地址对称中心 */
  readonly addrHalf: number;

  constructor(addrTrits = ADDR_TRITS) {
    this.addrTrits = addrTrits;
    this.memWords = 3 ** addrTrits;
    this.addrHalf = (this.memWords - 1) / 2;
    this.cells = new Array<MemValue>(this.memWords).fill(EMPTY);
  }

  /** 平衡三进制地址 → 内部索引（实例级，按本内存寻址范围） */
  addrToIndex(addr: string): number {
    const n = fromBalancedTernary(addr.toUpperCase().trim());
    if (!Number.isInteger(n) || n < -this.addrHalf || n > this.addrHalf) {
      throw new Error(`内存地址越界: ${addr}（平衡三进制地址范围 ${toBalancedTernary(-this.addrHalf)}..${toBalancedTernary(this.addrHalf)}，即 ${-this.addrHalf}..${this.addrHalf}）`);
    }
    return n + this.addrHalf;
  }

  /** 内部索引 → 平衡三进制地址（实例级） */
  indexToAddr(index: number): string {
    if (index < 0 || index >= this.memWords) throw new Error(`索引越界: ${index}`);
    return toBalancedTernary(index - this.addrHalf);
  }

  /**
   * 按内部索引直读（不经过平衡三进制地址转换）。
   * 三态硬件上"给地址读一格"是 O(1)，这是模拟器的等价快路径——
   * 显存这类大块连续区域逐格访问时用，省掉每格一次 index↔addr 转换。
   */
  readAt(index: number): MemValue {
    return this.cells[index];
  }

  /** 按内部索引原始写入（不 normalize、不做地址转换）——定宽字/大块显存快路径 */
  writeRawAt(index: number, value: string): void {
    const v = value.toUpperCase();
    if (!v) throw new Error(`不能写入空值到索引 ${index}`);
    this.cells[index] = v;
  }

  /** 读内存：返回平衡三进制字；空（未写入）返回 null */
  read(addr: string): MemValue {
    return this.cells[this.addrToIndex(addr)];
  }

  /** 写内存：写入平衡三进制字（"0" 也是有效写入，≠ 空） */
  write(addr: string, value: string): void {
    const v = normalize(value.toUpperCase());
    if (!v) throw new Error(`不能写入空值到 ${addr}`);
    this.cells[this.addrToIndex(addr)] = v;
  }

  /**
   * 原始写入：不 normalize（保留前导 0，固定字宽）。
   * 供固定宽度编码用（如照片像素字）——normalize 会破坏定宽字。
   */
  writeRaw(addr: string, value: string): void {
    const v = value.toUpperCase();
    if (!v) throw new Error(`不能写入空值到 ${addr}`);
    this.cells[this.addrToIndex(addr)] = v;
  }

  /** 这一格是否被写过（0=空 与 0=已写入的零 在此区分） */
  isWritten(addr: string): boolean {
    return this.read(addr) !== EMPTY;
  }

  /** 清除一格：回到未写入（EMPTY）——三进制"释放=归空"语义，0=不存在 */
  clear(addr: string): void {
    this.cells[this.addrToIndex(addr)] = EMPTY;
  }

  /** 已写入的字数 */
  get writtenCount(): number {
    return this.cells.filter((c) => c !== EMPTY).length;
  }

  /** 空（未写入）字数 */
  get emptyCount(): number {
    return this.memWords - this.writtenCount;
  }

  /** 全量导出：{ index, addr, value, written }[] */
  dump(): { index: number; addr: string; value: string | null; written: boolean }[] {
    return this.cells.map((c, i) => ({
      index: i,
      addr: this.indexToAddr(i),
      value: c,
      written: c !== EMPTY,
    }));
  }

  /** 清空全部内存（回到全 EMPTY） */
  reset(): void {
    this.cells = new Array<MemValue>(this.memWords).fill(EMPTY);
  }
}
