/**
 * verify54：flat store 接 VM（无分区存储跑真程序）
 *
 * 把无分区存储（TernaryFlatStore）作为 VM 的存储后端：
 * - VM 的 LOAD/STORE/PUSH/POP/TESTE 直接跑在 flat store 底层
 * - 程序/数据/栈共处同一块三态存储，区块由 0 隔离带划出
 * - 程序用 .def 把 flat store 分配的区块地址符号化（区块由数据决定）
 *
 * 验证：
 * 1. flat store 分配数据区块 → VM 程序读该区块求和
 * 2. 两个区块共存，VM 程序跨区块读
 * 3. 栈（PUSH/POP）在 flat store 上正常（0=哨兵语义仍在）
 * 4. TESTE 空检测在 flat store 上正常
 * 5. flat store 统计正确（无分区共处）
 */

import { TernaryFlatStore } from "./dist/core/ternaryFlatStore.js";
import { TernaryVM2 } from "./dist/core/ternaryVM.js";
import { assemble } from "./dist/core/tritAsm.js";
import { fromBalancedTernary } from "./dist/core/ternary.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

console.log("== flat store 接 VM ==");

// 1. 数据区块 + VM 求和
console.log("\n[1] flat store 分配数据 → VM 求和");
{
  const fs = new TernaryFlatStore();
  // 数据区块：数组 [5, 3, 4]（值 5,3,4），地址由 flat store 决定
  const r = fs.alloc("data", [toTern(5), toTern(3), toTern(4)], 0);
  const [a0, a1, a2] = r.addresses;

  // VM 程序：用 .def 把区块地址符号化，求和到 R2
  const src = [
    `.def A0, ${a0}`,
    `.def A1, ${a1}`,
    `.def A2, ${a2}`,
    "LOAD R0, [A0]",
    "LOAD R1, [A1]",
    "ADD  R0, R1",
    "LOAD R1, [A2]",
    "ADD  R0, R1",
    "MOV  R2, R0",
    "HALT",
  ].join("\n");
  const asm = assemble(src);
  check("汇编成功", asm.ok, asm.errors.join(";"));

  const vm = new TernaryVM2(asm.lines, {}, fs.raw);
  const run = vm.run();
  check("VM 正常结束", run.ok, run.msg);
  check("求和 R2 = 12（5+3+4）", fromBalancedTernary(vm.stateSnap.regs.R2) === 12, `R2=${vm.stateSnap.regs.R2}`);
  check("数据区块仍在 flat store", fs.readRegion("data").join(",") === [toTern(5), toTern(3), toTern(4)].join(","));
}

// 2. 跨区块读（两区块共存）
console.log("\n[2] 两区块共存，VM 跨区块读");
{
  const fs = new TernaryFlatStore();
  const rA = fs.alloc("A", [toTern(10)], 1);  // 隔离带 1 格
  const rB = fs.alloc("B", [toTern(20)], 0);
  const [aA] = rA.addresses;
  const [aB] = rB.addresses;
  const src = [
    `.def AA, ${aA}`,
    `.def AB, ${aB}`,
    "LOAD R0, [AA]",
    "LOAD R1, [AB]",
    "ADD  R0, R1",
    "MOV  R2, R0",
    "HALT",
  ].join("\n");
  const asm = assemble(src);
  const vm = new TernaryVM2(asm.lines, {}, fs.raw);
  const run = vm.run();
  check("VM 正常结束", run.ok, run.msg);
  check("A+B = 30", fromBalancedTernary(vm.stateSnap.regs.R2) === 30, `R2=${vm.stateSnap.regs.R2}`);
  check("A 与 B 间隔 1 格隔离带", fs.gapBetween("A", "B") === 1);
}

// 3. 栈在 flat store 上（0=哨兵）
console.log("\n[3] 栈在 flat store 上（0=哨兵语义）");
{
  const fs = new TernaryFlatStore();
  const vm = new TernaryVM2([
    "LOAD R0, 5",
    "PUSH R0",
    "LOAD R0, 3",
    "PUSH R0",
    "POP R1",
    "POP R2",
    "HALT",
  ], {}, fs.raw);
  const run = vm.run();
  check("VM 正常结束", run.ok, run.msg);
  check("后进先出 R1=3 R2=5", fromBalancedTernary(vm.stateSnap.regs.R1) === 3 && fromBalancedTernary(vm.stateSnap.regs.R2) === 5,
    `R1=${vm.stateSnap.regs.R1} R2=${vm.stateSnap.regs.R2}`);
  check("栈空 SP=0", vm.stateSnap.sp === 0);
}

// 4. TESTE 空检测在 flat store 上
console.log("\n[4] TESTE 空检测（flat store）");
{
  const fs = new TernaryFlatStore();
  const r = fs.alloc("data", ["1"], 0);
  const [a] = r.addresses;
  // 区块 data 有 1 格；后面地址是隔离带/其他——TESTE 检测 a 已写、a+1 空
  const next = toTern(fromBalancedTernary(a) + 1);
  const vm = new TernaryVM2([
    `TESTE R0, [${a}]`,
    `TESTE R1, [${next}]`,
    "HALT",
  ], {}, fs.raw);
  const run = vm.run();
  check("VM 正常结束", run.ok, run.msg);
  check("已写格 → R0=1", vm.stateSnap.regs.R0 === "1", `R0=${vm.stateSnap.regs.R0}`);
  check("空格 → R1=T", vm.stateSnap.regs.R1 === "T", `R1=${vm.stateSnap.regs.R1}`);
}

// 5. flat store 统计
console.log("\n[5] 无分区共处统计");
{
  const fs = new TernaryFlatStore();
  fs.alloc("data", ["1", "2", "3"], 1);
  const vm = new TernaryVM2([
    "LOAD R0, 5",
    "PUSH R0",
    "HALT",
  ], {}, fs.raw);
  vm.run();
  const st = fs.stats();
  check("已写 = 3 数据 + 1 栈 = 4", st.written === 4, `written=${st.written}`);
  check("总 81", st.total === 81);
  check("空白 = 77", st.empty === 77, `empty=${st.empty}`);
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);

function toTern(n) {
  if (n === 0) return "0";
  let x = Math.trunc(n), d = "";
  while (x !== 0) {
    let rem = x % 3, q = Math.trunc(x / 3);
    if (rem === 2) { rem = -1; q += 1; }
    else if (rem === -2) { rem = 1; q -= 1; }
    d = (rem === -1 ? "T" : rem === 1 ? "1" : "0") + d;
    x = q;
  }
  return d;
}
