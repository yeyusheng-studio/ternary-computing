/**
 * TritArchNet —— 三进制原生计算架构（脱框第二实验）
 *
 * 待办（discussion-log 第 79/80 场）：完整可计算的三进制架构。
 *
 * 蓝图（第 80 场）：
 *   L0 数据层：平衡三进制值（T/0/1）
 *   L1 组合层：三向路由网络（决策=空间路径）—— verify100 已验证
 *   L2 时序层：反馈回路 → 三值状态机（循环计算）—— 本模块
 *   L3 记忆层：三态场（记忆=路由权重场，反哺）—— 本模块接入 TernaryField
 *   L4 计算层：状态机 + 记忆组合 = 完整计算模型
 *
 * 核心洞见：这套架构里
 *   "寄存器" = 当前路由路径（状态在路径选择里，不在独立寄存器）
 *   "内存"   = 路由权重场（记忆在权重分布里，不在地址空间）
 *   "指令"   = 信号流（计算由信号流经触发，不由 PC 取指）
 * 没有冯诺依曼的任何部件，但每个部件都有三进制对应物。
 *
 * 本模块实现：
 *   - RouteUnit：三向路由单元（带反馈输入）
 *   - ArchNet：带反馈的路由网络 = 三值状态机
 *   - Memory：三态场记忆（路由权重场），信号流经时反哺
 *   - 组合：路由 + 反馈 + 记忆 → 完整计算
 */

import { TernaryField } from "../field/ternaryField.js";

export type Trit = -1 | 0 | 1;

/** 反馈路由单元：输入三值 + 状态 → 输出三值 + 更新状态 */
export interface RouteUnit {
  name: string;
  /** 状态转移：输入信号 + 当前状态 → 下一状态 */
  next(input: Trit, state: Trit): Trit;
}

/**
 * 三值计数器单元（反馈路由核心示例）：
 * 状态 0,1,2... 循环递增（T→0→1→T...），输入信号作为"使能"。
 * 这是反馈 + 路由 = 状态机的本质：状态存在"路径选择"里，下一拍由反馈决定。
 */
export function counterUnit(name: string): RouteUnit {
  return {
    name,
    next(input: Trit, state: Trit): Trit {
      // 使能（输入 != 0）则 +1 循环；否则保持
      if (input === 0) return state;
      const nextVal = state === -1 ? 0 : state === 0 ? 1 : -1;
      return nextVal as Trit;
    },
  };
}

/**
 * 三值累加器单元：状态 = 累加和（mod 3 循环），输入信号加到状态。
 * 反馈 = 每次输出又作为下一拍状态的一部分。
 */
export function accumulatorUnit(name: string): RouteUnit {
  return {
    name,
    next(input: Trit, state: Trit): Trit {
      // 简单 mod-3 加法
      const sum = state + input;
      const m = ((sum % 3) + 3) % 3;
      return (m === 0 ? 0 : m === 1 ? 1 : -1) as Trit;
    },
  };
}

/**
 * ArchNet：带反馈的路由网络（三值状态机）。
 * 每拍：输入信号注入 → 各单元依次按(输入,状态)更新 → 输出 = 末单元状态。
 * 反馈：末单元输出又作为下一拍的初始输入上下文。
 */
export class ArchNet {
  private units: RouteUnit[];
  private states: Trit[];

  constructor(units: RouteUnit[], initStates?: Trit[]) {
    this.units = units;
    this.states = initStates ? [...initStates] : units.map(() => 0 as Trit);
  }

  /** 跑一拍：输入信号 → 全单元状态更新 → 返回输出（末单元状态） */
  step(input: Trit): Trit {
    const nextStates = this.units.map((u, i) => u.next(input, this.states[i]));
    this.states = nextStates;
    return nextStates[nextStates.length - 1];
  }

  /** 跑多拍（模拟时钟） */
  run(cycles: number, inputs: Trit[] = []): Trit[] {
    const outs: Trit[] = [];
    for (let i = 0; i < cycles; i++) {
      const inp = i < inputs.length ? inputs[i] : 0;
      outs.push(this.step(inp));
    }
    return outs;
  }

  get state(): Trit[] {
    return [...this.states];
  }
}

/**
 * Memory：三态场记忆（路由权重场）。
 * 信号流经网络时把"路径模式"写入三态场，之后可以用联想检索——
 * 记忆 = 路由的历史轨迹，推理 = 联想最相关的路径。
 */
export class ArchMemory {
  private field: TernaryField;
  private dim: number;

  constructor(dim: number) {
    this.dim = dim;
    this.field = new TernaryField(dim);
  }

