/**
 * TypewriterPanel —— TC-2 打字机面板（verify158 整机可视化）
 *
 * 常驻运行的打字机：字形按钮 → PIO 端口注入 → READER 机器码经系统调用（op2 追加写）
 * 落盘 IN-LOG.DAT → CHARGEN 字符发生器零拷贝直读文件块渲染 FB canvas。
 * 满 9 格点「结束输入」→ 终止符 → READER 终态 → 内核置打完旗标 → CHARGEN 末屏自退 → HALT。
 *
 * 交互：字形按钮把索引压进 JS 队列；驱动循环每拍（端口空闲时）注入一个——
 * type-ahead 排队，不丢字（一级寄存器语义由机器侧 keep 拒绝兜底）。
 */

import { buildTypewriter, Tc2Typewriter, TW_LAYOUT, TW_LINES, TW_COLS } from "../core/tc2System.js";

const $ = (id: string) => document.getElementById(id) as HTMLElement;

let sys: Tc2Typewriter | null = null;
let running = false;
let done = false;
let queue: number[] = [];
let lastText = "";

function decode(indices: number[]): string {
  return indices.map((n) => (n === 0 ? "␣" : sys!.chars[n - 1] ?? "?")).join("");
}

function refreshStatus(): void {
  if (!sys) return;
  const j = sys.j();
  const total = TW_LINES * TW_COLS;
  const text = decode(sys.inlog());
  if (text !== lastText) {
    lastText = text;
    $("tw-text").textContent = text;
  }
  const full = sys.isFull();
  const stat = sys.portStat();
  const st = $("tw-status");
  if (done) {
    st.textContent = `✅ HALT：${sys.sched.log.length} 条指令 · ${sys.sched.taskSlices("BOOT")} 切片`;
  } else {
    st.textContent = `⏻ 运行中 · 已打 ${j}/${total}${full ? `（${TW_LINES} 行满，点「结束输入」）` : ""} · INSTAT=${stat}`;
  }
  ($("tw-end") as HTMLButtonElement).disabled = !(full && !done);
  const btns = ($("tw-chars") as HTMLElement).querySelectorAll("button") as unknown as HTMLButtonElement[];
  for (let i = 0; i < btns.length; i++) btns[i].disabled = full || done;
  ($("tw-space") as HTMLButtonElement).disabled = full || done;
  $("tw-info").innerHTML =
    `<table>
      <tr><th>已打字形</th><td>${j} / ${total}（${TW_LINES} 行 × ${TW_COLS} 列）</td></tr>
      <tr><th>屏幕文本</th><td style="font-size:20px; letter-spacing:4px;">${text}</td></tr>
      <tr><th>IN-LOG 索引</th><td style="font-family:Consolas,monospace; word-break:break-all;">${sys.inlog().join(" ")}</td></tr>
      <tr><th>INSTAT</th><td>${stat}（0=空闲 / 1=就绪）</td></tr>
      <tr><th>READER TCB</th><td>${sys.taskState("BOOT")} · 切片 ${sys.sched.taskSlices("BOOT")}</td></tr>
    </table>`;
}

function logLine(s: string): void {
  const el = $("tw-log");
  el.innerHTML += `· ${s}<br>`;
  el.scrollTop = el.scrollHeight;
}

// ============ 1080P 显示器：内部 1920×1080，3 行 × 9 列字形格排满整宽 ============
const MON_W = 1920, MON_H = 1080;
const GLYPH = 192, GAP = 24, TRIT = 20;   // 字形格 192px、间距 24、每三态像素 20px（9×20+12=192）
const LINE_H = GLYPH + GAP;                // 行距
const TEXT_Y = 200;                        // 文本块顶（3 行共 3*192+2*24=624，垂直居中偏上）
let cursorOn = true;

