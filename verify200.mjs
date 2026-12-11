/** verify200 —— 桌面 v5：第五窗口 E（NOTE 编辑器）核心语义
 *
 *  - 五窗口布局：winE @1,850,000（与 D/池顶无冲突），winETable @1_642_072
 *  - 焦点/置顶/合成对 E 生效；drawText 对 E 工作
 */
import {
  buildDesktop1080, DW, WW, WH, DESK1080,
} from "./dist/core/ternaryDesktop1080.js";
import { rgbaToRgb27 } from "./dist/core/ternaryDesktop1080.js";

let pass = 0, fail = 0;
function ok(c, n, d = "") { if (c) { pass++; console.log(`  ✅ ${n}${d ? " —— " + d : ""}`); } else { fail++; console.log(`  ❌ ${n}${d ? " —— " + d : ""}`); } }

console.log("=== verify200 · 桌面 v5（窗口 E / NOTE） ===\n");

const desk = buildDesktop1080();
const WHITE = rgbaToRgb27(255, 255, 255);
const RED = rgbaToRgb27(255, 40, 40);

console.log("--- A. 五窗口布局 ---");
const wins = desk.windows();
ok(wins.length === 5, "五个窗口", wins.map(w => w.id).join(" "));
ok(DESK1080.winE > DESK1080.winD + WW * WH, "E 显存在 D 之后不冲突",
  `E@${DESK1080.winE.toLocaleString()} > D末@${(DESK1080.winD + WW * WH).toLocaleString()}`);
ok(DESK1080.winE + WW * WH <= DESK1080.total, "E 显存不越池顶");
ok(wins[4].id === "E" && wins[4].visible && wins[4].x === 16 && wins[4].y === 128, "窗口 E 默认可见 @16,128");

console.log("\n--- B. E 显存与合成 ---");
desk.writeWin("E", new Int16Array(WW * WH).fill(WHITE));
let fb = desk.composite();
const eWin = desk.windows()[4];
ok(fb[(eWin.y + 128) * DW + (eWin.x + 128)] === WHITE, "窗口 E 合成可见（中心白）");

console.log("\n--- C. 焦点对 E 生效 ---");
desk.setFocused("E");
ok(desk.getFocused() === "E" && desk.windows()[4].focused, "setFocused E");
// E 与 A 重叠：聚焦 E → E 置顶
desk.setWinPos("A", 16, 128);
desk.writeWin("A", new Int16Array(WW * WH).fill(RED));
fb = desk.composite();
ok(fb[(eWin.y + 128) * DW + (eWin.x + 128)] === WHITE, "聚焦 E → 重叠区 E 置顶（白胜红）");
desk.setFocused("A");
fb = desk.composite();
ok(fb[(eWin.y + 128) * DW + (eWin.x + 128)] === RED, "焦点切 A → A 置顶");
desk.setWinPos("A", 176, 128);
desk.setFocused("E");

console.log("\n--- D. drawText 对 E ---");
desk.writeWin("E", new Int16Array(WW * WH));
desk.drawText("E", 10, 20, "NOTE", WHITE);
// N 字形：110/101/101/101/101
const px = (x, y) => desk.pool.readValueAt(DESK1080.winE + (y + 20) * WW + (x + 10)) === WHITE;
ok(px(0, 0) && px(1, 0) && !px(2, 0), "N 行 0 = 110");
ok(px(0, 1) && !px(1, 1) && px(2, 1), "N 行 1 = 101");
ok(px(0, 4) && !px(1, 4) && px(2, 4), "N 行 4 = 101");

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log(`  桌面 v5：五窗口（SYS/PAD/TERM/FILES/NOTE）——文字编辑器窗口就位`);
if (fail > 0) process.exit(1);
