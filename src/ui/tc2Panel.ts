/**
 * Tc2Panel —— TC-2 统一池计算机面板（含单步调试器）
 *
 * [⏻ 重新加电] 建冷态整机；[⏸ 暂停] [单步×1/×10/×100] [▶ 跑完] 控制执行。
 * 视图：显存画面（渐进渲染）、CPU 寄存器（R0-R3 三态串+十进制）、PC+当前指令、
 * 执行阶段（按 PC 落在哪个文件块判定）、BOOT 任务 TCB、最近 20 条指令轨迹、
 * 统一池区块地图、TC-FS 文件表。
 */

import { buildTc2, Tc2System, TC2_LAYOUT } from "../core/tc2System.js";
import { fromBalancedTernary } from "../core/ternary.js";
import { wordsToInst } from "../core/tritMachineCode.js";

const $ = (id: string) => document.getElementById(id) as HTMLElement;

let sys: Tc2System | null = null;
let powering = false;
let paused = false;
let sawKernel = false, sawRender = false, sawCalc = false;
let breakpoint: number | null = null;
let regionList: Array<{ name: string; base: number; size: number }> = [];
const fileRanges: Array<{ name: string; s: number; e: number }> = [];

const cellW = () => 9;

function drawScreen(): void {
  if (!sys) return;
  const canvas = $("tc2-screen") as HTMLCanvasElement;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#0d1117";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  for (let r = 0; r < 18; r++) {
    for (let w = 0; w < 9; w++) {
      const v = sys.pool.raw.read(sys.pool.raw.indexToAddr(TC2_LAYOUT.fb + r * 9 + w)) ?? "000000000";
      const trits = v.padStart(9, "0");
      for (let t = 0; t < 9; t++) {
        if (trits[t] === "1") {
          ctx.fillStyle = "#3fb950";
          ctx.fillRect((w * 9 + t) * cellW(), r * cellW(), cellW() - 1, cellW() - 1);
        }
      }
    }
  }
}

function countLit(): number {
  if (!sys) return 0;
  let n = 0;
  for (let i = 0; i < 162; i++) {
    const v = sys.pool.raw.read(sys.pool.raw.indexToAddr(TC2_LAYOUT.fb + i));
    if (v) for (const t of v.padStart(9, "0")) if (t === "1") n++;
  }
  return n;
}

function drawMap(): void {
  if (!sys) return;
  const canvas = $("tc2-map") as HTMLCanvasElement;
  const ctx = canvas.getContext("2d")!;
  const cw = canvas.width / 81;
  ctx.fillStyle = "#0d1117";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const regions = sys.pool.listRegions();
  const colorOf = new Map<string, string>();
  regions.forEach((rg, i) => colorOf.set(rg.name, `hsl(${(i * 47) % 360} 65% 42%)`));
  regionList = regions.map((rg) => ({
    name: rg.name, base: sys!.pool.raw.addrToIndex(rg.start), size: rg.size,
  }));
  for (const rg of regions) {
    const base = sys.pool.raw.addrToIndex(rg.start);
    ctx.fillStyle = colorOf.get(rg.name)!;
    for (let j = 0; j < rg.size; j++) {
      const idx = base + j;
      ctx.fillRect((idx % 81) * cw, Math.floor(idx / 81) * cw, cw - 1, cw - 1);
    }
  }
  $("tc2-legend").innerHTML = regions.map((rg) =>
    `<span style="color:${colorOf.get(rg.name)}">■</span>${rg.name}`).join(" ");
}

function fileList(): void {
  if (!sys) return;
  const rows = sys.cold.list().map((e) =>
    `<tr><td>${e.inode}</td><td>${e.nameText}</td><td>${e.start}</td><td>${e.len}</td><td>${e.contentLen} trit</td></tr>`);
  $("tc2-files").innerHTML =
    `<table><tr><th>inode</th><th>文件名</th><th>块起始</th><th>字数</th><th>内容</th></tr>${rows.join("")}</table>`;
}

function logLine(s: string): void {
  const el = $("tc2-log");
  el.innerHTML += `· ${s}<br>`;
  el.scrollTop = el.scrollHeight;
}

/** PC → 执行阶段（落在哪个区块） */
function stageOf(pc: number): string {
  if (pc < 24) return "BIOS";
  for (const fr of fileRanges) {
    if (pc >= fr.s && pc < fr.e) return fr.name.replace(".TBC", "");
  }
  if (pc >= TC2_LAYOUT.exec && pc < TC2_LAYOUT.exec + 90) return "内核(EXEC)";
  return "系统区";
}

