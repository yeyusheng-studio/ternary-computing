/**
 * TC-1 三进制一号机面板
 *
 * 三进制自己的"机"：存储层（TernaryMem，0=空）+ 执行层（TernaryVM2 带内存）
 * 内存可视化：81 字 = 9×9 网格，平衡三进制地址 -40..40，0 在正中
 *
 * 演示程序"找最大值"用 0 作终止符——读空内存得 0，循环天然结束。
 * 这是二进制没有的语义：内存"空"是一种状态，程序可以直接检测它。
 */

import { TernaryVM2, toTern } from "../core/ternaryVM.js";
import { TernaryMem } from "../core/ternaryMem.js";
import { fromBalancedTernary } from "../core/ternary.js";
import { assemble } from "../core/tritAsm.js";
import { TernaryLayeredModel } from "../core/ternaryModel.js";
import {
  serializeProgram, parseProgram,
  saveToLocal, loadFromLocal, loadAll, removeFromLocal,
} from "../core/tritProgramStore.js";

const $ = (id: string) => document.getElementById(id) as HTMLElement;

/** TC-1 演示程序 7：记忆外设（三态场接 VM，MLEARN/MRECALL） */
export const PROGRAM_MEM: string[] = [
  "; 记忆外设：三态场接 VM（ISA v1.6）",
  "; 学一条记忆 1T0，再用残缺 1T 联想回 1T0",
  "; 记忆=注意力：联想结果写回 R1",
  "LOAD R0, 1T0",
  "MLEARN R0",
  "LOAD R0, 1T",
  "MRECALL R0, R1",
  "HALT",
];

/** TC-1 演示程序 6：三态符号 FSM（表驱动转移表 + TESTE 空终止） */
export const PROGRAM_FSM: string[] = [
  "; 三态符号 FSM：读一串 trit，判断整体符号（负/零/正）",
  "; 状态：T=负 0=零 1=正；从 ZERO 出发",
  "; 转移表 9 槽（状态×输入）：槽=(s+1)*3+(x+1)",
  "; 槽内容：T T T T 0 1 1 1 1",
  "; 核心展示：",
  ";   · 空≠0：输入串用「空」当终止符（TESTE 检测），串里的 0 是合法值",
  ";   · 二进制内存初始全 0，做不到「未初始化」标记",
  ".def TBL, 1T0",
  ".def S0, 1T0",
  ".def S1, 1T1",
  ".def S2, 10T",
  ".def S3, 100",
  ".def S4, 101",
  ".def S5, 11T",
  ".def S6, 110",
  ".def S7, 111",
  ".def S8, 1TTT",
  ".macro put v, addr",
  "LOAD R0, $v",
  "STORE [$addr], R0",
  ".endm",
  "put T, S0",
  "put T, S1",
  "put T, S2",
  "put T, S3",
  "put 0, S4",
  "put 1, S5",
  "put 1, S6",
  "put 1, S7",
  "put 1, S8",
  "",
  "; 输入串 1T0T（=17 正）：地址 20(1T1T) 起",
  "LOAD R0, 1",
  "STORE [1T1T], R0",
  "LOAD R0, T",
  "STORE [1T10], R0",
  "LOAD R0, 0",
  "STORE [1T11], R0",
  "LOAD R0, T",
  "STORE [10TT], R0",
  "",
  "; 主循环：状态 R0，指针 R1",
  "LOAD R0, 0",
  "LOAD R1, 1T1T",
  "loop:",
  "TESTE R2, [R1]",
  "JN   R2, done",
  "LOAD R2, [R1]",
  "LOAD R3, 3",
  "ADD  R0, 1",
  "MUL  R0, R3",
  "ADD  R0, 1",
  "ADD  R0, R2",
  "LOAD R3, TBL",
  "ADD  R0, R3",
  "LOAD R0, [R0]",
  "ADD  R1, 1",
  "JMP  loop",
  "done:",
  "; 最终状态 R0 = T/0/1 → 负/零/正",
  "HALT",
];

