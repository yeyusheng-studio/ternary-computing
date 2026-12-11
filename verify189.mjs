/** verify189 —— TC-2 VM 原生音频·循环程序版（真·计算机解码，非指令展开）
 *
 * 与 verify188（直线代码展开，每样本 5 条指令、程序随样本数增长）的本质区别：
 * 程序固定 13 条指令，**与样本数无关**——指针寄存器 + 条件跳转，这才是计算机。
 *
 * 分工边界：熵解码（AC）= 宿主 I/O 设备；DPCM 积分 = TC-2 CPU 原生计算。
 *
 * 寄存器排布（4 寄存器）：
 *   R0 = 输出指针（宽值）
 *   R1 = 累加器（prev）
 *   R2 = delta 指针（宽值，[R2] 寄存器间接寻址）
 *   R3 = 工作寄存器（TESTE 结果 / delta 值 / acc 中转——用完即弃）
 *
 * 终止机制 = **三进制独有的"0=空"哨兵**：TESTE 检测 delta 数组后的未写格，
 * 数组尽 → T → JN 跳出。无需计数器、无需长度立即数（二进制做不到：未初始化
 * 与值 0 不可区分）。本次顺带修复 ternaryMachineVM 的 TESTE（isWritten 恒
 * false 的陈年缺陷——TC-1 的 ternaryVM 一直是对的，TC-2 漏同步）。
 *
 * 每样本 9 条 VM 指令，总步数 = 9N + 6（精确可预算）。
 * 宽地址证明：delta @ 3^13 = 1,594,323、输出 @ 3,000,000——远超 9-trit 直接寻址 ±9841。
 * 全量验证：样例真实音频 227,204 样本，VM 输出 == decodeAudio2 逐样本相等。
 */
import { readFileSync, existsSync } from "node:fs";
import { TernaryFlatStore } from "./dist/core/ternaryFlatStore.js";
import { TernaryMachineVM } from "./dist/core/ternaryMachineVM.js";
import { toBalancedTernary, fromBalancedTernary } from "./dist/core/ternary.js";
import { decodeAudio2, decodeDeltas2 } from "./dist/core/ternaryAudio2.js";
import { assemble } from "./dist/core/tc2asm.js";

/* 仓库不含演示素材时优雅跳过（数据可用 gen-*.mjs 以自有素材生成） */
// SKIP_ASSET:demo/real.dpcm
if (!existsSync("demo/real.dpcm")) {
  console.log("\n⏭ SKIP：缺 demo/real.dpcm（AT2 音频码流）");
  process.exit(0);
}


let pass = 0, fail = 0;
function ok(c, n, d = "") { if (c) { pass++; console.log(`  ✅ ${n}${d ? " —— " + d : ""}`); } else { fail++; console.log(`  ❌ ${n}${d ? " —— " + d : ""}`); } }

/* 循环程序（11 条指令 + 标签；宽基址经内存格中转，其余操作数全部 < 9841） */
const OCELL = 1000, DCELL = 1001;
const PROGRAM = [
  "LOAD R0, [OCELL]",     // R0 ← 输出基址（宽值）
  "MOV R1, 0",            // R1 = prev = 0
  "LOAD R2, [DCELL]",     // R2 ← delta 基址（宽值）
  "LOOP:",
  "TESTE R3, [R2]",       // R3 = T ↔ [R2] 未写（数组尽）
  "JN R3, DONE",          // 数组尽 → 结束
  "LOAD R3, [R2]",        // R3 = delta_i（寄存器间接，任意宽）
  "ADD R3, R1",           // += prev
  "STORE [R0], R3",       // out_i
  "MOV R1, R3",           // prev ← acc
  "ADD R2, 1",            // delta 指针++
  "ADD R0, 1",            // 输出指针++
  "JMP LOOP",
  "DONE:",
  "HALT",
];
const DEFS = { OCELL, DCELL };
/** 预期步数：3 初始化 + 9N 数据轮（每样本 9 步）+ 2 终止轮（TESTE 空格 + JN 跳走）+ 1 HALT */
const expectSteps = (n) => 9 * n + 6;

/** 在 pool 上跑 VM DPCM 积分，返回 { pcm, steps, ms, progWords } */
function runVMDpcm(deltas, baseD, baseO, poolWords = 14) {
  const pool = new TernaryFlatStore(poolWords);
  // 数据格：宽基址（host 直写——等价于"系统格注入"）
  pool.raw.write(pool.raw.indexToAddr(OCELL), toBalancedTernary(baseO));
  pool.raw.write(pool.raw.indexToAddr(DCELL), toBalancedTernary(baseD));
  // delta 数组写入远地址（delta=0 写 "0"，仍是已写格——0 值 ≠ 空格）
  for (let i = 0; i < deltas.length; i++)
    pool.raw.write(pool.raw.indexToAddr(baseD + i), toBalancedTernary(deltas[i]));
  // 程序汇编 + 写入池
  const asm = assemble(PROGRAM, DEFS);
  for (let i = 0; i < asm.words.length; i++)
    pool.raw.write(pool.raw.indexToAddr(i), asm.words[i]);
  // VM 执行（trace 500 条守卫会误杀长任务——周期清空，兼控内存）
  const vm = new TernaryMachineVM({ fs: pool, progStart: 0, progSize: asm.words.length, dataStart: 0 });
  const t0 = Date.now();
  let steps = 0;
  while (vm.stateSnap.running && steps < 10_000_000) {
    vm.step();
    steps++;
    if (steps % 400 === 0) vm.clearTrace();
  }
  const ms = Date.now() - t0;
  // 读回 PCM
  const pcm = new Int16Array(deltas.length);
  for (let i = 0; i < deltas.length; i++) {
    const s = pool.raw.read(pool.raw.indexToAddr(baseO + i));
    pcm[i] = s ? fromBalancedTernary(s) : 0;
  }
  return { pcm, steps, ms, progWords: asm.words.length };
}

