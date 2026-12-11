/**
 * TernaryModel —— 三态场原生模型（路线3 第一块实验，非 Transformer）
 *
 * 不翻译 Transformer。用三态场（TernaryField）当引擎：
 * - 记忆 = 权重分布（稀疏 Hebbian 学过的模式）
 * - 推理 = 信号在分布上流动（联想），每一次推理反哺记忆
 * - "注意力"的等价物 = 记忆本身（联想 = 根据关系找相关，不需要 Q/K/V）
 * - 三态输出层 = Kleene 三值判定（符号匹配/近似/不符）
 *
 * 结构：
 *   输入文本 → one-hot 稀疏模式 → 三态场联想（记忆即注意力）
 *   → 联想结果三态化 → 输出层（匹配/近似/不符三值）→ 预测下一个
 *
 * 三进制自己的味道：
 * - 0=不参与：空格不激活任何位，0 位保护让噪声不污染记忆
 * - 联想 = 注意力：找到"记忆中最相关的模式"，不是逐 token 加权
 * - 预测 = 三态判定：下一步是匹配（1）/近似（0）/不符（T），三值不是二值
 */

import { TernaryField } from "../field/ternaryField.js";
import { textToPattern, patternToText } from "./textToPattern.js";

export type Trit = -1 | 0 | 1;

/** 三态输出层：输入模式的联想结果 vs 记忆，输出三值判定 */
export type Verdict = "match" | "approx" | "mismatch";

export interface ModelPrediction {
  /** 三态判定：1=匹配记忆 / 0=近似 / T=不符 */
  verdictTrit: Trit;
  verdict: Verdict;
  /** 联想结果文本（patternToText） */
  associated: string;
  /** 非零位匹配率（记忆内容质量） */
  confidence: number;
  /** 联想用了多少轮收敛 */
  iters: number;
  /** 记忆库里有多少条模式 */
  memorySize: number;
}

export class TernaryModel {
  private field: TernaryField;
  /** 记忆库：模式文本清单（用于输出层解码/统计） */
  private memoryTexts: string[] = [];
  /** 固定字符长度（模式维度 = 26 × fixedLen） */
  private fixedLen: number;

  constructor(fixedLen: number) {
    if (fixedLen <= 0) throw new Error(`字符长度必须 > 0，得到 ${fixedLen}`);
    this.fixedLen = fixedLen;
    this.field = new TernaryField(26 * fixedLen);
  }

  /** 文本 → 固定长度（超长截断，不足补空格），保证模式维度一致 */
  private pad(text: string): string {
    const t = text.toUpperCase();
    return t.length >= this.fixedLen ? t.slice(0, this.fixedLen) : t + " ".repeat(this.fixedLen - t.length);
  }

  /** 训练：学一条文本记忆 */
  learn(text: string): void {
    const t = this.pad(text);
    const p = textToPattern(t);
    this.field.learn(p);
    this.memoryTexts.push(t);
  }

  /** 记忆条数 */
  get memorySize(): number {
    return this.memoryTexts.length;
  }

  /** 已有记忆文本 */
  get memories(): string[] {
    return [...this.memoryTexts];
  }

  /**
   * 推理（联想 + 三态判定）
   * - protectZero：0 位保护（不确定归 0，噪声不污染联想）
   * - 返回三值判定 + 联想结果 + 置信度
   */
  recall(input: string, opts: { protectZero?: boolean } = {}): ModelPrediction {
    const inp = this.pad(input);
    const p = textToPattern(inp);
    const r = this.field.recall(p, 200, { protectZero: opts.protectZero ?? true });

    // 三态判定：联想结果 vs 输入
    const predicted = r.result;
    const inputTrits = p;
    const m = TernaryField.matchMetrics(predicted, inputTrits);
    // 判定阈值：
    // - nonzeroMatch 高（内容大部分保留）+ 无新增噪声 → match
    // - 有保留但有缺失/近似 → approx
    // - 几乎全丢/全被噪声覆盖 → mismatch
    let verdictTrit: Trit;
    let verdict: Verdict;
    if (m.nonzeroMatch >= 0.9) {
      verdictTrit = 1; verdict = "match";
    } else if (m.nonzeroMatch >= 0.4) {
      verdictTrit = 0; verdict = "approx";
    } else {
      verdictTrit = -1; verdict = "mismatch";
    }

    return {
      verdictTrit,
      verdict,
      associated: patternToText(predicted),
      confidence: m.nonzeroMatch,
      iters: r.iters,
      memorySize: this.memoryTexts.length,
    };
  }

