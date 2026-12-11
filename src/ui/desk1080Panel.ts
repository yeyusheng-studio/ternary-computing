/**
 * desk1080Panel —— 三进制桌面 1080P 面板 v3
 *
 * 新增：窗口焦点（点击聚焦，聚焦窗口置顶+标题栏白色下划线）+ **键盘文字输入**
 *   TERM 窗口变成交互终端：键入命令（HELP/CLEAR/TIME/VER/ECHO）回车执行——
 *   键盘事件 → 焦点窗口（evFocus 池格路由）→ 输入缓冲 → 命令解释 → 输出回显。
 * A=SYS（系统信息+时钟）· B=PAD（绘图板）· C=TERM（交互终端）
 * 真文字渲染 = 核心 drawText（3×5 位图字体，写进窗口显存）
 */
import {
  buildDesktop1080, DW, DH, WW, WH, DESK1080,
  type TernaryDesktop1080, type WinId,
} from "../core/ternaryDesktop1080.js";
import { PackedTernaryMem } from "../core/packedTernaryMem.js";
import { MediaFS, Shell } from "../core/mediaFS.js";
import { toBalancedTernary, fromBalancedTernary } from "../core/ternary.js";
import { DeskMemory, SDR_MEMORY_CFG, DEFAULT_MEMORY_CFG } from "../core/deskMemory.js";
import { runTc2, SAMPLES, findSample } from "../core/tc2Runner.js";
import { registerGlyphRasterizer } from "../core/ternaryDesktop1080.js";
import { layoutLines, boxOfLine, cursorX, lineHasWide } from "../core/textLayout.js";

const $ = (id: string) => document.getElementById(id) as HTMLElement;

let desk: TernaryDesktop1080;
let canvas: HTMLCanvasElement;
let ctx: CanvasRenderingContext2D;
let drawing = false;
let lastDraw: [number, number] | null = null;
let dragWin: WinId | null = null;
let dragOff: [number, number] = [0, 0];
const bootAt = Date.now();
let lastClock = "";
let lastBlink = -1;
let dirty = true;

/* TERM 终端状态 */
let termLines: string[] = [
  "> BOOT TC-2 OK",
  "> POOL MOUNT 3^15",
  "> DESK V3: 3 WINDOWS",
  "> FONT 3X5 LOADED",
  "> MEDIA AT2/AT3/TCV4",
  "> DISK TDD V1 READY",
  "> TYPE HELP FOR CMDS",
];
let termInput = "";
const TERM_MAX = 28;            // 输出行容量（内容区 29 行，末行给输入）
let termHist: string[] = [];    // 命令历史（↑/↓ 翻阅）
let histIdx = -1;

/* NOTE 编辑器状态（窗口 E） */
let noteName = "note.txt";
let editCol = 0;               // 光标列（行内）
let noteLines = [
  "FOCUS THIS WINDOW AND TYPE",
  "ENTER = NEW LINE",
  "TERM: NOTE SAVE -> DISK",
];
let editLine = noteLines.length - 1;
let drnd = 987654321;

/* 桌面磁盘：独立于屏幕池的二态承载三态文件系统（TDD 叙事的设备分离） */
let deskDisk: PackedTernaryMem;
let deskMfs: MediaFS;
let deskShell: Shell;
let deskMem: DeskMemory;
let imeEl: HTMLInputElement | null = null;
let composing = false;
const glyphCache = new Map<string, { w: number; h: number; pixels: Int16Array } | null>();
const CJK_MAGIC = "TTTTTTTTT";   // −9841：CJK 对编码文件标记（旧 ASCII 文件首格为字符码，不含此值）

const textToCells = (s: string): string[] =>
  [...s].map(ch => toBalancedTernary(ch.charCodeAt(0)).padStart(9, "0"));
const cellsToText = (cells: string[]): string => {
  if (cells[0] === CJK_MAGIC) {
    let out = "";
    for (let i = 1; i + 1 < cells.length; i += 2)
      out += String.fromCodePoint(fromBalancedTernary(cells[i]) + fromBalancedTernary(cells[i + 1]) * 9842);
    return out;
  }
  return cells.map(c => String.fromCharCode(fromBalancedTernary(c))).join("");
};

const textToCellsSmart = (text: string): string[] => {
  const codes = [...text].map(ch => ch.codePointAt(0) ?? 63);
  const hasBig = codes.some(c => c > 9841);   // BMP 中文等超出 9-trit 格 → 对编码
  const out: string[] = [];
  if (hasBig) {
    out.push(CJK_MAGIC);
    for (const c of codes) {
      const hi = Math.floor(c / 9842), lo = c - hi * 9842;
      out.push(toBalancedTernary(lo).padStart(9, "0"));
      out.push(toBalancedTernary(hi).padStart(9, "0"));
    }
  } else {
    for (const c of codes) out.push(toBalancedTernary(c).padStart(9, "0"));
  }
  return out;
};

const cellsToTextSmart = (cells: string[]): string => {
  if (cells[0] === CJK_MAGIC) {
    let out = "";
    for (let i = 1; i + 1 < cells.length; i += 2)
      out += String.fromCodePoint(fromBalancedTernary(cells[i]) + fromBalancedTernary(cells[i + 1]) * 9842);
    return out;
  }
  return cells.map(c => String.fromCharCode(fromBalancedTernary(c))).join("");
};

