/**
 * TritCharsetFull —— 三进制扩展字符集（全 ASCII）
 *
 * 目标：能正确编码/解码所有 ASCII 文本（大小写/数字/标点/空格），
 * 使测试语句 round-trip 100%。
 *
 * 设计：
 * - 95 个可打印 ASCII（32..126）+ 空格 = 96 个符号
 * - 96 < 3^5 = 243 → 5 trit 固定编码（普通三进制 0/1/2）
 * - 0..95 → 5 位三进制
 *
 * 与 tritCharset（A-Z 3 trit）的关系：
 * - tritCharset 保留（旧接口，verify32 依赖）
 * - tritCharsetFull 是新扩展（本任务产物）
 * - 记忆引擎（ternaryMemory）仍用旧 A-Z one-hot（维度约束）
 * - 本模块用于"完整文本编码"场景
 */

const CHARS = " ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~";
// 长度 96：空格 + 26*2 字母 + 10 数字 + 33 标点 = 1+52+10+33 = 96

export const CHARSET_FULL: Record<string, number> = Object.fromEntries(
  [...CHARS].map((c, i) => [c, i])
);
export const CHARSET_FULL_SIZE = CHARS.length;

/** 十进制 0..95 → 5 位三进制串（0/1/2） */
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

/** 5 位三进制串 → 十进制 */
function fromBase3(s: string): number {
  let n = 0;
  for (const ch of s) {
    const d = ch === "0" ? 0 : ch === "1" ? 1 : ch === "2" ? 2 : NaN;
    if (isNaN(d)) throw new Error(`非法三进制位: "${ch}"`);
    n = n * 3 + d;
  }
  return n;
}

/** 字符 → trit 串（5 trit） */
export function charToTrits(ch: string): string {
  const idx = CHARSET_FULL[ch];
  if (idx === undefined) throw new Error(`字符集外: "${ch}"`);
  return toBase3(idx, 5);
}

/** 5 trit → 字符 */
export function tritsToChar(trits: string): string {
  if (trits.length !== 5) throw new Error(`需要 5 位三进制，得到 "${trits}"`);
  return CHARS[tritsToIdx(trits)];
}

/** trit → 索引 */
export function tritsToIdx(trits: string): number {
  const idx = fromBase3(trits);
  if (idx >= CHARSET_FULL_SIZE) throw new Error(`越界: ${idx}`);
  return idx;
}

/** 文本 → trit 串（每字符 5 trit） */
export function textToTrits(text: string): string {
  let out = "";
  for (const ch of text) out += charToTrits(ch);
  return out;
}

/** trit 串 → 文本 */
export function tritsToText(trits: string): string {
  if (trits.length % 5 !== 0) throw new Error(`trit 串长度须为 5 的倍数，得到 ${trits.length}`);
  let out = "";
  for (let i = 0; i < trits.length; i += 5) {
    out += tritsToChar(trits.slice(i, i + 5));
  }
  return out;
}

/** round-trip */
export function roundTrip(text: string): { ok: boolean; restored: string } {
  const restored = tritsToText(textToTrits(text));
  return { ok: restored === text, restored };
}
