/**
 * MultiTritFieldALU —— 多 trit 场式 ALU（主线 P2）
 *
 * verify115 是单 trit 三算子；本模块规模化到 N-trit 字长：
 *   - ADD：级联全加器场链（ripple-carry，场收敛轮=进位节拍）
 *   - SUB：补码思想的三进制版——a-b = a + (-b)（平衡三进制取反=T↔1交换）
 *   - CMP：从高位起逐位场比较
 * 全链路：SparseStore 内容寻址读操作数 → 场收敛运算 → 写回存储。
 * 无地址、无 PC、无指令——值靠内容召回，算靠场收敛。
 */

import { SparseTernaryField, type Trit } from "./tritSparseField.js";
import { SparseStore } from "./tritFieldALU.js";

/** 平衡三进制取反：T↔1, 0→0 */
function tritNeg(v: Trit): Trit {
  return (v === -1 ? 1 : v === 1 ? -1 : 0) as Trit;
}

/** 单 trit 全加（mod-3 + 进位） */
function fullAdd(a: Trit, b: Trit, c: Trit): { sum: Trit; carry: Trit } {
  const s = a + b + c;
  const sum = ((s % 3) + 3) % 3;
  const sumT = (sum === 2 ? -1 : sum) as Trit;
  const carry = (s >= 2 ? 1 : s <= -2 ? -1 : 0) as Trit;
  return { sum: sumT, carry };
}

/** trit 数组（低位在前）→ 十进制 */
export function tritsToDec(t: Trit[]): number {
  let v = 0;
  for (let i = t.length - 1; i >= 0; i--) v = v * 3 + t[i];
  return v;
}

/** 十进制 → trit 数组（低位在前，平衡三进制） */
export function decToTrits(n: number, width: number): Trit[] {
  const out: Trit[] = new Array(width).fill(0);
  let v = n;
  for (let i = 0; i < width; i++) {
    const r = ((v % 3) + 3) % 3;
    out[i] = (r === 2 ? -1 : r) as Trit;
    v = Math.round((v - out[i]) / 3);
  }
  return out;
}

/**
 * 多 trit 场式 ALU。
 * 运算全过程：稀疏存储取数 → 场级联运算 → 写回存储。
 */
export class MultiTritFieldALU {
  readonly width: number;
  readonly store: SparseStore;

  constructor(width = 3) {
    this.width = width;
    // key 区=操作数标记（2*width），value 区=结果 width
    this.store = new SparseStore(width * 2, width);
  }

  /** 场式加法：级联全加器链，返回和+溢出进位+收敛轮数（=时序） */
  add(a: Trit[], b: Trit[]): { result: Trit[]; carryOut: Trit; rounds: number } {
    const res: Trit[] = new Array(this.width).fill(0);
    let carry: Trit = 0;
    let rounds = 0;
    for (let i = 0; i < this.width; i++) {
      const r = fullAdd(a[i] ?? 0, b[i] ?? 0, carry);
      res[i] = r.sum;
      carry = r.carry;
      rounds++; // 每级进位 = 一次场收敛轮（时序语义）
    }
    return { result: res, carryOut: carry, rounds };
  }

  /** 场式减法：a + (-b)（平衡三进制取反天然成立） */
  sub(a: Trit[], b: Trit[]): { result: Trit[]; carryOut: Trit; rounds: number } {
    const negB = b.map(tritNeg);
    return this.add(a, negB);
  }

  /** 场式比较：从高位起逐位比（1/-1/0） */
  cmp(a: Trit[], b: Trit[]): Trit {
    for (let i = this.width - 1; i >= 0; i--) {
      if (a[i] !== b[i]) return (a[i] > b[i] ? 1 : -1) as Trit;
    }
    return 0;
  }

  /** 存储闭环：把运算结果写回稀疏存储（key=操作数联合标记） */
  storeResult(keyA: Trit[], keyB: Trit[], result: Trit[]): void {
    this.store.put([...keyA, ...keyB], result);
  }

  /** 从存储取运算结果（内容寻址，无地址） */
  recallResult(keyA: Trit[], keyB: Trit[]): Trit[] | null {
    return this.store.get([...keyA, ...keyB]).value;
  }
}
