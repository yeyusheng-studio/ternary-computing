/**
 * tddEcc —— 带擦除纠错的 TDD 块布局（v1.2 研究层）
 *
 * 一个 TDD 块 1024 trits：
 *   1008 载荷 = 63 个 GF(9) RS [8,6] 码字（每码字 16 trits）
 *     每码字：6 数据符号（12 trits）+ 2 校验符号（4 trits）
 *   16 trit CRC-16/CCITT（覆盖 1008 载荷，与 tdd.ts 的块 CRC 同语义）
 *
 * 数据容量：63 × 12 = 756 trits（对比原 1008，ECC 开销 25%）
 * 纠错能力：每码字任意 ≤2 个符号擦除（一个符号 = 2 trits）
 *
 * 擦除语义：任一 trit 为 null（EMPTY）→ 整个符号视为擦除。
 * 非擦除的错值不纠（会表现为 syndrome 非零 → 解码失败），交给 CRC/上层。
 */

import { encodeRs9, decodeRs9, RS9_N, RS9_K } from "./ternaryEcc9.js";
import { crc16OfCells } from "./crc16.js";
import { toBalancedTernary, fromBalancedTernary } from "./ternary.js";

export const TDD_ECC_BLOCK = 1024;
export const TDD_ECC_PAYLOAD = 1008;
export const TDD_ECC_DATA = 756;
export const TDD_ECC_CODEWORDS = 63;
export const TDD_ECC_CRC = 16;

const V: Record<string, number> = { T: 2, "0": 0, "1": 1 };
const C = ["0", "1", "T"]; // 值 0/1/2

function pairToSymbol(a: string, b: string): number {
  return V[a] + 3 * V[b];
}
function symbolToPair(s: number): [string, string] {
  return [C[s % 3], C[Math.floor(s / 3)]];
}

/** 756 数据 trits → 1024 块 trits（1008 载荷 + 16 CRC） */
export function encodeBlockEcc(data: string[]): string[] {
  if (data.length !== TDD_ECC_DATA) throw new Error(`数据长度必须为 ${TDD_ECC_DATA}`);
  const payload: string[] = [];
  for (let c = 0; c < TDD_ECC_CODEWORDS; c++) {
    const base = c * 12;
    const ds: number[] = [];
    for (let s = 0; s < RS9_K; s++) ds.push(pairToSymbol(data[base + 2 * s], data[base + 2 * s + 1]));
    const code = encodeRs9(ds); // 8 symbols
    for (const sym of code) payload.push(...symbolToPair(sym));
  }
  if (payload.length !== TDD_ECC_PAYLOAD) throw new Error("载荷长度异常");
  const crc = crc16OfCells(payload);
  const crcTrits = [...toBalancedTernary(crc).padStart(TDD_ECC_CRC, "0").slice(-TDD_ECC_CRC)];
  return payload.concat(crcTrits);
}

export interface DecodedBlockEcc {
  data: string[];
  /** 被恢复的符号数 */
  correctedSymbols: number;
  /** CRC 是否通过；CRC 区有擦除时为 false（无法验证） */
  crcOk: boolean;
}

/**
 * 1024 块 trits（null=擦除）→ 数据 + 纠正计数 + CRC 状态。
 * 任一模码字不可恢复返回 null。
 */
export function decodeBlockEcc(block: (string | null)[]): DecodedBlockEcc | null {
  if (block.length !== TDD_ECC_BLOCK) throw new Error(`块长度必须为 ${TDD_ECC_BLOCK}`);
  const payload = block.slice(0, TDD_ECC_PAYLOAD);
  const corrected: string[] = [];
  const payloadFixed: string[] = [];
  let correctedSymbols = 0;

  for (let c = 0; c < TDD_ECC_CODEWORDS; c++) {
    const code: (number | null)[] = [];
    for (let s = 0; s < RS9_N; s++) {
      const a = payload[c * 16 + 2 * s];
      const b = payload[c * 16 + 2 * s + 1];
      if (a === null || b === null) { code.push(null); correctedSymbols++; }
      else code.push(pairToSymbol(a, b));
    }
    const fixed = decodeRs9(code);
    if (!fixed) return null;
    for (let s = 0; s < RS9_N; s++) payloadFixed.push(...symbolToPair(fixed[s]));
    for (let s = 0; s < RS9_K; s++) corrected.push(...symbolToPair(fixed[s]));
  }
  if (corrected.length !== TDD_ECC_DATA) throw new Error("数据长度异常");

  // CRC：任意 CRC trit 擦除 → 无法验证
  const crcCells = block.slice(TDD_ECC_PAYLOAD);
  let crcOk = false;
  if (crcCells.every((x) => x !== null)) {
    const stored = fromBalancedTernary((crcCells as string[]).join(""));
    crcOk = stored === crc16OfCells(payloadFixed);
  }
  return { data: corrected, correctedSymbols, crcOk };
}