  /** 预测下一个字符（自回归）：联想最近的记忆，输出三态判定 + 建议字符 */
  predict(context: string, opts: { protectZero?: boolean } = {}): ModelPrediction {
    return this.recall(context, opts);
  }
}

/**
 * 分层记忆模型（串扰缓解）
 *
 * 问题（verify52 诚实记录）：共享场里相似词（共享位）会串扰——平均场带偏。
 * 三进制解法：**每条记忆一个独立场**。联想 = 输入 vs 各场能量对比，选能量最低的场。
 *
 * 这是"记忆=注意力"的显式形态：
 * - 记忆 = 一组独立场（每条记忆有自己的权重分布）
 * - 注意力 = 能量选择（输入找到"最相关"的场，即找最近记忆）
 * - 联想 = 选中场内的信号流动
 *
 * 好处：记忆间天然隔离（0=隔离带在"模型层"的体现——场与场不共享权重），
 * 串扰消失；代价是容量 = 场数 × 每场容量。
 */
export class TernaryLayeredModel {
  private layers: TernaryField[] = [];
  private layerTexts: string[] = [];
  private fixedLen: number;

  constructor(fixedLen: number) {
    if (fixedLen <= 0) throw new Error(`字符长度必须 > 0，得到 ${fixedLen}`);
    this.fixedLen = fixedLen;
  }

  private pad(text: string): string {
    const t = text.toUpperCase();
    return t.length >= this.fixedLen ? t.slice(0, this.fixedLen) : t + " ".repeat(this.fixedLen - t.length);
  }

  /** 学习：为这条记忆新建一个独立场 */
  learn(text: string): void {
    const t = this.pad(text);
    const p = textToPattern(t);
    const f = new TernaryField(26 * this.fixedLen);
    f.learn(p);
    this.layers.push(f);
    this.layerTexts.push(t);
  }

  /**
   * 学习原始三态模式（字符 '1'→1 / 'T'→-1 / '0'→0）
   * VM 记忆外设用：寄存器里的平衡三进制串直接进场，不经字符集。
   * 模式统一 pad 到固定长度（超长截断、不足补 0）——保证层间维度一致。
   */
  learnTrits(s: string): void {
    const p = this.padTrits(s);
    const f = new TernaryField(p.length);
    f.learn(p);
    this.layers.push(f);
    this.layerTexts.push(s.toUpperCase());
  }

  /** 三态串 → 固定长度 trit 向量（统一到 fixedLen 维度，超长截断，不足补 0） */
  private padTrits(s: string): Trit[] {
    const t = s.toUpperCase();
    const raw = t.split("").map((c) => (c === "T" ? -1 : c === "1" ? 1 : 0));
    const dim = Math.max(1, this.fixedLen);
    const p: Trit[] = new Array(dim).fill(0);
    raw.forEach((v, i) => { if (i < dim) p[i] = v; });
    return p;
  }

