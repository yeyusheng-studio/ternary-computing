import {
  toBalancedTernary, fromBalancedTernary, negate, add, subtract, multiply,
  Trit, TRIT_CHARS,
} from "../core/ternary.js";
import { tAnd, tOr, tNot, truthTable2, UNARY_FUNCS_27 } from "../core/logic.js";
import { alu } from "../core/alu.js";
import { TernaryVM2, RegisterName } from "../core/ternaryVM.js";

// ---------- 通用 ----------
const $ = (id: string) => document.getElementById(id) as HTMLElement;
const out = (id: string, html: string) => ($(id).innerHTML = html);

/** 将三进制串渲染为带颜色的 trit */
function renderTrits(s: string): string {
  return s.split("").map((ch) => {
    const cls = ch === "T" || ch === "t" ? "tn" : ch === "1" ? "t1" : "t0";
    return `<span class="trt ${cls}">${ch === "t" ? "T" : ch}</span>`;
  }).join("");
}

// ---------- 进制转换 ----------
function toTernary() {
  const n = Number(($("dec-in") as HTMLInputElement).value);
  if (!Number.isFinite(n)) { out("conv-out", "非法数字"); return; }
  const t = toBalancedTernary(n);
  out("conv-out",
    `<div class="big">${renderTrits(t)}</div>
     <div class="dim">十进制 ${n} = 平衡三进制 <b>${t}</b></div>`);
}

function toDecimal() {
  try {
    const s = ($("tri-in") as HTMLInputElement).value;
    const d = fromBalancedTernary(s);
    out("conv-out",
      `<div class="big">${d}</div>
       <div class="dim">平衡三进制 <b>${s.toUpperCase()}</b> = 十进制 ${d}</div>`);
  } catch (e) {
    out("conv-out", `错误：${(e as Error).message}`);
  }
}

function showTritRings() {
  try {
    const s = ($("tri-in") as HTMLInputElement).value;
    const d = fromBalancedTernary(s);
    const neg = toBalancedTernary(-d);
    out("conv-out",
      `<div>原数　${renderTrits(s.toUpperCase())} = ${d}</div>
       <div style="margin-top:6px;">取反　${renderTrits(neg)} = ${-d}</div>
       <div class="dim" style="margin-top:6px;">看：取负只需逐位翻转 T↔1，0 不动——没有补码概念</div>`);
  } catch (e) {
    out("conv-out", `错误：${(e as Error).message}`);
  }
}

// ---------- ALU ----------
function runAlu() {
  const a = ($("alu-a") as HTMLInputElement).value;
  const op = ($("alu-op") as HTMLSelectElement).value;
  const b = ($("alu-b") as HTMLInputElement).value;
  try {
    const r = alu(op as never, a, b);
    const opName: Record<string, string> = {
      add: "＋", sub: "−", mul: "×", div: "÷",
      and: "AND", or: "OR", not: "NOT", cmp: "比较",
    };
    const aDec = fromBalancedTernary(r.a);
    const bDec = fromBalancedTernary(r.b);
    out("alu-out",
      `<div>${renderTrits(r.a)} <span class="dim">(=${aDec})</span>
            <b>${opName[r.op]}</b>
            ${r.op === "not" || r.op === "cmp" ? "" : renderTrits(r.b) + ` <span class="dim">(=${bDec})</span>`}
       </div>
       <div style="margin-top:8px;" class="big">${renderTrits(r.result)} <span class="dim">= ${r.decimal}</span></div>
       <div class="dim" style="margin-top:6px;">平衡三进制结果：${r.result}</div>`);
  } catch (e) {
    out("alu-out", `错误：${(e as Error).message}`);
  }
}

// ---------- 27 种一元函数 ----------
function render27() {
  let html = '<table><tr><th>#</th><th>真值表</th><th>基础门可表达</th></tr>';
  UNARY_FUNCS_27.forEach(([name, table], i) => {
    const cells = table.map((v) => {
      const cls = v === 1 ? "t1" : v === -1 ? "tn" : "t0";
      return `<span class="trt ${cls}">${TRIT_CHARS[v]}</span>`;
    }).join("");
    const basic = (table[0] === -1 && table[1] === 0 && table[2] === 1) ? "恒等"
      : (table[0] === 1 && table[1] === 0 && table[2] === -1) ? "NOT"
      : (table[0] === table[1] && table[1] === table[2]) ? "常值"
      : "组合";
    html += `<tr><td>${i}</td><td style="text-align:left;">${cells}</td><td>${basic}</td></tr>`;
  });
  html += "</table>";
  out("funcs-27", html);
}

