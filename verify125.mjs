/**
 * verify125 —— TC-2 三进制计算器·面板核心（calcCore）验证
 *
 * 浏览器面板（calcPanel）的求值内核 = calcCore（同一代码路径，node 可验）。
 * 原子四则走 TC-2 真机（TernaryMachineVM 程序库+开机加载+IO），除法不整除切 TFF。
 */
import { TernaryFlatStore } from "./dist/core/ternaryFlatStore.js";
import { TernaryMachineVM } from "./dist/core/ternaryMachineVM.js";
import { programToWords } from "./dist/core/tritMachineCode.js";
import { toBalancedTernary, fromBalancedTernary } from "./dist/core/ternary.js";
import { evalExpr } from "./dist/ui/calcCore.js";

let pass = 0, fail = 0;
function ok(cond, name, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " —— " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " —— " + detail : ""}`); }
}

// TC-2 真机原子运算（与 calcPanel 完全同实现）
const PROGRAMS = {
  ADD: ["LOAD R0, [60]", "LOAD R1, [61]", "ADD R0, R1", "STORE [70], R0", "HALT"],
  SUB: ["LOAD R0, [60]", "LOAD R1, [61]", "SUB R0, R1", "STORE [70], R0", "HALT"],
  MUL: ["LOAD R0, [60]", "LOAD R1, [61]", "MUL R0, R1", "STORE [70], R0", "HALT"],
  DIV: ["LOAD R0, [60]", "LOAD R1, [61]", "CMP R1, 0", "JZ R3, 4", "DIV R0, R1",
        "STORE [70], R0", "HALT", "LOAD R0, T0T", "STORE [70], R0", "HALT"],
};
const disk = new TernaryFlatStore();
for (const [name, src] of Object.entries(PROGRAMS)) disk.allocRaw(name, programToWords(src));
function calcFn(op, a, b) {
  const ram = new TernaryFlatStore();
  disk.readRegion(op).forEach((w, i) => ram.raw.writeRaw(ram.raw.indexToAddr(i), w));
  ram.raw.writeRaw(ram.raw.indexToAddr(60), toBalancedTernary(a));
  ram.raw.writeRaw(ram.raw.indexToAddr(61), toBalancedTernary(b));
  const vm = new TernaryMachineVM({ fs: ram, progStart: 0, progSize: 40, dataStart: 40 });
  let s = 0;
  while (vm.stateSnap.running && s < 500) { vm.step(); s++; }
  const out = ram.raw.read(ram.raw.indexToAddr(70));
  if (out === "T0T") throw new Error("除零");
  return { bt: out ?? "0", value: fromBalancedTernary(out ?? "0") };
}

console.log("=== verify125 · 计算器面板内核（calcCore）===\n");

const cases = [
  ["5+3*4", 17, false, "优先级连算"],
  ["(5+3)*4", 32, false, "括号"],
  ["100/5/2", 10, false, "左结合连除"],
  ["1TT+10", 15, false, "双记法（1TT=5 平衡 + 10 十进制）"],
  ["9/2", 4.5, true, "TFF 浮点档"],
  ["9/2+1", 5.5, true, "TFF 连算"],
  ["1/3*3", 1, true, "1/3^k 精确回归"],
  ["100/5/2+9/2", 14.5, true, "混合路线"],
];
for (const [expr, want, isTFF, desc] of cases) {
  const r = evalExpr(expr, calcFn);
  const got = r.value;
  const passv = r.isTFF === isTFF && Math.abs(got - want) < 1e-6;
  ok(passv, `「${expr}」= ${want}（${desc}）`,
     `${r.isTFF ? "TFF" : `真机${r.machineOps}次`} → ${r.isTFF ? got.toFixed(6) : r.bt}`);
}

// 执行轨迹可见性（面板显示的数据源）
const tr = evalExpr("5+3*4", calcFn);
ok(tr.steps.length === 2 && tr.steps.every((s) => s.route === "machine" && s.bt),
   "执行轨迹：每步原子运算有 route+三进制结果（面板可视化数据源）",
   tr.steps.map((s) => `${s.expr}=${s.bt}`).join("  "));

// 除零
let threw = false;
try { evalExpr("5/0+1", calcFn); } catch (e) { threw = e.message === "除零"; }
ok(threw, "除零显式报错");

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
if (fail > 0) process.exit(1);