  /** 联想原始三态模式 → 返回恢复的 trit 串 */
  recallTrits(s: string, opts: { protectZero?: boolean } = {}): { associated: string; verdict: Verdict; confidence: number } {
    const p = this.padTrits(s);
    if (this.layers.length === 0) return { associated: s, verdict: "mismatch", confidence: 0 };
    // 注意力 = 能量选择
    let bestIdx = 0, bestEnergy = Infinity;
    for (let i = 0; i < this.layers.length; i++) {
      const e = this.layers[i].energy(p);
      if (e < bestEnergy) { bestEnergy = e; bestIdx = i; }
    }
    const r = this.layers[bestIdx].recall(p, 200, { protectZero: opts.protectZero ?? true });
    const predicted = r.result;
    const m = TernaryField.matchMetrics(predicted, p);
    let verdict: Verdict;
    if (m.nonzeroMatch >= 0.9) verdict = "match";
    else if (m.nonzeroMatch >= 0.4) verdict = "approx";
    else verdict = "mismatch";
    const str = predicted.map((v) => (v > 0 ? "1" : v < 0 ? "T" : "0")).join("").replace(/^0+/, ""); // 去前导0
    return { associated: str || "0", verdict, confidence: m.nonzeroMatch };
  }

  get memorySize(): number {
    return this.layers.length;
  }

  get memories(): string[] {
    return [...this.layerTexts];
  }

  /** 访问第 idx 个场（可视化用） */
  getLayer(idx: number): TernaryField | null {
    return this.layers[idx] ?? null;
  }

  /**
   * 真自回归生成：给定种子文本，循环"联想→取下一字符→追加"。
   * 联想出的完整模式里，位置 len(seed) 的字符就是"预测的下一个"。
   * 输出生成的字符串（最多 maxLen 字符）。
   */
  generate(seed: string, maxLen: number): { text: string; steps: { ctx: string; next: string; conf: number }[] } {
    if (this.layers.length === 0) return { text: "", steps: [] };
    let ctx = this.pad(seed);
    const steps: { ctx: string; next: string; conf: number }[] = [];
    let out = seed.toUpperCase();
    for (let i = 0; i < maxLen; i++) {
      const r = this.recall(ctx, { protectZero: true });
      // 联想结果 = 完整模式；下一个字符 = 位置 out.length（真实长度，非 pad 后）
      const assoc = r.associated;
      const nextIdx = out.length;
      const nextChar = nextIdx < assoc.length ? assoc[nextIdx] : " ";
      steps.push({ ctx: out, next: nextChar, conf: r.confidence });
      if (nextChar === " " && i > 0) break; // 联想结束（空格=不参与）
      out += nextChar;
      // 新上下文 = 真实内容（保持长度 ≤ fixedLen，超长丢最前）
      const keep = Math.max(0, out.length - this.fixedLen + 1);
      ctx = this.pad(out.slice(keep));
    }
    return { text: out, steps };
  }

  /** 联想：输入 vs 每个场求能量，选能量最低（最相关）的场，再联想 */
  recall(input: string, opts: { protectZero?: boolean } = {}): ModelPrediction {
    const inp = this.pad(input);
    const p = textToPattern(inp);

    if (this.layers.length === 0) {
      return { verdictTrit: -1, verdict: "mismatch", associated: inp, confidence: 0, iters: 0, memorySize: 0 };
    }

    // 注意力 = 能量选择：输入模式在哪个场能量最低（最匹配）
    let bestIdx = 0;
    let bestEnergy = Infinity;
    for (let i = 0; i < this.layers.length; i++) {
      const e = this.layers[i].energy(p);
      if (e < bestEnergy) { bestEnergy = e; bestIdx = i; }
    }

    const r = this.layers[bestIdx].recall(p, 200, { protectZero: opts.protectZero ?? true });
    const predicted = r.result;
    const m = TernaryField.matchMetrics(predicted, p);

    let verdictTrit: Trit;
    let verdict: Verdict;
    if (m.nonzeroMatch >= 0.9) { verdictTrit = 1; verdict = "match"; }
    else if (m.nonzeroMatch >= 0.4) { verdictTrit = 0; verdict = "approx"; }
    else { verdictTrit = -1; verdict = "mismatch"; }

    return {
      verdictTrit,
      verdict,
      associated: patternToText(predicted),
      confidence: m.nonzeroMatch,
      iters: r.iters,
      memorySize: this.layers.length,
    };
  }
}