/** TC-1 演示程序 5：三态符号分发器（表驱动，JMPR 查表跳转） */
export const PROGRAM_TABLE: string[] = [
  "; 三态符号分发器：CMP 一次给三态 → 查内存表 → 三向跳转",
  "; 二进制要两次比较+标志链；三进制一次 CMP + 一次查表",
  "; 测试数存内存地址 8（十进制），默认 +5 → 正处理",
  ".def TBL, 1T0",
  ".label FN_NEG",
  ".label FN_ZERO",
  ".label FN_POS",
  "",
  "; 建表：三个函数入口行号 → 内存 5,6,7（TBL-1/TBL/TBL+1）",
  "LOAD R0, FN_NEG",
  "STORE [1TT], R0",
  "LOAD R0, FN_ZERO",
  "STORE [1T0], R0",
  "LOAD R0, FN_POS",
  "STORE [1T1], R0",
  "",
  "; 分发：测试数 → CMP → 符号查表 → JMPR",
  "LOAD R0, [10]",
  "CMP R0, 0",
  "LOAD R1, TBL",
  "ADD R1, R3",
  "LOAD R0, [R1]",
  "JMPR R0",
  "",
  "FN_NEG:",
  "LOAD R2, T",
  "HALT",
  "FN_ZERO:",
  "LOAD R2, 0",
  "HALT",
  "FN_POS:",
  "LOAD R2, 1",
  "HALT",
];

/** TC-1 演示程序 4：宏 + 常量写的找最大值（TritAsm 演示） */
export const PROGRAM_ASM: string[] = [
  "; 用汇编器写找最大值：.def 常量 + .macro 宏",
  ".def TERM, 0",
  "",
  ".macro put addr, val",
  "LOAD R0, $val",
  "STORE [$addr], R0",
  ".endm",
  "",
  "put 1, 5",
  "put 1T, 3",
  "put 10, 4",
  "put 11, 1",
  "put 1TT, 2",
  "put 1T0, TERM",
  "",
  "LOAD R2, 0",
  "LOAD R0, 1",
  "scan:",
  "LOAD R1, [R0]",
  "JZ  R1, done",
  "CMP R1, R2",
  "JN  R3, skip",
  "MOV R2, R1",
  "skip:",
  "ADD R0, 1",
  "JMP scan",
  "done:",
  "HALT",
];

/** TC-1 演示程序：找最大值（0=终止符） */
export const PROGRAM_MAX: string[] = [
  "; 找最大值：数组存于地址 1..1TT（1,2,3,4,5），0 终止符在 1T0（6）",
  "; 数组：5, 3, 4, 1, 2 → 最大值 5 → R2",
  "; 地址连续存放，0 终止符紧跟其后——扫描从地址 1 开始 +1 递增，读到 0 结束",
  "LOAD R0, 5",
  "STORE [1], R0",
  "LOAD R0, 3",
  "STORE [1T], R0",
  "LOAD R0, 4",
  "STORE [10], R0",
  "LOAD R0, 1",
  "STORE [11], R0",
  "LOAD R0, 2",
  "STORE [1TT], R0",
  "LOAD R0, 0",
  "STORE [1T0], R0",
  "",
  "LOAD R2, 0",
  "LOAD R0, 1",
  "scan:",
  "LOAD R1, [R0]",
  "JZ  R1, done",
  "CMP R1, R2",
  "JN  R3, skip",
  "MOV R2, R1",
  "skip:",
  "ADD R0, 1",
  "JMP scan",
  "done:",
  "HALT",
];

/** TC-1 演示程序 3：递归阶乘 fact(5)=120（CALL/RET，三进制自己的调用约定） */
export const PROGRAM_FACT: string[] = [
  "; 递归阶乘 fact(5) = 120",
  "; 调用约定：参数 R0，返回值 R0",
  "; fact(n): n<=1 → 1；否则 n × fact(n-1)",
  "; 扁平栈：返回地址和局部 n 都压在负地址区，函数自己弹干净",
  "LOAD R0, 5",
  "CALL fact",
  "STORE [1], R0",
  "HALT",
  "fact:",
  "CMP R0, 1",
  "JP  R3, recurse",
  "LOAD R0, 1",
  "RET",
  "recurse:",
  "PUSH R0",
  "SUB  R0, 1",
  "CALL fact",
  "POP  R1",
  "MUL  R0, R1",
  "RET",
];

/** TC-1 演示程序 2：表达式求值 (1+2)×3-4=5（RPN，用三进制栈） */
export const PROGRAM_EXPR: string[] = [
  "; 表达式 (1+2)×3-4 = 5",
  "; RPN 后缀：1 2 + 3 × 4 −，用栈求值",
  "; 栈向负地址生长，0=栈底哨兵",
  "LOAD R0, 1",
  "PUSH R0",
  "LOAD R0, 2",
  "PUSH R0",
  "POP R1",
  "POP R0",
  "ADD R0, R1",
  "PUSH R0",
  "LOAD R0, 3",
  "PUSH R0",
  "POP R1",
  "POP R0",
  "MUL R0, R1",
  "PUSH R0",
  "LOAD R0, 4",
  "PUSH R0",
  "POP R1",
  "POP R0",
  "SUB R0, R1",
  "PUSH R0",
  "POP R2",
  "HALT",
];

