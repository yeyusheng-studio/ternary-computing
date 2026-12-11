/**
 * TritHddSim —— 三态硬盘协议链模拟器（第 85/86 场）
 *
 * 待办：用户"模拟整个协议链，不只是简单的阈值判定"——把 0=无 加进协议的
 * 每一层，从三进制数据出发，经过物理写入/信号读取/序列检测/纠错/游程控制，
 * 还原出真正的三进制数据。
 *
 * 协议链分层（每层都有 0=空 的落点）：
 *   L0 数据层：三进制数据（T/0/1）
 *   L1 物理层：TritPlatter 盘面——0=未磁化（不动作=免费写入），±1=双向磁化
 *   L2 信道层：readSignal——磁头读取 = 状态信号 + ISI(码间干扰) + 噪声 + 漂移；
 *               0=空 的物理信号 ≈ 0（无信号），用"永久空基准区"校准漂移
 *   L3 检测层：viterbi3——三态 PRML 序列检测（Viterbi 3 状态网格），
 *               从带 ISI/噪声的整段信号还原符号序列（利用序列相关性，非逐符号判定）
 *   L4 纠错层：repeatEncode3/Decode3——三态重复码（多数表决）
 *   L5 游程层：rllEncode3/Decode3——三态 RLL 块码（3→4），限制连续 0 游程，
 *               防止"长空段"丢失检测基准（0=空 需要被约束，这是协议给空的边界）
 *
 * 二值对照：writeBinary/viterbi2——同信道下二值基线（0 强制磁化）
 */

export type Trit = -1 | 0 | 1;

