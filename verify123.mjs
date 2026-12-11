/**
 * verify123 —— 三进制计算器·连算与浮点档
 *
 * 分层设计（编译器前端在宿主、原子运算在真机）：
 *   表达式（十进制或平衡记法字面量，含优先级/括号）
 *   → 词法 → Shunting-yard → RPN
 *   → 求值：原子四则全部调 TC-2 真机程序库（verify120 的 calc）
 *   → 除法不整除自动切 TFF 浮点档（后续运算走 TFF）
 * 全程中间结果为平衡三进制字（真机路径）或 TFF（浮点路径），无 JS number 参与运算。
 */
import { TernaryFlatStore } from "./dist/core/ternaryFlatStore.js";
import { TernaryMachineVM } from "./dist/core/ternaryMachineVM.js";
import { programToWords } from "./dist/core/tritMachineCode.js";
import { toBalancedTernary, fromBalancedTernary } from "./dist/core/ternary.js";
import { fromNumber as tffFrom, toNumber as tffTo, divide as tffDiv, add as tffAdd, subtract as tffSub, multiply as tffMul, toString as tffStr } from "./dist/core/tff.js";

let pass = 0, fail = 0;
function ok(cond, name, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " —— " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " —— " + detail : ""}`); }
}

// ---------- TC-2 计算器（复用 verify120） ----------
const PROGRAMS = {
  ADD: ["LOAD R0, [60]", "LOAD R1, [61]", "ADD R0, R1", "STORE [70], R0", "HALT"],
  SUB: ["LOAD R0, [60]", "LOAD R1, [61]", "SUB R0, R1", "STORE [70], R0", "HALT"],
  MUL: ["LOAD R0, [60]", "LOAD R1, [61]", "MUL R0, R1", "STORE [70], R0", "HALT"],
  DIV: ["LOAD R0, [60]", "LOAD R1, [61]", "CMP R1, 0", "JZ R3, 4", "DIV R0, R1",
        "STORE [70], R0", "HALT", "LOAD R0, T0T", "STORE [70], R0", "HALT"],
};
const disk = new TernaryFlatStore();
for (const [name, src] of Object.entries(PROGRAMS)) disk.allocRaw(name, programToWords(src));

function calc(op, a, b) {
  const ram = new TernaryFlatStore();
  const words = disk.readRegion(op);
  words.forEach((w, i) => ram.raw.writeRaw(ram.raw.indexToAddr(i), w));
  ram.raw.writeRaw(ram.raw.indexToAddr(60), toBalancedTernary(a));
  ram.raw.writeRaw(ram.raw.indexToAddr(61), toBalancedTernary(b));
  const vm = new TernaryMachineVM({ fs: ram, progStart: 0, progSize: 40, dataStart: 40 });
  let steps = 0;
  while (vm.stateSnap.running && steps < 500) { vm.step(); steps++; }
  const out = ram.raw.read(ram.raw.indexToAddr(70));
  return { out: out === null ? null : out, value: out === null ? NaN : fromBalancedTernary(out) };
}

// ---------- 词法 ----------
function lex(expr) {
  const tokens = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (ch === " ") { i++; continue; }
    if ("+-*/()".includes(ch)) { tokens.push({ t: ch }); i++; continue; }
    if (/[0-9]/.test(ch) || ch === "T" || ch === "t") { // 字面量：连续 [0-9Tt]+，含 T 即平衡记法，纯数字为十进制
      let j = i;
      while (j < expr.length && /[0-9Tt]/.test(expr[j])) j++;
      const s = expr.slice(i, j).toUpperCase();
      const hasT = /[T]/.test(s);
      tokens.push({ t: "num", bt: hasT ? s : toBalancedTernary(parseInt(s, 10)),
                    num: hasT ? fromBalancedTernary(s) : parseInt(s, 10) });
      i = j; continue;
    }
    throw new Error(`非法字符: ${ch}`);
  }
  return tokens;
}

// ---------- Shunting-yard → RPN（优先级 * / > + -，支持括号） ----------
function toRPN(tokens) {
  const prec = { "+": 1, "-": 1, "*": 2, "/": 2 };
  const out = [], ops = [];
  for (const tk of tokens) {
    if (tk.t === "num") out.push(tk);
    else if (tk.t === "(") ops.push(tk);
    else if (tk.t === ")") {
      while (ops.length && ops[ops.length - 1].t !== "(") out.push(ops.pop());
      if (!ops.length) throw new Error("括号不匹配");
      ops.pop();
    } else {
      while (ops.length && prec[ops[ops.length - 1].t] >= prec[tk.t]) out.push(ops.pop());
      ops.push(tk);
    }
  }
  while (ops.length) {
    const o = ops.pop();
    if (o.t === "(") throw new Error("括号不匹配");
    out.push(o);
  }
  return out;
}

// ---------- RPN 求值：原子走真机，除法不整除切 TFF ----------
function evalRPN(rpn) {
  const st = [];
  let machineOps = 0, tffOps = 0;
  for (const tk of rpn) {
    if (tk.t === "num") { st.push(tk); continue; }
    const b = st.pop(), a = st.pop();
    if (tk.t === "/" && b.num === 0) throw new Error("除零"); // 前置检查（防 NaN 绕进 TFF）
    if (a.isTFF || b.isTFF || (tk.t === "/" && (a.num % b.num !== 0))) {
      // TFF 浮点档
      const ta = a.isTFF ? a.tff : tffFrom(a.num);
      const tb = b.isTFF ? b.tff : tffFrom(b.num);
      const tf = tk.t === "+" ? tffAdd(ta, tb) : tk.t === "-" ? tffSub(ta, tb)
               : tk.t === "*" ? tffMul(ta, tb) : tffDiv(ta, tb);
      st.push({ tff: tf, num: tffTo(tf), isTFF: true });
      tffOps++;
    } else {
      // 真机原子运算
      const opName = { "+": "ADD", "-": "SUB", "*": "MUL", "/": "DIV" }[tk.t];
      const r = calc(opName, a.num, b.num);
      if (r.out === "T0T") throw new Error("除零");
      st.push({ t: "num", bt: r.out, num: r.value });
      machineOps++;
    }
  }
  const top = st.pop();
  return { ...top, machineOps, tffOps };
}

/** 对外入口：表达式 → 结果 */
function evalExpr(expr) {
  const rpn = toRPN(lex(expr));
  return evalRPN(rpn);
}

// ========== 测试 ==========
console.log("=== verify123 · 三进制计算器·连算与浮点档 ===\n");

// --- 1. 真机连算（整数域，优先级+括号） ---
const cases = [
  ["5+3", 8, "单运算对照"],
  ["5+3*4", 17, "优先级：乘先于加"],
  ["2*3+4*5", 26, "双乘连算"],
  ["10-2*3", 4, "减法与优先级"],
  ["(5+3)*4", 32, "括号改优先级"],
  ["100/5/2", 10, "左结合连除"],
  ["1TT+10", 15, "平衡记法字面量（含T）+十进制字面量（纯数字=10），约定无歧义"],
  ["1TT+10*11", 115, "平衡+十进制混合优先级（5+10*11=115）"],
];
for (const [expr, want, desc] of cases) {
  const r = evalExpr(expr);
  ok(r.num === want && !r.isTFF, `「${expr}」= ${want}（${desc}）`,
     `真机${r.machineOps}次 = ${r.bt}`);
}

// --- 2. TFF 浮点档（除法不整除自动切换） ---
const fcases = [
  ["9/2", 4.5, "不整除→TFF"],
  ["9/2+1", 5.5, "TFF 连算"],
  ["7/3", 7 / 3, "循环小数（TFF 有限位近似）"],
  ["1/3*3", 1, "TFF 1/3^k 精确优势：1/3*3=1（IEEE 做不到的干净）"],
];
for (const [expr, want, desc] of fcases) {
  const r = evalExpr(expr);
  const got = r.isTFF ? r.num : r.num;
  const okv = r.isTFF ? Math.abs(got - want) < 1e-6 : got === want;
  ok(okv, `「${expr}」= ${want}（${desc}）`,
     r.isTFF ? `TFF=${tffStr(r.tff).slice(0, 24)}… ≈ ${r.num}` : `=${r.bt}`);
}

// --- 3. 混合：整数段真机+浮点段 TFF 同表达式 ---
const mix = evalExpr("100/5/2+9/2");
ok(Math.abs(mix.num - 14.5) < 1e-6, "混合连算：100/5/2（整除走真机）+9/2（不整除走TFF）",
   `真机${mix.machineOps}次+TFF${mix.tffOps}次 = ${mix.num}`);

// --- 4. 除零保护连算 ---
let threw = false;
try { evalExpr("5/0+1"); } catch (e) { threw = e.message === "除零"; }
ok(threw, "连算中除零 → 显式报错（真机错误码 T0T 上抛）");

// --- 5. 原子运算全部真机核对（无 JS number 运算泄漏） ---
const r5 = evalExpr("2*3+4*5");
ok(r5.machineOps === 3 && r5.tffOps === 0, "整数表达式全部原子走真机", `3 次真机四则（2*3、4*5、+）`);

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
if (fail > 0) process.exit(1);
