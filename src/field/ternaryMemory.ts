/**
 * TernaryMemory —— 三态场记忆引擎（方向D step2）
 *
 * 整合：三态场（存储/联想）+ 文字转换器（文本↔模式）
 * 能力：
 * - remember(text)：记忆一条文字（写入三态场）
 * - recall(text)：残缺文本 → 联想出完整记忆
 * - 记忆永存：权重永不删（引擎哲学）
 * - 反哺：联想结果写回强化
 *
 * 例：
 *   engine.remember("HELLO")
 *   engine.recall("HEL")  → 联想出 "HELLO"
 */

import { TernaryField, Trit } from "./ternaryField.js";
import { textToPattern, patternToText } from "../core/textToPattern.js";

export interface RecallResult {
  text: string;
  pattern: Trit[];
  iters: number;
  converged: boolean;
  nonzeroMatch: number;  // 与最近记忆的匹配度
}

export class TernaryMemory {
  private field: TernaryField;
  private readonly charLen: number;   // 每条记忆的字符数（固定长度引擎）
  private lastLearned: Trit[] | null = null;

  /** charLen = 每条记忆固定字符数（不足补空格，超出截断） */
  constructor(charLen = 6) {
    this.charLen = charLen;
    this.field = new TernaryField(charLen * 26); // N = 26×字符数（A-Z one-hot）
  }

  private normalize(text: string): string {
    const up = text.toUpperCase();
    if (up.length >= this.charLen) return up.slice(0, this.charLen);
    return up.padEnd(this.charLen, " ");
  }

  /** 写入一条记忆（Hebbian 学习） */
  remember(text: string): void {
    const pattern = textToPattern(this.normalize(text));
    this.field.learn(pattern);
    this.lastLearned = pattern;
  }

  /** 联想：残缺/带噪文本 → 完整记忆 */
  recall(query: string): RecallResult {
    const pattern = textToPattern(this.normalize(query));
    const { result, iters, converged } = this.field.recall(pattern, 200, { protectZero: true });
    const text = patternToText(result);
    // 与最近记忆的非零位匹配率
    const nonzeroMatch = this.lastLearned
      ? TernaryField.matchMetrics(result, this.lastLearned).nonzeroMatch
      : -1;
    return { text, pattern: result, iters, converged, nonzeroMatch };
  }

  /** 反哺：联想结果写回（强化记忆） */
  reinforce(text: string): void {
    const pattern = textToPattern(this.normalize(text));
    this.field.learn(pattern);
  }

  /** 记忆容量（权重矩阵） */
  get size(): number {
    return this.field.n;
  }
}
