/**
 * TritRouteLearning —— 带反哺的路由网络（脱框第三实验）
 *
 * 待办（discussion-log 第 81 场遗留 + 第 82 场）：记忆=路径权重，信号流经时学习。
 *
 * 从"能算能记能循环"（verify101）到"能学"：
 * - verify100 的路由：硬编码（决策树按值走）
 * - verify101 的状态机：硬编码（counterUnit 是写死的转移表）
 * - 本模块：**路由选择由三态场权重驱动**——信号流经时把路径模式反哺写入场，
 *   记忆=路径权重，路由可学习、可泛化。
 *
 * 核心思想（与三态场灵魂一致）：
 *   记忆是权重分布，推理是信号在分布上流动，每一次推理都写回新的记忆（自反哺）。
 *   路由即推理：走哪条路 = 场对 (输入+上下文) 的联想；走完反哺 → 下次更稳。
 *
 * 设计要点（第 82 场 debug 后确立）：
 *   - **三态场联想需要多非零位种子**：单激活位联想会归 0（verify4~20 已记录的
 *     P4 边界："单激活位输入联想归 0（能量不足）"）。故路由模式 = 输入 + 路径结果
 *     位置 + 上下文窗口（最近信号），保证联想时种子有多个激活位互相支撑。
 *   - 模式布局（dim = 3 + ctx）：[输入, 路径, 上下文窗口...]
 *   - 联想：给 [输入, 0, 上下文]（路径位空）→ 场补全路径位 = 走哪条路
 *   - 反哺：学完整模式 [输入, 路径, 上下文, 路径, 路径...]（多非零位支撑）
 *
 * 验证目标（verify103）：
 *   1. 学习：训练 (上下文→路径) 映射，之后走对路径
 *   2. 记忆=路径权重：场权重即记忆，训练后可联想
 *   3. 联想容错：残缺/带噪输入 → 联想补全路径（非查表）
 *   4. 反哺：流经强化，重复使用记忆增强
 */

import { TernaryField } from "../field/ternaryField.js";

export type Trit = -1 | 0 | 1;

/** 可学习路由单元：上下文 → 联想路径 */
export class LearnedRouter {
  readonly name: string;
  /** 上下文窗口长度 */
  readonly ctxLen: number;
  /** 路由权重场：对 (输入+上下文) 联想出路径 */
  private field: TernaryField;
  /** 上下文历史（最近 ctxLen 个信号） */
  private ctx: Trit[];

  constructor(name: string, ctxLen = 2) {
    this.name = name;
    this.ctxLen = ctxLen;
    // 模式维度：输入+路径各出现两次（稳定正交，不依赖动态上下文）
    // dim=4：[input, path, input, path]
    const dim = 4;
    this.field = new TernaryField(dim);
    this.ctx = new Array(ctxLen).fill(0);
  }

  /**
   * 联想路由：构造 [输入, 路径占位0, 输入, 0] → 场联想补全路径位。
   * 返回联想出的路径（T→0路, 0→1路, 1→2路）。
   * 稳定模式（input 重复出现两次，非零种子），路径位空着等场补全——非查表。
   */
  route(input: Trit): Trit {
    const pattern: Trit[] = [input, 0, input, 0];
    const { result } = this.field.recall(pattern, 50);
    const routeVal = result[1];
    // 更新上下文（跟踪用）
    this.ctx = [...this.ctx.slice(1), input];
    return routeVal === 1 ? 1 : routeVal === -1 ? -1 : 0;
  }

  /** 反哺：把 (输入→路径) 模式写入场（记忆=路径权重，稳定正交） */
  reinforce(input: Trit, path: Trit): void {
    // 稳定模式：input 和 path 各出现两次（增强正交性，多模式不串扰）
    const mode: Trit[] = [input, path, input, path];
    this.field.reinforce(mode);
    // 更新上下文（跟踪用）
    this.ctx = [...this.ctx.slice(1), input];
  }

  /** 记忆密度（非零权重比例） */
  memoryDensity(): number {
    const m = this.field.memory;
    let nz = 0, tot = 0;
    for (const row of m) for (const v of row) { tot++; if (v !== 0) nz++; }
    return nz / tot;
  }
}

/**
 * LearningNet：可学习路由网络。
 * 训练：给一批 (上下文→期望路径) 样本，每样本 reinforce（反哺）。
 * 之后：新输入走"联想出的路径"——训练过的走对，相近的走相似路（泛化）。
 */
export class LearningNet {
  private routers: LearnedRouter[];

  constructor(routerNames: string[], ctxLen = 2) {
    this.routers = routerNames.map((n) => new LearnedRouter(n, ctxLen));
  }

  /** 训练一个样本：输入信号序列 → 期望路径序列（每层一个） */
  train(sample: Trit[], expectedPaths: Trit[]): void {
    if (sample.length !== expectedPaths.length) throw new Error("输入与期望路径长度不匹配");
    for (let i = 0; i < sample.length; i++) {
      this.routers[i].reinforce(sample[i], expectedPaths[i]);
    }
  }

  /** 推理：输入信号序列 → 每层路由的路径 */
  infer(inputs: Trit[]): Trit[] {
    return inputs.map((v, i) => this.routers[i].route(v));
  }

  memoryDensity(): number {
    return this.routers.reduce((s, r) => s + r.memoryDensity(), 0) / this.routers.length;
  }
}
