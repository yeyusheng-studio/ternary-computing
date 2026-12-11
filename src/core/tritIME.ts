/**
 * TritIME —— 三进制输入法核心（人类↔trit 入口）
 *
 * 能力：
 * 1. 编码直输：字符 ↔ trit 编码双向查表（基于 tritCharsetCjk）
 * 2. 前缀候选：输入部分 trit → 枚举所有可能字符候选
 * 3. 三态判定：输入 trit 与候选比对 → 匹配(1)/近似(0)/不符(-1)
 *    （Kleene 三值逻辑——候选不简单二分，给出"不确定/接近"状态）
 *
 * 设计说明：
 * - 输入 trit 支持前缀省略：输入 '0' 前缀 → 候选是所有 ASCII（前缀0路径）
 * - 输入 '1' 前缀 → 候选是所有 BMP 字符
 * - 完整输入（6 trit ASCII / 12 trit BMP）→ 唯一匹配
 */

import { charToTrits, tritsToChar } from "./tritCharsetCjk.js";

/** 候选字符 */
export interface TritCandidate {
  char: string;      // 候选字符
  trits: string;     // 完整编码
  state: 1 | 0 | -1; // 三态：1=匹配 0=近似 -1=不符
}

/** 输入 trit 前缀 → 生成候选（枚举 0/1/2 补齐到完整编码） */
export function prefixCandidates(prefix: string, limit = 20): TritCandidate[] {
  const out: TritCandidate[] = [];
  const prefixLen = prefix.length;

  // 确定完整编码长度
  const completeLen = (p: string): number => {
    const c = p[0];
    if (c === "0") return 6;  // ASCII: 0+5
    if (c === "1") return 12; // BMP: 1+11
    return -1;
  };

  if (prefixLen === 0) {
    // 空前缀：只给提示
    return out;
  }

  const len = completeLen(prefix);
  if (len === -1) return out;

  // 前缀超长：截断
  if (prefixLen > len) return out;

  // 补齐剩余位（0/1/2 全枚举），但限制数量
  const remaining = len - prefixLen;
  const total = 3 ** remaining;
  const step = Math.max(1, Math.floor(total / limit)); // 采样步长（候选太多时抽样）

  // 遍历所有补法（用计数器转三进制）
  const all: string[] = [];
  for (let i = 0; i < total; i++) {
    let suffix = "";
    let v = i;
    for (let k = 0; k < remaining; k++) {
      suffix = String(v % 3) + suffix;
      v = Math.floor(v / 3);
    }
    const full = prefix + suffix;
    all.push(full);
  }

  // 采样
  const sampled = all.filter((_, i) => i % step === 0).slice(0, limit);

  for (const full of sampled) {
    let char: string;
    try {
      char = tritsToChar(full);
    } catch {
      continue; // 非法编码（如超出有效范围）跳过
    }
    // 判定：完整匹配（prefixLen === len）→ 1；否则 0
    const state: 1 | 0 = prefixLen === len ? 1 : 0;
    out.push({ char, trits: full, state });
  }

  return out;
}

/** 三态判定：输入 trit 与目标字符编码比对 */
export function judgeCandidate(input: string, targetTrits: string): 1 | 0 | -1 {
  if (input.length === 0) return 0;
  const len = Math.min(input.length, targetTrits.length);
  let matchCount = 0;
  for (let i = 0; i < len; i++) {
    if (input[i] === targetTrits[i]) matchCount++;
  }
  if (matchCount === len && input.length === targetTrits.length) return 1; // 完全匹配
  if (matchCount >= len * 0.6) return 0; // 近似（≥60% 位匹配）
  return -1; // 不符
}

/** 查字符的 trit 编码 */
export function lookupChar(ch: string): string | null {
  try {
    return charToTrits(ch);
  } catch {
    return null;
  }
}

/** 查 trit 编码对应的字符（完整编码） */
export function lookupTrits(trits: string): string | null {
  try {
    return tritsToChar(trits);
  } catch {
    return null;
  }
}

/** 输入 trit 串 → 上屏文本（逐字符解码，支持混合长度） */
export function typeTrits(input: string): string {
  let out = "";
  let i = 0;
  while (i < input.length) {
    const prefix = input[i];
    const len = prefix === "0" ? 6 : prefix === "1" ? 12 : -1;
    if (len === -1 || i + len > input.length) break; // 不完整字符停住
    const chunk = input.slice(i, i + len);
    const ch = lookupTrits(chunk);
    if (ch === null) break;
    out += ch;
    i += len;
  }
  return out;
}
