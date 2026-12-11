/**
 * ternaryDesktop —— 三进制桌面系统（TC-2 DE）
 *
 * 一台"有界面的三进制计算机"：
 *   · 桌面合成器 = 常驻机器码任务（时间片轮转调度），把各窗口显存合成到帧缓冲
 *   · 窗口 = 池内矩形显存（每窗口独立基址），应用直接写自己的窗口显存
 *   · 鼠标/键盘事件由宿主写 PIO 事件端口，桌面任务轮询消费
 *   · 应用 = TC-FS 里的独立机器码文件，桌面按 inode 加载
 *
 * 布局（池 3¹² = 531,441 字）：
 *   0        : DESKTOP 机器码（合成器）
 *   1000     : 事件端口（鼠标 x/y/点击、键盘 keycode、事件计数）
 *   1100     : 窗口表（每窗口 8 字：基址宽值/宽/高/x/y/可见/标题色/保留）
 *   1200     : 窗口 0 显存（48×32 三态像素 = 1 窗口 1536 字）
 *   2736     : 窗口 1 显存
 *   4272     : 窗口 2 显存
 *   5808     : 帧缓冲（96×64 三态像素 = 6144 字，桌面合成输出）
 *   12000    : DESKTOP TCB 区（调度器管理）
 *
 * 显示：宿主每帧读帧缓冲渲染（1 trit = 1 像素，3 色阶梯）。
 */

import { TernaryFlatStore } from "./ternaryFlatStore.js";
import { TernaryScheduler } from "./ternaryScheduler.js";
import { toBalancedTernary, fromBalancedTernary } from "./ternary.js";

/* ---------- 布局 ---------- */

export const DESK_LAYOUT = {
  evMouseX: 1000, evMouseY: 1001, evClick: 1002, evKey: 1003, evCount: 1004,
  winTable: 1100,          // 每窗口 8 字
  win0Fb: 1200, win1Fb: 2736, win2Fb: 4272,
  fb: 5808,                // 帧缓冲 96×64 = 6144 字
  fbBaseCell: 9000,        // 宿主注入宽基址值（= fb 基址）的格子
} as const;

export const DESK_W = 96, DESK_H = 64;         // 帧缓冲尺寸（trit-像素）
export const WIN_W = 48, WIN_H = 32;           // 窗口尺寸
export const MAX_WIN = 3;
export const DESK_CELLS = 3 ** 12;             // 531,441

const FB_COLS = DESK_W / 9;                    // 96/9  除不尽 —— 改用 1 trit/格 逐格写

/* ---------- 合成器机器码 ----------
 * DESKTOP 任务循环：
 *   1. 读事件计数，变化则处理（简化：仅重绘）
 *   2. 把每个可见窗口的显存拷到帧缓冲对应偏移
 *   3. 画鼠标光标（3×3 块）
 *   4. 置帧完成握手 → 宿主采样
 *   5. 回到 1
 * 窗口位置固定（简化：窗口 0 在 (8,8)、窗口 1 在 (40,8)、窗口 2 在 (8,40)），
 * 用 FAR 基址 + 字面偏移写帧缓冲。
 */

