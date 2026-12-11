/**
 * TritSparseRepr —— 稀疏例外列表的表示层（0 不存在模型的工程化）
 *
 * 待办（第 89/90 场）：SparseStore 证明"存储结构无 0"后，例外列表怎么表示
 * 才省——这决定"0 免费 + 稀疏"扣掉表示开销后净赚多少。
 *
 * 三种表示方案（统一口径：cost = 占多少 trit 格子）：
 *   A. Bitmap：位图标记"哪格有例外" + 值流。位图 N bit 打包成 trit（3bit→2trit）
 *   B. Segment：连续游程段（类型+长度），空段只记类型+长度不记值
 *   C. Map：逐例外显式编码（位置+值）
 *
 * 对比基准：三态全存 = N 格（0 也占格）；二态 = N bit。
 * 盈亏平衡：稀疏表示 cost < N 才算"0 免费"兑现。
 *
 * 关键 debug（verify110 初版）：位置/长度用"平衡三进制借位"编码 → 解码错位
 * （2 被编成 63）。修正：位置/长度是普通非负整数，用普通三进制编码（0/1/2）。
 */

export type Trit = -1 | 0 | 1;

const LOG3 = Math.log2(3);

function l3(n: number): number {
  return Math.max(1, Math.ceil(Math.log(n) / Math.log(3)));
}

/* ============ 工具：普通三进制编码（非平衡） ============ */

/** 非负整数 → 定长 trit 序列（普通三进制位 0/1/2 → trit -1/0/1，低位在前） */
function encodeVal(v: number, l: number): Trit[] {
  const out: Trit[] = [];
  let x = v;
  for (let i = 0; i < l; i++) {
    const m = x % 3; // 0,1,2
    out.push(m === 0 ? -1 : m === 1 ? 0 : 1);
    x = Math.floor(x / 3);
  }
  return out;
}

/** trit 序列 → 非负整数（高位在前读取） */
function decodeVal(repr: Trit[], idx: number, l: number): number {
  let v = 0;
  for (let i = l - 1; i >= 0; i--) {
    const t = repr[idx + i] === -1 ? 0 : repr[idx + i] === 1 ? 2 : 1;
    v = v * 3 + t;
  }
  return v;
}

/* ============ 通用表示接口 ============ */

export interface ReprResult {
  repr: Trit[];
  cost: number;
  meta: Record<string, number>;
}

export interface SparseRepr {
  name: string;
  encode(data: Trit[]): ReprResult;
  decode(repr: Trit[], meta: Record<string, number>): Trit[];
}

/* ============ A. Bitmap 位图 + 值流 ============ */

export class BitmapRepr implements SparseRepr {
  readonly name = "Bitmap";
  encode(data: Trit[]): ReprResult {
    const n = data.length;
    const bits: number[] = data.map((v) => (v === 0 ? 0 : 1));
    const values: Trit[] = data.filter((v) => v !== 0);
    const repr: Trit[] = [];
    // 位图：每 3 bit 打包成 2 trit（9 态取前 8 态，可逆）
    for (let i = 0; i < bits.length; i += 3) {
      const b0 = i < bits.length ? bits[i] : 0;
      const b1 = i + 1 < bits.length ? bits[i + 1] : 0;
      const b2 = i + 2 < bits.length ? bits[i + 2] : 0;
      const v = b0 * 4 + b1 * 2 + b2; // 0..7
      const t0: Trit = (v % 3 === 0 ? -1 : v % 3 === 1 ? 0 : 1);
      const t1: Trit = (Math.floor(v / 3) === 0 ? -1 : Math.floor(v / 3) === 1 ? 0 : 1);
      repr.push(t0, t1);
    }
    const valStart = repr.length;
    repr.push(...values);
    return { repr, cost: repr.length, meta: { n, valStart } };
  }
  decode(repr: Trit[], meta: Record<string, number>): Trit[] {
    const n = meta.n, valStart = meta.valStart;
    const bits: number[] = [];
    for (let i = 0; i < valStart; i += 2) {
      const a = repr[i] === -1 ? 0 : repr[i] === 1 ? 2 : 1;
      const b = repr[i + 1] === -1 ? 0 : repr[i + 1] === 1 ? 2 : 1;
      const v = a + b * 3; // 0..8（只用 0..7）
      bits.push(Math.floor(v / 4) % 2, Math.floor(v / 2) % 2, v % 2);
    }
    let k = 0;
    const out: Trit[] = [];
    for (let i = 0; i < n; i++) {
      if (bits[i] === 1) out.push(repr[valStart + k++]);
      else out.push(0);
    }
    return out;
  }
}

/* ============ B. Segment 游程段（类型+长度，空段不记值） ============ */

export class SegmentRepr implements SparseRepr {
  readonly name = "Segment";
  private llen: number;
  constructor(readonly n: number) {
    this.llen = l3(n);
  }
  encode(data: Trit[]): ReprResult {
    const repr: Trit[] = [];
    let i = 0;
    let segCount = 0, zeroSegs = 0, valSegs = 0;
    while (i < data.length) {
      const v = data[i];
      let j = i;
      while (j < data.length && data[j] === v) j++;
      const len = j - i;
      // 段 = 类型(1 trit) + 长度(llen trit)
      repr.push(v === 0 ? 0 : v === 1 ? 1 : -1);
      repr.push(...encodeVal(len - 1, this.llen));
      if (v === 0) zeroSegs++; else valSegs++;
      segCount++;
      i = j;
    }
    return { repr, cost: repr.length, meta: { n: this.n, llen: this.llen, segCount, zeroSegs, valSegs } };
  }
  decode(repr: Trit[], meta: Record<string, number>): Trit[] {
    const n = meta.n, llen = meta.llen;
    const out: Trit[] = [];
    let idx = 0;
    while (out.length < n && idx < repr.length) {
      const type: Trit = repr[idx++];
      const lenMinus1 = decodeVal(repr, idx, llen);
      idx += llen;
      const len = lenMinus1 + 1;
      for (let k = 0; k < len && out.length < n; k++) out.push(type);
    }
    return out;
  }
}

/* ============ C. Map 逐例外（位置 + 值） ============ */

export class MapRepr implements SparseRepr {
  readonly name = "Map";
  private lpos: number;
  constructor(readonly n: number) {
    this.lpos = l3(n);
  }
  encode(data: Trit[]): ReprResult {
    const repr: Trit[] = [];
    let k = 0;
    for (let i = 0; i < this.n; i++) {
      if (data[i] !== 0) {
        repr.push(...encodeVal(i, this.lpos));
        repr.push(data[i]);
        k++;
      }
    }
    return { repr, cost: repr.length, meta: { n: this.n, lpos: this.lpos, exceptions: k } };
  }
  decode(repr: Trit[], meta: Record<string, number>): Trit[] {
    const n = meta.n, lpos = meta.lpos;
    const out: Trit[] = new Array(n).fill(0);
    let idx = 0;
    while (idx < repr.length) {
      const pos = decodeVal(repr, idx, lpos);
      idx += lpos;
      const val: Trit = repr[idx++];
      out[pos] = val;
    }
    return out;
  }
}

/* ============ 基准 ============ */

export function denseCost(n: number): number {
  return n;
}
export function binaryCost(n: number): number {
  return n;
}
