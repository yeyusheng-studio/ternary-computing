/**
 * TextToPattern —— 文字 → 三态模式转换器（方向D step1）
 *
 * 把文本转成三态场能处理的稀疏模式（-1/0/1）。
 *
 * 设计：每字符 one-hot 到 26 维（A-Z），空格 = 该块全 0（"0=不参与"）。
 * - 稀疏度 ≈ 1/26 ≈ 3.8%（极高稀疏 → 三态场容量优势区，P-C 已验证）
 * - 模式长度 N = 26 × 字符数
 * - 空格不激活任何位 = 真正的"不参与"（避免成为记忆公共项）
 *
 * 例："HI" → 26×2=52 维：H 在第 8 位，I 在第 9 位，其余 0
 */

export type Trit = -1 | 0 | 1;

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"; // 26 chars, index 0..25
const CHARSET_SIZE = 26;

/** 字母 → one-hot 索引（0..25） */
function charIdx(ch: string): number {
  const idx = ALPHABET.indexOf(ch.toUpperCase());
  if (idx === -1) throw new Error(`字符集外: "${ch}"（仅支持 A-Z 和空格）`);
  return idx;
}

/** 文本 → 三态模式（one-hot 稀疏；空格 = 全 0 块） */
export function textToPattern(text: string): Trit[] {
  const n = text.length;
  const pattern: Trit[] = new Array(n * CHARSET_SIZE).fill(0);
  for (let i = 0; i < n; i++) {
    const ch = text[i];
    if (ch === " ") continue; // 空格：全 0 块（0=不参与）
    const idx = charIdx(ch);
    pattern[i * CHARSET_SIZE + idx] = 1;
  }
  return pattern;
}

/** 三态模式 → 文本（one-hot 解码；全 0 块 = 空格） */
export function patternToText(pattern: Trit[]): string {
  const n = pattern.length / CHARSET_SIZE;
  if (n % 1 !== 0) throw new Error(`模式长度须为 26 的倍数，得到 ${pattern.length}`);
  let text = "";
  for (let i = 0; i < n; i++) {
    const block = pattern.slice(i * CHARSET_SIZE, (i + 1) * CHARSET_SIZE);
    let maxIdx = -1, maxVal = 0;
    for (let j = 0; j < CHARSET_SIZE; j++) {
      if (block[j] > maxVal) { maxVal = block[j]; maxIdx = j; }
    }
    text += maxIdx === -1 ? " " : ALPHABET[maxIdx];
  }
  return text;
}

/** round-trip */
export function roundTrip(text: string): { ok: boolean; restored: string } {
  const restored = patternToText(textToPattern(text));
  return { ok: restored === text.toUpperCase(), restored };
}
