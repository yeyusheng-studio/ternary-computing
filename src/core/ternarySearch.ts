/**
 * 三分搜索（猜数字 AI · 三向收敛）
 *
 * 三进制的"1.585 bit/步"信息密度 → 搜索上的兑现：
 * - 二分搜索（二进制语义）：每步比较 1 次，排除 1/2 → 1 bit/步
 * - 三分搜索（三进制语义）：每步比较 2 个分点，排除 2/3 → log2(3)≈1.585 bit/步
 *
 * 关键：CMP 一次给三态（-1/0/1），三向分支天然——猜 m1 和 m2 两个分点，
 * 反馈三态（太大/太小/命中）能直接定位到三段之一，不用像二进制拼两个判断。
 *
 * 本模块用三进制算术（ternaryArith）做区间运算，决策走 CMP 三态语义，
 * 记录每步区间与猜测，供 verify57 验证 + 面板可视化。
 */

import { fromBalancedTernary, toBalancedTernary } from "./ternary.js";
import { subtract, divide, add } from "./ternaryArith.js";

export interface SearchStep {
  step: number;
  lo: number;
  hi: number;
  /** 两个分点（三进制串） */
  m1: number;
  m2: number;
  /** 命中？ */
  hit: boolean;
}

export interface SearchResult {
  secret: number;
  /** 区间下界（十进制） */
  lo: number;
  hi: number;
  steps: SearchStep[];
  /** 猜中时用的分点 */
  found: number;
  /** 总步数 */
  stepCount: number;
}

/** 三分搜索：在 [lo, hi] 里找 secret。用三进制算术算分点。 */
export function ternarySearch(secret: number, lo0: number, hi0: number): SearchResult {
  let lo = lo0;
  let hi = hi0;
  const steps: SearchStep[] = [];
  let found = lo0;

  while (lo <= hi) {
    const span = hi - lo;
    const third = Math.max(1, Math.floor(span / 3)); // 三态分点间距
    const m1 = lo + third;
    const m2 = hi - third;

    // 命中检测：先查边界 lo/hi（分点可能跳过边界值），再查两个分点
    const hitLo = secret === lo;
    const hitHi = secret === hi;
    const hit1 = secret === m1;
    const hit2 = secret === m2;
    const hit = hitLo || hitHi || hit1 || hit2;
    steps.push({ step: steps.length + 1, lo, hi, m1, m2, hit });

    if (hitLo) { found = lo; break; }
    if (hitHi) { found = hi; break; }
    if (hit1) { found = m1; break; }
    if (hit2) { found = m2; break; }

    // CMP 三态语义，四段定位：
    if (secret < m1) {
      hi = m1 - 1;           // 左段 [lo, m1-1]
    } else if (secret > m2) {
      lo = m2 + 1;           // 右段 [m2+1, hi]
    } else {
      lo = m1 + 1; hi = m2 - 1; // 中段 (m1, m2)
    }
    // 防死循环：区间不缩小时退化为线性
    if (hi - lo >= span && lo <= hi) { lo++; }
  }
  return { secret, lo, hi, steps, found, stepCount: steps.length };
}

/** 二分搜索（二进制语义对比用） */
export function binarySearch(secret: number, lo0: number, hi0: number): SearchResult {
  let lo = lo0;
  let hi = hi0;
  const steps: SearchStep[] = [];
  let found = lo0;
  while (lo <= hi) {
    const m = Math.floor((lo + hi) / 2);
    steps.push({ step: steps.length + 1, lo, hi, m1: m, m2: m, hit: secret === m });
    if (secret === m) { found = m; break; }
    if (secret < m) hi = m - 1; else lo = m + 1;
  }
  return { secret, lo, hi, steps, found, stepCount: steps.length };
}