let tcVM: TernaryVM2 | null = null;
let tcMem: TernaryMem;
let tcModel: TernaryLayeredModel | null = null;

const GRID = 9;
const CELL = 40;

function renderRegs() {
  if (!tcVM) return;
  const s = tcVM.stateSnap;
  const names = ["R0", "R1", "R2", "R3"] as const;
  let html = "";
  for (const n of names) {
    const v = s.regs[n];
    let dec = "—";
    try { dec = String(fromBalancedTernary(v)); } catch { /* ignore */ }
    html += `<div class="vm-reg"><b>${n}</b> = <span class="t">${v}</span> <span class="dim">(${dec})</span></div>`;
  }
  html += `<div class="vm-reg"><b>SP</b> = <span class="t">${toTern(s.sp)}</span> <span class="dim">(栈顶，0=栈底哨兵)</span></div>`;
  $("tc-regs").innerHTML = html;
  $("tc-status").textContent = `PC=${s.pc} ${s.running ? "运行中" : "已停止"} ${s.lastOp ? "| " + s.lastOp : ""}`;
  $("tc-trace").innerHTML = s.trace.slice(-14).map((t) => `<div>${t}</div>`).join("");
}

function renderStats() {
  $("tc-stats").innerHTML =
    `已写 <b style="color:#22c55e">${tcMem.writtenCount}</b> 格 · ` +
    `空 <b style="color:#8b949e">${tcMem.emptyCount}</b> 格 · ` +
    `寻址 3<sup>4</sup> = 81 字（地址 -40..40，0 在正中）`;
}

function renderMem() {
  const canvas = $("tc-mem") as HTMLCanvasElement;
  const ctx = canvas.getContext("2d")!;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const dump = tcMem.dump();
  for (let i = 0; i < dump.length; i++) {
    const row = Math.floor(i / GRID);
    const col = i % GRID;
    const x = col * CELL;
    const y = row * CELL;
    const e = dump[i];
    let fill = "#0d1117";
    if (e.written) {
      const v = fromBalancedTernary(e.value as string);
      fill = v > 0 ? "#1f6f3a" : v < 0 ? "#7a2a26" : "#3b4252";
    }
    ctx.fillStyle = fill;
    ctx.fillRect(x + 1, y + 1, CELL - 2, CELL - 2);
    ctx.strokeStyle = e.written ? "#2d3646" : "#1c2333";
    ctx.setLineDash(e.written ? [] : [3, 3]);
    ctx.strokeRect(x + 1, y + 1, CELL - 2, CELL - 2);
    ctx.setLineDash([]);
  }
  // 中心（地址 0）画标记
  const cx = GRID / 2 * CELL, cy = GRID / 2 * CELL;
  ctx.fillStyle = "#7c6cf0";
  ctx.beginPath();
  ctx.arc(cx, cy, 4, 0, Math.PI * 2);
  ctx.fill();
}

/** 汇编源码（.def/.macro 展开）→ 纯指令行 */
function asmSource(src: string): { lines: string[]; ok: boolean; errors: string[] } {
  const r = assemble(src);
  if (!r.ok) {
    alert(`汇编错误：\n${r.errors.join("\n")}`);
    return { lines: [], ok: false, errors: r.errors };
  }
  return { lines: r.lines, ok: true, errors: [] };
}

function build() {
  const src = ($("tc-program") as HTMLTextAreaElement).value;
  const asm = asmSource(src);
  if (!asm.ok) return;
  tcMem = new TernaryMem();
  tcVM = new TernaryVM2(asm.lines, {}, tcMem, tcModel);
}

/** 显示汇编展开结果 */
function tcAsm() {
  const src = ($("tc-program") as HTMLTextAreaElement).value;
  const asm = asmSource(src);
  if (!asm.ok) return;
  const stats = assemble(src);
  $("tc-asm-out").style.display = "block";
  $("tc-asm-out").textContent = `汇编结果：宏展开 ${stats.macrosExpanded} 次，常量 ${stats.constantsDefined} 个\n\n${asm.lines.join("\n")}`;
}

function render() {
  renderRegs();
  renderStats();
  renderMem();
}

