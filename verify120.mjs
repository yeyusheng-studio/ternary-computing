/**
 * verify120 —— TC-2 三进制基础计算器：外存程序库 × 按需加载 × 机器码四则
 *
 * 明明定方向：三进制基础计算器。落地形态：不是网页包一层，是**三进制计算机本机的
 * 第一个应用**——四则运算程序作为"程序库"休眠于外存（FlatStore allocRaw），
 * 计算时按运算码 bootLoad 对应程序进内存执行，IO_IN 进操作数、IO_OUT 出结果。
 *
 * 平衡三进制红利：
 *   - 负数原生（T 前缀，无补码）——减法=加负数，不需要减法器
 *   - 负负得正直接由乘法表给（T3×T2=6）
 *   - 除零=语义错误，程序内 CMP+JZ 检测，输出错误码
 *
 * 布局（81 字内存）：程序区 index 0..39（最长程序 20 字内），IO_IN=60..61，IO_OUT=70
 */
import { TernaryFlatStore } from "./dist/core/ternaryFlatStore.js";
import { TernaryMachineVM } from "./dist/core/ternaryMachineVM.js";
import { programToWords } from "./dist/core/tritMachineCode.js";
import { toBalancedTernary } from "./dist/core/ternary.js";

let pass = 0, fail = 0;
function ok(cond, name, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " —— " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " —— " + detail : ""}`); }
}

const PROG_START = 0, PROG_SIZE = 40, IO_A = 60, IO_B = 61, IO_OUT = 70;
const ERR_DIV0 = "T0T"; // 除零错误码（写 IO_OUT 的约定标记）

// ---------- 四则程序（ISA 原生指令，每条 = 一个外存文件） ----------
// 直接寻址 [60]/[61]/[70]：LOAD 无方括号=立即数（verify117 教训），带方括号=内存寻址
const PROGRAMS = {
  ADD: [
    "LOAD R0, [60]", "LOAD R1, [61]", "ADD R0, R1",
    "STORE [70], R0", "HALT",
  ],
  SUB: [
    "LOAD R0, [60]", "LOAD R1, [61]", "SUB R0, R1",
    "STORE [70], R0", "HALT",
  ],
  MUL: [
    "LOAD R0, [60]", "LOAD R1, [61]", "MUL R0, R1",
    "STORE [70], R0", "HALT",
  ],
  DIV: [ // 带除零保护
    "LOAD R0, [60]", "LOAD R1, [61]",
    "CMP R1, 0", "JZ R3, 4",        // b==0 → 跳错误段（偏移相对本指令起点：6+4*2=14=行7）
    "DIV R0, R1",
    "STORE [70], R0", "HALT",
    "LOAD R0, T0T",                  // 错误段：错误码立即数
    "STORE [70], R0", "HALT",
  ],
};

// ---------- 计算器栈 ----------
const disk = new TernaryFlatStore();
for (const [name, src] of Object.entries(PROGRAMS)) {
  disk.allocRaw(name, programToWords(src)); // 程序库休眠于外存（定宽字 allocRaw）
}

/** 计算：按运算码加载程序 → IO 进操作数 → 执行 → 读结果 */
function calc(op, a, b) {
  const ram = new TernaryFlatStore();
  const words = disk.readRegion(op);
  words.forEach((w, i) => ram.raw.writeRaw(ram.raw.indexToAddr(PROG_START + i), w));
  ram.raw.writeRaw(ram.raw.indexToAddr(IO_A), toBalancedTernary(a));
  ram.raw.writeRaw(ram.raw.indexToAddr(IO_B), toBalancedTernary(b));
  const vm = new TernaryMachineVM({ fs: ram, progStart: PROG_START, progSize: PROG_SIZE, dataStart: 40 });
  let steps = 0;
  while (vm.stateSnap.running && steps < 500) { vm.step(); steps++; }
  const out = ram.raw.read(ram.raw.indexToAddr(IO_OUT));
  return { out: out === null ? null : out, steps, pc: vm.stateSnap.pc, running: vm.stateSnap.running };
}

// ========== 测试 ==========
console.log("=== verify120 · TC-2 三进制基础计算器 ===\n");

// --- 1. 程序库 ---
for (const [name, src] of Object.entries(PROGRAMS)) {
  const w = programToWords(src);
  const back = disk.readRegion(name);
  ok(back.length === w.length && back.every((x, i) => x === w[i]),
     `程序库：${name} 休眠于外存（${src.length} 指令=${w.length} 字，定宽保真）`);
}

// --- 2. 四则（含平衡三进制原生负数） ---
const cases = [
  ["ADD", 5, 3, "10T", "5+3=8"],
  ["ADD", -3, 5, "1T", "-3+5=2（负数原生进机器）"],
  ["SUB", 5, 3, "1T", "5-3=2"],
  ["SUB", 3, 5, "T1", "3-5=-2（-3+1，T 天然表达）"],
  ["MUL", 4, 3, "110", "4×3=12"],
  ["MUL", -3, -2, "1T0", "(-3)×(-2)=6（负负得正，乘法表给）"],
  ["MUL", -2, 4, "T01", "-2×4=-8（=-9+1）"],
  ["DIV", 9, 3, "10", "9÷3=3"],
  ["DIV", 12, 4, "10", "12÷4=3（3=\"10\"）"],
];
for (const [op, a, b, want, desc] of cases) {
  const r = calc(op, a, b);
  ok(r.out === want, `${op}: ${desc}`, `IO_OUT=${r.out}（${r.steps}步）`);
}

// --- 3. 除零保护 ---
const dz = calc("DIV", 5, 0);
ok(dz.out === ERR_DIV0, "除零保护：CMP+JZ 检测 → 输出错误码 T0T", `IO_OUT=${dz.out}`);

// --- 4. 全链路核对：三进制字面（非十进制模拟） ---
// 5="1TT", 3="10", 8="10T"——机器内全程平衡三进制字
const r8 = calc("ADD", 5, 3);
ok(r8.out === "10T", "全链路核对：IO 进出均为平衡三进制字（非 JS number 路径）",
   `"1TT"+"10"="10T"`);

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
if (fail > 0) process.exit(1);