// ---------- 真值表 ----------
function renderTruthTable() {
  const sel = ($("tt-select") as HTMLSelectElement).value;
  const fn = sel === "and" ? tAnd : sel === "or" ? tOr : (a: Trit, b: Trit) => tNot(a);
  const rows = truthTable2(fn);
  const sym: Record<number, string> = { [-1]: "T", 0: "0", 1: "1" };
  let html = '<table><tr><th>A</th><th>B</th><th>输出</th></tr>';
  for (const [a, b, r] of rows) {
    const cls = (v: number) => v === 1 ? "t1" : v === -1 ? "tn" : "t0";
    html += `<tr>
      <td><span class="trit ${cls(a)}">${sym[a]}</span></td>
      <td><span class="trit ${cls(b)}">${sym[b]}</span></td>
      <td><span class="trit ${cls(r)}">${sym[r]}</span></td>
    </tr>`;
  }
  html += "</table>";
  out("tt-table", html);
}

// ---------- 虚拟机（真三进制执行） ----------
let vm: TernaryVM2 | null = null;

function vmBuild() {
  const src = ($("vm-program") as HTMLTextAreaElement).value;
  const lines = src.split(/\r?\n/);
  vm = new TernaryVM2(lines);
}

function vmRender() {
  if (!vm) return;
  const s = vm.stateSnap;
  const names: RegisterName[] = ["R0", "R1", "R2", "R3"];
  let html = "";
  for (const n of names) {
    const v = s.regs[n];  // 三进制字符串
    let dec = "—";
    try { dec = String(fromBalancedTernary(v)); } catch { /* ignore */ }
    html += `<div class="vm-reg"><b>${n}</b> = <span class="t">${v}</span> <span class="dim">(十进制 ${dec})</span></div>`;
  }
  out("vm-regs", html);
  out("vm-status", `PC=${s.pc} ${s.running ? "运行中" : "已停止"} ${s.lastOp ? "| " + s.lastOp : ""}`);
  out("vm-trace", s.trace.slice(-20).map((t) => `<div>${t}</div>`).join(""));
}

function vmStep() {
  if (!vm) vmBuild();
  vm!.step();
  vmRender();
}

function vmRun() {
  if (!vm) vmBuild();
  const r = vm!.run();
  vmRender();
  if (!r.ok) alert(`运行错误：${r.msg}`);
}

function vmReset() {
  vmBuild();
  vmRender();
}

function vmLoadDefault() {
  ($("vm-program") as HTMLTextAreaElement).value = `; 示例：计算 R0 的阶乘，结果存入 R2
LOAD R0, 5
LOAD R1, 1
LOAD R2, 1
loop:
MUL R2, R0
SUB R0, 1
JZ  R0, done
JMP loop
done:
HALT`;
  vmBuild();
  vmRender();
}

// ---------- 全局暴露给 HTML ----------
(window as unknown as Record<string, unknown>).toTernary = toTernary;
(window as unknown as Record<string, unknown>).toDecimal = toDecimal;
(window as unknown as Record<string, unknown>).showTritRings = showTritRings;
(window as unknown as Record<string, unknown>).runAlu = runAlu;
(window as unknown as Record<string, unknown>).vmStep = vmStep;
(window as unknown as Record<string, unknown>).vmRun = vmRun;
(window as unknown as Record<string, unknown>).vmReset = vmReset;
(window as unknown as Record<string, unknown>).vmLoadDefault = vmLoadDefault;

// ---------- 初始化 ----------
($("tt-select") as HTMLSelectElement).addEventListener("change", renderTruthTable);
($("dec-in") as HTMLInputElement).addEventListener("keydown", (e) => { if (e.key === "Enter") toTernary(); });
($("tri-in") as HTMLInputElement).addEventListener("keydown", (e) => { if (e.key === "Enter") toDecimal(); });

render27();
renderTruthTable();
vmBuild();
vmRender();
toTernary();
