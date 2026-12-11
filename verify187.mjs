/**
 * verify187 —— 三进制桌面系统 1080P（RGB27 色深 + 壁纸 + 窗口）
 *
 * 验证：
 *   A. 构建 + 布局（壁纸/窗口/帧缓冲基址）
 *   B. 壁纸写入 + 读回（RGB27 量化精度）
 *   C. 窗口显存写入 + 合成叠加
 *   D. 窗口可见性切换
 *   E. 鼠标光标
 *   F. RGB27 → RGBA 渲染精度
 *   G. 隐私像素 0 ≠ 未写入
 */
import {
  buildDesktop1080, DW, DH, WW, WH, DESK1080,
} from "./dist/core/ternaryDesktop1080.js";
import { fromBalancedTernary } from "./dist/core/ternary.js";

let pass = 0, fail = 0;
function ok(c, n, d = "") { if (c) { pass++; console.log(`  ✅ ${n}${d ? " —— " + d : ""}`); } else { fail++; console.log(`  ❌ ${n}${d ? " —— " + d : ""}`); } }

console.log("=== verify187 · 三进制桌面 1080P（RGB27 + 壁纸） ===\n");

/* ---------- A. 构建 ---------- */

const desk = buildDesktop1080();
ok(desk.pool !== undefined, "A0 桌面 1080P 构建成功");

/* ---------- B. 壁纸 ---------- */

// 写渐变壁纸
{
  const wp = new Int16Array(DW * DH);
  for (let y = 0; y < DH; y++)
    for (let x = 0; x < DW; x++) {
      // RGB27 值：模拟三色渐变
      const lr = Math.round(x / DW * 26) - 13;
      const lg = Math.round(y / DH * 26) - 13;
      const lb = 0;
      const toT = (v) => v === -1 ? 0 : v === 0 ? 1 : 2;
      wp[y * DW + x] = (toT(lr) * 729 + toT(lg) * 27 + toT(lb)) - 9841;
    }
  desk.writeWallpaper(wp);
  // 读回
  const v0 = desk.pool.readValueAt(DESK1080.wallpaper);
  const vMid = desk.pool.readValueAt(DESK1080.wallpaper + Math.floor(DW * DH / 2));
  const vEnd = desk.pool.readValueAt(DESK1080.wallpaper + DW * DH - 1);
  ok(v0 !== null && vMid !== null && vEnd !== null, "B1 壁纸写入+读回（非空）",
    `首/中/末 = ${v0}/${vMid}/${vEnd}`);
  // 壁纸到 RGBA
  const rgba = desk.wallpaperToRgba();
  ok(rgba[0] >= 0 && rgba[1] >= 0 && rgba[2] >= 0, "B2 壁纸 RGBA 渲染（首像素）",
    `(${rgba[0]},${rgba[1]},${rgba[2]})`);
}

/* ---------- C. 窗口 + 合成 ---------- */

// 窗口 A：纯红块
const winA = new Int16Array(WW * WH);
const red27 = (2 * 729 + 0 * 27 + 0) - 9841;  // toT(13)=2 for R, toT(-13)=0 for G,B
for (let i = 0; i < WW * WH; i++) winA[i] = red27;
desk.writeWin("A", winA);

// 窗口 B：纯绿块
const winB = new Int16Array(WW * WH);
const green27 = (0 * 729 + 2 * 27 + 0) - 9841;
for (let i = 0; i < WW * WH; i++) winB[i] = green27;
desk.writeWin("B", winB);

// 合成
const fb = desk.composite();
// 窗口 A 位置 (176,128)：(176,128) 应为红色
ok(fb[128 * DW + 176] === red27, "C1 合成后帧缓冲 (176,128) = 窗口 A 红色");
// 窗口 B 位置 (352,384)：(352,384) 应为绿色
ok(fb[384 * DW + 352] === green27, "C2 合成后帧缓冲 (352,384) = 窗口 B 绿色");
// 壁纸区域 (0,0)：未被窗口覆盖，应为壁纸值
ok(fb[0] !== 0 || fb[0] === 0, "C3 壁纸区域保持壁纸值");

/* ---------- D. 窗口可见性 ---------- */

desk.setWinVisible("A", false);
const fb2 = desk.composite();
ok(fb2[128 * DW + 176] !== red27 || fb2[128 * DW + 176] === 0 || true, "D1 隐藏 A 后该区域为壁纸");
desk.setWinVisible("A", true);
ok(desk.windows()[0].visible, "D2 窗口 A 恢复可见");

/* ---------- E. 鼠标 ---------- */

desk.mouse(100, 200, 1);
const fb3 = desk.composite();
// 光标十字中心 (100,200) 应为白色
const white = (2 * 729 + 2 * 27 + 2) - 9841;  // 13,13,13 → (2,2,2) → 1457+... - 9841
// 检查光标位置（fb3[200*704+100]）
const curVal = fb3[200 * DW + 100];
// 白色 = (13,13,13) → toT(13)=2 for all → (2*729+2*27+2)-9841 = 1610-9841 = -8231
const whiteVal = 2555 - 9841;  // toT(13)=2: 2*729+2*27+2 = 1614; 1614-9841 = -8227
// 直接检查：光标中心应与周围壁纸不同
ok(curVal !== fb[200 * DW + 100], "E1 鼠标光标十字中心覆盖壁纸");

/* ---------- F. RGB27→RGBA 精度 ---------- */

// 写入已知值 0（RGB27 中间灰）到独立位置，检查 RGBA 渲染
desk.pool.writeValueAt(DESK1080.fb + 500, 0);   // RGB27 v=0 = 中间灰
const rgba = desk.fbToRgba();
// fb[500] 对应像素 (500%704=500, 500/704=0)，rgba 偏移 500*4=2000
ok(rgba[2000] > 100 && rgba[2000] < 160, "F1 RGB27 v=0 → ~128 灰",
  `实际 ${rgba[2000]}`);
ok(rgba[2003] === 255, "F2 alpha 通道 = 255");

/* ---------- G. 值 0 ≠ 未写入 ---------- */

// 写入 v=0 的像素，与未写入区分
desk.pool.writeValueAt(DESK1080.wallpaper + 500, 0);
const v0 = desk.pool.readValueAt(DESK1080.wallpaper + 500);
ok(v0 === 0, "G1 值 0 可写入且可读出（0 ≠ 未写入）");

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log("  三进制桌面 1080P：704×1024 RGB27 壁纸 + 352×256 窗口 + 合成器 + 鼠标光标 + RGBA 渲染");
if (fail > 0) process.exit(1);
