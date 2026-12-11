/**
 * 三进制程序库 & 交互编程面板
 * 真三进制执行：程序跑在 TernaryVM2 上，运算用三进制算术引擎
 */

import { TernaryVM2 } from "../core/ternaryVM.js";
import { fromBalancedTernary } from "../core/ternary.js";
import {
  PROGRAM_ABS, PROGRAM_POW, PROGRAM_MOD, PROGRAM_GCD, PROGRAM_FIB,
} from "../research/ternaryPrograms.js";

const $ = (id: string) => document.getElementById(id) as HTMLElement;

let progVM: TernaryVM2 | null = null;

const LIB: Record<string, { code: string[]; hint: string }> = {
  abs: { code: PROGRAM_ABS, hint: "输入 R0 → 输出 R1（绝对值，NEG 逐位翻转无补码）" },
  pow: { code: PROGRAM_POW, hint: "输入 R0, R1 → 输出 R2（R0^R1）" },
  mod: { code: PROGRAM_MOD, hint: "输入 R0, R1 → 输出 R2（R0 % R1）" },
  gcd: { code: PROGRAM_GCD, hint: "输入 R0, R1 → 输出 R2（最大公约数）" },
  fib: { code: PROGRAM_FIB, hint: "输入 R0=n → 输出 R2（斐波那契 f(n)）" },
};

function render() {
  if (!progVM) return;
  const s = progVM.stateSnap;
  const names = ["R0", "R1", "R2", "R3"] as const;
  let html = "";
  for (const n of names) {
    const v = s.regs[n];
    let dec = "—";
    try { dec = String(fromBalancedTernary(v)); } catch { /* ignore */ }
    html += `<div class="vm-reg"><b>${n}</b> = <span class="t">${v}</span> <span class="dim">(十进制 ${dec})</span></div>`;
  }
  $("prog-regs").innerHTML = html;
  $("prog-status").textContent = `PC=${s.pc} ${s.running ? "运行中" : "已停止"} ${s.lastOp ? "| " + s.lastOp : ""}`;
  $("prog-trace").innerHTML = s.trace.slice(-20).map((t) => `<div>${t}</div>`).join("");
}

function build() {
  const src = ($("prog-editor") as HTMLTextAreaElement).value;
  progVM = new TernaryVM2(src.split(/\r?\n/));
}

// ---------- 操作 ----------
function progLoad() {
  const sel = $("prog-select") as HTMLSelectElement;
  const key = sel.value;
  const entry = LIB[key];
  if (!entry) return;
  ($("prog-editor") as HTMLTextAreaElement).value = entry.code.join("\n");
  build();
  render();
  $("prog-status").textContent = `已载入「${key}」— ${entry.hint}`;
}

function progRun() {
  build();
  const r = progVM!.run();
  render();
  if (!r.ok) alert(`运行错误：${r.msg}`);
}

function progStep() {
  if (!progVM) build();
  progVM!.step();
  render();
}

function progReset() {
  build();
  render();
}

(window as unknown as Record<string, unknown>).progLoad = progLoad;
(window as unknown as Record<string, unknown>).progRun = progRun;
(window as unknown as Record<string, unknown>).progStep = progStep;
(window as unknown as Record<string, unknown>).progReset = progReset;

// 初始载入示例
progLoad();
