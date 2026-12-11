/**
 * TernaryCam —— 三态内容寻址存储器（TCAM）
 *
 * **无地址查表**：调用方只给"键"（内容），硬件（硬件模型）并行比对全部表项，
 * 返回命中项。全程没有"地址"参与——这正是网络交换机里 TCAM 的工作方式
 * （路由查表按前缀/通配匹配，不是按地址读某一行）。
 *
 * **三态天然适配**：表项每格三态——
 *   0 = 通配（don't-care，不参与匹配；本项目"0=不参与"哲学的直接延伸）
 *   1 = 键必须为 1
 *   T = 键必须为 T
 * 这正是 TCAM 的 0/1/X 语义；二进制要额外的 mask 位，三态天生自带。
 *
 * **表项驻留在统一三态池里**：与普通数据同一种存储，不是独立器件。
 * 优先级 = 表项顺序（首项最高，对应硬件 TCAM 的 priority encoder）。
 */
import { TernaryFlatStore } from "./ternaryFlatStore.js";
import { toBalancedTernary, fromBalancedTernary } from "./ternary.js";

export const CAM_WORD_TRITS = 9;

export interface CamEntry {
  /** 9 trit 平衡串（T/0/1）；0 = 通配位 */
  pattern: string;
  /** 命中后返回的标记（路由号/服务号/代码地址） */
  tag: number;
}

export interface CamMatch {
  index: number;
  tag: number;
}

/** 键与表项是否匹配（0 = 通配，不参与） */
export function camMatches(pattern: string, key: string): boolean {
  const p = pattern.padStart(CAM_WORD_TRITS, "0");
  const k = key.padStart(CAM_WORD_TRITS, "0");
  for (let i = 0; i < CAM_WORD_TRITS; i++) {
    if (p[i] === "0") continue;          // 通配位：不参与匹配
    if (p[i] !== k[i]) return false;
  }
  return true;
}

export class TernaryCam {
  private pool: TernaryFlatStore;
  private at: number;
  private slots: number;
  private count = 0;

  /** @param at 表项起始索引（每项占 2 格：pattern + tag） */
  constructor(pool: TernaryFlatStore, at: number, slots: number) {
    this.pool = pool;
    this.at = at;
    this.slots = slots;
  }

  /** 装载表项到池（pattern 定宽 9 trit 原始写入；tag 按值写入） */
  load(entries: CamEntry[]): void {
    if (entries.length > this.slots) throw new Error(`CAM 表项超限：${entries.length} > ${this.slots}`);
    for (let i = 0; i < entries.length; i++) {
      const cell = this.at + i * 2;
      const p = entries[i].pattern.padStart(CAM_WORD_TRITS, "0");
      if (!/^[T01]{9}$/.test(p)) throw new Error(`非法 pattern: ${entries[i].pattern}`);
      this.pool.raw.writeRawAt(cell, p);
      this.pool.raw.writeRawAt(cell + 1, toBalancedTernary(entries[i].tag));
    }
    this.count = entries.length;
  }

  /** 读第 i 项（调试） */
  entryAt(i: number): CamEntry {
    const cell = this.at + i * 2;
    const p = this.pool.raw.readAt(cell) ?? "TTTTTTTTT";
    const t = this.pool.raw.readAt(cell + 1) ?? "0";
    return { pattern: p, tag: fromBalancedTernary(t) };
  }

  /**
   * 并行匹配（硬件模型）：给键，返回全部命中项（按表项顺序 = 优先级）。
   * 注意：参数里没有地址——内容寻址，无地址。
   */
  search(key: string): CamMatch[] {
    const k = key.padStart(CAM_WORD_TRITS, "0");
    const out: CamMatch[] = [];
    for (let i = 0; i < this.count; i++) {
      const cell = this.at + i * 2;
      const p = this.pool.raw.readAt(cell);
      if (p === null) continue;
      if (camMatches(p, k)) {
        const t = this.pool.raw.readAt(cell + 1) ?? "0";
        out.push({ index: i, tag: fromBalancedTernary(t) });
      }
    }
    return out;
  }

  /** 首个命中（优先级最高）；无命中返回 null */
  first(key: string): CamMatch | null {
    const m = this.search(key);
    return m.length ? m[0] : null;
  }

  /** 命中位图（bit i = 第 i 项命中） */
  bitmap(key: string): number {
    let mask = 0;
    for (const m of this.search(key)) mask |= 1 << m.index;
    return mask;
  }
}