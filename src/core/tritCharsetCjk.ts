/**
 * TritCharsetCJK —— 三进制字符集（ASCII + Unicode BMP 通用）
 *
 * 目标：任何 Unicode BMP 文本（中文/英文/数字/标点/数学符号/希腊字母）
 * 无损编码，round-trip 100%。
 *
 * 设计（前缀区分）：
 * - 前缀 `0` + 5 trit = ASCII（0x20..0x7E，95 可打印 ASCII，紧凑常用区）
 * - 前缀 `1` + 11 trit = 任意 BMP 字符（0x0000..0xFFFF，65536 个）
 *   11 trit 容量 3^11 = 177147 ≥ 65536 ✓
 *
 * 覆盖：汉字（0x4E00-0x9FFF）、全角标点（0xFF00-0xFFEF）、
 * 中文标点（0x3000-0x303F）、数学符号（π × → ≈ ⌈⌉ 等）、希腊字母等。
 *
 * 成本：
 * - ASCII 1 字符 = 6 trit（≈ 9.51 bit）
 * - 其他 BMP 1 字符 = 12 trit（≈ 19 bit）
 *
 * 前缀设计呼应 0/1 哲学：0=ASCII（低密度，常用），1=BMP（通用全量）。
 */

import { charToTrits as asciiCharToTrits, tritsToChar as asciiTritsToChar } from "./tritCharsetFull.js";

const ASCII_TRITS = 5;
const BMP_TRITS = 11;

function toBase3(n: number, width: number): string {
  let s = "";
  for (let i = width - 1; i >= 0; i--) {
    const p = 3 ** i;
    const d = Math.floor(n / p);
    n -= d * p;
    s += String(d);
  }
  return s;
}

function fromBase3(s: string): number {
  let n = 0;
  for (const ch of s) {
    const d = ch === "0" ? 0 : ch === "1" ? 1 : ch === "2" ? 2 : NaN;
    if (isNaN(d)) throw new Error(`非法三进制位: "${ch}"`);
    n = n * 3 + d;
  }
  return n;
}

/** 字符 → trit 串（ASCII: `0`+5trit；BMP: `1`+11trit） */
export function charToTrits(ch: string): string {
  if (ch.length !== 1) throw new Error(`需单字符: "${ch}"`);
  const code = ch.codePointAt(0)!;
  if (code >= 32 && code <= 126) {
    return "0" + asciiCharToTrits(ch); // ASCII 紧凑路径
  }
  if (code <= 0xffff) {
    return "1" + toBase3(code, BMP_TRITS); // BMP 通用路径
  }
  throw new Error(`字符集外（非 BMP）: "${ch}"（code=${code.toString(16)}）`);
}

/** trit 串 → 字符 */
export function tritsToChar(trits: string): string {
  if (trits.length === 0) throw new Error("空串");
  const prefix = trits[0];
  if (prefix === "0") {
    if (trits.length !== 1 + ASCII_TRITS) throw new Error(`ASCII 需 ${1 + ASCII_TRITS} trit，得到 ${trits.length}`);
    return asciiTritsToChar(trits.slice(1));
  }
  if (prefix === "1") {
    if (trits.length !== 1 + BMP_TRITS) throw new Error(`BMP 需 ${1 + BMP_TRITS} trit，得到 ${trits.length}`);
    const code = fromBase3(trits.slice(1));
    return String.fromCodePoint(code);
  }
  throw new Error(`非法前缀: "${prefix}"`);
}

/** 文本 → trit 串 */
export function textToTrits(text: string): string {
  let out = "";
  for (const ch of text) out += charToTrits(ch);
  return out;
}

/** trit 串 → 文本（前缀变长解码） */
export function tritsToText(trits: string): string {
  let out = "";
  let i = 0;
  while (i < trits.length) {
    const prefix = trits[i];
    const len = prefix === "0" ? 1 + ASCII_TRITS : prefix === "1" ? 1 + BMP_TRITS : -1;
    if (len === -1) throw new Error(`非法前缀: "${prefix}" at ${i}`);
    if (i + len > trits.length) throw new Error(`trit 串截断 at ${i}`);
    out += tritsToChar(trits.slice(i, i + len));
    i += len;
  }
  return out;
}

/** round-trip */
export function roundTrip(text: string): { ok: boolean; restored: string } {
  const restored = tritsToText(textToTrits(text));
  return { ok: restored === text, restored };
}
