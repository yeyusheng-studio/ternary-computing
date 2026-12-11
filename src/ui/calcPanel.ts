/**
 * TC-2 三进制计算器面板
 * 表达式连算：原子四则全部走 TC-2 真机（TernaryMachineVM 程序库 + 开机加载 + 内存映射 I/O）；
 * 除法不整除自动切 TFF 浮点档。结果以平衡三进制大字（trit 彩色）+ 十进制显示，
 * 每步原子运算展开执行轨迹——真机在算，看得见。
 */
import { TernaryFlatStore } from "../core/ternaryFlatStore.js";
import { TernaryMachineVM } from "../core/ternaryMachineVM.js";
import { programToWords } from "../core/tritMachineCode.js";
import { toBalancedTernary, fromBalancedTernary } from "../core/ternary.js";
import { evalExpr, type AtomResult, type CalcFn } from "./calcCore.js";

const $ = (id: string) => document.getElementById(id) as HTMLElement;

// ---------- TC-2 真机：程序库休眠外存 + 按运算码加载执行 ----------
const PROGRAMS: Record<string, string[]> = {
  ADD: ["LOAD R0, [60]", "LOAD R1, [61]", "ADD R0, R1", "STORE [70], R0", "HALT"],
  SUB: ["LOAD R0, [60]", "LOAD R1, [61]", "SUB R0, R1", "STORE [70], R0", "HALT"],
  MUL: ["LOAD R0, [60]", "LOAD R1, [61]", "MUL R0, R1", "STORE [70], R0", "HALT"],
  DIV: ["LOAD R0, [60]", "LOAD R1, [61]", "CMP R1, 0", "JZ R3, 4", "DIV R0, R1",
        "STORE [70], R0", "HALT", "LOAD R0, T0T", "STORE [70], R0", "HALT"],
};
const disk = new TernaryFlatStore();
for (const [name, src] of Object.entries(PROGRAMS)) disk.allocRaw(name, programToWords(src));

/** 真机原子运算：开机加载程序 → IO 进操作数 → 机器码执行 → 读 IO_OUT */
function machineCalc(op: "ADD" | "SUB" | "MUL" | "DIV", a: number, b: number): AtomResult {
  const ram = new TernaryFlatStore();
  disk.readRegion(op).forEach((w, i) => ram.raw.writeRaw(ram.raw.indexToAddr(i), w));
  ram.raw.writeRaw(ram.raw.indexToAddr(60), toBalancedTernary(a));
  ram.raw.writeRaw(ram.raw.indexToAddr(61), toBalancedTernary(b));
  const vm = new TernaryMachineVM({ fs: ram, progStart: 0, progSize: 40, dataStart: 40 });
  let steps = 0;
  while (vm.stateSnap.running && steps < 500) { vm.step(); steps++; }
  const out = ram.raw.read(ram.raw.indexToAddr(70));
  if (out === "T0T") throw new Error("除零");
  return { bt: out ?? "0", value: fromBalancedTernary(out ?? "0") };
}
const calcFn: CalcFn = machineCalc;

// ---------- 渲染 ----------
function renderTritText(s: string): string {
  return s.split("").map((ch) => {
    if (ch === "T" || ch === "t") return `<span class="trit tn">T</span>`;
    if (ch === "1") return `<span class="trit t1">1</span>`;
    if (ch === "." || ch === "^" || ch === "×" || ch === "÷" || ch === "+" || ch === "−" || ch === " ") return `<span class="dim">${ch}</span>`;
    return `<span class="trit t0">0</span>`;
  }).join("");
}
function fmtN(n: number): string { return toBalancedTernary(n); }
function fmtD(n: number): string {
  if (!Number.isFinite(n)) return String(n);
  if (Math.abs(n) < 1e-6 && n !== 0) return n.toExponential(4);
  return String(parseFloat(n.toPrecision(10)));
}

// ---------- 求值 ----------
let history: Array<{ expr: string; html: string }> = [];

function calcRun() {
  const expr = ($("calc-expr") as HTMLInputElement).value.trim();
  const out = $("calc-out");
  if (!expr) { out.innerHTML = `<span class="dim">输入表达式，如 5+3*4 或 1TT+10</span>`; return; }
  try {
    const r = evalExpr(expr, calcFn);
    const stepsHtml = r.steps.map((s) =>
      `<div class="dim" style="margin-top:4px;">
         <span class="${s.route === "machine" ? "t1" : "tn"}">${s.route === "machine" ? "真机" : "TFF"}</span>
         ${s.expr} = ${renderTritText(s.bt)}
       </div>`).join("");
    const resultHtml = r.isTFF
      ? `<div class="big">${renderTritText(r.tffStr!)}</div>
         <div class="dim">十进制 ≈ ${fmtD(r.value)}（TFF 浮点档）</div>`
      : `<div class="big">${renderTritText(r.bt!)}</div>
         <div class="dim">十进制 = ${fmtD(r.value)}（${r.bt!}）</div>`;
    out.innerHTML = `
      <div class="dim">${expr}</div>
      ${resultHtml}
      <div class="dim" style="margin-top:6px;">路线：真机 ${r.machineOps} 次${r.tffOps ? ` + TFF ${r.tffOps} 次` : ""}（每次原子运算=从外存加载程序→机器码执行）</div>
      <div style="margin-top:6px;border-top:1px solid #333;padding-top:6px;">${stepsHtml}</div>`;
    history.unshift({ expr, html: `<div class="dim">${expr} = ${r.isTFF ? fmtD(r.value) : renderTritText(r.bt!)}</div>` });
    history = history.slice(0, 5);
    $("calc-hist").innerHTML = history.map((h) => h.html).join("");
  } catch (e) {
    out.innerHTML = `<span class="dim">错误：${(e as Error).message}</span>`;
  }
}

/** 三进制键盘：向输入框插入字符 */
function calcKey(ch: string) {
  const input = $("calc-expr") as HTMLInputElement;
  input.value += ch;
  input.focus();
}

(window as unknown as Record<string, unknown>).calcRun = calcRun;
(window as unknown as Record<string, unknown>).calcKey = calcKey;
