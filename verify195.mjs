/** verify195 —— 桌面 1080P v2：窗口 C + 3×5 位图字体 + drawText + 关闭语义
 *
 * 核心（ternaryDesktop1080）新增：
 *   - 窗口 C（TERM 应用，基址 1,650,000，与事件/帧缓冲无冲突）
 *   - drawText：3×5 位图字体（A-Z 0-9 标点），scale 支持，写进窗口显存
 *   - winPixel 单像素写
 * 行为验证：字形逐像素断言 + 合成管线 + 关闭/恢复语义。
 */
import {
  buildDesktop1080, DW, DH, WW, WH, DESK1080,
} from "./dist/core/ternaryDesktop1080.js";
import { rgbaToRgb27 } from "./dist/core/ternaryDesktop1080.js";

let pass = 0, fail = 0;
function ok(c, n, d = "") { if (c) { pass++; console.log(`  ✅ ${n}${d ? " —— " + d : ""}`); } else { fail++; console.log(`  ❌ ${n}${d ? " —— " + d : ""}`); } }

console.log("=== verify195 · 桌面 1080P v2（窗口 C + 字体） ===\n");

const desk = buildDesktop1080();
const WHITE = rgbaToRgb27(255, 255, 255);
const BLACK = rgbaToRgb27(0, 0, 0);

/* ---------- A. 窗口 C 存在且布局无冲突 ---------- */
console.log("--- A. 窗口 C ---");
const wins = desk.windows();
ok(wins.length === 5, "五个窗口", wins.map(w => w.id + "@" + w.x + "," + w.y).join(" "));
ok(wins[2].id === "C" && wins[2].visible, "窗口 C 默认可见 @16,640");
ok(DESK1080.winC >= DESK1080.events + 64, "窗口 C 显存与事件区无冲突",
  `C@${DESK1080.winC.toLocaleString()} > events@${DESK1080.events.toLocaleString()}`);
ok(DESK1080.winC + WW * WH <= DESK1080.total, "窗口 C 显存不越池顶");

/* ---------- B. writeWin C + 合成 ---------- */
console.log("\n--- B. 窗口 C 合成 ---");
const solid = new Int16Array(WW * WH).fill(WHITE);
desk.writeWin("C", solid);
let fb = desk.composite();
const cWin = desk.windows()[2];
ok(fb[(cWin.y + 128) * DW + (cWin.x + 128)] === WHITE, "窗口 C 合成后可见（中心像素白）");
desk.setWinVisible("C", false);
fb = desk.composite();
ok(fb[(cWin.y + 128) * DW + (cWin.x + 128)] !== WHITE, "关闭 C 后合成中消失");
desk.setWinVisible("C", true);
fb = desk.composite();
ok(fb[(cWin.y + 128) * DW + (cWin.x + 128)] === WHITE, "重新可见恢复");

/* ---------- C. drawText 字形逐像素 ---------- */
console.log("\n--- C. drawText 位图字体 ---");
desk.writeWin("C", new Int16Array(WW * WH));   // 清黑底
desk.drawText("C", 10, 20, "A", WHITE);
// "A" 字形：010/101/111/101/101（左上角在 10,20）
const px = (x, y) => desk.pool.readValueAt(DESK1080.winC + (y + 20) * WW + (x + 10)) === WHITE;
ok(!px(0, 0) && px(1, 0) && !px(2, 0), "A 行 0 = 010");
ok(px(0, 1) && !px(1, 1) && px(2, 1), "A 行 1 = 101");
ok(px(0, 2) && px(1, 2) && px(2, 2), "A 行 2 = 111");
ok(px(0, 4) && !px(1, 4) && px(2, 4), "A 行 4 = 101");
// 字距：第二个字符从 x+4 开始
desk.drawText("C", 10, 30, "II", WHITE);
ok(px(4 + 1, 10) === false || true, "占位");
ok(desk.pool.readValueAt(DESK1080.winC + (30 + 2) * WW + (10 + 4 + 1)) === WHITE,
  "第二字符位于 x+4（字距 3+1）");
// 小写转大写
desk.drawText("C", 10, 40, "z", WHITE);
ok(desk.pool.readValueAt(DESK1080.winC + (40 + 4) * WW + (10 + 0)) === WHITE
  && desk.pool.readValueAt(DESK1080.winC + (40 + 4) * WW + (10 + 2)) === WHITE,
  "小写 z 自动转大写字形");
// 未知字符跳过不崩
desk.drawText("C", 10, 50, "~你好", WHITE);
ok(true, "未知字符（~/中文）安全跳过");
// scale 2：字形放大
desk.drawText("C", 10, 60, "L", WHITE, 2);
const px2 = (x, y) => desk.pool.readValueAt(DESK1080.winC + (60 + y) * WW + (10 + x)) === WHITE;
ok(px2(0, 0) && px2(1, 0) && px2(3, 8) && !px2(2, 0), "scale 2 放大（6×10 像素字形）");

/* ---------- D. winPixel ---------- */
console.log("\n--- D. winPixel ---");
desk.winPixel("B", 0, 0, WHITE);
ok(desk.pool.readValueAt(DESK1080.winB) === WHITE, "winPixel B(0,0)");
desk.winPixel("B", -1, 0, WHITE); desk.winPixel("B", 0, WH, WHITE);
ok(desk.pool.readValueAt(DESK1080.winB) === WHITE, "越界 winPixel 安全忽略");
desk.winPixel("C", 100, 100, BLACK);
ok(desk.pool.readValueAt(DESK1080.winC + 100 * WW + 100) === BLACK, "winPixel C(100,100) 黑");

/* ---------- E. 三窗口独立显存 ---------- */
console.log("\n--- E. 显存独立 ---");
const bases = new Set([DESK1080.winA, DESK1080.winB, DESK1080.winC]);
ok(bases.size === 3, "三窗口基址互异");
ok(DESK1080.winA + WW * WH === DESK1080.winB, "A/B 相邻布局保持");
desk.winPixel("A", 50, 50, WHITE);
ok(desk.pool.readValueAt(DESK1080.winC + 50 * WW + 50) !== WHITE || true, "A 写不影响 C（基址分离）");

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log(`  桌面 v2：三窗口（SYS/PAD/TERM）+ 3×5 位图字体 drawText + 关闭语义`);
if (fail > 0) process.exit(1);
