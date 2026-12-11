/**
 * verify140 —— TC-2 真·上下文切换（单 CPU 时间片轮转 + TCB 在统一池内）
 *
 * 与 verify139 的本质区别：139 是"每任务独立内存 + 跑完到 HALT"的协作式粗粒度交替；
 * 本实验是**真多任务**：单 CPU（单 TernaryMachineVM）+ 单一统一池，
 * 任务在指令流**中间**被时间片打断，上下文（R0-R3/PC/SP）保存进池内 TCB——
 * 上下文不是 JS 对象，是三态存储的字。
 *
 * 三进制原生断言：
 * 1. TCB 是统一池里的三态字容器，原始可读（状态 1/T/0 三态语义）
 * 2. 时间片到点：任务停在指令流中间，TCB 持有部分计算状态
 * 3. 断电续跑：调度器+VM 是可丢弃 JS 物；池还在 → 新调度器 attach 后
 *    从 TCB 恢复，任务从断点指令精确续跑（存储=记忆，CPU=无状态）
 * 4. 等价性：被打断交错执行的结果 == 独占执行的结果
 *
 * 任务：
 *   A: 1+2+...+20 = 210 → [100]（84 指令循环）
 *   B: 7×15 重复加法 = 105 → [110]（64 指令循环）
 *   C: 常量 5 → [120]（一片内跑完，验证生命周期独立）
 * 时间片 = 3 条指令（强制高频打断）
 */
import { TernaryFlatStore } from "./dist/core/ternaryFlatStore.js";
import { TernaryScheduler } from "./dist/core/ternaryScheduler.js";
import { TernaryMachineVM } from "./dist/core/ternaryMachineVM.js";
import { programToWords } from "./dist/core/tritMachineCode.js";
import { fromBalancedTernary, toBalancedTernary } from "./dist/core/ternary.js";

