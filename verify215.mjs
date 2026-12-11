/** verify215 —— FastVM 与黄金参考 VM 对拍 + 吞吐基准
 *
 * 铁律：**语义零变化**。同一程序、同一初始池，两条执行路径必须：
 *   · 步数相同   · 末态寄存器相同   · 池内容逐格相同   · 终止原因相同
 *
 * 覆盖：算术/比较/跳转/调用返回/栈/间接寻址/FAR/存在性检测/越界终止。
 * 另附吞吐基准（verify189 的音频积分程序，2 万样本）。
 */
import { readFileSync, existsSync } from "node:fs";
import { TernaryFlatStore } from "./dist/core/ternaryFlatStore.js";
import { TernaryMachineVM } from "./dist/core/ternaryMachineVM.js";
import { TernaryMachineFast } from "./dist/core/ternaryMachineFast.js";
import { toBalancedTernary } from "./dist/core/ternary.js";
import { assemble } from "./dist/core/tc2asm.js";

/* 仓库不含演示素材时优雅跳过（可用 gen-*.mjs 以自有素材生成） */
// SKIP_ASSET:demo/song_raw.pcm
if (!existsSync("demo/song_raw.pcm")) {
  console.log("⏭ SKIP：缺 demo/song_raw.pcm");
  process.exit(0);
}


let pass = 0, fail = 0;
function ok(c, n, d = "") { if (c) { pass++; console.log(`  ✅ ${n}${d ? " —— " + d : ""}`); } else { fail++; console.log(`  ❌ ${n}${d ? " —— " + d : ""}`); } }

console.log("=== verify215 · FastVM 对拍 ===\n");

/** 在同样初始池上分别跑两条路径，比对终态 */
function duel(name, program, defs = {}, opts = {}) {
  const asm = assemble(program, defs);
  const mk = () => {
    const pool = new TernaryFlatStore(opts.poolTrits ?? 14);
    for (const [addr, val] of Object.entries(opts.data ?? {}))
      pool.raw.writeRawAt(+addr, toBalancedTernary(val).padStart(9, "0"));
    for (let i = 0; i < asm.words.length; i++) pool.raw.writeRawAt(i, asm.words[i]);
    return pool;
  };

  const poolA = mk(), poolB = mk();
  const vm = new TernaryMachineVM({ fs: poolA, progStart: 0, progSize: asm.words.length, dataStart: 0 });
  vm.setTrace(false);
  let stepsA = 0;
  while (vm.stateSnap.running && stepsA < 2_000_000) {
    const r = vm.step();
    if (r.ok) stepsA++; else break;   // 越界/停机的那次调用不计入有效步
  }
  const snapA = vm.stateSnap;

  const fast = new TernaryMachineFast({ fs: poolB, progStart: 0, progSize: asm.words.length, dataStart: 0 });
  const stepsB = fast.run(2_000_000);
  const snapB = fast.stateSnap;

  const regsEq = snapA.regs.R0 === toBalancedTernary(snapB.regs.R0).padStart(9, "0").replace(/^0+/, "") ||
    toBalancedTernary(snapB.regs.R0) === snapA.regs.R0;
  // 更稳妥：数值比较
  const num = (s) => s === "0" ? 0 : (s === "T" ? -1 : s === "1" ? 1 : (s.length > 1 ? balNum(s) : +s));
  void regsEq; void num;

  const regEq = [0, 1, 2, 3].every(i => {
    const a = snapA.regs[`R${i}`];
    const b = snapB.regs[`R${i}`];
    return balToNum(a) === b;
  });

  const memWords = (opts.poolTrits ?? 14) === 14 ? 3 ** 14 : 3 ** (opts.poolTrits ?? 14);
  let memDiff = -1;
  for (let i = 0; i < memWords; i++) {
    const a = poolA.raw.readAt(i) ?? "0";
    const b = poolB.raw.readAt(i) ?? "0";
    if (normalizeEq(a, b) === false) { memDiff = i; break; }
  }

  ok(stepsA === stepsB, `${name}：步数一致`, `${stepsA} vs ${stepsB}`);
  ok(regEq, `${name}：末态寄存器一致`, `R0..R3 = ${[0,1,2,3].map(i=>snapB.regs[`R${i}`]).join(",")}`);
  ok(memDiff < 0, `${name}：池逐格一致`, memDiff < 0 ? "全等" : `首差异 @${memDiff}`);
  ok(snapA.running === snapB.running, `${name}：终止状态一致`, `running=${snapB.running}`);
  return { stepsA, stepsB };
}

/** 平衡三进制串 → 数值（兼容前导零） */
function balToNum(s) {
  if (s === null || s === undefined) return 0;
  let v = 0;
  for (const ch of s) v = v * 3 + (ch === "T" ? -1 : ch === "1" ? 1 : 0);
  return v;
}
/** 两格内容语义相等（允许前导零差异） */
function normalizeEq(a, b) {
  const na = a === null ? null : a.replace(/^0+(?=.)/, "");
  const nb = b === null ? null : b.replace(/^0+(?=.)/, "");
  if (na === null || nb === null) return na === nb;
  return balToNum(na) === balToNum(nb);
}

