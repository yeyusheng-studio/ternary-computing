/**
 * SparseTrits —— 三态向量稀疏编码（1AIP P-C 猜想）
 *
 * 问题：三态 0 = 隔离/不参与，语义不同于二态 0 = 数值零。
 * 1AIP 换算需元数据标记"隔离 0"。P-C 验证：
 * 稀疏编码（只存非零位）的总成本能否被稀疏度覆盖？
 *
 * 三种编码对比：
 * 1. 朴素：每 trit 2 bit（-1→00, 0→01, 1→10），成本 = 2N
 * 2. 稀疏：只存非零位 {位置, 值}，成本 = K × (⌈log2N⌉ + 1)
 * 3. 信息论下界：N × log2(3) ≈ N × 1.585
 *
 * 位置 = 元数据（隐含标记"哪些位是隔离 0"），值 1 bit（±1）。
 */

export type Trit = -1 | 0 | 1;

/** 朴素编码成本：2 bit/trit */
export function naiveCost(n: number): number {
  return 2 * n;
}

/** 稀疏编码成本：K 个非零位 × (位置bit + 值bit) */
export function sparseCost(n: number, nonzero: number): number {
  if (nonzero === 0) return 0;
  const posBits = Math.ceil(Math.log2(n));
  return nonzero * (posBits + 1);
}

/** 信息论下界（均匀假设）：N × log2(3) = 1.585N */
export function lowerBound(n: number): number {
  return n * Math.log2(3);
}

/**
 * 真实熵下界（按实际分布）：N × H(p0, p-1, p1)
 * 稀疏数据 0 占比高 → 真实熵远低于 1.585N
 * 例：s=0.9（0占90%，±1各5%）→ H≈0.57 bit/trit
 */
export function entropyBound(n: number, s: number): number {
  const p0 = s;
  const pnz = (1 - s) / 2; // ±1 各占一半（对称假设）
  let h = 0;
  for (const p of [p0, pnz, pnz]) {
    if (p > 0) h -= p * Math.log2(p);
  }
  return n * h;
}

/** 稀疏度 s 时成本对比，返回 { naive, sparse, bound, sparseWins } */
export function compareAt(n: number, s: number) {
  const nonzero = Math.round((1 - s) * n);
  const naive = naiveCost(n);
  const sparse = sparseCost(n, nonzero);
  const bound = lowerBound(n);
  return {
    naive,
    sparse,
    bound,
    sparseWins: sparse < naive,
    beatsBound: sparse < bound,
    perTrit: sparse / n,
  };
}

/** 找稀疏度阈值：稀疏成本 < 朴素成本的最小 s（二分/线性扫描） */
export function findThreshold(n: number, step = 0.001): number {
  for (let s = 0; s <= 1; s += step) {
    if (compareAt(n, s).sparseWins) return s;
  }
  return -1; // 永不优于
}

/** 找稀疏度阈值：稀疏成本 < 信息论下界的最小 s */
export function findLowerBoundThreshold(n: number, step = 0.001): number {
  for (let s = 0; s <= 1; s += step) {
    if (compareAt(n, s).beatsBound) return s;
  }
  return -1;
}