/** 刷新 CPU/TCB/轨迹视图 */
function refreshCpu(): void {
  if (!sys) return;
  const st = sys.sched.cpuState();
  const reg = (r: string) => {
    const v = st.regs[r] ?? "0";
    return `${v.padStart(7, "0")} <span class="dim">(${fromBalancedTernary(v)})</span>`;
  };
  // 当前指令：取 PC 处两字反汇编
  let inst = "—";
  try {
    const w1 = sys.pool.raw.read(sys.pool.raw.indexToAddr(st.pc)) ?? "000000000";
    const w2 = sys.pool.raw.read(sys.pool.raw.indexToAddr(st.pc + 1)) ?? "000000000";
    inst = `${st.pc} → ${wordsToInst(w1, w2)}`;
  } catch { inst = `${st.pc} → ?`; }
  const state = sys.taskState("BOOT");
  const stateTxt = state === "T" ? "T=完成(HALT)" : state === "1" ? "1=运行中" : state;
  $("tc2-cpu").innerHTML =
    `<table>
      <tr><th>阶段</th><td colspan="3"><b>${stageOf(st.pc)}</b></td></tr>
      <tr><th>PC</th><td>${st.pc}</td><th>SP</th><td>${st.sp}</td></tr>
      <tr><th>R0</th><td>${reg("R0")}</td><th>R1</th><td>${reg("R1")}</td></tr>
      <tr><th>R2</th><td>${reg("R2")}</td><th>R3</th><td>${reg("R3")}</td></tr>
      <tr><th>当前指令</th><td colspan="3" style="font-family:Consolas,monospace;">${inst}</td></tr>
      <tr><th>TCB(BOOT)</th><td colspan="3">状态=${stateTxt} · 切片=${sys.taskSlices("BOOT")} · TCB.PC=${fromBalancedTernary(sys.tcbRead("BOOT", 5))}</td></tr>
    </table>`;
  const tail = sys.sched.log.slice(-20).reverse()
    .map((e) => `<div>[${e.task}] ${e.pc}: ${e.line}</div>`).join("");
  $("tc2-trace").innerHTML = tail || '<span class="dim">（尚未执行指令）</span>';
}

async function runLoop(): Promise<void> {
  let iter = 0;
  // 断点激活时切单指令粒度，命中检查才精确
  const chunk = breakpoint !== null ? 1 : 400;
  const cap = breakpoint !== null ? 6000 : 60;
  while (sys && !sys.sched.isAllDone() && iter < cap) {
    sys.sched.runRound(chunk);
    iter++;
    drawScreen();
    refreshCpu();
    if (breakpoint !== null) {
      const pc = sys.sched.cpuState().pc;
      if (pc >= breakpoint) {
        drawMap();
        $("tc2-status").textContent = `⏸ 断点命中 @PC=${pc}（累计 ${sys.sched.log.length} 条指令）`;
        logLine(`⏸ 断点命中 @PC=${pc}（阶段 ${stageOf(pc)}）——单步观察或「▶ 跑完」`);
        breakpoint = null;
        return;
      }
    }
    if (iter % (breakpoint !== null ? 200 : 1) === 0) drawMap();
    if (!sawKernel && sys.readNum(TC2_LAYOUT.bootvec) !== 0) {
      sawKernel = true;
      logLine(`BOOT2：KERNEL.TBC 装配到执行区（BOOTVEC=${sys.readNum(TC2_LAYOUT.bootvec)}）`);
    }
    if (!sawRender && countLit() > 0) {
      sawRender = true;
      logLine("CHARGEN：字符发生器开始渲染「三进制 / 计算机」…");
    }
    if (!sawCalc && sys.readNum(TC2_LAYOUT.results) !== 0) {
      sawCalc = true;
      logLine("CALC：5+3=8 ✓");
    }
    $("tc2-status").textContent = `⏻ 加电中… 累计 ${sys.sched.log.length} 条指令${breakpoint !== null ? `（断点 PC=${breakpoint}）` : ""}`;
    if (paused) {
      $("tc2-status").textContent = `⏸ 已暂停 · 累计 ${sys.sched.log.length} 条指令 · 亮格 ${countLit()}`;
      logLine("⏸ 已暂停（单步或「▶ 跑完」继续）");
      return;
    }
    // 让步给渲染循环。不用 rAF——标签页非前台时 rAF 永不触发，加电会卡死。
    await new Promise((res) => setTimeout(res, breakpoint !== null ? 0 : 24));
  }
  if (sys && sys.sched.isAllDone()) {
    drawMap();
    logLine("HALT：目录尾 0=空，全部任务终态");
    $("tc2-status").innerHTML = `✅ 自举完成：${sys.sched.log.length} 条指令`;
    $("tc2-info").innerHTML =
      `计算结果 [700] = <b>${sys.readNum(TC2_LAYOUT.results)}</b>（5+3，CALC.TBC）· ` +
      `时间片 ${sys.sched.taskSlices("BOOT")} 次 · 统一池 ${sys.pool.stats().written}/729 字已写`;
  }
}

