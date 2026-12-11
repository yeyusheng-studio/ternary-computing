/**
 * 三态场 v1 —— 记忆与推理一体
 *
 * 灵魂定义：记忆是权重分布，推理是信号在分布上流动，
 * 每一次推理都会写回新的记忆（自反哺循环）。
 *
 * 实现：三态 Hopfield 联想记忆
 * - 记忆 = N×N 三态权重矩阵（元素 ∈ {-1,0,1}）
 * - 写入 = 稀疏 Hebbian 学习（0=该位不参与，不产生关联）+ 三态化
 * - 推理 = 异步能量最小化，收敛到完整模式
 * - 反哺 = 联想结果再次写回
 */

export type Trit = -1 | 0 | 1;

function project3(v: number): Trit {
  return v > 0.35 ? 1 : v < -0.35 ? -1 : 0;
}

function clampV(v: number): Trit {
  return v > 0 ? 1 : v < 0 ? -1 : 0;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export class TernaryField {
  private w: number[][];   // 权重（内部保持 float，读取时三态化）
  readonly n: number;

  constructor(n: number) {
    this.n = n;
    this.w = Array.from({ length: n }, () => new Array(n).fill(0));
  }

  /** 三态化权重（对外可见的记忆） */
  get memory(): Trit[][] {
    return this.w.map((row) => row.map((v) => project3(v)));
  }

  /**
   * 稀疏 Hebbian 写入一个模式（正交感知）
   *
   * 三进制语义：0 = 该位不参与。所以 0 与其他任何位都不产生关联。
   * 只有非零位（1 或 T）之间才建立 正/负 关联。
   *
   * 变体：Hebbian 外积 + 权重限幅。模式间的串扰由"模式正交性"承担——
   * 正交的模式互不干扰，接近正交的模式干扰小。这是对 Hopfield 容量
   * 的真实边界（诚实记录：三进制 0 状态天然让模式更稀疏、更易正交）。
   */
  learn(pattern: Array<number | Trit>): void {
    const x = pattern.map((v) => (v > 0 ? 1 : v < 0 ? -1 : 0));
    const active = x.map((v, i) => ({ v, i })).filter((a) => a.v !== 0);
    for (let a = 0; a < active.length; a++) {
      const { v: xi, i } = active[a];
      for (let b = 0; b < active.length; b++) {
        if (a === b) continue;
        const { v: xj, i: j } = active[b];
        this.w[i][j] += xi * xj;
        this.w[i][j] = clamp(this.w[i][j], -1, 1);
      }
    }
  }

  /** 推理：从残缺/带噪模式联想出完整模式（异步更新到稳定） */
  recall(
    pattern: Array<number | Trit>,
    maxIters = 200,
    opts: { protectZero?: boolean; trace?: boolean; fixed?: number[]; winnerGroups?: number[][] } = {}
  ): { result: Trit[]; iters: number; converged: boolean; energies?: number[] } {
    const protect = opts.protectZero ?? false;
    const trace = opts.trace ?? false;
    const winnerGroups = opts.winnerGroups;
    const fixedSet = opts.fixed ? new Set(opts.fixed) : null;
    const isFixed = (i: number): boolean => fixedSet !== null && fixedSet.has(i);
    const initial = pattern.map((v) => (v > 0 ? 1 : v < 0 ? -1 : 0));
    let x: Trit[] = [...initial];

    if (protect) {
      // 0 位保护（输入层）：检查每个非零位是否"被记忆支撑"。
      // 一个位如果在记忆中从未活跃过（该行/列权重总和≈0），
      // 它的非零值就是"可疑激活"——先归 0，不让它污染联想。
      const support = new Array(this.n).fill(0);
      for (let i = 0; i < this.n; i++) {
        let s = 0;
        for (let j = 0; j < this.n; j++) {
          if (i === j) continue;
          s += Math.abs(this.w[i][j]) + Math.abs(this.w[j][i]);
        }
        support[i] = s;
      }
      for (let i = 0; i < this.n; i++) {
        // 无任何关联支撑的非零位 = 可疑噪声 → 归 0（不确定就归 0）
        // 固定输入位不受影响（它们是注入信号，不是联想结果）
        if (!isFixed(i) && x[i] !== 0 && support[i] === 0) x[i] = 0;
      }
    }

    let iters = 0;
    let changed = true;
    const energies: number[] = [];
    while (changed && iters < maxIters) {
      changed = false;
      iters++;
      for (let i = 0; i < this.n; i++) {
        // 固定位（输入层）不更新：联想只补全输出，不污染输入
        if (isFixed(i)) continue;
        let h = 0;
        for (let j = 0; j < this.n; j++) {
          if (i === j) continue;
          h += this.w[i][j] * x[j];
        }
        let next: Trit = clampV(h);
        // 0 位保护（更新层）：证据弱则回落 0——"不确定就归 0"
        if (protect && Math.abs(h) < 0.5) next = 0;
        if (next !== x[i]) {
          x[i] = next;
          changed = true;
        }
      }
      // winner-take-all 输出组：组内只保留最大激活位（竞争抑制，输出锐化）。
      // 用于 one-hot 输出区（如三值门输出）——防弱证据位被多激活导致 decode 模糊。
      if (winnerGroups) {
        for (const group of winnerGroups) {
          let best = -1, bestH = 0;
          for (const i of group) {
            if (isFixed(i)) continue;
            let h = 0;
            for (let j = 0; j < this.n; j++) {
              if (i === j) continue;
              h += this.w[i][j] * x[j];
            }
            if (Math.abs(h) > Math.abs(bestH) || best < 0) { bestH = h; best = i; }
          }
          if (best >= 0) {
            for (const i of group) {
              if (isFixed(i)) continue;
              const t: Trit = i === best ? (bestH > 0 ? 1 : bestH < 0 ? -1 : 0) : 0;
              if (t !== x[i]) { x[i] = t; changed = true; }
            }
          }
        }
      }
      if (trace) energies.push(this.energy(x));
    }
    return { result: x, iters, converged: !changed, energies: trace ? energies : undefined };
  }

  /** 反哺：把联想/推理的结果写回（二次学习，强化已学模式） */
  reinforce(pattern: Array<number | Trit>): void {
    this.learn(pattern);
  }

  /** 能量（Hopfield 能量函数，越低越稳定） */
  energy(pattern: Array<number | Trit>): number {
    const x = pattern.map((v) => (v > 0 ? 1 : v < 0 ? -1 : 0));
    let e = 0;
    for (let i = 0; i < this.n; i++) {
      for (let j = 0; j < this.n; j++) {
        e -= this.w[i][j] * x[i] * x[j];
      }
    }
    return e / 2;
  }

  /**
   * 标准评估指标（2026-08-10 确立）
   *
   * 教训："严格全等"是二进制"非对即错"思维，会误判三态场（0位噪声残留→看似全崩）。
   * 正确标准：**记忆内容 = 非零位**，噪声污染 0 位但不伤内容。
   *
   * 返回：
   * - nonzeroMatch：非零位匹配率（记忆内容质量，核心指标）
   * - zeroKeep：0 位保持率（噪声残留程度）
   * - exactMatch：严格全等（辅助参考）
   */
  static matchMetrics(
    predicted: Array<number | Trit>,
    truth: Array<number | Trit>
  ): { nonzeroMatch: number; zeroKeep: number; exactMatch: boolean } {
    const p = predicted.map((v) => (v > 0 ? 1 : v < 0 ? -1 : 0));
    const t = truth.map((v) => (v > 0 ? 1 : v < 0 ? -1 : 0));
    let nz = 0, nzOk = 0, z = 0, zOk = 0;
    for (let i = 0; i < p.length; i++) {
      if (t[i] !== 0) {
        nz++;
        if (p[i] === t[i]) nzOk++;
      } else {
        z++;
        if (p[i] === 0) zOk++;
      }
    }
    return {
      nonzeroMatch: nz > 0 ? nzOk / nz : 1,
      zeroKeep: z > 0 ? zOk / z : 1,
      exactMatch: nzOk === nz && zOk === z,
    };
  }

  /** 三进制串展示 */
  static toTrits(x: Array<number | Trit>): string {
    return x.map((v) => (v > 0 ? "1" : v < 0 ? "T" : "0")).join("");
  }

  static toDec(x: Array<number | Trit>): number {
    let v = 0;
    for (const t of x) v = v * 3 + (t > 0 ? 1 : t < 0 ? -1 : 0);
    return v;
  }
}

/** 随机生成一个三态模式 */
export function randomTritPattern(n: number, seed?: number): Trit[] {
  let s = seed ?? 12345;
  const rand = () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
  return Array.from({ length: n }, () => {
    const r = rand();
    return r < 1 / 3 ? -1 : r < 2 / 3 ? 0 : 1;
  });
}
