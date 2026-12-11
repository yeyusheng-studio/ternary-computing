/** verify199 —— 桌面 v4：第四窗口 D（FILES 文件浏览器）核心语义
 *
 *  - 四窗口布局：winD @1,750,000（与 C/池顶无冲突），winDTable @1_642_056
 *  - windows() 四项带 focused；焦点/置顶对 D 同样生效
 *  - writeWin/winPixel/drawText 对 D 工作
 */
import {
  buildDesktop1080, DW, DH, WW, WH, DESK1080,
} from "./dist/core/ternaryDesktop1080.js";
import { rgbaToRgb27 } from "./dist/core/ternaryDesktop1080.js";

let pass = 0, fail = 0;
function ok(c, n, d = "") { if (c) { pass++; console.log(`  ✅ ${n}${d ? " —— " + d : ""}`); } else { fail++; console.log(`  ❌ ${n}${d ? " —— " + d : ""}`); } }

console.log("=== verify199 · 桌面 v4（窗口 D / FILES） ===\n");

const desk = buildDesktop1080();
const WHITE = rgbaToRgb27(255, 255, 255);
const RED = rgbaToRgb27(255, 40, 40);

console.log("--- A. 四窗口布局 ---");
const wins = desk.windows();
ok(wins.length === 5, "五个窗口", wins.map(w => w.id).join(" "));
ok(DESK1080.winD > DESK1080.winC + WW * WH, "D 显存在 C 之后不冲突",
  `D@${DESK1080.winD.toLocaleString()} > C末@${(DESK1080.winC + WW * WH).toLocaleString()}`);
ok(DESK1080.winD + WW * WH <= DESK1080.total, "D 显存不越池顶");
ok(wins[3].id === "D" && wins[3].visible && wins[3].x === 368, "窗口 D 默认可见 @368,640");
ok(desk.getFocused() === "A" && wins[0].focused, "默认焦点 A 不变");

console.log("\n--- B. D 显存与合成 ---");
desk.writeWin("D", new Int16Array(WW * WH).fill(WHITE));
let fb = desk.composite();
const dWin = desk.windows()[3];
ok(fb[(dWin.y + 128) * DW + (dWin.x + 128)] === WHITE, "窗口 D 合成可见（中心白）");
desk.setWinVisible("D", false);
fb = desk.composite();
ok(fb[(dWin.y + 128) * DW + (dWin.x + 128)] !== WHITE, "D 隐藏后消失");
desk.setWinVisible("D", true);

console.log("\n--- C. 焦点对 D 生效 ---");
desk.setFocused("D");
ok(desk.getFocused() === "D" && desk.windows()[3].focused, "setFocused D");
// D 与 A 重叠：聚焦 D → D 置顶
desk.setWinPos("A", 368, 640);
desk.writeWin("A", new Int16Array(WW * WH).fill(RED));
fb = desk.composite();
ok(fb[(dWin.y + 128) * DW + (dWin.x + 128)] === WHITE, "聚焦 D → 重叠区 D 置顶（白胜红）");
desk.setFocused("A");
fb = desk.composite();
ok(fb[(dWin.y + 128) * DW + (dWin.x + 128)] === RED, "焦点切 A → A 置顶（红胜白）");
desk.setWinPos("A", 176, 128);

console.log("\n--- D. drawText 对 D ---");
desk.writeWin("D", new Int16Array(WW * WH));
desk.drawText("D", 10, 20, "FILES", WHITE);
// F 字形：101/100/110/100/100
const px = (x, y) => desk.pool.readValueAt(DESK1080.winD + (y + 20) * WW + (x + 10)) === WHITE;
ok(px(0, 0) && px(1, 0) && px(2, 0) && !px(0, 1) === false && px(0, 1) && !px(1, 1), "F 字形行 0/1");
ok(px(0, 2) && px(1, 2) && !px(2, 2), "F 行 2 = 110");
ok(px(0, 4) && !px(1, 4) && !px(2, 4), "F 行 4 = 100");

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log(`  桌面 v4：四窗口（SYS/PAD/TERM/FILES）——文件浏览器窗口就位`);
if (fail > 0) process.exit(1);
