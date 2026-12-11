/**
 * verify99：真冯诺依曼闭环——程序驻留三态内存，VM 从内存取指执行
 *
 * 待办（discussion-log 第 77/78 场）：ISA 机器码 + 程序驻留三态内存。
 *
 * 验证链路：
 * 1. 机器码编码：汇编程序 → 平衡三进制机器码字（每指令 2 字），round-trip 无损
 * 2. 程序驻留：机器码字写入 flat store 程序区块（0 隔离带划界），数据区块独立
 * 3. 真取指：TernaryMachineVM 的 PC=内存地址，从三态内存读 2 字→解码→执行
 * 4. 真程序执行：
 *    - 求和程序（LOAD/STORE/ADD 数据区块读写）
 *    - 跳转程序（JMP/JZ 条件分支）
 *    - 栈程序（PUSH/POP）
 *    - 调用程序（CALL/RET）
 *    - 三态 CMP 分支（CMP + JN/JP 三向）
 */
import { TernaryFlatStore } from "./dist/core/ternaryFlatStore.js";
import { TernaryMachineVM } from "./dist/core/ternaryMachineVM.js";
import { programToWords, wordsToProgram } from "./dist/core/tritMachineCode.js";
import { fromBalancedTernary, toBalancedTernary } from "./dist/core/ternary.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

console.log("== 真冯诺依曼闭环：机器码 + 程序驻留三态内存 ==");

// [0] 工具：把程序写到 flat store（机器码程序区用 allocRaw 保留定宽字），返回内部索引
function loadProgram(fs, prog, data) {
  const words = programToWords(prog);
  const progRegion = fs.allocRaw("prog", words, 1, 0);
  const progStart = fs.raw.addrToIndex(progRegion.start);
  let dataAddr = -1;
  if (data && data.length > 0) {
    const dataRegion = fs.alloc("data", data.map((v) => toBalancedTernary(v)), 1, 40);
    dataAddr = fs.raw.addrToIndex(dataRegion.start);
  }
  return { fs, progStart, progSize: words.length, dataAddr };
}

// [1] 机器码 round-trip
console.log("\n[1] 机器码编码 round-trip");
{
  const prog = [
    "LOAD R0, 5",
    "PUSH R0",
    "POP R1",
    "HALT",
  ];
  const words = programToWords(prog);
  const back = wordsToProgram(words);
  check(`程序 → ${words.length} 字`, words.length === 8);
  check("反汇编一致", back.length === 4 && back[0] === "LOAD R0, 5" && back[3] === "HALT",
    back.join(" | "));
}

// [2] 求和：程序从内存数据区块读 3 个数求和，写回 R2
// 地址模型：机器码 [N] = 内部索引 N（0..80）；数据区 startHint 固定，程序引用绝对索引
console.log("\n[2] 求和程序（LOAD 数据区块 + ADD）");
{
  const fs = new TernaryFlatStore();
  // 数据区固定到索引 40（数据）+ 隔离带；程序区从 0 开始（44 字 = 22 指令 × 2）
  const dataIdx = 44;
  const dataVals = [5, 3, 4].map((v) => toBalancedTernary(v));
  const dataRegion = fs.alloc("data", dataVals, 1, dataIdx);
  const dataAddr = fs.raw.addrToIndex(dataRegion.start);
  const words = programToWords([
    `LOAD R0, [${dataAddr}]`,
    `LOAD R1, [${dataAddr + 1}]`,
    "ADD R0, R1",
    `LOAD R1, [${dataAddr + 2}]`,
    "ADD R0, R1",
    "MOV R2, R0",
    "HALT",
  ]);
  const progRegion = fs.allocRaw("prog", words, 1, 0);
  const progStart = fs.raw.addrToIndex(progRegion.start);
  const vm = new TernaryMachineVM({ fs, progStart, progSize: words.length, dataStart: dataAddr });
  const run = vm.run();
  check("VM 正常结束", run.ok, run.msg);
  check("R2 = 12（5+3+4）", fromBalancedTernary(vm.stateSnap.regs.R2) === 12,
    `R2=${vm.stateSnap.regs.R2}`);
}

// [3] 跳转：JMP 跳过指令
console.log("\n[3] 跳转程序（JMP 行号偏移）");
{
  const fs = new TernaryFlatStore();
  const { progStart, progSize, dataAddr } = loadProgram(fs, [
    "LOAD R0, 1",
    "JMP 3",          // 跳到第 5 行（跳过 R0=2）
    "LOAD R0, 2",
    "HALT",           // 行 3
    "MOV R1, R0",     // 行 4
    "HALT",
  ], []);
  const vm = new TernaryMachineVM({ fs, progStart, progSize, dataStart: dataAddr });
  const run = vm.run();
  check("VM 正常结束", run.ok, run.msg);
  check("R0=1（跳过了 LOAD R0,2）", fromBalancedTernary(vm.stateSnap.regs.R0) === 1,
    `R0=${vm.stateSnap.regs.R0}`);
  check("R1=1（MOV 执行了）", fromBalancedTernary(vm.stateSnap.regs.R1) === 1,
    `R1=${vm.stateSnap.regs.R1}`);
}

