/**
 * TritCharset —— 三进制字符集（方向D：文字→三态模式 的转换层）
 *
 * 明明提出："给 26 个字母定义三进制"。
 * 设计：
 * - 27 个符号（26 字母 + 空格）= 正好 3 trit（3³ = 27）
 * - 映射用普通三进制位 {0,1,2}（字符编码层，与平衡算术层分离）
 * - 空格 = 000（0 是"空"，呼应 0=不参与哲学）
 * - A=001 ... Z=1102 → 用 3 位三进制整数 0..26
 *
 * 编码表（十进制 → 三进制 3 位）：
 *   0=空格 000
 *   1=A 001    2=B 002    3=C 010    4=D 011    5=E 012
 *   6=F 020    7=G 021    8=H 022    9=I 100   10=J 101
 *   11=K 102  12=L 110  13=M 111  14=N 112  15=O 120
 *   16=P 121  17=Q 122  18=R 200  19=S 201  20=T 202
 *   21=U 210  22=V 211  23=W 212  24=X 220  25=Y 221
 *   26=Z 222
 */

const CHARS = " ABCDEFGHIJKLMNOPQRSTUVWXYZ"; // 27 chars, index 0..26

/** 字符 → 索引（供 one-hot 编码复用） */
export const CHARS_IDX: Record<string, number> = Object.fromEntries(
  [...CHARS].map((c, i) => [c, i])
);

/** 十进制 0..26 → 3 位三进制串（0/1/2） */
function toBase3(n: number): string {
  if (n < 0 || n > 26) throw new Error(`越界: ${n}（需 0..26）`);
  const d0 = Math.floor(n / 9);       // 27 位
  const d1 = Math.floor((n % 9) / 3); // 9 位
  const d2 = n % 3;                   // 3 位
  return String(d0) + String(d1) + String(d2);
}

/** 3 位三进制串（0/1/2）→ 十进制 0..26 */
function fromBase3(s: string): number {
  if (s.length !== 3) throw new Error(`需要 3 位三进制，得到: "${s}"`);
  let n = 0;
  for (const ch of s) {
    const d = ch === "0" ? 0 : ch === "1" ? 1 : ch === "2" ? 2 : NaN;
    if (isNaN(d)) throw new Error(`非法三进制位: "${ch}"`);
    n = n * 3 + d;
  }
  return n;
}

/** 字符 → 3 trit 串 */
export function charToTrits(ch: string): string {
  const idx = CHARS.indexOf(ch.toUpperCase());
  if (idx === -1) throw new Error(`字符集外: "${ch}"（仅支持 A-Z 和空格）`);
  return toBase3(idx);
}

/** 3 trit 串 → 字符 */
export function tritsToChar(trits: string): string {
  return CHARS[fromBase3(trits)];
}

/** 文本 → trit 串（每字符 3 trit，拼接） */
export function textToTrits(text: string): string {
  let out = "";
  for (const ch of text) out += charToTrits(ch);
  return out;
}

/** trit 串 → 文本（每 3 trit 一字符） */
export function tritsToText(trits: string): string {
  if (trits.length % 3 !== 0) throw new Error(`trit 串长度须为 3 的倍数，得到 ${trits.length}`);
  let out = "";
  for (let i = 0; i < trits.length; i += 3) {
    out += tritsToChar(trits.slice(i, i + 3));
  }
  return out;
}

/** round-trip 检查 */
export function roundTrip(text: string): { ok: boolean; restored: string } {
  const restored = tritsToText(textToTrits(text));
  return { ok: restored === text.toUpperCase(), restored };
}
