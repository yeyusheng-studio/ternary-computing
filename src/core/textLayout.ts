/**
 * TextLayout —— 混合字符集的文本版式（位图字体 + 光栅字形混排）
 *
 * 背景（第 118 场）：桌面文字窗口有两套字形来源——
 *   · 3×5 位图字体：步进 4px，行高 8px
 *   · 光栅字形（CJK 等）：14×14，步进 15px
 * 若沿用固定 8px 行距，中文行会互相压住。本模块按**行内容自适应行距**：
 * 含宽字符的行用 15px，纯位图行仍用 8px（旧版式不变）。
 *
 * 纯函数、无环境依赖，可在 Node 侧验证（verify205）。
 */

export const BITMAP_ADVANCE = 4;    // 3×5 位图字符步进
export const WIDE_ADVANCE = 15;     // 光栅字形 14px + 1px 间距
export const LINE_SHORT = 8;        // 纯位图行高
export const LINE_TALL = 15;        // 含宽字符行高

export interface LineBox {
  text: string;    // 截断后的可见文本
  y: number;       // 行顶 y
  h: number;       // 行高
  wide: boolean;   // 是否含宽字符
}

/** 宽字符判定：基本字符集（0x20–0x7E）之外一律按宽字形处理 */
export function isWideChar(ch: string): boolean {
  const c = ch.codePointAt(0) ?? 0;
  return c > 126;
}

/** 单字符显示步进 */
export function charAdvance(ch: string): number {
  return isWideChar(ch) ? WIDE_ADVANCE : BITMAP_ADVANCE;
}

/** 整行显示宽度（像素） */
export function lineWidth(s: string): number {
  let w = 0;
  for (const ch of s) w += charAdvance(ch);
  return w;
}

/** 行内是否含宽字符 */
export function lineHasWide(s: string): boolean {
  for (const ch of s) if (isWideChar(ch)) return true;
  return false;
}

/** 按可用宽度截断（按字符粒度，不切断字形） */
export function fitLine(s: string, maxPx: number): string {
  let w = 0;
  const out: string[] = [];
  for (const ch of s) {
    const a = charAdvance(ch);
    if (w + a > maxPx) break;
    w += a;
    out.push(ch);
  }
  return out.join("");
}

/** 光标在行内的 x 位移（相对行首） */
export function cursorX(line: string, col: number): number {
  let x = 0;
  const n = Math.min(col, line.length);
  for (let i = 0; i < n; i++) x += charAdvance(line[i]);
  return x;
}

/**
 * 计算可见行的版式。
 * @param lines   全部逻辑行
 * @param startY  首行行顶 y
 * @param maxCount 最多可见行数（取尾部）
 * @param maxPx   可用宽度（用于截断）
 */
export function layoutLines(
  lines: string[],
  startY: number,
  maxCount: number,
  maxPx: number,
): { boxes: LineBox[]; base: number; totalHeight: number } {
  const base = Math.max(0, lines.length - maxCount);
  const visible = lines.slice(base);
  const boxes: LineBox[] = [];
  let y = startY;
  for (const raw of visible) {
    const text = fitLine(raw, maxPx);
    const wide = lineHasWide(text);
    const h = wide ? LINE_TALL : LINE_SHORT;
    boxes.push({ text, y, h, wide });
    y += h;
  }
  return { boxes, base, totalHeight: y - startY };
}

/** 光标所在行的盒子（越界返回 null） */
export function boxOfLine(
  layout: { boxes: LineBox[]; base: number },
  lineIndex: number,
): LineBox | null {
  const i = lineIndex - layout.base;
  if (i < 0 || i >= layout.boxes.length) return null;
  return layout.boxes[i];
}