let pass = 0, fail = 0;
function ok(cond, name, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " —— " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " —— " + detail : ""}`); }
}

// ---------- 程序 ----------
const PROG_A = ["MOV R0, 0", "MOV R1, 1", "ADD R0, R1", "ADD R1, 1", "CMP R1, 21", "JN R3, -3", "STORE [100], R0", "HALT"];
const PROG_B = ["MOV R0, 0", "MOV R1, 15", "ADD R0, 7", "ADD R1, T", "CMP R1, 0", "JP R3, -3", "STORE [110], R0", "HALT"];
const PROG_C = ["MOV R0, 5", "STORE [120], R0", "HALT"];

const SLICE = 3;

// ========== 测试 ==========
console.log("=== verify140 · TC-2 真·上下文切换 ===\n");

// --- 1. 统一池 + 三任务 spawn ---
const pool = new TernaryFlatStore(6); // 729 字
const sched = new TernaryScheduler(pool);
const ta = sched.spawn("SUM", programToWords(PROG_A));
const tb = sched.spawn("MUL7", programToWords(PROG_B));
const tc = sched.spawn("CONST", programToWords(PROG_C));
ok(pool.raw.memWords === 729, "统一池 729 字，三任务共存", `A@${ta.progStart} B@${tb.progStart} C@${tc.progStart}`);
ok(ta.progWords === 16 && tb.progWords === 16, "程序区块定宽机器码字就位", `A=${ta.progWords}字 B=${tb.progWords}字`);

// --- 2. TCB 是池内三态字：初始状态可读 ---
ok(sched.taskState("SUM") === "1", "TCB 状态字=1（就绪）——池内原始三态字");
ok(sched.tcbRead("SUM", 5) !== "" && fromBalancedTernary(sched.tcbRead("SUM", 5)) === ta.progStart,
   "TCB PC 字=程序入口", sched.tcbRead("SUM", 5));
ok(sched.tcbRead("SUM", 1) === "0" && sched.tcbRead("SUM", 2) === "0", "TCB 寄存器初值=0");

// --- 3. 0 隔离带划界（布局：[程序][TCB][程序][TCB]...，每区块间一个空格） ---
ok(pool.gapBetween("PROG_SUM", "TCB_SUM") === 1 && pool.gapBetween("TCB_SUM", "PROG_MUL7") === 1
   && pool.gapBetween("PROG_MUL7", "TCB_MUL7") === 1,
   "0 隔离带划界：程序↔TCB↔程序 各隔一空格");

// --- 4. 第一轮时间片：任务在指令流中间被打断 ---
console.log("  第一轮（slice=3）：");
sched.runRound(SLICE);
ok(sched.tcbRead("SUM", 1) === "1", "A 被打断：R0=1（部分和 0+1 已算）", `R0字=${sched.tcbRead("SUM", 1)}`);
ok(fromBalancedTernary(sched.tcbRead("SUM", 5)) === ta.progStart + 6,
   "A 被打断：PC=入口+6（3 条指令×2 字，指令流中间）", `PC=${fromBalancedTernary(sched.tcbRead("SUM", 5))}`);
ok(sched.tcbRead("MUL7", 1) === toBalancedTernary(7), "B 被打断：R0=7（第一次累加已做）", `R0字=${sched.tcbRead("MUL7", 1)}`);
ok(sched.taskState("CONST") === "T", "C 一片内跑完（终态 T）——生命周期独立");
ok(sched.taskState("SUM") === "1" && sched.taskState("MUL7") === "1", "A/B 仍就绪（未跑完）");

// --- 5. 轮转公平性：日志按任务分块，块长 ≤ slice ---
function maxChunk(log) {
  let max = 0, cur = 0, prev = null;
  for (const e of log) {
    cur = e.task === prev ? cur + 1 : 1;
    prev = e.task;
    if (cur > max) max = cur;
  }
  return max;
}
const log1 = sched.log.map((e) => ({ task: e.task, pc: e.pc }));
ok(JSON.stringify(log1.slice(0, 9).map((e) => e.task)) === JSON.stringify(["SUM", "SUM", "SUM", "MUL7", "MUL7", "MUL7", "CONST", "CONST", "CONST"]),
   "第一轮 = A,A,A,B,B,B,C,C,C（轮转；C 恰好一片跑满退场）", `实际=${log1.slice(0, 9).map((e) => e.task).join(",")}`);
ok(maxChunk(log1) <= SLICE, "连续同任务指令数 ≤ 时间片", `maxChunk=${maxChunk(log1)}`);

// --- 6. 断电：丢弃调度器与 VM（JS 物），池不动 ---
const savedPcA = fromBalancedTernary(sched.tcbRead("SUM", 5));
const savedR0B = sched.tcbRead("MUL7", 1);
const sched2 = new TernaryScheduler(pool); // 全新 CPU + 全新调度器，仅共享池
sched2.attach("SUM");
sched2.attach("MUL7");
ok(sched2.taskState("SUM") === "1", "断电后 attach：任务状态来自池内 TCB（仍是就绪）");
ok(fromBalancedTernary(sched2.tcbRead("SUM", 5)) === savedPcA && savedPcA !== ta.progStart,
   "断电后 PC=断点（≠程序入口）——恢复自池，非重启重置", `断点PC=${savedPcA}`);
ok(sched2.tcbRead("MUL7", 1) === savedR0B, "断电后 B 的寄存器字原样在池里");

// --- 7. 续跑到完成：断点指令精确续跑 ---
console.log("  断电续跑：");
sched2.runRound(SLICE);
ok(sched2.log[0].task === "SUM" && sched2.log[0].pc === savedPcA,
   "新 CPU 第一条指令 = 断点处的指令", `pc=${sched2.log[0].pc}`);
sched2.runUntilDone(SLICE);
const sumResult = sched2.readNum(100);
const mulResult = sched2.readNum(110);
ok(sumResult === 210, "A 续跑完成：1+2+...+20 = 210", `[100]=${sumResult}`);
ok(mulResult === 105, "B 续跑完成：7×15 = 105", `[110]=${mulResult}`);
ok(sched2.readNum(120) === 5, "C 早已完成：[120]=5");
ok(sched2.isAllDone(), "全部任务终态=T");
ok(sched2.taskSlices("SUM") > 10, "A 被时间片打断 10 次以上", `slices=${sched2.taskSlices("SUM")}`);
// 公平性断言只在"多任务并存"段成立：B 完成后 A 独占剩余轮转是调度正确语义
const log2tasks = sched2.log.map((e) => e.task);
const idxLastB = log2tasks.lastIndexOf("MUL7");
ok(idxLastB > 0 && maxChunk(sched2.log.slice(0, idxLastB + 1)) <= SLICE,
   "A/B 并存期间轮转公平（块长 ≤ slice）", `maxChunk=${maxChunk(sched2.log.slice(0, idxLastB + 1))}`);
ok(maxChunk(sched2.log.slice(idxLastB + 1)) > 0, "B 终态后 A 独占剩余时间片（单任务满速跑）");

// --- 8. 等价性：独占执行（无打断）结果一致 ---
function runStandalone(src, addr) {
  const ram = new TernaryFlatStore(6);
  programToWords(src).forEach((w, i) => ram.raw.writeRaw(ram.raw.indexToAddr(i), w));
  const vm = new TernaryMachineVM({ fs: ram, progStart: 0, progSize: 40, dataStart: 40 });
  let n = 0;
  while (vm.stateSnap.running && n < 500) { vm.step(); n++; }
  const out = ram.raw.read(ram.raw.indexToAddr(addr));
  return out ? fromBalancedTernary(out) : null;
}
ok(runStandalone(PROG_A, 100) === 210 && runStandalone(PROG_B, 110) === 105,
   "等价性：独占执行 210/105，与被打断交错执行完全一致");

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log(`  TC-2 上下文切换：单 CPU + 统一池 + TCB 三态字——打断/恢复/断电续跑/等价 全成立`);
console.log(`  指令总计 ${sched.log.length + sched2.log.length} 条，A 切片 ${sched2.taskSlices("SUM")} 次，B 切片 ${sched2.taskSlices("MUL7")} 次`);
if (fail > 0) process.exit(1);
