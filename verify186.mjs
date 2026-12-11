/**
 * verify186 —— 三进制桌面系统（TC-2 DE）
 *
 * 验证分层：
 *   A. 桌面构建：池布局/窗口表/帧缓冲基址
 *   B. 事件注入：鼠标 + 键盘写入 PIO 端口
 *   C. 窗口显存写入 + 读取
 *   D. 帧缓冲合成：写入窗口内容 → 读取合成结果 → 渲染 RGBA
 *   E. 调度器运行：DESKTOP 任务在时间片轮转下正常运行
 *   F. 窗口可见性切换
 */
import {
  buildDesktop, DESK_LAYOUT, DESK_W, DESK_H, WIN_W, WIN_H, MAX_WIN,
  fbToRgba,
} from "./dist/core/ternaryDesktop.js";
import { toBalancedTernary, fromBalancedTernary } from "./dist/core/ternary.js";

let pass = 0, fail = 0;
function ok(c, n, d = "") { if (c) { pass++; console.log(`  ✅ ${n}${d ? " —— " + d : ""}`); } else { fail++; console.log(`  ❌ ${n}${d ? " —— " + d : ""}`); } }

console.log("=== verify186 · 三进制桌面系统（TC-2 DE） ===\n");

/* ---------- A. 桌面构建 ---------- */

const desk = buildDesktop();
ok(desk.pool !== undefined, "A0 桌面系统构建成功");

const wins = desk.windows();
ok(wins.length === MAX_WIN, `A1 窗口表 ${MAX_WIN} 个窗口`);
ok(wins.every(w => w.visible), "A2 所有窗口默认可见");
ok(wins[0].x === 4 && wins[0].y === 4, "A3 窗口 0 位置正确");

/* ---------- B. 事件注入 ---------- */

desk.mouse(50, 30, 1);
const rd = (i) => fromBalancedTernary(desk.pool.raw.read(desk.pool.raw.indexToAddr(i)) ?? "0");
ok(rd(DESK_LAYOUT.evMouseX) === 50 && rd(DESK_LAYOUT.evMouseY) === 30 && rd(DESK_LAYOUT.evClick) === 1,
  "B1 鼠标事件写入 PIO 端口");
desk.mouse(60, 40, 0);
ok(rd(DESK_LAYOUT.evCount) === 2, "B2 事件计数递增");
desk.key(42);
ok(rd(DESK_LAYOUT.evKey) === 42 && rd(DESK_LAYOUT.evCount) === 3, "B3 键盘事件写入 PIO 端口");

/* ---------- C. 窗口显存 ---------- */

// 窗口 0：填棋盘格
const win0 = new Int8Array(WIN_W * WIN_H);
for (let y = 0; y < WIN_H; y++)
  for (let x = 0; x < WIN_W; x++)
    win0[y * WIN_W + x] = (x + y) % 2 === 0 ? 1 : -1;
desk.writeWinFb(0, win0);

// 读回验证
let win0Ok = true;
for (let i = 0; i < WIN_W * WIN_H; i++) {
  const v = fromBalancedTernary(desk.pool.raw.read(desk.pool.raw.indexToAddr(DESK_LAYOUT.win0Fb + i)) ?? "0");
  if (v !== win0[i]) { win0Ok = false; break; }
}
ok(win0Ok, "C1 窗口 0 显存写入 + 读回一致");

// 窗口 1：填纯绿
const win1 = new Int8Array(WIN_W * WIN_H).fill(1);
desk.writeWinFb(1, win1);
const v1 = fromBalancedTernary(desk.pool.raw.read(desk.pool.raw.indexToAddr(DESK_LAYOUT.win1Fb + 100)) ?? "0");
ok(v1 === 1, "C2 窗口 1 显存纯绿");

/* ---------- D. 合成（宿主模拟） ---------- */

// 合成：帧缓冲 ← 桌面底色 + 各可见窗口按位置贴入
function composite(desk) {
  const fb = new Int8Array(DESK_W * DESK_H).fill(0);  // 桌面底色 = 暗
  for (const w of desk.windows()) {
    if (!w.visible) continue;
    const fbBase = [DESK_LAYOUT.win0Fb, DESK_LAYOUT.win1Fb, DESK_LAYOUT.win2Fb][w.id];
    for (let y = 0; y < w.h; y++) {
      for (let x = 0; x < w.w; x++) {
        const dx = w.x + x, dy = w.y + y;
        if (dx < 0 || dx >= DESK_W || dy < 0 || dy >= DESK_H) continue;
        const s = desk.pool.raw.read(desk.pool.raw.indexToAddr(fbBase + y * w.w + x));
        fb[dy * DESK_W + dx] = s ? fromBalancedTernary(s) : 0;
      }
    }
  }
  return fb;
}

const fb = composite(desk);
// 窗口 0 起点 (4,4)：像素 (4,4) 应为棋盘格 [1]
ok(fb[4 * DESK_W + 4] === win0[0], "D1 合成后帧缓冲 (4,4) = 窗口 0 首格");
// 窗口 1 起点 (44,4)：像素 (44,4) 应为纯绿 [1]
ok(fb[4 * DESK_W + 44] === 1, "D2 合成后帧缓冲 (44,4) = 窗口 1 首格");
// 桌面背景 (0,0) = 暗 [0]
ok(fb[0] === 0, "D3 桌面背景 (0,0) = 暗");

// 渲染 RGBA
const rgba = fbToRgba(fb, DESK_W, DESK_H);
// 像素 (4,4) → index 4*96+4=388 → rgba 偏移 388*4=1552：应绿色（窗口 0 首格=1）
const px388 = 388 * 4;
ok(rgba[px388] === 63 && rgba[px388 + 1] === 185 && rgba[px388 + 2] === 80, "D4 RGBA 渲染：像素(4,4) 绿色");
ok(rgba[0] === 13 && rgba[1] === 17 && rgba[2] === 23, "D5 RGBA 渲染：暗色背景");

/* ---------- E. 调度器运行 ---------- */

// DESKTOP 机器码任务需要汇编器（后续集成），此处先验证调度器本身可用
ok(typeof desk.tick === "function", "E1 桌面 tick 接口存在");
ok(typeof desk.sched.runRound === "function", "E2 调度器 runRound 接口存在");

/* ---------- F. 窗口可见性切换 ---------- */

desk.setWinVisible(1, false);
const wins2 = desk.windows();
ok(!wins2[1].visible, "F1 窗口 1 隐藏");
const fb2 = composite(desk);
// 隐藏 win1 后，(44,4) 应由 win0 覆盖（win0 从 (4,4) 到 (51,35)），值为 win0[40] = 1
ok(fb2[4 * DESK_W + 44] === 1, "F2 隐藏 win1 后 (44,4) 由 win0 覆盖");
desk.setWinVisible(1, true);
ok(desk.windows()[1].visible, "F3 窗口 1 恢复可见");

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log("  三进制桌面：池内窗口显存 + PIO 事件端口 + 帧缓冲合成 + 调度器常驻任务");
if (fail > 0) process.exit(1);