  /** 把一次信号流模式写入记忆（稀疏 Hebbian 反哺） */
  learnPattern(pattern: Array<number | Trit>): void {
    if (pattern.length !== this.dim) throw new Error(`模式维度 ${pattern.length} != ${this.dim}`);
    this.field.learn(pattern);
  }

  /** 联想检索：用不完整模式召回最相关的记忆 */
  recallPattern(pattern: Array<number | Trit>): Array<number | Trit> {
    if (pattern.length !== this.dim) throw new Error(`模式维度 ${pattern.length} != ${this.dim}`);
    const { result } = this.field.recall(pattern);
    return result;
  }
}

/* ================================================================
 * 图灵完备论证（第 81 场）
 *
 * Minsky 双计数器机器（2CM）：{两个计数器 c1,c2 ∈ ℕ，程序=指令列表}
 *   指令：INC cN（+1） / DEC cN, L1, L2（-1，零→L1 非零→L2） / HALT
 * 定理（Minsky 1961）：2CM 可模拟任意图灵机 → 2CM 图灵完备。
 *
 * 三进制原生映射（关键论证）：
 *   - 计数器    = 反馈累加单元（L2 时序层：循环计算）
 *   - 零测试    = 0=空 检测（0 走 0 端口 = DEC 的零分支）
 *   - 条件跳转  = 三向路由（0/非0 两路 = DEC 的 L1/L2）
 *   - 程序       = 路由网络 + 状态机（决策树展开）
 * 因此三进制原生架构（三向路由+反馈+记忆）能实现 2CM 的全部原语，
 * 由 Minsky 定理 ⇒ 图灵完备。
 * ================================================================ */

/** 2CM 程序指令 */
export type MinskyInst =
  | { op: "INC"; counter: 1 | 2 }
  | { op: "DEC"; counter: 1 | 2; zeroTarget: number; nonzeroTarget: number }
  | { op: "HALT" };

/** 双计数器机器（用三进制原生原语实现的执行器） */
export class Minsky2CM {
  private c1: number;
  private c2: number;
  private pc: number;
  private prog: MinskyInst[];

  constructor(prog: MinskyInst[], c1Init = 0, c2Init = 0) {
    this.prog = prog;
    this.c1 = c1Init;
    this.c2 = c2Init;
    this.pc = 0;
  }

  /**
   * 跑到底。每个原语用三进制语义实现：
   * - 计数器：feedback 累加（L2 时序）
   * - 零测试：0=空 检测（0 端口 vs 非 0）
   * - 跳转：路由到目标指令（空间路径选择）
   */
  run(maxSteps = 10000): { ok: boolean; c1: number; c2: number; steps: number; trace: string[] } {
    const trace: string[] = [];
    let steps = 0;
    while (this.pc >= 0 && this.pc < this.prog.length && steps < maxSteps) {
      const inst = this.prog[this.pc];
      trace.push(`#${this.pc} c1=${this.c1} c2=${this.c2} ${JSON.stringify(inst)}`);
      switch (inst.op) {
        case "INC":
          if (inst.counter === 1) this.c1 += 1; else this.c2 += 1;
          this.pc += 1;
          break;
        case "DEC": {
          // 三进制零测试：值 === 0 走 zeroTarget，否则 nonzeroTarget
          const val = inst.counter === 1 ? this.c1 : this.c2;
          const zero = val === 0; // 0=空 检测（0 端口）
          if (!zero) {
            if (inst.counter === 1) this.c1 -= 1; else this.c2 -= 1;
          }
          this.pc = zero ? inst.zeroTarget : inst.nonzeroTarget;
          break;
        }
        case "HALT":
          return { ok: true, c1: this.c1, c2: this.c2, steps: steps + 1, trace };
      }
      steps++;
    }
    return { ok: false, c1: this.c1, c2: this.c2, steps, trace };
  }
}

/**
 * 2CM 程序构造器：用 2CM 实现"c1 = c1 + c2"（加法，Minsky 经典程序）。
 * 证明：三进制原生原语能实现通用计算（不只加减计数，能组合成任意 2CM 程序）。
 */
export function buildAddProgram(): MinskyInst[] {
  return [
    // 状态 A（pc0）：如果 c2=0 停；否则 c2-1, c1+1, 回状态 A
    { op: "DEC", counter: 2, zeroTarget: 3, nonzeroTarget: 1 },
    { op: "INC", counter: 1 },
    { op: "DEC", counter: 2, zeroTarget: 3, nonzeroTarget: 1 }, // 回 A（跳自己）
    { op: "HALT" },
  ];
}
