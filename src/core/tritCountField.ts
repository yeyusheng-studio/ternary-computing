/**
 * TritCountField —— 三态场的计数权重版本（真正的分布式联想记忆）
 *
 * 背景（第 119 场）：原 SparseTernaryField 的权重更新是
 *     w ← clamp(w + xi·xj, −1, +1)
 * 即**每看一条模式，权重就饱和**——两条模式之后所有共现对都钉在 ±1，
 * 后续模式无法再写入。实测：10 条模式、扰动 20% 后补全成功率仅 10%，
 * 远低于 Hopfield 理论（N=200 时应能稳健恢复十条）。
 * 产品里之所以能用，是靠"固定位锚定"（关键词位置已知），并非联想补全。
 *
 * 本实现改为计数权重（分布式 Hopfield）：
 *     w_ij ← Σ_μ x_i^μ x_j^μ   （无饱和累加；归零即删除，保持"0 不存在"）
 * 回看：h_i = Σ_j w_ij x_j；h_i > 0 → +1，< 0 → −1，= 0 → 0。
 *
 * 容量 ∝ 维度（约 0.138×支撑），而非"几条模式就满"。
 */

export type Trit = -1 | 0 | 1;

function clampV(v: number): Trit {
  return v > 0 ? 1 : v < 0 ? -1 : 0;
}

export class TritCountField {
  readonly n: number;
  /** 行索引：i → 该行非零权重（计数）列表；归零即删除 */
  private rows = new Map<number, { j: number; v: number }[]>();

  constructor(n: number) {
    this.n = n;
  }

  clear(): void {
    this.rows.clear();
  }

  private getRow(i: number): { j: number; v: number }[] {
    let row = this.rows.get(i);
    if (!row) { row = []; this.rows.set(i, row); }
    return row;
  }

  /** Hebbian 累加：w_ij += xi·xj（只对非零位；零不产生关联） */
  learn(pattern: Array<number | Trit>): void {
    const x = pattern.map(v => (v > 0 ? 1 : v < 0 ? -1 : 0));
    const active: { i: number; v: number }[] = [];
    for (let i = 0; i < x.length; i++) if (x[i] !== 0) active.push({ i, v: x[i] });
    for (let a = 0; a < active.length; a++) {
      const { i, v: xi } = active[a];
      const row = this.getRow(i);
      for (let b = 0; b < active.length; b++) {
        if (a === b) continue;
        const { i: j, v: xj } = active[b];
        const idx = row.findIndex(e => e.j === j);
        const nv = (idx >= 0 ? row[idx].v : 0) + xi * xj;
        if (nv === 0) {
          if (idx >= 0) row.splice(idx, 1);
        } else if (idx >= 0) row[idx].v = nv;
        else row.push({ j, v: nv });
      }
    }
  }

  reinforce(pattern: Array<number | Trit>): void {
    this.learn(pattern);
  }

  /**
   * 联想收敛：h_i = Σ_j w_ij x_j，按符号取三态。
   * fixed：已知线索位，不更新。
   * protectZero：|h| < 0 时归零（此处用 0 阈值，参数保留以兼容旧接口）。
   */
  recall(
    pattern: Array<number | Trit>,
    maxIters = 200,
    opts: { fixed?: number[]; protectZero?: boolean; trace?: boolean } = {}
  ): { result: Trit[]; iters: number; converged: boolean; ops: number } {
    const fixedSet = opts.fixed ? new Set(opts.fixed) : null;
    const x: Trit[] = pattern.map(v => (v > 0 ? 1 : v < 0 ? -1 : 0));
    const threshold = opts.protectZero === false ? 0 : 0.5;
    let iters = 0, changed = true, ops = 0;
    while (changed && iters < maxIters) {
      changed = false;
      iters++;
      for (let i = 0; i < this.n; i++) {
        if (fixedSet?.has(i)) continue;
        let h = 0;
        const row = this.rows.get(i);
        if (row) for (const { j, v } of row) { h += v * x[j]; ops++; }
        let next: Trit = Math.abs(h) <= threshold ? 0 : clampV(h);
        if (next !== x[i]) { x[i] = next; changed = true; }
      }
    }
    return { result: x, iters, converged: !changed, ops };
  }

  /** 非零权重数（稀疏占用） */
  get exceptionCount(): number {
    let c = 0;
    for (const [, row] of this.rows) c += row.length;
    return c;
  }

  /** 稀疏度：1 − 非零权重 / N² */
  sparsity(): number {
    return 1 - this.exceptionCount / (this.n * this.n);
  }

  /** 0 不存在检查 */
  verifyNoZero(): boolean {
    for (const [, row] of this.rows) for (const e of row) if (e.v === 0) return false;
    return true;
  }

  /** 稠密视图（符号化：+/−/0；验证对照用） */
  get denseMatrix(): number[][] {
    const m: number[][] = Array.from({ length: this.n }, () => new Array(this.n).fill(0));
    for (const [i, row] of this.rows) for (const { j, v } of row) m[i][j] = Math.sign(v);
    return m;
  }

  /** 权重计数的原始视图（调试用） */
  get rawCounts(): number[][] {
    const m: number[][] = Array.from({ length: this.n }, () => new Array(this.n).fill(0));
    for (const [i, row] of this.rows) for (const { j, v } of row) m[i][j] = v;
    return m;
  }
}
