/**
 * TritImageModel —— 三态场图像联想（残缺图像补全）
 *
 * 把三态场（记忆=注意力）从文字扩展到图像：
 * - 图像 = 三态像素网格（0=暗/透明，1=绿/正，T=红/负）——复用 tritVisual 语义
 * - 每张图像 = 一个模式（整图展平成 trit 向量），学到三态场
 * - 残缺输入（擦掉一半）→ 联想补全
 *
 * 三进制味道：0=不参与/透明——被擦掉的格子联想后恢复，无关区域保持透明。
 */

import { TernaryField } from "../field/ternaryField.js";
import { randomTritPattern } from "../field/ternaryField.js";

export type Trit = -1 | 0 | 1;

export interface ImageRecallResult {
  /** 联想恢复的完整图像（二维 trit） */
  image: Trit[][];
  /** 内容（非零位）匹配率 */
  contentMatch: number;
  /** 0 位保持率（透明区保持） */
  zeroKeep: number;
  iters: number;
}

export class TritImageModel {
  private field: TernaryField;
  readonly rows: number;
  readonly cols: number;

  constructor(rows: number, cols: number) {
    this.rows = rows;
    this.cols = cols;
    this.field = new TernaryField(rows * cols);
  }

  /** 图像（二维 trit）→ 一维模式 */
  private flatten(img: Array<Array<number | Trit>>): Trit[] {
    return img.flat().map((v) => (v > 0 ? 1 : v < 0 ? -1 : 0));
  }

  /** 一维模式 → 二维图像 */
  private unflatten(p: Trit[]): Trit[][] {
    const out: Trit[][] = [];
    for (let i = 0; i < this.rows; i++) {
      out.push(p.slice(i * this.cols, (i + 1) * this.cols));
    }
    return out;
  }

  /** 学习一张图像 */
  learn(img: Array<Array<number | Trit>>): void {
    this.field.learn(this.flatten(img));
  }

  /**
   * 残缺图像联想补全
   * - damaged：残缺图像（被擦除的位置 = 0）
   * - 返回恢复的完整图像 + 质量指标
   */
  recall(damaged: Array<Array<number | Trit>>, opts: { protectZero?: boolean } = {}): ImageRecallResult {
    const input = this.flatten(damaged);
    const r = this.field.recall(input, 300, { protectZero: opts.protectZero ?? true });
    const recovered = this.unflatten(r.result);
    const truth = input; // 输入本身就是"已知部分"
    const m = TernaryField.matchMetrics(r.result, input);
    return {
      image: recovered,
      contentMatch: m.nonzeroMatch,
      zeroKeep: m.zeroKeep,
      iters: r.iters,
    };
  }

  /** 学习一张生成图案：随机三态图 */
  static randomImage(rows: number, cols: number, seed?: number): Trit[][] {
    const p = randomTritPattern(rows * cols, seed);
    const out: Trit[][] = [];
    for (let i = 0; i < rows; i++) out.push(p.slice(i * cols, (i + 1) * cols));
    return out;
  }

  /** 把一张图擦掉一部分（偶数位清 0 = 擦除） */
  static damage(img: Trit[][], keepRatio = 0.5): Trit[][] {
    return img.map((row, r) => row.map((v, c) => (r % 2 === 0 && c % 2 === 0 ? v : 0)));
  }

  /** 全擦（只留一个角） */
  static damageHard(img: Trit[][]): Trit[][] {
    return img.map((row, r) => row.map((v, c) => (r < 2 && c < 2 ? v : 0)));
  }
}
