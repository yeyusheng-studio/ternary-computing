/**
 * deskPanel —— 三进制桌面面板（canvas 实时渲染 + 事件注入 + 应用）
 *
 * 应用：
 *   窗口 0 = 时钟（实时走针，秒针/分针/时针）
 *   窗口 1 = 桌面背景窗口（纯绿）
 *   窗口 2 = 绘图板（鼠标按住画线）
 */
import {
  buildDesktop, DESK_LAYOUT, DESK_W, DESK_H, WIN_W, WIN_H,
  fbToRgba, type TernaryDesktop,
} from "../core/ternaryDesktop.js";

const $ = (id: string) => document.getElementById(id) as HTMLElement;

let desk: TernaryDesktop;
let canvas: HTMLCanvasElement;
let ctx: CanvasRenderingContext2D;
let visState = [true, true, true];
let raf = 0;

/* ---------- 时钟应用（窗口 0） ---------- */

let clockBuf = new Int8Array(WIN_W * WIN_H);

function drawClock(): void {
  const b = new Int8Array(WIN_W * WIN_H);       // 清空（暗底）
  const cx = WIN_W / 2, cy = WIN_H / 2;
  const R = Math.min(WIN_W, WIN_H) / 2 - 2;

  // 表盘外圈（Bresenham 圆，粗 1px）
  const circ = (r: number, c: number) => {
    for (let a = 0; a < 360; a += 2) {
      const rad = (a * Math.PI) / 180;
      const px = Math.round(cx + r * Math.cos(rad));
      const py = Math.round(cy + r * Math.sin(rad));
      if (px >= 0 && px < WIN_W && py >= 0 && py < WIN_H) b[py * WIN_W + px] = c;
    }
  };
  circ(R, 1);           // 外圈绿
  circ(R - 1, 1);
  circ(R - 2, 0);       // 内圈暗（分隔）

  // 刻度（12 个小时刻度）
  for (let i = 0; i < 12; i++) {
    const rad = (i * 30 - 90) * Math.PI / 180;
    const x1 = Math.round(cx + (R - 3) * Math.cos(rad));
    const y1 = Math.round(cy + (R - 3) * Math.sin(rad));
    const x2 = Math.round(cx + (R - 6) * Math.cos(rad));
    const y2 = Math.round(cy + (R - 6) * Math.sin(rad));
    // 简单线段插值
    const steps = Math.max(Math.abs(x2 - x1), Math.abs(y2 - y1), 1);
    for (let s = 0; s <= steps; s++) {
      const px = Math.round(x1 + (x2 - x1) * s / steps);
      const py = Math.round(y1 + (y2 - y1) * s / steps);
      if (px >= 0 && px < WIN_W && py >= 0 && py < WIN_H) b[py * WIN_W + px] = 1;
    }
  }

  // 指针
  const now = new Date();
  const hand = (angleDeg: number, len: number, color: number) => {
    const rad = ((angleDeg - 90) * Math.PI) / 180;
    const steps = Math.ceil(len * 2);
    for (let s = 1; s <= steps; s++) {
      const px = Math.round(cx + len * s / steps * Math.cos(rad));
      const py = Math.round(cy + len * s / steps * Math.sin(rad));
      if (px >= 0 && px < WIN_W && py >= 0 && py < WIN_H) b[py * WIN_W + px] = color;
    }
  };
  const sec = now.getSeconds() + now.getMilliseconds() / 1000;
  const min = now.getMinutes() + sec / 60;
  const hr = (now.getHours() % 12) + min / 60;
  hand(sec * 6, R - 3, -1);           // 秒针（红）
  hand(min * 6, R - 8, 1);            // 分针（绿）
  hand(hr * 30, R / 2, 1);            // 时针（绿）

  // 中心点
  for (let dy = -1; dy <= 1; dy++)
    for (let dx = -1; dx <= 1; dx++) {
      const px = Math.round(cx + dx), py = Math.round(cy + dy);
      if (px >= 0 && px < WIN_W && py >= 0 && py < WIN_H) b[py * WIN_W + px] = -1;
    }

  clockBuf = b;
  desk.writeWinFb(0, b);
}

/* ---------- 绘图板应用（窗口 2） ---------- */

let drawBuf = new Int8Array(WIN_W * WIN_H);   // 0=暗底
let lastDraw: [number, number] | null = null;

function drawLine(x0: number, y0: number, x1: number, y1: number, c: number): void {
  const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
  for (let s = 0; s <= steps; s++) {
    const px = Math.round(x0 + (x1 - x0) * s / steps);
    const py = Math.round(y0 + (y1 - y0) * s / steps);
    if (px >= 0 && px < WIN_W && py >= 0 && py < WIN_H) {
      // 2×2 粗笔
      for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
        const fx = px + dx, fy = py + dy;
        if (fx < WIN_W && fy < WIN_H) drawBuf[fy * WIN_W + fx] = c;
      }
    }
  }
}

/* ---------- 主面板 ---------- */

let drawing = false;
let lastPos: [number, number] | null = null;

function build(): void {
  desk = buildDesktop();
  canvas = $("desk-canvas") as HTMLCanvasElement;
  ctx = canvas.getContext("2d")!;

  // 窗口 0 = 时钟
  drawClock();
  // 窗口 1 = 桌面背景（纯绿）
  desk.writeWinFb(1, new Int8Array(WIN_W * WIN_H).fill(1));
  // 窗口 2 = 绘图板（暗底）
  drawBuf.fill(0);
  desk.writeWinFb(2, drawBuf);

  render();
  $("desk-status").textContent = "桌面已初始化 · W0=时钟 W1=背景 W2=绘图板";
  startClockLoop();
}