/** CJK 字形光栅器：canvas fillText → 读像素 → 量化 WHITE → 9-trit 块（带缓存） */
function rasterizeCJK(ch: string) {
  if (glyphCache.has(ch)) return glyphCache.get(ch) ?? null;
  const S = 14;
  const cv = document.createElement("canvas");
  cv.width = S; cv.height = S;
  const c = cv.getContext("2d")!;
  c.clearRect(0, 0, S, S);
  c.fillStyle = "#ffffff";
  c.font = "13px sans-serif";
  c.textBaseline = "middle";
  const w = c.measureText(ch).width;
  c.fillText(ch, Math.max(0, (S - w) / 2), S / 2);
  const d = c.getImageData(0, 0, S, S).data;
  const pixels = new Int16Array(S * S);
  let ink = false;
  for (let i = 0; i < S * S; i++) {
    const lum = (d[i * 4] + d[i * 4 + 1] + d[i * 4 + 2]) / 3;
    if (d[i * 4 + 3] > 30 && lum > 90) { pixels[i] = WHITE; ink = true; }
  }
  const g = ink ? { w: S, h: S, pixels } : null;
  glyphCache.set(ch, g);
  return g;
}

const toT2 = (v: number): number => v <= -1 ? 0 : v === 0 ? 1 : 2;
/**
 * 灰度/彩度 → RGB27 值（参数 = 每通道 lv 0..13，13 为最亮）。
 * 修正（第 106 场）：旧实现每通道只放 1 个数字，与 rgb27ToRgba 的"每通道 3 trit"
 * 解码不一致——白色 (13,13,13) 解出 (20,20,20) 深灰，白字在深底上全程隐形。
 * 正确打包：每通道 lv → 3 位平衡三进制数字（各 +1 归 0..2），9 个数字按位权求和。
 */
const encLevel = (lv: number): [number, number, number] => {
  const t2 = Math.round(lv / 9);
  const rem = lv - t2 * 9;
  const t1 = Math.round(rem / 3);
  const t0 = rem - t1 * 3;
  return [t2 + 1, t1 + 1, t0 + 1];
};
const gray27 = (r: number, g: number, b: number): number => {
  const [d8, d7, d6] = encLevel(r);
  const [d5, d4, d3] = encLevel(g);
  const [d2, d1, d0] = encLevel(b);
  return d8 * 6561 + d7 * 2187 + d6 * 729 + d5 * 243 + d4 * 81 + d3 * 27 + d2 * 9 + d1 * 3 + d0 - 9841;
};
const WHITE = gray27(13, 13, 13);
const GREEN = gray27(2, 13, 4);
const AMBER = gray27(13, 10, 2);
const DIM = gray27(6, 6, 6);

/** 窗口内填充矩形（清行/画底用） */
function fillRect(id: WinId, x: number, y: number, w: number, h: number, color: number): void {
  for (let yy = y; yy < y + h; yy++)
    for (let xx = x; xx < x + w; xx++) desk.winPixel(id, xx, yy, color);
}

/* ---------- 窗口框架（标题栏 + 边框，不擦内容区） ---------- */

function drawWindowFrame(id: WinId): void {
  const w = desk.windows().find(v => v.id === id)!;
  const tb = id === "A" ? gray27(0, 2, 8) : id === "B" ? gray27(8, 6, 0) : id === "C" ? gray27(6, 4, 0) : gray27(3, 7, 5);
  fillRect(id, 0, 0, WW, 12, tb);
  // 边框（四周 2px，内容区以外）
  const frame = id === "A" ? gray27(0, 0, 13) : id === "B" ? gray27(10, 8, 2) : id === "C" ? gray27(8, 6, 0) : gray27(2, 8, 6);
  fillRect(id, 0, 12, 2, WH - 12, frame);
  fillRect(id, WW - 2, 12, 2, WH - 12, frame);
  fillRect(id, 0, WH - 2, WW, 2, frame);
  // 标题（聚焦=白，非聚焦=暗）
  desk.drawText(id, 6, 4, w.title, w.focused ? WHITE : DIM);
  // 关闭按钮
  fillRect(id, WW - 14, 2, 10, 9, gray27(13, 2, 2));
  desk.drawText(id, WW - 12, 4, "X", WHITE);
  // 聚焦指示：标题栏底部白线
  if (w.focused) fillRect(id, 0, 11, WW, 1, WHITE);
}

function drawWindowBg(id: WinId): void {
  const bg = id === "A" ? gray27(2, 4, 10) : id === "B" ? gray27(6, 6, 6) : id === "C" ? gray27(3, 3, 5) : gray27(2, 6, 5);
  fillRect(id, 2, 12, WW - 4, WH - 14, bg);
}

/* ---------- FILES 应用（窗口 D）：文件列表 + 点击选中 + 内容预览 ---------- */

let selectedFileIdx = 0;
let lastFileClick: { idx: number; t: number } | null = null;

/** 双击文件 → TERM 打开内容（并聚焦 TERM） */
function catToTerm(name: string): void {
  const f = deskMfs.list().find(v => v.name.toLowerCase() === name.toLowerCase());
  if (!f) { termLines.push(`CAT: 未找到 ${name}`); redrawTerm(); dirty = true; return; }
  termLines.push("> CAT " + f.name);
  const cells = deskMfs.load(f.name);
  if (cells) {
    for (const line of cellsToTextSmart(cells).split("\n").slice(0, 20)) termLines.push(line.slice(0, 88));
  } else {
    termLines.push("(读回为空)");
  }
  if (termLines.length > TERM_MAX) termLines = termLines.slice(-TERM_MAX);
  if (desk.getFocused() !== "C") {
    const prev = desk.getFocused();
    desk.setFocused("C");
    drawWindowFrame(prev);
    drawWindowFrame("C");
  }
  redrawTerm();
  dirty = true;
}

