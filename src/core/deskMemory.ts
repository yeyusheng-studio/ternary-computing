/**
 * DeskMemory —— 桌面记忆（方向 D 第一次产品化：三态场接进桌面）
 *
 * 管线：文本行 → 字符块（零均值 ±1 投影）→ 场模式 → SparseTernaryField Hebbian 学习
 *       → 关键词滑窗种子 + 固定位补全 → 相关性/完成度双指标排名
 *
 * 参数可配置（第 119 场容量实验）：
 *   · bitsPerChar 决定"同位置不同字符"的碰撞空间（2^bits）
 *   · chars × bitsPerChar × hashes = 模式支撑数（非零位数）
 *   · dim 为场维度；支撑数 ≤ dim
 *
 * 诚实边界：
 *   - 场容量近似 0.138×支撑数（Hopfield 口径）——**这是本架构的规模上限来源**
 *   - 关键词用 BMP 字符集（ASCII/中文同域）；控制符与非 BMP 跳过
 *   - 持久化只存条目清单（学习确定性→重放重建，见 verify202）
 */

import { TritCountField } from "./tritCountField.js";
import { charToTrits as cjkCharToTrits } from "./tritCharsetCjk.js";

/** 默认场维度（兼容旧导出） */
export const MEM_DIM = 600;

export interface MemoryConfig {
  /** 编码方式：aligned=位置对齐字符块（现状）· sdr=词袋稀疏分布式编码 */
  encoding: "aligned" | "sdr";
  /** 场维度 */
  dim: number;
  /** 每行参与记忆的字符数（aligned）*/
  chars: number;
  /** 每字符投影块位宽（aligned）*/
  bitsPerChar: number;
  /** 每字符独立投影块数（aligned）*/
  hashes: number;
  /** 位置盐（aligned） */
  salt: number;
  /** 每词激活位数（sdr） */
  k: number;
}

export const DEFAULT_MEMORY_CFG: MemoryConfig = {
  encoding: "aligned",
  dim: MEM_DIM,
  chars: 40,
  bitsPerChar: 5,
  hashes: 1,
  salt: 40503,
  k: 12,
};

/** SDR 推荐参数（第 119 场实测：600 行仍 ~90%） */
export const SDR_MEMORY_CFG: MemoryConfig = {
  encoding: "sdr",
  dim: 4096,
  chars: 40,
  bitsPerChar: 5,
  hashes: 1,
  salt: 40503,
  k: 20,
};

/** 每字符占用的槽位数（多哈希时为 bits × hashes） */
export function slotOf(cfg: MemoryConfig): number {
  return cfg.bitsPerChar * cfg.hashes;
}

/** 模式支撑数（每行非零位数） */
export function supportOf(cfg: MemoryConfig): number {
  return cfg.chars * slotOf(cfg);
}

export interface DeskMemEntry {
  file: string;
  line: number;
  text: string;
  pattern: number[];
}

export interface DeskMemMatch {
  file: string;
  line: number;
  text: string;
  ratio: number;
  anchor: number;
  iters: number;
}

/* ---------- SDR 编码（词袋稀疏分布式表示，第 119 场新增） ---------- */

/** 分词：拉丁/数字连续段为词；CJK 等非 ASCII 字符逐字为词；标点与空白作分隔 */
export function tokenize(text: string): string[] {
  const out: string[] = [];
  let run = "";
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if ((code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122)) {
      run += ch;
    } else if (code > 126) {            // CJK 等：逐字成词
      if (run) { out.push(run); run = ""; }
      out.push(ch);
    } else {
      if (run) { out.push(run); run = ""; }
    }
  }
  if (run) out.push(run);
  return out;
}

