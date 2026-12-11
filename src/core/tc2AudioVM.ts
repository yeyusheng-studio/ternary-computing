/**
 * Tc2AudioVM —— TC-2 音频协处理器：VM 原生 DPCM 积分（verify189 程序的封装）
 *
 * 分工边界：AC 熵解码 = 宿主 I/O 设备（decodeDeltas2）；DPCM 积分 = TC-2 CPU
 * 原生计算——固定 13 条指令循环程序，与样本数无关：
 *
 *   LOAD R0, [OCELL]   ; R0 = 输出指针（宽值）
 *   MOV R1, 0          ; R1 = 累加器
 *   LOAD R2, [DCELL]   ; R2 = delta 指针（宽值）
 *   LOOP:
 *   TESTE R3, [R2]     ; R3 = T ↔ [R2] 未写（数组尽——"0=空"哨兵，三进制独有）
 *   JN R3, DONE
 *   LOAD R3, [R2]      ; delta_i
 *   ADD R3, R1         ; += prev
 *   STORE [R0], R3     ; out_i
 *   MOV R1, R3         ; prev ← acc
 *   ADD R2, 1 / ADD R0, 1 / JMP LOOP
 *   DONE: HALT
 *
 * 每样本 9 步，总步数 = 9N + 6（精确可预算）。verify189 已证：
 * 227,204 真实音频样本 VM 输出 == decodeAudio2 逐样本相等；
 * 宽地址：delta @3^13、输出 @3,000,000（寄存器间接，超 9-trit 直接寻址）。
 */

import { TernaryFlatStore } from "./ternaryFlatStore.js";
import { TernaryMachineVM } from "./ternaryMachineVM.js";
import { TernaryMachineFast } from "./ternaryMachineFast.js";
import { toBalancedTernary, fromBalancedTernary } from "./ternary.js";
import { assemble } from "./tc2asm.js";

const OCELL = 1000, DCELL = 1001;
const BASE_D = 1594323;   // 3^13 —— 远超 ±9841 直接寻址
const BASE_O = 3000000;

const PROGRAM = [
  "LOAD R0, [OCELL]",
  "MOV R1, 0",
  "LOAD R2, [DCELL]",
  "LOOP:",
  "TESTE R3, [R2]",
  "JN R3, DONE",
  "LOAD R3, [R2]",
  "ADD R3, R1",
  "STORE [R0], R3",
  "MOV R1, R3",
  "ADD R2, 1",
  "ADD R0, 1",
  "JMP LOOP",
  "DONE:",
  "HALT",
];

export class VmDpcm {
  private pool: TernaryFlatStore;
  private vm: TernaryMachineVM | null = null;
  private fast: TernaryMachineFast | null = null;
  private n: number;
  steps = 0;
  /** 精确总步数 = 9N + 6 */
  readonly total: number;

  constructor(deltas: Int32Array, poolWords = 14) {
    this.n = deltas.length;
    this.total = 9 * deltas.length + 6;
    this.pool = new TernaryFlatStore(poolWords);
    // 宽基址注入数据格（等价于"系统格注入"）
    this.pool.raw.write(this.pool.raw.indexToAddr(OCELL), toBalancedTernary(BASE_O));
    this.pool.raw.write(this.pool.raw.indexToAddr(DCELL), toBalancedTernary(BASE_D));
    // delta 数组写入远地址（delta=0 写 "0"，仍是已写格——0 值 ≠ 空格）
    for (let i = 0; i < deltas.length; i++)
      this.pool.raw.write(this.pool.raw.indexToAddr(BASE_D + i), toBalancedTernary(deltas[i]));
    // 程序汇编 + 写入池
    const asm = assemble(PROGRAM, { OCELL, DCELL });
    for (let i = 0; i < asm.words.length; i++)
      this.pool.raw.write(this.pool.raw.indexToAddr(i), asm.words[i]);
    // 第 124 场：改用高速执行器（预解码 + 索引直读写 + 整数寄存器）
    // 语义与原 VM 逐格等价（verify215 对拍 35/35），真实音频实测 162× 加速。
    this.fast = new TernaryMachineFast({ fs: this.pool, progStart: 0, progSize: asm.words.length, dataStart: 0 });
  }

  /** 跑一段步数（浏览器分块用，块间让出事件循环）；done = VM 停机 */
  runChunk(chunk = 60000): { done: boolean; progress: number; steps: number } {
    if (this.fast) {
      const r = this.fast.runChunk(chunk);
      this.steps = r.steps;
      return { done: r.done, progress: Math.min(1, r.steps / this.total), steps: r.steps };
    }
    const end = this.steps + chunk;
    while (this.vm!.stateSnap.running && this.steps < end) {
      this.vm!.step();
      this.steps++;
      if (this.steps % 400 === 0) this.vm!.clearTrace();
    }
    return { done: !this.vm!.stateSnap.running, progress: Math.min(1, this.steps / this.total), steps: this.steps };
  }

  /** 一口气跑完（Node 验证用） */
  runAll(maxSteps = 10_000_000): number {
    if (this.fast) { this.steps = this.fast.run(maxSteps); return this.steps; }
    while (this.vm!.stateSnap.running && this.steps < maxSteps) {
      this.vm!.step();
      this.steps++;
      if (this.steps % 400 === 0) this.vm!.clearTrace();
    }
    return this.steps;
  }

  /** 完成后读回 PCM（Int16） */
  pcm(): Int16Array {
    const out = new Int16Array(this.n);
    for (let i = 0; i < this.n; i++) {
      const s = this.pool.raw.readAt(BASE_O + i);   // 索引直读（免地址转换）
      out[i] = s ? fromBalancedTernary(s) : 0;
    }
    return out;
  }
}
