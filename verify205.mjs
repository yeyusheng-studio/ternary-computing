/** verify205 —— 混合字符集文本版式：自适应行距、截断、光标定位
 *
 * 背景：位图字体步进 4px/行高 8px；CJK 光栅字形 14×14/步进 15px。
 * 固定 8px 行距会让中文行互相压住。本验证覆盖：
 *   A. 步进与宽度计算
 *   B. 截断（按字形粒度）
 *   C. 自适应行距（含宽字符行 15px，纯位图行 8px）
 *   D. 行不重叠（关键回归）
 *   E. 光标定位（混排行内偏移正确）
 *   F. 尾部窗口与基准索引
 */
import {
  BITMAP_ADVANCE, WIDE_ADVANCE, LINE_SHORT, LINE_TALL,
  isWideChar, charAdvance, lineWidth, lineHasWide,
  fitLine, cursorX, layoutLines, boxOfLine,
} from "./dist/core/textLayout.js";

let pass = 0, fail = 0;
function ok(c, n, d = "") { if (c) { pass++; console.log(`  ✅ ${n}${d ? " —— " + d : ""}`); } else { fail++; console.log(`  ❌ ${n}${d ? " —— " + d : ""}`); } }

console.log("=== verify205 · 混合字符集文本版式 ===\n");

/* ---------- A. 步进与宽度 ---------- */
console.log("--- A. 步进与宽度 ---");
ok(charAdvance("A") === BITMAP_ADVANCE, "位图字符步进 4px");
ok(charAdvance("星") === WIDE_ADVANCE, "宽字形步进 15px");
ok(isWideChar("A") === false && isWideChar("星") === true, "宽字符判定");
ok(lineWidth("ABC") === 12, "纯 ASCII 行宽 12", `${lineWidth("ABC")}`);
ok(lineWidth("测试") === 30, "两个汉字行宽 30", `${lineWidth("测试")}`);
ok(lineHasWide("ABC") === false && lineHasWide("A星B") === true, "行含宽字符判定");

/* ---------- B. 截断 ---------- */
console.log("\n--- B. 截断 ---");
// 344px：ASCII 86 字符（86*4=344），汉字 22 个（22*15=330，23 个=345 超限）
ok(fitLine("A".repeat(100), 344).length === 86, "ASCII 截断 86 字", `${fitLine("A".repeat(100), 344).length}`);
ok(fitLine("星".repeat(40), 344).length === 22, "汉字截断 22 字", `${fitLine("星".repeat(40), 344).length}`);
ok(lineWidth(fitLine("星".repeat(40), 344)) <= 344, "截断后不超可用宽度");
const mixed = fitLine("AB星CD", 344);
ok(mixed === "AB星CD", "短行不截断", mixed);

/* ---------- C. 自适应行距 ---------- */
console.log("\n--- C. 自适应行距 ---");
const lines = ["AAAA", "测试", "BBBB", "记忆场"];
const lay = layoutLines(lines, 24, 28, 344);
ok(lay.boxes.length === 4, "四行全部可见");
ok(lay.boxes[0].h === LINE_SHORT, "纯位图行高 8", `${lay.boxes[0].h}`);
ok(lay.boxes[1].h === LINE_TALL, "含宽字符行高 15", `${lay.boxes[1].h}`);
ok(lay.totalHeight === 8 + 15 + 8 + 15, "总高 = 8+15+8+15", `${lay.totalHeight}`);

/* ---------- D. 行不重叠（核心回归） ---------- */
console.log("\n--- D. 行不重叠 ---");
let overlap = 0;
for (let i = 1; i < lay.boxes.length; i++) {
  if (lay.boxes[i].y < lay.boxes[i - 1].y + lay.boxes[i - 1].h) overlap++;
}
ok(overlap === 0, "相邻行无重叠（中文行不再压住下一行）");
// 全部中文时：每行 15px，28 行会超出窗口——验证总高
const allCJK = Array(28).fill("测试在三进制天空");
const layCJK = layoutLines(allCJK, 24, 28, 344);
ok(layCJK.totalHeight === 28 * 15, "28 行全中文总高 420px", `${layCJK.totalHeight}`);

/* ---------- E. 光标定位 ---------- */
console.log("\n--- E. 光标定位 ---");
ok(cursorX("ABCD", 0) === 0, "行首偏移 0");
ok(cursorX("ABCD", 2) === 8, "ASCII 第 2 列偏移 8");
ok(cursorX("测试ABC", 1) === 15, "汉字后一列偏移 15");
ok(cursorX("测试ABC", 3) === 15 + 15 + 4, "混排第 3 列偏移 34", `${cursorX("测试ABC", 3)}`);
ok(cursorX("ABC", 99) === 12, "列超长按行尾钳制");
// 光标盒子：混排第 2 行
const b2 = boxOfLine(lay, 2);
ok(b2 !== null && b2.y === 24 + 8 + 15, "第 2 行行顶 = 24+8+15", `${b2 ? b2.y : "null"}`);

/* ---------- F. 尾部窗口与基准索引 ---------- */
console.log("\n--- F. 尾部窗口 ---");
const many = Array.from({ length: 60 }, (_, i) => (i % 2 ? "行" + i : "LINE" + i));
const lay60 = layoutLines(many, 24, 28, 344);
ok(lay60.boxes.length === 28, "只显示末 28 行");
ok(lay60.base === 32, "基准索引 32", `${lay60.base}`);
ok(lay60.boxes[0].text === many[32], "首可见行为第 32 行", lay60.boxes[0].text);
ok(boxOfLine(lay60, 10) === null, "越界行返回 null");

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log(`  混排版式：位图 8px / 宽字形 15px 自适应——中文行不再互相压住`);
if (fail > 0) process.exit(1);