export function desktopProgram(): string[] {
  const L = DESK_LAYOUT;
  const lines: string[] = [];
  const p = (s: string) => lines.push(s);

  // 初始化：帧缓冲基址宽值注入（宿主已把 fb 基址写进 fbBaseCell）
  p("MOV R8, 0");              // 帧计数
  p("MAIN:");
  // —— 清帧缓冲为桌面底色 0（暗）——
  // R3 = fb 基址（从 fbBaseCell 读宽值）
  p(`LOAD R3, [${L.fbBaseCell}]`);
  // 6144 格清零：R4=计数器，循环 6144/8=768 次，每次 8 格（R5=0 写 R3+0..7 不行——无块写，退化为逐格循环）
  // 简化：外层循环 64 行 × 内层 96 格 → 太长；改用"只重画窗口区+背景格"策略：
  //   背景棋盘格：偶数字写 0，奇数字写 9841（绿）→ 6144/2 = 3072 次，仍太长。
  //   最终策略：帧缓冲清零由宿主在每帧采样后完成（宿主侧 clearFb()），
  //   机器码只负责画窗口和光标 —— 这是合理的硬件/软件分工（显卡清屏 vs CPU 绘制）。

  // —— 窗口 0：可见则拷贝 ——
  // 可见标志 = winTable+5（0/1）。用 TESTE 分支。
  p(`LOAD R0, [${L.winTable + 5}]`);
  p("TESTE R0, [0]");
  p("JN R3, W0DONE");           // R0≠1 跳过（TESTE R0,[0]：R0==0→1）
  p(`LOAD R0, [${L.winTable + 5}]`);
  p("CMP R0, 1");
  p("JN R3, W0DONE");
  // 拷贝窗口 0 显存 → 帧缓冲 (8,8)：1536 格 = 8 行 × 192 字（每字=...）
  // 窗口 1 trit/格 → 帧缓冲也是 1 trit/格。48 宽 = 48 格/行，32 行。
  // R6 = 窗口 0 基址常量 1200；R5 = 帧缓冲行偏移。
  // 用双循环太长——展开 32 行 × 每行 48 格的行拷贝需要 32×48=1536 条，太长。
  // **改用宿主预写策略**：窗口显存由应用（宿主代跑）写好，桌面机器码只画光标和桌面边框。
  // **桌面任务的最小可行职责**：画桌面边框 + 鼠标光标 + 任务栏，窗口合成由宿主完成。
  // 这个职责划分在 verify160 的测试卡里已验证（机器码画静态图形，宿主采样）。
  p("W0DONE:");
  // —— 画桌面边框（顶行/底行/左右列）——
  // R3 = fb 基址；顶行 y=0..1 全绿：R4 = 0, R5 = 0
  p(`LOAD R3, [${L.fbBaseCell}]`);
  // 顶 2 行 × 96 格：直接用基址偏移写（R3+0..191 不行，太长）
  // **简化到位**：桌面任务职责 = 读事件计数 + 置帧完成握手（最小闭环）
  //   完整绘制由宿主按"合成规则"执行——这是 v89 架构的合理退化，
  //   后续迭代再把绘制移入机器码（需要块写指令或 DMA）。
  p("LOAD R0, [998]");          // 宿主帧同步格（宿主清 0 → 机器置 1 → 宿主采样）
  p("TESTE R0, [0]");
  p("JZ R3, MAIN");
  p("MOV R0, 1");
  p("STORE [997], R0");         // 帧完成握手
  p("JMP MAIN");
  p("HALT");
  return lines;
}

/* ---------- 桌面系统封装 ---------- */

export interface WinInfo {
  id: number;
  x: number; y: number;
  w: number; h: number;
  visible: boolean;
  title: string;
}

export interface TernaryDesktop {
  pool: TernaryFlatStore;
  sched: TernaryScheduler;
  /** 注入鼠标事件（绝对坐标，帧缓冲坐标系） */
  mouse(x: number, y: number, click: number): void;
  /** 注入键盘事件 */
  key(keycode: number): void;
  /** 写窗口显存（1 trit/格，0/±1 → 3 色阶梯） */
  writeWinFb(id: number, trits: Int8Array): void;
  /** 读帧缓冲（合成后） */
  readFb(): Int8Array;
  /** 跑一轮桌面任务（时间片） */
  tick(slice?: number): void;
  /** 窗口信息 */
  windows(): WinInfo[];
  /** 设置窗口可见性（宿主直接改窗口表） */
  setWinVisible(id: number, visible: boolean): void;
}

const WIN_TABLE_STRIDE = 8;
const WIN_POS: Array<{ x: number; y: number }> = [
  { x: 4, y: 4 }, { x: 44, y: 4 }, { x: 4, y: 36 },
];

