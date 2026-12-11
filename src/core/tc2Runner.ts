/**
 * Tc2Runner —— 在池上跑一段 TC-2 汇编程序（把"可编程"落到桌面）
 *
 * 约定（利用三进制的强项）：
 *   · **输入区**：调用方通过 `setup` 写入（默认 dataBase = 10000）
 *   · **输出区**：程序依次写 outBase、outBase+1……**遇到「空」即为结束**——
 *     不需要长度字段，也不怕程序提前退出（0=空 的经典用法）
 *   · 程序区从 0 开始；HALT 或越界即停
 *
 * 分工：汇编用 tc2asm，执行用 FastVM（第 124 场，真实负载 162× 加速）。
 */

import { TernaryFlatStore } from "./ternaryFlatStore.js";
import { TernaryMachineFast } from "./ternaryMachineFast.js";
import { assemble } from "./tc2asm.js";
import { toBalancedTernary, fromBalancedTernary } from "./ternary.js";

export interface RunOpts {
  /** 池规模（三进制位数），默认 12 → 531,441 格 */
  poolTrits?: number;
  /** 输入数据基址（默认 1000；须 ≤ 9841，否则立即数会静默溢出） */
  dataBase?: number;
  /** 输出区基址（默认 2000；须 ≤ 9841） */
  outBase?: number;
  /** 最多读取的输出个数（默认 256） */
  outLimit?: number;
  /** 步数上限（默认 500 万） */
  maxSteps?: number;
  /** 输入数据（按序写入 dataBase 起） */
  input?: number[];
}

export interface RunResult {
  ok: boolean;
  /** 有效执行步数 */
  steps: number;
  /** 输出区读到的值（遇「空」停止） */
  output: number[];
  /** 是否正常停机（HALT） */
  halted: boolean;
  /** 失败原因 */
  error?: string;
  /** 汇编后的字数 */
  progWords: number;
  ms: number;
}

/** 汇编并执行；`progStart/数据区` 按约定布局 */
export function runTc2(source: string[], opts: RunOpts = {}): RunResult {
  const poolTrits = opts.poolTrits ?? 12;
  const dataBase = opts.dataBase ?? 1000;
  const outBase = opts.outBase ?? 2000;
  const outLimit = opts.outLimit ?? 256;
  const maxSteps = opts.maxSteps ?? 5_000_000;
  const t0 = Date.now();

  // 立即数范围检查：9-trit 字长 → ±9841。超出会静默环绕（10000 变 -9683），提前拦住。
  const LIM = 9841;
  for (const line of source) {
    const nums = line.match(/-?\d+/g) ?? [];
    for (const t of nums) {
      const v = Number(t);
      if (Number.isFinite(v) && Math.abs(v) > LIM) {
        return {
          ok: false, steps: 0, output: [], halted: false,
          error: `立即数越界: ${v}（9-trit 上限 ±${LIM}，会造成静默环绕）于 "${line.trim()}"`,
          progWords: 0, ms: Date.now() - t0,
        };
      }
    }
  }

  let asm;
  try {
    asm = assemble(source);
  } catch (e) {
    return {
      ok: false, steps: 0, output: [], halted: false,
      error: `汇编失败: ${e instanceof Error ? e.message : String(e)}`,
      progWords: 0, ms: Date.now() - t0,
    };
  }

  const pool = new TernaryFlatStore(poolTrits);
  // 程序
  for (let i = 0; i < asm.words.length; i++)
    pool.raw.writeRawAt(i, asm.words[i]);
  // 输入
  if (opts.input) {
    for (let i = 0; i < opts.input.length; i++)
      pool.raw.writeRawAt(dataBase + i, toBalancedTernary(opts.input[i]).padStart(9, "0"));
    // 输入区末尾的「空」天然存在（未写入）——供程序用 TESTE 判定结束
  }

  let steps = 0, halted = false, error: string | undefined;
  try {
    const vm = new TernaryMachineFast({
      fs: pool, progStart: 0, progSize: asm.words.length, dataStart: 0,
    });
    while (vm.stateSnap.running && steps < maxSteps) {
      const r = vm.step();
      if (r.ok) { steps++; continue; }
      break;   // 越界/错误：由 haltReason 区分
    }
    // 用执行器报告的停机原因判定（HALT 才算正常停机；越界/错误都不算）
    if (vm.haltReason === "halt") halted = true;
    else if (vm.haltReason === "error") error = vm.lastErrorText ?? "运行错误";
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }

  // 读输出：遇到「空」即停（0=空 的哨兵用法）
  const output: number[] = [];
  for (let i = 0; i < outLimit; i++) {
    const s = pool.raw.readAt(outBase + i);
    if (s === null || s === undefined) break;
    output.push(fromBalancedTernary(s));
  }

  return {
    ok: !error, steps, output, halted, error,
    progWords: asm.words.length, ms: Date.now() - t0,
  };
}

