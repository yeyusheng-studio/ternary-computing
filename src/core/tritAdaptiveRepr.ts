/**
 * TritAdaptiveRepr —— 稀疏例外表示的自适应选择（0 不存在模型的工程化第二层）
 *
 * 待办（第 90 场）：verify110 证明三种表示各有适用场景（随机稀疏→Bitmap、
 * 块状稀疏→Segment、极稀疏→Map、低稀疏→全存反而省）。本模块根据数据
 * 特征自动选最优表示，并负责编码/解码。
 *
 * 选择逻辑（数据驱动 + 特征辅助）：
 *   1. 算三种表示的实际 cost + 全存 cost
 *   2. 若稀疏表示全比全存贵 → 回退 Dense（诚实边界：低稀疏时 0 免费不存在）
 *   3. 否则选 cost 最小的表示
 *   4. 附带特征分析（稀疏度/块状度）供诊断
 *
 * 解码需要 mode 标识（真实系统放在协议元数据/版本头里，与 0 不存在无关）。
 */

import { BitmapRepr, SegmentRepr, MapRepr, type SparseRepr, type ReprResult, type Trit } from "./tritSparseRepr.js";

export type ReprMode = "Bitmap" | "Segment" | "Map" | "Dense";

export interface AdaptiveChoice {
  mode: ReprMode;
  sparsity: number;
  blockiness: number;
  costs: Record<string, number>;
  bestCost: number;
}

export class AdaptiveRepr {
  constructor(readonly n: number) {}

  /** 分析数据特征并选择最优表示 */
  choose(data: Trit[]): AdaptiveChoice {
    const nz = data.filter((v) => v !== 0).length;
    const sparsity = 1 - nz / data.length;
    // 块状度：非零块数 / 非零数（越小 = 越块状）
    let blocks = 0;
    let inBlock = false;
    for (const v of data) {
      if (v !== 0) { if (!inBlock) { blocks++; inBlock = true; } }
      else inBlock = false;
    }
    const blockiness = nz === 0 ? 0 : blocks / nz;
    const bm = new BitmapRepr().encode(data).cost;
    const seg = new SegmentRepr(this.n).encode(data).cost;
    const mp = new MapRepr(this.n).encode(data).cost;
    const costs = { Bitmap: bm, Segment: seg, Map: mp };
    const bestCost = Math.min(bm, seg, mp);
    // 诚实边界：低稀疏时稀疏表示反而贵 → 回退 Dense（全存）
    if (bestCost >= this.n) {
      return { mode: "Dense", sparsity, blockiness, costs, bestCost: this.n };
    }
    const mode: ReprMode = bestCost === bm ? "Bitmap" : bestCost === seg ? "Segment" : "Map";
    return { mode, sparsity, blockiness, costs, bestCost };
  }

  /** 自适应编码：返回表示序列 + mode 标识 */
  encode(data: Trit[]): { mode: ReprMode; repr: Trit[]; meta: Record<string, number>; choice: AdaptiveChoice } {
    const choice = this.choose(data);
    if (choice.mode === "Dense") {
      return { mode: "Dense", repr: [...data], meta: { n: this.n }, choice };
    }
    const r: SparseRepr = choice.mode === "Bitmap"
      ? new BitmapRepr()
      : choice.mode === "Segment" ? new SegmentRepr(this.n) : new MapRepr(this.n);
    const { repr, meta } = r.encode(data);
    return { mode: choice.mode, repr, meta, choice };
  }

  /** 自适应解码：需要 mode 标识（来自协议元数据） */
  decode(repr: Trit[], mode: ReprMode, meta: Record<string, number>): Trit[] {
    if (mode === "Dense") return repr;
    const r: SparseRepr = mode === "Bitmap"
      ? new BitmapRepr()
      : mode === "Segment" ? new SegmentRepr(this.n) : new MapRepr(this.n);
    return r.decode(repr, meta);
  }
}
