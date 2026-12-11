/**
 * PackedTernaryMem —— 紧凑三态存储：每个 9-trit 字 = 1 个 Uint16（2 字节）
 *
 * 字符串存储（每格一个 JS 字符串）是模拟器的表示层瓶颈：
 *   · 2M 格 ≈ 数百 MB，1080p 帧缓冲回池会 OOM
 *   · 读写的字符串分配/比较占解码耗时的 95% 以上
 * 紧凑表示：v ∈ [-9841,9841] 存为 v+9842 ∈ [1,19683]；**0 = EMPTY（未写过）**，
 * 保留"数值 0 ≠ 没写过"的语义；Uint16 上限 65535 余量充足。
 *
 * 容量：3¹⁴≈9.6MB · 3¹⁵≈28.7MB · 3¹⁶≈86MB · 3¹⁷≈258MB · 3¹⁸≈775MB。
 * 与字符串池同接口（readAt/writeRawAt），另有数值快路径 readValueAt/writeValueAt。
 */

import { fromBalancedTernary, toBalancedTernary } from "./ternary.js";

export const PACK_EMPTY = 0;
export const PACK_OFFSET = 9842;      // v + 9842 ∈ [1,19683]
export const PACK_MIN = -9841;
export const PACK_MAX = 9841;

let CELL_STR: string[] | null = null;
function cellStr(idx: number): string {
  if (!CELL_STR) {
    CELL_STR = new Array<string>(19683);
    for (let x = 0; x < 19683; x++) CELL_STR[x] = toBalancedTernary(x - 9841).padStart(9, "0");
  }
  return CELL_STR[idx];
}

export class PackedTernaryMem {
  readonly cells: Uint16Array;
  readonly memWords: number;
  written = 0;

  constructor(cells: number) {
    this.cells = new Uint16Array(cells);
    this.memWords = cells;
  }

  /** 数值快路径：EMPTY 返回 null */
  readValueAt(i: number): number | null {
    const c = this.cells[i];
    return c === PACK_EMPTY ? null : c - PACK_OFFSET;
  }

  writeValueAt(i: number, v: number): void {
    if (v < PACK_MIN || v > PACK_MAX) throw new Error(`9-trit 值越界: ${v}`);
    if (this.cells[i] === PACK_EMPTY) this.written++;
    this.cells[i] = v + PACK_OFFSET;
  }

  clearCell(i: number): void {
    if (this.cells[i] !== PACK_EMPTY) { this.cells[i] = PACK_EMPTY; this.written--; }
  }

  /** 字符串接口（与 TernaryMem 同形）：EMPTY → null；写出为规范 9-trit 串 */
  readAt(i: number): string | null {
    const c = this.cells[i];
    return c === PACK_EMPTY ? null : cellStr(c - 1);
  }

  writeRawAt(i: number, s: string): void {
    this.writeValueAt(i, fromBalancedTernary(s));
  }

  stats(): { memWords: number; written: number; bytes: number; mb: number } {
    return { memWords: this.memWords, written: this.written, bytes: this.cells.byteLength, mb: this.cells.byteLength / 1048576 };
  }
}