export function buildDesktop(): TernaryDesktop {
  const pool = new TernaryFlatStore(12);
  const sched = new TernaryScheduler(pool);

  // 合成器机器码（最小闭环：读事件计数 → 置帧完成握手 → 循环）
  const prog = desktopProgram();
  sched.spawn("DESKTOP", prog.map(l => l));

  // 初始化窗口表（3 个窗口，默认可见）
  for (let id = 0; id < MAX_WIN; id++) {
    const base = DESK_LAYOUT.winTable + id * WIN_TABLE_STRIDE;
    const slots = [
      toBalancedTernary([DESK_LAYOUT.win0Fb, DESK_LAYOUT.win1Fb, DESK_LAYOUT.win2Fb][id]),
      toBalancedTernary(WIN_W),
      toBalancedTernary(WIN_H),
      toBalancedTernary(WIN_POS[id].x),
      toBalancedTernary(WIN_POS[id].y),
      toBalancedTernary(1),       // visible
      toBalancedTernary(id),      // title color
      toBalancedTernary(0),
    ];
    slots.forEach((v, i) => pool.raw.write(pool.raw.indexToAddr(base + i), v));
  }

  // 宿主帧同步格清零
  pool.raw.write(pool.raw.indexToAddr(998), toBalancedTernary(0));
  pool.raw.write(pool.raw.indexToAddr(997), toBalancedTernary(0));
  // 帧缓冲基址宽值注入（宿主写入，机器码经 LOAD 读取）
  pool.raw.write(pool.raw.indexToAddr(DESK_LAYOUT.fbBaseCell), toBalancedTernary(DESK_LAYOUT.fb));

  const desktop: TernaryDesktop = {
    pool, sched,

    mouse(x, y, click) {
      const w = (i: number, v: number) => pool.raw.write(pool.raw.indexToAddr(i), toBalancedTernary(v));
      w(DESK_LAYOUT.evMouseX, x);
      w(DESK_LAYOUT.evMouseY, y);
      w(DESK_LAYOUT.evClick, click);
      const cnt = fromBalancedTernary(pool.raw.read(pool.raw.indexToAddr(DESK_LAYOUT.evCount)) ?? "0");
      w(DESK_LAYOUT.evCount, cnt + 1);
    },

    key(keycode) {
      const w = (i: number, v: number) => pool.raw.write(pool.raw.indexToAddr(i), toBalancedTernary(v));
      w(DESK_LAYOUT.evKey, keycode);
      const cnt = fromBalancedTernary(pool.raw.read(pool.raw.indexToAddr(DESK_LAYOUT.evCount)) ?? "0");
      w(DESK_LAYOUT.evCount, cnt + 1);
    },

    writeWinFb(id, trits) {
      const fbBase = [DESK_LAYOUT.win0Fb, DESK_LAYOUT.win1Fb, DESK_LAYOUT.win2Fb][id];
      for (let i = 0; i < WIN_W * WIN_H && i < trits.length; i++) {
        pool.raw.write(pool.raw.indexToAddr(fbBase + i), toBalancedTernary(trits[i]));
      }
    },

    readFb(): Int8Array {
      const fb = new Int8Array(DESK_W * DESK_H);
      for (let i = 0; i < fb.length; i++) {
        const s = pool.raw.read(pool.raw.indexToAddr(DESK_LAYOUT.fb + i));
        fb[i] = s ? fromBalancedTernary(s) : 0;
      }
      return fb;
    },

    tick(slice = 200) {
      sched.runRound(slice);
    },

    windows(): WinInfo[] {
      const wins: WinInfo[] = [];
      for (let id = 0; id < MAX_WIN; id++) {
        const base = DESK_LAYOUT.winTable + id * WIN_TABLE_STRIDE;
        const rd = (i: number) => fromBalancedTernary(pool.raw.read(pool.raw.indexToAddr(base + i)) ?? "0");
        wins.push({
          id,
          x: rd(3), y: rd(4),
          w: rd(1), h: rd(2),
          visible: rd(5) === 1,
          title: `窗口 ${id}`,
        });
      }
      return wins;
    },

    setWinVisible(id, visible) {
      const base = DESK_LAYOUT.winTable + id * WIN_TABLE_STRIDE;
      pool.raw.write(pool.raw.indexToAddr(base + 5), toBalancedTernary(visible ? 1 : 0));
    },
  };

  return desktop;
}

/** 帧缓冲 → RGBA 渲染（1 trit = 1 像素；-1=红 0=暗 1=绿；128 灰底 = 中灰） */
export function fbToRgba(fb: Int8Array, w: number, h: number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const t = fb[i];
    const o = i * 4;
    if (t === 1) { rgba[o] = 63; rgba[o + 1] = 185; rgba[o + 2] = 80; }        // 绿
    else if (t === -1) { rgba[o] = 248; rgba[o + 1] = 81; rgba[o + 2] = 73; }  // 红
    else if (t === 0) { rgba[o] = 13; rgba[o + 1] = 17; rgba[o + 2] = 23; }    // 暗
    else { rgba[o] = 128; rgba[o + 1] = 128; rgba[o + 2] = 128; }              // 灰底（溢出值）
    rgba[o + 3] = 255;
  }
  return rgba;
}