function tcRun() {
  build();
  // 测试数（表驱动示例用）：写入内存地址 10（=3）
  const t = $("tc-test") as HTMLInputElement;
  if (t && t.value !== "") {
    const n = Number(t.value);
    if (Number.isFinite(n)) tcMem.write("10", toTern(n));
  }
  const r = tcVM!.run();
  render();
  if (!r.ok) alert(`运行错误：${r.msg}`);
}

function tcStep() {
  if (!tcVM) build();
  tcVM!.step();
  render();
}

function tcReset() {
  build();
  render();
}

function tcLoadDefault() {
  ($("tc-program") as HTMLTextAreaElement).value = PROGRAM_MAX.join("\n");
  build();
  render();
  $("tc-status").textContent = "已载入「找最大值」——0 作终止符，读空内存得 0，循环天然结束";
}

function tcLoadExpr() {
  ($("tc-program") as HTMLTextAreaElement).value = PROGRAM_EXPR.join("\n");
  build();
  render();
  $("tc-status").textContent = "已载入「表达式求值」——(1+2)×3-4=5，用三进制栈（负地址区）";
}

function tcLoadFact() {
  ($("tc-program") as HTMLTextAreaElement).value = PROGRAM_FACT.join("\n");
  build();
  render();
  $("tc-status").textContent = "已载入「递归阶乘」——fact(5)=120，CALL/RET，返回地址压栈，参数R0返回值R0";
}

function tcLoadAsm() {
  ($("tc-program") as HTMLTextAreaElement).value = PROGRAM_ASM.join("\n");
  build();
  render();
  $("tc-status").textContent = "已载入「宏示例」——.def 常量 + .macro 宏，点「汇编展开」看效果";
  tcAsm();
}

function tcLoadTable() {
  ($("tc-program") as HTMLTextAreaElement).value = PROGRAM_TABLE.join("\n");
  ($("tc-test") as HTMLInputElement).value = "5";
  build();
  tcMem.write("10", toTern(5));
  render();
  $("tc-status").textContent = "已载入「三态符号分发」——CMP 一次给三态，查内存表三向跳转。改测试数（正/负/零）再运行，看 R2 输出";
}

function tcLoadFsm() {
  ($("tc-program") as HTMLTextAreaElement).value = PROGRAM_FSM.join("\n");
  build();
  render();
  $("tc-status").textContent = "已载入「三态符号 FSM」——转移表 9 槽 + TESTE 空终止。输入串 1T0T(正)，最终 R0=T/0/1=负/零/正";
  tcAsm();
}

function tcLoadMem() {
  ($("tc-program") as HTMLTextAreaElement).value = PROGRAM_MEM.join("\n");
  // 注入三态场模型（记忆外设）
  tcMem = new TernaryMem();
  tcModel = new TernaryLayeredModel(4);
  tcVM = new TernaryVM2(assemble(PROGRAM_MEM.join("\n")).lines, {}, tcMem, tcModel);
  render();
  $("tc-status").textContent = "已载入「记忆外设」——学 1T0，残缺 1T 联想回 1T0（R1）。记忆=注意力，无 Q/K/V";
}

// ---------- hover 内存格 ----------
function initHover() {
  const canvas = $("tc-mem") as HTMLCanvasElement;
  canvas.addEventListener("mousemove", (e) => {
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    const mx = (e.clientX - rect.left) * scaleX;
    const my = (e.clientY - rect.top) * scaleY;
    const col = Math.floor(mx / CELL);
    const row = Math.floor(my / CELL);
    if (col < 0 || col >= GRID || row < 0 || row >= GRID) return;
    const i = row * GRID + col;
    const e2 = tcMem.dump()[i];
    let dec = "—";
    if (e2.written) { try { dec = String(fromBalancedTernary(e2.value as string)); } catch { /* ignore */ } }
    $("tc-hover").innerHTML =
      `<div>地址 <span class="t">${e2.addr}</span> <span class="dim">(= ${dec})</span></div>` +
      `<div>值：<span class="t">${e2.value ?? "空（未写入）"}</span> ${e2.written ? `<span class="dim">(十进制 ${dec})</span>` : `<span class="dim">0=空 · 不是数值 0</span>`}</div>`;
  });
  canvas.addEventListener("mouseleave", () => {
    $("tc-hover").innerHTML = "<span class='dim'>悬停内存格查看内容</span>";
  });
}

// ---------- 程序存储 ----------
/** 收集当前内存已写格 → addr=value 记录 */
function currentMemDump(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const e of tcMem.dump()) {
    if (e.written) out[e.addr] = e.value as string;
  }
  return out;
}