function mix32(h: number): number {
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

/** 词 → k 个 (±1, 位置) 对（位置由哈希决定，与词在行内的位置无关） */
export function wordCode(token: string, cfg: MemoryConfig): [number, number][] {
  let h = 2166136261 >>> 0;
  for (const c of token) { h ^= c.codePointAt(0) ?? 0; h = Math.imul(h, 16777619) >>> 0; }
  h = mix32(h ^ cfg.salt);
  const out: [number, number][] = [];
  for (let i = 0; i < cfg.k; i++) {
    h = mix32(h ^ Math.imul(i + 1, 0x9e3779b9));
    out.push([h % cfg.dim, ((h >>> 20) & 1) ? 1 : -1]);
  }
  return out;
}

/** SDR 文本模式：词码累加后取符号（同词必现同码，异词近正交） */
function sdrPattern(text: string, cfg: MemoryConfig): number[] {
  const acc = new Array<number>(cfg.dim).fill(0);
  for (const t of tokenize(text)) for (const [p, s] of wordCode(t, cfg)) acc[p] += s;
  for (let i = 0; i < cfg.dim; i++) acc[i] = acc[i] > 0 ? 1 : acc[i] < 0 ? -1 : 0;
  return acc;
}

/** SDR 种子：关键词词码置位并固定 */
export function seedSdr(text: string, cfg: MemoryConfig = SDR_MEMORY_CFG): { seed: number[]; fixed: number[] } {
  const seed = new Array<number>(cfg.dim).fill(0);
  const fixed: number[] = [];
  for (const t of tokenize(text)) {
    for (const [p, s] of wordCode(t, cfg)) { seed[p] = s; fixed.push(p); }
  }
  return { seed, fixed: [...new Set(fixed)] };
}

/**
 * 字符块 = 零均值 ±1 随机投影（CJK 字符集 trit 串 × 位置 × 哈希序号）。
 *
 * 教训（verify201）：直接用平衡三进制编码时 ASCII 均值偏正 → Hebbian 全正互串
 * → 混合吸引子（56% 万金油）。随机 ±1 投影使同位同字符得同块、异字符近似正交。
 */
export function blockFor(ch: string, pos: number, cfg: MemoryConfig, hsh = 0): number[] {
  const trits = cjkCharToTrits(ch);
  let h = 2166136261 >>> 0;                                   // FNV-1a
  for (const c of trits) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; }
  h = (h ^ Math.imul(pos + 1, cfg.salt) ^ Math.imul(hsh + 1, 7919)) >>> 0;
  const out: number[] = [];
  for (let k = 0; k < cfg.bitsPerChar; k++) {
    h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
    out.push((h >>> 7) & 1 ? 1 : -1);
  }
  return out;
}

/**
 * 文本 → 场模式（按 cfg.encoding 分派）。
 * 范围守卫必须显式（NaN 比较恒 false）：越界字符进入哈希会退化为同一吸引子。
 */
export function textToPattern(text: string, cfg: MemoryConfig = DEFAULT_MEMORY_CFG): number[] {
  if (cfg.encoding === "sdr") return sdrPattern(text, cfg);
  const p = new Array<number>(cfg.dim).fill(0);
  const slot = slotOf(cfg);
  let ptr = 0, count = 0;
  for (const ch of text) {
    if (count >= cfg.chars) break;
    const code = ch.codePointAt(0) ?? 0;
    if (!(code >= 32 && code <= 0xffff)) continue;
    for (let hsh = 0; hsh < cfg.hashes; hsh++) {
      const blk = blockFor(ch, count, cfg, hsh);
      for (let k = 0; k < cfg.bitsPerChar; k++) p[ptr + hsh * cfg.bitsPerChar + k] = blk[k];
    }
    ptr += slot;
    count++;
  }
  return p;
}

/** 构造定向种子（aligned：指定行内偏移；sdr：按词码，无位置概念） */
export function seedAt(text: string, offset: number, cfg: MemoryConfig = DEFAULT_MEMORY_CFG): { seed: number[]; fixed: number[] } {
  if (cfg.encoding === "sdr") return seedSdr(text, cfg);
  const seed = new Array<number>(cfg.dim).fill(0);
  const fixed: number[] = [];
  const slot = slotOf(cfg);
  let i = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (!(code >= 32 && code <= 0xffff)) continue;
    const base = (offset + i) * slot;
    for (let hsh = 0; hsh < cfg.hashes; hsh++) {
      const blk = blockFor(ch, offset + i, cfg, hsh);
      for (let k = 0; k < cfg.bitsPerChar; k++) {
        const idx = base + hsh * cfg.bitsPerChar + k;
        if (idx >= cfg.dim) continue;
        seed[idx] = blk[k];
        fixed.push(idx);
      }
    }
    i++;
  }
  return { seed, fixed };
}