// [4] 栈：PUSH/POP 后进先出
console.log("\n[4] 栈程序（PUSH/POP）");
{
  const fs = new TernaryFlatStore();
  const { progStart, progSize, dataAddr } = loadProgram(fs, [
    "LOAD R0, 5",
    "PUSH R0",
    "LOAD R0, 3",
    "PUSH R0",
    "POP R1",
    "POP R2",
    "HALT",
  ], []);
  const vm = new TernaryMachineVM({ fs, progStart, progSize, dataStart: dataAddr });
  const run = vm.run();
  check("VM 正常结束", run.ok, run.msg);
  check("后进先出 R1=3 R2=5", fromBalancedTernary(vm.stateSnap.regs.R1) === 3 && fromBalancedTernary(vm.stateSnap.regs.R2) === 5,
    `R1=${vm.stateSnap.regs.R1} R2=${vm.stateSnap.regs.R2}`);
}

// [5] 调用：CALL/RET
console.log("\n[5] 调用程序（CALL/RET）");
{
  const fs = new TernaryFlatStore();
  const { progStart, progSize, dataAddr } = loadProgram(fs, [
    "LOAD R0, 4",
    "CALL 3",         // 调用子程序（行 3）
    "MOV R2, R0",     // 返回后 R0=翻倍
    "HALT",
    "ADD R0, R0",     // 子程序：R0 = R0*2
    "RET",
  ], []);
  const vm = new TernaryMachineVM({ fs, progStart, progSize, dataStart: dataAddr });
  const run = vm.run();
  check("VM 正常结束", run.ok, run.msg);
  check("R0=8（4 翻倍）", fromBalancedTernary(vm.stateSnap.regs.R0) === 8, `R0=${vm.stateSnap.regs.R0}`);
  check("R2=8（返回后写入）", fromBalancedTernary(vm.stateSnap.regs.R2) === 8, `R2=${vm.stateSnap.regs.R2}`);
}

// [6] 三态 CMP 分支（负数/零/正数三向）
console.log("\n[6] 三态 CMP 分支（CMP + JN/JP 三向）");
{
  // 输入 -5 → JN 分支写 R2=1；输入 5 → JP 分支写 R3=1
  for (const [input, expect, regName] of [[-5, 1, "R2"], [5, 1, "R3"]]) {
    const fs = new TernaryFlatStore();
    const { progStart, progSize, dataAddr } = loadProgram(fs, [
      "CMP R0, 0",     // R0 由初始寄存器提供
      "JN 2",          // 负数 → 行 3（LOAD R2,1）
      "JP 3",          // 正数 → 行 5（LOAD R3,1）
      "LOAD R2, 1",
      "HALT",
      "LOAD R3, 1",
      "HALT",
    ], []);
    const vm = new TernaryMachineVM({
      fs, progStart, progSize, dataStart: dataAddr,
      initRegs: { R0: input },
    });
    const run = vm.run();
    check(`输入 ${input} 正常结束`, run.ok, run.msg);
    check(`输入 ${input} → ${regName}=1`, fromBalancedTernary(vm.stateSnap.regs[regName]) === expect,
      `R0=${vm.stateSnap.regs.R0} R2=${vm.stateSnap.regs.R2} R3=${vm.stateSnap.regs.R3}`);
  }
}

// [7] 无分区证据：程序/数据/栈共存，0 隔离带划界
console.log("\n[7] 无分区：程序/数据/栈共存于同一块存储");
{
  const fs = new TernaryFlatStore();
  const dataVals = [toBalancedTernary(42)];
  const dataRegion = fs.alloc("data", dataVals, 1, 30);
  const dataAddr = fs.raw.addrToIndex(dataRegion.start);
  const words = programToWords([
    "LOAD R0, 5",
    "PUSH R0",
    `LOAD R1, [${dataAddr}]`,
    "HALT",
  ]);
  const progRegion = fs.allocRaw("prog", words, 1, 0);
  const progStart = fs.raw.addrToIndex(progRegion.start);
  const vm = new TernaryMachineVM({ fs, progStart, progSize: words.length, dataStart: dataAddr });
  const run = vm.run();
  const st = fs.stats();
  check("VM 正常结束", run.ok, run.msg);
  check("R1=42（读数据区块）", fromBalancedTernary(vm.stateSnap.regs.R1) === 42, `R1=${vm.stateSnap.regs.R1}`);
  check("程序+数据+栈+隔离带 = 已写格数", st.written >= 8 + 1 + 1, `written=${st.written}`);
  check("剩余为空白（0=空）", st.empty === 81 - st.written, `empty=${st.empty}`);
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
