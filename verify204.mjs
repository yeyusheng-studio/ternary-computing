/** verify204 —— CJK 字形光栅化钩子：drawText 中文 → 光栅器 → 9-trit 显存（核心侧，无浏览器）
 *
 * 用假光栅器（确定性的星形图案）证明：FONT 外的字符经钩子渲染成 9-trit 像素
 * 贴入窗口显存，光标推进正确，透明位保留底色。
 */
import {
  buildDesktop1080, WW, WH, DESK1080, registerGlyphRasterizer,
} from "./dist/core/ternaryDesktop1080.js";
import { rgbaToRgb27 } from "./dist/core/ternaryDesktop1080.js";

let pass = 0, fail = 0;
function ok(c, n, d = "") { if (c) { pass++; console.log(`  ✅ ${n}${d ? " —— " + d : ""}`); } else { fail++; console.log(`  ❌ ${n}${d ? " —— " + d : ""}`); } }

console.log("=== verify204 · CJK 字形光栅化钩子 ===\n");

const desk = buildDesktop1080();
const WHITE = rgbaToRgb27(255, 255, 255);
const RED = rgbaToRgb27(255, 40, 40);
desk.writeWin("E", new Int16Array(WW * WH));

/* 假光栅器：字符 → 5×5 十字（确定性，中心红点） */
let calls = 0;
registerGlyphRasterizer((ch) => {
  calls++;
  const w = 5, h = 5;
  const pixels = new Int16Array(w * h);
  for (let d = -2; d <= 2; d++) {
    pixels[(2) * w + (2 + d)] = WHITE;
    pixels[(2 + d) * w + 2] = WHITE;
  }
  pixels[2 * w + 2] = RED;
  void ch;
  return { w, h, pixels };
});

desk.drawText("E", 10, 20, "星", WHITE);
const px = (x, y) => desk.pool.readValueAt(DESK1080.winE + (y + 20) * WW + (x + 10)) === WHITE;
const red = (x, y) => desk.pool.readValueAt(DESK1080.winE + (y + 20) * WW + (x + 10)) === RED;
ok(calls === 1, "光栅器被调用（FONT 外字符触发）");
ok(px(2, 0) && px(2, 4) && px(0, 2) && px(4, 2), "十字臂白色像素落显存");
ok(red(2, 2), "中心红色像素落显存");
ok(!px(0, 0), "角透明位保留底色");

/* 连续推进：星火 → 第二个字形起始 x = 10 + (5+1) */
desk.drawText("E", 10, 40, "星火", WHITE);
const px2 = (x, y) => desk.pool.readValueAt(DESK1080.winE + (y + 40) * WW + (x + 10)) === WHITE;
ok(px2(0, 2) && px2(6, 2), "第二字形起始 = 第一字形宽+1（x+6）");

/* FONT 内字符不受钩子影响 */
desk.writeWin("E", new Int16Array(WW * WH));
desk.drawText("E", 10, 20, "A", WHITE);
const aPx = desk.pool.readValueAt(DESK1080.winE + (20 + 2) * WW + (10 + 2)) === WHITE;
ok(aPx, "FONT 内字符仍走位图路径");

/* 可打印 ASCII 全表必须走位图路径（第 118 场教训）：
   缺字形会被误当宽字符送进光栅器 → 14px 高字形压住下一行。
   小写经 toUpperCase 归一，此表只验可打印 ASCII。 */
const beforeCalls = calls;
let missing = "";
for (let c = 32; c <= 126; c++) {
  const ch = String.fromCharCode(c);
  const n = calls;
  desk.drawText("E", 10, 60, ch, WHITE);
  if (calls !== n) missing += (ch === " " ? "␠" : ch);
}
ok(calls === beforeCalls, "可打印 ASCII 全部走位图路径（无光栅调用）", missing ? "漏字: " + missing : "95/95");
console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log(`  中文上屏链路：钩子（核心环境无关）+ 浏览器光栅器（canvas→量化→9-trit）`);
if (fail > 0) process.exit(1);
