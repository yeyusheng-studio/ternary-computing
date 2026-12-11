/**
 * verify41：TC-1 三进制一号机 · 内存层（step0）
 *
 * 验证三进制自己的内存语义（不抄二进制的"初始全 0"）：
 * 1. 内存初始全「空」EMPTY，不是 0
 * 2. 平衡三进制地址空间：3^4 = 81 字，地址 -40..40，0 在正中
 * 3. 写后读回一致（round-trip）
 * 4. 0 ≠ 空：写入 "0" 后 isWritten=true（二进制分不清"数值0"和"没写过"）
 * 5. 越界地址报错
 * 6. VM LD/STORE 指令：数组求和（真程序，全程三进制）
 * 7. 寄存器间接寻址 [R1]
 * 8. 读空内存得 0（三态"未知/空"落到 0）
 */

import { TernaryMem, MEM_WORDS, ADDR_HALF, ADDR_TRITS } from "./dist/core/ternaryMem.js";
import { TernaryVM2 } from "./dist/core/ternaryVM.js";
import { fromBalancedTernary } from "./dist/core/ternary.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

console.log("== TC-1 三进制一号机 · 内存层 ==");

// 1. 初始全空
console.log("\n[1] 初始全「空」EMPTY");
{
  const mem = new TernaryMem();
  check("字数 = 3^4 = 81", MEM_WORDS === 81, `MEM_WORDS=${MEM_WORDS}`);
  check("寻址 4 trit", ADDR_TRITS === 4);
  check("地址中心 = ±40", ADDR_HALF === 40);
  check("初始已写 0 格", mem.writtenCount === 0);
  check("初始空 81 格", mem.emptyCount === 81);
  check("0 地址未写", !mem.isWritten("0"));
}

// 2. 地址解析
console.log("\n[2] 平衡三进制地址空间");
{
  check("addr 0 → 索引 40（正中）", TernaryMem.addrToIndex("0") === 40);
  check("addr 1T0 (=6) → 46", TernaryMem.addrToIndex("1T0") === 46);
  check("addr TT (=-4) → 36", TernaryMem.addrToIndex("TT") === 36);
  check("addr TTTT (=-40) 下边界", TernaryMem.addrToIndex("TTTT") === 0);
  check("addr 1111 (=40) 上边界", TernaryMem.addrToIndex("1111") === 80);
  check("索引→地址往返", TernaryMem.indexToAddr(46) === "1T0");
}

// 3. 写读 round-trip
console.log("\n[3] 写后读回");
{
  const mem = new TernaryMem();
  mem.write("1T0", "101");
  check("write→read 一致", mem.read("1T0") === "101");
  check("写入后 isWritten", mem.isWritten("1T0"));
  check("已写计数 = 1", mem.writtenCount === 1);
  mem.write("0", "T");
  mem.write("T0", "11");
  check("多格写入计数 = 3", mem.writtenCount === 3);
}

// 4. 0 ≠ 空（三进制自己的语义）
console.log("\n[4] 0 ≠ 空");
{
  const mem = new TernaryMem();
  check("初始 isWritten('0') = false", !mem.isWritten("0"));
  mem.write("0", "0");
  check("写入 '0' 后 isWritten = true", mem.isWritten("0"));
  check("读回 '0'", mem.read("0") === "0");
  check("写零也算写入（计数）", mem.writtenCount === 1);
}

// 5. 越界
console.log("\n[5] 越界保护");
{
  const mem = new TernaryMem();
  let threw = false;
  try { mem.write("1111", "1"); } catch { threw = true; } // 1111 合法=40 边界
  check("边界 1111 (=40) 可写", !threw);
  threw = false;
  try { mem.write("11111", "1"); } catch { threw = true; } // 11111 = 121 > 40
  check("11111 (=121) 越界报错", threw);
  threw = false;
  try { mem.read("TTTTT"); } catch { threw = true; } // = -121 < -40
  check("TTTTT (=-121) 越界报错", threw);
  threw = false;
  try { mem.write("1T0", ""); } catch { threw = true; }
  check("空值写入报错", threw);
}

// 6. VM：数组求和
console.log("\n[6] VM LD/STORE · 数组求和");
{
  const mem = new TernaryMem();
  const prog = [
    "; 把 5, 10, 15 存入地址 1/10/1T0（即 1/3/6），再读出累加",
    "LOAD R0, 5",
    "STORE [1], R0",
    "LOAD R0, 10",
    "STORE [10], R0",
    "LOAD R0, 15",
    "STORE [1T0], R0",
    "LOAD R1, 0",
    "LOAD R0, [1]",
    "ADD R1, R0",
    "LOAD R0, [10]",
    "ADD R1, R0",
    "LOAD R0, [1T0]",
    "ADD R1, R0",
    "HALT",
  ];
  const vm = new TernaryVM2(prog, {}, mem);
  const r = vm.run();
  check("程序正常结束", r.ok, r.msg);
  const s = vm.stateSnap;
  check("求和 R1 = 30", fromBalancedTernary(s.regs.R1) === 30, `R1=${s.regs.R1}`);
  check("内存写入 3 格", mem.writtenCount === 3);
  check("地址 1 存了 5", fromBalancedTernary(mem.read("1")) === 5);
  check("地址 10(=3) 存了 10", fromBalancedTernary(mem.read("10")) === 10);
  check("地址 1T0(=6) 存了 15", fromBalancedTernary(mem.read("1T0")) === 15);
}

// 7. 寄存器间接寻址
console.log("\n[7] 寄存器间接寻址 [R1]");
{
  const mem = new TernaryMem();
  const prog = [
    "LOAD R2, 10",      // R2 = 10（作为地址用）
    "LOAD R3, 42",
    "STORE [R2], R3",   // 写 42 到地址 10
    "LOAD R0, [R2]",    // 从地址 10 读回
    "HALT",
  ];
  const vm = new TernaryVM2(prog, {}, mem);
  const r = vm.run();
  check("程序正常结束", r.ok, r.msg);
  const s = vm.stateSnap;
  check("间接写读 R0 = R3", s.regs.R0 === s.regs.R3);
  check("R0 = 42", fromBalancedTernary(s.regs.R0) === 42, `R0=${s.regs.R0}`);
  check("地址 101(=10) 已写", mem.isWritten("101"));
}

// 8. 读空内存得 0
console.log("\n[8] 读空内存得 0");
{
  const mem = new TernaryMem();
  const prog = [
    "LOAD R0, [1T0]",  // 未写过 → 得 0
    "HALT",
  ];
  const vm = new TernaryVM2(prog, {}, mem);
  vm.run();
  check("读空 → R0 = 0", vm.stateSnap.regs.R0 === "0");
  check("但内存仍是空（未写入）", mem.emptyCount === 81);
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
