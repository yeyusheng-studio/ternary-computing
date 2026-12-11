/**
 * TritVisual —— 三进制可视化核心（三进制自己的视觉）
 *
 * 让 trit 流以三进制自己的样子被看见：trit → 三态色块。
 *
 * 色块语义（呼应三态场视觉）：
 * - 0（T/0） = 暗/透明（不参与）—— 深灰
 * - 1       = 正（参与）        —— 绿
 * - 2       = 负（翻转）        —— 红
 *
 * 说明：trit 流用 0/1/2 表示（字符集编码层）；平衡三进制算术里 T=-1，
 * 这里可视化映射：0=暗 1=绿 2=红（2 表示负位）。
 */

export interface TritBlock {
  trit: number; // 0/1/2
  color: string;
  label: string;
}

/** trit 字符 → 色块（纯函数，canvas 无关） */
export function tritToBlock(ch: string): TritBlock {
  switch (ch) {
    case "0": return { trit: 0, color: "#1f2937", label: "0·暗/不参与" };
    case "1": return { trit: 1, color: "#22c55e", label: "1·正/参与" };
    case "2": return { trit: 2, color: "#ef4444", label: "2·负/翻转" };
    default: throw new Error(`非法 trit: "${ch}"`);
  }
}

/** trit 流 → 色块矩阵（rows 行，每行 cols 个；默认每字符一行） */
export function tritsToBlocks(
  trits: string,
  cols?: number
): { rows: TritBlock[][]; cols: number } {
  const clean = trits.replace(/[^012]/g, "");
  const c = cols ?? clean.length;
  const rows: TritBlock[][] = [];
  for (let i = 0; i < clean.length; i += c) {
    const row: TritBlock[] = [];
    for (let j = 0; j < c; j++) {
      const ch = clean[i + j];
      row.push(ch !== undefined ? tritToBlock(ch) : { trit: 0, color: "#111827", label: "·" });
    }
    rows.push(row);
  }
  return { rows, cols: c };
}

/** 文本 → 色块矩阵（用字符集编码后渲染，每字符一行） */
export function textToBlocks(
  text: string,
  encoder: (ch: string) => string
): { rows: TritBlock[][]; cols: number } {
  const rows: TritBlock[][] = [];
  for (const ch of text) {
    try {
      const t = encoder(ch);
      const blocks = [...t].map(tritToBlock);
      rows.push(blocks);
    } catch { /* 跳过字符集外 */ }
  }
  const cols = rows.length > 0 ? rows[0].length : 0;
  return { rows, cols };
}

/** 统计三态分布 */
export function tritStats(trits: string): { zeros: number; ones: number; twos: number; total: number } {
  const clean = trits.replace(/[^012]/g, "");
  let zeros = 0, ones = 0, twos = 0;
  for (const ch of clean) {
    if (ch === "0") zeros++;
    else if (ch === "1") ones++;
    else twos++;
  }
  return { zeros, ones, twos, total: clean.length };
}