console.log("--- A. 算术与覆盖写 ---");
duel("ADD/SUB/MUL", [
  "MOV R0, 1234", "MOV R1, 567", "ADD R0, R1", "STORE [100], R0",
  "SUB R0, 200", "STORE [101], R0", "MOV R2, 7", "MUL R0, R2", "STORE [102], R0", "HALT",
], {}, { data: {} });

console.log("\n--- B. 比较与条件跳转 ---");
duel("CMP/JZ/JN/JP", [
  "MOV R0, 5", "CMP R0, 5", "JZ R3, EQ", "MOV R1, 0", "JMP END",
  "EQ:", "MOV R1, 111", "STORE [200], R1",
  "CMP R0, 9", "JN R3, NEG", "JMP END",
  "NEG:", "MOV R1, 222", "STORE [201], R1",
  "END:", "HALT",
], {}, {});

console.log("\n--- C. 调用与返回（CALL/RET + 栈）---");
duel("CALL/RET", [
  "MOV R0, 3", "CALL FUNC", "STORE [300], R0", "HALT",
  "FUNC:", "MOV R1, 10", "ADD R0, R1", "PUSH R0", "POP R2", "MOV R0, R2", "RET",
], {}, {});

console.log("\n--- D. 间接与 FAR 寻址 ---");
duel("间接/FAR", [
  "MOV R0, 1000",          // 指针
  "MOV R1, 42", "STORE [R0], R1",      // [1000]=42
  "ADD R0, 5",             // 1005
  "MOV R1, 77", "STORE [R0], R1",      // [1005]=77
  "MOV R2, 1000",
  "LOAD R3, [R2+5]",     // 读 [1005] = 77
  "STORE [400], R3",
  "MOV R0, 500",
  "STORE [R0+3], R1",    // [503]=77
  "LOAD R3, [R0+3]",
  "STORE [401], R3",
  "HALT",
], {}, {});

console.log("\n--- E. 存在性检测（TESTE 与「空」哨兵）---");
duel("TESTE 循环", [
  "MOV R0, 1000",           // 读指针
  "MOV R1, 0",              // 累加
  "LOOP:",
  "TESTE R3, [R0]",
  "JN R3, DONE",            // 空 → T(-1) → 结束
  "LOAD R2, [R0]",
  "ADD R1, R2",
  "ADD R0, 1",
  "JMP LOOP",
  "DONE:",
  "STORE [1100], R1",
  "HALT",
], {}, { data: { 1000: 5, 1001: 7, 1002: 9 } });

console.log("\n--- F. JMPR 与寄存器间接跳转 ---");
duel("JMPR", [
  "MOV R0, 40", "STORE [900], R0",         // 存目标地址（内部索引）
  "LOAD R1, [900]", "JMPR R1",
  "MOV R2, 1", "STORE [901], R2",           // 不应执行
  "HALT",
], {}, {});

console.log("\n--- G. 终止：PC 越界 ---");
duel("PC 越界", ["MOV R0, 1"], {}, {});

console.log("\n--- H. 吞吐基准（音频积分程序，2 万样本）---");
{
  const OCELL = 1000, DCELL = 1001;
  const PROGRAM = [
    "LOAD R0, [OCELL]", "MOV R1, 0", "LOAD R2, [DCELL]", "LOOP:",
    "TESTE R3, [R2]", "JN R3, DONE", "LOAD R3, [R2]", "ADD R3, R1",
    "STORE [R0], R3", "MOV R1, R3", "ADD R2, 1", "ADD R0, 1", "JMP LOOP",
    "DONE:", "HALT",
  ];
  const N = 20000;
  const asm = assemble(PROGRAM, { OCELL, DCELL });
  const mkPool = () => {
    const pool = new TernaryFlatStore(14);
    pool.raw.writeRawAt(OCELL, toBalancedTernary(3000000).padStart(9, "0"));
    pool.raw.writeRawAt(DCELL, toBalancedTernary(1594323).padStart(9, "0"));
    for (let i = 0; i < N; i++)
      pool.raw.writeRawAt(1594323 + i, toBalancedTernary((i % 200) - 100).padStart(9, "0"));
    for (let i = 0; i < asm.words.length; i++) pool.raw.writeRawAt(i, asm.words[i]);
    return pool;
  };

  const poolA = mkPool();
  const vm = new TernaryMachineVM({ fs: poolA, progStart: 0, progSize: asm.words.length, dataStart: 0 });
  vm.setTrace(false);
  let sA = 0;
  const tA = Date.now();
  while (vm.stateSnap.running && sA < 10_000_000) { vm.step(); sA++; }
  const msA = Date.now() - tA;

  const poolB = mkPool();
  const fast = new TernaryMachineFast({ fs: poolB, progStart: 0, progSize: asm.words.length, dataStart: 0 });
  const tB = Date.now();
  const sB = fast.run(10_000_000);
  const msB = Date.now() - tB;

  console.log(`  原 VM   ：${sA.toLocaleString()} 步 / ${msA}ms = ${(sA / msA / 1000).toFixed(2)}M 步/s`);
  console.log(`  FastVM  ：${sB.toLocaleString()} 步 / ${msB}ms = ${(sB / msB / 1000).toFixed(2)}M 步/s`);
  const speedup = msA / Math.max(msB, 1);
  console.log(`  加速比  ：${speedup.toFixed(1)}×`);

  ok(sA === sB, "音频程序步数一致", `${sA.toLocaleString()}`);
  ok(sA === 9 * N + 6, "步数符合 9N+6", `${sA}`);
  let outDiff = -1;
  for (let i = 0; i < N; i++) {
    const a = poolA.raw.readAt(3000000 + i);
    const b = poolB.raw.readAt(3000000 + i);
    if (normalizeEq(a ?? "0", b ?? "0") === false) { outDiff = i; break; }
  }
  ok(outDiff < 0, "输出逐样本一致", outDiff < 0 ? `${N.toLocaleString()} 样本全等` : `首差异 @${outDiff}`);
  ok(speedup >= 3, "加速 ≥3×（目标 10×）", `${speedup.toFixed(1)}×`);
}