function drawFilesApp(): void {
  const files = deskMfs.list();
  const WHITE_ = WHITE, DIM_ = DIM;
  // 头
  desk.drawText("D", 6, 14, "FILES: " + files.length, WHITE_);
  desk.drawText("D", 6, 22, "----------------", DIM_);
  // 文件行（选中行反白：白底黑字）
  files.forEach((f, i) => {
    const y = 30 + i * 8;
    if (i === selectedFileIdx) {
      fillRect("D", 4, y - 1, WW - 8, 7, WHITE);
      desk.drawText("D", 6, y, (f.name + " " + f.type + " " + f.cells).slice(0, 86), gray27(0, 0, 0));
    } else {
      desk.drawText("D", 6, y, (f.name + " " + f.type + " " + f.cells).slice(0, 86), GREEN);
    }
  });
  // 预览（选中文件内容前 6 行）
  const previewY = 30 + Math.max(files.length, 8) * 8 + 8;
  fillRect("D", 4, previewY - 1, WW - 8, 7 * 6 + 2, gray27(3, 2, 6));
  desk.drawText("D", 6, previewY, "PREVIEW:", AMBER);
  if (files[selectedFileIdx]) {
    try {
      const cells = deskMfs.load(files[selectedFileIdx].name);
      if (cells) {
        const text = cellsToTextSmart(cells);
        text.split("\n").slice(0, 5).forEach((line, i) =>
          desk.drawText("D", 6, previewY + 8 + i * 8, line.slice(0, 86), WHITE_));
      }
    } catch { /* 读回失败静默 */ }
  }
}

/* ---------- 应用内容 ---------- */

function renderSysApp(): void {
  const lines = [
    "TC-2 DESKTOP V3",
    "POOL: 3^15 = 14348907",
    "SCREEN: 704X1024 RGB27",
    "WINDOWS: SYS/PAD/TERM",
    "FONT: 3X5 BITMAP 47",
    "MEDIA: AT2/AT3/TCV4",
    "VM AUDIO: 9 INST/SAMPLE",
    "DISK: TDD V1 4TRIT/BYTE",
    "FOCUS: EV-CELL 1642042",
    "",
    "ALL PIXELS ARE 9 TRIT",
  ];
  lines.forEach((s, i) => desk.drawText("A", 6, 16 + i * 8, s, WHITE));
}