console.log("=== verify189 · TC-2 VM 原生音频·循环程序版 ===\n");
console.log(`程序 ${PROGRAM.filter(l => !l.endsWith(":")).length} 条指令（固定，与样本数无关）\n`);

/* ---------- 第一部分：小规模合成信号，精确断言 ---------- */
console.log("--- A. 合成信号 N=1000（步数精确 + 数值精确 + 含零 delta） ---");
const NA = 1000;
const deltasA = [];
{
  let acc = 0;
  for (let i = 0; i < NA; i++) {
    const target = Math.round(12000 * Math.sin(2 * Math.PI * 7 * i / NA) * Math.exp(-i / 600));
    deltasA.push(target - acc);
    acc = target;
  }
  deltasA[500] = 0;   // 强制含零 delta——验证"写 0 ≠ 空"不会误判数组尽
}
const refA = new Int16Array(NA);
{ let p = 0; for (let i = 0; i < NA; i++) { p += deltasA[i]; refA[i] = Math.max(-32768, Math.min(32767, p)); } }

const rA = runVMDpcm(deltasA, 500000, 600000);
let eqA = true;
for (let i = 0; i < NA; i++) if (rA.pcm[i] !== refA[i]) { eqA = false; break; }
ok(eqA, "VM DPCM 输出 = 宿主参考（N=1000 逐样本相等，含零 delta）");
ok(rA.steps === expectSteps(NA), "VM 步数精确", `${rA.steps} = 9×${NA}+6`);
ok(rA.progWords <= 30, "程序固定长度（与 N 无关）", `${rA.progWords} 字`);

/* ---------- 第二部分：真实音频全量（样例 T2V，AT2 码流） ---------- */
console.log("\n--- B. 真实音频全量（demo/real.dpcm） ---");
const atxt = readFileSync("demo/real.dpcm", "utf8");
const aStream = atxt.trim().split(/\r?\n/);
const deltas = decodeDeltas2(aStream);
const pcmHost = decodeAudio2(aStream);
const zeros = deltas.reduce((s, d) => s + (d === 0 ? 1 : 0), 0);
console.log(`  AT2 码流 ${aStream.length} 格 → ${deltas.length.toLocaleString()} 样本 delta（含 ${zeros} 个零）`);

// 宿主一致性：delta 积分 == decodeAudio2（证明 decodeDeltas2 边界切分正确）
{
  let p = 0, same = true;
  for (let i = 0; i < deltas.length; i++) {
    p += deltas[i];
    if (Math.max(-32768, Math.min(32767, p)) !== pcmHost[i]) { same = false; break; }
  }
  ok(same, "decodeDeltas2 积分 == decodeAudio2（宿主侧边界正确）");
}

// 全量 VM 执行
const BASE_D = 1594323;   // 3^13 —— 远超直接寻址
const BASE_O = 3000000;
console.log(`  delta 数组 @${BASE_D.toLocaleString()}（>${9841}，寄存器间接触达）`);
const rB = runVMDpcm(deltas, BASE_D, BASE_O);
console.log(`  VM 执行 ${rB.steps.toLocaleString()} 步 / ${rB.ms}ms（${(rB.steps / Math.max(rB.ms, 1) / 1000).toFixed(1)}M 步/s）`);

let eqB = true, firstDiff = -1;
for (let i = 0; i < deltas.length; i++)
  if (rB.pcm[i] !== pcmHost[i]) { eqB = false; firstDiff = i; break; }
ok(eqB, "VM 全量输出 == decodeAudio2（逐样本相等）", eqB ? `${deltas.length.toLocaleString()} 样本全等` : `首分歧 @${firstDiff}: VM=${rB.pcm[firstDiff]} host=${pcmHost[firstDiff]}`);
ok(rB.steps === expectSteps(deltas.length), "全量步数精确", `${rB.steps.toLocaleString()} = 9×${deltas.length.toLocaleString()}+6`);
ok(BASE_D > 9841 && eqB, "宽地址证明：寄存器指针触达远超 ±9841 的池区");

// 波形健全性：VM 输出应为可听音频（峰值合理、非全零）
{
  let peak = 0, nz = 0;
  for (let i = 0; i < rB.pcm.length; i++) { const a = Math.abs(rB.pcm[i]); if (a > peak) peak = a; if (a > 100) nz++; }
  ok(peak > 3000 && nz > rB.pcm.length / 4, "VM 输出为真实波形", `峰值 ${peak}，有声样本 ${Math.round(nz / rB.pcm.length * 100)}%`);
}

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log(`  VM 原生音频：固定 13 条指令循环程序，每样本 9 条指令，"0=空"哨兵终止（三进制独有）`);
console.log(`  分工：AC 熵解码 = I/O 设备；DPCM 积分 = TC-2 CPU（${expectSteps(deltas.length).toLocaleString()} 步精确执行）`);
if (fail > 0) process.exit(1);