function render(): void {
  const fb = new Int8Array(DESK_W * DESK_H).fill(0);
  const wins = desk.windows();
  for (const w of wins) {
    if (!w.visible) continue;
    const fbBase = [DESK_LAYOUT.win0Fb, DESK_LAYOUT.win1Fb, DESK_LAYOUT.win2Fb][w.id];
    for (let y = 0; y < w.h; y++) {
      for (let x = 0; x < w.w; x++) {
        const dx = w.x + x, dy = w.y + y;
        if (dx >= DESK_W || dy >= DESK_H) continue;
        const s = desk.pool.raw.read(desk.pool.raw.indexToAddr(fbBase + y * w.w + x));
        fb[dy * DESK_W + dx] = s ? Number(s[0] === "1" ? 1 : s[0] === "T" ? -1 : 0) : 0;
      }
    }
  }
  // 鼠标光标 3×3 红
  const mx = Number(desk.pool.raw.read(desk.pool.raw.indexToAddr(DESK_LAYOUT.evMouseX)) ?? "0");
  const my = Number(desk.pool.raw.read(desk.pool.raw.indexToAddr(DESK_LAYOUT.evMouseY)) ?? "0");
  if (mx > 0 || my > 0) {
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        const px = mx + dx, py2 = my + dy;
        if (px >= 0 && px < DESK_W && py2 >= 0 && py2 < DESK_H)
          fb[py2 * DESK_W + px] = -1;
      }
  }
  const rgba = fbToRgba(fb, DESK_W, DESK_H);
  ctx.putImageData(new ImageData(new Uint8ClampedArray(rgba), DESK_W, DESK_H), 0, 0);

  const wins2 = desk.windows();
  $("desk-status").textContent =
    wins2.map(w => `W${w.id}${w.visible ? "👁" : "🚫"}`).join(" ") +
    ` · 鼠标(${mx},${my}) · 事件${Number(desk.pool.raw.read(desk.pool.raw.indexToAddr(DESK_LAYOUT.evCount)) ?? "0")}`;
}

/** 时钟循环：每秒更新窗口 0 */
function startClockLoop(): void {
  if (raf) cancelAnimationFrame(raf);
  const tick = () => {
    if (!visState[0]) { raf = requestAnimationFrame(tick); return; }
    drawClock();
    render();
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
}

function canvasPos(e: MouseEvent): [number, number] {
  const rect = canvas.getBoundingClientRect();
  const x = Math.floor((e.clientX - rect.left) / rect.width * DESK_W);
  const y = Math.floor((e.clientY - rect.top) / rect.height * DESK_H);
  return [Math.max(0, Math.min(DESK_W - 1, x)), Math.max(0, Math.min(DESK_H - 1, y))];
}

(window as unknown as Record<string, unknown>).deskMouseMove = (e: MouseEvent) => {
  if (!desk) return;
  const [x, y] = canvasPos(e);
  desk.mouse(x, y, 0);
  // 绘图板：按住拖动画线
  if (drawing && visState[2]) {
    // 换算到窗口 2 的局部坐标（win2 at (4,36) 48×32）
    const lx = x - 4, ly = y - 36;
    if (lx >= 0 && lx < WIN_W && ly >= 0 && ly < WIN_H) {
      if (lastDraw) drawLine(lastDraw[0], lastDraw[1], lx, ly, 1);
      else drawBuf[ly * WIN_W + lx] = 1;
      lastDraw = [lx, ly];
      desk.writeWinFb(2, drawBuf);
    } else { lastDraw = null; }
  }
  render();
};
(window as unknown as Record<string, unknown>).deskMouseDown = (e: MouseEvent) => {
  if (!desk) return;
  const [x, y] = canvasPos(e);
  desk.mouse(x, y, 1);
  // 绘图板开始画
  const lx = x - 4, ly = y - 36;
  if (visState[2] && lx >= 0 && lx < WIN_W && ly >= 0 && ly < WIN_H) {
    drawing = true;
    lastDraw = [lx, ly];
    drawBuf[ly * WIN_W + lx] = 1;
    desk.writeWinFb(2, drawBuf);
  }
  render();
};
// mouseup
document.addEventListener("mouseup", () => {
  drawing = false;
  lastDraw = null;
});
(window as unknown as Record<string, unknown>).deskToggleWin0 = () => {
  visState[0] = !visState[0];
  desk.setWinVisible(0, visState[0]);
  render();
};
(window as unknown as Record<string, unknown>).deskToggleWin1 = () => {
  visState[1] = !visState[1];
  desk.setWinVisible(1, visState[1]);
  render();
};
(window as unknown as Record<string, unknown>).deskClearDraw = () => {
  drawBuf.fill(0);
  desk.writeWinFb(2, drawBuf);
  render();
};
(window as unknown as Record<string, unknown>).deskMouseRandom = () => {
  if (!desk) return;
  const x = Math.floor(Math.random() * DESK_W);
  const y = Math.floor(Math.random() * DESK_H);
  desk.mouse(x, y, 1);
  render();
};

build();
