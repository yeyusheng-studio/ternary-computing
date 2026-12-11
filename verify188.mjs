/** verify188 —— TC-2 VM 原生音频解码（直线代码展开，verify182 路线）
 *
 * 每样本 5 条指令（直接寻址，全部 < 9841）：
 *   LOAD R0, [delta_i]     ; 读 delta
 *   ADD R0, [prev]         ; += prev
 *   STORE [out_i], R0      ; 写 output
 *   STORE [prev], R0       ; 更新 prev
 *   （无需计数器——纯直线代码）
 *
 * 10 样本概念验证 → 50 条指令，全部直接寻址 < 9841 ✓
 */
import { TernaryFlatStore } from "./dist/core/ternaryFlatStore.js";
import { TernaryMachineVM } from "./dist/core/ternaryMachineVM.js";
import { toBalancedTernary, fromBalancedTernary } from "./dist/core/ternary.js";

let pass = 0, fail = 0;
function ok(c, n, d = "") { if (c) { pass++; console.log(`  ✅ ${n}${d ? " —— " + d : ""}`); } else { fail++; console.log(`  ❌ ${n}${d ? " —— " + d : ""}`); } }

console.log("=== verify188 · TC-2 VM 原生音频解码（直线代码展开） ===\n");

const N = 10;
const DELTA = 1000, OUT = 2000, PREV = 500;
const pool = new TernaryFlatStore(14);

/* 测试数据：正弦波 delta */
const deltas = [];
let acc = 0;
for (let i = 0; i < N; i++) {
  const target = Math.round(8000 * Math.sin(2 * Math.PI * 2 * i / N));
  deltas.push(target - acc);
  acc = target;
}

/* 写 delta 到池 */
for (let i = 0; i < N; i++)
  pool.raw.write(pool.raw.indexToAddr(DELTA + i), toBalancedTernary(deltas[i]));
pool.raw.write(pool.raw.indexToAddr(PREV), toBalancedTernary(0));

/* 生成直线代码（每样本 5 条：LOAD delta + LOAD prev + ADD + STORE out + STORE prev） */
const prog = [];
for (let i = 0; i < N; i++) {
  prog.push(`LOAD R0, [${DELTA + i}]`);
  prog.push(`LOAD R1, [${PREV}]`);
  prog.push(`ADD R0, R1`);
  prog.push(`STORE [${OUT + i}], R0`);
  prog.push(`STORE [${PREV}], R0`);
}
prog.push("HALT");

/* 汇编 + 写入池 */
const { assemble } = await import("./dist/core/tc2asm.js");
const asm = assemble(prog);
for (let i = 0; i < asm.words.length; i++)
  pool.raw.write(pool.raw.indexToAddr(i), asm.words[i]);
console.log(`程序 ${asm.words.length} 字（${N} 样本 × 4 + HALT = ${N * 5 + 1} 条指令）\n`);

/* 运行 VM */
const vm = new TernaryMachineVM({ fs: pool, progStart: 0, progSize: asm.words.length, dataStart: 0 });
let steps = 0;
while (vm.stateSnap.running && steps < 10000) { vm.step(); steps++; }
console.log(`VM 执行 ${steps} 步\n`);

/* 读回 PCM */
const pcm = new Int16Array(N);
for (let i = 0; i < N; i++) {
  const s = pool.raw.read(pool.raw.indexToAddr(OUT + i));
  pcm[i] = s ? fromBalancedTernary(s) : 0;
}

/* 验证 */
const refPcm = new Int16Array(N);
let prev = 0;
for (let i = 0; i < N; i++) { prev += deltas[i]; refPcm[i] = prev; }

let vmEq = true;
for (let i = 0; i < N; i++) if (pcm[i] !== refPcm[i]) { vmEq = false; break; }
ok(vmEq, "VM DPCM 输出 = 宿主参考（逐样本相等）", vmEq ? `${N} 样本全等` : "有分歧");

let peak = 0;
for (let i = 0; i < N; i++) if (Math.abs(pcm[i]) > peak) peak = Math.abs(pcm[i]);
ok(peak > 5000, "VM 输出为正弦波", `峰值 ${peak}`);
ok(steps === N * 5 + 1, "VM 执行步数精确", `${steps} = ${N * 5} + 1 (HALT)`);

/* 从池读回三进制（确认数据真的在池里） */
let poolOk = true;
for (let i = 0; i < N; i++) {
  const s = pool.raw.read(pool.raw.indexToAddr(OUT + i));
  if (!s || fromBalancedTernary(s) !== refPcm[i]) { poolOk = false; break; }
}
ok(poolOk, "VM 输出存储在池中（三进制格式）");

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log(`  TC-2 VM 原生音频：直线代码展开（verify182 路线），${N} 样本 × 4 指令，全部直接寻址`);
if (fail > 0) process.exit(1);