/* ---------- 内置示例程序（桌面 RUN 可直接跑） ---------- */

export interface SampleProgram {
  name: string;
  title: string;
  input?: number[];
  source: string[];
}

/** 数组求和 + 元素个数（输入区遇「空」停止） */
const SUM: string[] = [
  "MOV R0, 1000",        // 输入指针
  "MOV R1, 0",            // 和
  "MOV R2, 0",            // 个数
  "LOOP:",
  "TESTE R3, [R0]",       // 空 → 结束
  "JN R3, DONE",
  "LOAD R3, [R0]",
  "ADD R1, R3",
  "ADD R2, 1",
  "ADD R0, 1",
  "JMP LOOP",
  "DONE:",
  "MOV R0, 2000",
  "STORE [R0], R1",       // 输出：和
  "ADD R0, 1",
  "STORE [R0], R2",       // 输出：个数
  "HALT",
];

/**
 * 最大值与最小值。
 * 注意：CMP 会用 R3 当标志寄存器（TC-2 约定），所以当前元素必须先存内存，
 * 每次比较后重新 LOAD——这是 4 寄存器架构的真实约束，示例里如实体现。
 */
const MINMAX: string[] = [
  "MOV R0, 1000",
  "LOAD R1, [R0]",        // max = 首元素
  "MOV R2, R1",           // min = 首元素
  "ADD R0, 1",
  "LOOP:",
  "TESTE R3, [R0]",
  "JN R3, DONE",
  "LOAD R3, [R0]",
  "STORE [100], R3",      // 暂存当前元素（R3 即将被 CMP 覆盖）
  "CMP R3, R1",
  "JP R3, NEWMAX",
  "JMP CHKMIN",
  "NEWMAX:",
  "LOAD R3, [100]",
  "MOV R1, R3",
  "CHKMIN:",
  "LOAD R3, [100]",
  "CMP R3, R2",
  "JN R3, NEWMIN",
  "JMP NEXT",
  "NEWMIN:",
  "LOAD R3, [100]",
  "MOV R2, R3",
  "NEXT:",
  "ADD R0, 1",
  "JMP LOOP",
  "DONE:",
  "MOV R0, 2000",
  "STORE [R0], R1",       // 输出：max
  "ADD R0, 1",
  "STORE [R0], R2",       // 输出：min
  "HALT",
];
/**
 * 斐波那契前 16 项（1,1,2,3,5,...）。
 * 4 寄存器不够做交换，用内存暂存 a/b/计数——顺带演示「内存当寄存器用」。
 * 更新顺序：输出 a → a=b（旧）→ b=a_old+b（先算再加，避免覆盖）。
 */
const FIB: string[] = [
  "MOV R0, 2000",        // 输出指针
  "MOV R1, 1",            // a
  "MOV R2, 1",            // b
  "STORE [100], R1",      // 存 a
  "STORE [101], R2",      // 存 b
  "MOV R1, 16",
  "STORE [102], R1",      // 存剩余项数
  "LOOP:",
  "LOAD R1, [102]",
  "CMP R1, 0",
  "JZ R3, DONE",
  "LOAD R1, [100]",       // a
  "STORE [R0], R1",       // 输出 a
  "ADD R0, 1",
  "LOAD R2, [101]",       // b
  "STORE [100], R2",      // a ← 旧 b
  "ADD R1, R2",           // a_old + b
  "STORE [101], R1",      // b ← a_old + b
  "LOAD R1, [102]",
  "ADD R1, T",            // 计数 -1
  "STORE [102], R1",
  "JMP LOOP",
  "DONE:",
  "HALT",
];

export const SAMPLES: SampleProgram[] = [
  { name: "SUM", title: "数组求和与计数", input: [5, 7, 9, 11, 13], source: SUM },
  { name: "MINMAX", title: "求最大值与最小值", input: [42, 7, 99, 3, 58, 1], source: MINMAX },
  { name: "FIB", title: "斐波那契前 16 项", source: FIB },
];

export function findSample(name: string): SampleProgram | undefined {
  return SAMPLES.find(s => s.name.toUpperCase() === name.toUpperCase());
}