async function boot(): Promise<void> {
  if (powering) return;
  powering = true;
  paused = false;
  sawKernel = false; sawRender = false; sawCalc = false;
  const btn = $("tc2-boot-btn") as HTMLButtonElement;
  btn.disabled = true;
  try {
    sys = buildTc2();
    fileRanges.length = 0;
    for (const e of sys.cold.list()) {
      fileRanges.push({ name: e.nameText, s: e.start, e: e.start + e.len });
    }
    // 关机态
    const sc = $("tc2-screen") as HTMLCanvasElement;
    const ctx = sc.getContext("2d")!;
    ctx.fillStyle = "#0d1117";
    ctx.fillRect(0, 0, sc.width, sc.height);
    $("tc2-log").innerHTML = "";
    $("tc2-info").innerHTML = "";
    $("tc2-status").textContent = "⏻ 加电中… PC=0";
    logLine("加电：PC=0 → BIOS 按 inode 扫描 TC-FS 目录…");
    drawMap();
    fileList();
    refreshCpu();
    await runLoop();
  } catch (e) {
    $("tc2-status").textContent = `❌ ${(e as Error).message}`;
  } finally {
    btn.disabled = false;
    powering = false;
  }
}

/** 单步 ×n：先停住运行中的循环，再让每个就绪任务各跑 n 条 */
async function step(n: number): Promise<void> {
  paused = true;
  if (!sys) {
    sys = buildTc2();
    fileRanges.length = 0;
    for (const e of sys.cold.list()) fileRanges.push({ name: e.nameText, s: e.start, e: e.start + e.len });
    drawMap();
    fileList();
    refreshCpu();
    logLine("冷态建机完成：PC=0，按「单步」逐条执行");
    $("tc2-status").textContent = "⏸ 冷态 · 单步就绪";
    return;
  }
  while (powering) await new Promise((res) => setTimeout(res, 16));  // 等渐进循环在片边界停下
  if (sys.sched.isAllDone()) {
    $("tc2-status").textContent = "已 HALT（目录尾 0=空）——重新加电可再跑";
    return;
  }
  sys.sched.runRound(n);
  drawScreen();
  drawMap();
  refreshCpu();
  $("tc2-status").textContent =
    `⏸ 单步 ×${n} · 累计 ${sys.sched.log.length} 条 · 亮格 ${countLit()}`;
}

/** 从暂停处继续跑完 */
async function cont(): Promise<void> {
  if (!sys) return;
  paused = false;
  powering = true;
  try { await runLoop(); } finally { powering = false; }
}

function pause(): void {
  if (!sys) return;
  paused = true;   // 运行中的渐进循环会在当前片边界停下
  $("tc2-status").textContent = `⏸ 暂停请求 · 累计 ${sys.sched.log.length} 条`;
}

/** 池格悬停检查器：地址 / 所属区块 / 三态值（+十进制，若为合法平衡串） */
function onMapHover(ev: MouseEvent): void {
  const el = $("tc2-hover");
  if (!sys) { el.textContent = ""; return; }
  const canvas = $("tc2-map") as HTMLCanvasElement;
  const rect = canvas.getBoundingClientRect();
  if (rect.width === 0) return;
  const x = (ev.clientX - rect.left) * (canvas.width / rect.width);
  const y = (ev.clientY - rect.top) * (canvas.height / rect.height);
  const cw = canvas.width / 81;
  const col = Math.floor(x / cw), row = Math.floor(y / cw);
  if (col < 0 || col > 80 || row < 0 || row > 8) { el.textContent = ""; return; }
  const idx = row * 81 + col;
  const rg = regionList.find((r) => idx >= r.base && idx < r.base + r.size);
  const v = sys.pool.raw.read(sys.pool.raw.indexToAddr(idx));
  let txt = `#${idx}（${rg ? rg.name : "自由空间"}）`;
  if (v === null) {
    txt += "：EMPTY（未写入）";
  } else {
    txt += `：${v}`;
    if (/^[T01]+$/.test(v)) {
      try { txt += `（=${fromBalancedTernary(v)}）`; } catch { /* 非平衡串（如名字格）只显示原文 */ }
    }
  }
  el.textContent = txt;
}

function bpSet(): void {
  const v = ($("tc2-bp") as HTMLInputElement).value.trim();
  const n = parseInt(v, 10);
  if (isNaN(n) || n < 0) { $("tc2-status").textContent = "❌ 断点需为非负十进制 PC"; return; }
  breakpoint = n;
  $("tc2-status").textContent = `⏸ 断点设在 PC=${n}（加电/续跑生效，命中即暂停）`;
}
function bpClear(): void {
  breakpoint = null;
  $("tc2-status").textContent = "断点已清除";
}

(window as unknown as Record<string, unknown>).tc2Boot = boot;
(window as unknown as Record<string, unknown>).tc2Step = step;
(window as unknown as Record<string, unknown>).tc2Cont = cont;
(window as unknown as Record<string, unknown>).tc2Pause = pause;
(window as unknown as Record<string, unknown>).tc2BpSet = bpSet;
(window as unknown as Record<string, unknown>).tc2BpClear = bpClear;

// 悬停检查器接线（canvas 常驻，监听器只挂一次）
($("tc2-map") as HTMLCanvasElement).addEventListener("mousemove", onMapHover);
($("tc2-map") as HTMLCanvasElement).addEventListener("mouseleave", () => { $("tc2-hover").textContent = ""; });

// 装载即自动加电
boot();