/** 保存到浏览器（localStorage） */
function tcSave() {
  const name = ($("tc-save-name") as HTMLInputElement).value.trim() || `程序${Date.now() % 100000}`;
  const code = ($("tc-program") as HTMLTextAreaElement).value;
  try {
    saveToLocal(name, code, currentMemDump());
    $("tc-status").textContent = `已保存「${name}」到浏览器（含当前内存快照）`;
    refreshLib();
  } catch (e) {
    alert(`保存失败：${(e as Error).message}`);
  }
}

/** 加载浏览器里存的程序 */
function tcLoadSaved() {
  const sel = $("tc-lib") as HTMLSelectElement;
  const name = sel.value;
  if (!name) return;
  const f = loadFromLocal(name);
  if (!f) { alert("读取失败"); return; }
  ($("tc-program") as HTMLTextAreaElement).value = f.code;
  build();
  if (f.mem) {
    for (const [addr, val] of Object.entries(f.mem)) tcMem.write(addr, val);
  }
  render();
  $("tc-status").textContent = `已载入「${f.name}」${f.mem ? `（含 ${Object.keys(f.mem).length} 格内存快照）` : ""}`;
}

/** 删除浏览器里存的程序 */
function tcDeleteSaved() {
  const sel = $("tc-lib") as HTMLSelectElement;
  const name = sel.value;
  if (!name) return;
  removeFromLocal(name);
  refreshLib();
  $("tc-status").textContent = `已删除「${name}」`;
}

/** 刷新程序库下拉 */
function refreshLib() {
  const sel = $("tc-lib") as HTMLSelectElement;
  const all = loadAll();
  const names = Object.keys(all);
  sel.innerHTML = "";
  if (names.length === 0) {
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = "（空）";
    sel.appendChild(opt);
  } else {
    for (const n of names) {
      const opt = document.createElement("option");
      opt.value = n;
      opt.textContent = n;
      sel.appendChild(opt);
    }
  }
}

/** 导出 .tn 文件 */
function tcExport() {
  const name = ($("tc-save-name") as HTMLInputElement).value.trim() || "tc1-program";
  const text = serializeProgram(name, ($("tc-program") as HTMLTextAreaElement).value, currentMemDump());
  const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${name}.tn`;
  a.click();
  URL.revokeObjectURL(url);
  $("tc-status").textContent = `已导出 ${name}.tn（含内存快照）`;
}

/** 导入 .tn 文件 */
function tcImport() {
  const fileInput = $("tc-import") as HTMLInputElement;
  const file = fileInput.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const f = parseProgram(String(reader.result));
      ($("tc-program") as HTMLTextAreaElement).value = f.code;
      ($("tc-save-name") as HTMLInputElement).value = f.name;
      build();
      if (f.mem) {
        for (const [addr, val] of Object.entries(f.mem)) tcMem.write(addr, val);
      }
      render();
      $("tc-status").textContent = `已导入「${f.name}」${f.mem ? `（含 ${Object.keys(f.mem).length} 格内存）` : ""}`;
    } catch (e) {
      alert(`导入失败：${(e as Error).message}`);
    }
    fileInput.value = "";
  };
  reader.readAsText(file);
}

(window as unknown as Record<string, unknown>).tcRun = tcRun;
(window as unknown as Record<string, unknown>).tcStep = tcStep;
(window as unknown as Record<string, unknown>).tcReset = tcReset;
(window as unknown as Record<string, unknown>).tcLoadDefault = tcLoadDefault;
(window as unknown as Record<string, unknown>).tcLoadExpr = tcLoadExpr;
(window as unknown as Record<string, unknown>).tcLoadFact = tcLoadFact;
(window as unknown as Record<string, unknown>).tcLoadAsm = tcLoadAsm;
(window as unknown as Record<string, unknown>).tcAsm = tcAsm;
(window as unknown as Record<string, unknown>).tcLoadTable = tcLoadTable;
(window as unknown as Record<string, unknown>).tcLoadFsm = tcLoadFsm;
(window as unknown as Record<string, unknown>).tcLoadMem = tcLoadMem;
(window as unknown as Record<string, unknown>).tcSave = tcSave;
(window as unknown as Record<string, unknown>).tcLoadSaved = tcLoadSaved;
(window as unknown as Record<string, unknown>).tcDeleteSaved = tcDeleteSaved;
(window as unknown as Record<string, unknown>).tcExport = tcExport;
(window as unknown as Record<string, unknown>).tcImport = tcImport;

// 初始载入示例
tcLoadDefault();
initHover();
refreshLib();
