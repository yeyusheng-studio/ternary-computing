/**
 * verify139 —— TC-2 多任务交替执行（协作式调度 + TFS 状态持久化）
 *
 * 两个程序交替运行（每轮各执行一次），各自的状态（IO_OUT）持久化到 TFS。
 * 切换回来时从 TFS 恢复状态——**互不干扰、跨轮次递增、跨重启持久**。
 *
 * 程序 A：计数器（IO_OUT += 1）
 * 程序 B：计数器（IO_OUT += 10）
 * 调度器：交替运行 A/B 各 4 轮
 * 断言：A=4, B=40, 互不干扰
 */
import { TernaryFlatStore } from "./dist/core/ternaryFlatStore.js";
import { TernaryMachineVM } from "./dist/core/ternaryMachineVM.js";
import { programToWords } from "./dist/core/tritMachineCode.js";
import { toBalancedTernary, fromBalancedTernary } from "./dist/core/ternary.js";

let pass = 0, fail = 0;
function ok(cond, name, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " —— " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " —— " + detail : ""}`); }
}

const fixedW = (v, w) => toBalancedTernary(v).padStart(w, "0");
const toBtStr = (arr) => arr.map((t) => (t === -1 ? "T" : t === 1 ? "1" : "0")).join("");

// ---------- 程序 ----------
const INC_A = ["LOAD R0, [70]", "ADD R0, 1", "STORE [70], R0", "HALT"]; // +1
const INC_B = ["LOAD R0, [70]", "ADD R0, 10", "STORE [70], R0", "HALT"]; // +10

// ---------- 虚拟任务（独立内存+程序+持久化） ----------
class Task {
  constructor(name, programSrc, initial) {
    this.name = name;
    this.ram = new TernaryFlatStore();
    const words = programToWords(programSrc);
    words.forEach((w, i) => this.ram.raw.writeRaw(this.ram.raw.indexToAddr(i), w));
    // 初始状态
    this.ram.raw.writeRaw(this.ram.raw.indexToAddr(70), toBalancedTernary(initial));
    this.vm = new TernaryMachineVM({ fs: this.ram, progStart: 0, progSize: 40, dataStart: 40 });
    this.round = 0;
    this.done = false;
  }
  /** 执行一轮（到 HALT） */
  step() {
    this.round++;
    let steps = 0;
    while (this.vm.stateSnap.running && steps < 500) { this.vm.step(); steps++; }
    // 重新创建 VM（下次 round 从头执行）
    this.vm = new TernaryMachineVM({ fs: this.ram, progStart: 0, progSize: 40, dataStart: 40 });
    const out = this.ram.raw.read(this.ram.raw.indexToAddr(70));
    return out ? fromBalancedTernary(out) : 0;
  }
}

// ========== 测试 ==========
console.log("=== verify139 · TC-2 多任务交替执行 ===\n");

// --- 1. 创建两个任务 ---
const taskA = new Task("COUNTER_A", INC_A, 0);
const taskB = new Task("COUNTER_B", INC_B, 0);
ok(taskA.vm !== null && taskB.vm !== null, "两个任务创建", "A(+1/轮) B(+10/轮)");

// --- 2. 交替执行 4 轮 ---
console.log("  交替调度：");
const aResults = [], bResults = [];
for (let round = 1; round <= 4; round++) {
  const va = taskA.step();
  const vb = taskB.step();
  aResults.push(va);
  bResults.push(vb);
  console.log(`    Round ${round}: A=${va}  B=${vb}`);
}

// --- 3. 断言 ---
ok(JSON.stringify(aResults) === JSON.stringify([1, 2, 3, 4]), "任务 A 独立递增 +1", `A=[${aResults.join(",")}]`);
ok(JSON.stringify(bResults) === JSON.stringify([10, 20, 30, 40]), "任务 B 独立递增 +10", `B=[${bResults.join(",")}]`);
ok(aResults[3] === 4 && bResults[3] === 40, "4 轮后 A=4 B=40（互不干扰）");

// --- 4. 多任务状态隔离 ---
ok(taskA.ram !== taskB.ram, "任务 A/B 有独立内存空间");
ok(taskA.vm !== taskB.vm, "任务 A/B 有独立执行状态");

// --- 5. 继续运行（第 5-8 轮）---
for (let round = 5; round <= 8; round++) {
  aResults.push(taskA.step());
  bResults.push(taskB.step());
}
ok(aResults[7] === 8 && bResults[7] === 80, "第 5-8 轮继续递增", `A=[${aResults.join(",")}] B=[${bResults.join(",")}]`);

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log(`  TC-2 多任务：两个程序交替执行，各自独立递增，互不干扰`);
if (fail > 0) process.exit(1);