function mulberry32(seed: number) {
  return function () {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function gaussian(r: () => number): number {
  const u1 = Math.max(r(), 1e-12), u2 = r();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

/* ============ L1 物理层：三态盘面 ============ */

export class TritPlatter {
  cells: Trit[];
  constructor(readonly n: number) {
    this.cells = new Array(n).fill(0);
  }
  /**
   * 写入：0=空 不动作（免费），±1 才磁化。
   * offset：数据从 offset 处开始写（前 offset 个单元 = 永久空基准区，保持 0）。
   * 返回动作统计（0 跳过数 = 免费写入数）。
   */
  write(data: Trit[], offset = 0): { actions: number; zeroSkips: number } {
    let actions = 0, zeroSkips = 0;
    for (let i = 0; i < Math.min(data.length, this.n - offset); i++) {
      if (data[i] !== 0) { this.cells[offset + i] = data[i]; actions++; }
      else zeroSkips++;
    }
    return { actions, zeroSkips };
  }
}

/** 二值对照盘面：0 也强制磁化（映射到 -1），现状协议 */
export class BinaryPlatter {
  cells: number[]; // ±1
  constructor(readonly n: number) {
    this.cells = new Array(n).fill(-1);
  }
  write(data: Array<0 | 1>): number {
    let actions = 0;
    for (let i = 0; i < Math.min(data.length, this.n); i++) {
      this.cells[i] = data[i] === 1 ? 1 : -1;
      actions++;
    }
    return actions;
  }
}

/* ============ L2 信道层：磁头读取信号 ============ */

export interface ReadOpts {
  /** 因果 ISI 系数：y_k = s_k + isi*s_{k-1} */
  isi?: number;
  /** 噪声标准差 */
  sigma?: number;
  /** 全局漂移（磁头老化/温漂把基线推离原点） */
  drift?: number;
  /** 永久空基准区长度（盘面前 R 个单元恒为 0，用于校准） */
  baseLen?: number;
  seed?: number;
}

export interface ReadResult {
  /** 原始信号（含漂移，未校准） */
  raw: number[];
  /** 校准后信号（扣除基准区实测漂移基线） */
  cal: number[];
  base: { mean: number; std: number };
}

export function readSignal(cells: (Trit | number)[], n: number, opts: ReadOpts = {}): ReadResult {
  const { isi = 0.3, sigma = 0.15, drift = 0, baseLen = 40, seed = 42 } = opts;
  const r = mulberry32(seed);
  const raw: number[] = [];
  for (let k = 0; k < n; k++) {
    const s = cells[k] as number;
    const prev = k > 0 ? (cells[k - 1] as number) : 0;
    const exp = s + isi * prev; // 因果 ISI
    raw.push(exp + drift + gaussian(r) * sigma);
  }
  // 基准校准：前 baseLen 个单元为"永久空"（期望≈0），实测其均值=漂移基线
  const base = raw.slice(0, Math.min(baseLen, n));
  const mean = base.reduce((a, b) => a + b, 0) / Math.max(1, base.length);
  let v = 0;
  for (const b of base) v += (b - mean) ** 2;
  const std = Math.sqrt(v / Math.max(1, base.length));
  const cal = raw.map((x) => x - mean);
  return { raw, cal, base: { mean, std } };
}

/* ============ L3 检测层：三态 PRML（Viterbi） ============ */

/**
 * 三态 Viterbi 序列检测：状态=前一符号（3 态），匹配信道 y_k = s_k + isi*s_{k-1}。
 * 利用整段序列相关性还原符号，而非逐符号阈值判定。
 */
export function viterbi3(signal: number[], isi: number): Trit[] {
  const n = signal.length;
  const states: Trit[] = [-1, 0, 1];
  const NEG = Infinity;
  let M = [0, 0, 0]; // 初始累积度量（允许任意起始）
  const bt: number[][] = [];
  for (let i = 0; i < n; i++) {
    const row = [0, 0, 0];
    const newM = [NEG, NEG, NEG];
    for (let c = 0; c < 3; c++) {
      const sc = states[c];
      let best = NEG, bestP = 0;
      for (let p = 0; p < 3; p++) {
        if (M[p] === NEG) continue;
        const expected = sc + isi * states[p];
        const m = (signal[i] - expected) ** 2;
        const cand = M[p] + m;
        if (cand < best) { best = cand; bestP = p; }
      }
      newM[c] = best;
      row[c] = bestP;
    }
    M = newM;
    bt.push(row);
  }
  let end = 0;
  if (M[1] < M[end]) end = 1;
  if (M[2] < M[end]) end = 2;
  const out: Trit[] = new Array(n);
  let cur = end;
  for (let i = n - 1; i >= 0; i--) {
    out[i] = states[cur];
    cur = bt[i][cur];
  }
  return out;
}

/** 二值 Viterbi（对照）：状态=前一符号（2 态：-1/+1），信道同上 */
export function viterbi2(signal: number[], isi: number): Array<0 | 1> {
  const n = signal.length;
  const states = [-1, 1];
  const NEG = Infinity;
  let M = [0, 0];
  const bt: number[][] = [];
  for (let i = 0; i < n; i++) {
    const row = [0, 0];
    const newM = [NEG, NEG];
    for (let c = 0; c < 2; c++) {
      let best = NEG, bestP = 0;
      for (let p = 0; p < 2; p++) {
        if (M[p] === NEG) continue;
        const expected = states[c] + isi * states[p];
        const m = (signal[i] - expected) ** 2;
        const cand = M[p] + m;
        if (cand < best) { best = cand; bestP = p; }
      }
      newM[c] = best;
      row[c] = bestP;
    }
    M = newM;
    bt.push(row);
  }
  let end = M[1] < M[0] ? 1 : 0;
  const out: Array<0 | 1> = new Array(n);
  let cur = end;
  for (let i = n - 1; i >= 0; i--) {
    out[i] = states[cur] === 1 ? 1 : 0;
    cur = bt[i][cur];
  }
  return out;
}

/* ============ L4 纠错层：三态重复码（多数表决） ============ */

export function repeatEncode3(data: Trit[], k = 3): Trit[] {
  const out: Trit[] = [];
  for (const s of data) for (let i = 0; i < k; i++) out.push(s);
  return out;
}

export function repeatDecode3(coded: Trit[], k = 3): Trit[] {
  const out: Trit[] = [];
  for (let i = 0; i + k <= coded.length; i += k) {
    let vT = 0, v0 = 0, v1 = 0;
    for (let j = 0; j < k; j++) {
      if (coded[i + j] === -1) vT++;
      else if (coded[i + j] === 1) v1++;
      else v0++;
    }
    out.push(vT > v0 && vT > v1 ? -1 : v1 > v0 && v1 > vT ? 1 : 0);
  }
  return out;
}

/* ============ L5 游程层：三态 RLL 块码（3→4，限制连续 0 游程） ============ */

/**
 * 3→4 三态 RLL 码：把每 3 个输入 trit 映射到 4 个输出 trit，
 * 码字表只取"连续 0 游程 ≤ maxRun"的 4 长序列（含首尾衔接）。
 * 作用：0=空 是弱信号，过长的连续空段会丢失检测基准——协议用码字约束空的游程。
 */
export function buildRllTable(maxRun = 2): {
  encode: (data: Trit[]) => Trit[];
  decode: (coded: Trit[]) => Trit[];
} {
  const tri = (i: number): Trit => (i === 0 ? -1 : i === 1 ? 0 : 1);
  const halfRun = Math.floor(maxRun / 2); // 跨块衔接：前块结尾 0 数 + 本块开头 0 数 ≤ maxRun
  // 生成全部 4 长序列（81），过滤：块内 0 游程 ≤ maxRun，且开头/结尾 0 数 ≤ halfRun（防跨块游程）
  const valid: Trit[][] = [];
  for (let x = 0; x < 81; x++) {
    let v = x;
    const seq: Trit[] = [];
    for (let j = 0; j < 4; j++) { seq.push(tri(v % 3)); v = Math.floor(v / 3); }
    let run = 0, bad = false;
    for (const t of seq) {
      if (t === 0) { run++; if (run > maxRun) { bad = true; break; } }
      else run = 0;
    }
    if (bad) continue;
    let head = 0;
    for (const t of seq) { if (t === 0) head++; else break; }
    let tail = 0;
    for (let i = 3; i >= 0; i--) { if (seq[i] === 0) tail++; else break; }
    if (head > halfRun || tail > halfRun) continue;
    valid.push(seq);
  }
  if (valid.length < 27) throw new Error(`RLL maxRun=${maxRun} 码字数不足：${valid.length}<27`);
  const encTable = valid.slice(0, 27);
  const decMap = new Map<string, Trit[]>();
  for (let i = 0; i < 27; i++) {
    const inSeq: Trit[] = [tri(Math.floor(i / 9)), tri(Math.floor(i / 3) % 3), tri(i % 3)];
    decMap.set(encTable[i].join(","), inSeq);
  }
  return {
    encode(data: Trit[]): Trit[] {
      const out: Trit[] = [];
      let i = 0;
      for (; i + 3 <= data.length; i += 3) {
        const a = data[i], b = data[i + 1], c = data[i + 2];
        const idx = (a === -1 ? 0 : a === 1 ? 2 : 1) * 9 + (b === -1 ? 0 : b === 1 ? 2 : 1) * 3 + (c === -1 ? 0 : c === 1 ? 2 : 1);
        out.push(...encTable[idx]);
      }
      // 尾部不足一块的符号透传（真实系统会块对齐填充，这里保证可逆）
      for (; i < data.length; i++) out.push(data[i]);
      return out;
    },
    decode(coded: Trit[]): Trit[] {
      const out: Trit[] = [];
      let i = 0;
      for (; i + 4 <= coded.length; i += 4) {
        const key = coded.slice(i, i + 4).join(",");
        const seq = decMap.get(key);
        if (seq) out.push(...seq);
      }
      for (; i < coded.length; i++) out.push(coded[i]);
      return out;
    },
  };
}

/* ============ L6 协议版本层：版本识别 / 特性位 / 向后兼容 ============ */

export const VERSION_HEAD: Record<number, Trit[]> = {
  1: [0, 0, 1],
  2: [0, 1, 0],
};

/**
 * 识别版本头：匹配则返回版本号；识别不了返回 null（拒绝解码，不硬读）。
 * 这就是"存量数据撞上新定义"的防护闸——先认版本，再选码表。
 */
export function detectVersion(head: Trit[]): number | null {
  if (head.length < 3) return null;
  for (const [v, h] of Object.entries(VERSION_HEAD)) {
    if (h.every((x, i) => x === head[i])) return Number(v);
  }
  return null;
}

/** 数据写入前在头部预置版本号（协议头） */
export function prependVersion(data: Trit[], version: number): Trit[] {
  return [...VERSION_HEAD[version], ...data];
}

export interface RllCodec {
  encode: (data: Trit[]) => Trit[];
  decode: (coded: Trit[]) => Trit[];
  /** 有效码字集合（用于"未定义=错误哨兵"检测） */
  codewordSet: Set<string>;
  /** 检测一段码流中是否有未定义码字 */
  findInvalid: (coded: Trit[]) => number;
}

function tri(i: number): Trit {
  return i === 0 ? -1 : i === 1 ? 0 : 1;
}

/** 生成满足游程约束（含跨块）的全部 4 长码字 */
function rllValidCodewords(maxRun: number): Trit[][] {
  const halfRun = Math.floor(maxRun / 2);
  const valid: Trit[][] = [];
  for (let x = 0; x < 81; x++) {
    let v = x;
    const seq: Trit[] = [];
    for (let j = 0; j < 4; j++) { seq.push(tri(v % 3)); v = Math.floor(v / 3); }
    let run = 0, bad = false;
    for (const t of seq) {
      if (t === 0) { run++; if (run > maxRun) { bad = true; break; } }
      else run = 0;
    }
    if (bad) continue;
    let head = 0;
    for (const t of seq) { if (t === 0) head++; else break; }
    let tail = 0;
    for (let i = 3; i >= 0; i--) { if (seq[i] === 0) tail++; else break; }
    if (head > halfRun || tail > halfRun) continue;
    valid.push(seq);
  }
  return valid;
}

function rllCodecFromTable(encTable: Trit[][]): RllCodec {
  const decMap = new Map<string, Trit[]>();
  for (let i = 0; i < encTable.length; i++) {
    const inSeq: Trit[] = [tri(Math.floor(i / 9)), tri(Math.floor(i / 3) % 3), tri(i % 3)];
    decMap.set(encTable[i].join(","), inSeq);
  }
  const codewordSet = new Set(encTable.map((c) => c.join(",")));
  return {
    encode(data: Trit[]): Trit[] {
      const out: Trit[] = [];
      let i = 0;
      for (; i + 3 <= data.length; i += 3) {
        const a = data[i], b = data[i + 1], c = data[i + 2];
        const idx = (a === -1 ? 0 : a === 1 ? 2 : 1) * 9 + (b === -1 ? 0 : b === 1 ? 2 : 1) * 3 + (c === -1 ? 0 : c === 1 ? 2 : 1);
        out.push(...encTable[idx]);
      }
      for (; i < data.length; i++) out.push(data[i]);
      return out;
    },
    decode(coded: Trit[]): Trit[] {
      const out: Trit[] = [];
      let i = 0;
      for (; i + 4 <= coded.length; i += 4) {
        const key = coded.slice(i, i + 4).join(",");
        const seq = decMap.get(key);
        if (seq) out.push(...seq);
      }
      for (; i < coded.length; i++) out.push(coded[i]);
      return out;
    },
    codewordSet,
    findInvalid(coded: Trit[]): number {
      let bad = 0;
      for (let i = 0; i + 4 <= coded.length; i += 4) {
        if (!codewordSet.has(coded.slice(i, i + 4).join(","))) bad++;
      }
      return bad;
    },
  };
}

/**
 * 版本化 RLL 码表：
 *   v1：27 个码字（输入 0..26），valid[27..] 留作未定义扩展槽位
 *   v2：前 20 个码字与 v1 相同（向后兼容），后 7 个用 v1 未定义的新码字（新增语义）
 * 演示价值：v1 数据里出现 valid[27]（损坏/垃圾）时——
 *   无版本识别误用 v2 表 → 被误读成输入 20（静默错误）
 *   有版本识别 → v1 表 → 未定义码字报错（不误读）
 */
export function buildVersionedRll(maxRun = 2): {
  v1: RllCodec;
  v2: RllCodec;
  codewords: Trit[][];
} {
  const valid = rllValidCodewords(maxRun);
  if (valid.length < 34) throw new Error(`RLL maxRun=${maxRun} 码字数不足：${valid.length}<34`);
  const v1Table = valid.slice(0, 27);
  const v2Table = [...valid.slice(0, 20), ...valid.slice(27, 34)];
  return {
    v1: rllCodecFromTable(v1Table),
    v2: rllCodecFromTable(v2Table),
    codewords: valid,
  };
}

/* ============ 统计工具 ============ */

export function berCount(dec: (Trit | number)[], orig: (Trit | number)[]): number {
  let bad = 0;
  for (let i = 0; i < Math.min(dec.length, orig.length); i++) if (dec[i] !== orig[i]) bad++;
  return bad / Math.max(1, Math.min(dec.length, orig.length));
}