function drawMonitor(): void {
  if (!sys) return;
  const canvas = $("tw-1080") as HTMLCanvasElement;
  const ctx = canvas.getContext("2d")!;
  // CRT 面板底色
  ctx.fillStyle = "#05080c";
  ctx.fillRect(0, 0, MON_W, MON_H);
  // 顶栏
  ctx.fillStyle = "#2a3441";
  ctx.font = "28px Consolas, monospace";
  ctx.fillText(`TC-2 三进制打字机  ·  显存 ${TW_LINES * TW_COLS * 9} 格（${TW_LINES} 行 × ${TW_COLS} 列 × 9 行三态像素）  ·  1920×1080`, 40, 64);
  // 三行字形格（gx = k*216 → 8*216+192 = 1920 恰满宽）
  const j = sys.j();
  const curLine = Math.floor(j / TW_COLS), curCol = j % TW_COLS;
  for (let L = 0; L < TW_LINES; L++) {
    const ly = TEXT_Y + L * LINE_H;
    for (let k = 0; k < TW_COLS; k++) {
      const gx = k * (GLYPH + GAP);
      // 光标格：下一个输入位置（闪烁框）
      if (!done && L === curLine && k === curCol && cursorOn) {
        ctx.strokeStyle = "#58a6ff";
        ctx.lineWidth = 3;
        ctx.strokeRect(gx + 1.5, ly + 1.5, GLYPH - 3, 9 * TRIT - 3);
      }
      // 字形格底板
      ctx.fillStyle = "#0d1520";
      ctx.fillRect(gx, ly, GLYPH, 9 * TRIT);
      for (let r = 0; r < 9; r++) {
        const v = sys.pool.raw.read(sys.pool.raw.indexToAddr(TW_LAYOUT.fb + L * 81 + r * 9 + k)) ?? "000000000";
        const trits = v.padStart(9, "0");
        for (let t = 0; t < 9; t++) {
          if (trits[t] === "1") {
            ctx.fillStyle = "#3fb950";
            ctx.fillRect(gx + 6 + t * TRIT, ly + 6 + r * TRIT, TRIT - 2, TRIT - 2);
          }
        }
      }
    }
  }
  // 底部状态条
  const stat = sys.portStat();
  ctx.fillStyle = "#7a8896";
  ctx.font = "26px Consolas, monospace";
  ctx.fillText(
    `已打 ${j}/${TW_LINES * TW_COLS}${done ? "  ·  HALT" : ""}  ·  INSTAT=${stat === "1" ? "就绪" : stat === "0" ? "空闲" : stat}  ·  时间片 ${sys.sched.taskSlices("BOOT")}  ·  指令 ${sys.sched.log.length}`,
    40, MON_H - 60);
  // 扫描线
  ctx.fillStyle = "rgba(0,0,0,0.10)";
  for (let y = 0; y < MON_H; y += 4) ctx.fillRect(0, y, MON_W, 1);
}

let lastCursorAt = 0;

function pump(n: number): void {
  if (!sys) return;
  // 光标按人眼节奏闪（≈450ms），而不是跟着 30ms 泵拍——否则整块 1080p 画布
  // 每秒重绘 30+ 次，主线程被扫描线填充压死，页面按钮点击都会超时。
  const now = performance.now();
  const blink = now - lastCursorAt >= 450;
  if (blink) { lastCursorAt = now; cursorOn = !cursorOn; }
  for (let i = 0; i < n && !sys.sched.isAllDone(); i++) sys.sched.runRound(400);
  if (blink) drawMonitor();
  refreshStatus();
}

async function runLoop(): Promise<void> {
  let iter = 0;
  try {
    while (running && sys && !sys.sched.isAllDone() && iter < 50000) {
      // type-ahead 队列：端口空闲时注入一个
      if (queue.length && sys.portStat() === "0" && !sys.isFull()) {
        const idx = queue.shift()!;
        if (!sys.send(idx)) queue.unshift(idx);
      }
      // IAB 对后台定时器节流（实测 setTimeout(30) ≈ 600ms）——每拍多推几片，
      // 常驻刷新在节流下仍有意义；打字响应走 char() 的同步突发，不依赖定时器。
      pump(3);
      iter++;
      await new Promise((res) => setTimeout(res, 30));
    }
    if (sys && sys.sched.isAllDone()) {
      done = true;
      refreshStatus();
      logLine("HALT：READER 终态 → 内核置 DFLAG → CHARGEN 末屏自退");
      logLine(`累计 ${sys.sched.log.length} 条指令，时间片 ${sys.sched.taskSlices("BOOT")} 次`);
    }
  } catch (e) {
    // 循环内任何异常必须亮出来——静默死亡是不可接受的面板行为
    running = false;
    $("tw-status").textContent = `❌ 运行循环异常：${(e as Error).message}`;
    logLine(`❌ ${(e as Error).stack ?? (e as Error).message}`);
    throw e;
  }
}