function drawSysLive(): void {
  const now = new Date();
  const clock = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}:${String(now.getSeconds()).padStart(2, "0")}`;
  const up = Math.floor((Date.now() - bootAt) / 1000);
  const line = `TIME ${clock}  UP ${up}S`;
  fillRect("A", 6, 16 + 12 * 8, 220, 6, gray27(2, 4, 10));
  desk.drawText("A", 6, 16 + 12 * 8, line, GREEN);
  lastClock = clock;
}

function redrawTerm(): void {
  drawWindowBg("C");
  const visible = termLines.slice(-TERM_MAX + 1);
  visible.forEach((s, i) => desk.drawText("C", 6, 14 + i * 8, s, AMBER));
  // 输入行（末行固定）
  const inY = 14 + (TERM_MAX - 1) * 8;
  desk.drawText("C", 6, inY, "> " + termInput, GREEN);
  // 光标（由闪烁循环画）
  drawTermCursor();
}

function drawTermCursor(): void {
  const on = Math.floor(Date.now() / 500) % 2 === 0;
  const inY = 14 + (TERM_MAX - 1) * 8;
  const cx = 6 + 2 * 4 + termInput.length * 4;
  fillRect("C", cx, inY - 1, 4, 7, gray27(3, 3, 5));
  if (on) fillRect("C", cx, inY, 3, 5, GREEN);
  lastBlink = on ? 1 : 0;
}

const NOTE_MAX_LINES = 28;
const NOTE_MAX_PX = 344;          // E 窗内容区可用宽度（WW − 8）

/** 标题行（含文件名）可能含中文——首行起点随标题高度让位 */
function noteLayout() {
  const header = "[" + noteName + "]";
  const startY = lineHasWide(header) ? 30 : 24;
  return layoutLines(noteLines, startY, NOTE_MAX_LINES, NOTE_MAX_PX);
}

function drawNoteCursor(): void {
  const li = Math.min(editLine, noteLines.length - 1);
  if (editCol > (noteLines[li] ?? "").length) editCol = (noteLines[li] ?? "").length;
  const box = boxOfLine(noteLayout(), li);
  if (!box) return;
  const on = Math.floor(Date.now() / 500) % 2 === 0;
  const cx = 6 + cursorX(noteLines[li] ?? "", editCol);
  const cy = box.y + (box.wide ? 12 : 4);
  fillRect("E", cx, cy, 4, 2, gray27(2, 6, 5));
  if (on) fillRect("E", cx, cy, 3, 2, WHITE);
  lastBlink = on ? 1 : 0;
}

function redrawNote(): void {
  drawWindowBg("E");
  desk.drawText("E", 6, 14, "[" + noteName + "]", AMBER);
  const lay = noteLayout();
  for (const box of lay.boxes) desk.drawText("E", 6, box.y, box.text, WHITE);
  drawNoteCursor();
}

function noteOpen(name: string): void {
  const f = deskMfs.list().find(v => v.name.toLowerCase() === name.toLowerCase());
  if (!f) { termLines.push("NOTE: 未找到 " + name); redrawTerm(); dirty = true; return; }
  const cells = deskMfs.load(f.name);
  if (!cells) { termLines.push("NOTE: 读回为空"); redrawTerm(); dirty = true; return; }
  noteName = f.name;
  noteLines = cellsToTextSmart(cells).split("\n");
  editLine = noteLines.length - 1;
  redrawNote();
  dirty = true;
}

function noteSave(): void {
  if (deskMfs.list().find(v => v.name === noteName)) deskMfs.remove(noteName);
  const en = deskMfs.store(noteName, "text", textToCellsSmart(noteLines.join("\n")));
  noteLines.forEach((line, i) => { if (line.trim()) deskMem.learnLine(noteName, i + 1, line); });
  ensureMemoryMode();
  termLines.push(en ? "NOTE: 已保存 " + noteName + "（" + en.cells + " 格）" : "NOTE: 保存失败");
  saveDisk();
  redrawTerm();
  dirty = true;
}

/* ---------- TERM 命令解释器 ---------- */

/** 记忆库超过该行数时自动升级为 SDR（词袋编码）——实测 150 行重建约 130ms */
const SDR_THRESHOLD = 150;

/**
 * 记忆模式切换：
 *   aligned（默认）—— 位置对齐编码：内存省、前缀模糊可用，适合小库与锚定检索；
 *   sdr —— 词袋编码：600 行仍 92% 补全率，代价是内存（约 40MB@600 行）与词级粒度。
 */
function ensureMemoryMode(force?: "sdr" | "aligned"): void {
  const want = force ?? (deskMem.entries.length > SDR_THRESHOLD ? "sdr" : deskMem.cfg.encoding);
  if (want === deskMem.cfg.encoding) return;
  const st = deskMem.exportState();
  const cfg = want === "sdr" ? SDR_MEMORY_CFG : DEFAULT_MEMORY_CFG;
  const t0 = Date.now();
  deskMem = new DeskMemory(cfg);
  deskMem.importState(st);
  termLines.push(`🧠 记忆编码 → ${want.toUpperCase()}（${st.entries.length} 行重放，${Date.now() - t0}ms）`);
  dirty = true;
}

/** 磁盘 TDD 镜像 → localStorage（exportState = TDD 协议本身） */
function saveDisk(): void {
  try {
    localStorage.setItem("tdd-desk-disk", JSON.stringify(deskMfs.exportState()));
    localStorage.setItem("tdd-desk-mem", JSON.stringify(deskMem.exportState()));
    termLines.push("💾 磁盘+记忆已保存（TDD 镜像）");
  } catch (err) {
    termLines.push("💾 保存失败: " + (err instanceof Error ? err.message : String(err)));
  }
}

function submitTerm(): void {
  const cmd = termInput.trim();
  termInput = "";
  if (cmd.length > 0) { termHist.push(cmd); histIdx = -1; }
  termLines.push("> " + cmd);
  const up = cmd.toUpperCase();
  const pushOut = (text: string) => {
    for (const line of text.split("\n")) termLines.push(line.slice(0, 88));
  };
  if (up === "CLEAR") {
    termLines = [];
  } else if (up === "SAVE") {
    saveDisk();
  } else if (up === "HELP") {
    termLines.push("DISK: LS FREE RM INFO STATUS");
    termLines.push("TERM: CAT WRITE DEL SAVE COPY");
  termLines.push("TERM: RECALL <词> · MEM [SDR|ALIGN] · NOTE OPEN/SAVE");
  termLines.push("CODE: PROGS · RUN <程序名|文件.asm>");
    termLines.push("APP: CLEAR TIME VER ECHO");
  } else if (up === "TIME") {
    termLines.push(new Date().toLocaleTimeString());
  } else if (up === "VER") {
    termLines.push("TC-2 DESK V3 / SCREEN 3^15 + DISK 3^12");
  } else if (up.startsWith("ECHO ")) {
    termLines.push(cmd.slice(5));
  } else if (up.startsWith("WRITE ")) {
    const rest = cmd.slice(6).trim();
    const sp = rest.indexOf(" ");
    if (sp <= 0) { termLines.push("用法: WRITE <NAME> <TEXT>"); }
    else {
      const name = rest.slice(0, sp).toLowerCase();
      const content = rest.slice(sp + 1);
      if (deskMfs.list().find(v => v.name === name)) deskMfs.remove(name);
      const en = deskMfs.store(name, "text", textToCellsSmart(content));
      if (en) deskMem.learnLine(name, 1, content);
      ensureMemoryMode();
      termLines.push(en ? `已写入 ${name}（${en.cells} 格）` : "写入失败（空间不足?）");
      if (en) saveDisk();
    }
  } else if (up === "NOTE SAVE") {
    noteSave();
  } else if (up.startsWith("NOTE OPEN ")) {
    noteOpen(cmd.slice(10).trim());
  } else if (up.startsWith("DEL ")) {
    const r = deskShell.exec("rm " + cmd.slice(4).trim().toLowerCase());
    pushOut(r.output);
    if (r.ok) saveDisk();
  } else if (up.startsWith("COPY ")) {
    const name = cmd.slice(5).trim();
    const f = deskMfs.list().find(v => v.name.toLowerCase() === name.toLowerCase());
    if (!f) { termLines.push("COPY: 未找到 " + name); }
    else {
      const cells = deskMfs.load(f.name);
      const text = cells ? cellsToTextSmart(cells) : "";
      navigator.clipboard?.writeText(text)
        .then(() => { termLines.push(`已复制 ${f.name}（${text.length} 字符）到系统剪贴板`); dirty = true; })
        .catch(() => { termLines.push("复制失败（无剪贴板权限）"); dirty = true; });
    }
  } else if (up === "PROGS") {
    termLines.push("内置 TC-2 程序（RUN <名字>）：");
    for (const p of SAMPLES) termLines.push(`  ${p.name.padEnd(8)} ${p.title}`);
    termLines.push("也可 RUN <文件名.asm>（从磁盘读）");
  } else if (up.startsWith("RUN ")) {
    const arg = cmd.slice(4).trim();
    let source: string[] | null = null;
    let input: number[] | undefined;
    let label = arg;
    const sample = findSample(arg);
    if (sample) {
      source = sample.source;
      input = sample.input;
    } else {
      const f = deskMfs.list().find(v => v.name.toLowerCase() === arg.toLowerCase());
      if (f) {
        const cells = deskMfs.load(f.name);
        if (cells) {
          source = cellsToTextSmart(cells).split("\n").map(l => l.trim()).filter(Boolean);
          label = f.name;
        }
      }
    }
    if (!source) {
      termLines.push(`RUN: 未找到程序「${arg}」（PROGS 看内置）`);
    } else {
      const r = runTc2(source, { input });
      if (!r.ok) {
        termLines.push(`❌ TC-2 RUN ${label}: ${r.error}`);
      } else {
        termLines.push(`✅ TC-2 RUN ${label} · ${r.steps.toLocaleString()} 步 · ${r.ms}ms · ${r.halted ? "正常停机" : "已停止"}`);
        termLines.push(`输出（${r.output.length} 项，遇空止）: ${r.output.length ? r.output.join(" ") : "(无)"}`);
      }
    }
  } else if (up.startsWith("RECALL ")) {
    const kw = cmd.slice(7).trim();
    const ms = deskMem.recallKeyword(kw, 3);
    if (!ms.length || ms[0].anchor < 0.6) {
      termLines.push(`RECALL "${kw}": 无强匹配（试试 ASCII 词）`);
    } else {
      termLines.push(`RECALL "${kw}":`);
      for (const m of ms) if (m.anchor >= 0.6) termLines.push(` ${Math.round(m.anchor * 100)}% ${m.file}:${m.line} ${m.text.slice(0, 60)}`);
    }
  } else if (up === "MEM") {
    const ms = deskMem.stats();
    termLines.push(`记忆: ${ms.entries} 行 / ${ms.dim} 维 / 编码 ${deskMem.cfg.encoding.toUpperCase()}`);
    termLines.push(`支撑 ${ms.support} · 权重 ${ms.weights.toLocaleString()} · 稀疏 ${(ms.sparsity * 100).toFixed(1)}%`);
    termLines.push(`容量估算 ~${ms.capacityEst} 行 · 0=空 无零权 ✓`);
  } else if (up === "MEM SDR") {
    ensureMemoryMode("sdr");
    saveDisk();
  } else if (up === "MEM ALIGN") {
    ensureMemoryMode("aligned");
    saveDisk();
  } else if (up.startsWith("CAT ")) {
    const name = cmd.slice(4).trim();
    try {
      const f = deskMfs.list().find(v => v.name.toLowerCase() === name.toLowerCase());
      if (!f) { termLines.push(`CAT: 未找到 ${name}`); }
      else {
        const cells = deskMfs.load(f.name);
        if (cells) {
          const text = cellsToTextSmart(cells);
          pushOut(text);
          text.split("\n").forEach((line, i) => { if (line.trim()) deskMem.reinforceLine(f.name, i + 1, line); });
        }
        else termLines.push(`CAT: ${f.name} 读回为空`);
      }
    } catch (err) {
      termLines.push(`CAT 失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  } else if (up.length > 0) {
    // 其余交给真 Shell（LS / FREE / RM / INFO / STATUS...）——Shell 命令小写路由
    const r = deskShell.exec(cmd.toLowerCase());
    pushOut(r.output);
    if (up.startsWith("RM ") && r.ok) saveDisk();
  }
  if (termLines.length > TERM_MAX) termLines = termLines.slice(-TERM_MAX);
  redrawTerm();
}