/** 收敛结果对某模式的完成度（支撑位一致率） */
export function completionOf(result: number[], pattern: number[], dim: number): number {
  let sup = 0, eq = 0;
  for (let i = 0; i < dim; i++) {
    if (pattern[i] !== 0) { sup++; if (result[i] === pattern[i]) eq++; }
  }
  return sup ? eq / sup : 0;
}

export class DeskMemory {
  readonly cfg: MemoryConfig;
  readonly field: TritCountField;
  readonly entries: DeskMemEntry[] = [];
  /** 滑窗工作区 */
  private best = new Map<DeskMemEntry, { anchor: number; ratio: number; iters: number }>();

  constructor(cfg: MemoryConfig = DEFAULT_MEMORY_CFG) {
    const support = supportOf(cfg);
    if (support > cfg.dim) throw new Error(`支撑数 ${support} 超过场维度 ${cfg.dim}`);
    this.cfg = cfg;
    this.field = new TritCountField(cfg.dim);
  }

  learnLine(file: string, lineNo: number, text: string): DeskMemEntry {
    const pattern = textToPattern(text, this.cfg);
    this.field.learn(pattern);
    const e: DeskMemEntry = { file, line: lineNo, text, pattern };
    this.entries.push(e);
    return e;
  }

  reinforceLine(file: string, lineNo: number, text: string): boolean {
    const e = this.entries.find(v => v.file === file && v.line === lineNo && v.text === text);
    if (!e) return false;
    this.field.learn(e.pattern);
    return true;
  }

  /**
   * 关键词联想（滑窗 + 固定位补全）。
   * 相关词：固定位恰是真实片段 → 场补出整行；无关词：补全结果与库完成度低。
   */
  recallKeyword(keyword: string, top = 3): DeskMemMatch[] {
    const cfg = this.cfg;
    const kw = keyword.slice(0, cfg.chars);
    const kwLen = [...kw].length;
    if (kwLen === 0) return [];
    this.best.clear();
    const slot = slotOf(cfg);
    const maxStart = cfg.encoding === "sdr" ? 0 : Math.max(0, cfg.chars - kwLen);
    for (let p = 0; p <= maxStart; p++) {
      const { seed, fixed } = seedAt(kw, p, cfg);
      if (!fixed.length) continue;
      const { result, iters } = this.field.recall(seed, 200, { fixed });
      for (const e of this.entries) {
        let rel = 0;
        for (const i of fixed) if (e.pattern[i] === seed[i]) rel++;
        const relevance = rel / fixed.length;
        const completion = completionOf(result, e.pattern, cfg.dim);
        const prev = this.best.get(e) ?? { anchor: -1, ratio: -1, iters: 0 };
        if (relevance > prev.anchor) this.best.set(e, { anchor: relevance, ratio: completion, iters });
      }
    }
    const out: DeskMemMatch[] = [];
    for (const e of this.entries) {
      const b = this.best.get(e);
      if (b && b.anchor > 0) out.push({ file: e.file, line: e.line, text: e.text, ratio: b.ratio, anchor: b.anchor, iters: b.iters });
    }
    return out.sort((a, b) => b.anchor - a.anchor).slice(0, top);
  }

  /** 场统计 */
  stats(): { entries: number; dim: number; support: number; weights: number; sparsity: number; capacityEst: number; noZero: boolean } {
    const support = supportOf(this.cfg);
    return {
      entries: this.entries.length,
      dim: this.cfg.dim,
      support: this.cfg.encoding === "sdr" ? this.cfg.dim : support,
      weights: this.field.exceptionCount,
      sparsity: this.field.sparsity(),
      capacityEst: Math.floor((this.cfg.encoding === "sdr" ? this.cfg.dim : support) * 0.138),
      noZero: this.field.verifyNoZero(),
    };
  }

  /** 状态导出/导入——只存条目清单，按原序重放重建 */
  exportState(): { encoding: "aligned" | "sdr"; dim: number; entries: { file: string; line: number; text: string }[] } {
    return {
      encoding: this.cfg.encoding,
      dim: this.cfg.dim,
      entries: this.entries.map(e => ({ file: e.file, line: e.line, text: e.text })),
    };
  }

  importState(st: { encoding?: "aligned" | "sdr"; dim?: number; entries: { file: string; line: number; text: string }[] }): void {
    this.field.clear();
    this.entries.length = 0;
    for (const e of st.entries) this.learnLine(e.file, e.line, e.text);
  }
}
