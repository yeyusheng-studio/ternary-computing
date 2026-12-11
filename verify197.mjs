/** verify197 —— 桌面 v3：窗口焦点 + 合成置顶
 *
 * 核心（ternaryDesktop1080）新增：
 *   - evFocus 池格（1_642_042）——焦点是三态池里的一个格，不是面板变量
 *   - composite 置顶：聚焦窗口最后贴入（重叠区聚焦者胜）
 *   - windows() 带 focused 旗标；setFocused/getFocused
 */
import {
  buildDesktop1080, DW, DH, WW, WH, DESK1080,
} from "./dist/core/ternaryDesktop1080.js";
import { rgbaToRgb27 } from "./dist/core/ternaryDesktop1080.js";

let pass = 0, fail = 0;
function ok(c, n, d = "") { if (c) { pass++; console.log(`  ✅ ${n}${d ? " —— " + d : ""}`); } else { fail++; console.log(`  ❌ ${n}${d ? " —— " + d : ""}`); } }

console.log("=== verify197 · 桌面 v3（窗口焦点 + 置顶） ===\n");

const desk = buildDesktop1080();
const RED = rgbaToRgb27(255, 40, 40);
const BLUE = rgbaToRgb27(40, 80, 255);

/* ---------- A. 焦点状态 ---------- */
console.log("--- A. 焦点状态 ---");
ok(desk.getFocused() === "A", "默认聚焦 A");
ok(desk.windows().every(w => w.focused === (w.id === "A")), "focused 旗标正确");
desk.setFocused("C");
ok(desk.getFocused() === "C" && desk.windows()[2].focused && !desk.windows()[0].focused,
  "setFocused C 生效");
desk.setFocused("B");
ok(desk.getFocused() === "B", "焦点切换 B");
desk.setFocused("A");
ok(desk.getFocused() === "A", "焦点切回 A");
ok(desk.pool.readValueAt(DESK1080.evFocus) === 0, "焦点住在池里（evFocus 格）");

/* ---------- B. 合成置顶 ---------- */
console.log("\n--- B. 合成置顶 ---");
// A 和 B 移到同一位置（完全重叠），看重叠区谁的颜色胜
desk.setWinPos("A", 100, 100);
desk.setWinPos("B", 100, 100);
desk.setWinVisible("A", true);
desk.setWinVisible("B", true);
desk.writeWin("A", new Int16Array(WW * WH).fill(RED));
desk.writeWin("B", new Int16Array(WW * WH).fill(BLUE));

desk.setFocused("A");
let fb = desk.composite();
ok(fb[(100 + 128) * DW + (100 + 128)] === RED, "聚焦 A → 重叠区红色（A 置顶）");

desk.setFocused("B");
fb = desk.composite();
ok(fb[(100 + 128) * DW + (100 + 128)] === BLUE, "聚焦 B → 重叠区蓝色（B 置顶）");

/* ---------- C. 焦点 + 可见性交互 ---------- */
console.log("\n--- C. 焦点 + 可见性 ---");
desk.setFocused("B");
desk.setWinVisible("B", false);        // 聚焦窗口被关闭
fb = desk.composite();
ok(fb[(100 + 128) * DW + (100 + 128)] === RED, "聚焦窗口隐藏 → 次序回落（A 显现）");
desk.setWinVisible("B", true);
fb = desk.composite();
ok(fb[(100 + 128) * DW + (100 + 128)] === BLUE, "重新可见 → 焦点窗口回到置顶");
desk.setFocused("A");
fb = desk.composite();
ok(fb[(100 + 128) * DW + (100 + 128)] === RED, "焦点切回 A → 红色");

/* ---------- D. 恢复布局 ---------- */
console.log("\n--- D. 布局恢复 ---");
desk.setWinPos("A", 176, 128);
desk.setWinPos("B", 352, 384);
fb = desk.composite();
ok(fb[(128 + 64) * DW + (176 + 64)] === RED, "窗口 A 恢复原位");
ok(fb[(384 + 64) * DW + (352 + 64)] === BLUE, "窗口 B 恢复原位");

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log(`  桌面 v3：焦点 = 池内一格（evFocus），合成时聚焦窗口置顶`);
if (fail > 0) process.exit(1);