console.log("\n--- I. 真实音频基准（227,204 样本，值域 ±32768）---");
const HAVE_AUDIO_ASSET = existsSync("demo/song_raw.pcm");
if (!HAVE_AUDIO_ASSET) {
  console.log("  ⏭ 跳过：缺 demo/song_raw.pcm（仓库不含音频素材；可用 gen-song.mjs 以自有音频生成）");
} else {
  const buf = readFileSync("demo/song_raw.pcm");
  const nAll = Math.floor(buf.length / 4);
  const n = Math.min(227204, nAll);        // 与 AT2 码流样本数一致
  const L = new Int16Array(n);
  for (let i = 0; i < n; i++) L[i] = buf.readInt16LE(i * 4);
  const deltas = new Int32Array(n);
  let prev = 0;
  for (let i = 0; i < n; i++) { deltas[i] = L[i] - prev; prev = L[i]; }
  const OCELL2 = 1000, DCELL2 = 1001, OUT2 = 3000000, DIN2 = 1594323;
  const asm2 = assemble([
    "LOAD R0, [OCELL]", "MOV R1, 0", "LOAD R2, [DCELL]", "LOOP:",
    "TESTE R3, [R2]", "JN R3, DONE", "LOAD R3, [R2]", "ADD R3, R1",
    "STORE [R0], R3", "MOV R1, R3", "ADD R2, 1", "ADD R0, 1", "JMP LOOP",
    "DONE:", "HALT",
  ], { OCELL: OCELL2, DCELL: DCELL2 });
  const mkPool2 = () => {
    const pool = new TernaryFlatStore(15);
    pool.raw.writeRawAt(OCELL2, toBalancedTernary(OUT2).padStart(9, "0"));
    pool.raw.writeRawAt(DCELL2, toBalancedTernary(DIN2).padStart(9, "0"));
    for (let i = 0; i < n; i++)
      pool.raw.writeRawAt(DIN2 + i, toBalancedTernary(deltas[i]).padStart(9, "0"));
    for (let i = 0; i < asm2.words.length; i++) pool.raw.writeRawAt(i, asm2.words[i]);
    return pool;
  };

  const poolA = mkPool2();
  const vm = new TernaryMachineVM({ fs: poolA, progStart: 0, progSize: asm2.words.length, dataStart: 0 });
  vm.setTrace(false);
  let sA = 0;
  const tA = Date.now();
  while (vm.stateSnap.running && sA < 20_000_000) {
    const r = vm.step();
    if (r.ok) sA++; else break;
    if (sA % 400 === 0) vm.clearTrace();
  }
  const msA = Date.now() - tA;

  const poolB = mkPool2();
  const fast = new TernaryMachineFast({ fs: poolB, progStart: 0, progSize: asm2.words.length, dataStart: 0 });
  const tB = Date.now();
  const sB = fast.run(20_000_000);
  const msB = Date.now() - tB;

  console.log(`  原 VM   ：${sA.toLocaleString()} 步 / ${(msA / 1000).toFixed(1)}s = ${(sA / msA / 1000).toFixed(2)}M 步/s`);
  console.log(`  FastVM  ：${sB.toLocaleString()} 步 / ${(msB / 1000).toFixed(2)}s = ${(sB / msB / 1000).toFixed(2)}M 步/s`);
  console.log(`  加速比  ：${(msA / Math.max(msB, 1)).toFixed(1)}×`);
  ok(sA === sB, "真实音频：步数一致", `${sA.toLocaleString()}`);
  ok(sA === 9 * n + 6, "步数 = 9N+6", `${9 * n + 6}`);
  let diff = -1;
  for (let i = 0; i < n; i++) {
    const a = poolA.raw.readAt(OUT2 + i);
    const b = poolB.raw.readAt(OUT2 + i);
    if (normalizeEq(a ?? "0", b ?? "0") === false) { diff = i; break; }
  }
  ok(diff < 0, "真实音频：输出逐样本一致", diff < 0 ? `${n.toLocaleString()} 样本全等` : `首差异 @${diff}`);
}

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
if (fail > 0) process.exit(1);