function boot(): void {
  if (running) {
    // 重启语义：停掉旧循环，整机换新
    running = false;
    setTimeout(() => boot(), 60);
    return;
  }
  running = true;
  done = false;
  queue = [];
  lastText = "";
  sys = buildTypewriter();
  (window as unknown as Record<string, unknown>).__sys = sys;   // 调试钩子
  $("tw-log").innerHTML = "";
  logLine("加电：内核派发 FSSVC 初始化 → READER/CHARGEN 双 worker 就绪");
  logLine("点字形按钮打字——每字：PIO 注入 → READER op2 追加写 IN-LOG.DAT → CHARGEN 渲染上屏");
  drawMonitor();
  refreshStatus();
  void runLoop();
}

function char(idx: number): void {
  if (!sys) { $("tw-status").textContent = "❌ 先点「⏻ 加电」"; return; }
  if (done) return;
  const total = TW_LINES * TW_COLS;
  if (sys.isFull() || queue.length + sys.j() >= total) {
    $("tw-status").textContent = `满屏 ${total} 格（${TW_LINES} 行 × ${TW_COLS} 列）——点「结束输入」收机`;
    return;
  }
  queue.push(idx);
  // 同步突发：立即驱动机器消费本字并渲染，打字响应不依赖被节流的定时器。
  // 机器可能在 CHARGEN 整屏渲染中段——必须泵到本字确认消费（跑到整屏结束才轮到 READER）。
  const j0 = sys.j();
  let guard = 0;
  while (guard++ < 12) {
    if (sys.portStat() === "0" && !sys.isFull() && queue.length) {
      const q = queue.shift()!;
      if (!sys.send(q)) queue.unshift(q);
    }
    pump(1);
    if (!queue.length && sys.j() >= j0 + 1) break;   // 本字已消费
  }
  pump(2);   // 再推 2 片：让字符发生器把新字渲染完一整屏
  drawMonitor();   // 打字必须即点即现（不等光标闪拍）
}

function end(): void {
  if (!sys) return;
  if (!sys.isFull()) {
    $("tw-status").textContent = `先打满 ${TW_LINES * TW_COLS} 格再结束（终止符须落第 ${TW_LINES * TW_COLS + 1} 槽）`;
    return;
  }
  if (done) return;
  logLine("⌨ 结束输入：终止符 T → READER 自写终态");
  sys.end();
  // 同步突跑到 HALT（内核置 DFLAG → CHARGEN 末屏 → 双终态）
  let guard = 0;
  while (!sys.isAllDone() && guard++ < 30) pump(1);
  drawMonitor();
  done = true;
  refreshStatus();
  logLine(`✅ HALT：${sys.sched.log.length} 条指令 · 时间片 ${sys.sched.taskSlices("BOOT")} 次`);
}

// 字形按钮：三进制计算机
(function buildChars(): void {
  const host = $("tw-chars");
  for (let i = 0; i < 6; i++) {
    const b = document.createElement("button");
    b.textContent = ["三", "进", "制", "计", "算", "机"][i];
    b.onclick = () => char(i + 1);
    host.appendChild(b);
  }
})();

(window as unknown as Record<string, unknown>).twBoot = boot;
(window as unknown as Record<string, unknown>).twChar = char;
(window as unknown as Record<string, unknown>).twEnd = end;
// 调试钩子：暴露调度器现场（浏览器调试用）
(window as unknown as Record<string, unknown>).__tw = () => {
  if (!sys) return null;
  const st = sys.sched.cpuState();
  return {
    running, done, queueLen: queue.length, j: sys.j(), instat: sys.portStat(),
    pc: st.pc, regs: st.regs, logLen: sys.sched.log.length,
    lastOps: sys.sched.log.slice(-8).map((e) => `[${e.task}] ${e.pc}: ${e.line}`),
    slices: sys.sched.taskSlices("BOOT"),
  };
};

// 装载即自动加电（常驻打字机）
boot();
