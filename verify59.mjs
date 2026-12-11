/**
 * verify59：模型接 TC-1（VM 记忆指令 · 记忆当外设）
 *
 * ISA v1.6：MLEARN / MRECALL——三态场作为 VM 外设，
 * 程序能"背单词"：学三进制串进记忆，再用残缺串联想。
 *
 * 注意：模式串用含 T 的平衡三进制（如 1T0），避免与十进制立即数歧义
 * （纯数字 "101" 会被 resolveOperand 当十进制）。
 *
 * 验证：
 * 1. MLEARN 学一条 → MRECALL 残缺联想补全
 * 2. 更长的模式联想
 * 3. 多模式学完互不串扰（分层记忆）
 * 4. 未注入模型时报错
 * 5. 程序跑完记忆保留（可复用）
 */

import { TernaryVM2 } from "./dist/core/ternaryVM.js";
import { TernaryMem } from "./dist/core/ternaryMem.js";
import { TernaryLayeredModel } from "./dist/core/ternaryModel.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

console.log("== 模型接 TC-1（记忆外设） ==");

// 1. 学 1T0 → 残缺联想补全
console.log("\n[1] 学「1T0」→ 残缺联想补全");
{
  const mem = new TernaryMem();
  const model = new TernaryLayeredModel(3);
  const vm = new TernaryVM2([
    "LOAD R0, 1T0",     // 学 1T0（= 十进制 6）
    "MLEARN R0",
    "LOAD R0, 1T",      // 残缺 1T（两位）
    "MRECALL R0, R1",   // 联想回 1T0
    "HALT",
  ], {}, mem, model);
  const r = vm.run();
  check("程序正常结束", r.ok, r.msg);
  check("R1 联想含 1T0", vm.stateSnap.regs.R1.includes("1T0"), `R1=${vm.stateSnap.regs.R1}`);
  check("模型记忆 1 条", model.memorySize === 1);
}

// 2. 更长模式联想补全
console.log("\n[2] 学「1T01」→ 残缺联想");
{
  const mem = new TernaryMem();
  const model = new TernaryLayeredModel(4);
  const vm = new TernaryVM2([
    "LOAD R0, 1T01",    // 学
    "MLEARN R0",
    "LOAD R0, 1T0",     // 残缺（前三 位）
    "MRECALL R0, R1",
    "HALT",
  ], {}, mem, model);
  const r = vm.run();
  check("程序正常结束", r.ok, r.msg);
  check("R1 联想含 1T01", vm.stateSnap.regs.R1.includes("1T01"), `R1=${vm.stateSnap.regs.R1}`);
}

// 3. 多模式不串扰
console.log("\n[3] 多模式不串扰（分层记忆）");
{
  const mem = new TernaryMem();
  const model = new TernaryLayeredModel(3);
  const vm = new TernaryVM2([
    "LOAD R0, 1T0",     // 学 A（=6）
    "MLEARN R0",
    "LOAD R0, 11T",     // 学 B（=17，与 A 正交）
    "MLEARN R0",
    "LOAD R0, 1T",      // 残缺 A（两位）
    "MRECALL R0, R1",
    "HALT",
  ], {}, mem, model);
  const r = vm.run();
  check("程序正常结束", r.ok, r.msg);
  check("R1 联想含 1T0（A）", vm.stateSnap.regs.R1.includes("1T0"), `R1=${vm.stateSnap.regs.R1}`);
  check("模型记忆 2 条", model.memorySize === 2);
}

// 4. 未注入模型报错
console.log("\n[4] 未注入模型 → MLEARN 报错");
{
  const vm = new TernaryVM2([
    "LOAD R0, 1",
    "MLEARN R0",
  ]);
  const r = vm.run();
  check("报错", !r.ok && r.msg.includes("MLEARN 需要"), r.msg);
}

// 5. 记忆跨程序复用
console.log("\n[5] 记忆跨程序复用");
{
  const mem = new TernaryMem();
  const model = new TernaryLayeredModel(3);
  const vm1 = new TernaryVM2(["LOAD R0, 1T0", "MLEARN R0", "HALT"], {}, mem, model);
  vm1.run();
  const vm2 = new TernaryVM2(["LOAD R0, 1T", "MRECALL R0, R1", "HALT"], {}, mem, model);
  const r2 = vm2.run();
  check("程序2 正常", r2.ok, r2.msg);
  check("记忆复用：R1 → 1T0", vm2.stateSnap.regs.R1.includes("1T0"), `R1=${vm2.stateSnap.regs.R1}`);
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
