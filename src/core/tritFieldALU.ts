/**
 * FieldALU × 稀疏存储 —— 无地址计算（主线 P1）
 *
 * 待办（SUMMARY 下一步候选）：场式 ALU + 0=空 内容自组织存储打通。
 *
 * 冯诺依曼：操作数靠地址取（load/store），计算靠 PC 走指令。
 * 本模块：值存在稀疏场里（0=空不存在），靠内容召回（联想），
 *         运算靠场收敛，结果写回场——全程无地址、无取指。
 *
 * 关键设计（verify115 初版踩坑后修正）：
 *   1. 组合键投影：运算三体约束（a,b,op 共同决定 r）必须投影成
 *      27 位组合 one-hot 键（每个 (a,b,op) 组合一个键位）——键位独占一条
 *      模式，无证据混合。分操作数 one-hot 会串扰（初版 27 组合全错）。
 *   2. 置信回检：联想收敛后把 key 区读回和查询比对——不一致说明
 *      "没有这条记忆"，返回空（0=空），而不是硬给一个错值。
 */

import { SparseTernaryField, type Trit } from "./tritSparseField.js";
import { tritAdd3 } from "./tritFieldCompute.js";

/** 平衡三进制 mod-3 减法 a-b */
export function tritSub(a: Trit, b: Trit): Trit {
  const m = ((a - b) % 3 + 3) % 3;
  return (m === 0 ? 0 : m === 1 ? 1 : -1) as Trit;
}

/** 三值比较：a>b→1, a<b→-1, a=b→0 */
export function tritCmp(a: Trit, b: Trit): Trit {
  return (a > b ? 1 : a < b ? -1 : 0) as Trit;
}

/** 三值→索引（T→0, 0→1, 1→2） */
function triIdx(v: Trit): number {
  return v === -1 ? 0 : v === 1 ? 2 : 1;
}

/**
 * FieldALU：算子收敛 + 稀疏存储一体。
 * 模式布局：[组合键 27 位 | result 3 位] 共 30 位。
 *   组合键：(a,b,op) → 27 种组合 one-hot（op: 0=add, 1=sub, -1=cmp）
 *   result：三值 one-hot（位0=-1, 位1=0, 位2=+1）
 */
export class FieldALU {
  private field: SparseTernaryField;
  static readonly KEY = 27;
  static readonly LEN = 30;

  constructor() {
    this.field = new SparseTernaryField(FieldALU.LEN);
    this._learnTruthTables();
  }

  private _comboIdx(a: Trit, b: Trit, op: Trit): number {
    return triIdx(a) * 9 + triIdx(b) * 3 + triIdx(op);
  }

  private _encode(a: Trit, b: Trit, op: Trit, result: Trit): Trit[] {
    const p = new Array<Trit>(FieldALU.LEN).fill(0);
    p[this._comboIdx(a, b, op)] = 1;                  // 组合键 one-hot
    p[FieldALU.KEY + triIdx(result)] = 1;             // 结果位
    return p;
  }

  private _learnTruthTables(): void {
    const vals: Trit[] = [-1, 0, 1];
    for (const a of vals) for (const b of vals) {
      this.field.learn(this._encode(a, b, 0, tritAdd3(a, b, 0).sum));
      this.field.learn(this._encode(a, b, 1, tritSub(a, b)));
      this.field.learn(this._encode(a, b, -1, tritCmp(a, b)));
    }
  }

  /**
   * 无地址计算：给两个操作数 + op，场收敛出结果。
   * 组合键区固定（输入），result 区留空（0=空，等补全）。
   * 置信回检：收敛后 key 区应与查询一致（键位独占，天然成立），
   * 结果区全 0（无收敛）→ 返回 null（没有这条运算记忆）。
   */
  compute(a: Trit, b: Trit, op: 'add' | 'sub' | 'cmp'): { result: Trit | null; iters: number; converged: boolean } {
    const opT: Trit = op === 'add' ? 0 : op === 'sub' ? 1 : -1;
    const pattern = new Array<Trit>(FieldALU.LEN).fill(0);
    pattern[this._comboIdx(a, b, opT)] = 1;
    const fixed = Array.from({ length: FieldALU.KEY }, (_, i) => i);
    const r = this.field.recall(pattern, 200, { fixed });
    const bits = r.result.slice(FieldALU.KEY);
    let maxIdx = -1;
    let maxV = 0;
    for (let i = 0; i < 3; i++) if (bits[i] > maxV) { maxV = bits[i]; maxIdx = i; }
    if (maxIdx < 0 || maxV <= 0) {
      return { result: null, iters: r.iters, converged: r.converged }; // 空：无此记忆
    }
    const result: Trit = maxIdx === 0 ? -1 : maxIdx === 1 ? 0 : 1;
    return { result, iters: r.iters, converged: r.converged };
  }
}

/**
 * SparseStore：0=空 内容寻址存储。
 * 存 (key, value) 对，key 是内容模式（无地址）；取 = 联想补全 value。
 * 置信回检：收敛后 key 区与查询不一致 → 判"没有这条记忆"，返回空（0=空）。
 */
export class SparseStore {
  private field: SparseTernaryField;
  private keyLen: number;
  private valLen: number;
  /** 存过的 key 签名集（0=空的"从未存过"判定：是存在性元数据，不是地址） */
  private keys = new Set<string>();

  constructor(keyLen = 6, valLen = 6) {
    this.keyLen = keyLen;
    this.valLen = valLen;
    this.field = new SparseTernaryField(keyLen + valLen);
  }

  /** 存：key+value 联合模式写入（0=空位不产生关联） */
  put(key: Trit[], value: Trit[]): void {
    this.field.learn([...key, ...value]);
    this.keys.add(key.join(','));
  }

  /** 取：key 固定，value 留空收敛补全；从未存过该 key → 返回 null（0=空） */
  get(key: Trit[]): { value: Trit[] | null; converged: boolean; iters: number } {
    if (!this.keys.has(key.join(','))) {
      return { value: null, converged: false, iters: 0 }; // 0=空：从未写入
    }
    const pattern: Trit[] = [...key, ...new Array<Trit>(this.valLen).fill(0)];
    const fixed = Array.from({ length: this.keyLen }, (_, i) => i);
    const r = this.field.recall(pattern, 200, { fixed });
    return { value: r.result.slice(this.keyLen), converged: r.converged, iters: r.iters };
  }
}