/* ---------- 构建 ---------- */

function build(): void {
  desk = buildDesktop1080();
  canvas = $("desk1080-canvas") as HTMLCanvasElement;
  ctx = canvas.getContext("2d")!;

  // 桌面磁盘（独立池 3^12）+ 真 Shell——TDD 持久化：镜像存 localStorage，重启不丢
  deskDisk = new PackedTernaryMem(3 ** 12);
  deskMfs = new MediaFS({ raw: deskDisk }, 3 ** 12);
  deskShell = new Shell(deskMfs);
  deskMem = new DeskMemory();
  const savedMem = localStorage.getItem("tdd-desk-mem");
  if (savedMem) {
    try {
      const st = JSON.parse(savedMem);
      if (st.encoding === "sdr") deskMem = new DeskMemory(SDR_MEMORY_CFG);
      deskMem.importState(st);
    } catch (err) { console.warn("[desk] 记忆导入失败", err); }
  }
  const savedJson = localStorage.getItem("tdd-desk-disk");
  if (savedJson) {
    try {
      deskMfs.importState(JSON.parse(savedJson));
    } catch (err) {
      console.warn("[desk] TDD 镜像导入失败，重建默认盘", err);
    }
  }
  if (!deskMfs.list().length) {
    deskMfs.store("readme.txt", "text", textToCellsSmart(
      "TERNARY DESKTOP DISK\n" +
      "====================\n" +
      "THIS DISK LIVES IN A PACKED\n" +
      "TERNARY POOL (3^12 CELLS).\n" +
      "EVERY FILE CELL IS 9 TRIT.\n" +
      "PERSISTED AS TDD IMAGE.\n" +
      "\n" +
      "TRY: LS / FREE / INFO\n" +
      "     CAT README.TXT\n"));
    deskMfs.store("ver.txt", "text", textToCellsSmart(
      "TC-2 DESKTOP V3\n" +
      "MEDIA: AT2/AT3/TCV4\n" +
      "DISK: TDD V1 PROTOCOL\n" +
      "VM AUDIO: 9 INST/SAMPLE\n"));
  }

  // 壁纸：从样例解码帧量化
  const srcImg = document.querySelector<HTMLImageElement>("img[src*='ga-frame-decoded.png']");
  if (srcImg && srcImg.complete && srcImg.naturalWidth > 0) {
    const cv = document.createElement("canvas");
    cv.width = DW; cv.height = DH;
    const cc = cv.getContext("2d")!;
    cc.drawImage(srcImg, 0, 0, DW, DH);
    const rgba = cc.getImageData(0, 0, DW, DH).data;
    desk.setWallpaperFromPixels(rgba, DW, DH);
  } else {
    const wp = new Int16Array(DW * DH);
    for (let y = 0; y < DH; y++)
      for (let x = 0; x < DW; x++) {
        const lr = Math.max(0, Math.min(13, Math.round(x / DW * 26) - 13 + 6));
        const lg = Math.max(0, Math.min(13, Math.round(y / DH * 26) - 13 + 6));
        wp[y * DW + x] = gray27(lr, lg, 8);
      }
    desk.writeWallpaper(wp);
  }

  drawWindowBg("A"); drawWindowBg("B"); drawWindowBg("C"); drawWindowBg("D"); drawWindowBg("E");
  desk.windows().forEach(w => drawWindowFrame(w.id));
  renderSysApp();
  drawSysLive();
  redrawTerm();
  drawFilesApp();
  redrawNote();

  render();
  $("desk1080-status").textContent = "桌面 v3 · 点击聚焦 · TERM 可键入命令（HELP）· 拖拽/X 关闭";

  // CJK 字形光栅器注册（中文 → canvas 渲染 → 量化 → 9-trit 显存）
  registerGlyphRasterizer(rasterizeCJK);
  // 隐藏 IME 输入：系统输入法的 composition 落在这里，中转进桌面焦点窗口
  imeEl = document.createElement("input");
  imeEl.id = "desk1080-ime";
  imeEl.style.cssText = "position:absolute;left:-9999px;top:0;width:1px;height:1px;opacity:0;";
  document.body.appendChild(imeEl);
  imeEl.addEventListener("compositionstart", () => { composing = true; });
  imeEl.addEventListener("compositionend", (e) => {
    const t = (e as CompositionEvent).data ?? "";
    composing = false;
    if (imeEl) imeEl.value = "";
    if (!t || !desk) return;
    if (desk.getFocused() === "C") pasteIntoTerm(t);
    else if (desk.getFocused() === "E") pasteIntoNote(t);
    dirty = true;
  });

  const rafLoop = () => {
    const now = new Date();
    const clock = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}:${String(now.getSeconds()).padStart(2, "0")}`;
    if (clock !== lastClock) { drawSysLive(); dirty = true; }
    const blink = Math.floor(Date.now() / 500) % 2 === 0 ? 1 : 0;
    if (blink !== lastBlink) { drawTermCursor(); drawNoteCursor(); dirty = true; }
    if (dirty) { render(); dirty = false; }
    requestAnimationFrame(rafLoop);
  };
  requestAnimationFrame(rafLoop);
}

function render(): void {
  drawFilesApp();   // FILES 窗口随渲染自动刷新（TERM 建删文件后同步）
  const fb = desk.composite();

  // 任务栏：底部 8 行 + 三窗口指示灯（聚焦窗口加亮）+ 时钟闪烁
  const TASK_H = 8, TASK_Y = DH - TASK_H;
  for (let y = TASK_Y; y < DH; y++)
    for (let x = 0; x < DW; x++)
      fb[y * DW + x] = gray27(4, 4, 6);
  const wins = desk.windows();
  for (let i = 0; i < wins.length; i++) {
    const w = wins[i];
    const bx = 4 + i * 48;
    const btn = w.visible ? (w.focused ? gray27(12, 12, 13) : gray27(8, 8, 10)) : gray27(2, 2, 4);
    for (let y = TASK_Y + 1; y < DH - 1; y++)
      for (let x = bx; x < bx + 42 && x < DW; x++)
        fb[y * DW + x] = btn;
    if (w.visible)
      for (let x = bx; x < bx + 42 && x < DW; x++)
        fb[(TASK_Y + 1) * DW + x] = gray27(10, 10, 14);
  }
  if (Math.floor(Date.now() / 1000) % 2 === 0)
    for (let y = TASK_Y + 2; y < DH - 2; y++)
      for (let x = DW - 12; x < DW - 4; x++)
        fb[y * DW + x] = gray27(10, 10, 12);

  // 鼠标光标 5×5 白十字
  const [mx, my] = desk.getMouse();
  if (mx >= 0 && my >= 0 && my < TASK_Y) {
    for (let d = -2; d <= 2; d++) {
      const px = mx + d, py = my;
      if (px >= 0 && px < DW && py >= 0 && py < DH) fb[py * DW + px] = WHITE;
      const py2 = my + d;
      if (py2 >= 0 && py2 < DH && mx >= 0 && mx < DW) fb[py2 * DW + mx] = WHITE;
    }
  }

  const rgba = desk.fbToRgba();
  ctx.putImageData(new ImageData(new Uint8ClampedArray(rgba), DW, DH), 0, 0);

  $("desk1080-status").textContent =
    wins.map(w => `${w.id}${w.focused ? "◈" : w.visible ? "👁" : "🚫"}`).join(" ") +
    ` · 键盘→${desk.getFocused()} · 任务栏${wins.filter(w => w.visible).length}/${wins.length}` +
    (dragWin ? ` · 拖拽 ${dragWin}` : "");
}

function canvasPos(e: MouseEvent): [number, number] {
  const rect = canvas.getBoundingClientRect();
  const x = Math.floor((e.clientX - rect.left) / rect.width * DW);
  const y = Math.floor((e.clientY - rect.top) / rect.height * DH);
  return [Math.max(0, Math.min(DW - 1, x)), Math.max(0, Math.min(DH - 1, y))];
}

function hitTitleBar(x: number, y: number, win: { x: number; y: number; w: number; h: number; visible: boolean }): boolean {
  return win.visible && x >= win.x && x < win.x + win.w && y >= win.y && y < win.y + 12;
}

/** 点击落点属于哪个窗口（可见窗口，后绘制者优先 = 焦点优先） */
function hitWindow(x: number, y: number): WinId | null {
  const wins = desk.windows();
  const focus = desk.getFocused();
  const order = [...wins.filter(w => w.id !== focus), ...wins.filter(w => w.id === focus)];
  for (let i = order.length - 1; i >= 0; i--) {
    const w = order[i];
    if (w.visible && x >= w.x && x < w.x + w.w && y >= w.y && y < w.y + w.h) return w.id;
  }
  return null;
}

(window as unknown as Record<string, unknown>).desk1080Move = (e: MouseEvent) => {
  if (!desk) return;
  const [x, y] = canvasPos(e);
  desk.mouse(x, y, 0);

  if (dragWin) {
    const nx = Math.max(0, Math.min(DW - WW, x - dragOff[0]));
    const ny = Math.max(0, Math.min(DH - WH, y - dragOff[1]));
    desk.setWinPos(dragWin, nx, ny);
  }

  if (drawing) {
    const wb = desk.windows()[1];
    const lx = x - wb.x, ly = y - wb.y;
    if (lx >= 2 && lx < WW - 2 && ly >= 12 && ly < WH - 2) {
      if (lastDraw) {
        const steps = Math.max(Math.abs(lx - lastDraw[0]), Math.abs(ly - lastDraw[1]), 1);
        for (let s = 0; s <= steps; s++) {
          const px = Math.round(lastDraw[0] + (lx - lastDraw[0]) * s / steps);
          const py = Math.round(lastDraw[1] + (ly - lastDraw[1]) * s / steps);
          desk.winPixel("B", px, py, WHITE);
        }
      } else {
        desk.winPixel("B", lx, ly, WHITE);
      }
      lastDraw = [lx, ly];
    } else { lastDraw = null; }
  }

  dirty = true;
};

(window as unknown as Record<string, unknown>).desk1080Down = (e: MouseEvent) => {
  if (!desk) return;
  const [x, y] = canvasPos(e);
  desk.mouse(x, y, 1);

  // 点击聚焦（任何窗口区域）
  const hit = hitWindow(x, y);
  if (hit && desk.getFocused() !== hit) {
    const prev = desk.getFocused();
    desk.setFocused(hit);
    drawWindowFrame(prev);
    drawWindowFrame(hit);
    dirty = true;
  }

  // 标题栏：关闭按钮 / 拖拽
  const wins = desk.windows();
  for (let i = wins.length - 1; i >= 0; i--) {
    const w = wins[i];
    if (!w.visible) continue;
    if (hitTitleBar(x, y, w)) {
      const lx = x - w.x, ly = y - w.y;
      if (lx >= WW - 16 && ly <= 11) {
        desk.setWinVisible(w.id, false);
        dirty = true;
        return;
      }
      dragWin = w.id;
      dragOff = [lx, ly];
      return;
    }
  }

  // 隐藏 IME 输入保持聚焦（系统输入法可用）
  if (imeEl) imeEl.focus({ preventScroll: true });

  // 绘图板（B）内容区点击起笔
  const wb = wins[1];
  if (wb.visible && x >= wb.x + 2 && x < wb.x + WW - 2 && y >= wb.y + 12 && y < wb.y + WH - 2) {
    drawing = true;
    lastDraw = [x - wb.x, y - wb.y];
  }

  // FILES（D）内容区点击选文件；双击 → TERM 打开内容
  if (hit === "D") {
    const wd = wins[3];
    const ly = y - wd.y;
    if (ly >= 30) {
      const idx = Math.floor((ly - 30) / 8);
      const files = deskMfs.list();
      if (idx >= 0 && idx < files.length) {
        const now = Date.now();
        if (lastFileClick && lastFileClick.idx === idx && now - lastFileClick.t < 400) {
          catToTerm(files[idx].name);       // 双击 → 联动 TERM
          lastFileClick = null;
        } else {
          lastFileClick = { idx, t: now };
          if (idx !== selectedFileIdx) {
            selectedFileIdx = idx;
            dirty = true;
          }
        }
      }
    }
  }

  dirty = true;
};

/** 键盘 → 焦点窗口（TERM 交互终端） */
/** 剪贴板粘贴 → TERM 输入（Ctrl+V 系统事件 + 测试钩子共用） */
function pasteIntoTerm(text: string): void {
  if (!desk || desk.getFocused() !== "C") return;
  const filtered = [...text].filter(ch => { const c = ch.codePointAt(0) ?? 0; return c >= 32; }).join("");
  termInput = (termInput + filtered).slice(0, 76);
  redrawTerm();
  dirty = true;
}
function pasteIntoNote(text: string): void {
  const parts = text.toUpperCase().split("\n")
    .map(l => [...l].filter(ch => { const c = ch.codePointAt(0) ?? 0; return c >= 32; }).join("").slice(0, 86));
  for (const p of parts) { noteLines.splice(editLine + 1, 0, p); editLine++; }
  if (noteLines.length > 200) { noteLines = noteLines.slice(-200); editLine = noteLines.length - 1; }
  redrawNote();
  dirty = true;
}

document.addEventListener("paste", (e: ClipboardEvent) => {
  if (!desk) return;
  const t = e.clipboardData?.getData("text") ?? "";
  if (!t) return;
  if (desk.getFocused() === "C") { pasteIntoTerm(t); e.preventDefault(); }
  else if (desk.getFocused() === "E") { pasteIntoNote(t); e.preventDefault(); }
});

document.addEventListener("keydown", (e: KeyboardEvent) => {
  if (!desk) return;
  const t = e.target as HTMLElement | null;
  if (composing) return;
  if (t && t !== imeEl && (t.tagName === "INPUT" || t.tagName === "TEXTAREA")) return;
  const keyFocus = desk.getFocused();
  if (keyFocus !== "C" && keyFocus !== "E") return;

  desk.key(e.key.charCodeAt(0) || 0);   // 池事件端口（硬件路径）

  /* NOTE 编辑器（窗口 E）——光标自由移动 + 行内编辑 */
  if (keyFocus === "E") {
    if ((noteLines[editLine] ?? "").length < editCol) editCol = (noteLines[editLine] ?? "").length;
    if (e.ctrlKey && (e.key === "c" || e.key === "C")) {
      navigator.clipboard?.writeText(noteLines.join("\n"))
        .then(() => { termLines.push("已复制 NOTE 全文到系统剪贴板"); dirty = true; })
        .catch(() => { termLines.push("复制失败（无剪贴板权限）"); dirty = true; });
      e.preventDefault(); return;
    }
    if (e.key === "Enter") {
      const cur = noteLines[editLine] ?? "";
      noteLines[editLine] = cur.slice(0, editCol);
      noteLines.splice(editLine + 1, 0, cur.slice(editCol));
      editLine++; editCol = 0;
      if (noteLines.length > 200) { noteLines = noteLines.slice(-200); editLine = noteLines.length - 1; }
      redrawNote(); dirty = true; e.preventDefault(); return;
    }
    if (e.key === "Backspace") {
      const cur = noteLines[editLine] ?? "";
      if (editCol > 0) { noteLines[editLine] = cur.slice(0, editCol - 1) + cur.slice(editCol); editCol--; }
      else if (editLine > 0) { editLine--; editCol = (noteLines[editLine] ?? "").length; noteLines[editLine] += cur; noteLines.splice(editLine + 1, 1); }
      redrawNote(); dirty = true; e.preventDefault(); return;
    }
    if (e.key === "ArrowLeft") {
      if (editCol > 0) editCol--;
      else if (editLine > 0) { editLine--; editCol = (noteLines[editLine] ?? "").length; }
      redrawNote(); dirty = true; e.preventDefault(); return;
    }
    if (e.key === "ArrowRight") {
      const len = (noteLines[editLine] ?? "").length;
      if (editCol < len) editCol++;
      else if (editLine < noteLines.length - 1) { editLine++; editCol = 0; }
      redrawNote(); dirty = true; e.preventDefault(); return;
    }
    if (e.key === "ArrowUp") { editLine = Math.max(0, editLine - 1); editCol = Math.min(editCol, (noteLines[editLine] ?? "").length); redrawNote(); dirty = true; e.preventDefault(); return; }
    if (e.key === "ArrowDown") { editLine = Math.min(noteLines.length - 1, editLine + 1); editCol = Math.min(editCol, (noteLines[editLine] ?? "").length); redrawNote(); dirty = true; e.preventDefault(); return; }
    if (e.key.length === 1 && !e.ctrlKey && /[a-z0-9 ,.:?!*+=()#%\/<>'\-^_]/i.test(e.key)) {
      const cur = noteLines[editLine] ?? "";
      if (cur.length < 86) { noteLines[editLine] = cur.slice(0, editCol) + e.key.toUpperCase() + cur.slice(editCol); editCol++; }
      redrawNote(); dirty = true; e.preventDefault(); return;
    }
    return;
  }

  /* TERM 终端（窗口 C） */
  if (e.key === "Enter") {
    submitTerm();
    dirty = true;
    e.preventDefault();
    return;
  }
  if (e.key === "Backspace") {
    termInput = termInput.slice(0, -1);
    redrawTerm();
    dirty = true;
    e.preventDefault();
    return;
  }
  if (e.key === "ArrowUp") {
    if (termHist.length > 0) {
      histIdx = histIdx < 0 ? termHist.length - 1 : Math.max(0, histIdx - 1);
      termInput = termHist[histIdx];
      redrawTerm();
      dirty = true;
      e.preventDefault();
    }
    return;
  }
  if (e.key === "ArrowDown") {
    if (histIdx >= 0) {
      histIdx = Math.min(termHist.length, histIdx + 1);
      termInput = histIdx === termHist.length ? "" : termHist[histIdx];
      redrawTerm();
      dirty = true;
      e.preventDefault();
    }
    return;
  }
  if (e.key.length === 1 && /[a-z0-9 ,.:?!*+=()#%\/<>'\-^_]/i.test(e.key)) {
    if (termInput.length < 76) termInput += e.key.toUpperCase();
    redrawTerm();
    dirty = true;
    e.preventDefault();
  }
});

document.addEventListener("mouseup", () => {
  dragWin = null;
  drawing = false;
  lastDraw = null;
});

const toggleWin = (id: WinId) => () => {
  const w = desk.windows().find(v => v.id === id);
  if (w) desk.setWinVisible(id, !w.visible);
  dirty = true;
};
(window as unknown as Record<string, unknown>).desk1080ToggleA = toggleWin("A");
(window as unknown as Record<string, unknown>).desk1080ToggleB = toggleWin("B");
(window as unknown as Record<string, unknown>).desk1080ToggleC = toggleWin("C");
(window as unknown as Record<string, unknown>).desk1080ToggleD = toggleWin("D");
(window as unknown as Record<string, unknown>).desk1080ToggleE = toggleWin("E");
(window as unknown as Record<string, unknown>).desk1080RandClick = () => {
  if (!desk) return;
  desk.mouse(Math.floor(Math.random() * DW), Math.floor(Math.random() * DH), 1);
  dirty = true;
};
/* 测试钩子：状态快照 + 强制渲染（隐藏标签页 rAF 节流时用） */
(window as unknown as Record<string, unknown>).__desk1080State = () => ({
  focused: desk.getFocused(),
  input: termInput,
  last: termLines[termLines.length - 1] ?? "",
  tail: termLines.slice(-8),
  lineCount: termLines.length,
  noteName,
  noteTail: noteLines.slice(-3),
});
(window as unknown as Record<string, unknown>).__desk1080Force = () => { dirty = true; render(); };
(window as unknown as Record<string, unknown>).__desk1080Paste = (t: string) => pasteIntoTerm(t);
(window as unknown as Record<string, unknown>).__desk1080Probe = () => {
  const r = (base: number) => desk.pool.readValueAt(base);
  const at = (i: number) => desk.pool.readValueAt(DESK1080.winA + i);
  return {
    focus: r(DESK1080.evFocus),
    winATable: [r(DESK1080.winATable), r(DESK1080.winATable + 1), r(DESK1080.winATable + 2)],
    winA_vram00: at(0),
    winA_vramTextRow: [at(16 * WW + 6), at(16 * WW + 7), at(16 * WW + 8)],
    fb00: r(DESK1080.fb),
    fbTitleArea: r(DESK1080.fb + 134 * DW + 186),
    wall00: r(DESK1080.wallpaper),
  };
};

build();
