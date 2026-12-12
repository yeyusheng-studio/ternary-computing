/**
 * ternaryEcc9 —— GF(9) Reed-Solomon [8,6]（2 parity symbols，纠 2 擦除）
 *
 * GF(9) = GF(3)[x]/(x²+1)，元素 a+b·x（a,b∈GF(3)），用整数 3a+b 表示。
 * 一个 GF(9) 符号 = 2 trits。
 *
 * 码字：n=8 符号 = 16 trits；k=6 数据符号 = 12 trits；r=2 校验符号 = 4 trits。
 * 校验矩阵 H 为 2×8 Vandermonde：H[j][i] = x_i^j，x_i = 0..7（GF(9) 全部元素）。
 * 任意 ≤2 列线性无关 → 任意 ≤2 擦除可唯一恢复。
 *
 * 同等 2 bit/单元下：
 *   数据 12 trits = 12·log2(3) = 19.02 info bits
 *   物理 16 单元 ×2 = 32 bits
 *   码字成功率 P(≤2/8 擦除) → 有效吞吐 ~0.594（p 较小时）
 * 对比 GF(3) [4,2] 的 0.396、二进制 [7,4] Hamming 的 0.286。
 */

export type G9 = number; // 0..8

const INV: number[] = new Array(9).fill(0);
for (let i = 1; i < 9; i++) for (let j = 1; j < 9; j++) if (mul9(i, j) === 1) INV[i] = j;

// 表示：index = 常数项 + 3·x 系数（所以 1 就是乘法单位元，x = 3）
function parts(a: G9): [number, number] { return [a % 3, Math.floor(a / 3)]; }
function pack(a: number, b: number): G9 { return ((a % 3 + 3) % 3) + 3 * ((b % 3 + 3) % 3); }

export function add9(a: G9, b: G9): G9 {
  const [a0, a1] = parts(a), [b0, b1] = parts(b);
  return pack(a0 + b0, a1 + b1);
}
export function neg9(a: G9): G9 {
  const [a0, a1] = parts(a);
  return pack(-a0, -a1);
}
export function sub9(a: G9, b: G9): G9 { return add9(a, neg9(b)); }
export function mul9(a: G9, b: G9): G9 {
  const [a0, a1] = parts(a), [b0, b1] = parts(b);
  // (a0+a1x)(b0+b1x) = a0b0 + (a0b1+a1b0)x + a1b1 x², x²=-1=2
  const r0 = a0 * b0 + 2 * a1 * b1;
  const r1 = a0 * b1 + a1 * b0;
  return pack(r0, r1);
}
export function inv9(a: G9): G9 {
  if (a === 0) throw new Error("0 无逆元");
  return INV[a];
}
export function pow9(a: G9, e: number): G9 {
  let r: G9 = 1;
  for (let i = 0; i < e; i++) r = mul9(r, a);
  return r;
}

export const RS9_N = 8;
export const RS9_K = 6;
const RS9_R = RS9_N - RS9_K;

function hMatrix(): G9[][] {
  const H: G9[][] = [];
  for (let j = 0; j < RS9_R; j++) {
    const row: G9[] = [];
    for (let i = 0; i < RS9_N; i++) row.push(pow9(i, j));
    H.push(row);
  }
  return H;
}
const H9 = hMatrix();

/** GF(9) 线性方程组求解（n×n）；奇异返回 null */
function solve9(A: G9[][], b: G9[]): G9[] | null {
  const n = A.length;
  const M = A.map((row, i) => row.slice().concat([b[i]]));
  for (let col = 0; col < n; col++) {
    let piv = -1;
    for (let r = col; r < n; r++) if (M[r][col] !== 0) { piv = r; break; }
    if (piv < 0) return null;
    if (piv !== col) { const t = M[piv]; M[piv] = M[col]; M[col] = t; }
    const inv = inv9(M[col][col]);
    for (let c = col; c <= n; c++) M[col][c] = mul9(M[col][c], inv);
    for (let r = 0; r < n; r++) {
      if (r === col || M[r][col] === 0) continue;
      const f = M[r][col];
      for (let c = col; c <= n; c++) M[r][c] = sub9(M[r][c], mul9(f, M[col][c]));
    }
  }
  const x: G9[] = [];
  for (let i = 0; i < n; i++) x.push(M[i][n]);
  return x;
}

/** 6 数据符号 → 8 码字符号（系统码：前 6 数据，后 2 校验） */
export function encodeRs9(data: G9[]): G9[] {
  if (data.length !== RS9_K) throw new Error(`需要 ${RS9_K} 个数据符号`);
  const rhs: G9[] = [];
  for (let j = 0; j < RS9_R; j++) {
    let s: G9 = 0;
    for (let i = 0; i < RS9_K; i++) s = add9(s, mul9(H9[j][i], data[i]));
    rhs.push(neg9(s));
  }
  const Hp: G9[][] = [];
  for (let j = 0; j < RS9_R; j++) {
    const row: G9[] = [];
    for (let i = RS9_K; i < RS9_N; i++) row.push(H9[j][i]);
    Hp.push(row);
  }
  const par = solve9(Hp, rhs);
  if (!par) throw new Error("校验矩阵奇异（不应发生）");
  return data.concat(par);
}

/**
 * 擦除解码：code 中 null=擦除；≤2 擦除返回完整 8 符号，否则 null。
 * 非擦除的错值会表现为 syndrome 非零 → null。
 */
export function decodeRs9(code: (G9 | null)[]): G9[] | null {
  if (code.length !== RS9_N) throw new Error(`码字长度必须为 ${RS9_N}`);
  const er: number[] = [];
  for (let i = 0; i < RS9_N; i++) if (code[i] === null) er.push(i);
  if (er.length > RS9_R) return null;
  const out = code.slice() as (G9 | null)[];

  if (er.length === 0) {
    for (let j = 0; j < RS9_R; j++) {
      let s: G9 = 0;
      for (let i = 0; i < RS9_N; i++) s = add9(s, mul9(H9[j][i], out[i] as G9));
      if (s !== 0) return null;
    }
    return out as G9[];
  }

  // 用前 e 行构造 e×e Vandermonde（x 互异 → 可逆）
  const e = er.length;
  const A: G9[][] = [];
  const b: G9[] = [];
  for (let j = 0; j < e; j++) {
    const row: G9[] = [];
    for (const pos of er) row.push(H9[j][pos]);
    A.push(row);
    let s: G9 = 0;
    for (let i = 0; i < RS9_N; i++) {
      if (out[i] === null) continue;
      s = add9(s, mul9(H9[j][i], out[i] as G9));
    }
    b.push(neg9(s));
  }
  const sol = solve9(A, b);
  if (!sol) return null;
  for (let i = 0; i < e; i++) out[er[i]] = sol[i];

  // 全 syndrome 校验
  for (let j = 0; j < RS9_R; j++) {
    let s: G9 = 0;
    for (let i = 0; i < RS9_N; i++) s = add9(s, mul9(H9[j][i], out[i] as G9));
    if (s !== 0) return null;
  }
  return out as G9[];
}