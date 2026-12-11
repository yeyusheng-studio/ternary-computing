/**
 * TritSparseField —— 0 不存在模型下的三态场（稀疏权重记忆）
 *
 * 待办（第 91 场，主线 A）：把"0 不存在"存储模型用到三态场上——
 * 三态场的权重矩阵本身就是大量 0=空（稀疏 Hebbian 只对非零位建关联），
 * 所以权重用"0 不存在"存储（例外列表：只存非零权重），联想检索直接在
 * 稀疏存储上跑。
 *
 * 与稠密 TernaryField 的关系：
 *   稠密：w[N][N] 数组，0 权重也占格
 *   稀疏：行索引 Map<i, {j, v>[]>，只存非零权重，归零即删（0 不存在）
 *
 * 关键 debug（verify113 初版）：
 *   1. recall 缺 protectZero（|h|<0.5 → 0，"不确定就归0"）→ 弱证据位被翻转，
 *      模式完整回忆漂移（19/30）。补上后与稠密 TernaryField 行为一致。
 *   2. 初版每行遍历全 Map → 比稠密还慢；改为行索引（rowMap），每轮只碰
 *      非零权重 O(w.size)——真正的结构性加速。
 */

export type Trit = -1 | 0 | 1;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}
function clampV(v: number): Trit {
  return v > 0 ? 1 : v < 0 ? -1 : 0;
}

export class SparseTernaryField {
  readonly n: number;
  /** 行索引：i → 该行非零权重列表（0 不存在：归零即删） */
  private rows = new Map<number, { j: number; v: number }[]>();
  /** 稠密对照（验证用） */
  private dense: number[][];

  constructor(n: number) {
    this.n = n;
    this.dense = Array.from({ length: n }, () => new Array(n).fill(0));
  }

  /** 清空全场（重学重建用——learn 确定性，按原序重学即复现权重） */
  clear(): void {
    this.rows.clear();
    this.dense = Array.from({ length: this.n }, () => new Array(this.n).fill(0));
  }

  private getRow(i: number): { j: number; v: number }[] {
    let row = this.rows.get(i);
    if (!row) { row = []; this.rows.set(i, row); }
    return row;
  }

  /**
   * 稀疏 Hebbian 学习：只对非零位两两建关联。
   * 0=空 不产生关联；权重归零立即删除（0 不存在）。
   */
  learn(pattern: Array<number | Trit>): void {
    const x = pattern.map((v) => (v > 0 ? 1 : v < 0 ? -1 : 0));
    const active = x.map((v, i) => ({ v, i })).filter((a) => a.v !== 0);
    for (let a = 0; a < active.length; a++) {
      const { v: xi, i } = active[a];
      for (let b = 0; b < active.length; b++) {
        if (a === b) continue;
        const { v: xj, i: j } = active[b];
        // 更新行索引（稀疏存储）
        const row = this.getRow(i);
        const idx = row.findIndex((e) => e.j === j);
        const nv = clamp((idx >= 0 ? row[idx].v : 0) + xi * xj, -1, 1);
        if (nv === 0) {
          if (idx >= 0) row.splice(idx, 1); // 0 不存在：归零即删
        } else if (idx >= 0) row[idx].v = nv;
        else row.push({ j, v: nv });
        // 同步稠密对照
        this.dense[i][j] = clamp(this.dense[i][j] + xi * xj, -1, 1);
      }
    }
  }

  /** 反哺：强化（同 learn） */
  reinforce(pattern: Array<number | Trit>): void {
    this.learn(pattern);
  }

  /**
   * 联想检索：稀疏权重上跑异步收敛。
   * protectZero（默认 true）：证据弱（|h|<0.5）的位归 0——"不确定就归0"，
   * 与稠密 TernaryField 行为一致，防弱证据位被误翻转。
   * 固定位（输入种子）不更新：联想只补全输出，不污染输入。
   */
  recall(
    pattern: Array<number | Trit>,
    maxIters = 200,
    opts: { fixed?: number[]; protectZero?: boolean; trace?: boolean } = {}
  ): { result: Trit[]; iters: number; converged: boolean; ops: number } {
    const fixedSet = opts.fixed ? new Set(opts.fixed) : null;
    const protect = opts.protectZero ?? true;
    const x: Trit[] = pattern.map((v) => (v > 0 ? 1 : v < 0 ? -1 : 0));
    let iters = 0, changed = true, ops = 0;
    const energies: number[] = [];
    while (changed && iters < maxIters) {
      changed = false;
      iters++;
      for (let i = 0; i < this.n; i++) {
        if (fixedSet?.has(i)) continue;
        let h = 0;
        // 只遍历第 i 行的非零权重（0 权重不参与计算 = 结构性加速）
        const row = this.rows.get(i);
        if (row) for (const { j, v } of row) { h += v * x[j]; ops++; }
        let next: Trit = protect && Math.abs(h) < 0.5 ? 0 : clampV(h);
        if (next !== x[i]) { x[i] = next; changed = true; }
      }
      if (opts.trace) energies.push(this.energy(x));
    }
    return { result: x, iters, converged: !changed, ops };
  }

  /** 能量 */
  energy(x: Trit[]): number {
    let e = 0;
    for (const [, row] of this.rows) for (const { j, v } of row) {
      // 每权重算一次，避免重复计数
    }
    // 对称矩阵：能量 = -1/2 sum_i,j w[i][j] x[i] x[j]，遍历上三角
    for (let i = 0; i < this.n; i++) {
      const row = this.rows.get(i);
      if (!row) continue;
      for (const { j, v } of row) {
        if (j >= i) e -= v * x[i] * x[j];
      }
    }
    return e / 2;
  }

  /** 0 不存在检查：例外列表里绝无 0 权重 */
  verifyNoZero(): boolean {
    for (const [, row] of this.rows) for (const e of row) if (e.v === 0) return false;
    return true;
  }

  /** 非零权重数（稀疏存储占用，含对称两份） */
  get exceptionCount(): number {
    let c = 0;
    for (const [, row] of this.rows) c += row.length;
    return c;
  }

  /** 稀疏度：1 - 非零权重 / N² */
  sparsity(): number {
    return 1 - this.exceptionCount / (this.n * this.n);
  }

  /** 稠密权重（验证对照） */
  get denseMatrix(): number[][] {
    return this.dense.map((row) => [...row]);
  }

  /** 与稠密矩阵一致性检查 */
  equalsDense(): boolean {
    for (let i = 0; i < this.n; i++) {
      const row = this.rows.get(i);
      for (let j = 0; j < this.n; j++) {
        const v = row?.find((e) => e.j === j)?.v ?? 0;
        if (this.dense[i][j] !== v) return false;
      }
    }
    return true;
  }
}
